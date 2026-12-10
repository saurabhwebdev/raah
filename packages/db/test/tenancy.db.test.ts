// F-04 acceptance: every request transaction runs set_config('app.company_id', ...) and connects as raah_app;
// no query path can skip it. Real PostGIS only (needs TEST_DATABASE_ADMIN_URL).
//
// Contract for the implementation (packages/db/src/tenancy.ts):
//   createTenantPool(connectionString, opts?): { withTenant(companyId, fn), end() } (no raw query/connect).
//     The URL's user must be a LOGIN role that is only a member of raah_app; superuser / BYPASSRLS /
//     table-owner logins are refused at runtime (they could SET ROLE NONE out of RLS).
//   pool.withTenant(companyId, fn): BEGIN; set_config('app.company_id', companyId, true);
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
let pool: tenancy.TenantPool;
let raw: pg.Pool; // raah_app-scoped raw pool, only to observe the no-tenant case
const loginRole = `raah_login_f04_${process.pid}`;
const loginPw = `pw${process.pid}${Date.now()}`;
// The app's identity: a LOGIN role that owns nothing and is only a member of raah_app. Creating it needs
// CREATEROLE (CI's admin has it). Without it the suite FAILS (it is the tenant-leak security gate); the only
// way to skip is the explicit opt-out RAAH_SKIP_TENANCY_DB_TESTS=1, which CI must never set.
let loginUrl = '';
// Better Auth's identity (F-04b): a LOGIN role that is only a member of raah_auth.
const authLoginRole = `raah_authlogin_f04b_${process.pid}`;
let authLoginUrl = '';
{
  const c = new pg.Client({ connectionString: admin });
  await c.connect();
  try {
    await c.query(`DROP ROLE IF EXISTS ${loginRole}`);
    await c.query(`CREATE ROLE ${loginRole} LOGIN PASSWORD '${loginPw}'`);
    const lu = new URL(dbUrl);
    lu.username = loginRole;
    lu.password = loginPw;
    loginUrl = lu.toString();
    await c.query(`DROP ROLE IF EXISTS ${authLoginRole}`);
    await c.query(`CREATE ROLE ${authLoginRole} LOGIN PASSWORD '${loginPw}'`);
    const au = new URL(dbUrl);
    au.username = authLoginRole;
    au.password = loginPw;
    authLoginUrl = au.toString();
  } catch (e) {
    if (process.env.RAAH_SKIP_TENANCY_DB_TESTS !== '1') {
      throw new Error(
        `tenancy DB tests cannot run: TEST_DATABASE_ADMIN_URL cannot create roles (${(e as Error).message})`,
      );
    }
    console.warn('SKIPPING tenancy DB tests (RAAH_SKIP_TENANCY_DB_TESTS=1)');
  } finally {
    await c.end();
  }
}
const describeL = loginUrl ? describe : describe.skip;

beforeAll(async () => {
  const c = new pg.Client({ connectionString: admin });
  await c.connect();
  await c.query(`DROP DATABASE IF EXISTS ${dbName} WITH (FORCE)`);
  await c
    .query(`CREATE DATABASE ${dbName} TEMPLATE ${template}`)
    .catch(() => c.query(`CREATE DATABASE ${dbName}`));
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
    await su.query(
      `INSERT INTO outlets (company_id, number, name) VALUES ($1, 'O-1', 'Kirana ' || $2::text)`,
      [id, code],
    );
    await su.query(
      `INSERT INTO events (company_id, actor_type, entity_type, entity_id, event_type)
       VALUES ($1, 'system', 'outlet', gen_random_uuid(), 'outlet.created')`,
      [id],
    );
  }
  // the app's identity: a LOGIN role that owns nothing and is only a member of raah_app
  if (!loginUrl) return;
  await su.query(`GRANT raah_app TO ${loginRole}`);
  await su.query(`GRANT raah_auth TO ${authLoginRole}`);
  pool = tenancy.createTenantPool(loginUrl);
  raw = new pg.Pool({ connectionString: loginUrl, options: '-c role=raah_app' });
});

