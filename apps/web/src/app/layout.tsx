import type { Metadata } from 'next';
import { cookies } from 'next/headers';
import type { ReactNode } from 'react';
import { JournalWindow } from '../components/JournalWindow';
import { LocaleProvider } from '../components/LocaleProvider';
import { PageTitle } from '../components/PageTitle';
import { SessionProvider } from '../components/SessionProvider';
import { ThemeProvider } from '../components/ThemeProvider';
import { LOCALE_COOKIE, dirOf, localeOr } from '../lib/i18n';
import { THEME_COOKIE, themeOr } from '../lib/theme';
import './globals.css';

export const metadata: Metadata = {
  description: 'Accounting, stock, payroll and customer relations',
  // A private system: search engines have nothing to list.
  robots: { index: false, follow: false },
};

export default async function RootLayout({ children }: Readonly<{ children: ReactNode }>) {
  // The language chosen in this browser (English until one is chosen).
  const chosen = await cookies();
  const locale = localeOr(chosen.get(LOCALE_COOKIE)?.value);
  const theme = themeOr(chosen.get(THEME_COOKIE)?.value);
  return (
    <html lang={locale} dir={dirOf(locale)} data-theme={theme}>
      <body><PageTitle /><ThemeProvider initial={theme}><LocaleProvider initial={locale}><SessionProvider>{children}<JournalWindow /></SessionProvider></LocaleProvider></ThemeProvider></body>
    </html>
  );
}
