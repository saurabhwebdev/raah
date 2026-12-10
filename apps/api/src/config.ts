// Config API (F-08): effective config = global defaults (company_id NULL) minus those overridden by the
// company's own row (same natural key) plus the company's own rows. Admins/owners create/patch own overrides.
// All access goes through TenantPool.withTenant (RLS); the global defaults are never written here.
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { TenantClient, TenantPool } from '@raah/db';

export interface AuthUser {
  companyId: string;
  role: string;
  userId?: string;
}
export interface ApiDeps {
  pool: TenantPool;
  authenticate(req: IncomingMessage): Promise<AuthUser | null>;
}

type FieldType = 'text' | 'code' | 'bool' | 'int' | 'json' | 'roles' | { enum: readonly string[] };
interface Field {
  type: FieldType;
  required?: boolean;
  key?: boolean; // part of the natural key: settable on create, immutable afterwards
}
interface Kind {
  table: string;
  entityType: string;
  order: string;
  fields: Record<string, Field>;
}

const STATUS_ENTITIES = [
  'order',
  'order_line',
  'trip',
  'stop',
  'payment',
  'cash_handover',
  'plan_run',
] as const;
const common = {
  translations: { type: 'json' },
  sort: { type: 'int' },
  active: { type: 'bool' },
} as const;

const KINDS: Record<string, Kind> = {
  statuses: {
    table: 'status_definitions',
    entityType: 'status_definition',
    order: 'entity, sort, code',
    fields: {
      entity: { type: { enum: STATUS_ENTITIES }, required: true, key: true },
      code: { type: 'code', required: true, key: true },
      label_en: { type: 'text', required: true },
      is_terminal: { type: 'bool' },
      ...common,
    },
  },
  transitions: {
    table: 'status_transitions',
    entityType: 'status_transition',
    order: 'entity, from_code, to_code',
    fields: {
      entity: { type: { enum: STATUS_ENTITIES }, required: true, key: true },
      from_code: { type: 'code', required: true, key: true },
      to_code: { type: 'code', required: true, key: true },
      roles: { type: 'roles', required: true },
    },
  },
  'failure-reasons': {
    table: 'failure_reasons',
    entityType: 'failure_reason',
    order: 'sort, code',
    fields: {
      code: { type: 'code', required: true, key: true },
      label_en: { type: 'text', required: true },
      applies_to: { type: { enum: ['stop', 'order_line'] } },
      default_next_action: {
        type: { enum: ['retry_today', 'retry_tomorrow', 'return_to_depot', 'cancel'] },
        required: true,
      },
      requires_photo: { type: 'bool' },
      requires_note: { type: 'bool' },
      ...common,
    },
  },
  'payment-types': {
    table: 'payment_types',
    entityType: 'payment_type',
    order: 'sort, code',
    fields: {
      code: { type: 'code', required: true, key: true },
      label_en: { type: 'text', required: true },
      is_cash: { type: 'bool' },
      is_credit: { type: 'bool' },
      requires_reference: { type: 'bool' },
      requires_photo: { type: 'bool' },
      ...common,
    },
  },
};

const WRITE_ROLES = ['owner', 'admin'];
// Closed set: memberships.role plus the non-human actors (build pack 04).
const KNOWN_ROLES = ['owner', 'admin', 'dispatcher', 'accountant', 'driver', 'viewer', 'api_key', 'system'];
const CODE = /^[a-z_]+$/;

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

function checkValue(f: Field, v: unknown): string | null {
  const t = f.type;
  if (typeof t === 'object')
    return typeof v === 'string' && t.enum.includes(v) ? null : `must be one of ${t.enum.join(', ')}`;
  switch (t) {
    case 'text':
      return typeof v === 'string' && v.trim() !== '' ? null : 'must be a non-empty string';
    case 'code':
      return typeof v === 'string' && CODE.test(v) ? null : 'must match ^[a-z_]+$';
    case 'bool':
      return typeof v === 'boolean' ? null : 'must be a boolean';
    case 'int':
      return Number.isInteger(v) && Math.abs(v as number) < 2 ** 31 ? null : 'must be an integer';
    case 'json':
      return v !== null && typeof v === 'object' && !Array.isArray(v) ? null : 'must be an object';
    case 'roles':
      return Array.isArray(v) &&
        v.length > 0 &&
        v.every((x) => typeof x === 'string' && KNOWN_ROLES.includes(x))
        ? null
        : `must be a non-empty array of roles from: ${KNOWN_ROLES.join(', ')}`;
  }
}

