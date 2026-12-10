// F-08 acceptance: GET /config/* returns defaults merged with company overrides; admins create overrides.
// Real PostGIS only (needs TEST_DATABASE_ADMIN_URL). Tests first: they fail until the Config API exists.
//
// Contract for the implementation:
//   createApp(probes, deps?) in src/app.ts gains an optional second argument
//     deps: { pool: TenantPool (from @raah/db); authenticate(req): Promise<{ companyId: string; role: string } | null> }
//   (authentication itself is out of scope here; null => 401 { error: { code: 'unauthenticated' } }).
//   Every config request runs inside pool.withTenant(companyId, ...).
//   GET  /config/{statuses,transitions,failure-reasons,payment-types} -> 200 { data: Item[] }, any role.
//        Item = the row's columns (statuses: entity, code, label_en, is_terminal, sort, active; transitions:
//        entity, from_code, to_code, roles; failure-reasons / payment-types: code, label_en, ...) plus
//        id and `source`: 'default' (company_id NULL) | 'company'.
//        Effective = global defaults, minus any default whose natural key (statuses: entity+code;
//        transitions: entity+from_code+to_code; failure-reasons, payment-types: code) is overridden by the
//        company's own row, plus the company's own rows. Ordered by sort / entity / code. Optional ?entity=.
//   POST /config/<kind>  (roles owner, admin only) body = the row fields -> 201 { data: Item } (source 'company').
//        422 validation_failed (details.fields) for bad input; 409 conflict if the company already has that key;
//        403 forbidden for other roles; one `events` row per creation, same transaction.
//   PATCH /config/<kind>/{id} (owner, admin) updates the company's own override only; a default's id, or another
//        company's id, is 404 not_found.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { createTenantPool, type TenantPool } from '@raah/db';
import { createApp } from '../src/app';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const admin = process.env.TEST_DATABASE_ADMIN_URL;
if (!admin) throw new Error('TEST_DATABASE_ADMIN_URL is not set');
const dbName = `raah_f08_cfg_${process.pid}`;
const template = process.env.TEST_DATABASE_TEMPLATE ?? 'raah_agents_template';
const urlFor = (db: string) => {
  const u = new URL(admin);
  u.pathname = `/${db}`;
  return u.toString();
};
const dbUrl = urlFor(dbName);
const loginRole = `raah_login_f08_${process.pid}`;
const loginPw = `pw${process.pid}${Date.now()}`;

const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';

let su: pg.Client;
let pool: TenantPool;
let server: Server;
let base = '';
const ok = async () => undefined;

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Row = Record<string, any>;
type Who = { companyId: string; role: string };
// The test authenticates through a header: "x-test-user: <companyId>:<role>"
const authenticate = async (req: {
  headers: Record<string, string | string[] | undefined>;
}): Promise<Who | null> => {
  const h = req.headers['x-test-user'];
  if (typeof h !== 'string') return null;
  const [companyId = '', role = ''] = h.split(':');
  return { companyId, role };
};

