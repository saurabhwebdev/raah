// F-03 acceptance: ordered migrations derived from docs/build-pack/02-schema.sql.
// Real PostGIS only. Needs TEST_DATABASE_ADMIN_URL (can CREATE DATABASE) and a template or plain server.
// Contract for the implementation (tool-agnostic): `pnpm --filter @raah/db migrate up` reads DATABASE_URL
// and applies every pending migration in packages/db/migrations; re-running is a no-op.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const migrationsDir = join(root, 'packages', 'db', 'migrations');
const admin = process.env.TEST_DATABASE_ADMIN_URL;
if (!admin) throw new Error('TEST_DATABASE_ADMIN_URL is not set');

const dbName = `raah_f03_mig_${process.pid}`;
const urlFor = (db: string) => {
  const u = new URL(admin);
  u.pathname = `/${db}`;
  return u.toString();
};
const dbUrl = urlFor(dbName);

function migrate(...args: string[]) {
  return spawnSync('pnpm', ['--filter', '@raah/db', 'migrate', ...args], {
    cwd: root,
    env: { ...process.env, DATABASE_URL: dbUrl },
    encoding: 'utf8',
  });
}

async function query<T extends pg.QueryResultRow = pg.QueryResultRow>(sql: string, params: unknown[] = []) {
  const c = new pg.Client({ connectionString: dbUrl });
  await c.connect();
  try {
    return (await c.query<T>(sql, params)).rows;
  } finally {
    await c.end();
  }
}

const migrationFiles = () =>
  existsSync(migrationsDir)
    ? readdirSync(migrationsDir)
        .filter((f) => /\.(sql|js|cjs|mjs|ts)$/.test(f))
        .sort()
    : [];

// Extensions need superuser, so databases come from the agents template (PostGIS pre-installed, no app objects).
const template = process.env.TEST_DATABASE_TEMPLATE ?? 'raah_agents_template';
async function createDb(c: pg.Client, name: string) {
  await c
    .query(`CREATE DATABASE ${name} TEMPLATE ${template}`)
    .catch(async () => c.query(`CREATE DATABASE ${name}`));
}

beforeAll(async () => {
  const c = new pg.Client({ connectionString: admin });
  await c.connect();
  await c.query(`DROP DATABASE IF EXISTS ${dbName}`);
  // Empty database: no schema objects of ours. (PostGIS extension is created by the migrations themselves.)
  await createDb(c, dbName);
  await c.end();
});

afterAll(async () => {
  const c = new pg.Client({ connectionString: admin });
  await c.connect();
  await c.query(`DROP DATABASE IF EXISTS ${dbName} WITH (FORCE)`);
  await c.end();
});

describe('migration files', () => {
  it('schema is split into several ordered migrations', () => {
    const files = migrationFiles();
    expect(files.length, 'packages/db/migrations must hold ordered migrations').toBeGreaterThanOrEqual(3);
    expect(files, 'file names must sort in application order').toEqual([...files].sort());
    // a sortable numeric/timestamp prefix on every file
    for (const f of files) expect(f).toMatch(/^\d{3,}/);
  });

  it('documents down migrations or a forward-only rule', () => {
    const files = migrationFiles();
    const hasDown =
      files.some((f) => /down/i.test(f)) ||
      files.some((f) => /--\s*Down Migration/i.test(readFileSync(join(migrationsDir, f), 'utf8')));
    const docs = [
      'packages/db/README.md',
      'docs/build-pack/02-schema.sql',
      'docs/build-pack/07-build-plan.md',
      'README.md',
    ]
      .filter((f) => existsSync(join(root, f)))
      .map((f) => readFileSync(join(root, f), 'utf8'))
      .join('\n');
    expect(
      hasDown || /forward[- ]only/i.test(docs),
      'need down migrations or a documented "forward only" rule',
    ).toBe(true);
  });

  it('exposes a `migrate` script on @raah/db', () => {
    const pkg = JSON.parse(readFileSync(join(root, 'packages/db/package.json'), 'utf8'));
    expect(pkg.scripts?.migrate).toBeTruthy();
  });
});

