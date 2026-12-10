// Cursor (keyset) pagination: {data, next_cursor}. Never OFFSET, so pages are stable under inserts.
import type { TenantClient } from '../../../../packages/db/src/tenancy';
import { ApiError, validationError } from './errors';
import type { SortKey, Where } from './filters';

export const DEFAULT_LIMIT = 50;
export const MAX_LIMIT = 200;

export function encodeCursor(values: string[]): string {
  return Buffer.from(JSON.stringify(values), 'utf8').toString('base64url');
}

export function decodeCursor(cursor: string): string[] {
  try {
    if (!/^[A-Za-z0-9_-]+$/.test(cursor)) throw new Error('chars');
    const v: unknown = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
    if (!Array.isArray(v) || v.length === 0 || !v.every((x) => typeof x === 'string'))
      throw new Error('shape');
    return v as string[];
  } catch {
    throw validationError({ cursor: 'invalid cursor' });
  }
}

export function parsePagination(q: URLSearchParams): { limit: number; cursor: string | null } {
  let limit = DEFAULT_LIMIT;
  const raw = q.get('limit');
  if (raw !== null) {
    if (!/^\d+$/.test(raw) || Number(raw) < 1 || Number(raw) > MAX_LIMIT) {
      throw validationError({ limit: `must be an integer between 1 and ${MAX_LIMIT}` });
    }
    limit = Number(raw);
  }
  const cursor = q.get('cursor');
  if (cursor !== null) decodeCursor(cursor);
  return { limit, cursor };
}

/** `rows` holds up to limit+1 rows; the extra one only signals another page. */
export function toPage<R extends Record<string, unknown>>(
  rows: R[],
  limit: number,
  keys: string[],
  prefix: string[] = [],
): { data: R[]; next_cursor: string | null } {
  if (rows.length <= limit) return { data: rows, next_cursor: null };
  const data = rows.slice(0, limit);
  const last = data[data.length - 1]!;
  return { data, next_cursor: encodeCursor([...prefix, ...keys.map((k) => String(last[k]))]) };
}

const IDENT = /^[a-z_][a-z0-9_]*$/;

export interface PaginateOpts {
  table: string;
  columns: string[];
  sort: SortKey[];
  limit: number;
  cursor: string | null;
  where?: Where;
}

/**
 * Keyset page over a tenant table (RLS applies through `client`). The id column is appended as a tiebreaker in
 * the direction of the last sort key. Sort columns must be NOT NULL. Identifiers are validated and checked
 * against the catalog; only cursor values and filter values are bound as parameters.
 */
export async function paginate(client: TenantClient, opts: PaginateOpts) {
  const { table, columns, limit } = opts;
  const sort: SortKey[] = [...opts.sort];
  for (const id of [table, ...columns, ...sort.map((s) => s.column)]) {
    if (!IDENT.test(id)) throw validationError({ sort: 'invalid column' });
  }
  const tail = sort.length ? sort[sort.length - 1]!.desc : false;
  if (!sort.some((s) => s.column === 'id')) sort.push({ column: 'id', desc: tail });

  const types = new Map<string, string>(
    (
      await client.query(
        `SELECT attname::text AS name, format_type(atttypid, atttypmod) AS type FROM pg_attribute
          WHERE attrelid = to_regclass($1) AND attnum > 0 AND NOT attisdropped`,
        [`public.${table}`],
      )
    ).rows.map((r: { name: string; type: string }) => [r.name, r.type]),
  );
  const notNull = new Set<string>(
    (
      await client.query(
        `SELECT attname::text AS name FROM pg_attribute
          WHERE attrelid = to_regclass($1) AND attnum > 0 AND NOT attisdropped AND attnotnull`,
        [`public.${table}`],
      )
    ).rows.map((r: { name: string }) => r.name),
  );
  if (!types.size) throw new ApiError('internal', 'Unknown table');
  for (const s of sort)
    if (!types.has(s.column)) throw validationError({ sort: `unknown column ${s.column}` });
  // Keyset comparisons never match NULL, so a nullable sort column would silently drop rows: programmer error.
  for (const s of sort)
    if (!notNull.has(s.column)) throw new ApiError('internal', `Sort column ${s.column} must be NOT NULL`);
  for (const c of columns) if (!types.has(c)) throw new ApiError('internal', 'Unknown column');

  const signature = sort.map((s) => `${s.column}${s.desc ? '-' : '+'}`).join(',');
  const params: unknown[] = [...(opts.where?.values ?? [])];
  const conds = [opts.where?.text ?? 'TRUE'];

  if (opts.cursor) {
    const [sig, ...vals] = decodeCursor(opts.cursor);
    if (sig !== signature || vals.length !== sort.length) {
      throw validationError({ cursor: 'cursor does not match the requested sort' });
    }
    const bind = (i: number) => {
      params.push(vals[i]);
      return `$${params.length}::${types.get(sort[i]!.column)}`;
    };
    // (c0 > v0) OR (c0 = v0 AND c1 > v1) ...: works for mixed directions
    const ors: string[] = [];
    for (let i = 0; i < sort.length; i++) {
      const parts: string[] = [];
      for (let j = 0; j < i; j++) parts.push(`${sort[j]!.column} = ${bind(j)}`);
      parts.push(`${sort[i]!.column} ${sort[i]!.desc ? '<' : '>'} ${bind(i)}`);
      ors.push(`(${parts.join(' AND ')})`);
    }
    conds.push(`(${ors.join(' OR ')})`);
  }

  const keyAliases = sort.map((s, i) => `${s.column}::text AS __k${i}`);
  params.push(limit + 1);
  const sql =
    `SELECT ${[...columns, ...keyAliases].join(', ')} FROM ${table} WHERE ${conds.join(' AND ')} ` +
    `ORDER BY ${sort.map((s) => `${s.column} ${s.desc ? 'DESC' : 'ASC'}`).join(', ')} LIMIT $${params.length}`;
  let rows: Record<string, unknown>[];
  try {
    rows = (await client.query(sql, params)).rows as Record<string, unknown>[];
  } catch (err) {
    // SQLSTATE class 22 (data exception) from a cursor value that does not fit the column type: client error.
    const code = (err as { code?: unknown }).code;
    if (opts.cursor && typeof code === 'string' && code.startsWith('22')) {
      throw validationError({ cursor: 'invalid cursor' });
    }
    throw err;
  }
  const page = toPage(
    rows,
    limit,
    sort.map((_, i) => `__k${i}`),
    [signature],
  );
  const strip = (r: Record<string, unknown>) => {
    const o = { ...r };
    sort.forEach((_, i) => delete o[`__k${i}`]);
    return o;
  };
  return { data: page.data.map(strip), next_cursor: page.next_cursor };
}
