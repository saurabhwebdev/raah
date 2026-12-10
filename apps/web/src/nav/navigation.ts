export type Role = 'owner' | 'admin' | 'dispatcher' | 'accountant' | 'viewer' | 'driver';

export interface NavItem {
  path: string;
  labelKey: string;
  roles: readonly Role[];
}

const ALL_WEB: Role[] = ['owner', 'admin', 'dispatcher', 'accountant', 'viewer'];

// Source of truth: the "Roles" lines in docs/build-pack/05-screens.md (read access counts: a role that
// may read a screen gets the nav entry). Cosmetic only; the API enforces access (apps/api/src/api.ts).
// W13 Exceptions / W15 Reports are added with their screen tickets.
export const NAV_ITEMS: readonly NavItem[] = [
  { path: '/', labelKey: 'nav.dashboard', roles: ALL_WEB },
  { path: '/plan', labelKey: 'nav.plan_today', roles: ['owner', 'admin', 'dispatcher', 'viewer'] },
  {
    path: '/orders',
    labelKey: 'nav.orders',
    roles: ['owner', 'admin', 'dispatcher', 'accountant', 'viewer'],
  },
  { path: '/live', labelKey: 'nav.live', roles: ['owner', 'admin', 'dispatcher', 'viewer'] },
  { path: '/cash', labelKey: 'nav.cash', roles: ['owner', 'admin', 'dispatcher', 'accountant'] },
  { path: '/settings', labelKey: 'nav.settings', roles: ['owner', 'admin'] },
];

export function navigationFor(role: Role): NavItem[] {
  return NAV_ITEMS.filter((i) => i.roles.includes(role));
}
