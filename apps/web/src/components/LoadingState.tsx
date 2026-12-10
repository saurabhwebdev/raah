import { t } from '../i18n';

export function LoadingState() {
  return (
    <div role="status" aria-busy="true" className="animate-pulse p-6">
      <span className="sr-only">{t('common.loading')}</span>
    </div>
  );
}
