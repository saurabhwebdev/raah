/* eslint-disable @typescript-eslint/no-explicit-any -- JSON bodies in black-box HTTP tests */
// F-05 acceptance (real PostGIS, no SQL mocks; needs TEST_DATABASE_ADMIN_URL):
//   email+password and email OTP login, company picker, roles from `memberships`, session cookie,
//   `X-Company-Id` checked against memberships (docs/build-pack/04-api.md "Auth").
//
// Contract for the implementation (apps/api/src/api.ts):
//   createApi({ databaseUrl, secret, baseUrl, sendEmailOtp }): { handler, close() }
//     databaseUrl  LOGIN role that is only a member of raah_app (same as createTenantPool).
//     authDatabaseUrl LOGIN role that is only a member of raah_auth (Better Auth's own pool).
//     sendEmailOtp ({ email, otp, type }) => Promise<void>   (injected mail sender; tests capture the OTP)
//     handler      node http (req,res) handler; Better Auth is mounted at /api/auth/* (email+password and
//                  emailOTP plugins), the REST API at /api/v1/*.
//   Session cookie: httpOnly, SameSite=Lax, set by Better Auth on sign-in.
//   GET  /api/v1/me -> 200 { user:{id,email,name}, memberships:[{company_id,company_name,role}],
//                            active_company_id }            (401 unauthenticated without a session)
//        active_company_id = the company in X-Company-Id, else the last used, else the only membership,
//        else null (the web app then shows the company picker).
//   POST /api/v1/session/company { company_id } -> 200 { active_company_id } and remembers it as "last used";
//        403 forbidden if the user has no active membership there.
//   GET  /api/v1/company -> 200 { id, name } for the active company (all roles).
//   GET  /api/v1/members -> 200 { data:[{user_id,role,...}] } roles O A only (build pack 04: Members).
//   GET  /api/v1/live    -> 200 roles O A D V (build pack 04: Live).
//   Errors: { error:{ code, message, request_id } } with codes unauthenticated(401) / forbidden(403).
//   Tenant routes (/company, /members, /live) run inside createTenantPool().withTenant(activeCompanyId).
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { hashPassword } from 'better-auth/crypto';
import { randomUUID } from 'node:crypto';
import { createApi } from '../src/api';

const admin = process.env.TEST_DATABASE_ADMIN_URL;
if (!admin) throw new Error('TEST_DATABASE_ADMIN_URL is not set');
const template = process.env.TEST_DATABASE_TEMPLATE ?? 'raah_agents_template';
const dbName = `raah_f05_auth_${process.pid}`;
const loginRole = `raah_login_f05_${process.pid}`;
const authRole = `raah_authlogin_f05_${process.pid}`;
const loginPw = `pw${process.pid}${Date.now()}`;
const urlFor = (db: string, user?: string, pw?: string) => {
  const u = new URL(admin);
  u.pathname = `/${db}`;
  if (user) {
    u.username = user;
    u.password = pw ?? '';
  }
  return u.toString();
};

const PASSWORD = 'correct-horse-battery-staple';
const COMPANY_A = '11111111-1111-4111-8111-111111111111';
const COMPANY_B = '22222222-2222-4222-8222-222222222222';
const COMPANY_C = '33333333-3333-4333-8333-333333333333'; // nobody in the fixture belongs here

// email -> [company, role]  (two companies; one user in both with different roles)
const USERS: Record<string, Array<[string, string]>> = {
  'owner.a@a.test': [[COMPANY_A, 'owner']],
  'admin.a@a.test': [[COMPANY_A, 'admin']],
  'dispatcher.a@a.test': [[COMPANY_A, 'dispatcher']],
  'accountant.a@a.test': [[COMPANY_A, 'accountant']],
  'driver.a@a.test': [[COMPANY_A, 'driver']],
  'viewer.a@a.test': [[COMPANY_A, 'viewer']],
  'owner.b@b.test': [[COMPANY_B, 'owner']],
  'multi@ab.test': [
    [COMPANY_A, 'viewer'],
    [COMPANY_B, 'admin'],
  ],
  'inactive@a.test': [[COMPANY_A, 'admin']], // membership exists but active=false
};

