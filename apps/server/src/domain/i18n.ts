import { AsyncLocalStorage } from 'node:async_hooks';

export type Locale = 'zh-CN' | 'en';

export const DEFAULT_LOCALE: Locale = 'zh-CN';

const localeStorage = new AsyncLocalStorage<Locale>();

export function parseLocale(raw: string | string[] | undefined | null): Locale {
  const value = Array.isArray(raw) ? raw[0] : raw;
  if (!value) return DEFAULT_LOCALE;
  const normalized = value.trim().toLowerCase();
  if (normalized === 'en' || normalized.startsWith('en-') || normalized.startsWith('en_')) {
    return 'en';
  }
  return DEFAULT_LOCALE;
}

export function withLocale<T>(locale: Locale, fn: () => T): T {
  return localeStorage.run(locale, fn);
}

export function currentLocale(): Locale {
  return localeStorage.getStore() ?? DEFAULT_LOCALE;
}

export function tr(zh: string, en: string, locale: Locale = currentLocale()): string {
  return locale === 'en' ? en : zh;
}
