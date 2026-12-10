// F-09: cursor pagination, pure parts. Contract for src/conventions/pagination.ts.
import { describe, expect, it } from 'vitest';
import { ApiError } from '../../src/conventions/errors';
import { decodeCursor, encodeCursor, parsePagination, toPage } from '../../src/conventions/pagination';

const q = (s: string) => new URLSearchParams(s);

describe('parsePagination', () => {
  it('defaults to limit 50 and no cursor', () => {
    expect(parsePagination(q(''))).toEqual({ limit: 50, cursor: null });
  });
  it('accepts limit up to 200', () => {
    expect(parsePagination(q('limit=200')).limit).toBe(200);
    expect(parsePagination(q('limit=1')).limit).toBe(1);
  });
  it.each(['0', '201', '-3', 'abc', '1.5', ''])('rejects limit=%s with validation_failed', (v) => {
    try {
      parsePagination(q(`limit=${v}`));
      expect.unreachable();
    } catch (e) {
      expect(e).toBeInstanceOf(ApiError);
      expect((e as ApiError).code).toBe('validation_failed');
      expect((e as ApiError).details).toHaveProperty('fields.limit');
    }
  });
  it('rejects a garbage cursor with validation_failed on fields.cursor', () => {
    try {
      parsePagination(q('cursor=%%%not-a-cursor'));
      expect.unreachable();
    } catch (e) {
      expect((e as ApiError).code).toBe('validation_failed');
      expect((e as ApiError).details).toHaveProperty('fields.cursor');
    }
  });
});

describe('cursor', () => {
  it('round-trips values and is opaque url-safe text', () => {
    const c = encodeCursor(['2026-12-11T04:30:00.000Z', '0b9f3a52-6a58-4c1c-9d0f-2f0b7a5c1111']);
    expect(c).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(c).not.toContain('2026');
    expect(decodeCursor(c)).toEqual(['2026-12-11T04:30:00.000Z', '0b9f3a52-6a58-4c1c-9d0f-2f0b7a5c1111']);
  });
  it('rejects tampered cursors', () => {
    expect(() => decodeCursor('AAAA')).toThrow(ApiError);
  });
});

describe('toPage', () => {
  const rows = [1, 2, 3, 4].map((n) => ({ id: `id${n}`, created_at: `t${n}` }));
  it('returns next_cursor null on the last page', () => {
    expect(toPage(rows.slice(0, 2), 2, ['created_at', 'id'])).toEqual({
      data: rows.slice(0, 2),
      next_cursor: null,
    });
  });
  it('takes limit+1 rows, drops the extra and cursors on the last returned row', () => {
    const p = toPage(rows.slice(0, 3), 2, ['created_at', 'id']);
    expect(p.data).toEqual(rows.slice(0, 2));
    expect(decodeCursor(p.next_cursor!)).toEqual(['t2', 'id2']);
  });
});