let su: pg.Client;
let server: Server;
let base = '';
let close: () => Promise<void>;
const otps: Array<{ email: string; otp: string; type: string }> = [];

async function api(path: string, init: RequestInit & { cookie?: string; company?: string } = {}) {
  const headers: Record<string, string> = { 'content-type': 'application/json', origin: base };
  if (init.cookie) headers.cookie = init.cookie;
  if (init.company) headers['x-company-id'] = init.company;
  const res = await fetch(`${base}${path}`, {
    ...init,
    headers: { ...headers, ...(init.headers as object) },
  });
  const text = await res.text();
  let json: any;
  try {
    json = JSON.parse(text);
  } catch {
    json = text;
  }
  return { res, json };
}

/** Cookie header ("name=value; ...") from a response's Set-Cookie headers. */
function cookieOf(res: Response): string {
  return res.headers
    .getSetCookie()
    .map((c) => c.split(';')[0])
    .join('; ');
}

async function signIn(email: string, password = PASSWORD) {
  const r = await api('/api/auth/sign-in/email', {
    method: 'POST',
    body: JSON.stringify({ email, password }),
  });
  return { ...r, cookie: cookieOf(r.res) };
}

async function login(email: string): Promise<string> {
  const r = await signIn(email);
  expect(r.res.status).toBe(200);
  expect(r.cookie).not.toBe('');
  return r.cookie;
}

async function createUser(email: string): Promise<string> {
  const uid = randomUUID();
  await su.query(`INSERT INTO auth."user" (id, name, email, "emailVerified") VALUES ($1,$2,$3,true)`, [
    uid,
    email.split('@')[0],
    email,
  ]);
  await su.query(
    `INSERT INTO auth.account (id, "accountId", "providerId", "userId", password) VALUES ($1,$2,'credential',$2,$3)`,
    [randomUUID(), uid, await hashPassword(PASSWORD)],
  );
  return uid;
}

beforeAll(async () => {
  su = new pg.Client({ connectionString: admin });
  await su.connect();
  await su.query(`DROP DATABASE IF EXISTS ${dbName} WITH (FORCE)`);
  // CI has no agents template: fall back to a plain database (the migrations create the extensions).
  await su
    .query(`CREATE DATABASE ${dbName} TEMPLATE ${template}`)
    .catch(() => su.query(`CREATE DATABASE ${dbName}`));
  await su.end();
  // The template only holds the extensions (no app objects): apply the real migrations like the tenancy test.
  const m = spawnSync('pnpm', ['--filter', '@raah/db', 'migrate', 'up'], {
    cwd: join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..'),
    env: { ...process.env, DATABASE_URL: urlFor(dbName) },
    encoding: 'utf8',
  });
  expect(m.status, 'migrations must apply').toBe(0);
  su = new pg.Client({ connectionString: urlFor(dbName) });
  await su.connect();
  await su.query(`DROP ROLE IF EXISTS ${loginRole}`);
  await su.query(`CREATE ROLE ${loginRole} LOGIN PASSWORD '${loginPw}' IN ROLE raah_app`);
  await su.query(`DROP ROLE IF EXISTS ${authRole}`);
  await su.query(`CREATE ROLE ${authRole} LOGIN PASSWORD '${loginPw}' IN ROLE raah_auth`);
  await su.query(
    `INSERT INTO companies (id, code, name, timezone) VALUES
       ($1,'co-a','Company A','Asia/Kolkata'), ($2,'co-b','Company B','Asia/Kolkata'), ($3,'co-c','Company C','Asia/Kolkata')`,
    [COMPANY_A, COMPANY_B, COMPANY_C],
  );

  server = createServer();
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const created = createApi({
    databaseUrl: urlFor(dbName, loginRole, loginPw),
    authDatabaseUrl: urlFor(dbName, authRole, loginPw),
    secret: 'test-secret-test-secret-test-secret-0123',
    baseUrl: base,
    sendEmailOtp: async (m) => void otps.push(m),
  });
  close = created.close;
  server.on('request', created.handler);

  // Public sign-up is closed, so users are created by a privileged path: direct inserts as superuser (like an
  // invite would). They are verified, like invited members.
  for (const [email, ms] of Object.entries(USERS)) {
    const uid = await createUser(email);
    for (const [company, role] of ms) {
      await su.query(`INSERT INTO memberships (company_id, user_id, role, active) VALUES ($1,$2,$3,$4)`, [
        company,
        uid,
        role,
        email !== 'inactive@a.test',
      ]);
    }
  }
});