afterAll(async () => {
  await pool?.end();
  await raw?.end();
  await su?.end();
  const c = new pg.Client({ connectionString: admin });
  await c.connect();
  await c.query(`DROP DATABASE IF EXISTS ${dbName} WITH (FORCE)`);
  if (loginUrl) await c.query(`DROP ROLE IF EXISTS ${loginRole}`);
  if (authLoginUrl) await c.query(`DROP ROLE IF EXISTS ${authLoginRole}`);
  await c.end();
});

const as = <T>(company: string, fn: (c: tenancy.TenantClient) => Promise<T>) => pool.withTenant(company, fn);
const ident = (t: string) => pg.escapeIdentifier(t);

describeL('role and setting', () => {
  it('runs as raah_app, not a superuser, with the tenant set transaction-locally', async () => {
    const r = await as(
      A,
      async (c) =>
        (
          await c.query(
            `SELECT current_user AS u, current_setting('app.company_id') AS cid,
                  (SELECT rolsuper OR rolbypassrls FROM pg_roles WHERE rolname = current_user) AS bypass`,
          )
        ).rows[0],
    );
    expect(r).toEqual({ u: 'raah_app', cid: A, bypass: false });
  });

  it('does not leak session-level tenant state to the next user of the pooled connection', async () => {
    const single = tenancy.createTenantPool(loginUrl, { max: 1 });
    try {
      // fn sets the tenant at SESSION level (the leak vector)
      await single.withTenant(
        A,
        async (c) => void (await c.query(`SELECT set_config('app.company_id', $1, false)`, [A])),
      );
      // next user: after fn's own ROLLBACK only session-level state is visible; it must be empty
      let seen: { c: string | null; u: string } | undefined;
      await single
        .withTenant(B, async (c) => {
          await c.query('ROLLBACK');
          seen = (await c.query(`SELECT current_setting('app.company_id', true) AS c, current_user AS u`))
            .rows[0];
        })
        .catch(() => {}); // fn rolled back its own tenant setting: withTenant rightly refuses to commit
      expect(seen!.c === null || seen!.c === '').toBe(true);
      expect(seen!.u).toBe('raah_app');
      const r = await single.withTenant(
        B,
        async (c) => (await c.query(`SELECT app.company_id() AS c`)).rows[0],
      );
      expect(r.c).toBe(B);
    } finally {
      await single.end();
    }
  });

  it('reuses a pooled connection: repeated plain withTenant calls on a max:1 pool all work', async () => {
    const single = tenancy.createTenantPool(loginUrl, { max: 1 });
    try {
      for (const id of [A, B, A, B, A]) {
        const r = await single.withTenant(
          id,
          async (c) => (await c.query('SELECT app.company_id() AS c, current_user::text AS u')).rows[0],
        );
        expect(r).toEqual({ c: id, u: 'raah_app' });
      }
    } finally {
      await single.end();
    }
  });

  it('fails and rolls back when fn switches the tenant mid-transaction', async () => {
    await expect(
      as(A, async (c) => {
        await c.query(`SELECT set_config('app.company_id', $1, true)`, [B]);
        await c.query(`UPDATE outlets SET name = 'switched'`);
      }),
    ).rejects.toThrow(/app.company_id was changed/);
    expect((await su.query(`SELECT count(*)::int AS n FROM outlets WHERE name = 'switched'`)).rows[0].n).toBe(
      0,
    );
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

describeL('no query path can skip RLS', () => {
  const escapes = [
    'SET ROLE NONE',
    'RESET ROLE',
    'SET SESSION AUTHORIZATION DEFAULT',
    `SELECT set_config('role', 'none', false)`,
  ];
  it.each(escapes)(
    '%s inside withTenant errors or still sees only own rows, and does not poison the pool',
    async (stmt) => {
      const single = tenancy.createTenantPool(loginUrl, { max: 1 });
      try {
        let seen: number | undefined;
        try {
          await single.withTenant(A, async (c) => {
            await c.query(stmt).catch(() => {});
            seen = (await c.query(`SELECT count(*)::int AS n FROM companies`)).rows[0].n;
          });
        } catch {
          /* refusing is fine */
        }
        if (seen !== undefined) expect(seen).toBe(1);
        // the next checkout of the (single) connection is raah_app and sees only its tenant
        const r = await single.withTenant(B, async (c) => ({
          u: (await c.query('SELECT current_user::text AS u')).rows[0].u,
          ids: (await c.query('SELECT id FROM companies')).rows.map((x) => x.id),
        }));
        expect(r).toEqual({ u: 'raah_app', ids: [B] });
      } finally {
        await single.end();
      }
    },
  );

  it('SET ROLE NONE makes withTenant fail (the role is verified before COMMIT)', async () => {
    await expect(as(A, (c) => c.query('SET ROLE NONE'))).rejects.toThrow(/role changed/);
  });

  it.each([
    ['superuser / owner login', () => admin],
    ['owner login via TEST_DATABASE_URL', () => process.env.TEST_DATABASE_URL],
  ])('refuses a %s', async (_n, url) => {
    const u = url();
    if (!u) return;
    const du = new URL(u);
    du.pathname = `/${dbName}`;
    const bad = tenancy.createTenantPool(du.toString());
    try {
      let called = false;
      await expect(bad.withTenant(A, async () => void (called = true))).rejects.toThrow(/refusing to run/);
      // the guard runs before fn: user code never executes under an RLS-bypassing identity
      expect(called).toBe(false);
    } finally {
      await bad.end();
    }
  });

  it('rejects a connection string (or config) that sets `options`', () => {
    expect(() => tenancy.createTenantPool(`${loginUrl}?options=-c%20search_path%3Dpublic`)).toThrow(
      /options/,
    );
    expect(() => tenancy.createTenantPool(loginUrl, { options: '-c x=1' } as never)).toThrow(/options/);
  });

  it('reports failure when fn swallowed an error and the transaction was aborted', async () => {
    await expect(
      as(A, async (c) => {
        await c.query(`UPDATE outlets SET name = 'lost'`);
        await c.query('SELECT 1/0').catch(() => {});
        return 'ok';
      }),
    ).rejects.toThrow(/rolled back/);
    expect((await su.query(`SELECT count(*)::int AS n FROM outlets WHERE name = 'lost'`)).rows[0].n).toBe(0);
  });
});

describeL('missing or malformed tenant is refused', () => {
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
    await expect(pool.withTenant(id as unknown as string, async () => {})).rejects.toThrow();
  });

  it('a raw raah_app query with no tenant set returns 0 rows on tenant tables', async () => {
    const c = await raw.connect();
    try {
      for (const t of ['companies', 'depots', 'outlets', 'events']) {
        expect((await c.query(`SELECT count(*)::int AS n FROM ${t}`)).rows[0].n, t).toBe(0);
      }
    } finally {
      c.release();
    }
  });

  it('an unset tenant cannot write', async () => {
    const c = await raw.connect();
    try {
      await expect(
        c.query(`INSERT INTO outlets (company_id, number, name) VALUES ($1, 'O-9', 'x')`, [A]),
      ).rejects.toThrow(/row-level security/);
    } finally {
      c.release();
    }
  });

  it('exposes no un-scoped client factory, neither from the module nor from the pool handle', () => {
    expect(Object.keys(tenancy).sort()).toEqual(['createTenantPool']);
    expect(Object.keys(pool).sort()).toEqual(['end', 'withTenant']);
    expect((pool as unknown as Record<string, unknown>).query).toBeUndefined();
    expect((pool as unknown as Record<string, unknown>).connect).toBeUndefined();
  });

  it('the client handed to fn cannot be used after the transaction ended', async () => {
    let kept: tenancy.TenantClient | undefined;
    await as(A, async (c) => void (kept = c));
    await expect(kept!.query('SELECT 1')).rejects.toThrow(/transaction has ended/);
  });
});

describeL('two companies, specific rows', () => {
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
        other: (await c.query('SELECT count(*)::int AS n FROM outlets WHERE company_id = $1', [other]))
          .rows[0].n,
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
    const left = (
      await su.query(`SELECT count(*)::int AS n FROM outlets WHERE company_id = $1 AND name = 'hacked'`, [B])
    ).rows[0].n;
    expect(left).toBe(0);
  });

  it('cannot insert a row for the other company, nor move a row into it', async () => {
    await expect(
      as(A, (c) => c.query(`INSERT INTO outlets (company_id, number, name) VALUES ($1, 'O-2', 'x')`, [B])),
    ).rejects.toThrow(/row-level security/);
    await expect(as(A, (c) => c.query(`UPDATE outlets SET company_id = $1`, [B]))).rejects.toThrow(
      /row-level security/,
    );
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
    const n = await as(
      '33333333-3333-4333-8333-333333333333',
      async (c) =>
        (
          await c.query(
            `SELECT (SELECT count(*) FROM outlets)::int + (SELECT count(*) FROM depots)::int AS n`,
          )
        ).rows[0].n,
    );
    expect(n).toBe(0);
  });
});

