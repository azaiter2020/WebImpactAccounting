import { describe, expect, it } from 'vitest';
import { otherTheme, themeCookie, themeOr } from './theme';

describe('the theme', () => {
  it('is light until dark is chosen, whatever the cookie holds', () => {
    expect([undefined, null, '', 'blue', 'light', 'DARK'].map(themeOr)).toEqual(Array(6).fill('light'));
    expect(themeOr('dark')).toBe('dark');
  });

  it('switches both ways and is kept for a year', () => {
    expect([otherTheme('light'), otherTheme('dark')]).toEqual(['dark', 'light']);
    expect(themeCookie('dark')).toBe('impact.theme=dark; path=/; max-age=31536000; samesite=lax');
  });
});
