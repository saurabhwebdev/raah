/* eslint-disable @typescript-eslint/no-explicit-any -- JSON bodies in black-box HTTP tests */
// F-06 acceptance (real PostGIS, no SQL mocks; needs TEST_DATABASE_ADMIN_URL): driver phone OTP login.
//   unknown number rejected; 5 wrong OTPs lock; driver sees only own company; driver row links to the user on
//   first login; SMS goes through the SmsProvider interface; rate limits (docs/build-pack/04-api.md "Auth").
//
// Contract for the implementation (apps/api/src/api.ts), on top of F-05's createApi options:
//   createApi({ ..., smsProvider }) where smsProvider is a `SmsProvider` ({ send(to, body): Promise<{id}> },
//     packages/domain/src/providers). The OTP is delivered ONLY through smsProvider.send (body contains the code).
//   Better Auth phoneNumber + bearer plugins, mounted at /api/auth/*:
//     POST /api/auth/phone-number/send-otp { phoneNumber }        -> 200, sends one SMS
//     POST /api/auth/phone-number/verify   { phoneNumber, code }  -> 200 { token, user }, and the response header
//                                         `set-auth-token` carries the bearer session token (driver app, no cookie)
//     The bearer token authenticates /api/v1/* (`Authorization: Bearer <token>`).
//   Only numbers in `drivers` (active) may log in: for any other number send-otp is refused (4xx, no SMS sent) and
//   nothing is created in auth.user (no sign-up through OTP).
//   First successful verify: drivers.user_id := session user id, and an active `driver` membership exists in the
//   driver's company. Later logins reuse the same user.
//   5 wrong codes for a number lock it: the 6th attempt fails even with the correct code (until a new OTP is sent
//   after the lockout window; not asserted here).
//   send-otp is rate limited per phone number: more than 5 sends in a minute -> 429 (no further SMS).
//   GET /api/v1/me for a driver lists only memberships of the driver's own company; X-Company-Id of another
//   company -> 403 forbidden; /api/v1/company returns the own company.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { createApi } from '../src/api';

const admin = process.env.TEST_DATABASE_ADMIN_URL;
if (!admin) throw new Error('TEST_DATABASE_ADMIN_URL is not set');
const template = process.env.TEST_DATABASE_TEMPLATE ?? 'raah_agents_template';
const dbName = `raah_f06_otp_${process.pid}`;
const loginRole = `raah_login_f06_${process.pid}`;
const authRole = `raah_authlogin_f06_${process.pid}`;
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

const COMPANY_A = '11111111-1111-4111-8111-111111111111';
const COMPANY_B = '22222222-2222-4222-8222-222222222222';
const DEPOT_A = 'aaaaaaaa-0000-4000-8000-000000000001';
const DEPOT_B = 'bbbbbbbb-0000-4000-8000-000000000001';
// Pune POC drivers (phones are fixtures, not real people)
const PHONE_A = '+919800000001'; // company A
const PHONE_A2 = '+919800000004'; // company A, for lockout / rate-limit tests
const PHONE_A3 = '+919800000005'; // company A, for the rate-limit test
const PHONE_A4 = '+919800000006'; // company A, precondition probes (a known number must work)
const PHONE_B = '+919800000002'; // company B
const PHONE_INACTIVE = '+919800000003'; // company A, active = false
const PHONE_LOCK = '+919800000007'; // company A, number-lockout test
const PHONE_TEN = '+919800000008'; // stored as 10 digits (9800000008)
const PHONE_CLEAR = '+919800000009'; // success-clears-counter test
const PHONE_NOSEND = '+919800000010'; // verify-without-send test
const PHONE_UNKNOWN = '+919899999999';

let su: pg.Client;
let server: Server;
let base = '';
let close: () => Promise<void>;
const sms: Array<{ to: string; body: string }> = [];
const smsProvider = {
  async send(to: string, body: string) {
    sms.push({ to, body });
    return { id: `test-sms-${sms.length}` };
  },
};
const lastCode = (to: string): string => {
  const m = [...sms].reverse().find((s) => s.to === to);
  const code = m?.body.match(/\b\d{4,8}\b/)?.[0];
  if (!code) throw new Error(`no OTP sms sent to ${to}`);
  return code;
};

