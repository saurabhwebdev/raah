// F-07 acceptance: `transition(...)` checks status_transitions, updates the row, writes exactly one event and
// queues side effects, all in the caller's transaction. Real PostGIS only (needs TEST_DATABASE_ADMIN_URL).
//
// Contract for the implementation (packages/domain/src/transition.ts, re-exported from src/index.ts):
//   transition(tx: TenantClient, input: TransitionInput, deps?: { queue?: JobQueue }): Promise<TransitionResult>
//     TransitionInput = { entity: 'order' | 'trip' | ...; id: uuid; to: string;
//                         actor: { type: 'user'|'driver'|'api_key'|'system'; id?: string; role: string };
//                         reason?: string; occurredAt?: Date; idempotencyKey?: string;
//                         sideEffects?: { name: string; data?: object }[] }
//     TransitionResult = { from: string; to: string; eventId: string }
//   - runs on the caller's tenant transaction (no BEGIN/COMMIT of its own), so rollback undoes everything;
//   - looks up status_transitions (company row overrides/extends global NULL rows; the actor's role must be in
//     `roles`); no such transition, or role not allowed -> throws TransitionError, code 'invalid_transition',
//     status 409, and changes/writes nothing;
//   - unknown row (or another company's row, hidden by RLS) -> TransitionError code 'not_found', status 404;
//   - UPDATE <table> SET status = to; inserts one events row: event_type '<entity>.<to>',
//     data {from, to, reason?}, actor_type/actor_id from actor, occurred_at from occurredAt;
//   - each sideEffect goes through deps.queue.send(tx, name, data) with `company_id` added to data
//     (default queue = pg-boss, sending on the same tx; the tests inject a fake that writes through tx).
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { createTenantPool } from '../../db/src/tenancy';
import type { TenantClient, TenantPool } from '../../db/src/tenancy';
import { transition, TransitionError } from '../src/transition';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const admin = process.env.TEST_DATABASE_ADMIN_URL;
if (!admin) throw new Error('TEST_DATABASE_ADMIN_URL is not set');
const dbName = `raah_f07_tr_${process.pid}`;
const urlFor = (db: string) => {
  const u = new URL(admin);
  u.pathname = `/${db}`;
  return u.toString();
};
const dbUrl = urlFor(dbName);
const template = process.env.TEST_DATABASE_TEMPLATE ?? 'raah_agents_template';
const loginRole = `raah_login_f07_${process.pid}`;
const loginPw = `pw${process.pid}${Date.now()}`;

const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';
const dispatcher = { type: 'user', id: 'user-1', role: 'dispatcher' } as const;
const system = { type: 'system', role: 'system' } as const;

let su: pg.Client;
let pool: TenantPool;

// A fake pg-boss: records each send as a row written THROUGH the caller's transaction, so a rollback
// must remove it (which is exactly what "queued in the same tx" means).
const queue = {
  send: async (tx: TenantClient, name: string, data: Record<string, unknown>) => {
    await tx.query(`INSERT INTO f07_jobs (name, data) VALUES ($1, $2)`, [name, JSON.stringify(data)]);
  },
};

async function newOrder(company: string, number: string, status = 'new') {
  const r = await su.query(
    `INSERT INTO orders (company_id, number, outlet_id, depot_id, delivery_date, status)
     VALUES ($1, $2, (SELECT id FROM outlets WHERE company_id = $1), (SELECT id FROM depots WHERE company_id = $1),
             '2026-12-10', $3) RETURNING id`,
    [company, number, status],
  );
  return r.rows[0].id as string;
}
const events = async (id: string) =>
  (await su.query(`SELECT * FROM events WHERE entity_id = $1 ORDER BY seq`, [id])).rows;
const statusOf = async (id: string) =>
  (await su.query(`SELECT status FROM orders WHERE id = $1`, [id])).rows[0].status as string;
const jobs = async () => (await su.query(`SELECT name, data FROM f07_jobs ORDER BY id`)).rows;