function validate(kind: Kind, body: unknown, mode: 'create' | 'patch'): Record<string, unknown> {
  const fields: Record<string, string> = {};
  const out: Record<string, unknown> = {};
  if (body === null || typeof body !== 'object' || Array.isArray(body)) {
    throw new HttpError(422, 'validation_failed', 'Body must be a JSON object', {
      fields: { body: 'must be an object' },
    });
  }
  const b = body as Record<string, unknown>;
  for (const k of Object.keys(b)) {
    const f = Object.hasOwn(kind.fields, k) ? kind.fields[k] : undefined;
    if (!f) fields[k] = 'unknown field';
    else if (mode === 'patch' && f.key) fields[k] = 'cannot be changed';
  }
  for (const [k, f] of Object.entries(kind.fields)) {
    if (mode === 'patch' && f.key) continue;
    if (b[k] === undefined) {
      if (mode === 'create' && f.required) fields[k] = 'is required';
      continue;
    }
    const err = checkValue(f, b[k]);
    if (err) fields[k] = err;
    else out[k] = k === 'label_en' ? (b[k] as string).trim() : b[k];
  }
  if (Object.keys(fields).length) {
    throw new HttpError(422, 'validation_failed', 'Validation failed', { fields });
  }
  return out;
}

function send(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(body));
}

async function readJson(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const c of req) {
    size += (c as Buffer).length;
    if (size > 64 * 1024) throw new HttpError(413, 'payload_too_large', 'Body too large');
    chunks.push(c as Buffer);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new HttpError(400, 'invalid_json', 'Body is not valid JSON');
  }
}

// Build pack 03: a company may add statuses/transitions but may not remove a terminal status.
async function checkStatusIntegrity(
  c: TenantClient,
  entity: unknown,
  code: unknown,
  isTerminal: unknown,
  active: unknown,
): Promise<void> {
  const d = await c.query(
    `SELECT 1 FROM status_definitions WHERE company_id IS NULL AND entity = $1 AND code = $2 AND is_terminal`,
    [entity, code],
  );
  if (d.rows.length && (isTerminal !== true || active === false)) {
    throw new HttpError(422, 'validation_failed', 'Validation failed', {
      fields: { is_terminal: 'a default terminal status must stay terminal and active' },
    });
  }
}

// A status made terminal must have no effective outgoing transitions (mirror of checkTransitionIntegrity).
async function checkNoOutgoing(c: TenantClient, entity: unknown, code: unknown, isTerminal: unknown) {
  if (isTerminal !== true) return;
  const r = await c.query(
    `SELECT 1 FROM status_transitions t
      WHERE t.entity = $1 AND t.from_code = $2
        AND (t.company_id = app.company_id()
             OR (t.company_id IS NULL AND NOT EXISTS (
                   SELECT 1 FROM status_transitions o
                    WHERE o.company_id = app.company_id() AND o.entity = t.entity
                      AND o.from_code = t.from_code AND o.to_code = t.to_code)))
      LIMIT 1`,
    [entity, code],
  );
  if (r.rows.length) {
    throw new HttpError(422, 'validation_failed', 'Validation failed', {
      fields: { is_terminal: 'a status with outgoing transitions cannot be terminal' },
    });
  }
}

// Both codes must be effective statuses for the entity, and from_code must not be terminal.
async function checkTransitionIntegrity(c: TenantClient, entity: unknown, from: unknown, to: unknown) {
  const r = await c.query(
    `SELECT d.code, d.is_terminal FROM status_definitions d
      WHERE d.entity = $1
        AND (d.company_id = app.company_id()
             OR (d.company_id IS NULL AND NOT EXISTS (
                   SELECT 1 FROM status_definitions o
                    WHERE o.company_id = app.company_id() AND o.entity = d.entity AND o.code = d.code)))`,
    [entity],
  );
  const byCode = new Map<string, boolean>(
    r.rows.map((x: { code: string; is_terminal: boolean }) => [x.code, x.is_terminal]),
  );
  const fields: Record<string, string> = {};
  if (!byCode.has(from as string)) fields.from_code = 'is not a status of this entity';
  else if (byCode.get(from as string))
    fields.from_code = 'a terminal status cannot have outgoing transitions';
  if (!byCode.has(to as string)) fields.to_code = 'is not a status of this entity';
  if (Object.keys(fields).length) {
    throw new HttpError(422, 'validation_failed', 'Validation failed', { fields });
  }
}

const keyCols = (kind: Kind) =>
  Object.entries(kind.fields)
    .filter(([, f]) => f.key)
    .map(([k]) => k);

async function list(c: TenantClient, kind: Kind, entity: string | null) {
  const keys = keyCols(kind);
  const same = keys.map((k) => `o.${k} = d.${k}`).join(' AND ');
  const filter = kind.fields.entity ? 'AND ($1::text IS NULL OR d.entity = $1)' : 'AND $1::text IS NULL';
  const orderBy = kind.order
    .split(', ')
    .map((x) => `d.${x}`)
    .join(', ');
  const r = await c.query(
    `SELECT d.* FROM ${kind.table} d
      WHERE (d.company_id = app.company_id()
             OR (d.company_id IS NULL AND NOT EXISTS (
                   SELECT 1 FROM ${kind.table} o WHERE o.company_id = app.company_id() AND ${same})))
        ${filter}
      ORDER BY ${orderBy}`,
    [kind.fields.entity ? entity : null],
  );
  return r.rows.map(present);
}