afterAll(async () => {
  await close?.();
  await new Promise((r) => server?.close(r));
  await su?.query(
    `SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname='${dbName}' AND pid<>pg_backend_pid()`,
  );
  await su?.end();
  const c = new pg.Client({ connectionString: admin });
  await c.connect();
  await c.query(`DROP DATABASE IF EXISTS ${dbName} WITH (FORCE)`);
  await c.query(`DROP ROLE IF EXISTS ${loginRole}`);
  await c.query(`DROP ROLE IF EXISTS ${authRole}`);
  await c.end();
});

describe('login (email + password)', () => {
  it('signs in with the right password and sets an httpOnly SameSite=Lax session cookie', async () => {
    const { res } = await signIn('owner.a@a.test');
    expect(res.status).toBe(200);
    const sc = res.headers.getSetCookie().join('\n').toLowerCase();
    expect(sc).toMatch(/session_token=/);
    expect(sc).toMatch(/httponly/);
    expect(sc).toMatch(/samesite=lax/);
  });

  it('GET /me with the cookie returns the user and their memberships', async () => {
    const cookie = await login('owner.a@a.test');
    const { res, json } = await api('/api/v1/me', { cookie });
    expect(res.status).toBe(200);
    expect(json.user.email).toBe('owner.a@a.test');
    expect(json.memberships).toEqual([
      expect.objectContaining({ company_id: COMPANY_A, company_name: 'Company A', role: 'owner' }),
    ]);
    // single membership: no picker needed
    expect(json.active_company_id).toBe(COMPANY_A);
  });

  it('GET /me without a session is 401 unauthenticated', async () => {
    const { res, json } = await api('/api/v1/me');
    expect(res.status).toBe(401);
    expect(json.error.code).toBe('unauthenticated');
  });

  it('sign-out invalidates the session', async () => {
    const cookie = await login('viewer.a@a.test');
    const out = await api('/api/auth/sign-out', { method: 'POST', cookie, body: '{}' });
    expect(out.res.status).toBe(200);
    expect((await api('/api/v1/me', { cookie })).res.status).toBe(401);
  });
});

describe('public sign-up is closed', () => {
  it('rejects /sign-up/email for new and existing emails alike, creating no user and leaking nothing', async () => {
    const body = (email: string) => JSON.stringify({ email, password: PASSWORD, name: 'x' });
    const fresh = await api('/api/auth/sign-up/email', { method: 'POST', body: body('nobody@new.test') });
    const existing = await api('/api/auth/sign-up/email', { method: 'POST', body: body('owner.a@a.test') });
    expect(fresh.res.status).toBeGreaterThanOrEqual(400);
    expect(existing.res.status).toBe(fresh.res.status);
    expect(existing.json).toEqual(fresh.json);
    expect(cookieOf(fresh.res)).toBe('');
    expect((await su.query(`SELECT 1 FROM auth."user" WHERE email='nobody@new.test'`)).rowCount).toBe(0);
  });
});