beforeAll(async () => {
  const c = new pg.Client({ connectionString: admin });
  await c.connect();
  await c.query(`DROP DATABASE IF EXISTS ${dbName} WITH (FORCE)`);
  await c
    .query(`CREATE DATABASE ${dbName} TEMPLATE ${template}`)
    .catch(() => c.query(`CREATE DATABASE ${dbName}`));
  await c.query(`DROP ROLE IF EXISTS ${loginRole}`);
  await c.query(`CREATE ROLE ${loginRole} LOGIN PASSWORD '${loginPw}'`);
  await c.end();
  const m = spawnSync('pnpm', ['--filter', '@raah/db', 'migrate', 'up'], {
    cwd: root,
    env: { ...process.env, DATABASE_URL: dbUrl },
    encoding: 'utf8',
  });
  expect(m.status, 'migrations must apply').toBe(0);

  su = new pg.Client({ connectionString: dbUrl });
  await su.connect();
  for (const [id, code] of [
    [A, 'acme-pune'],
    [B, 'bravo-pune'],
  ]) {
    await su.query(`INSERT INTO companies (id, code, name) VALUES ($1, $2, $2)`, [id, code]);
    await su.query(
      `INSERT INTO depots (company_id, number, code, name, location)
       VALUES ($1, 'D-1', 'hadapsar', 'Hadapsar', ST_GeogFromText('POINT(73.9259 18.5089)'))`,
      [id],
    );
    await su.query(
      `INSERT INTO outlets (company_id, number, name) VALUES ($1, 'O-1', 'Kirana ' || $2::text)`,
      [id, code],
    );
  }
  await su.query(`CREATE TABLE f07_jobs (id serial PRIMARY KEY, name text, data jsonb)`);
  await su.query(`GRANT ALL ON f07_jobs, f07_jobs_id_seq TO raah_app`);
  await su.query(`GRANT raah_app TO ${loginRole}`);
  const lu = new URL(dbUrl);
  lu.username = loginRole;
  lu.password = loginPw;
  pool = createTenantPool(lu.toString());
});

afterAll(async () => {
  await pool?.end();
  await su?.end();
  const c = new pg.Client({ connectionString: admin });
  await c.connect();
  await c.query(`DROP DATABASE IF EXISTS ${dbName} WITH (FORCE)`);
  await c.query(`DROP ROLE IF EXISTS ${loginRole}`);
  await c.end();
});

describe('transition: happy path', () => {
  it('updates status, writes exactly one event with from/to, returns the result', async () => {
    const id = await newOrder(A, 'ORD-T1');
    const res = await pool.withTenant(A, (tx) =>
      transition(tx, { entity: 'order', id, to: 'ready', actor: dispatcher, reason: 'validated' }, { queue }),
    );
    expect(await statusOf(id)).toBe('ready');
    const ev = await events(id);
    expect(ev).toHaveLength(1);
    expect(ev[0]).toMatchObject({
      company_id: A,
      entity_type: 'order',
      entity_id: id,
      event_type: 'order.ready',
      actor_type: 'user',
      actor_id: 'user-1',
      data: { from: 'new', to: 'ready', reason: 'validated' },
    });
    expect(res).toMatchObject({ from: 'new', to: 'ready', eventId: ev[0].id });
  });

  it('stores the idempotency key on the event', async () => {
    const id = await newOrder(A, 'ORD-T1K');
    await pool.withTenant(A, (tx) =>
      transition(
        tx,
        { entity: 'order', id, to: 'ready', actor: dispatcher, idempotencyKey: 'key-f07-1' },
        { queue },
      ),
    );
    expect((await events(id))[0].idempotency_key).toBe('key-f07-1');
  });

  it('uses the phone time when occurredAt is given', async () => {
    const id = await newOrder(A, 'ORD-T2');
    const at = new Date('2026-12-10T04:30:00Z');
    await pool.withTenant(A, (tx) =>
      transition(tx, { entity: 'order', id, to: 'ready', actor: system, occurredAt: at }, { queue }),
    );
    const [ev] = await events(id);
    expect(new Date(ev.occurred_at).toISOString()).toBe(at.toISOString());
    expect(ev.actor_type).toBe('system');
  });

  it('chains transitions: one event per transition, in order', async () => {
    const id = await newOrder(A, 'ORD-T3');
    for (const to of ['ready', 'planned', 'loaded']) {
      await pool.withTenant(A, (tx) => transition(tx, { entity: 'order', id, to, actor: system }, { queue }));
    }
    expect((await events(id)).map((e) => e.event_type)).toEqual([
      'order.ready',
      'order.planned',
      'order.loaded',
    ]);
    expect(await statusOf(id)).toBe('loaded');
  });
});

