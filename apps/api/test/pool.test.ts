import { describe, it, expect } from 'vitest';
import pg from 'pg';
import { createPool, createProbes } from '../src/probes';
import { checkHealth } from '../src/health';

describe('createPool', () => {
  it('has an error listener so a dropped idle connection cannot crash the process', () => {
    const pool = createPool('postgres://u:p@127.0.0.1:1/x');
    expect(pool.listenerCount('error')).toBeGreaterThan(0);
  });
});

const url = process.env.TEST_DATABASE_URL;
describe.skipIf(!url)('db probe against real PostGIS', () => {
  it('survives pg_terminate_backend of an idle pooled client and reports db', async () => {
    const probes = createProbes({ DATABASE_URL: url } as NodeJS.ProcessEnv);
    await probes.db(); // leaves an idle pooled client
    const admin = new pg.Client({ connectionString: url });
    await admin.connect();
    await admin.query(
      'select pg_terminate_backend(pid) from pg_stat_activity where pid <> pg_backend_pid() and datname = current_database()',
    );
    await admin.end();
    await new Promise((r) => setTimeout(r, 300));
    const r = await checkHealth({
      ...probes,
      osrm: async () => {},
      vroom: async () => {},
      storage: async () => {},
    });
    expect(r.checks).toHaveProperty('db');
  });
});
