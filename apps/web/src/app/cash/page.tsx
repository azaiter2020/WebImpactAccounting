'use client';

import { useEffect, useState } from 'react';
import { NotificationsLink } from '../../components/NotificationsLink';

type Reconciliation = { asOfDate: string; ar: { invoiceCount: number; openBalance: string }; ap: { invoiceCount: number; openBalance: string } };

export default function CashPage() {
  const [reconciliation, setReconciliation] = useState<Reconciliation | null>(null);
  const [message, setMessage] = useState('');
  const entityId = process.env['NEXT_PUBLIC_ENTITY_ID'] || '';
  const token = process.env['NEXT_PUBLIC_API_TOKEN'] || '';

  async function loadReconciliation() {
    if (!entityId) return;
    const response = await fetch(`/api/v1/entities/${entityId}/ar-ap-reconciliation`, {
      headers: token ? { Authorization: `Bearer ${token}` } : {},
      cache: 'no-store',
    });
    if (response.ok) setReconciliation(await response.json());
  }

  useEffect(() => { void loadReconciliation(); }, [entityId, token]);

  async function refresh() {
    setMessage('');
    await loadReconciliation();
    setMessage(reconciliation ? 'Reconciliation refreshed.' : 'No reconciliation data returned.');
  }

  return (
    <div className="shell">
      <aside className="sidebar"><div className="brand">Impact ERP</div><nav className="nav"><a href="/ar">Receivables</a><a href="/ap">Payables</a><a className="active" href="/cash">Cash</a><a href="/inventory">Inventory</a><NotificationsLink /></nav></aside>
      <main className="main">
        <div className="topbar"><h1>Cash and Reconciliation</h1><span className="status">Treasury</span></div>
        {!entityId && <p className="error">Set NEXT_PUBLIC_ENTITY_ID to use this screen.</p>}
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
