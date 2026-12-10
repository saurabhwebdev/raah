// Idempotency-Key middleware backed by the idempotency_keys table (RLS: per company). Keys live 24 h.
import { createHash } from 'node:crypto';
import type { TenantClient } from '../../../../packages/db/src/tenancy';
import { ApiError, validationError } from './errors';

export interface IdempotentRequest {
  key: string;
  method: string;
  path: string;
  body: unknown;
}
export interface StoredResponse {
  status: number;
  body: unknown;
}

function canonical(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(canonical);
  if (v && typeof v === 'object') {
    return Object.fromEntries(
      Object.entries(v as Record<string, unknown>)
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .map(([k, x]) => [k, canonical(x)]),
    );
  }
  return v;
}
export const hashBody = (body: unknown) =>
  createHash('sha256')
    .update(JSON.stringify(canonical(body ?? null)))
    .digest('hex');

const KEY_FORMAT = /^[\x21-\x7e]{1,255}$/; // printable ASCII, no spaces; keeps the btree row small

/**
 * `req.body` and the handler's response body must already be JSON-safe (money bigint paise serialised to
 * strings/numbers by the caller): JSON.stringify throws on bigint.
 *
 * Must run inside the caller's tenant transaction: the key row is claimed first (a concurrent request with the
 * same key blocks on the unique index until we commit, then replays), the handler runs, and the response is
 * stored in the same transaction. Handlers must signal failure by throwing (a returned non-2xx status is rejected
 * with `internal`). If the handler throws, the transaction rolls back and the key stays usable.
 */
export async function withIdempotency(
  client: TenantClient,
  req: IdempotentRequest,
  handler: () => Promise<StoredResponse>,
): Promise<StoredResponse & { replayed: boolean }> {
  if (!KEY_FORMAT.test(req.key)) {
    throw validationError({ 'idempotency-key': 'must be 1-255 printable ASCII characters' });
  }
  const hash = hashBody(req.body);
  await client.query(
    `DELETE FROM idempotency_keys WHERE key = $1 AND created_at < now() - interval '24 hours'`,
    [req.key],
  );
  const claimed = await client.query(
    `INSERT INTO idempotency_keys (company_id, key, method, path, request_hash)
     VALUES (app.company_id(), $1, $2, $3, $4) ON CONFLICT (company_id, key) DO NOTHING RETURNING key`,
    [req.key, req.method, req.path, hash],
  );
  if (claimed.rowCount === 1) {
    const res = await handler();
    // Only successful responses are stored (04-api). Handlers signal failure by throwing an ApiError; a returned
    // non-2xx is a programming error, so roll back (nothing stored, key stays usable) instead of replaying it.
    if (!Number.isInteger(res.status) || res.status < 200 || res.status > 299) {
      throw new ApiError(
        'internal',
        'Idempotent handlers must throw on failure, not return a non-2xx response',
      );
    }
    await client.query(
      `UPDATE idempotency_keys SET response_status = $2, response_body = $3::jsonb WHERE key = $1`,
      [req.key, res.status, JSON.stringify(res.body ?? null)],
    );
    return { ...res, replayed: false };
  }
  const row = (
    await client.query(
      `SELECT method, path, request_hash, response_status, response_body FROM idempotency_keys WHERE key = $1`,
      [req.key],
    )
  ).rows[0];
  if (!row || row.request_hash !== hash || row.method !== req.method || row.path !== req.path) {
    throw new ApiError('idempotency_mismatch', 'Idempotency-Key was already used with a different request');
  }
  return { status: row.response_status, body: row.response_body, replayed: true };
}
