'use client';

import { FileInput, FileOutput, RefreshCw, Scale } from 'lucide-react';
import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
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
    setMessage(data ? { text: `Refreshed as of ${data.asOfDate}.`, ok: true } : { text: 'The reconciliation could not be loaded.', ok: false });
    setBusy(false);
  }

  const r = reconciliation;
  return (
    <div className="shell">
      <Sidebar active="cash" />
      <main className="main">
        <PageHeader screen="cash" title="Cash and reconciliation"
          subtitle={`Open receivables and payables from the posted subledgers${r ? `, as of ${r.asOfDate}` : ''}.`}
          actions={<button className="button secondary" type="button" onClick={() => void refresh()} disabled={!entityId || busy}><RefreshCw size={16} aria-hidden="true" className={busy ? 'spin' : undefined} /> Refresh</button>} />
        <SessionNotice />
        {message && <p className={message.ok ? 'success' : 'error'} role="status">{message.text}</p>}
        <section className="kpi-row kpi-3" aria-label="Open balances">
          <StatTile label="Customer invoices open" icon={<FileOutput size={16} />} value={r ? String(r.ar.invoiceCount) : '—'}
            foot={<Link href="/ar/invoices">Customer invoices</Link>} />
          <StatTile label="Receivable from customers" icon={<Scale size={16} />} value={r ? formatAmount(r.ar.openBalance) : '—'}
            foot={<span className="muted">Still owed on posted invoices</span>} />
          <StatTile label="Payable to suppliers" icon={<FileInput size={16} />} value={r ? formatAmount(r.ap.openBalance) : '—'}
            foot={<span className="muted">{r ? `${r.ap.invoiceCount} supplier invoice${r.ap.invoiceCount === 1 ? '' : 's'} open` : ''}</span>} />
        </section>
        <section className="panel">
          <h2>Subledger reconciliation</h2>
          <p className="muted">
            Open balances are read straight from posted customer and supplier invoices, receipts and payments. Compare them with the
            receivable and payable control accounts on the <Link href="/reports/trial-balance">trial balance</Link>: a difference means
            something was posted to a control account outside the subledgers.
          </p>
        </section>
      </main>
    </div>
  );
}
