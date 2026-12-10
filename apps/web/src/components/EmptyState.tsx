import type { ReactNode } from 'react';
import { t } from '../i18n';

export function EmptyState({
  title = t('empty.default_title'),
  body = t('empty.default_body'),
  action,
}: {
  title?: string;
  body?: string;
  action?: ReactNode;
}) {
  return (
    <div className="p-8 text-center">
      <h2>{title}</h2>
      <p>{body}</p>
      {action}
    </div>
  );
}
