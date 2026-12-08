import type { Metadata } from 'next';
import type { ReactNode } from 'react';
import { SessionProvider } from '../components/SessionProvider';
import './globals.css';

export const metadata: Metadata = {
  title: 'Impact ERP',
  description: 'Accounts receivable, accounts payable and cash management',
};

export default function RootLayout({ children }: Readonly<{ children: ReactNode }>) {
  return (
    <html lang="en">
      <body><SessionProvider>{children}</SessionProvider></body>
    </html>
  );
}
