// F-09: keyset pagination against real PostGIS, using the real outlets table.
// Contract for src/conventions/pagination.ts:
//   paginate(client: TenantClient, opts: {
//     table: string; columns: string[]; sort: { column: string; desc: boolean }[]  // id is always appended as tiebreaker
//     limit: number; cursor: string | null; where?: { text: string; values: unknown[] } }) -> Promise<{ data: Row[]; next_cursor: string | null }>
//   Keyset (WHERE (sort cols, id) < / > cursor), not OFFSET, so pages are stable while rows are inserted.
//   A cursor from a different sort is rejected with validation_failed.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ApiError } from '../../src/conventions/errors';
import { encodeCursor, paginate } from '../../src/conventions/pagination';
import { COMPANY_A, COMPANY_B, createTestDb, type TestDb } from '../helpers/db';

let db: TestDb;
beforeAll(async () => {
  db = await createTestDb('page');
  // 25 outlets for A; created_at shared by groups of 5 so the id tiebreaker matters. B has 3 that must never show.
  for (let i = 1; i <= 25; i++)
    await insertOutlet(COMPANY_A, `A-${String(i).padStart(3, '0')}`, Math.ceil(i / 5));
  for (let i = 1; i <= 3; i++) await insertOutlet(COMPANY_B, `B-${i}`, 1);
});
afterAll(async () => {
  await db?.drop();
});

// minute offset keeps created_at identical within a group of 5
const insertOutlet = (company: string, number: string, group: number) =>
  db.su.query(
    `INSERT INTO outlets (company_id, number, name, created_at)
     VALUES ($1, $2, 'Kirana ' || $2::text, timestamptz '2026-12-10 04:00:00+00' + make_interval(mins => $3))`,
    [company, number, group],
  );

type Row = { id: string; number: string };
const page = (
  limit: number,
  cursor: string | null,
  desc = true,
  where?: { text: string; values: unknown[] },
) =>
  db.pool.withTenant(COMPANY_A, (c) =>
    paginate(c, {
      table: 'outlets',
      columns: ['id', 'number', 'created_at'],
      sort: [{ column: 'created_at', desc }],
      limit,
      cursor,
      where,
    }),
  ) as Promise<{ data: Row[]; next_cursor: string | null }>;

async function walk(limit: number, between?: () => Promise<void>, desc = true) {
  const seen: string[] = [];
  let cursor: string | null = null;
  let n = 0;
  do {
    const p = await page(limit, cursor, desc);
    seen.push(...p.data.map((r) => r.number));
    cursor = p.next_cursor;
    if (between && n++ === 0) await between();
  } while (cursor);
  return seen;
}

describe('cursor pagination', () => {
  it('walks every row exactly once, newest first, with ties broken by id', async () => {
    const seen = await walk(7);
    expect(seen).toHaveLength(25);
    expect(new Set(seen).size).toBe(25);
    expect(seen.every((n) => n.startsWith('A-'))).toBe(true); // tenant B never leaks
    const truth = (
      await db.su.query(
        `SELECT number FROM outlets WHERE company_id = $1 ORDER BY created_at DESC, id DESC`,
        [COMPANY_A],
      )
    ).rows.map((r) => r.number);
    expect(seen).toEqual(truth);
  });

  it('ascending sort works too', async () => {
    const seen = await walk(10, undefined, false);
    const truth = (
      await db.su.query(`SELECT number FROM outlets WHERE company_id = $1 ORDER BY created_at, id`, [
        COMPANY_A,
      ])
    ).rows.map((r) => r.number);
    expect(seen).toEqual(truth);
  });

  it('last page has next_cursor null; an exact multiple does not produce an empty extra page', async () => {
    const p = await page(25, null);
    expect(p.data).toHaveLength(25);
    expect(p.next_cursor).toBeNull();
    const p5 = await page(5, null);
    expect(p5.next_cursor).not.toBeNull();
  });

  it('is stable under inserts: rows added newer than the cursor appear on no later page, nothing is skipped or repeated', async () => {
    const before = (
      await db.su.query(
        `SELECT number FROM outlets WHERE company_id = $1 ORDER BY created_at DESC, id DESC`,
        [COMPANY_A],
      )
    ).rows.map((r) => r.number);
    const seen = await walk(6, async () => {
      // newest-first listing: these land at the very top, i.e. before the cursor. OFFSET paging would shift every row.
      for (let i = 1; i <= 4; i++) await insertOutlet(COMPANY_A, `NEW-${i}`, 99);
    });
    expect(new Set(seen).size).toBe(seen.length); // no duplicates
    expect(seen.filter((n) => !n.startsWith('NEW-'))).toEqual(before); // nothing skipped, order preserved
    expect(seen.some((n) => n.startsWith('NEW-'))).toBe(false); // newer-than-cursor rows are not injected mid-walk
  });

  it('is stable under inserts landing after the cursor: no duplicates, no skips of pre-existing rows', async () => {
    const before = (
      await db.su.query(`SELECT number FROM outlets WHERE company_id = $1 ORDER BY created_at ASC, id ASC`, [
        COMPANY_A,
      ])
    ).rows.map((r) => r.number);
    const seen = await walk(
      6,
      async () => {
        await insertOutlet(COMPANY_A, 'LATE-1', 500);
        await insertOutlet(COMPANY_A, 'EARLY-1', 0); // sorts before the cursor in ascending order
      },
      false,
    );
    expect(new Set(seen).size).toBe(seen.length);
    for (const n of before) expect(seen).toContain(n);
    expect(seen).toContain('LATE-1');
    expect(seen).not.toContain('EARLY-1');
  });

  it('combines with filters', async () => {
    const p = await page(50, null, true, { text: `number LIKE $1`, values: ['A-00%'] });
    expect(p.data.every((r) => r.number.startsWith('A-00'))).toBe(true);
    expect(p.data).toHaveLength(9);
  });

  it('rejects a cursor made for another sort direction with validation_failed', async () => {
    const p = await page(5, null, true);
    const err = await page(5, p.next_cursor, false).catch((e) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect(err.code).toBe('validation_failed');
  });

  it('rejects an unknown sort column and never interpolates input into SQL', async () => {
    const err = await db.pool
      .withTenant(COMPANY_A, (c) =>
        paginate(c, {
          table: 'outlets',
          columns: ['id'],
          sort: [{ column: 'id; DROP TABLE outlets', desc: false }],
          limit: 5,
          cursor: null,
        }),
      )
      .catch((e) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect((await db.su.query(`SELECT count(*) FROM outlets`)).rows[0].count).not.toBe('0');
  });
});

describe('tampered cursor values', () => {
  it('a correctly shaped cursor with unparsable values is validation_failed with fields.cursor, not a 500', async () => {
    const sig = 'created_at-,id-';
    for (const vals of [
      ['garbage', 'x'],
      ['2026-12-10T04:00:00.000Z', 'not-a-uuid'],
    ]) {
      const err = await page(5, encodeCursor([sig, ...vals])).catch((e) => e);
      expect(err).toBeInstanceOf(ApiError);
      expect(err.code).toBe('validation_failed');
      expect(err.details.fields.cursor).toBeDefined();
    }
  });
});

describe('nullable sort columns', () => {
  it('rejects a nullable sort column as an internal (programmer) error', async () => {
    const err = await db.pool
      .withTenant(COMPANY_A, (c) =>
        paginate(c, {
          table: 'outlets',
          columns: ['id', 'number'],
          sort: [{ column: 'external_code', desc: false }],
          limit: 5,
          cursor: null,
        }),
      )
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect((err as ApiError).code).toBe('internal');
  });
});
