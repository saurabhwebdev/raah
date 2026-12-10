// F-09: filters + sort as plain query params. Contract for src/conventions/filters.ts:
//   parseFilters(query: URLSearchParams, spec) -> { where: { text, values }, sort: {column, desc}[] }
//   Pagination params (limit, cursor) are ignored. Unknown params -> validation_failed (details.fields.<name>).
//   Values are always bound as parameters ($n), never interpolated into SQL text.
import { describe, expect, it } from 'vitest';
import { ApiError } from '../../src/conventions/errors';
import { parseFilters, type FilterSpec } from '../../src/conventions/filters';

const spec: FilterSpec = {
  filters: {
    status: { type: 'enum', column: 'status', values: ['draft', 'ready', 'planned', 'delivered'] },
    delivery_date: { type: 'date', column: 'delivery_date' },
    depot_id: { type: 'uuid', column: 'depot_id' },
    created_after: { type: 'timestamp', column: 'created_at', op: '>=' },
    created_before: { type: 'timestamp', column: 'created_at', op: '<' },
  },
  search: ['number', 'name'],
  sortable: ['created_at', 'number'],
};
const q = (s: string) => new URLSearchParams(s);
const fields = (fn: () => unknown) => {
  try {
    fn();
  } catch (e) {
    expect((e as ApiError).code).toBe('validation_failed');
    return Object.keys(((e as ApiError).details as { fields: object }).fields);
  }
  throw new Error('expected validation_failed');
};

describe('parseFilters', () => {
  it('no params -> empty where, no sort', () => {
    expect(parseFilters(q('limit=10&cursor=abc'), spec)).toEqual({
      where: { text: 'TRUE', values: [] },
      sort: [],
    });
  });
  it('comma list becomes = ANY(array)', () => {
    const r = parseFilters(q('status=ready,planned'), spec);
    expect(r.where.text).toMatch(/status\s*=\s*ANY\(\$1\)/);
    expect(r.where.values).toEqual([['ready', 'planned']]);
  });
  it('repeated params are validation_failed, not silently dropped', () => {
    expect(fields(() => parseFilters(q('status=ready&status=planned'), spec))).toEqual(['status']);
  });
  it('combines filters with AND, binding every value', () => {
    const r = parseFilters(
      q('status=ready&delivery_date=2026-12-11&depot_id=0b9f3a52-6a58-4c1c-9d0f-2f0b7a5c1111'),
      spec,
    );
    expect(r.where.values).toHaveLength(3);
    expect(r.where.text).toMatch(/\$1/);
    expect(r.where.text).toMatch(/\$3/);
    expect(r.where.text).not.toMatch(/2026|0b9f3a52/);
  });
  it('ranges use the configured operator', () => {
    const r = parseFilters(
      q('created_after=2026-12-11T00:00:00%2B05:30&created_before=2026-12-12T00:00:00%2B05:30'),
      spec,
    );
    expect(r.where.text).toMatch(/created_at\s*>=\s*\$1/);
    expect(r.where.text).toMatch(/created_at\s*<\s*\$2/);
  });
  it('q= searches the configured columns case-insensitively, escaping LIKE wildcards', () => {
    const r = parseFilters(q('q=50%25_off'), spec);
    expect(r.where.text).toMatch(/ILIKE/i);
    expect(r.where.text).toMatch(/number/);
    expect(r.where.text).toMatch(/name/);
    expect(r.where.values).toEqual(['%50\\%\\_off%']);
  });
  it('sort=-created_at,number', () => {
    expect(parseFilters(q('sort=-created_at,number'), spec).sort).toEqual([
      { column: 'created_at', desc: true },
      { column: 'number', desc: false },
    ]);
  });
  it('rejects bad values with the offending field named', () => {
    expect(fields(() => parseFilters(q('status=ready,bogus'), spec))).toEqual(['status']);
    expect(fields(() => parseFilters(q('delivery_date=11-12-2026'), spec))).toEqual(['delivery_date']);
    expect(fields(() => parseFilters(q('depot_id=not-a-uuid'), spec))).toEqual(['depot_id']);
    expect(fields(() => parseFilters(q('created_after=yesterday'), spec))).toEqual(['created_after']);
  });
  it('rejects unknown params and non-sortable sort columns (no SQL injection via sort)', () => {
    expect(fields(() => parseFilters(q('colour=red'), spec))).toEqual(['colour']);
    expect(fields(() => parseFilters(q('sort=-password_hash'), spec))).toEqual(['sort']);
    expect(fields(() => parseFilters(q('sort=created_at;drop table outlets'), spec))).toEqual(['sort']);
  });
});
