'use client';

import { HandCoins, Plus, Wallet } from 'lucide-react';
import Link from 'next/link';
import { FormEvent, useEffect, useState } from 'react';
import { EmptyState } from './EmptyState';
import { PageHeader } from './PageHeader';
import { can } from '../lib/access';
import { amountString, formatAmount } from '../lib/amounts';
import {
  KIND_TEXT, MissingRealizedAccountsError, PAYMENT_METHODS, PAYMENT_METHOD_TEXT, autoAllocate, createSettlement, listCashAccounts,
  listOpenInvoices, listParties, listSettlements, newSettlementForm, noRate, settlementFormProblem, settlementPreview, settlementRequest,
  type CashAccount, type Invoice, type Kind, type Party, type Settlement, type SettlementForm,
} from '../lib/ar-ap';
import { localToday } from '../lib/periods';
import { listEntities } from '../lib/session';
import { RateField } from './RateField';
import { SessionNotice } from './SessionNotice';
import { useSession } from './SessionProvider';
import { Sidebar } from './Sidebar';

const message = (e: unknown, fallback: string) => (e instanceof Error ? e.message : fallback);
const newKey = () => globalThis.crypto?.randomUUID?.() ?? `set-${Date.now()}-${Math.random().toString(36).slice(2)}`;

/** Gain or loss text for an amount in ten-thousandths (or an exact string). */
function gainOrLoss(value: bigint | string, currency: string): string {
  const scaled = typeof value === 'string' ? value : amountString(value);
  const negative = scaled.startsWith('-');
  return `${negative ? 'loss' : 'gain'} ${formatAmount(negative ? scaled.slice(1) : scaled)} ${currency}`;
}

