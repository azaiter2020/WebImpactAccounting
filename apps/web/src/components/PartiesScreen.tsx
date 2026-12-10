'use client';

import { Contact, Pencil, Plus, Search, Truck } from 'lucide-react';
import Link from 'next/link';
import { FormEvent, useEffect, useState } from 'react';
import { EmptyState } from './EmptyState';
import { PageHeader } from './PageHeader';
import { Sidebar } from './Sidebar';
import { SessionNotice } from './SessionNotice';
import { useSession } from './SessionProvider';
import { can } from '../lib/access';
import { KIND_TEXT, type Kind } from '../lib/ar-ap';
import { formatAmount } from '../lib/amounts';
import { listCurrencies, type Currency } from '../lib/currencies';
import { listAccounts, type Account } from '../lib/fx-revaluation';
import { listEntities } from '../lib/session';
import {
  PARTY_TEXT, accountLockReason, assignControlAccount, createParty, partiesWithoutAccount, createPartyRequest, listPartyRecords, newPartyForm, partyForm, partyFormProblem,
  updateParty, updatePartyRequest, type PartyForm, type PartyRecord,
} from '../lib/parties';

/** Customers (kind 'ar') or suppliers (kind 'ap'): the list, a new one, and editing one. */
export function PartiesScreen({ kind }: { kind: Kind }) {
  const t = KIND_TEXT[kind];
  const p = PARTY_TEXT[kind];
  const { token, entityId, access } = useSession();
  const [records, setRecords] = useState<PartyRecord[]>([]);
  const [loadError, setLoadError] = useState('');
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [currencies, setCurrencies] = useState<Currency[]>([]);
  const [baseCurrency, setBaseCurrency] = useState('');
  const [showInactive, setShowInactive] = useState(false);
  const [query, setQuery] = useState('');
  /** The party being edited (null: a new one), or no form open. */
  const [editing, setEditing] = useState<{ record: PartyRecord | null; form: PartyForm } | null>(null);
  const [message, setMessage] = useState<{ text: string; ok: boolean } | null>(null);
  const [saving, setSaving] = useState(false);
  /** The account chosen for the parties that have none. */
  const [backfillAccount, setBackfillAccount] = useState('');

  const canCreate = can(access, kind === 'ar' ? 'createCustomer' : 'createSupplier');
  const canEdit = can(access, kind === 'ar' ? 'editCustomer' : 'editSupplier');

  async function load() {
    if (!token || !entityId) return;
    try {
      setRecords(await listPartyRecords(token, entityId, kind));
      setLoadError('');
    } catch (error) {
      setLoadError(error instanceof Error ? error.message : `Unable to load the ${t.parties}`);
    }
  }

  useEffect(() => {
    if (!token || !entityId) return;
    let current = true;
    void load();
    listAccounts(token, entityId).then(
      (list) => { if (current) setAccounts(list.filter((a) => a.accountType === p.accountType)); },
      () => { /* Then none to choose; the screen says so. */ },
    );
    listCurrencies(token).then((list) => { if (current) setCurrencies(list); }, () => {});
    listEntities(token).then(
      (entities) => { if (current) setBaseCurrency(entities.find((e) => e.id === entityId)?.baseCurrency ?? ''); },
      () => {},
    );
    return () => { current = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token, entityId, kind]);

  function open(record: PartyRecord | null) {
    setMessage(null);
    setEditing({ record, form: record ? partyForm(record, kind) : newPartyForm(baseCurrency) });
  }

  function change<K extends keyof PartyForm>(field: K, value: PartyForm[K]) {
    setEditing((e) => (e ? { ...e, form: { ...e.form, [field]: value } } : e));
  }

  const problem = editing ? partyFormProblem(editing.form, kind, editing.record === null) : null;
  const lockReason = editing ? accountLockReason(editing.record, kind) : null;

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!editing || problem || !token || !entityId) return;
    setSaving(true);
    setMessage(null);
    try {
      if (editing.record) {
        const changes = updatePartyRequest(editing.form, editing.record, kind);
        if (Object.keys(changes).length > 0) await updateParty(token, entityId, kind, editing.record.id, changes);
        setMessage({ text: `${editing.form.name.trim()} saved.`, ok: true });
      } else {
        await createParty(token, entityId, kind, createPartyRequest(editing.form, kind));
        setMessage({ text: `${editing.form.name.trim()} created.`, ok: true });
      }
      setEditing(null);
      await load();
    } catch (error) {
      setMessage({ text: error instanceof Error ? error.message : `Unable to save the ${t.party}`, ok: false });
    } finally {
      setSaving(false);
    }
  }

  async function backfill() {
    if (!token || !entityId || !backfillAccount) return;
    setSaving(true);
    setMessage(null);
    try {
      const result = await assignControlAccount(token, entityId, kind, backfillAccount);
      const account = accounts.find((a) => a.id === backfillAccount);
      setMessage({
        text: `Set ${account ? `${account.code} ${account.nameEn}` : 'the account'} on ${result.updated} ${result.updated === 1 ? t.party : t.parties}`
          + `${result.codes.length > 0 ? ` (${result.codes.slice(0, 10).join(', ')}${result.codes.length > 10 ? ', …' : ''})` : ''}.`,
        ok: true,
      });
      setBackfillAccount('');
      await load();
    } catch (error) {
      setMessage({ text: error instanceof Error ? error.message : `Unable to set the ${t.account} account`, ok: false });
    } finally {
      setSaving(false);
    }
  }

  const missing = partiesWithoutAccount(records);
  const needle = query.trim().toLowerCase();
  const shown = records.filter((r) => (showInactive || r.is_active)
    && (!needle || [r.code, r.name, r.email ?? ''].some((v) => v.toLowerCase().includes(needle))));
  const accountName = (id: string | null) => {
    const account = accounts.find((a) => a.id === id);
    return account ? `${account.code} ${account.nameEn}` : id ? 'Not an active account' : '-';
  };
  const form = editing?.form;
  // A usual currency the company no longer uses is still shown, so the form keeps it unless changed.
  const currencyOptions = form && form.currency && !currencies.some((c) => c.code === form.currency)
    ? [...currencies.map((c) => ({ code: c.code, label: `${c.code} ${c.nameEn}` })), { code: form.currency, label: `${form.currency} (no longer used)` }]
    : currencies.map((c) => ({ code: c.code, label: `${c.code} ${c.nameEn}` }));
  // The current account stays choosable even if it is no longer active or of the right type.
  const accountOptions = form && form.accountId && !accounts.some((a) => a.id === form.accountId)
    ? [...accounts, { id: form.accountId, code: '', nameEn: 'Current account (not an active choice)', accountType: p.accountType, isActive: false }]
    : accounts;

  return (
    <div className="shell">
      <Sidebar active={kind} />
      <main className="main">
        <PageHeader screen={kind} title={`${t.Party}s`}
          subtitle={kind === 'ar'
            ? 'The people and companies you invoice, with their receivable account, terms and credit limit.'
            : 'The people and companies you buy from, with their payable account, terms and withholding tax.'}
          actions={<>
            <Link className="button secondary" href={`/${kind}/invoices`}>{t.invoices}</Link>
            <Link className="button secondary" href={kind === 'ar' ? '/ar/receipts' : '/ap/payments'}>{t.settlements}</Link>
            {canCreate && <button className="button" type="button" onClick={() => open(null)} disabled={!entityId}><Plus size={16} aria-hidden="true" /> New {t.party}</button>}
          </>} />
        <SessionNotice />
        {message && <p className={message.ok ? 'success' : 'error'}>{message.text}</p>}

        {canEdit && missing.length > 0 && !editing && (
          <section className="panel">
            <h2>{missing.length} {missing.length === 1 ? t.party : t.parties} without a {t.account} account</h2>
            <p className="muted">
              {missing.slice(0, 10).map((r) => r.code).join(', ')}{missing.length > 10 ? ', …' : ''}: they can&apos;t take invoices,
              {' '}{t.settlements.toLowerCase()} or postings until one is set. Choose the account to set on all of them, or edit them one by one.
              {' '}Accounts already set are not changed.
            </p>
            <div className="inline-form">
              <label htmlFor="backfill-account">{t.account === 'receivable' ? 'Receivable' : 'Payable'} account</label>
              <select id="backfill-account" value={backfillAccount} onChange={(e) => setBackfillAccount(e.target.value)}>
                <option value="">Choose the account</option>
                {accounts.map((a) => <option key={a.id} value={a.id}>{a.code} {a.nameEn}</option>)}
              </select>
              <button className="button" type="button" disabled={saving || !backfillAccount} onClick={() => void backfill()}>
                Set it on all {missing.length}
              </button>
            </div>
          </section>
        )}

        {editing && form && (
          <section className="panel">
            <h2>{editing.record ? `Edit ${editing.record.code}` : `New ${t.party}`}</h2>
            <form className="form" onSubmit={save}>
              <div className="field">
                <label htmlFor="party-code">Code</label>
                <input id="party-code" value={form.code} onChange={(e) => change('code', e.target.value)} disabled={editing.record !== null} required />
                {editing.record && <span className="muted">The code stays as created.</span>}
              </div>
              <div className="field"><label htmlFor="party-name">Name</label><input id="party-name" value={form.name} onChange={(e) => change('name', e.target.value)} required /></div>
              <div className="field"><label htmlFor="party-name-ar">Arabic name</label><input id="party-name-ar" dir="rtl" value={form.nameAr} onChange={(e) => change('nameAr', e.target.value)} /></div>
              <div className="field"><label htmlFor="party-tax">Tax ID</label><input id="party-tax" value={form.taxId} onChange={(e) => change('taxId', e.target.value)} /></div>
              <div className="field"><label htmlFor="party-email">Email</label><input id="party-email" type="email" value={form.email} onChange={(e) => change('email', e.target.value)} /></div>
              <div className="field"><label htmlFor="party-phone">Phone</label><input id="party-phone" value={form.phone} onChange={(e) => change('phone', e.target.value)} /></div>
              <div className="field">
                <label htmlFor="party-currency">Usual currency</label>
                <select id="party-currency" value={form.currency} onChange={(e) => change('currency', e.target.value)}>
                  <option value="">None</option>
                  {currencyOptions.map((c) => <option key={c.code} value={c.code}>{c.label}</option>)}
                </select>
                <span className="muted">Only the company&apos;s currencies: <Link href="/currencies">choose more</Link>.</span>
              </div>
              <div className="field">
                <label htmlFor="party-account">{t.account === 'receivable' ? 'Receivable' : 'Payable'} account</label>
                <select id="party-account" value={form.accountId} onChange={(e) => change('accountId', e.target.value)} disabled={lockReason !== null} required>
                  <option value="">Choose the account</option>
                  {accountOptions.map((a) => <option key={a.id} value={a.id}>{a.code} {a.nameEn}</option>)}
                </select>
                {lockReason && <span className="muted">{lockReason}</span>}
                {accounts.length === 0 && <span className="warning-text">No active {p.accountType === 'ASSET' ? 'asset' : 'liability'} accounts to choose from.</span>}
              </div>
              <div className="field"><label htmlFor="party-terms">Payment terms (days)</label><input id="party-terms" inputMode="numeric" value={form.paymentTermDays} onChange={(e) => change('paymentTermDays', e.target.value)} /></div>
              <div className="field"><label htmlFor="party-extra">{p.extraLabel}</label><input id="party-extra" inputMode="decimal" value={form.extra} onChange={(e) => change('extra', e.target.value)} /></div>
              {editing.record && (
                <div className="field">
                  <label htmlFor="party-active">
                    <input id="party-active" type="checkbox" checked={form.isActive} onChange={(e) => change('isActive', e.target.checked)} /> Active
                  </label>
                  <span className="muted">An inactive {t.party} gets no new invoices or {t.settlements.toLowerCase()}; its documents stay.</span>
                </div>
              )}
              {problem && <p className="warning-text full-line">{problem}</p>}
              <div className="actions">
                <button className="button" type="submit" disabled={saving || problem !== null}>{saving ? 'Saving…' : editing.record ? 'Save' : `Create ${t.party}`}</button>
                <button className="button secondary" type="button" onClick={() => setEditing(null)}>Cancel</button>
              </div>
            </form>
          </section>
        )}

        <section className="panel">
          <div className="toolbar">
            <h2>{t.Party}s <span className="tab-count">{shown.length}</span></h2>
            <div className="toolbar-end">
              <label className="check-label">
                <input type="checkbox" checked={showInactive} onChange={(e) => setShowInactive(e.target.checked)} /> Show inactive
              </label>
              <div className="search-input">
                <Search size={16} aria-hidden="true" />
                <input type="search" placeholder="Search code, name or email" value={query} onChange={(e) => setQuery(e.target.value)} aria-label={`Search ${t.parties}`} />
              </div>
            </div>
          </div>
          {loadError && <p className="error">{loadError}</p>}
          {records.length === 0 && !loadError ? (
            <EmptyState icon={kind === 'ar' ? Contact : Truck} title={`No ${t.parties} yet`}
              action={canCreate ? <button className="button" type="button" onClick={() => open(null)} disabled={!entityId}><Plus size={16} aria-hidden="true" /> New {t.party}</button> : undefined}>
              {kind === 'ar' ? 'Add a customer to start invoicing and recording receipts.' : 'Add a supplier to record their invoices and pay them.'}
            </EmptyState>
          ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr><th>Code</th><th>Name</th><th>Currency</th><th>{t.account === 'receivable' ? 'Receivable' : 'Payable'} account</th><th>Terms</th><th className="number">{p.extraLabel}</th><th>Status</th><th /></tr>
              </thead>
              <tbody>
                {shown.length === 0 && <tr><td colSpan={8} className="empty">No {t.party} matches.</td></tr>}
                {shown.map((r) => (
                  <tr key={r.id}>
                    <td><span className="account-code">{r.code}</span></td>
                    <td><strong className="cell-title">{r.name}</strong>{r.email && <div className="muted">{r.email}</div>}</td>
                    <td>{r.currency || '—'}</td>
                    <td>{r.account_id ? accountName(r.account_id) : <span className="tag warn">None: needed for documents</span>}</td>
                    <td>{r.payment_term_days} days</td>
                    <td className="number">{kind === 'ar' ? formatAmount(r.credit_limit ?? '0') : `${formatAmount(r.withholding_tax_rate ?? '0')}%`}</td>
                    <td><span className={r.is_active ? 'state state-open' : 'state state-future'}>{r.is_active ? 'Active' : 'Inactive'}</span></td>
                    <td className="row-actions">{canEdit && (
                      <button className="icon-button" type="button" onClick={() => open(r)} title={`Edit ${r.code}`} aria-label={`Edit ${r.code}`}><Pencil size={16} aria-hidden="true" /></button>
                    )}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          )}
        </section>
      </main>
    </div>
  );
}
