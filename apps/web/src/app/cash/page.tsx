'use client';

import { FileInput, FileOutput, RefreshCw, Scale } from 'lucide-react';
import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { useLocale } from '../../components/LocaleProvider';
import { PageHeader } from '../../components/PageHeader';
import { SessionNotice } from '../../components/SessionNotice';
import { useSession } from '../../components/SessionProvider';
import { Sidebar } from '../../components/Sidebar';
import { StatTile } from '../../components/StatTile';
import { formatAmount } from '../../lib/amounts';

type Reconciliation = { asOfDate: string; ar: { invoiceCount: number; openBalance: string }; ap: { invoiceCount: number; openBalance: string } };

/** What customers still owe and what is still owed to suppliers, from the posted subledgers. */
export default function CashPage() {
  const [reconciliation, setReconciliation] = useState<Reconciliation | null>(null);
  const [message, setMessage] = useState<{ text: string; ok: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const { token, entityId } = useSession();
  const { t } = useLocale();

  const loadReconciliation = useCallback(async (): Promise<Reconciliation | null> => {
    if (!entityId) return null;
    const response = await fetch(`/api/v1/entities/${entityId}/ar-ap-reconciliation`, {
      headers: token ? { Authorization: `Bearer ${token}` } : {},
      cache: 'no-store',
    });
    if (!response.ok) return null;
    const data: Reconciliation = await response.json();
    setReconciliation(data);
    return data;
  }, [entityId, token]);

  useEffect(() => { void loadReconciliation(); }, [loadReconciliation]);

  async function refresh() {
    setBusy(true);
    setMessage(null);
    const data = await loadReconciliation().catch(() => null);
    setMessage(data ? { text: t('cash.refreshed', { date: data.asOfDate }), ok: true } : { text: t('cash.failed'), ok: false });
    setBusy(false);
  }

  const r = reconciliation;
  return (
    <div className="shell">
      <Sidebar active="cash" />
      <main className="main">
        <PageHeader screen="cash" title="Cash and reconciliation"
          actions={<button className="button secondary" type="button" onClick={() => void refresh()} disabled={!entityId || busy}><RefreshCw size={16} aria-hidden="true" className={busy ? 'spin' : undefined} /> {t('cash.refresh')}</button>} />
        <SessionNotice />
        {message && <p className={message.ok ? 'success' : 'error'} role="status">{message.text}</p>}
        <section className="kpi-row kpi-3" aria-label={t('cash.balances')}>
          <StatTile label={t('cash.arOpen')} icon={<FileOutput size={16} />} value={r ? String(r.ar.invoiceCount) : '—'}
            foot={<Link href="/ar/invoices">{t('cash.arLink')}</Link>} />
          <StatTile label={t('cash.receivable')} icon={<Scale size={16} />} value={r ? formatAmount(r.ar.openBalance) : '—'}
            foot={<span className="muted">{t('cash.receivableFoot')}</span>} />
          <StatTile label={t('cash.payable')} icon={<FileInput size={16} />} value={r ? formatAmount(r.ap.openBalance) : '—'}
            foot={<span className="muted">{r ? t(r.ap.invoiceCount === 1 ? 'cash.apOpenOne' : 'cash.apOpenMany', { n: r.ap.invoiceCount }) : ''}</span>} />
        </section>
        <section className="panel">
          <h2>{t('cash.title')}</h2>
          <p className="muted">
            {t('cash.explainBefore')} <Link href="/reports/trial-balance">{t('cash.explainLink')}</Link>{t('cash.explainAfter')}
          </p>
        </section>
      </main>
    </div>
  );
}