describe('transition: invalid transitions -> 409 invalid_transition', () => {
  it('rejects a transition that is not in status_transitions; no update, no event, no job', async () => {
    const id = await newOrder(A, 'ORD-T4'); // new -> delivered is not allowed
    const err = await pool
      .withTenant(A, (tx) =>
        transition(
          tx,
          { entity: 'order', id, to: 'delivered', actor: system, sideEffects: [{ name: 'x' }] },
          { queue },
        ),
      )
      .catch((e) => e);
    expect(err).toBeInstanceOf(TransitionError);
    expect(err).toMatchObject({ code: 'invalid_transition', status: 409 });
    expect(await statusOf(id)).toBe('new');
    expect(await events(id)).toHaveLength(0);
    expect(await jobs()).toHaveLength(0);
  });

  it('rejects a repeat of the same transition (state already moved on)', async () => {
    const id = await newOrder(A, 'ORD-T5', 'ready');
    const err = await pool
      .withTenant(A, (tx) => transition(tx, { entity: 'order', id, to: 'ready', actor: system }, { queue }))
      .catch((e) => e);
    expect(err).toMatchObject({ code: 'invalid_transition', status: 409 });
    expect(await events(id)).toHaveLength(0);
  });

  it("rejects an actor whose role is not in the transition's roles", async () => {
    const id = await newOrder(A, 'ORD-T6', 'ready'); // ready -> planned is {system} only
    const err = await pool
      .withTenant(A, (tx) =>
        transition(tx, { entity: 'order', id, to: 'planned', actor: dispatcher }, { queue }),
      )
      .catch((e) => e);
    expect(err).toMatchObject({ code: 'invalid_transition', status: 409 });
    expect(await statusOf(id)).toBe('ready');
    expect(await events(id)).toHaveLength(0);
  });

  it('rejects an unknown target status', async () => {
    const id = await newOrder(A, 'ORD-T7');
    const err = await pool
      .withTenant(A, (tx) =>
        transition(tx, { entity: 'order', id, to: 'no_such_status', actor: system }, { queue }),
      )
      .catch((e) => e);
    expect(err).toMatchObject({ code: 'invalid_transition', status: 409 });
  });

  it("returns not_found (404) for a missing id and for another company's row", async () => {
    const other = await newOrder(B, 'ORD-T8');
    for (const id of [other, '99999999-9999-4999-8999-999999999999']) {
      const err = await pool
        .withTenant(A, (tx) => transition(tx, { entity: 'order', id, to: 'ready', actor: system }, { queue }))
        .catch((e) => e);
      expect(err).toBeInstanceOf(TransitionError);
      expect(err).toMatchObject({ code: 'not_found', status: 404 });
    }
    expect(await statusOf(other)).toBe('new');
    expect(await events(other)).toHaveLength(0);
  });
});

