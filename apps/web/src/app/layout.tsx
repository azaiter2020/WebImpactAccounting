import type { Metadata } from 'next';
import { cookies } from 'next/headers';
import type { ReactNode } from 'react';
import { LocaleProvider } from '../components/LocaleProvider';
import { SessionProvider } from '../components/SessionProvider';
import { LOCALE_COOKIE, dirOf, localeOr } from '../lib/i18n';
import './globals.css';

export const metadata: Metadata = {
  title: 'Impact ERP',
  description: 'Accounts receivable, accounts payable and cash management',
};

export default async function RootLayout({ children }: Readonly<{ children: ReactNode }>) {
  // The language chosen in this browser (English until one is chosen).
  const locale = localeOr((await cookies()).get(LOCALE_COOKIE)?.value);
  return (
    <html lang={locale} dir={dirOf(locale)}>
      <body><LocaleProvider initial={locale}><SessionProvider>{children}</SessionProvider></LocaleProvider></body>
    </html>
  );
}
