import { t } from '../i18n';

export function ErrorState({
  title = t('error.default_title'),
  body = t('error.default_body'),
  requestId,
  onRetry,
}: {
  title?: string;
  /** Translated, user-safe message. Never pass raw server error text or stack traces; use requestId. */
  body?: string;
  requestId?: string;
  onRetry?: () => void;
}) {
  return (
    <div role="alert" className="p-8 text-center">
      <h2>{title}</h2>
      <p>{body}</p>
      {requestId ? <p>{t('error.request_id', { id: requestId })}</p> : null}
      {onRetry ? (
        <button type="button" onClick={onRetry}>
          {t('common.retry')}
        </button>
      ) : null}
    </div>
  );
}
