// F-04 acceptance: every request transaction runs set_config('app.company_id', ...) and connects as raah_app;
// no query path can skip it. Real PostGIS only (needs TEST_DATABASE_ADMIN_URL).
//
// Contract for the implementation (packages/db/src/tenancy.ts):
//   createTenantPool(connectionString, opts?): pg.Pool whose every connection runs as role raah_app
//     (e.g. SET ROLE raah_app on connect), even when the URL's user is a superuser.
//   withTenant(pool, companyId, fn): BEGIN; set_config('app.company_id', companyId, true);
//     await fn(client); COMMIT (ROLLBACK on error). Rejects a missing / non-uuid companyId
//     BEFORE touching the database. The setting is transaction-local: it never leaks to the next
//     user of a pooled connection.
// Nothing else is exported that hands out an un-scoped client.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import * as tenancy from '../src/tenancy';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const admin = process.env.TEST_DATABASE_ADMIN_URL;
if (!admin) throw new Error('TEST_DATABASE_ADMIN_URL is not set');
const dbName = `raah_f04_ten_${process.pid}`;
const urlFor = (db: string) => {
  const u = new URL(admin);
  u.pathname = `/${db}`;
  return u.toString();
};
const dbUrl = urlFor(dbName);
const template = process.env.TEST_DATABASE_TEMPLATE ?? 'raah_agents_template';

const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';

let su: pg.Client; // superuser connection used only to seed and to count the truth
let pool: pg.Pool;

beforeAll(async () => {
  const c = new pg.Client({ connectionString: admin });
  await c.connect();
  await c.query(`DROP DATABASE IF EXISTS ${dbName} WITH (FORCE)`);
  await c.query(`CREATE DATABASE ${dbName} TEMPLATE ${template}`).catch(() => c.query(`CREATE DATABASE ${dbName}`));
  await c.end();
  const m = spawnSync('pnpm', ['--filter', '@raah/db', 'migrate', 'up'], {
    cwd: root,
    env: { ...process.env, DATABASE_URL: dbUrl },
    encoding: 'utf8',
  });
  expect(m.status, 'migrations must apply').toBe(0);

  su = new pg.Client({ connectionString: dbUrl });
  await su.connect();
  for (const [id, code] of [
    [A, 'acme-pune'],
    [B, 'bravo-pune'],
  ]) {
    await su.query(`INSERT INTO companies (id, code, name) VALUES ($1, $2, $2)`, [id, code]);
    await su.query(
      `INSERT INTO depots (company_id, number, code, name, location)
       VALUES ($1, 'D-1', 'hadapsar', 'Hadapsar', ST_GeogFromText('POINT(73.9259 18.5089)'))`,
      [id],
    );
    await su.query(`INSERT INTO outlets (company_id, number, name) VALUES ($1, 'O-1', 'Kirana ' || $2::text)`, [id, code]);
    await su.query(
      `INSERT INTO events (company_id, actor_type, entity_type, entity_id, event_type)
       VALUES ($1, 'system', 'outlet', gen_random_uuid(), 'outlet.created')`,
      [id],
    );
  }
  pool = tenancy.createTenantPool(dbUrl);
});

afterAll(async () => {
  await pool?.end();
  await su?.end();
  const c = new pg.Client({ connectionString: admin });
  await c.connect();
  await c.query(`DROP DATABASE IF EXISTS ${dbName} WITH (FORCE)`);
  await c.end();
});

const as = <T>(company: string, fn: (c: pg.PoolClient) => Promise<T>) => tenancy.withTenant(pool, company, fn);
const ident = (t: string) => pg.escapeIdentifier(t);

