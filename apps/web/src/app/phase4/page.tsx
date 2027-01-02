'use client';

import { useRouter } from 'next/navigation';
import { useEffect } from 'react';
import { useSession } from '../../components/SessionProvider';
import { formerTabHref } from '../../lib/former-tabs';

/** The address of the screen that held assets, tax, payroll, projects and budgets as tabs: old links and bookmarks go on to the tab's own screen. */
export default function FormerTabsPage() {
  const { ready, access } = useSession();
  const router = useRouter();
  useEffect(() => { if (ready) router.replace(formerTabHref(new URL(globalThis.location.href).searchParams, access)); }, [ready, access, router]);
  return <main className="main" />;
}
