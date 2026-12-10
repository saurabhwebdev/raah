import { describe, it, expect } from 'vitest';
import pg from 'pg';
import { createPool } from '../src/probes';
import { checkHealth } from '../src/health';

describe('createPool', () => {
  it('has an error listener so a dropped idle connection cannot crash the process', () => {
    const pool = createPool('postgres://u:p@127.0.0.1:1/x');
    expect(pool.listenerCount('error')).toBeGreaterThan(0);
  });
});

const url = process.env.TEST_DATABASE_URL;
describe.skipIf(!url)('db probe against real PostGIS', () => {
  it('recovers after its own idle backend is terminated', async () => {
    const pool = createPool(url as string);
    try {
      const probe = async () => void (await pool.query('select 1'));
      const {
        rows: [{ pid }],
      } = await pool.query('select pg_backend_pid() as pid');
      const admin = new pg.Client({ connectionString: url });
      await admin.connect();
      await admin.query('select pg_terminate_backend($1)', [pid]);
      await admin.end();
      await new Promise((r) => setTimeout(r, 300));
      const r = await checkHealth({
        db: probe,
        osrm: async () => {},
        vroom: async () => {},
        storage: async () => {},
      });
      expect(r.checks.db.ok).toBe(true);
    } finally {
      await pool.end();
    }
  });
});