describeL('every table', () => {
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

  // NOTE: only some tables are seeded, so {a:0,b:0} passes for the rest. This test depends on the exact-policy
  // test below for structural coverage; do not delete that one.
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
      const c = await raw.connect();
      try {
        const none = (
          await c.query(
            `SELECT count(*) FILTER (WHERE company_id IS NOT NULL)::int AS n FROM public.${ident(t)}`,
          )
        ).rows[0].n;
        expect(none, `${t} with no tenant`).toBe(0);
      } finally {
        c.release();
      }
    }
  });

  it('for every table with a company_id: inserting a row for the other company fails on RLS', async () => {
    const { rows: tables } = await su.query<{ t: string }>(
      `SELECT c.relname AS t FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
         JOIN pg_attribute a ON a.attrelid = c.oid AND a.attname = 'company_id' AND NOT a.attisdropped
        WHERE n.nspname = 'public' AND c.relkind IN ('r','p') ORDER BY 1`,
    );
    for (const { t } of tables) {
      // WITH CHECK is evaluated before NOT NULL / CHECK constraints, so no per-table fixture is needed
      await expect(
        as(A, async (c) => {
          await c.query('SAVEPOINT s');
          await c.query(`INSERT INTO public.${ident(t)} (company_id) VALUES ($1)`, [B]);
        }),
        `insert into ${t} for B as A`,
      ).rejects.toThrow(/row-level security/);
    }
  });

  it('policy catalog: every table with a company_id (and companies) has only company-scoped policies, none USING (true)', async () => {
    const { rows } = await su.query(
      `SELECT c.relname AS t, p.polname, pg_get_expr(p.polqual, p.polrelid) AS qual,
              pg_get_expr(p.polwithcheck, p.polrelid) AS chk, p.polcmd
         FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
         LEFT JOIN pg_policy p ON p.polrelid = c.oid
        WHERE n.nspname = 'public' AND c.relkind IN ('r','p')
          AND (c.relname = 'companies' OR EXISTS (SELECT 1 FROM pg_attribute a
                 WHERE a.attrelid = c.oid AND a.attname = 'company_id' AND NOT a.attisdropped))`,
    );
    const byTable = new Map<string, typeof rows>();
    for (const r of rows) byTable.set(r.t, [...(byTable.get(r.t) ?? []), r]);
    expect(byTable.size).toBeGreaterThan(30);
    const configTables = new Set([
      'status_definitions',
      'status_transitions',
      'failure_reasons',
      'payment_types',
    ]);
    const problems: string[] = [];
    for (const [t, ps] of byTable) {
      const real = ps.filter((p) => p.polname);
      if (real.length === 0) problems.push(`${t}: no policy`);
      for (const p of real) {
        const exprs = [p.qual, p.chk].filter(Boolean) as string[];
        if (exprs.some((e) => /^\(?true\)?$/i.test(e.trim())))
          problems.push(`${t}.${p.polname}: permissive (true)`);
        const own = t === 'companies' ? '(id = app.company_id())' : '(company_id = app.company_id())';
        const readDefaults = '((company_id IS NULL) OR (company_id = app.company_id()))';
        const isConfigRead = p.polcmd === 'r' && configTables.has(t);
        const want = isConfigRead ? readDefaults : own;
        // exact expressions (a loose regex would accept e.g. company_id IS NOT NULL)
        if (p.qual !== want) problems.push(`${t}.${p.polname}: qual ${p.qual} != ${want}`);
        if (!isConfigRead && p.chk !== own) problems.push(`${t}.${p.polname}: with check ${p.chk} != ${own}`);
        if (isConfigRead && p.chk) problems.push(`${t}.${p.polname}: unexpected with check`);
      }
    }
    expect(problems).toEqual([]);
  });

  // Every table raah_app can touch, in every schema, must have RLS or be on this explicit allow-list of global
  // tables. A new table that misses RLS fails here instead of escaping the tenant-leak suite.
  // auth.* is NOT allow-listed: raah_app has no privileges there (F-04b, #49); Better Auth uses raah_auth.
  const GLOBAL_NO_RLS = new Set([
    'public.spatial_ref_sys', // PostGIS reference data, not tenant data
    'public.geography_columns', // PostGIS catalog views
    'public.geometry_columns',
  ]);
  it('every table raah_app has any privilege on has RLS, or is on the explicit global allow-list', async () => {
    const { rows } = await su.query(
      `SELECT n.nspname || '.' || c.relname AS t, c.relrowsecurity AS rls
         FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE c.relkind IN ('r','p','v','m','f')
          AND n.nspname NOT IN ('pg_catalog','information_schema') AND n.nspname NOT LIKE 'pg_toast%'
          AND has_any_column_privilege('raah_app', c.oid, 'SELECT,INSERT,UPDATE,REFERENCES')
          AND NOT (c.relispartition)`,
    );
    expect(rows.length).toBeGreaterThan(30);
    const unprotected = rows.filter((r) => !r.rls && !GLOBAL_NO_RLS.has(r.t)).map((r) => r.t);
    expect(unprotected).toEqual([]);
    // the allow-list must not go stale
    const seen = new Set(rows.map((r) => r.t));
    expect([...GLOBAL_NO_RLS].filter((t) => !seen.has(t) && t !== 'public.spatial_ref_sys')).toEqual([]);
  });
});

