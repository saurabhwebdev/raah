// F-02 smoke: needs `pnpm dev` stack running. GET /health checks db, osrm, vroom, storage.
import { describe, it, expect } from 'vitest';

const base = process.env.API_URL ?? 'http://127.0.0.1:3010';

describe('smoke: GET /health', () => {
  it('returns 200 with all four checks ok', async () => {
    const res = await fetch(`${base}/health`);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { status: string; checks: Record<string, { ok: boolean }> };
    expect(body.status).toBe('ok');
    for (const k of ['db', 'osrm', 'vroom', 'storage']) expect(body.checks[k]?.ok, k).toBe(true);
  });
});
