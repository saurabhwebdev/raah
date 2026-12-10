import type { ReactNode } from 'react';
import { NavLink } from 'react-router-dom';
import { t } from '../i18n';
import { navigationFor, type Role } from '../nav/navigation';

export function Layout({ role, children }: { role: Role; children: ReactNode }) {
  const items = navigationFor(role);
  return (
    <div className="flex min-h-screen">
      <aside>
        <div className="font-semibold">{t('app.name')}</div>
        <nav aria-label={t('nav.label')}>
          <ul>
            {items.map((i) => (
              <li key={i.path}>
                <NavLink to={i.path} end={i.path === '/'}>
                  {t(i.labelKey)}
                </NavLink>
              </li>
            ))}
          </ul>
        </nav>
      </aside>
      <main className="flex-1">{children}</main>
    </div>
  );
}
