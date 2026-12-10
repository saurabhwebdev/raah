import { describe, expect, it } from 'vitest';
import en from '../src/i18n/en.json';
import { t, hasKey, interpolate } from '../src/i18n';

describe('i18n runtime', () => {
  it('translation file is a flat map of non-empty strings', () => {
    const entries = Object.entries(en as Record<string, unknown>);
    expect(entries.length).toBeGreaterThan(0);
    for (const [k, v] of entries) {
      expect(typeof v, k).toBe('string');
      expect((v as string).trim(), k).not.toBe('');
    }
  });

  it('does not resolve inherited property names as params', () => {
    expect(interpolate('a {constructor} {toString} b', {})).toBe('a {constructor} {toString} b');
    expect(interpolate('a {id} b', { id: 7 })).toBe('a 7 b');
  });

  it('looks up a key', () => {
    expect(t('common.retry')).toBe((en as Record<string, string>)['common.retry']);
    expect(hasKey('common.retry')).toBe(true);
  });

  it('interpolates {params}', () => {
    expect(t('error.request_id', { id: 'req_123' })).toContain('req_123');
    expect(t('error.request_id', { id: 'req_123' })).not.toContain('{id}');
  });

  it('missing keys fail loudly instead of rendering blanks', () => {
    expect(hasKey('does.not.exist')).toBe(false);
    expect(() => t('does.not.exist')).toThrow(/does\.not\.exist/);
  });

  it('has the keys the shell components need', () => {
    for (const k of [
      'common.retry',
      'common.loading',
      'empty.default_title',
      'error.default_title',
      'error.request_id',
      'nav.plan_today',
      'nav.dashboard',
    ]) {
      expect(hasKey(k), k).toBe(true);
    }
  });
});
