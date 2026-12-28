import type { Metadata } from 'next';
import { cookies } from 'next/headers';
import type { ReactNode } from 'react';
import { LocaleProvider } from '../components/LocaleProvider';
import { PageTitle } from '../components/PageTitle';
import { SessionProvider } from '../components/SessionProvider';
import { LOCALE_COOKIE, dirOf, localeOr } from '../lib/i18n';
import './globals.css';

export const metadata: Metadata = {
  description: 'Accounts receivable, accounts payable and cash management',
  // A private system: search engines have nothing to list.
  robots: { index: false, follow: false },
};

export default async function RootLayout({ children }: Readonly<{ children: ReactNode }>) {
  // The language chosen in this browser (English until one is chosen).
  const locale = localeOr((await cookies()).get(LOCALE_COOKIE)?.value);
  return (
    <html lang={locale} dir={dirOf(locale)}>
      <body><PageTitle /><LocaleProvider initial={locale}><SessionProvider>{children}</SessionProvider></LocaleProvider></body>
    </html>
  );
}
