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

  // One row per screen, from the Roles lines in docs/build-pack/05-screens.md (read access included).
  const spec: Array<[string, string]> = [
    ['/plan', 'owner admin dispatcher viewer'], // W11: D A O (V read)
    ['/orders', 'owner admin dispatcher accountant viewer'], // W10: O A D (C V read)
    ['/live', 'owner admin dispatcher viewer'], // W12: D A O V
    ['/cash', 'owner admin dispatcher accountant'], // W14: C A O (D read)
    ['/settings', 'owner admin'], // W3: O A
  ];
  it.each(spec)('%s is shown exactly to the roles 05-screens allows', (path, allowed) => {
    const want = allowed.split(' ');
    for (const r of roles) expect(paths(r).includes(path), `${r} ${path}`).toBe(want.includes(r));
  });

  it('has no nav entry for a screen missing from 05-screens (/routes)', () => {
    for (const r of roles) expect(paths(r)).not.toContain('/routes');
  });
});
