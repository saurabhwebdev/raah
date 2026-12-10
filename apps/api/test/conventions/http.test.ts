// F-09: conventions wired into createApp: every response carries X-Request-Id; errors use the documented body.
import { describe, expect, it } from 'vitest';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createApp, type Routes } from '../../src/app';
import { ApiError } from '../../src/conventions/errors';
import { createRateLimiter, enforceRateLimit } from '../../src/conventions/rate-limit';

const ok = async () => undefined;
async function withApp<T>(fn: (base: string) => Promise<T>, routes: Routes = {}) {
  const server = createServer(createApp({ db: ok, osrm: ok, vroom: ok, storage: ok }, routes));
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  try {
    return await fn(`http://127.0.0.1:${(server.address() as AddressInfo).port}`);
  } finally {
    await new Promise((r) => server.close(r));
  }
}

describe('request ids and error body over HTTP', () => {
  it('adds X-Request-Id to successful responses', () =>
    withApp(async (base) => {
      const res = await fetch(`${base}/health`);
      expect(res.headers.get('x-request-id')).toMatch(/^req_/);
    }));

  it('echoes a client-supplied X-Request-Id', () =>
    withApp(async (base) => {
      const res = await fetch(`${base}/health`, { headers: { 'x-request-id': 'req_from-client-42' } });
      expect(res.headers.get('x-request-id')).toBe('req_from-client-42');
    }));

  it('404 uses { error: { code, message, details, request_id } } with the same request id as the header', () =>
    withApp(async (base) => {
      const res = await fetch(`${base}/nope`);
      expect(res.status).toBe(404);
      const body = (await res.json()) as { error: Record<string, unknown> };
      expect(body.error.code).toBe('not_found');
      expect(typeof body.error.message).toBe('string');
      expect(body.error.details).toEqual({});
      expect(body.error.request_id).toBe(res.headers.get('x-request-id'));
    }));
});

describe('rate limiting over HTTP', () => {
  it('enforceRateLimit throws rate_limited with an integer retry_after_seconds', () => {
    const rl = createRateLimiter({ now: () => 1_000_000 });
    const subject = { kind: 'user', id: 'u1', write: true } as const;
    for (let i = 0; i < 120; i++) enforceRateLimit(rl, subject);
    let err: unknown;
    try {
      enforceRateLimit(rl, subject);
    } catch (e) {
      err = e;
    }
    expect(err).toBeInstanceOf(ApiError);
    const e = err as ApiError;
    expect(e.code).toBe('rate_limited');
    expect(Number.isInteger(e.details.retry_after_seconds)).toBe(true);
    expect(e.details.retry_after_seconds as number).toBeGreaterThanOrEqual(1);
  });

  it('a 429 from a route carries Retry-After and the documented body', () =>
    withApp(
      async (base) => {
        const res = await fetch(`${base}/limited`);
        expect(res.status).toBe(429);
        expect(res.headers.get('retry-after')).toBe('17');
        const body = (await res.json()) as {
          error: { code: string; details: Record<string, unknown>; request_id: string };
        };
        expect(body.error.code).toBe('rate_limited');
        expect(body.error.details.retry_after_seconds).toBe(17);
        expect(body.error.request_id).toBe(res.headers.get('x-request-id'));
      },
      {
        '/limited': async () => {
          throw new ApiError('rate_limited', 'Too many requests', { retry_after_seconds: 17 });
        },
      },
    ));
});