describe('wrong password', () => {
  it('rejects a wrong password with 401 and no session cookie', async () => {
    const r = await signIn('owner.a@a.test', 'not-the-password');
    expect(r.res.status).toBe(401);
    expect(r.cookie).toBe('');
  });

  it('rejects an unknown email the same way (no account enumeration)', async () => {
    const wrong = await signIn('owner.a@a.test', 'nope-nope-nope');
    const unknown = await signIn('nobody@nowhere.test', 'nope-nope-nope');
    expect(unknown.res.status).toBe(wrong.res.status);
    expect(unknown.json?.message).toBe(wrong.json?.message);
  });

  it('a forged or garbage session cookie is 401', async () => {
    const { res } = await api('/api/v1/me', { cookie: 'better-auth.session_token=forged.value' });
    expect(res.status).toBe(401);
  });
});

describe('login (email OTP)', () => {
  it('sends an OTP through the injected sender and signs in with it', async () => {
    otps.length = 0;
    const send = await api('/api/auth/email-otp/send-verification-otp', {
      method: 'POST',
      body: JSON.stringify({ email: 'dispatcher.a@a.test', type: 'sign-in' }),
    });
    expect(send.res.status).toBe(200);
    expect(otps).toHaveLength(1);
    expect(otps[0]!).toMatchObject({ email: 'dispatcher.a@a.test', type: 'sign-in' });
    expect(otps[0]!.otp).toMatch(/^\d{6}$/);

    const signin = await api('/api/auth/sign-in/email-otp', {
      method: 'POST',
      body: JSON.stringify({ email: 'dispatcher.a@a.test', otp: otps[0]!.otp }),
    });
    expect(signin.res.status).toBe(200);
    const cookie = cookieOf(signin.res);
    const me = await api('/api/v1/me', { cookie });
    expect(me.res.status).toBe(200);
    expect(me.json.memberships[0].role).toBe('dispatcher');
  });

  it('rejects a wrong OTP', async () => {
    otps.length = 0;
    await api('/api/auth/email-otp/send-verification-otp', {
      method: 'POST',
      body: JSON.stringify({ email: 'viewer.a@a.test', type: 'sign-in' }),
    });
    const wrong = otps[0]!.otp === '000000' ? '111111' : '000000';
    const r = await api('/api/auth/sign-in/email-otp', {
      method: 'POST',
      body: JSON.stringify({ email: 'viewer.a@a.test', otp: wrong }),
    });
    expect(r.res.status).toBeGreaterThanOrEqual(400);
    expect(cookieOf(r.res)).toBe('');
  });

  it('an OTP cannot be used twice', async () => {
    otps.length = 0;
    await api('/api/auth/email-otp/send-verification-otp', {
      method: 'POST',
      body: JSON.stringify({ email: 'admin.a@a.test', type: 'sign-in' }),
    });
    const body = JSON.stringify({ email: 'admin.a@a.test', otp: otps[0]!.otp });
    expect((await api('/api/auth/sign-in/email-otp', { method: 'POST', body })).res.status).toBe(200);
    expect(
      (await api('/api/auth/sign-in/email-otp', { method: 'POST', body })).res.status,
    ).toBeGreaterThanOrEqual(400);
  });
});

