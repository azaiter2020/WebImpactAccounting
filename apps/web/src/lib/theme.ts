/**
 * Light or dark screens. Chosen in this browser and kept in a cookie, so the server's first paint
 * already has the right colours (globals.css, `data-theme`). Light until one is chosen.
 */
export type Theme = 'light' | 'dark';

export const THEME_COOKIE = 'impact.theme';
export const themeOr = (value: unknown): Theme => (value === 'dark' ? 'dark' : 'light');
export const otherTheme = (theme: Theme): Theme => (theme === 'dark' ? 'light' : 'dark');
/** The cookie that keeps the choice for a year. */
export const themeCookie = (theme: Theme) => `${THEME_COOKIE}=${theme}; path=/; max-age=31536000; samesite=lax`;
