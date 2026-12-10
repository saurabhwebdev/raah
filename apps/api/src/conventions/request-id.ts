import { randomBytes } from 'node:crypto';

const SAFE = /^[A-Za-z0-9_.-]{1,64}$/;

/** Keeps a sane incoming X-Request-Id, otherwise generates `req_<16 hex>`. */
export function resolveRequestId(headers: Record<string, string | string[] | undefined>): string {
  const h = headers['x-request-id'];
  const v = Array.isArray(h) ? h[0] : h;
  if (typeof v === 'string' && SAFE.test(v)) return v;
  return `req_${randomBytes(8).toString('hex')}`;
}
