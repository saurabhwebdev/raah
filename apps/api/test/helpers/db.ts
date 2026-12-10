// Real-PostGIS harness for F-09 DB tests: a throwaway database (from the template) migrated to head,
// two companies, and a tenant pool that logs in as a non-owner LOGIN role (member of raah_app only).
import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { createTenantPool, type TenantPool } from '../../../../packages/db/src/tenancy';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..');
export const COMPANY_A = '11111111-1111-4111-8111-111111111111';
export const COMPANY_B = '22222222-2222-4222-8222-222222222222';

export interface TestDb {
  pool: TenantPool;
  su: pg.Client; // superuser, for seeding and for reading the truth
  drop(): Promise<void>;
}

export async function createTestDb(tag: string): Promise<TestDb> {
  const admin = process.env.TEST_DATABASE_ADMIN_URL;
  if (!admin) throw new Error('TEST_DATABASE_ADMIN_URL is not set');
  const dbName = `raah_f09_${tag}_${process.pid}`;
  const loginRole = `raah_login_f09_${tag}_${process.pid}`;
  const loginPw = `pw${process.pid}${Date.now()}`;
  const urlFor = (db: string) => {
    const u = new URL(admin);
    u.pathname = `/${db}`;
    return u.toString();
  };
  const template = process.env.TEST_DATABASE_TEMPLATE ?? 'raah_agents_template';

  const c = new pg.Client({ connectionString: admin });
  await c.connect();
  await c.query(`DROP DATABASE IF EXISTS ${dbName} WITH (FORCE)`);
  await c
    .query(`CREATE DATABASE ${dbName} TEMPLATE ${template}`)
    .catch(() => c.query(`CREATE DATABASE ${dbName}`));
  await c.query(`DROP ROLE IF EXISTS ${loginRole}`);
  await c.query(`CREATE ROLE ${loginRole} LOGIN PASSWORD '${loginPw}'`);
  await c.end();

  const dbUrl = urlFor(dbName);
  const m = spawnSync('pnpm', ['--filter', '@raah/db', 'migrate', 'up'], {
    cwd: root,
    env: { ...process.env, DATABASE_URL: dbUrl },
    encoding: 'utf8',
  });
  if (m.status !== 0) throw new Error('migrations must apply');

  const su = new pg.Client({ connectionString: dbUrl });
  await su.connect();
  for (const [id, code] of [
    [COMPANY_A, 'acme-pune'],
    [COMPANY_B, 'bravo-pune'],
  ]) {
    await su.query(`INSERT INTO companies (id, code, name) VALUES ($1, $2, $2)`, [id, code]);
  }
  await su.query(`GRANT raah_app TO ${loginRole}`);
  const lu = new URL(dbUrl);
  lu.username = loginRole;
  lu.password = loginPw;
  const pool = createTenantPool(lu.toString());

  return {
    pool,
    su,
    async drop() {
      await pool.end();
      await su.end();
      const d = new pg.Client({ connectionString: admin });
      await d.connect();
      await d.query(`DROP DATABASE IF EXISTS ${dbName} WITH (FORCE)`);
      await d.query(`DROP ROLE IF EXISTS ${loginRole}`);
      await d.end();
    },
  };
}