async function call(who: string | null, method: string, path: string, body?: unknown) {
  const res = await fetch(`${base}${path}`, {
    method,
    headers: { 'content-type': 'application/json', ...(who ? { 'x-test-user': who } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const json = (await res.json()) as Row;
  return { status: res.status, body: json };
}
const adminA = `${A}:admin`;
const adminB = `${B}:admin`;
const codes = (r: { body: Row }) => (r.body.data as Row[]).map((x: Row) => x.code);
const one = (r: { body: Row }, code: string) => (r.body.data as Row[]).filter((x: Row) => x.code === code);

beforeAll(async () => {
  const c = new pg.Client({ connectionString: admin });
  await c.connect();
  await c.query(`DROP DATABASE IF EXISTS ${dbName} WITH (FORCE)`);
  await c
    .query(`CREATE DATABASE ${dbName} TEMPLATE ${template}`)
    .catch(() => c.query(`CREATE DATABASE ${dbName}`));
  await c.query(`DROP ROLE IF EXISTS ${loginRole}`);
  await c.query(`CREATE ROLE ${loginRole} LOGIN PASSWORD '${loginPw}'`);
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
  }
  await su.query(`GRANT raah_app TO ${loginRole}`);
  const lu = new URL(dbUrl);
  lu.username = loginRole;
  lu.password = loginPw;
  pool = createTenantPool(lu.toString());

  server = createServer(
    (createApp as unknown as (p: unknown, d: unknown) => ReturnType<typeof createApp>)(
      { db: ok, osrm: ok, vroom: ok, storage: ok },
      { pool, authenticate },
    ),
  );
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  await new Promise((r) => (server ? server.close(r) : r(null)));
  await pool?.end();
  await su?.end();
  const c = new pg.Client({ connectionString: admin });
  await c.connect();
  await c.query(`DROP DATABASE IF EXISTS ${dbName} WITH (FORCE)`);
  await c.query(`DROP ROLE IF EXISTS ${loginRole}`);
  await c.end();
});

describe('GET /config/*: defaults', () => {
  it('returns the seeded global defaults for a company with no overrides', async () => {
    const s = await call(adminA, 'GET', '/config/statuses?entity=order');
    expect(s.status).toBe(200);
    expect(codes(s)).toEqual(expect.arrayContaining(['new', 'ready', 'delivered', 'cancelled']));
    expect((s.body.data as Row[]).every((x: Row) => x.source === 'default')).toBe(true);

    const t = await call(adminA, 'GET', '/config/transitions?entity=order');
    expect(t.status).toBe(200);
    expect(t.body.data.length).toBeGreaterThan(0);
    expect(t.body.data[0]).toEqual(
      expect.objectContaining({ from_code: expect.any(String), to_code: expect.any(String) }),
    );

    const f = await call(adminA, 'GET', '/config/failure-reasons');
    expect(codes(f)).toEqual(expect.arrayContaining(['shop_closed', 'damaged']));

    const p = await call(adminA, 'GET', '/config/payment-types');
    expect(codes(p)).toEqual(expect.arrayContaining(['cash', 'upi', 'credit']));
  });

  it('is readable by every role (e.g. driver, viewer)', async () => {
    for (const role of ['driver', 'viewer', 'dispatcher', 'accountant']) {
      expect((await call(`${A}:${role}`, 'GET', '/config/payment-types')).status).toBe(200);
    }
  });

  it('requires authentication', async () => {
    const r = await call(null, 'GET', '/config/statuses');
    expect(r.status).toBe(401);
    expect(r.body.error.code).toBe('unauthenticated');
  });
});

describe('overrides', () => {
  it('an override hides the default with the same code (failure reason)', async () => {
    const before = await call(adminA, 'GET', '/config/failure-reasons');
    const def = one(before, 'shop_closed');
    expect(def).toHaveLength(1);

    const created = await call(adminA, 'POST', '/config/failure-reasons', {
      code: 'shop_closed',
      label_en: 'Shop shut (Acme wording)',
      applies_to: 'stop',
      default_next_action: 'retry_tomorrow',
      requires_photo: false,
      requires_note: true,
      sort: 10,
    });
    expect(created.status).toBe(201);
    expect(created.body.data).toEqual(expect.objectContaining({ code: 'shop_closed', source: 'company' }));

    const after = await call(adminA, 'GET', '/config/failure-reasons');
    const rows = one(after, 'shop_closed');
    expect(rows).toHaveLength(1); // exactly one: the override, not default + override
    expect(rows[0]).toEqual(
      expect.objectContaining({
        label_en: 'Shop shut (Acme wording)',
        default_next_action: 'retry_tomorrow',
        requires_note: true,
        source: 'company',
      }),
    );
    expect((rows[0] as Row).id).not.toBe((def[0] as Row).id);
    expect(after.body.data.length).toBe(before.body.data.length); // merged, not appended
  });

  it('other company is unaffected: still sees the default; cannot see the override', async () => {
    const b = await call(adminB, 'GET', '/config/failure-reasons');
    const rows = one(b, 'shop_closed');
    expect(rows).toHaveLength(1);
    expect(rows[0]).toEqual(expect.objectContaining({ label_en: 'Shop closed', source: 'default' }));
    expect(JSON.stringify(b.body)).not.toContain('Acme wording');
  });

  it('a company can add a brand-new code alongside the defaults', async () => {
    const r = await call(adminA, 'POST', '/config/payment-types', {
      code: 'wallet',
      label_en: 'Wallet',
      is_cash: false,
      is_credit: false,
      requires_reference: true,
      requires_photo: false,
      sort: 60,
    });
    expect(r.status).toBe(201);
    const a = await call(adminA, 'GET', '/config/payment-types');
    expect(codes(a)).toEqual(expect.arrayContaining(['cash', 'upi', 'wallet']));
    const b = await call(adminB, 'GET', '/config/payment-types');
    expect(codes(b)).not.toContain('wallet');
  });

  it('status override merges on entity + code (same code in another entity is untouched)', async () => {
    const r = await call(adminA, 'POST', '/config/statuses', {
      entity: 'order',
      code: 'failed',
      label_en: 'Delivery failed',
      is_terminal: false,
      sort: 80,
    });
    expect(r.status).toBe(201);
    const orders = await call(adminA, 'GET', '/config/statuses?entity=order');
    expect(one(orders, 'failed')).toHaveLength(1);
    expect((one(orders, 'failed')[0] as Row).label_en).toBe('Delivery failed');
    const stops = await call(adminA, 'GET', '/config/statuses?entity=stop');
    expect(one(stops, 'failed')).toHaveLength(1);
    expect((one(stops, 'failed')[0] as Row).source).toBe('default');
    const bOrders = await call(adminB, 'GET', '/config/statuses?entity=order');
    expect((one(bOrders, 'failed')[0] as Row).label_en).toBe('Not delivered');
  });

  it('transition override merges on entity + from + to', async () => {
    const defs = await call(adminA, 'GET', '/config/transitions?entity=order');
    const d = (defs.body.data as Row[]).find((x: Row) => x.from_code === 'new' && x.to_code === 'ready');
    expect(d).toBeTruthy();
    const r = await call(adminA, 'POST', '/config/transitions', {
      entity: 'order',
      from_code: 'new',
      to_code: 'ready',
      roles: ['admin'],
    });
    expect(r.status).toBe(201);
    const after = await call(adminA, 'GET', '/config/transitions?entity=order');
    const rows = (after.body.data as Row[]).filter(
      (x: Row) => x.from_code === 'new' && x.to_code === 'ready',
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]).toEqual(expect.objectContaining({ roles: ['admin'], source: 'company' }));
    const b = await call(adminB, 'GET', '/config/transitions?entity=order');
    const bRow = (b.body.data as Row[]).filter((x: Row) => x.from_code === 'new' && x.to_code === 'ready');
    expect(bRow).toHaveLength(1);
    expect((bRow[0] as Row).source).toBe('default');
  });

  it('an inactive override hides the default from effective config consumers', async () => {
    await call(adminA, 'POST', '/config/payment-types', {
      code: 'cheque',
      label_en: 'Cheque',
      active: false,
      sort: 30,
    });
    const a = await call(adminA, 'GET', '/config/payment-types');
    const rows = one(a, 'cheque');
    expect(rows).toHaveLength(1);
    expect(rows[0]).toEqual(expect.objectContaining({ active: false, source: 'company' }));
  });
});

describe('who may create overrides, and validation', () => {
  it('owner and admin can create; dispatcher, driver, viewer, accountant cannot', async () => {
    for (const role of ['dispatcher', 'driver', 'viewer', 'accountant']) {
      const r = await call(`${A}:${role}`, 'POST', '/config/payment-types', {
        code: `x_${role}`,
        label_en: 'X',
      });
      expect(r.status).toBe(403);
      expect(r.body.error.code).toBe('forbidden');
    }
    const r = await call(`${A}:owner`, 'POST', '/config/payment-types', {
      code: 'owner_pay',
      label_en: 'Owner pay',
    });
    expect(r.status).toBe(201);
    const none = await call(null, 'POST', '/config/payment-types', { code: 'anon', label_en: 'Anon' });
    expect(none.status).toBe(401);
  });

  it('rejects bad input with 422 validation_failed and details.fields', async () => {
    const r = await call(adminA, 'POST', '/config/failure-reasons', {
      code: 'Bad Code!',
      label_en: '',
      default_next_action: 'teleport',
    });
    expect(r.status).toBe(422);
    expect(r.body.error.code).toBe('validation_failed');
    expect(Object.keys(r.body.error.details.fields)).toEqual(
      expect.arrayContaining(['code', 'label_en', 'default_next_action']),
    );
    const s = await call(adminA, 'POST', '/config/statuses', {
      entity: 'spaceship',
      code: 'x',
      label_en: 'X',
    });
    expect(s.status).toBe(422);
  });

  it('a second override for the same key in the same company is 409 conflict', async () => {
    const body = { code: 'dup_reason', label_en: 'Dup', applies_to: 'stop', default_next_action: 'cancel' };
    expect((await call(adminA, 'POST', '/config/failure-reasons', body)).status).toBe(201);
    const r = await call(adminA, 'POST', '/config/failure-reasons', body);
    expect(r.status).toBe(409);
    expect(r.body.error.code).toBe('conflict');
    // the same code in the other company is fine
    expect((await call(adminB, 'POST', '/config/failure-reasons', body)).status).toBe(201);
  });

  it('writes exactly one events row per created override, and never writes a global default', async () => {
    const count = async () =>
      Number((await su.query(`SELECT count(*) FROM events WHERE company_id = $1`, [A])).rows[0].count);
    const before = await count();
    const r = await call(adminA, 'POST', '/config/payment-types', { code: 'evt_pay', label_en: 'Evt' });
    expect(r.status).toBe(201);
    expect(await count()).toBe(before + 1);
    const g = await su.query(
      `SELECT count(*) FROM payment_types WHERE company_id IS NULL AND code = 'evt_pay'`,
    );
    expect(Number(g.rows[0].count)).toBe(0);
    const row = await su.query(`SELECT company_id FROM payment_types WHERE code = 'evt_pay'`);
    expect(row.rows).toEqual([{ company_id: A }]);
  });
});

describe('PATCH an override', () => {
  it('updates own override; the default and other companies rows are 404', async () => {
    const created = await call(adminA, 'POST', '/config/payment-types', {
      code: 'patch_me',
      label_en: 'Before',
    });
    const id = created.body.data.id as string;
    const p = await call(adminA, 'PATCH', `/config/payment-types/${id}`, { label_en: 'After' });
    expect(p.status).toBe(200);
    expect(p.body.data.label_en).toBe('After');
    expect((one(await call(adminA, 'GET', '/config/payment-types'), 'patch_me')[0] as Row).label_en).toBe(
      'After',
    );

    // a non-admin cannot patch
    expect(
      (await call(`${A}:dispatcher`, 'PATCH', `/config/payment-types/${id}`, { label_en: 'Nope' })).status,
    ).toBe(403);
    // another company cannot see or patch it
    expect((await call(adminB, 'PATCH', `/config/payment-types/${id}`, { label_en: 'Hack' })).status).toBe(
      404,
    );
    // the global default is not editable through the API
    const cash = one(await call(adminA, 'GET', '/config/payment-types'), 'cash')[0] as Row;
    expect(cash.source).toBe('default');
    expect(
      (await call(adminA, 'PATCH', `/config/payment-types/${cash.id}`, { label_en: 'Hacked' })).status,
    ).toBe(404);
    const still = await su.query(
      `SELECT label_en FROM payment_types WHERE company_id IS NULL AND code = 'cash'`,
    );
    expect(still.rows[0].label_en).toBe('Cash');
  });
});

describe('state-machine integrity (build pack 03)', () => {
  const evCount = async () =>
    Number((await su.query(`SELECT count(*) FROM events WHERE company_id = $1`, [A])).rows[0].count);

  it('rejects a company status that would remove a global terminal status', async () => {
    for (const body of [
      { entity: 'stop', code: 'delivered', label_en: 'x', is_terminal: false, active: false },
      { entity: 'stop', code: 'delivered', label_en: 'x' }, // is_terminal defaults to false
      { entity: 'stop', code: 'delivered', label_en: 'x', is_terminal: true, active: false },
    ]) {
      const r = await call(adminA, 'POST', '/config/statuses', body);
      expect(r.status).toBe(422);
      expect(r.body.error.code).toBe('validation_failed');
      expect(r.body.error.details.fields).toHaveProperty('is_terminal');
    }
    // keeping it terminal and active (e.g. a relabel) is fine
    const ok1 = await call(adminA, 'POST', '/config/statuses', {
      entity: 'stop',
      code: 'delivered',
      label_en: 'Dropped off',
      is_terminal: true,
    });
    expect(ok1.status).toBe(201);
  });

  it('rejects a PATCH that un-terminates or deactivates an override of a terminal default', async () => {
    const created = await call(adminA, 'POST', '/config/statuses', {
      entity: 'order',
      code: 'cancelled',
      label_en: 'Cancelled by us',
      is_terminal: true,
    });
    expect(created.status).toBe(201);
    const id = created.body.data.id as string;
    for (const patch of [{ is_terminal: false }, { active: false }]) {
      const r = await call(adminA, 'PATCH', `/config/statuses/${id}`, patch);
      expect(r.status).toBe(422);
      expect(r.body.error.details.fields).toHaveProperty('is_terminal');
    }
    expect((await call(adminA, 'PATCH', `/config/statuses/${id}`, { label_en: 'Cancelled' })).status).toBe(
      200,
    );
  });

  it('rejects transitions whose codes are not effective statuses, or that leave a terminal status', async () => {
    const before = await evCount();
    const reopen = await call(adminA, 'POST', '/config/transitions', {
      entity: 'stop',
      from_code: 'delivered',
      to_code: 'planned',
      roles: ['admin'],
    });
    expect(reopen.status).toBe(422);
    expect(reopen.body.error.details.fields).toHaveProperty('from_code');
    const undefinedTo = await call(adminA, 'POST', '/config/transitions', {
      entity: 'stop',
      from_code: 'planned',
      to_code: 'no_such_status',
      roles: ['admin'],
    });
    expect(undefinedTo.status).toBe(422);
    expect(undefinedTo.body.error.details.fields).toHaveProperty('to_code');
    const undefinedFrom = await call(adminA, 'POST', '/config/transitions', {
      entity: 'stop',
      from_code: 'nope',
      to_code: 'planned',
      roles: ['admin'],
    });
    expect(undefinedFrom.status).toBe(422);
    expect(undefinedFrom.body.error.details.fields).toHaveProperty('from_code');
    expect(await evCount()).toBe(before);
  });

  it("accepts transitions through the company's own new statuses", async () => {
    expect(
      (
        await call(adminA, 'POST', '/config/statuses', {
          entity: 'stop',
          code: 'on_hold',
          label_en: 'On hold',
        })
      ).status,
    ).toBe(201);
    const r = await call(adminA, 'POST', '/config/transitions', {
      entity: 'stop',
      from_code: 'planned',
      to_code: 'on_hold',
      roles: ['dispatcher'],
    });
    expect(r.status).toBe(201);
    // company B has no on_hold status
    const b = await call(adminB, 'POST', '/config/transitions', {
      entity: 'stop',
      from_code: 'planned',
      to_code: 'on_hold',
      roles: ['dispatcher'],
    });
    expect(b.status).toBe(422);
  });

  it('rejects making a status terminal while effective transitions leave it (POST and PATCH)', async () => {
    const before = await evCount();
    // default transitions leave stop/planned
    const post = await call(adminA, 'POST', '/config/statuses', {
      entity: 'stop',
      code: 'planned',
      label_en: 'Planned',
      is_terminal: true,
    });
    expect(post.status).toBe(422);
    expect(post.body.error.details.fields).toHaveProperty('is_terminal');
    expect(await evCount()).toBe(before);

    const hold = await call(adminA, 'POST', '/config/statuses', {
      entity: 'stop',
      code: 'on_hold_x',
      label_en: 'Hold',
    });
    expect(hold.status).toBe(201);
    expect(
      (
        await call(adminA, 'POST', '/config/transitions', {
          entity: 'stop',
          from_code: 'on_hold_x',
          to_code: 'planned',
          roles: ['admin'],
        })
      ).status,
    ).toBe(201);
    const patch = await call(adminA, 'PATCH', `/config/statuses/${hold.body.data.id}`, {
      is_terminal: true,
    });
    expect(patch.status).toBe(422);
    expect(patch.body.error.details.fields).toHaveProperty('is_terminal');
  });

  it('rejects unknown role names and inherited object keys', async () => {
    const badRole = await call(adminA, 'POST', '/config/transitions', {
      entity: 'stop',
      from_code: 'planned',
      to_code: 'delivered',
      roles: ['dispacher'],
    });
    expect(badRole.status).toBe(422);
    expect(badRole.body.error.details.fields).toHaveProperty('roles');
    const proto = await call(adminA, 'POST', '/config/payment-types', {
      code: 'zzz',
      label_en: 'Z',
      constructor: 1,
    });
    expect(proto.status).toBe(422);
    expect(proto.body.error.details.fields).toHaveProperty('constructor');
  });

  it('PATCH writes exactly one events row', async () => {
    const created = await call(adminA, 'POST', '/config/payment-types', { code: 'evt_patch', label_en: 'A' });
    const before = await evCount();
    const p = await call(adminA, 'PATCH', `/config/payment-types/${created.body.data.id}`, { label_en: 'B' });
    expect(p.status).toBe(200);
    expect(await evCount()).toBe(before + 1);
    const bad = await call(adminA, 'PATCH', `/config/payment-types/${created.body.data.id}`, { sort: 'x' });
    expect(bad.status).toBe(422);
    expect(await evCount()).toBe(before + 1);
  });
});