describe('transition: configuration, not code', () => {
  it('honours a company-specific transition, and only for that company', async () => {
    await su.query(
      `INSERT INTO status_definitions (company_id, entity, code, label_en, is_terminal, sort)
       VALUES ($1, 'order', 'on_hold', 'On hold', false, 5)`,
      [A],
    );
    await su.query(
      `INSERT INTO status_transitions (company_id, entity, from_code, to_code, roles)
       VALUES ($1, 'order', 'new', 'on_hold', '{dispatcher}')`,
      [A],
    );
    const a = await newOrder(A, 'ORD-T9');
    const b = await newOrder(B, 'ORD-T10');
    await pool.withTenant(A, (tx) =>
      transition(tx, { entity: 'order', id: a, to: 'on_hold', actor: dispatcher }, { queue }),
    );
    expect(await statusOf(a)).toBe('on_hold');
    const err = await pool
      .withTenant(B, (tx) =>
        transition(tx, { entity: 'order', id: b, to: 'on_hold', actor: dispatcher }, { queue }),
      )
      .catch((e) => e);
    expect(err).toMatchObject({ code: 'invalid_transition', status: 409 });
    expect(await statusOf(b)).toBe('new');
  });

  it('a transition removed from the table stops working (nothing hard-coded)', async () => {
    await su.query(
      `INSERT INTO status_transitions (company_id, entity, from_code, to_code, roles)
       VALUES ($1, 'order', 'new', 'ready', '{}')`,
      [B],
    ); // company override with no roles hides the default for B only
    const b = await newOrder(B, 'ORD-T11');
    const a = await newOrder(A, 'ORD-T12');
    const err = await pool
      .withTenant(B, (tx) =>
        transition(tx, { entity: 'order', id: b, to: 'ready', actor: dispatcher }, { queue }),
      )
      .catch((e) => e);
    expect(err).toMatchObject({ code: 'invalid_transition', status: 409 });
    await pool.withTenant(A, (tx) =>
      transition(tx, { entity: 'order', id: a, to: 'ready', actor: dispatcher }, { queue }),
    );
    expect(await statusOf(a)).toBe('ready');
  });
});

describe('transition: same transaction (events exactly once, rollback leaves nothing)', () => {
  it('writes the event exactly once even when two transitions race for the same row', async () => {
    const id = await newOrder(A, 'ORD-T13');
    const results = await Promise.allSettled([
      pool.withTenant(A, (tx) =>
        transition(tx, { entity: 'order', id, to: 'ready', actor: system }, { queue }),
      ),
      pool.withTenant(A, (tx) =>
        transition(tx, { entity: 'order', id, to: 'ready', actor: system }, { queue }),
      ),
    ]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const lost = results.find((r) => r.status === 'rejected') as PromiseRejectedResult;
    expect(lost.reason).toMatchObject({ code: 'invalid_transition', status: 409 });
    expect(await events(id)).toHaveLength(1);
    expect(await statusOf(id)).toBe('ready');
  });

  it('rolling back the surrounding transaction leaves no status change, no event, no job', async () => {
    const id = await newOrder(A, 'ORD-T14');
    const before = (await jobs()).length;
    await expect(
      pool.withTenant(A, async (tx) => {
        await transition(
          tx,
          {
            entity: 'order',
            id,
            to: 'ready',
            actor: system,
            sideEffects: [{ name: 'notify.whatsapp', data: { n: 1 } }],
          },
          { queue },
        );
        throw new Error('boom after transition');
      }),
    ).rejects.toThrow('boom after transition');
    expect(await statusOf(id)).toBe('new');
    expect(await events(id)).toHaveLength(0);
    expect(await jobs()).toHaveLength(before);
  });

  it('a failing side-effect enqueue rolls back the transition and its event', async () => {
    const id = await newOrder(A, 'ORD-T15');
    const broken = {
      send: async () => {
        throw new Error('queue down');
      },
    };
    await expect(
      pool.withTenant(A, (tx) =>
        transition(
          tx,
          { entity: 'order', id, to: 'ready', actor: system, sideEffects: [{ name: 'x' }] },
          { queue: broken },
        ),
      ),
    ).rejects.toThrow('queue down');
    expect(await statusOf(id)).toBe('new');
    expect(await events(id)).toHaveLength(0);
  });

  it('queues each side effect in the same tx, carrying company_id; only after a commit', async () => {
    const id = await newOrder(A, 'ORD-T16');
    const before = (await jobs()).length;
    await pool.withTenant(A, (tx) =>
      transition(
        tx,
        {
          entity: 'order',
          id,
          to: 'ready',
          actor: system,
          sideEffects: [
            { name: 'eta.update', data: { order_id: id } },
            { name: 'webhook.deliver', data: { type: 'order.ready' } },
          ],
        },
        { queue },
      ),
    );
    const added = (await jobs()).slice(before);
    expect(added.map((j) => j.name)).toEqual(['eta.update', 'webhook.deliver']);
    expect(added[0].data).toMatchObject({ company_id: A, order_id: id });
    expect(added[1].data).toMatchObject({ company_id: A, type: 'order.ready' });
  });
});
