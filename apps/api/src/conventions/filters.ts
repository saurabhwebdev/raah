// Filters and sort as plain query params. Values are always bound ($n); column names come from the spec only.
import { validationError } from './errors';

export type FilterDef =
  | { type: 'enum'; column: string; values: string[] }
  | { type: 'date' | 'uuid' | 'timestamp' | 'text'; column: string; op?: '=' | '>=' | '<=' | '>' | '<' };

export interface FilterSpec {
  filters: Record<string, FilterDef>;
  search?: string[];
  sortable?: string[];
}
export interface SortKey {
  column: string;
  desc: boolean;
}
export interface Where {
  text: string;
  values: unknown[];
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const TS = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})$/;
const RESERVED = new Set(['limit', 'cursor', 'q', 'sort']);

function valid(def: FilterDef, v: string): boolean {
  switch (def.type) {
    case 'enum':
      return def.values.includes(v);
    case 'uuid':
      return UUID.test(v);
    case 'date':
      return (
        DATE.test(v) &&
        !Number.isNaN(Date.parse(`${v}T00:00:00Z`)) &&
        new Date(`${v}T00:00:00Z`).toISOString().startsWith(v)
      );
    case 'timestamp':
      return TS.test(v) && !Number.isNaN(Date.parse(v.replace(' ', 'T')));
    default:
      return v.length > 0;
  }
}

export function parseFilters(query: URLSearchParams, spec: FilterSpec): { where: Where; sort: SortKey[] } {
  const errors: Record<string, string> = {};
  const values: unknown[] = [];
  const clauses: string[] = [];
  const bind = (v: unknown) => `$${values.push(v)}`;

  for (const name of new Set(query.keys())) {
    if (RESERVED.has(name)) continue;
    const def = spec.filters[name];
    if (!def) {
      errors[name] = 'unknown parameter';
      continue;
    }
    if (query.getAll(name).length > 1) {
      errors[name] = 'must not be repeated; use a comma-separated list';
      continue;
    }
    const raw = query.get(name) ?? '';
    if (def.type === 'enum') {
      const parts = raw.split(',');
      if (!parts.every((p) => valid(def, p))) errors[name] = `must be one of: ${def.values.join(', ')}`;
      else clauses.push(`${def.column} = ANY(${bind(parts)})`);
    } else if (!valid(def, raw)) {
      errors[name] = `invalid ${def.type}`;
    } else {
      clauses.push(`${def.column} ${def.op ?? '='} ${bind(raw)}`);
    }
  }

  const q = query.get('q');
  if (q) {
    if (!spec.search?.length) errors.q = 'search not supported';
    else {
      const p = bind(`%${q.replace(/[\\%_]/g, '\\$&')}%`);
      clauses.push(`(${spec.search.map((c) => `${c} ILIKE ${p}`).join(' OR ')})`);
    }
  }

  const sort: SortKey[] = [];
  const rawSort = query.get('sort');
  if (rawSort) {
    for (const part of rawSort.split(',')) {
      const desc = part.startsWith('-');
      const column = desc ? part.slice(1) : part;
      if (!spec.sortable?.includes(column)) {
        errors.sort = `must be one of: ${(spec.sortable ?? []).join(', ')}`;
        break;
      }
      sort.push({ column, desc });
    }
  }

  if (Object.keys(errors).length) throw validationError(errors);
  return {
    where: { text: clauses.length ? clauses.map((c) => `(${c})`).join(' AND ') : 'TRUE', values },
    sort,
  };
}
