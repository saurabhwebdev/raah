// F-02 unit: /health aggregates db, osrm, vroom, storage probes.
import { describe, it, expect } from 'vitest';
import { checkHealth } from '../src/health';

const ok = async () => undefined;
const fail = async () => {
  throw new Error('down');
};

describe('checkHealth', () => {
  it('reports ok when all four dependencies respond', async () => {
    const r = await checkHealth({ db: ok, osrm: ok, vroom: ok, storage: ok });
    expect(r.status).toBe('ok');
    expect(Object.keys(r.checks).sort()).toEqual(['db', 'osrm', 'storage', 'vroom']);
    for (const c of Object.values(r.checks)) expect(c.ok).toBe(true);
  });

  it.each(['db', 'osrm', 'vroom', 'storage'] as const)('reports degraded when %s is down', async (name) => {
    const probes = { db: ok, osrm: ok, vroom: ok, storage: ok, [name]: fail };
    const r = await checkHealth(probes);
    expect(r.status).toBe('error');
    expect(r.checks[name].ok).toBe(false);
  });

  it('does not leak error details such as connection strings', async () => {
    const r = await checkHealth({
      db: async () => {
        throw new Error('postgres://user:secret@host/db');
      },
      osrm: ok,
      vroom: ok,
      storage: ok,
    });
    expect(JSON.stringify(r)).not.toContain('secret');
  });
});
