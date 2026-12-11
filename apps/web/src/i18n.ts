import { useCallback, useSyncExternalStore } from 'react';

export type Locale = 'zh-CN' | 'en';

export const LOCALE_STORAGE_KEY = 'baton.locale';
export const DEFAULT_LOCALE: Locale = 'zh-CN';

export const LOCALE_OPTIONS: readonly { value: Locale; label: string; nativeLabel: string }[] = [
  { value: 'zh-CN', label: '简体中文', nativeLabel: '简体中文' },
  { value: 'en', label: 'English', nativeLabel: 'English' },
];

const listeners = new Set<() => void>();

function normalizeLocale(raw: unknown): Locale {
  if (raw === 'en' || raw === 'en-US' || raw === 'en-GB') return 'en';
  if (raw === 'zh' || raw === 'zh-CN' || raw === 'zh-Hans') return 'zh-CN';
  return DEFAULT_LOCALE;
}

function readStoredLocale(): Locale {
  try {
    if (typeof localStorage !== 'undefined') {
      const stored = localStorage.getItem(LOCALE_STORAGE_KEY);
      if (stored) return normalizeLocale(stored);
    }
  } catch {
    // Ignore storage access errors in restricted environments.
  }
  return DEFAULT_LOCALE;
}

let currentLocale: Locale = readStoredLocale();

function syncDocument(locale: Locale): void {
  if (typeof document === 'undefined') return;
  document.documentElement.lang = locale;
  document.title = locale === 'en' ? 'Today · Baton Command Center' : '今天 · Baton 任务工作台';
}

syncDocument(currentLocale);

if (typeof window !== 'undefined') {
  window.addEventListener('storage', (event) => {
    if (event.key !== LOCALE_STORAGE_KEY) return;
    const next = normalizeLocale(event.newValue);
    if (next === currentLocale) return;
    currentLocale = next;
    syncDocument(currentLocale);
    for (const listener of listeners) listener();
  });
}

export function getLocale(): Locale {
  return currentLocale;
}

export function setLocale(next: Locale): void {
  const normalized = normalizeLocale(next);
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(LOCALE_STORAGE_KEY, normalized);
    }
  } catch {
    // Ignore storage write errors.
  }
  if (normalized === currentLocale) {
    syncDocument(currentLocale);
    return;
  }
  currentLocale = normalized;
  syncDocument(currentLocale);
  for (const listener of listeners) listener();
}

/** Resets in-memory and stored locale back to default (primarily for tests). */
export function resetLocale(): void {
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.removeItem(LOCALE_STORAGE_KEY);
    }
  } catch {
    // Ignore storage errors.
  }
  const changed = currentLocale !== DEFAULT_LOCALE;
  currentLocale = DEFAULT_LOCALE;
  syncDocument(currentLocale);
  if (changed) {
    for (const listener of listeners) listener();
  }
}

export function subscribeLocale(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useLocale(): Locale {
  return useSyncExternalStore(subscribeLocale, getLocale, () => DEFAULT_LOCALE);
}

/** Translates inline bilingual copy using the active locale (or an explicit override). */
export function tr(zh: string, en: string, locale: Locale = currentLocale): string {
  return locale === 'en' ? en : zh;
}

export function useI18n() {
  const locale = useLocale();
  const isEn = locale === 'en';
  const translate = useCallback((zh: string, en: string) => (locale === 'en' ? en : zh), [locale]);
  return {
    locale,
    isEn,
    setLocale,
    tr: translate,
  };
}
