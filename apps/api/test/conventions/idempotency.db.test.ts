// F-09: Idempotency-Key middleware against real PostGIS and the real idempotency_keys table (RLS-protected).
// Contract for src/conventions/idempotency.ts:
//   withIdempotency(client: TenantClient, req: { key: string; method: string; path: string; body: unknown },
//                   handler: () => Promise<{ status: number; body: unknown }>)
//     -> Promise<{ status: number; body: unknown; replayed: boolean }>
//   - new key: runs handler in the caller's transaction, stores status + body (jsonb) with request_hash,
//     method, path, company_id from app.company_id.
//   - same key + same body (key order irrelevant): returns the stored response, replayed=true, handler NOT run.
//   - same key + different body, method or path: throws ApiError('idempotency_mismatch') (HTTP 409).
//   - keys older than 24 h are expired: treated as new (the old row is replaced).
//   - handler throws -> nothing stored (transaction rolls back), key stays usable.
//   - concurrent requests with one key run the handler once.
//   - keys are per company.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ApiError } from '../../src/conventions/errors';
import { withIdempotency } from '../../src/conventions/idempotency';
import { COMPANY_A, COMPANY_B, createTestDb, type TestDb } from '../helpers/db';

let db: TestDb;
beforeAll(async () => {
  db = await createTestDb('idem');
});
afterAll(async () => {
  await db?.drop();
});

const req = (key: string, body: unknown = { order: 'ORD-1', qty: 3 }) => ({
  key,
  method: 'POST',
  path: '/orders',
  body,
});
const count = async (key: string) =>
  Number((await db.su.query(`SELECT count(*) FROM idempotency_keys WHERE key = $1`, [key])).rows[0].count);

