'use client';

import { useEffect, useState, useCallback } from 'react';
import { Sidebar } from '../../components/Sidebar';
import { useSession } from '../../components/SessionProvider';
import { SessionNotice } from '../../components/SessionNotice';

type Reconciliation = { asOfDate: string; ar: { invoiceCount: number; openBalance: string }; ap: { invoiceCount: number; openBalance: string } };

export default function CashPage() {
  const [reconciliation, setReconciliation] = useState<Reconciliation | null>(null);
  const [message, setMessage] = useState('');
  const { token, entityId } = useSession();

  const loadReconciliation = useCallback(async () => {
    if (!entityId) return;
    const response = await fetch(`/api/v1/entities/${entityId}/ar-ap-reconciliation`, {
      headers: token ? { Authorization: `Bearer ${token}` } : {},
      cache: 'no-store',
    });
    if (response.ok) setReconciliation(await response.json());
  }, [entityId, token]);

  useEffect(() => { void loadReconciliation(); }, [loadReconciliation]);

  async function refresh() {
    setMessage('');
    await loadReconciliation();
    setMessage(reconciliation ? 'Reconciliation refreshed.' : 'No reconciliation data returned.');
  }

  return (
    <div className="shell">
      <Sidebar active="cash" />
      <main className="main">
        <div className="topbar"><h1>Cash and Reconciliation</h1><span className="status">Treasury</span></div>
        <SessionNotice />
        {message && <p className="success">{message}</p>}
        <section className="cards">
          <div className="card"><h2>AR open invoices</h2><strong>{reconciliation?.ar.invoiceCount ?? 0}</strong></div>
          <div className="card"><h2>AR open balance</h2><strong>{reconciliation?.ar.openBalance ?? '0'}</strong></div>
          <div className="card"><h2>AP open balance</h2><strong>{reconciliation?.ap.openBalance ?? '0'}</strong></div>
        </section>
        <section className="panel"><h2>Subledger reconciliation</h2><p>As of {reconciliation?.asOfDate ?? 'today'}, AR and AP open balances are reported directly from posted subledger records.</p><button className="button" type="button" onClick={refresh} disabled={!entityId}>Refresh reconciliation</button></section>
      </main>
    </div>
  );
}
