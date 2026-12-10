'use client';

import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from 'react';
import { dirOf, localeCookie, translate, type Locale, type MessageKey, type Translate } from '../lib/i18n';

type LocaleContext = { locale: Locale; dir: 'ltr' | 'rtl'; t: Translate; setLocale: (locale: Locale) => void };

const Context = createContext<LocaleContext>({
  locale: 'en', dir: 'ltr', t: (key, vars) => translate('en', key, vars), setLocale: () => {},
});

/**
 * The interface language. The server renders <html lang dir> from the cookie,
 * so the first paint is already the right way round; switching updates the
 * cookie and the document at once.
 */
export function LocaleProvider({ initial, children }: { initial: Locale; children: ReactNode }) {
  const [locale, setState] = useState<Locale>(initial);
  const setLocale = useCallback((next: Locale) => {
    globalThis.document.cookie = localeCookie(next);
    globalThis.document.documentElement.lang = next;
    globalThis.document.documentElement.dir = dirOf(next);
    setState(next);
  }, []);
  const value = useMemo<LocaleContext>(() => ({
    locale, dir: dirOf(locale), setLocale,
    t: (key: MessageKey, vars?: Record<string, string | number>) => translate(locale, key, vars),
  }), [locale, setLocale]);
  return <Context.Provider value={value}>{children}</Context.Provider>;
}

export const useLocale = () => useContext(Context);