describe('idempotency middleware', () => {
  it('same key + same body returns the stored response without running the handler again', async () => {
    let runs = 0;
    const handler = async () => ({ status: 201, body: { id: `order-${++runs}`, total_paise: 125000 } });
    const first = await db.pool.withTenant(COMPANY_A, (c) => withIdempotency(c, req('k-same'), handler));
    const second = await db.pool.withTenant(COMPANY_A, (c) => withIdempotency(c, req('k-same'), handler));
    expect(first).toEqual({ status: 201, body: { id: 'order-1', total_paise: 125000 }, replayed: false });
    expect(second).toEqual({ status: 201, body: { id: 'order-1', total_paise: 125000 }, replayed: true });
    expect(runs).toBe(1);
    const row = (await db.su.query(`SELECT * FROM idempotency_keys WHERE key = 'k-same'`)).rows[0];
    expect(row).toMatchObject({
      company_id: COMPANY_A,
      method: 'POST',
      path: '/orders',
      response_status: 201,
    });
    expect(row.request_hash).toMatch(/^[0-9a-f]{64}$/);
    expect(row.response_body).toEqual({ id: 'order-1', total_paise: 125000 });
  });

  it('does not store a handler that returns a non-2xx status; a retry runs the handler again', async () => {
    let runs = 0;
    const handler = async () => ({ status: 409, body: { run: ++runs } });
    const err = await db.pool
      .withTenant(COMPANY_A, (c) => withIdempotency(c, req('k-fail'), handler))
      .catch((e) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect(err.code).toBe('internal');
    expect(await count('k-fail')).toBe(0);
    await db.pool.withTenant(COMPANY_A, (c) => withIdempotency(c, req('k-fail'), handler)).catch(() => {});
    expect(runs).toBe(2);
    expect(await count('k-fail')).toBe(0);
  });

  it('treats JSON key order as the same body', async () => {
    let runs = 0;
    const handler = async () => ({ status: 200, body: { n: ++runs } });
    await db.pool.withTenant(COMPANY_A, (c) =>
      withIdempotency(c, req('k-order', { a: 1, b: { x: 1, y: 2 } }), handler),
    );
    const r = await db.pool.withTenant(COMPANY_A, (c) =>
      withIdempotency(c, req('k-order', { b: { y: 2, x: 1 }, a: 1 }), handler),
    );
    expect(r.replayed).toBe(true);
    expect(runs).toBe(1);
  });

  it('same key + different body -> idempotency_mismatch (409); original response is kept', async () => {
    let runs = 0;
    const handler = async () => ({ status: 201, body: { n: ++runs } });
    await db.pool.withTenant(COMPANY_A, (c) => withIdempotency(c, req('k-diff'), handler));
    const err = await db.pool
      .withTenant(COMPANY_A, (c) => withIdempotency(c, req('k-diff', { order: 'ORD-1', qty: 4 }), handler))
      .catch((e) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect(err.code).toBe('idempotency_mismatch');
    expect(runs).toBe(1);
    const again = await db.pool.withTenant(COMPANY_A, (c) => withIdempotency(c, req('k-diff'), handler));
    expect(again).toEqual({ status: 201, body: { n: 1 }, replayed: true });
  });

  it('same key on a different method or path is also a mismatch', async () => {
    const handler = async () => ({ status: 200, body: {} });
    await db.pool.withTenant(COMPANY_A, (c) => withIdempotency(c, req('k-path'), handler));
    for (const other of [
      { ...req('k-path'), path: '/trips' },
      { ...req('k-path'), method: 'PUT' },
    ]) {
      const err = await db.pool
        .withTenant(COMPANY_A, (c) => withIdempotency(c, other, handler))
        .catch((e) => e);
      expect(err.code).toBe('idempotency_mismatch');
    }
  });

  it('a failing handler stores nothing and the key can be retried', async () => {
    const boom = async () => {
      throw new Error('db down');
    };
    await expect(
      db.pool.withTenant(COMPANY_A, (c) => withIdempotency(c, req('k-fail'), boom)),
    ).rejects.toThrow('db down');
    expect(await count('k-fail')).toBe(0);
    const r = await db.pool.withTenant(COMPANY_A, (c) =>
      withIdempotency(c, req('k-fail'), async () => ({ status: 200, body: { ok: true } })),
    );
    expect(r.replayed).toBe(false);
  });

  it('concurrent requests with one key run the handler exactly once', async () => {
    let runs = 0;
    const handler = async () => {
      runs++;
      await new Promise((r) => setTimeout(r, 150));
      return { status: 201, body: { created: true } };
    };
    const results = await Promise.all(
      [1, 2, 3].map(() => db.pool.withTenant(COMPANY_A, (c) => withIdempotency(c, req('k-race'), handler))),
    );
    expect(runs).toBe(1);
    expect(results.filter((r) => r.replayed)).toHaveLength(2);
    expect(new Set(results.map((r) => JSON.stringify(r.body))).size).toBe(1);
  });

  it('keys are scoped per company (RLS)', async () => {
    let runs = 0;
    const handler = async () => ({ status: 200, body: { n: ++runs } });
    await db.pool.withTenant(COMPANY_A, (c) => withIdempotency(c, req('k-tenant'), handler));
    const b = await db.pool.withTenant(COMPANY_B, (c) =>
      withIdempotency(c, req('k-tenant', { other: 1 }), handler),
    );
    expect(b.replayed).toBe(false);
    expect(runs).toBe(2);
    const rows = (
      await db.su.query(`SELECT company_id FROM idempotency_keys WHERE key = 'k-tenant' ORDER BY 1`)
    ).rows;
    expect(rows.map((r) => r.company_id).sort()).toEqual([COMPANY_A, COMPANY_B].sort());
  });

  it('expires keys after 24 h: an old key is treated as new, even with a different body', async () => {
    let runs = 0;
    const handler = async () => ({ status: 200, body: { n: ++runs } });
    await db.pool.withTenant(COMPANY_A, (c) => withIdempotency(c, req('k-old'), handler));
    await db.su.query(
      `UPDATE idempotency_keys SET created_at = now() - interval '25 hours' WHERE key = 'k-old'`,
    );
    const r = await db.pool.withTenant(COMPANY_A, (c) =>
      withIdempotency(c, req('k-old', { totally: 'different' }), handler),
    );
    expect(r).toEqual({ status: 200, body: { n: 2 }, replayed: false });
    expect(await count('k-old')).toBe(1);
  });

  it('still replays at 23 h', async () => {
    const handler = async () => ({ status: 200, body: { n: 1 } });
    await db.pool.withTenant(COMPANY_A, (c) => withIdempotency(c, req('k-23h'), handler));
    await db.su.query(
      `UPDATE idempotency_keys SET created_at = now() - interval '23 hours' WHERE key = 'k-23h'`,
    );
    const r = await db.pool.withTenant(COMPANY_A, (c) => withIdempotency(c, req('k-23h'), handler));
    expect(r.replayed).toBe(true);
  });
});

describe('Idempotency-Key format', () => {
  it('rejects empty, over-long and non-printable keys with validation_failed before touching the table', async () => {
    for (const key of ['', 'k'.repeat(256), 'has space', 'tab\tkey', 'ключ']) {
      const err = await db.pool
        .withTenant(COMPANY_A, (c) =>
          withIdempotency(c, { key, method: 'POST', path: '/v1/x', body: {} }, async () => ({
            status: 201,
            body: {},
          })),
        )
        .catch((e) => e);
      expect(err).toBeInstanceOf(ApiError);
      expect(err.code).toBe('validation_failed');
    }
  });
});
