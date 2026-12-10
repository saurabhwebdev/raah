// F-05: Better Auth (email+password, email OTP) mounted at /api/auth/*, and the REST API at /api/v1/*
// (docs/build-pack/04-api.md "Auth"). Roles come from `memberships` and are read on every request;
// X-Company-Id is only ever honoured after it matched an active membership of the session's user.
import { randomUUID } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { betterAuth } from 'better-auth';
import { APIError, createAuthMiddleware } from 'better-auth/api';
import { bearer, emailOTP, phoneNumber } from 'better-auth/plugins';
import { fromNodeHeaders, toNodeHandler } from 'better-auth/node';
import pg from 'pg';
import { createTenantPool, type TenantClient } from '@raah/db';
import type { SmsProvider } from '@raah/domain';

export interface ApiOptions {
  /** LOGIN role that is only a member of raah_app (same as createTenantPool). */
  databaseUrl: string;
  /** LOGIN role that is only a member of raah_auth: Better Auth's own pool (F-04b, docs/adr/0002-auth-role.md). */
  authDatabaseUrl: string;
  secret: string;
  baseUrl: string;
  sendEmailOtp: (m: { email: string; otp: string; type: string }) => Promise<void>;
  /** Delivers driver login OTPs (build pack 06 SmsProvider); the real provider is chosen by the caller. */
  smsProvider?: SmsProvider;
}

// Driver OTP policy (F-06). Numbers only: no sign-up through OTP, 5 wrong codes lock, sends are rate limited.
// v1 is India-only: one canonical spelling (+91 and a 10-digit mobile starting 6-9) is accepted, anything else is
// refused before Better Auth sees it, so a foreign number can never alias an Indian driver's number.
const E164 = /^\+91[6-9][0-9]{9}$/;
const OTP_ATTEMPTS = 5;
const OTP_TTL_SECONDS = 300;
const SEND_LIMITS = [
  { windowMs: 60_000, max: 5 }, // per number per minute
  { windowMs: 3_600_000, max: 20 }, // and per hour
];
// Number lockout: 5 wrong verifies lock the NUMBER (send-otp and verify both refused) for 30 minutes, so asking
// for a new code cannot reset the guess counter.
const LOCK_FAILS = OTP_ATTEMPTS;
const LOCK_MS = 30 * 60_000;

type Role = 'owner' | 'admin' | 'dispatcher' | 'accountant' | 'driver' | 'viewer';
interface Membership {
  company_id: string;
  company_name: string;
  role: Role;
}
interface Ctx {
  user: { id: string; email: string; name: string };
  memberships: Membership[];
  company: Membership; // resolved active company (tenant routes only)
  client: TenantClient;
}

// Route guards (build pack 04: O A D C(accountant) R(driver) V). Roles are data in memberships; this table
// only says which roles a route accepts.
const ALL: Role[] = ['owner', 'admin', 'dispatcher', 'accountant', 'driver', 'viewer'];
const tenantRoutes: Record<string, { roles: Role[]; run: (c: Ctx) => Promise<unknown> }> = {
  'GET /company': {
    roles: ALL,
    run: async (c) =>
      (await c.client.query('SELECT id, name FROM companies WHERE id = app.company_id()')).rows[0],
  },
  'GET /members': {
    roles: ['owner', 'admin'],
    run: async (c) => ({
      data: (
        await c.client.query(
          'SELECT id, user_id, role, depot_ids, active FROM memberships ORDER BY created_at, id',
        )
      ).rows,
    }),
  },
  'GET /live': { roles: ['owner', 'admin', 'dispatcher', 'viewer'], run: async () => ({ data: [] }) },
};