function present(row: Record<string, unknown>) {
  const { company_id, ...rest } = row;
  return { ...rest, source: company_id === null || company_id === undefined ? 'default' : 'company' };
}

async function recordEvent(
  c: TenantClient,
  who: AuthUser,
  kind: Kind,
  id: string,
  verb: string,
  data: unknown,
) {
  await c.query(
    `INSERT INTO events (company_id, actor_type, actor_id, entity_type, entity_id, event_type, data)
     VALUES (app.company_id(), 'user', $1, $2, $3, $4, $5)`,
    [who.userId ?? null, kind.entityType, id, `config.${kind.entityType}.${verb}`, JSON.stringify(data)],
  );
}

export async function handleConfig(
  req: IncomingMessage,
  res: ServerResponse,
  path: string,
  deps: ApiDeps,
): Promise<boolean> {
  const m = /^\/config\/([a-z-]+)(?:\/([^/]+))?\/?$/.exec(path);
  if (!m) return false;
  const kind = KINDS[m[1] ?? ''];
  if (!kind) return false;
  const id = m[2];
  const method = req.method ?? 'GET';
  const allowed = id ? ['PATCH'] : ['GET', 'POST'];
  if (!allowed.includes(method)) {
    send(res, 405, { error: { code: 'method_not_allowed', message: 'Method not allowed' } });
    return true;
  }
  try {
    const who = await deps.authenticate(req);
    if (!who) throw new HttpError(401, 'unauthenticated', 'Authentication required');
    if (method !== 'GET' && !WRITE_ROLES.includes(who.role)) {
      throw new HttpError(403, 'forbidden', 'Only owners and admins can change config');
    }

    if (method === 'GET') {
      const entity = new URL(req.url ?? '/', 'http://localhost').searchParams.get('entity');
      const data = await deps.pool.withTenant(who.companyId, (c) => list(c, kind, entity));
      send(res, 200, { data });
      return true;
    }

    const body = await readJson(req);
    if (method === 'POST') {
      const v = validate(kind, body, 'create');
      const cols = Object.keys(v);
      const row = await deps.pool.withTenant(who.companyId, async (c) => {
        if (m[1] === 'statuses') {
          await checkStatusIntegrity(c, v.entity, v.code, v.is_terminal, v.active);
          await checkNoOutgoing(c, v.entity, v.code, v.is_terminal);
        }
        if (m[1] === 'transitions') await checkTransitionIntegrity(c, v.entity, v.from_code, v.to_code);
        const ins = await c.query(
          `INSERT INTO ${kind.table} (company_id, ${cols.join(', ')})
           VALUES (app.company_id(), ${cols.map((_, i) => `$${i + 1}`).join(', ')}) RETURNING *`,
          cols.map((k) => (kind.fields[k]?.type === 'json' ? JSON.stringify(v[k]) : v[k])),
        );
        const r = ins.rows[0];
        await recordEvent(c, who, kind, r.id, 'created', v);
        return r;
      });
      send(res, 201, { data: present(row) });
      return true;
    }

    // PATCH
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id ?? '')) {
      throw new HttpError(404, 'not_found', 'Not found');
    }
    const v = validate(kind, body, 'patch');
    const cols = Object.keys(v);
    if (cols.length === 0) {
      throw new HttpError(422, 'validation_failed', 'Nothing to update', {
        fields: { body: 'no updatable fields' },
      });
    }
    const row = await deps.pool.withTenant(who.companyId, async (c) => {
      if (m[1] === 'statuses') {
        const cur = await c.query(
          `SELECT entity, code, is_terminal, active FROM status_definitions
            WHERE id = $1 AND company_id = app.company_id()`,
          [id],
        );
        const o = cur.rows[0];
        if (!o) return null;
        await checkStatusIntegrity(c, o.entity, o.code, v.is_terminal ?? o.is_terminal, v.active ?? o.active);
        await checkNoOutgoing(c, o.entity, o.code, v.is_terminal);
      }
      const upd = await c.query(
        `UPDATE ${kind.table} SET ${cols.map((k, i) => `${k} = $${i + 2}`).join(', ')}, updated_at = now()
          WHERE id = $1 AND company_id = app.company_id() RETURNING *`,
        [id, ...cols.map((k) => (kind.fields[k]?.type === 'json' ? JSON.stringify(v[k]) : v[k]))],
      );
      const r = upd.rows[0];
      if (!r) return null;
      await recordEvent(c, who, kind, r.id, 'updated', v);
      return r;
    });
    if (!row) throw new HttpError(404, 'not_found', 'Not found');
    send(res, 200, { data: present(row) });
  } catch (err) {
    if (err instanceof HttpError) {
      send(res, err.status, {
        error: { code: err.code, message: err.message, ...(err.details ? { details: err.details } : {}) },
      });
    } else if ((err as { code?: string }).code === '23505') {
      send(res, 409, {
        error: { code: 'conflict', message: 'This company already has an override with that key' },
      });
    } else {
      console.error(err);
      send(res, 500, { error: { code: 'internal', message: 'Internal error' } });
    }
  }
  return true;
}
