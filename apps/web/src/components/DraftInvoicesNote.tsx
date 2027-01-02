'use client';

import { FileBarChart } from 'lucide-react';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { useLocale } from './LocaleProvider';
import { useSession } from './SessionProvider';
import { can } from '../lib/access';
import { invoicesHref, listInvoices, type Kind } from '../lib/ar-ap';

/** On a ledger report: the invoices dated up to its last day that are still drafts, so not in it, with a way to them. */
export function DraftInvoicesNote({ to }: { to: string }) {
  const { token, entityId, access } = useSession();
  const { t } = useLocale();
  const [drafts, setDrafts] = useState<Array<{ kind: Kind; count: string }>>([]);
  const sales = can(access, 'readSalesInvoices');
  const purchases = can(access, 'readPurchaseInvoices');
  useEffect(() => {
    if (!token || !entityId) return;
    let current = true;
    const kinds: Kind[] = [...(sales ? ['ar' as const] : []), ...(purchases ? ['ap' as const] : [])];
    void Promise.all(kinds.map((kind) => listInvoices(token, entityId, kind, { status: 'DRAFT', to }).then(
      (page) => ({ kind, count: `${page.invoices.length}${page.nextCursor ? '+' : ''}` }), () => ({ kind, count: '0' }), // Then nothing is said of them.
    ))).then((found) => { if (current) setDrafts(found.filter((d) => d.count !== '0')); });
    return () => { current = false; };
  }, [token, entityId, sales, purchases, to]);
  if (drafts.length === 0) return null;
  return (
    <p className="note no-print" role="note">
      <FileBarChart size={14} aria-hidden="true" /> {t('rep.draftInvoices', { to })}{' '}
      {drafts.map(({ kind, count }, index) => (
        <span key={kind}>{index > 0 && ' · '}<Link href={invoicesHref(kind, { status: 'DRAFT' })}>{t(`rep.drafts.${kind}`, { count })}</Link></span>
      ))}
    </p>
  );
}
