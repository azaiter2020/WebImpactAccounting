'use client';

import { FormEvent, useEffect, useState } from 'react';
import { Sidebar } from '../../components/Sidebar';
import { useSession } from '../../components/SessionProvider';
import { can } from '../../lib/access';
import { SessionNotice } from '../../components/SessionNotice';
import { CurrencySelect } from '../../components/CurrencySelect';
import { listAccounts, type Account } from '../../lib/fx-revaluation';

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
  const { token, entityId, access } = useSession();
  const [controlAccounts, setControlAccounts] = useState<Account[]>([]);

  useEffect(() => {
    if (!token || !entityId) return;
    let current = true;
    listAccounts(token, entityId).then(
      (accounts) => { if (current) setControlAccounts(accounts.filter((a) => a.accountType === 'ASSET')); },
      () => { /* Then none to choose: the API still takes the customer without one. */ },
    );
    return () => { current = false; };
  }, [token, entityId]);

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
        currency: form.get('currency') || undefined,
        accountId: form.get('accountId') || undefined,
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
      <Sidebar active="ar" />
      <main className="main">
        <div className="topbar"><h1>Accounts Receivable</h1><span className="status">AR</span></div>
        <section className="cards">
          <div className="card"><h2>Customers</h2><strong>{customers.length}</strong></div>
          <div className="card"><h2>Open invoices</h2><strong>0</strong></div>
          <div className="card"><h2>Unapplied receipts</h2><strong>0</strong></div>
        </section>
        <SessionNotice />
        {can(access, 'createCustomer') && (<section className="panel">
          <h2>New customer</h2>
          {message && <p className={message.includes('successfully') ? 'success' : 'error'}>{message}</p>}
          <form className="form" onSubmit={createCustomer}>
            <div className="field"><label htmlFor="code">Customer code</label><input id="code" name="code" required /></div>
            <div className="field"><label htmlFor="name">Name</label><input id="name" name="name" required /></div>
            <div className="field"><label htmlFor="email">Email</label><input id="email" name="email" type="email" /></div>
            <CurrencySelect id="currency" label="Usual currency" />
            <div className="field">
              <label htmlFor="accountId">Receivable account</label>
              <select id="accountId" name="accountId" required defaultValue="">
                <option value="">Choose the account</option>
                {controlAccounts.map((a) => <option key={a.id} value={a.id}>{a.code} {a.nameEn}</option>)}
              </select>
            </div>
            <div className="field"><label htmlFor="paymentTermDays">Payment terms (days)</label><input id="paymentTermDays" name="paymentTermDays" type="number" min="0" defaultValue="30" /></div>
            <div className="field"><label htmlFor="creditLimit">Credit limit</label><input id="creditLimit" name="creditLimit" type="number" min="0" step="0.01" defaultValue="0" /></div>
            <div className="actions"><button className="button" type="submit" disabled={!entityId}>Create customer</button></div>
          </form>
        </section>)}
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