class HttpError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly details?: unknown,
  ) {
    super(message);
  }
}
const unauthenticated = () => new HttpError(401, 'unauthenticated', 'Sign in to continue');
// One message for every company refusal: a missing company looks the same as one the user is not in.
const noCompany = () => new HttpError(403, 'forbidden', 'You do not have access to this company');
const wrongRole = () => new HttpError(403, 'forbidden', 'Your role cannot do this');

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function createApi(opts: ApiOptions): {
  handler: (req: IncomingMessage, res: ServerResponse) => Promise<void>;
  close: () => Promise<void>;
} {
  // Better Auth (and the auth.user "last used company" column) use their own raah_auth pool: raah_app has no
  // access to auth.*. The cross-company membership lookup is a narrow security-definer function called as
  // raah_app; everything touching tenant data goes through createTenantPool().withTenant.
  const authPool = new pg.Pool({ connectionString: opts.authDatabaseUrl, options: '-c search_path=auth' });
  authPool.on('error', () => {});
  const appPool = new pg.Pool({ connectionString: opts.databaseUrl, options: '-c role=raah_app' });
  appPool.on('error', () => {});
  const tenants = createTenantPool(opts.databaseUrl);

  // Sliding-window send log per number. In-memory: correct for one API process; move to the database if the API
  // is ever run as several instances (tracked in the F-06 PR notes).
  const sends = new Map<string, number[]>();
  function allowSend(phone: string): boolean {
    const now = Date.now();
    const longest = Math.max(...SEND_LIMITS.map((l) => l.windowMs));
    const log = (sends.get(phone) ?? []).filter((t) => now - t < longest);
    const blocked = SEND_LIMITS.some((l) => log.filter((t) => now - t < l.windowMs).length >= l.max);
    if (!blocked) log.push(now);
    if (log.length) sends.set(phone, log);
    else sends.delete(phone);
    return !blocked;
  }

  // Wrong-verify counter and lock per number (same single-instance caveat as `sends`). Attempts are counted before
  // Better Auth checks the code and forgiven after a success, so parallel guesses cannot slip past the count.
  const fails = new Map<string, { n: number; lockedUntil: number }>();
  const lockedUntil = (phone: string): number => {
    const f = fails.get(phone);
    if (f && f.lockedUntil && f.lockedUntil <= Date.now()) fails.delete(phone);
    return fails.get(phone)?.lockedUntil ?? 0;
  };
  function countAttempt(phone: string) {
    const f = fails.get(phone) ?? { n: 0, lockedUntil: 0 };
    f.n += 1;
    if (f.n >= LOCK_FAILS) f.lockedUntil = Date.now() + LOCK_MS;
    fails.set(phone, f);
  }

  const auth = betterAuth({
    database: authPool,
    secret: opts.secret,
    baseURL: opts.baseUrl,
    trustedOrigins: [opts.baseUrl],
    // Decision (F-05 review): public sign-up is closed. Users are created by a privileged path (invites,
    // support tooling), never by an anonymous request: avoids pre-hijack of invited emails and account enumeration.
    emailAndPassword: { enabled: true, disableSignUp: true },
    advanced: { defaultCookieAttributes: { httpOnly: true, sameSite: 'lax' } },
    hooks: {
      // Driver phone login: only active drivers' numbers may request or verify an OTP (so OTP never signs anyone
      // up), and sends are rate limited per number. Runs before Better Auth stores or sends anything.
      before: createAuthMiddleware(async (ctx) => {
        // Drivers sign in by OTP only: every other phone-number endpoint (password sign-in, password reset, ...)
        // would skip the checks below, so it is refused outright.
        if (
          ctx.path.includes('phone-number') &&
          ctx.path !== '/phone-number/send-otp' &&
          ctx.path !== '/phone-number/verify'
        ) {
          throw new APIError('NOT_FOUND', { message: 'Not found' });
        }
        if (ctx.path !== '/phone-number/send-otp' && ctx.path !== '/phone-number/verify') return;
        if ((ctx.body as { updatePhoneNumber?: unknown } | undefined)?.updatePhoneNumber) {
          throw new APIError('BAD_REQUEST', { message: 'Changing a phone number is not supported' });
        }
        const phone = (ctx.body as { phoneNumber?: unknown } | undefined)?.phoneNumber;
        if (typeof phone !== 'string' || !E164.test(phone)) {
          throw new APIError('BAD_REQUEST', { message: 'Invalid phone number' });
        }
        const ok = (await authPool.query('SELECT app.driver_phone_allowed($1) AS ok', [phone])).rows[0]?.ok;
        if (ok !== true) throw new APIError('BAD_REQUEST', { message: 'This number cannot sign in' });
        if (lockedUntil(phone) > Date.now()) {
          throw new APIError('TOO_MANY_REQUESTS', { message: 'Too many wrong codes, try again later' });
        }
        if (ctx.path === '/phone-number/verify') {
          // Only count guesses while a code is pending for this number, so a stranger cannot lock a driver out
          // by calling verify when no code was requested.
          const log = sends.get(phone) ?? [];
          if (!log.some((t) => Date.now() - t < OTP_TTL_SECONDS * 1000)) {
            throw new APIError('BAD_REQUEST', { message: 'Invalid code' });
          }
          countAttempt(phone);
        }
        if (ctx.path === '/phone-number/send-otp' && !allowSend(phone)) {
          throw new APIError('TOO_MANY_REQUESTS', { message: 'Too many codes requested, try again later' });
        }
      }),
      after: createAuthMiddleware(async (ctx) => {
        if (ctx.path !== '/phone-number/verify') return;
        const phone = (ctx.body as { phoneNumber?: unknown } | undefined)?.phoneNumber;
        if (typeof phone === 'string' && !(ctx.context.returned instanceof Error)) fails.delete(phone);
      }),
    },
    plugins: [
      bearer(),
      phoneNumber({
        otpLength: 6,
        expiresIn: OTP_TTL_SECONDS,
        allowedAttempts: OTP_ATTEMPTS,
        phoneNumberValidator: (p) => E164.test(p),
        sendOTP: async ({ phoneNumber: to, code }) => {
          if (!opts.smsProvider) throw new Error('no SMS provider configured');
          await opts.smsProvider.send(to, `${code} is your Raah login code. It expires in 5 minutes.`);
        },
        // The hook above guarantees the number belongs to a driver, so creating the user here is not an open sign-up.
        signUpOnVerification: {
          getTempEmail: (p) => `${p.replace(/\D/g, '')}@driver.raah.invalid`,
          getTempName: (p) => p,
        },
        callbackOnVerification: async ({ phoneNumber: p, user }) => {
          await authPool.query('SELECT app.link_driver_user($1, $2)', [p, user.id]);
        },
      }),
      emailOTP({
        disableSignUp: true,
        sendVerificationOTP: ({ email, otp, type }) => opts.sendEmailOtp({ email, otp, type }),
      }),
    ],
  });
  const authHandler = toNodeHandler(auth);

  async function membershipsOf(userId: string): Promise<Membership[]> {
    const r = await appPool.query<Membership>(
      'SELECT company_id, company_name, role FROM app.user_memberships($1)',
      [userId],
    );
    return r.rows;
  }

  const lastUsed = async (userId: string): Promise<string | null> =>
    (await authPool.query('SELECT "lastCompanyId" AS id FROM auth."user" WHERE id = $1', [userId])).rows[0]
      ?.id ?? null;

  /** header > last used > the only membership > null. A header that matches no membership is refused. */
  async function resolveActive(userId: string, header: string | undefined, ms: Membership[]) {
    if (header) {
      if (!UUID.test(header)) throw noCompany();
      const m = ms.find((x) => x.company_id === header.toLowerCase());
      if (!m) throw noCompany();
      return m;
    }
    const last = await lastUsed(userId);
    const fromLast = last ? ms.find((x) => x.company_id === last) : undefined;
    if (fromLast) return fromLast;
    return ms.length === 1 ? ms[0]! : null;
  }

  async function readJson(req: IncomingMessage): Promise<Record<string, unknown>> {
    let size = 0;
    const chunks: Buffer[] = [];
    for await (const c of req) {
      size += (c as Buffer).length;
      if (size > 64 * 1024) throw new HttpError(413, 'validation_failed', 'Body too large');
      chunks.push(c as Buffer);
    }
    try {
      const v: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
      if (v && typeof v === 'object' && !Array.isArray(v)) return v as Record<string, unknown>;
    } catch {
      /* falls through */
    }
    throw new HttpError(422, 'validation_failed', 'Body must be a JSON object');
  }

  async function v1(req: IncomingMessage, path: string): Promise<{ status: number; body: unknown }> {
    const session = await auth.api.getSession({ headers: fromNodeHeaders(req.headers) });
    if (!session) throw unauthenticated();
    const user = { id: session.user.id, email: session.user.email, name: session.user.name };
    const header = (req.headers['x-company-id'] as string | undefined)?.trim() || undefined;
    const ms = await membershipsOf(user.id);
    const key = `${req.method} ${path}`;

    if (key === 'GET /me') {
      const active = await resolveActive(user.id, header, ms);
      return { status: 200, body: { user, memberships: ms, active_company_id: active?.company_id ?? null } };
    }
    if (key === 'POST /session/company') {
      const id = (await readJson(req)).company_id;
      if (typeof id !== 'string')
        throw new HttpError(422, 'validation_failed', 'company_id is required', { fields: ['company_id'] });
      const m = UUID.test(id) ? ms.find((x) => x.company_id === id.toLowerCase()) : undefined;
      if (!m) throw noCompany();
      await authPool.query('UPDATE auth."user" SET "lastCompanyId" = $1 WHERE id = $2', [
        m.company_id,
        user.id,
      ]);
      return { status: 200, body: { active_company_id: m.company_id } };
    }
    const route = tenantRoutes[key];
    if (!route) throw new HttpError(404, 'not_found', 'Not found');
    const company = await resolveActive(user.id, header, ms);
    if (!company) throw noCompany();
    if (!route.roles.includes(company.role)) throw wrongRole();
    const body = await tenants.withTenant(company.company_id, (client) =>
      route.run({ user, memberships: ms, company, client }),
    );
    return { status: 200, body };
  }

  const send = (res: ServerResponse, status: number, body: unknown) => {
    res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' });
    res.end(JSON.stringify(body));
  };

  return {
    async handler(req, res) {
      const path = new URL(req.url ?? '/', 'http://localhost').pathname;
      if (path.startsWith('/api/auth/') || path === '/api/auth') {
        await authHandler(req, res);
        return;
      }
      const requestId = randomUUID();
      try {
        if (!path.startsWith('/api/v1/')) throw new HttpError(404, 'not_found', 'Not found');
        const r = await v1(req, path.slice('/api/v1'.length));
        send(res, r.status, r.body);
      } catch (e) {
        if (e instanceof HttpError) {
          send(res, e.status, {
            error: {
              code: e.code,
              message: e.message,
              request_id: requestId,
              ...(e.details ? { details: e.details } : {}),
            },
          });
        } else {
          console.error(`request ${requestId} failed:`, e instanceof Error ? e.name : 'error');
          send(res, 500, {
            error: { code: 'internal', message: 'Something went wrong', request_id: requestId },
          });
        }
      }
    },
    async close() {
      await Promise.all([tenants.end(), authPool.end(), appPool.end()]);
    },
  };
}