describe('migrate up on an empty database', () => {
  it('applies cleanly', async () => {
    const r = migrate('up');
    expect(r.status, `${r.stdout}\n${r.stderr}`).toBe(0);
    expect(`${r.stdout}${r.stderr}`).not.toMatch(/None of the selected packages|Missing script|ERR_PNPM/);
    const [{ n }] = await query<{ n: string }>("select count(*) n from pg_tables where schemaname='public'");
    expect(Number(n), 'migrate up must create tables').toBeGreaterThan(10);
  });

  it('creates the raah_app role as NOLOGIN, non-superuser, without BYPASSRLS', async () => {
    const [role] = await query(
      'select rolcanlogin, rolsuper, rolbypassrls from pg_roles where rolname = $1',
      ['raah_app'],
    );
    expect(role).toEqual({ rolcanlogin: false, rolsuper: false, rolbypassrls: false });
  });

  it('creates extensions, helper schemas and the core tables', async () => {
    const ext = (await query<{ extname: string }>('select extname from pg_extension')).map((r) => r.extname);
    expect(ext).toEqual(expect.arrayContaining(['postgis', 'btree_gist', 'pgcrypto']));
    const schemas = (await query<{ nspname: string }>('select nspname from pg_namespace')).map(
      (r) => r.nspname,
    );
    expect(schemas).toEqual(expect.arrayContaining(['app', 'auth']));
    const tables = (
      await query<{ tablename: string }>("select tablename from pg_tables where schemaname = 'public'")
    ).map((r) => r.tablename);
    expect(tables).toEqual(
      expect.arrayContaining(['companies', 'depots', 'outlets', 'orders', 'events', 'vehicles']),
    );
  });

  it('every public table with a company_id column has RLS enabled', async () => {
    const rows = await query<{ relname: string }>(`
      select c.relname from pg_class c
      join pg_namespace n on n.oid = c.relnamespace and n.nspname = 'public'
      join pg_attribute a on a.attrelid = c.oid and a.attname = 'company_id' and not a.attisdropped
      where c.relkind = 'r' and not c.relrowsecurity`);
    expect(rows.map((r) => r.relname)).toEqual([]);
  });

  it('events is append-only for raah_app', async () => {
    const [r] = await query<{ upd: boolean; del: boolean; ins: boolean }>(
      `select has_table_privilege('raah_app','public.events','UPDATE') upd,
              has_table_privilege('raah_app','public.events','DELETE') del,
              has_table_privilege('raah_app','public.events','INSERT') ins`,
    );
    expect(r).toEqual({ upd: false, del: false, ins: true });
  });
});

describe('re-running is a no-op', () => {
  it('second `migrate up` succeeds and changes nothing', async () => {
    const snapshot = async () =>
      JSON.stringify({
        cols: await query(`select table_schema, table_name, column_name, data_type from information_schema.columns
                           where table_schema in ('public','app','auth') order by 1,2,3`),
        procs: await query(`select proname from pg_proc p join pg_namespace n on n.oid=p.pronamespace
                            where nspname in ('app','public') and p.prokind='f' and p.pronamespace::regnamespace::text in ('app','public')
                            and not exists (select 1 from pg_depend d where d.objid = p.oid and d.deptype='e') order by 1`),
        policies: await query('select tablename, policyname from pg_policies order by 1,2'),
      });
    const before = await snapshot();
    expect(JSON.parse(before).cols.length, 'schema must exist before the re-run').toBeGreaterThan(50);
    const r = migrate('up');
    expect(r.status, `${r.stdout}\n${r.stderr}`).toBe(0);
    expect(await snapshot()).toBe(before);
  });

  it('records each migration exactly once', async () => {
    // node-pg-migrate keeps its history in migrations.pgmigrations (outside public, so raah_app's
    // "all tables in schema public" grant never reaches it); public.pgmigrations is the tool default.
    const [{ t }] = await query<{ t: string | null }>(
      `select coalesce(to_regclass('migrations.pgmigrations'), to_regclass('public.pgmigrations'))::text t`,
    );
    expect(t, 'migration history table must exist').toBeTruthy();
    const [{ n }] = await query<{ n: string }>(`select count(*) n from ${t}`);
    expect(Number(n)).toBe(migrationFiles().length);
  });
});

describe('tests/schema/schema_test.sql passes on the migrated database', () => {
  it('runs clean with ON_ERROR_STOP', () => {
    const r = spawnSync(
      'psql',
      ['-v', 'ON_ERROR_STOP=1', '-q', '-d', dbUrl, '-f', join(root, 'tests/schema/schema_test.sql')],
      {
        encoding: 'utf8',
      },
    );
    expect(r.status, `${r.stdout}\n${r.stderr}`).toBe(0);
  });
});

describe('migrated schema matches 02-schema.sql', () => {
  it('has the same tables, columns and indexes as the monolithic file', async () => {
    const ref = `raah_f03_ref_${process.pid}`;
    const c = new pg.Client({ connectionString: admin });
    await c.connect();
    await c.query(`DROP DATABASE IF EXISTS ${ref}`);
    await createDb(c, ref);
    await c.end();
    try {
      const ld = spawnSync(
        'psql',
        ['-v', 'ON_ERROR_STOP=1', '-q', '-d', urlFor(ref), '-f', join(root, 'docs/build-pack/02-schema.sql')],
        { encoding: 'utf8' },
      );
      expect(ld.status, ld.stderr).toBe(0);
      const shape = async (url: string) => {
        const k = new pg.Client({ connectionString: url });
        await k.connect();
        try {
          const cols =
            await k.query(`select table_schema||'.'||table_name t, column_name, data_type, is_nullable, column_default
            from information_schema.columns where table_schema in ('public','app','auth') order by 1,2`);
          const idx = await k.query(
            `select schemaname||'.'||tablename t, indexname from pg_indexes where schemaname in ('public','app','auth') order by 1,2`,
          );
          const pol = await k.query('select tablename, policyname from pg_policies order by 1,2');
          return JSON.stringify([cols.rows, idx.rows, pol.rows]);
        } finally {
          await k.end();
        }
      };
      expect(await shape(dbUrl)).toBe(await shape(urlFor(ref)));
    } finally {
      const d = new pg.Client({ connectionString: admin });
      await d.connect();
      await d.query(`DROP DATABASE IF EXISTS ${ref} WITH (FORCE)`);
      await d.end();
    }
  });
});
