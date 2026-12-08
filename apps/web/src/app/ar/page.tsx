'use client';

import { FormEvent, useEffect, useState } from 'react';
import { NotificationsLink } from '../../components/NotificationsLink';

type Customer = {
  id: string;
  code: string;
  name: string;
  email?: string;
  is_active: boolean;
};

export default function ArPage() {
  const [customers, setCustomers] = useState<Customer[]>([]);
  const [message, setMessage] = useState('');
  const entityId = process.env['NEXT_PUBLIC_ENTITY_ID'] || '';
  const token = process.env['NEXT_PUBLIC_API_TOKEN'] || '';

  async function loadCustomers() {
    if (!entityId) return;
    const response = await fetch(`/api/v1/entities/${entityId}/customers`, {
      headers: token ? { Authorization: `Bearer ${token}` } : {},
      cache: 'no-store',
    });
    if (response.ok) {
      const data = await response.json();
      setCustomers(data.customers || []);
    }
  }

  useEffect(() => {
    void loadCustomers();
  }, [entityId, token]);

  async function createCustomer(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setMessage('');
    const form = new FormData(event.currentTarget);
    const response = await fetch(`/api/v1/entities/${entityId}/customers`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify({
        code: form.get('code'),
        name: form.get('name'),
        email: form.get('email') || undefined,
        currency: form.get('currency') || 'LBP',
        paymentTermDays: Number(form.get('paymentTermDays') || 0),
        creditLimit: Number(form.get('creditLimit') || 0),
      }),
    });
    if (!response.ok) {
      setMessage((await response.json()).error || 'Unable to create customer');
      return;
    }
    event.currentTarget.reset();
    setMessage('Customer created successfully.');
    await loadCustomers();
  }

  return (
    <div className="shell">
      <aside className="sidebar">
        <div className="brand">Impact ERP</div>
        <nav className="nav">
          <a className="active" href="/ar">Receivables</a>
          <a href="/ap">Payables</a>
          <a href="/cash">Cash</a>
          <a href="/inventory">Inventory</a>
          <NotificationsLink />
        </nav>
      </aside>
      <main className="main">
        <div className="topbar"><h1>Accounts Receivable</h1><span className="status">AR</span></div>
        <section className="cards">
          <div className="card"><h2>Customers</h2><strong>{customers.length}</strong></div>
          <div className="card"><h2>Open invoices</h2><strong>0</strong></div>
          <div className="card"><h2>Unapplied receipts</h2><strong>0</strong></div>
        </section>
        <section className="panel">
          <h2>New customer</h2>
          {!entityId && <p className="error">Set NEXT_PUBLIC_ENTITY_ID to use this screen.</p>}
          {message && <p className={message.includes('successfully') ? 'success' : 'error'}>{message}</p>}
          <form className="form" onSubmit={createCustomer}>
            <div className="field"><label htmlFor="code">Customer code</label><input id="code" name="code" required /></div>
            <div className="field"><label htmlFor="name">Name</label><input id="name" name="name" required /></div>
            <div className="field"><label htmlFor="email">Email</label><input id="email" name="email" type="email" /></div>
            <div className="field"><label htmlFor="currency">Currency</label><input id="currency" name="currency" defaultValue="LBP" /></div>
            <div className="field"><label htmlFor="paymentTermDays">Payment terms (days)</label><input id="paymentTermDays" name="paymentTermDays" type="number" min="0" defaultValue="30" /></div>
            <div className="field"><label htmlFor="creditLimit">Credit limit</label><input id="creditLimit" name="creditLimit" type="number" min="0" step="0.01" defaultValue="0" /></div>
            <div className="actions"><button className="button" type="submit" disabled={!entityId}>Create customer</button></div>
          </form>
        </section>
        <section className="panel">
          <h2>Customers</h2>
          <div className="table-wrap">
            <table><thead><tr><th>Code</th><th>Name</th><th>Email</th><th>Status</th></tr></thead>
              <tbody>{customers.map((customer) => <tr key={customer.id}><td>{customer.code}</td><td>{customer.name}</td><td>{customer.email || '-'}</td><td><span className="status">{customer.is_active ? 'Active' : 'Inactive'}</span></td></tr>)}</tbody>
            </table>
          </div>
        </section>
      </main>
    </div>
  );
}