describe('role and setting', () => {
  it('runs as raah_app, not a superuser, with the tenant set transaction-locally', async () => {
    const r = await as(A, async (c) =>
      (
        await c.query(
          `SELECT current_user AS u, current_setting('app.company_id') AS cid,
                  (SELECT rolsuper OR rolbypassrls FROM pg_roles WHERE rolname = current_user) AS bypass`,
        )
      ).rows[0],
    );
    expect(r).toEqual({ u: 'raah_app', cid: A, bypass: false });
  });

  it('does not leak the tenant to the next user of the pooled connection', async () => {
    const single = tenancy.createTenantPool(dbUrl, { max: 1 });
    try {
      await tenancy.withTenant(single, A, async (c) => void (await c.query('SELECT 1')));
      const r = await tenancy.withTenant(single, B, async (c) => (await c.query(`SELECT app.company_id() AS c`)).rows[0]);
      expect(r.c).toBe(B);
      // a raw checkout of the same connection afterwards sees no tenant, and still runs as raah_app
      const raw = await single.connect();
      try {
        const x = (await raw.query(`SELECT app.company_id() AS c, current_user AS u`)).rows[0];
        expect(x).toEqual({ c: null, u: 'raah_app' });
        expect((await raw.query('SELECT count(*)::int AS n FROM outlets')).rows[0].n).toBe(0);
      } finally {
        raw.release();
      }
    } finally {
      await single.end();
    }
  });

  it('rolls back on error', async () => {
    await expect(
      as(A, async (c) => {
        await c.query(`UPDATE outlets SET name = 'changed'`);
        throw new Error('boom');
      }),
    ).rejects.toThrow('boom');
    const n = (await su.query(`SELECT count(*)::int AS n FROM outlets WHERE name = 'changed'`)).rows[0].n;
    expect(n).toBe(0);
  });
});

describe('missing or malformed tenant is refused', () => {
  it.each([
    ['empty', ''],
    ['not a uuid', 'abc'],
    ['sql-ish', `${A}'; --`],
  ])('withTenant rejects %s', async (_n, id) => {
    let called = false;
    await expect(as(id, async () => void (called = true))).rejects.toThrow();
    expect(called).toBe(false);
  });

  it.each([[undefined], [null]])('withTenant rejects %s', async (id) => {
    await expect(tenancy.withTenant(pool, id as unknown as string, async () => {})).rejects.toThrow();
  });

  it('a raw raah_app query with no tenant set returns 0 rows on tenant tables', async () => {
    const c = await pool.connect();
    try {
      for (const t of ['companies', 'depots', 'outlets', 'events']) {
        expect((await c.query(`SELECT count(*)::int AS n FROM ${t}`)).rows[0].n, t).toBe(0);
      }
    } finally {
      c.release();
    }
  });

  it('an unset tenant cannot write', async () => {
    const c = await pool.connect();
    try {
      await expect(c.query(`INSERT INTO outlets (company_id, number, name) VALUES ($1, 'O-9', 'x')`, [A])).rejects.toThrow(
        /row-level security/,
      );
    } finally {
      c.release();
    }
  });

  it('exposes no un-scoped client factory', () => {
    expect(Object.keys(tenancy).sort()).toEqual(['createTenantPool', 'withTenant']);
  });
});

