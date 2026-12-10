import en from './en.json';

const messages = en as Record<string, string>;

export function hasKey(key: string): boolean {
  return Object.prototype.hasOwnProperty.call(messages, key);
}

export function t(key: string, params: Record<string, string | number> = {}): string {
  const m = hasKey(key) ? messages[key] : undefined;
  if (m === undefined) throw new Error(`Missing i18n key: ${key}`);
  return interpolate(m, params);
}

export function interpolate(message: string, params: Record<string, string | number>): string {
  return message.replace(/\{(\w+)\}/g, (whole, name: string) =>
    Object.prototype.hasOwnProperty.call(params, name) ? String(params[name]) : whole,
  );
}