describe('company picker and switching company', () => {
  it('a user in two companies gets both memberships with their per-company role and no default', async () => {
    const cookie = await login('multi@ab.test');
    const { json } = await api('/api/v1/me', { cookie });
    expect(json.memberships).toHaveLength(2);
    const byCo = Object.fromEntries(json.memberships.map((m: any) => [m.company_id, m.role]));
    expect(byCo).toEqual({ [COMPANY_A]: 'viewer', [COMPANY_B]: 'admin' });
    expect(json.active_company_id).toBeNull(); // picker shown
  });

  it('switching company is remembered as last used and X-Company-Id overrides it per request', async () => {
    const cookie = await login('multi@ab.test');
    const sw = await api('/api/v1/session/company', {
      method: 'POST',
      cookie,
      body: JSON.stringify({ company_id: COMPANY_B }),
    });
    expect(sw.res.status).toBe(200);
    expect(sw.json.active_company_id).toBe(COMPANY_B);

    expect((await api('/api/v1/me', { cookie })).json.active_company_id).toBe(COMPANY_B);
    expect((await api('/api/v1/company', { cookie })).json).toMatchObject({
      id: COMPANY_B,
      name: 'Company B',
    });

    // header wins over the remembered company for that request only
    const viaHeader = await api('/api/v1/company', { cookie, company: COMPANY_A });
    expect(viaHeader.json).toMatchObject({ id: COMPANY_A, name: 'Company A' });
    expect((await api('/api/v1/company', { cookie })).json.id).toBe(COMPANY_B);
  });

  it('the last used company survives a new login', async () => {
    const cookie = await login('multi@ab.test');
    expect((await api('/api/v1/me', { cookie })).json.active_company_id).toBe(COMPANY_B);
  });

  it('role follows the company: same user is admin in B (allowed) and viewer in A (forbidden)', async () => {
    const cookie = await login('multi@ab.test');
    expect((await api('/api/v1/members', { cookie, company: COMPANY_B })).res.status).toBe(200);
    const inA = await api('/api/v1/members', { cookie, company: COMPANY_A });
    expect(inA.res.status).toBe(403);
    expect(inA.json.error.code).toBe('forbidden');
  });

  it('tenant data is scoped to the chosen company (members list shows only that company)', async () => {
    const cookie = await login('multi@ab.test');
    const { json } = await api('/api/v1/members', { cookie, company: COMPANY_B });
    const emails = (await su.query(`SELECT id, email FROM auth."user"`)).rows;
    const idToEmail = Object.fromEntries(emails.map((r) => [r.id, r.email]));
    expect(json.data.map((m: any) => idToEmail[m.user_id]).sort()).toEqual([
      'multi@ab.test',
      'owner.b@b.test',
    ]);
  });
});

describe('X-Company-Id is checked against memberships', () => {
  it('a company the user does not belong to is 403 forbidden', async () => {
    const cookie = await login('owner.a@a.test');
    const { res, json } = await api('/api/v1/company', { cookie, company: COMPANY_B });
    expect(res.status).toBe(403);
    expect(json.error.code).toBe('forbidden');
  });

  it('an existing company with no members for this user is 403 as well', async () => {
    const cookie = await login('owner.a@a.test');
    expect((await api('/api/v1/company', { cookie, company: COMPANY_C })).res.status).toBe(403);
  });

  it('a company that does not exist is indistinguishable from a forbidden one (403, not 404)', async () => {
    const cookie = await login('owner.a@a.test');
    const missing = await api('/api/v1/company', { cookie, company: '99999999-9999-4999-8999-999999999999' });
    const other = await api('/api/v1/company', { cookie, company: COMPANY_B });
    expect(missing.res.status).toBe(403);
    expect(missing.json.error.code).toBe(other.json.error.code);
    expect(missing.json.error.message).toBe(other.json.error.message);
  });

  it('a malformed X-Company-Id is rejected before the database (403, never a 500)', async () => {
    const cookie = await login('owner.a@a.test');
    for (const bad of ['not-a-uuid', "' OR 1=1 --", '']) {
      const { res } = await api('/api/v1/company', { cookie, company: bad || undefined });
      expect([200, 403]).toContain(res.status); // empty header = absent = default company
    }
    expect((await api('/api/v1/company', { cookie, company: 'not-a-uuid' })).res.status).toBe(403);
    expect((await api('/api/v1/company', { cookie, company: "' OR 1=1 --" })).res.status).toBe(403);
  });

  it('switching to a company without membership is 403 and does not change the last used one', async () => {
    const cookie = await login('multi@ab.test');
    await api('/api/v1/session/company', {
      method: 'POST',
      cookie,
      body: JSON.stringify({ company_id: COMPANY_A }),
    });
    const bad = await api('/api/v1/session/company', {
      method: 'POST',
      cookie,
      body: JSON.stringify({ company_id: COMPANY_C }),
    });
    expect(bad.res.status).toBe(403);
    expect((await api('/api/v1/me', { cookie })).json.active_company_id).toBe(COMPANY_A);
  });

  it('an inactive membership gives no access', async () => {
    const cookie = await login('inactive@a.test');
    const me = await api('/api/v1/me', { cookie });
    expect(me.json.memberships).toEqual([]);
    expect(me.json.active_company_id).toBeNull();
    expect((await api('/api/v1/company', { cookie, company: COMPANY_A })).res.status).toBe(403);
    expect((await api('/api/v1/members', { cookie, company: COMPANY_A })).res.status).toBe(403);
  });

  it('a tenant route without a session is 401 even with a valid X-Company-Id', async () => {
    const { res, json } = await api('/api/v1/company', { company: COMPANY_A });
    expect(res.status).toBe(401);
    expect(json.error.code).toBe('unauthenticated');
  });

  it('a tenant route with no header and no resolvable default for a multi-company user is 403', async () => {
    // fresh sign-in of a user whose last-used company was never stored: use a user created for this case
    const uid = await createUser('fresh@ab.test');
    await su.query(
      `INSERT INTO memberships (company_id, user_id, role) VALUES ($1,$3,'admin'), ($2,$3,'admin')`,
      [COMPANY_A, COMPANY_B, uid],
    );
    const cookie = await login('fresh@ab.test');
    const res = await api('/api/v1/company', { cookie });
    expect(res.res.status).toBe(403);
    expect(res.json.error.code).toBe('forbidden');
  });
});