/** Customer receipts (kind 'ar') or supplier payments ('ap'): record one against open invoices, and list them. */
export function SettlementsScreen({ kind }: { kind: Kind }) {
  const t = KIND_TEXT[kind];
  const { token, entityId, access } = useSession();
  const allowCreate = can(access, kind === 'ar' ? 'createReceipt' : 'createPayment');
  const [baseCurrency, setBaseCurrency] = useState('');
  const [parties, setParties] = useState<Party[]>([]);
  const [cashAccounts, setCashAccounts] = useState<CashAccount[]>([]);
  const [settlements, setSettlements] = useState<Settlement[] | null>(null);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [form, setForm] = useState<SettlementForm | null>(null);
  const [openInvoices, setOpenInvoices] = useState<Invoice[]>([]);
  const [submitted, setSubmitted] = useState(false);
  const [formKey, setFormKey] = useState(newKey);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [missingAccounts, setMissingAccounts] = useState(false);
  const [notice, setNotice] = useState('');

  useEffect(() => {
    if (!token || !entityId) return;
    let current = true;
    listEntities(token).then((entities) => { if (current) setBaseCurrency(entities.find((e) => e.id === entityId)?.baseCurrency ?? ''); }, () => {});
    listParties(token, entityId, kind).then((list) => { if (current) setParties(list); }, () => {});
    if (allowCreate) listCashAccounts(token, entityId).then((list) => { if (current) setCashAccounts(list.filter((c) => c.isActive)); }, () => {});
    listSettlements(token, entityId, kind).then(
      (page) => { if (current) { setSettlements(page.settlements); setNextCursor(page.nextCursor); } },
      (e: unknown) => { if (current) setError(message(e, `Unable to load the ${t.settlement}s`)); },
    );
    return () => { current = false; };
  }, [token, entityId, kind, allowCreate, t.settlement]);

  const cashAccount = cashAccounts.find((c) => c.id === form?.cashAccountId);
  const currency = cashAccount?.currency ?? '';

  // The chosen party's open invoices in the cash account's currency.
  useEffect(() => {
    setOpenInvoices([]);
    if (!token || !entityId || !form?.partyId || !currency) return;
    let current = true;
    listOpenInvoices(token, entityId, kind, form.partyId, currency).then(
      (list) => { if (current) setOpenInvoices(list); },
      (e: unknown) => { if (current) setError(message(e, 'Unable to load the open invoices')); },
    );
    return () => { current = false; };
  }, [token, entityId, kind, form?.partyId, currency]);

  async function reload() {
    const page = await listSettlements(token, entityId, kind);
    setSettlements(page.settlements);
    setNextCursor(page.nextCursor);
  }

  async function loadMore() {
    if (!nextCursor) return;
    setBusy(true);
    try {
      const page = await listSettlements(token, entityId, kind, nextCursor);
      setSettlements((list) => [...(list ?? []), ...page.settlements.filter((s) => !list?.some((k) => k.id === s.id))]);
      setNextCursor(page.nextCursor);
    } catch (e) {
      setError(message(e, `Unable to load the ${t.settlement}s`));
    } finally {
      setBusy(false);
    }
  }

  const edit = (change: Partial<SettlementForm>) => setForm((f) => (f ? { ...f, ...change } : f));
  const problem = form ? settlementFormProblem(kind, form, openInvoices, cashAccount, baseCurrency) : null;
  const preview = form && currency ? settlementPreview(kind, form, openInvoices, currency, baseCurrency) : null;

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!form || !cashAccount) { setSubmitted(true); return; }
    setSubmitted(true);
    if (problem) return;
    setBusy(true);
    setError('');
    setMissingAccounts(false);
    setNotice('');
    try {
      const saved = await createSettlement(token, entityId, kind, settlementRequest(kind, form, cashAccount, baseCurrency, formKey));
      const realized = Number(saved.realizedFx) !== 0 ? `, realized ${gainOrLoss(saved.realizedFx, baseCurrency)}` : '';
      setNotice(`Recorded ${t.settlement} ${form.number.trim()} and posted its journal${realized}.`);
      setForm(null);
      setSubmitted(false);
      setFormKey(newKey());
      await reload();
    } catch (e) {
      // A refusal is final for this attempt (nothing was written): the next try is a new request.
      setFormKey(newKey());
      setMissingAccounts(e instanceof MissingRealizedAccountsError);
      setError(message(e, `Unable to record the ${t.settlement}`));
    } finally {
      setBusy(false);
    }
  }

  const startNew = () => { setForm(newSettlementForm(localToday(new Date()))); setSubmitted(false); };

  return (
    <div className="shell">
      <Sidebar active={kind === 'ar' ? 'ar-receipts' : 'ap-payments'} />
      <main className="main">
        <PageHeader screen={kind === 'ar' ? 'ar-receipts' : 'ap-payments'} title={t.settlements}
          subtitle={kind === 'ar'
            ? 'Money received from customers, matched to the invoices it settles.'
            : 'Money paid to suppliers, matched to the invoices it settles.'}
          actions={<>
            <Link className="button secondary" href={kind === 'ar' ? '/ar/invoices' : '/ap/invoices'}>{t.invoices}</Link>
            {allowCreate && !form && (
              <button className="button" type="button" disabled={!entityId || !baseCurrency} onClick={startNew}>
                <Plus size={16} aria-hidden="true" /> New {t.settlement}
              </button>
            )}
          </>} />

        <SessionNotice />
        {error && (
          <div className="error" role="alert">
            <p>{error}</p>
            {missingAccounts && <p>Set them on <Link href="/fx-revaluation">FX revaluation</Link> (realized gains and losses), then record it again.</p>}
          </div>
        )}
        {notice && <p className="success" role="status">{notice}</p>}

        {form && (
          <section className="panel">
            <h2>New {t.settlement}</h2>
            <p className="muted">
              Recorded and posted at once. Each invoice it settles is cleared at the invoice&apos;s own exchange rate; a difference with this
              {' '}{t.settlement}&apos;s rate is a realized gain or loss.
            </p>
            <form className="form" onSubmit={(e) => void save(e)}>
              <div className="field">
                <label htmlFor="set-party">{t.Party}</label>
                <select id="set-party" required value={form.partyId} onChange={(e) => edit({ partyId: e.target.value, allocations: {} })}>
                  <option value="">Choose a {t.party}</option>
                  {parties.filter((p) => p.is_active).map((p) => <option key={p.id} value={p.id}>{p.code} {p.name}</option>)}
                </select>
              </div>
              <div className="field">
                <label htmlFor="set-cash">{kind === 'ar' ? 'Received into' : 'Paid from'}</label>
                <select id="set-cash" required value={form.cashAccountId} onChange={(e) => edit({ cashAccountId: e.target.value, allocations: {}, rate: noRate() })}>
                  <option value="">Choose a cash or bank account</option>
                  {cashAccounts.map((c) => <option key={c.id} value={c.id}>{c.code} {c.name} ({c.currency})</option>)}
                </select>
                {cashAccounts.length === 0 && <span className="muted">No cash or bank account is set up for this entity.</span>}
              </div>
              <div className="field">
                <label htmlFor="set-number">{t.Settlement} number</label>
                <input id="set-number" required maxLength={100} value={form.number} onChange={(e) => edit({ number: e.target.value })} />
              </div>
              <div className="field">
                <label htmlFor="set-date">Date</label>
                <input id="set-date" type="date" required value={form.date} onChange={(e) => edit({ date: e.target.value })} />
              </div>
              <div className="field">
                <label htmlFor="set-amount">Amount{currency ? ` (${currency})` : ''}</label>
                <input id="set-amount" inputMode="decimal" required value={form.amount} onChange={(e) => edit({ amount: e.target.value })} />
              </div>
              <RateField id="set-rate" token={token} currency={currency} baseCurrency={baseCurrency} date={form.date}
                value={form.rate} onChange={(rate) => edit({ rate })} required />
              <div className="field">
                <label htmlFor="set-method">Method</label>
                <select id="set-method" value={form.paymentMethod} onChange={(e) => edit({ paymentMethod: e.target.value })}>
                  {PAYMENT_METHODS.map((m) => <option key={m} value={m}>{PAYMENT_METHOD_TEXT[m]}</option>)}
                </select>
              </div>
              <div className="field">
                <label htmlFor="set-ref">Reference</label>
                <input id="set-ref" maxLength={255} placeholder="e.g. transfer or cheque number" value={form.reference} onChange={(e) => edit({ reference: e.target.value })} />
              </div>

              {form.partyId && currency && (
                <div className="full-line">
                  <h3>Invoices it settles</h3>
                  {openInvoices.length === 0 ? (
                    <p className="empty">No posted, unpaid {currency} invoice for this {t.party}: the whole amount stays on account.</p>
                  ) : (
                    <>
                      <div className="actions">
                        <button className="button secondary" type="button" onClick={() => edit({ allocations: autoAllocate(form.amount, openInvoices) })}>
                          Allocate oldest first
                        </button>
                      </div>
                      <div className="table-wrap">
                        <table>
                          <thead><tr><th>Invoice</th><th>Due</th><th className="number">Still owed</th><th>Rate</th><th className="number">Settle</th><th className="number">Realized</th></tr></thead>
                          <tbody>
                            {openInvoices.map((invoice) => {
                              const realized = preview?.realized?.find((r) => r.invoiceId === invoice.id);
                              return (
                                <tr key={invoice.id}>
                                  <td>{invoice.invoiceNumber}</td>
                                  <td>{invoice.dueDate}</td>
                                  <td className="number">{formatAmount(invoice.open)}</td>
                                  <td>{invoice.currency === baseCurrency ? '' : invoice.exchangeRate}</td>
                                  <td>
                                    <input aria-label={`Settle ${invoice.invoiceNumber}`} className="number" inputMode="decimal"
                                      value={form.allocations[invoice.id] ?? ''}
                                      onChange={(e) => edit({ allocations: { ...form.allocations, [invoice.id]: e.target.value } })} />
                                  </td>
                                  <td className="number">{realized && realized.realized !== BigInt(0) ? gainOrLoss(realized.realized, baseCurrency) : ''}</td>
                                </tr>
                              );
                            })}
                          </tbody>
                        </table>
                      </div>
                    </>
                  )}
                </div>
              )}

              {preview && (
                <dl className="facts full-line">
                  <dt>Allocated</dt><dd>{formatAmount(amountString(preview.allocated))} {currency}</dd>
                  <dt>Left on account</dt><dd>{formatAmount(amountString(preview.unapplied > BigInt(0) ? preview.unapplied : BigInt(0)))} {currency}</dd>
                  {currency !== baseCurrency && preview.amountFunc !== null && (<><dt>In {baseCurrency}</dt><dd>{formatAmount(amountString(preview.amountFunc))} {baseCurrency}</dd></>)}
                  {preview.realizedTotal !== null && preview.realizedTotal !== BigInt(0) && (
                    <><dt>Realized</dt><dd>about {gainOrLoss(preview.realizedTotal, baseCurrency)}</dd></>
                  )}
                </dl>
              )}
              {submitted && problem && <p className="error full-line">{problem}</p>}
              <div className="actions">
                <button className="button" type="submit" disabled={busy}>Record and post</button>
                <button className="button secondary" type="button" onClick={() => setForm(null)}>Cancel</button>
              </div>
            </form>
          </section>
        )}

        <section className="panel">
          <h2>{t.settlements}</h2>
          {entityId && !settlements && !error && <p className="empty">Loading…</p>}
          {settlements && settlements.length === 0 && (
            <EmptyState icon={kind === 'ar' ? HandCoins : Wallet} title={`No ${t.settlement}s yet`}
              action={allowCreate && !form ? <button className="button" type="button" disabled={!entityId || !baseCurrency} onClick={startNew}><Plus size={16} aria-hidden="true" /> New {t.settlement}</button> : undefined}>
              {kind === 'ar' ? 'Record a receipt when a customer pays; it is posted at once and clears their invoices.' : 'Record a payment when you pay a supplier; it is posted at once and clears their invoices.'}
            </EmptyState>
          )}
          {settlements && settlements.length > 0 && (
            <div className="table-wrap">
              <table>
                <thead>
                  <tr><th>Date</th><th>Number</th><th>{t.Party}</th><th className="number">Amount</th><th className="number">On account</th><th>Rate</th><th>Settles</th><th>Realized</th></tr>
                </thead>
                <tbody>
                  {settlements.map((s) => (
                    <tr key={s.id}>
                      <td>{s.date}</td>
                      <td>{s.journalId ? <Link href={`/journals?id=${encodeURIComponent(s.journalId)}`}>{s.number}</Link> : s.number}</td>
                      <td>{s.partyName}</td>
                      <td className="number">{formatAmount(s.amount)} {s.currency}</td>
                      <td className="number">{formatAmount(s.unapplied)}</td>
                      <td>{s.currency === baseCurrency ? '' : s.exchangeRate}</td>
                      <td>{s.allocations.map((a) => `${a.invoiceNumber} (${formatAmount(a.amount)})`).join(', ')}</td>
                      <td>{Number(s.realizedFx) !== 0 ? gainOrLoss(s.realizedFx, baseCurrency) : ''}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {nextCursor && (
            <div className="actions"><button className="button secondary" type="button" disabled={busy} onClick={() => void loadMore()}>Show more</button></div>
          )}
        </section>
      </main>
    </div>
  );
}
