'use client';

import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from 'react';
import { otherTheme, themeCookie, type Theme } from '../lib/theme';

const Context = createContext<{ theme: Theme; switchTheme: () => void }>({ theme: 'light', switchTheme: () => {} });

/** Light or dark screens: the server renders <html data-theme> from the cookie; switching updates both at once. */
export function ThemeProvider({ initial, children }: { initial: Theme; children: ReactNode }) {
  const [theme, setTheme] = useState<Theme>(initial);
  const switchTheme = useCallback(() => {
    const next = otherTheme(theme);
    globalThis.document.cookie = themeCookie(next);
    globalThis.document.documentElement.dataset['theme'] = next;
    setTheme(next);
  }, [theme]);
  const value = useMemo(() => ({ theme, switchTheme }), [theme, switchTheme]);
  return <Context.Provider value={value}>{children}</Context.Provider>;
}

export const useTheme = () => useContext(Context);