describe('role guard per route (roles come from memberships)', () => {
  // GET /members: O A.   GET /live: O A D V.   GET /company: all roles.
  const matrix: Array<[string, number, number, number]> = [
    // email,                 /company, /members, /live
    ['owner.a@a.test', 200, 200, 200],
    ['admin.a@a.test', 200, 200, 200],
    ['dispatcher.a@a.test', 200, 403, 200],
    ['accountant.a@a.test', 200, 403, 403],
    ['driver.a@a.test', 200, 403, 403],
    ['viewer.a@a.test', 200, 403, 200],
  ];
  for (const [email, company, members, live] of matrix) {
    it(`${email.split('.')[0]}: /company ${company}, /members ${members}, /live ${live}`, async () => {
      const cookie = await login(email);
      expect((await api('/api/v1/company', { cookie })).res.status).toBe(company);
      const m = await api('/api/v1/members', { cookie });
      expect(m.res.status).toBe(members);
      if (members === 403) expect(m.json.error.code).toBe('forbidden');
      expect((await api('/api/v1/live', { cookie })).res.status).toBe(live);
    });
  }

  it('the role is read from the database on every request (a demotion applies immediately)', async () => {
    const cookie = await login('admin.a@a.test');
    expect((await api('/api/v1/members', { cookie })).res.status).toBe(200);
    await su.query(
      `UPDATE memberships SET role='viewer' WHERE company_id=$1 AND user_id=(SELECT id FROM auth."user" WHERE email='admin.a@a.test')`,
      [COMPANY_A],
    );
    try {
      expect((await api('/api/v1/members', { cookie })).res.status).toBe(403);
    } finally {
      await su.query(
        `UPDATE memberships SET role='admin' WHERE company_id=$1 AND user_id=(SELECT id FROM auth."user" WHERE email='admin.a@a.test')`,
        [COMPANY_A],
      );
    }
  });

  it('a deactivated membership loses access immediately', async () => {
    const cookie = await login('dispatcher.a@a.test');
    expect((await api('/api/v1/live', { cookie })).res.status).toBe(200);
    const where = `company_id=$1 AND user_id=(SELECT id FROM auth."user" WHERE email='dispatcher.a@a.test')`;
    await su.query(`UPDATE memberships SET active=false WHERE ${where}`, [COMPANY_A]);
    try {
      expect((await api('/api/v1/live', { cookie })).res.status).toBe(403);
    } finally {
      await su.query(`UPDATE memberships SET active=true WHERE ${where}`, [COMPANY_A]);
    }
  });

  it('a role cannot be self-asserted through request headers', async () => {
    const cookie = await login('viewer.a@a.test');
    const { res } = await api('/api/v1/members', {
      cookie,
      headers: { 'x-role': 'owner', 'x-user-role': 'owner' },
    });
    expect(res.status).toBe(403);
  });
});
