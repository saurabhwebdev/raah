// F-09: conventions wired into createApp: every response carries X-Request-Id; errors use the documented body.
import { describe, expect, it } from 'vitest';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createApp } from '../../src/app';

const ok = async () => undefined;
async function withApp<T>(fn: (base: string) => Promise<T>) {
  const server = createServer(createApp({ db: ok, osrm: ok, vroom: ok, storage: ok }));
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