async function post(path: string, body: unknown, headers: Record<string, string> = {}) {
  const res = await fetch(`${base}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: base, ...headers },
    body: JSON.stringify(body),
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
const sendOtp = (phoneNumber: string) => post('/api/auth/phone-number/send-otp', { phoneNumber });
const verify = (phoneNumber: string, code: string) =>
  post('/api/auth/phone-number/verify', { phoneNumber, code });
async function get(path: string, token: string, headers: Record<string, string> = {}) {
  const res = await fetch(`${base}${path}`, {
    headers: { authorization: `Bearer ${token}`, origin: base, ...headers },
  });
  return { res, json: (await res.json().catch(() => undefined)) as any };
}
async function loginDriver(phone: string): Promise<string> {
  expect((await sendOtp(phone)).res.status).toBe(200);
  const v = await verify(phone, lastCode(phone));
  expect(v.res.status).toBe(200);
  const token = v.res.headers.get('set-auth-token');
  expect(token, 'bearer token in set-auth-token header').toBeTruthy();
  return token as string;
}

beforeAll(async () => {
  su = new pg.Client({ connectionString: admin });
  await su.connect();
  await su.query(`DROP DATABASE IF EXISTS ${dbName} WITH (FORCE)`);
  await su
    .query(`CREATE DATABASE ${dbName} TEMPLATE ${template}`)
    .catch(() => su.query(`CREATE DATABASE ${dbName}`));
  await su.end();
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
       ($1,'co-a','Company A','Asia/Kolkata'), ($2,'co-b','Company B','Asia/Kolkata')`,
    [COMPANY_A, COMPANY_B],
  );
  const pune = `ST_SetSRID(ST_MakePoint(73.8567, 18.5204), 4326)::geography`;
  await su.query(
    `INSERT INTO depots (id, company_id, number, code, name, location) VALUES
       ($1,$3,'DEP-1','pune-a','Pune A depot',${pune}), ($2,$4,'DEP-1','pune-b','Pune B depot',${pune})`,
    [DEPOT_A, DEPOT_B, COMPANY_A, COMPANY_B],
  );
  const drivers: Array<[string, string, string, string, string, boolean]> = [
    [COMPANY_A, DEPOT_A, 'DRV-1', 'Ramesh Patil', PHONE_A, true],
    [COMPANY_A, DEPOT_A, 'DRV-2', 'Sunil Jadhav', PHONE_A2, true],
    [COMPANY_A, DEPOT_A, 'DRV-3', 'Kiran More', PHONE_A3, true],
    [COMPANY_A, DEPOT_A, 'DRV-4', 'Inactive Driver', PHONE_INACTIVE, false],
    [COMPANY_A, DEPOT_A, 'DRV-5', 'Probe Driver', PHONE_A4, true],
    [COMPANY_B, DEPOT_B, 'DRV-1', 'Ganesh Shinde', PHONE_B, true],
    [COMPANY_A, DEPOT_A, 'DRV-6', 'Lock Driver', PHONE_LOCK, true],
    [COMPANY_A, DEPOT_A, 'DRV-7', 'Ten Digit Driver', '9800000008', true],
    [COMPANY_A, DEPOT_A, 'DRV-8', 'Clear Driver', PHONE_CLEAR, true],
    [COMPANY_A, DEPOT_A, 'DRV-9', 'NoSend Driver', PHONE_NOSEND, true],
    [COMPANY_A, DEPOT_A, 'DRV-10', 'Six Driver', '6591234567', true], // +65 9123 4567 (Singapore) must not alias it
  ];
  for (const [co, depot, number, name, phone, active] of drivers) {
    await su.query(
      `INSERT INTO drivers (company_id, depot_id, number, name, phone, active) VALUES ($1,$2,$3,$4,$5,$6)`,
      [co, depot, number, name, phone, active],
    );
  }

  server = createServer();
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const created = createApi({
    databaseUrl: urlFor(dbName, loginRole, loginPw),
    authDatabaseUrl: urlFor(dbName, authRole, loginPw),
    secret: 'test-secret-test-secret-test-secret-0123',
    baseUrl: base,
    sendEmailOtp: async () => {},
    smsProvider,
  } as Parameters<typeof createApi>[0]);
  close = created.close;
  server.on('request', created.handler);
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

describe('F-06 driver phone OTP', () => {
  it('sends the OTP through the SmsProvider for a known driver number', async () => {
    const before = sms.length;
    const r = await sendOtp(PHONE_A);
    expect(r.res.status).toBe(200);
    expect(sms.length).toBe(before + 1);
    expect(sms[sms.length - 1]?.to).toBe(PHONE_A);
    expect(sms[sms.length - 1]?.body).toMatch(/\b\d{4,8}\b/);
  });

  it('rejects an unknown number: no SMS, no user created', async () => {
    // precondition: the endpoint exists and a known number works (else a 404 would pass vacuously)
    expect((await sendOtp(PHONE_A4)).res.status).toBe(200);
    const before = sms.length;
    const users = (await su.query(`SELECT count(*)::int AS n FROM auth."user"`)).rows[0].n;
    const r = await sendOtp(PHONE_UNKNOWN);
    expect(r.res.status).toBeGreaterThanOrEqual(400);
    expect(r.res.status).toBeLessThan(500);
    expect(sms.length).toBe(before);
    // verifying with a guessed code must not sign anyone up either
    const v = await verify(PHONE_UNKNOWN, '123456');
    expect(v.res.status).toBeGreaterThanOrEqual(400);
    expect(v.res.headers.get('set-auth-token')).toBeNull();
    expect((await su.query(`SELECT count(*)::int AS n FROM auth."user"`)).rows[0].n).toBe(users);
  });

  it('rejects an inactive driver', async () => {
    expect((await sendOtp(PHONE_A4)).res.status).toBe(200);
    const before = sms.length;
    const r = await sendOtp(PHONE_INACTIVE);
    expect(r.res.status).toBeGreaterThanOrEqual(400);
    expect(r.res.status).toBeLessThan(500);
    expect(sms.length).toBe(before);
  });

  it('a wrong code does not log in', async () => {
    await sendOtp(PHONE_A);
    const good = lastCode(PHONE_A);
    const bad = good === '000000' ? '111111' : '000000';
    const v = await verify(PHONE_A, bad);
    expect(v.res.status).toBeGreaterThanOrEqual(400);
    expect(v.res.headers.get('set-auth-token')).toBeNull();
  });

  it('links the driver row to the user on first login and reuses it afterwards', async () => {
    expect(
      (await su.query(`SELECT user_id FROM drivers WHERE phone=$1`, [PHONE_A])).rows[0].user_id,
    ).toBeNull();
    const token = await loginDriver(PHONE_A);
    const me = await get('/api/v1/me', token);
    expect(me.res.status).toBe(200);
    const linked = (await su.query(`SELECT user_id FROM drivers WHERE phone=$1`, [PHONE_A])).rows[0].user_id;
    expect(linked).toBe(me.json.user.id);
    const role = await su.query(`SELECT role, active FROM memberships WHERE user_id=$1 AND company_id=$2`, [
      linked,
      COMPANY_A,
    ]);
    expect(role.rows).toEqual([{ role: 'driver', active: true }]);
    // second login: same user, still one membership
    const token2 = await loginDriver(PHONE_A);
    const me2 = await get('/api/v1/me', token2);
    expect(me2.json.user.id).toBe(me.json.user.id);
    expect(
      (await su.query(`SELECT count(*)::int AS n FROM memberships WHERE user_id=$1`, [linked])).rows[0].n,
    ).toBe(1);
  });

  it('locks the number after 5 wrong OTPs: even the correct code fails afterwards', async () => {
    await sendOtp(PHONE_A2);
    const good = lastCode(PHONE_A2);
    const bad = good === '000000' ? '111111' : '000000';
    for (let i = 0; i < 5; i++) {
      const v = await verify(PHONE_A2, bad);
      expect(v.res.status).toBeGreaterThanOrEqual(400);
    }
    const v = await verify(PHONE_A2, good);
    expect(v.res.status).toBeGreaterThanOrEqual(400);
    expect(v.res.headers.get('set-auth-token')).toBeNull();
    expect(
      (await su.query(`SELECT user_id FROM drivers WHERE phone=$1`, [PHONE_A2])).rows[0].user_id,
    ).toBeNull();
  });

  it('locks the NUMBER after 5 wrong codes: a new send-otp is refused and a fresh code is not accepted', async () => {
    await sendOtp(PHONE_LOCK);
    const first = lastCode(PHONE_LOCK);
    const bad = first === '000000' ? '111111' : '000000';
    for (let i = 0; i < 5; i++)
      expect((await verify(PHONE_LOCK, bad)).res.status).toBeGreaterThanOrEqual(400);
    const before = sms.length;
    const again = await sendOtp(PHONE_LOCK);
    expect(again.res.status).toBeGreaterThanOrEqual(400);
    expect(sms.length).toBe(before);
    const v = await verify(PHONE_LOCK, first);
    expect(v.res.status).toBeGreaterThanOrEqual(400);
    expect(v.res.headers.get('set-auth-token')).toBeNull();
  });

  it('refuses password and number-change paths: drivers sign in by OTP only, nothing is stored', async () => {
    const accounts = (await su.query(`SELECT count(*)::int AS n FROM auth.account`)).rows[0].n;
    const verifications = (await su.query(`SELECT count(*)::int AS n FROM auth.verification`)).rows[0].n;
    for (const [path, body] of [
      ['/api/auth/phone-number/request-password-reset', { phoneNumber: PHONE_A4 }],
      [
        '/api/auth/phone-number/reset-password',
        { phoneNumber: PHONE_A4, otp: '123456', newPassword: 'x'.repeat(12) },
      ],
      ['/api/auth/sign-in/phone-number', { phoneNumber: PHONE_A4, password: 'x'.repeat(12) }],
    ] as const) {
      const r = await post(path, body);
      expect(r.res.status, path).toBeGreaterThanOrEqual(400);
      expect(r.res.status, path).toBeLessThan(500);
    }
    expect((await su.query(`SELECT count(*)::int AS n FROM auth.account`)).rows[0].n).toBe(accounts);
    expect((await su.query(`SELECT count(*)::int AS n FROM auth.verification`)).rows[0].n).toBe(
      verifications,
    );
  });

  it('refuses verify with updatePhoneNumber (no linking a driver to a signed-in web user)', async () => {
    await sendOtp(PHONE_A4);
    const r = await post('/api/auth/phone-number/verify', {
      phoneNumber: PHONE_A4,
      code: lastCode(PHONE_A4),
      updatePhoneNumber: true,
    });
    expect(r.res.status).toBeGreaterThanOrEqual(400);
    expect(
      (await su.query(`SELECT user_id FROM drivers WHERE phone=$1`, [PHONE_A4])).rows[0].user_id,
    ).toBeNull();
  });

  it('a driver stored with a 10-digit number can log in with the E.164 form', async () => {
    const token = await loginDriver(PHONE_TEN);
    expect((await get('/api/v1/me', token)).res.status).toBe(200);
  });

  it('refuses a foreign number that looks like a 10-digit Indian one: no SMS, no user, no link', async () => {
    // +91 6591234567 is stored; +6591234567 is a Singapore number and must never alias it.
    const before = sms.length;
    const users = (await su.query(`SELECT count(*)::int AS n FROM auth."user"`)).rows[0].n;
    for (const foreign of ['+9800000008', '+6591234567', '+919800000008 ', '919800000008']) {
      expect((await sendOtp(foreign)).res.status, foreign).toBeGreaterThanOrEqual(400);
      expect((await verify(foreign, '123456')).res.status, foreign).toBeGreaterThanOrEqual(400);
    }
    expect(sms.length).toBe(before);
    expect((await su.query(`SELECT count(*)::int AS n FROM auth."user"`)).rows[0].n).toBe(users);
  });

  it('a successful verify clears the wrong-code counter', async () => {
    await sendOtp(PHONE_CLEAR);
    const good = lastCode(PHONE_CLEAR);
    const bad = good === '000000' ? '111111' : '000000';
    for (let i = 0; i < 4; i++) await verify(PHONE_CLEAR, bad);
    expect((await verify(PHONE_CLEAR, good)).res.status).toBe(200);
    await sendOtp(PHONE_CLEAR);
    for (let i = 0; i < 4; i++) await verify(PHONE_CLEAR, bad);
    const again = await sendOtp(PHONE_CLEAR);
    expect(again.res.status).toBe(200); // 4 wrong after the reset: not locked
  });

  it('verify with no code pending is refused and does not count towards the lock', async () => {
    for (let i = 0; i < 8; i++) expect((await verify(PHONE_NOSEND, '123456')).res.status).toBe(400);
    expect((await sendOtp(PHONE_NOSEND)).res.status).toBe(200);
  });

  it('rate limits OTP sends per number (429 after 5 in a minute, no further SMS)', async () => {
    const before = sms.length;
    const statuses: number[] = [];
    for (let i = 0; i < 7; i++) statuses.push((await sendOtp(PHONE_A3)).res.status);
    expect(statuses.slice(0, 5)).toEqual([200, 200, 200, 200, 200]);
    expect(statuses[5]).toBe(429);
    expect(statuses[6]).toBe(429);
    expect(sms.length - before).toBe(5);
  });

  it('a driver sees only their own company', async () => {
    const token = await loginDriver(PHONE_B);
    const me = await get('/api/v1/me', token);
    expect(me.res.status).toBe(200);
    expect(me.json.memberships).toEqual([
      { company_id: COMPANY_B, company_name: 'Company B', role: 'driver' },
    ]);
    expect(me.json.active_company_id).toBe(COMPANY_B);
    const own = await get('/api/v1/company', token);
    expect(own.json).toEqual({ id: COMPANY_B, name: 'Company B' });
    const other = await get('/api/v1/company', token, { 'x-company-id': COMPANY_A });
    expect(other.res.status).toBe(403);
    expect(other.json.error.code).toBe('forbidden');
    // a driver cannot read the member list either (roles O A only)
    expect((await get('/api/v1/members', token)).res.status).toBe(403);
    // no session -> 401
    expect((await get('/api/v1/me', 'not-a-token')).res.status).toBe(401);
  });
});
