import { describe, it, expect } from 'vitest';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createApp } from '../src/app';

const ok = async () => undefined;
const fail = async () => {
  throw new Error('down');
};

async function withApp<T>(probes: Parameters<typeof createApp>[0], fn: (base: string) => Promise<T>) {
  const server = createServer(createApp(probes));
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  try {
    return await fn(`http://127.0.0.1:${(server.address() as AddressInfo).port}`);
  } finally {
    await new Promise((r) => server.close(r));
  }
}

describe('createApp', () => {
  it('GET /health returns 200 JSON when all probes are ok', () =>
    withApp({ db: ok, osrm: ok, vroom: ok, storage: ok }, async (base) => {
      const res = await fetch(`${base}/health`);
      expect(res.status).toBe(200);
      expect(res.headers.get('content-type')).toMatch(/application\/json/);
      expect(((await res.json()) as { status: string }).status).toBe('ok');
    }));

  it('returns 503 with status error when any probe fails', () =>
    withApp({ db: ok, osrm: ok, vroom: ok, storage: fail }, async (base) => {
      const res = await fetch(`${base}/health`);
      expect(res.status).toBe(503);
      const body = (await res.json()) as { status: string; checks: { storage: { ok: boolean } } };
      expect(body.status).toBe('error');
      expect(body.checks.storage.ok).toBe(false);
    }));

  it('ignores the query string on /health', () =>
    withApp({ db: ok, osrm: ok, vroom: ok, storage: ok }, async (base) => {
      expect((await fetch(`${base}/health?x=1`)).status).toBe(200);
    }));

  it('returns 404 JSON for other paths and methods', () =>
    withApp({ db: ok, osrm: ok, vroom: ok, storage: ok }, async (base) => {
      const a = await fetch(`${base}/nope`);
      expect(a.status).toBe(404);
      expect(a.headers.get('content-type')).toMatch(/application\/json/);
      expect((await fetch(`${base}/health`, { method: 'POST' })).status).toBe(404);
    }));
});
