import { describe, expect, it } from 'vitest';
import {
  formatDate,
  formatDateTime,
  formatInr,
  formatNumber,
  formatTime24,
} from '../src/lib/format';

describe('formatInr (paise bigint -> Indian grouping)', () => {
  it.each([
    [12500000n, '₹1,25,000'],
    [0n, '₹0'],
    [100n, '₹1'],
    [99n, '₹0.99'],
    [12500050n, '₹1,25,000.50'],
    [99900n, '₹999'],
    [100000n, '₹1,000'],
    [10000000n, '₹1,00,000'],
    [1000000000n, '₹1,00,00,000'],
    [-150000n, '-₹1,500'],
  ])('%s paise -> %s', (paise, expected) => {
    expect(formatInr(paise)).toBe(expected);
  });

  it('is exact beyond Number.MAX_SAFE_INTEGER (no floats)', () => {
    expect(formatInr(900719925474099300n)).toBe('₹9,00,71,99,25,47,40,993');
  });

  it('rejects non-bigint input (money is never a float)', () => {
    // @ts-expect-error money must be bigint paise
    expect(() => formatInr(1250.5)).toThrow();
  });
});

describe('formatNumber', () => {
  it('uses Indian digit grouping', () => {
    expect(formatNumber(125000)).toBe('1,25,000');
    expect(formatNumber(1234567.5)).toBe('12,34,567.5');
    expect(formatNumber(999)).toBe('999');
  });
});

describe('dates and times (company timezone)', () => {
  it('formats a date as "11 Dec 2026"', () => {
    expect(formatDate('2026-12-11T06:00:00Z', 'Asia/Kolkata')).toBe('11 Dec 2026');
    expect(formatDate(new Date('2026-01-05T06:00:00Z'), 'Asia/Kolkata')).toBe('5 Jan 2026');
  });

  it('converts UTC to the company timezone before picking the day', () => {
    // 20:00Z on 10 Dec is 01:30 IST on 11 Dec
    expect(formatDate('2026-12-10T20:00:00Z', 'Asia/Kolkata')).toBe('11 Dec 2026');
    expect(formatDate('2026-12-10T20:00:00Z', 'UTC')).toBe('10 Dec 2026');
  });

  it('formats times in 24 h on web', () => {
    expect(formatTime24('2026-12-10T20:00:00Z', 'Asia/Kolkata')).toBe('01:30');
    expect(formatTime24('2026-12-11T09:05:00Z', 'Asia/Kolkata')).toBe('14:35');
    expect(formatTime24('2026-12-10T18:30:00Z', 'Asia/Kolkata')).toBe('00:00');
  });

  it('formats date and time together', () => {
    expect(formatDateTime('2026-12-11T09:05:00Z', 'Asia/Kolkata')).toBe('11 Dec 2026, 14:35');
  });
});
