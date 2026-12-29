'use client';

import { createContext, use, useCallback, useContext, useMemo, useState, type ReactNode } from 'react';
import { dirOf, loadArabic, localeCookie, localeReady, translate, type Locale, type MessageKey, type Translate } from '../lib/i18n';

type LocaleContext = { locale: Locale; dir: 'ltr' | 'rtl'; t: Translate; setLocale: (locale: Locale) => void };

const Context = createContext<LocaleContext>({
  locale: 'en', dir: 'ltr', t: (key, vars) => translate('en', key, vars), setLocale: () => {},
});

let first: Promise<boolean> | null = null;
const firstArabic = () => (first ??= loadArabic());

/**
 * The interface language. The server renders <html lang dir> from the cookie,
 * so the first paint is already the right way round; switching updates the
 * cookie and the document at once.
 */
export function LocaleProvider({ initial, children }: { initial: Locale; children: ReactNode }) {
  // The Arabic text is there before the first paint, on the server and here (hydration waits for it).
  // Once only: if it cannot be fetched, the screens show in English rather than not at all.
  // Asked for on every render, ready or not: React counts a render that waited and then did not ask as an error.
  if (initial === 'ar') use(firstArabic());
  const [locale, setState] = useState<Locale>(initial);
  const setLocale = useCallback(async (next: Locale) => {
    if (!localeReady(next) && !await loadArabic()) return;
    globalThis.document.cookie = localeCookie(next);
    globalThis.document.documentElement.lang = next;
    globalThis.document.documentElement.dir = dirOf(next);
    setState(next);
  }, []);
  const value = useMemo<LocaleContext>(() => ({
    locale, dir: dirOf(locale), setLocale: (next) => void setLocale(next),
    t: (key: MessageKey, vars?: Record<string, string | number>) => translate(locale, key, vars),
  }), [locale, setLocale]);
  return <Context.Provider value={value}>{children}</Context.Provider>;
}

export const useLocale = () => useContext(Context);