// F-04b (#49): Better Auth gets its own role (raah_auth); raah_app must not touch auth.* at all.
const AUTH_TABLES = ['user', 'session', 'account', 'verification'];

describeL('raah_app has no access to auth.*', () => {
  it.each(AUTH_TABLES)('SELECT from auth.%s inside withTenant fails with permission denied', async (t) => {
    await expect(as(A, (c) => c.query(`SELECT * FROM auth.${ident(t)}`))).rejects.toThrow(
      /permission denied/,
    );
  });

  it.each(AUTH_TABLES)(
    'INSERT/UPDATE/DELETE on auth.%s inside withTenant fail with permission denied',
    async (t) => {
      for (const sql of [
        `INSERT INTO auth.${ident(t)} DEFAULT VALUES`,
        `UPDATE auth.${ident(t)} SET id = id`,
        `DELETE FROM auth.${ident(t)}`,
        `TRUNCATE auth.${ident(t)}`,
      ]) {
        await expect(
          as(A, (c) => c.query(sql)),
          sql,
        ).rejects.toThrow(/permission denied/);
      }
    },
  );

  it('the catalog shows no privilege of any kind for raah_app on any auth table or column', async () => {
    const { rows } = await su.query(
      `SELECT c.relname,
              has_table_privilege('raah_app', c.oid, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER') AS tbl,
              has_any_column_privilege('raah_app', c.oid, 'SELECT,INSERT,UPDATE,REFERENCES') AS col
         FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'auth' AND c.relkind IN ('r','p','v','m','f')`,
    );
    expect(rows.map((r) => r.relname).sort()).toEqual(expect.arrayContaining([...AUTH_TABLES].sort()));
    expect(rows.filter((r) => r.tbl || r.col).map((r) => r.relname)).toEqual([]);
  });

  it('raah_app has no CREATE on schema auth', async () => {
    const r = await su.query(`SELECT has_schema_privilege('raah_app', 'auth', 'CREATE') AS c`);
    expect(r.rows[0].c).toBe(false);
  });
});