describe('two companies, specific rows', () => {
  it('each company sees only its own rows', async () => {
    for (const [me, other] of [
      [A, B],
      [B, A],
    ]) {
      const r = await as(me, async (c) => ({
        outlets: (await c.query('SELECT company_id FROM outlets')).rows,
        depots: (await c.query('SELECT company_id FROM depots')).rows,
        companies: (await c.query('SELECT id FROM companies')).rows,
        events: (await c.query('SELECT company_id FROM events')).rows,
        other: (await c.query('SELECT count(*)::int AS n FROM outlets WHERE company_id = $1', [other])).rows[0].n,
      }));
      expect(r.outlets.map((x) => x.company_id)).toEqual([me]);
      expect(r.depots.map((x) => x.company_id)).toEqual([me]);
      expect(r.companies.map((x) => x.id)).toEqual([me]);
      expect(r.events.map((x) => x.company_id)).toEqual([me]);
      expect(r.other).toBe(0);
    }
  });

  it("cannot update or delete the other company's rows (0 rows affected)", async () => {
    const r = await as(A, async (c) => ({
      upd: (await c.query(`UPDATE outlets SET name = 'hacked' WHERE company_id = $1`, [B])).rowCount,
      del: (await c.query(`DELETE FROM depots WHERE company_id = $1`, [B])).rowCount,
      updCo: (await c.query(`UPDATE companies SET name = 'hacked' WHERE id = $1`, [B])).rowCount,
    }));
    expect(r).toEqual({ upd: 0, del: 0, updCo: 0 });
    const left = (await su.query(`SELECT count(*)::int AS n FROM outlets WHERE company_id = $1 AND name = 'hacked'`, [B])).rows[0].n;
    expect(left).toBe(0);
  });

  it('cannot insert a row for the other company, nor move a row into it', async () => {
    await expect(
      as(A, (c) => c.query(`INSERT INTO outlets (company_id, number, name) VALUES ($1, 'O-2', 'x')`, [B])),
    ).rejects.toThrow(/row-level security/);
    await expect(as(A, (c) => c.query(`UPDATE outlets SET company_id = $1`, [B]))).rejects.toThrow(/row-level security/);
    await expect(
      as(A, (c) =>
        c.query(
          `INSERT INTO events (company_id, actor_type, entity_type, entity_id, event_type)
           VALUES ($1, 'system', 'outlet', gen_random_uuid(), 'x')`,
          [B],
        ),
      ),
    ).rejects.toThrow(/row-level security/);
  });

  it('can write its own rows', async () => {
    const n = await as(A, async (c) => {
      await c.query(`INSERT INTO outlets (company_id, number, name) VALUES ($1, 'O-3', 'mine')`, [A]);
      return (await c.query(`SELECT count(*)::int AS n FROM outlets`)).rows[0].n;
    });
    expect(n).toBe(2);
    await su.query(`DELETE FROM outlets WHERE name = 'mine'`);
  });

  it('a tenant that does not exist sees nothing', async () => {
    const n = await as('33333333-3333-4333-8333-333333333333', async (c) =>
      (await c.query(`SELECT (SELECT count(*) FROM outlets)::int + (SELECT count(*) FROM depots)::int AS n`)).rows[0].n,
    );
    expect(n).toBe(0);
  });
});

describe('every table', () => {
  it('every tenant table has RLS enabled, and raah_app owns none of them', async () => {
    const { rows } = await su.query(
      `SELECT c.relname, c.relrowsecurity, pg_get_userbyid(c.relowner) AS owner
         FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public' AND c.relkind IN ('r','p')
          AND (c.relname = 'companies' OR EXISTS (SELECT 1 FROM pg_attribute a
                 WHERE a.attrelid = c.oid AND a.attname = 'company_id' AND NOT a.attisdropped))`,
    );
    expect(rows.length).toBeGreaterThan(30);
    expect(rows.filter((r) => !r.relrowsecurity).map((r) => r.relname)).toEqual([]);
    expect(rows.filter((r) => r.owner === 'raah_app')).toEqual([]);
  });

  it('for every table with a company_id: A sees exactly its rows, B none of A, no tenant none', async () => {
    const { rows: tables } = await su.query<{ t: string }>(
      `SELECT c.relname AS t FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
         JOIN pg_attribute a ON a.attrelid = c.oid AND a.attname = 'company_id' AND NOT a.attisdropped
        WHERE n.nspname = 'public' AND c.relkind IN ('r','p') ORDER BY 1`,
    );
    expect(tables.length).toBeGreaterThan(30);
    // rows with company_id NULL are global config defaults (readable by everyone); everything else is tenant data
    const counts = (t: string) =>
      `SELECT count(*) FILTER (WHERE company_id = $1)::int AS a, count(*) FILTER (WHERE company_id = $2)::int AS b,
              count(*) FILTER (WHERE company_id IS NULL)::int AS g FROM public.${ident(t)}`;
    for (const { t } of tables) {
      const truth = (await su.query(counts(t), [A, B])).rows[0];
      const seenA = await as(A, async (c) => (await c.query(counts(t), [A, B])).rows[0]);
      expect(seenA, `${t} as A`).toEqual({ a: truth.a, b: 0, g: truth.g });
      const seenB = await as(B, async (c) => (await c.query(counts(t), [A, B])).rows[0]);
      expect(seenB, `${t} as B`).toEqual({ a: 0, b: truth.b, g: truth.g });
      const c = await pool.connect();
      try {
        const none = (await c.query(`SELECT count(*) FILTER (WHERE company_id IS NOT NULL)::int AS n FROM public.${ident(t)}`)).rows[0].n;
        expect(none, `${t} with no tenant`).toBe(0);
      } finally {
        c.release();
      }
    }
  });
});
