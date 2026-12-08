'use client';

import { FormEvent, useEffect, useState } from 'react';
import { NotificationsLink } from '../../components/NotificationsLink';

type Supplier = { id: string; code: string; name: string; email?: string; is_active: boolean };

export default function ApPage() {
  const [suppliers, setSuppliers] = useState<Supplier[]>([]);
  const [message, setMessage] = useState('');
  const entityId = process.env['NEXT_PUBLIC_ENTITY_ID'] || '';
  const token = process.env['NEXT_PUBLIC_API_TOKEN'] || '';

  async function loadSuppliers() {
    if (!entityId) return;
    const response = await fetch(`/api/v1/entities/${entityId}/suppliers`, {
      headers: token ? { Authorization: `Bearer ${token}` } : {},
      cache: 'no-store',
    });
    if (response.ok) setSuppliers((await response.json()).suppliers || []);
  }

  useEffect(() => { void loadSuppliers(); }, [entityId, token]);

  async function createSupplier(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setMessage('');
    const form = new FormData(event.currentTarget);
    const response = await fetch(`/api/v1/entities/${entityId}/suppliers`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: JSON.stringify({
        code: form.get('code'),
        name: form.get('name'),
        email: form.get('email') || undefined,
        currency: form.get('currency') || 'LBP',
        paymentTermDays: Number(form.get('paymentTermDays') || 0),
        withholdingTaxRate: Number(form.get('withholdingTaxRate') || 0),
      }),
    });
    if (!response.ok) {
      setMessage((await response.json()).error || 'Unable to create supplier');
      return;
    }
    event.currentTarget.reset();
    setMessage('Supplier created successfully.');
    await loadSuppliers();
  }

  return (
    <div className="shell">
      <aside className="sidebar"><div className="brand">Impact ERP</div><nav className="nav"><a href="/ar">Receivables</a><a className="active" href="/ap">Payables</a><a href="/cash">Cash</a><a href="/inventory">Inventory</a><NotificationsLink /></nav></aside>
      <main className="main">
        <div className="topbar"><h1>Accounts Payable</h1><span className="status">AP</span></div>
        <section className="cards">
          <div className="card"><h2>Suppliers</h2><strong>{suppliers.length}</strong></div>
          <div className="card"><h2>Open invoices</h2><strong>0</strong></div>
          <div className="card"><h2>Payments due</h2><strong>0</strong></div>
        </section>
        <section className="panel">
          <h2>New supplier</h2>
          {!entityId && <p className="error">Set NEXT_PUBLIC_ENTITY_ID to use this screen.</p>}
          {message && <p className={message.includes('successfully') ? 'success' : 'error'}>{message}</p>}
          <form className="form" onSubmit={createSupplier}>
            <div className="field"><label htmlFor="code">Supplier code</label><input id="code" name="code" required /></div>
            <div className="field"><label htmlFor="name">Name</label><input id="name" name="name" required /></div>
            <div className="field"><label htmlFor="email">Email</label><input id="email" name="email" type="email" /></div>
            <div className="field"><label htmlFor="currency">Currency</label><input id="currency" name="currency" defaultValue="LBP" /></div>
            <div className="field"><label htmlFor="paymentTermDays">Payment terms (days)</label><input id="paymentTermDays" name="paymentTermDays" type="number" min="0" defaultValue="30" /></div>
            <div className="field"><label htmlFor="withholdingTaxRate">Withholding tax (%)</label><input id="withholdingTaxRate" name="withholdingTaxRate" type="number" min="0" max="100" step="0.01" defaultValue="0" /></div>
            <div className="actions"><button className="button" type="submit" disabled={!entityId}>Create supplier</button></div>
          </form>
        </section>
        <section className="panel"><h2>Suppliers</h2><div className="table-wrap"><table><thead><tr><th>Code</th><th>Name</th><th>Email</th><th>Status</th></tr></thead><tbody>{suppliers.map((supplier) => <tr key={supplier.id}><td>{supplier.code}</td><td>{supplier.name}</td><td>{supplier.email || '-'}</td><td><span className="status">{supplier.is_active ? 'Active' : 'Inactive'}</span></td></tr>)}</tbody></table></div></section>
      </main>
    </div>
  );
}