describeL('the Better Auth role (raah_auth)', () => {
  // run a callback as raah_auth in a rolled-back transaction, through Better Auth's own login role (a member of
  // raah_auth only). Not via the admin connection: a non-superuser CREATEROLE admin cannot SET ROLE to roles it
  // created on PG16 (no SET option), and the login role is how Better Auth really connects.
  const asAuth = async <T>(fn: (c: pg.Client) => Promise<T>): Promise<T> => {
    const c = new pg.Client({ connectionString: authLoginUrl });
    await c.connect();
    try {
      await c.query('BEGIN');
      await c.query('SET LOCAL ROLE raah_auth');
      return await fn(c);
    } finally {
      await c.query('ROLLBACK').catch(() => undefined);
      await c.end();
    }
  };

  it('exists, is NOLOGIN-or-login but not superuser / BYPASSRLS / CREATEROLE, and is distinct from raah_app', async () => {
    const r = await su.query(
      `SELECT rolsuper, rolbypassrls, rolcreaterole, rolcreatedb FROM pg_roles WHERE rolname = 'raah_auth'`,
    );
    expect(r.rows).toEqual([
      { rolsuper: false, rolbypassrls: false, rolcreaterole: false, rolcreatedb: false },
    ]);
    const m = await su.query(
      `SELECT pg_has_role('raah_auth', 'raah_app', 'MEMBER') AS a, pg_has_role('raah_app', 'raah_auth', 'MEMBER') AS b`,
    );
    expect(m.rows[0]).toEqual({ a: false, b: false });
  });

  it('can read and write auth.* (user, session, account, verification)', async () => {
    await asAuth(async (c) => {
      await c.query(
        `INSERT INTO auth."user" (id, name, email) VALUES ('u-f04b', 'Test', 'f04b@example.test')`,
      );
      const u = await c.query(`SELECT id FROM auth."user" WHERE id = 'u-f04b'`);
      expect(u.rows).toHaveLength(1);
      await c.query(`UPDATE auth."user" SET name = 'Renamed' WHERE id = 'u-f04b'`);
      await c.query(
        `INSERT INTO auth.session (id, token, "userId", "expiresAt") VALUES ('s-f04b', 't-f04b', 'u-f04b', now() + interval '1 day')`,
      );
      await c.query(
        `INSERT INTO auth.account (id, "accountId", "providerId", "userId") VALUES ('a-f04b', 'x', 'credential', 'u-f04b')`,
      );
      await c.query(
        `INSERT INTO auth.verification (id, identifier, value, "expiresAt") VALUES ('v-f04b', 'i', 'v', now() + interval '1 day')`,
      );
      for (const t of AUTH_TABLES) await c.query(`SELECT count(*) FROM auth.${ident(t)}`);
      await c.query(`DELETE FROM auth.verification WHERE id = 'v-f04b'`);
      await c.query(`DELETE FROM auth.session WHERE id = 's-f04b'`);
      await c.query(`DELETE FROM auth.account WHERE id = 'a-f04b'`);
      await c.query(`DELETE FROM auth."user" WHERE id = 'u-f04b'`);
    });
  });

  it('has no privileges on tenant tables such as outlets, companies, events', async () => {
    for (const t of ['outlets', 'companies', 'events', 'depots']) {
      await expect(
        asAuth((c) => c.query(`SELECT * FROM public.${ident(t)}`)),
        t,
      ).rejects.toThrow(/permission denied/);
    }
  });

  it('has no privilege on any public table or column, per the catalog', async () => {
    const { rows } = await su.query(
      `SELECT n.nspname || '.' || c.relname AS t
         FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public' AND c.relkind IN ('r','p','v','m','f')
          AND has_any_column_privilege('raah_auth', c.oid, 'SELECT,INSERT,UPDATE,REFERENCES')
          AND c.relname NOT IN ('spatial_ref_sys','geography_columns','geometry_columns')`,
    );
    expect(rows.map((r) => r.t)).toEqual([]);
  });

  it('has no TRUNCATE on auth.* (least privilege)', async () => {
    const r = await su.query(
      `SELECT bool_or(has_table_privilege('raah_auth', format('auth.%I', t), 'TRUNCATE')) AS x
         FROM unnest($1::text[]) t`,
      [AUTH_TABLES],
    );
    expect(r.rows[0].x).toBe(false);
  });
});
