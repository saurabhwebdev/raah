import { describe, expect, it } from 'vitest';
import { navigationFor, type Role } from '../src/nav/navigation';
import { hasKey } from '../src/i18n';

const roles: Role[] = ['owner', 'admin', 'dispatcher', 'accountant', 'viewer', 'driver'];
const paths = (r: Role) => navigationFor(r).map((i) => i.path);

describe('navigation by role', () => {
  it('every item has a path and an existing i18n label key (no raw labels)', () => {
    for (const r of roles) {
      for (const item of navigationFor(r)) {
        expect(item.path.startsWith('/'), item.path).toBe(true);
        expect(hasKey(item.labelKey), item.labelKey).toBe(true);
        expect(item).not.toHaveProperty('label');
      }
    }
  });

  it('paths are unique per role', () => {
    for (const r of roles) expect(new Set(paths(r)).size).toBe(paths(r).length);
  });

  it('owner and admin see settings; dispatcher, accountant and viewer do not', () => {
    expect(paths('owner')).toContain('/settings');
    expect(paths('admin')).toContain('/settings');
    for (const r of ['dispatcher', 'accountant', 'viewer'] as Role[]) {
      expect(paths(r)).not.toContain('/settings');
    }
  });

  it('plan-today is visible to owner, admin, dispatcher, viewer but not accountant', () => {
    for (const r of ['owner', 'admin', 'dispatcher', 'viewer'] as Role[]) {
      expect(paths(r)).toContain('/plan');
    }
    expect(paths('accountant')).not.toContain('/plan');
  });

  it('accountant sees cash/reconciliation', () => {
    expect(paths('accountant')).toContain('/cash');
  });

  it('driver has no web navigation (driver uses the mobile app)', () => {
    expect(navigationFor('driver')).toEqual([]);
  });
});
