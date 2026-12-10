import { describe, it, expect } from 'vitest';
import { createProbes } from '../src/probes';

describe('createProbes', () => {
  it('fails fast when DATABASE_URL is missing (no hard-coded credentials)', () => {
    expect(() => createProbes({})).toThrow(/DATABASE_URL/);
  });
});
