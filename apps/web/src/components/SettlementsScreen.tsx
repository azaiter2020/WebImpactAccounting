'use client';

import { HandCoins, Landmark, Paperclip, Plus, Printer, Wallet } from 'lucide-react';
import Link from 'next/link';
import { FormEvent, useCallback, useEffect, useRef, useState } from 'react';
import { withFileCount } from '../lib/attachments';
import { FormDialog } from './FormDialog';
import { ScreenMessage } from './ScreenMessage';
import { AttachmentsPanel } from './AttachmentsPanel';
import { RecordHistory } from './RecordHistory';
import { RefundPanel } from './RefundPanel';
import { ChequeBouncePanel } from './ChequeBouncePanel';
import { EmptyState } from './EmptyState';
import { LoadProblem } from './LoadProblem';
import { useLocale } from './LocaleProvider';
import { RecordDialog } from './RecordDialog';
import { PartyHoldNote } from './PartyHold';
import { PageHeader } from './PageHeader';
import { can } from '../lib/access';
import { errorText } from '../lib/api-error';
import { amountString, formatAmount } from '../lib/amounts';
import {
  KIND_TEXT, MissingRealizedAccountsError, OPENING_METHOD, PAYMENT_METHODS, autoAllocate, paymentMethodLabel, createSettlement, listCashAccounts,
  listOpenInvoices, listParties, listSettlements, invoicesNamedIn, newSettlementForm, noRate, partyNamedIn, settlementFromAddress, settlementFormProblem, settlementPreview, settlementRequest,
  type CashAccount, type Invoice, type Kind, type Party, type Settlement, type SettlementForm,
} from '../lib/ar-ap';
import { localToday } from '../lib/periods';
import { matchLine } from '../lib/bank-reconciliation';
import { RETURN_WORDS, chequeText } from '../lib/cheques';
import { receiptPrintHref } from '../lib/receipt-print';
import { listEntities } from '../lib/session';
import type { Translate } from '../lib/i18n';
import { screenLabel } from '../lib/navigation';
import { RateField } from './RateField';
import { SessionNotice } from './SessionNotice';
import { useSession } from './SessionProvider';
import { Sidebar } from './Sidebar';
import { useSeries } from './useSeries';
import { useLoads } from '../lib/use-loads';
import { FormProblem } from './FormProblem';

const newKey = () => globalThis.crypto?.randomUUID?.() ?? `set-${Date.now()}-${Math.random().toString(36).slice(2)}`;

/** Gain or loss text for an amount in ten-thousandths (or an exact string), in the language. */
function gainOrLoss(value: bigint | string, currency: string, tr: Translate): string {
  const scaled = typeof value === 'string' ? value : amountString(value);
  const negative = scaled.startsWith('-');
  return tr(negative ? 'set.loss' : 'set.gain', { amount: formatAmount(negative ? scaled.slice(1) : scaled), currency });
}

/** Customer receipts (kind 'ar') or supplier payments ('ap'): record one against open invoices, and list them. */
export function SettlementsScreen({ kind }: { kind: Kind }) {
  const t = KIND_TEXT[kind];
  const { token, entityId, access } = useSession();
  const { locale, t: tr } = useLocale();
  const allowCreate = can(access, kind === 'ar' ? 'createReceipt' : 'createPayment');
  const [baseCurrency, setBaseCurrency] = useState('');
  const [parties, setParties] = useState<Party[]>([]);
  const [cashAccounts, setCashAccounts] = useState<CashAccount[]>([]);
  const [settlements, setSettlements] = useState<Settlement[] | null>(null);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  /** Only those with attached files, or only those still without. */
  const [files, setFiles] = useState<'with' | 'without' | undefined>(undefined);
  const [form, setForm] = useState<SettlementForm | null>(null);
  const [openInvoices, setOpenInvoices] = useState<Invoice[]>([]);
  const [submitted, setSubmitted] = useState(false);
  const [formKey, setFormKey] = useState(newKey);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [missingAccounts, setMissingAccounts] = useState(false);
  const [notice, setNotice] = useState('');
  const [selected, setSelected] = useState<Settlement | null>(null);
  // The list's paperclip count follows uploads and removals in the open record's files panel.
  const openId = selected?.id ?? null;
  const countFiles = useCallback((count: number) => setSettlements((rows) => withFileCount(rows, openId, count)), [openId]);

  const loads = useLoads();
  const { watch } = loads;

  useEffect(() => {
    if (!token || !entityId) return;
    let current = true;
    watch('listEntities', listEntities(token).then((entities) => { if (current) setBaseCurrency(entities.find((e) => e.id === entityId)?.baseCurrency ?? ''); }));
    watch('listParties', listParties(token, entityId, kind).then((list) => { if (current) setParties(list); }));
    if (allowCreate) watch('listCashAccounts', listCashAccounts(token, entityId).then((list) => { if (current) setCashAccounts(list.filter((c) => c.isActive)); }));
    return () => { current = false; };
  }, [token, entityId, kind, allowCreate, t.settlement, tr, watch]);

  useEffect(() => {
    if (!token || !entityId) return;
    let current = true;
    listSettlements(token, entityId, kind, null, fetch, { files }).then(
      (page) => { if (current) { setSettlements(page.settlements); setNextCursor(page.nextCursor); } },
      (e: unknown) => { if (current) setError(errorText(e, tr, tr(`fail.${kind}.loadSettlements`))); },
    );
    return () => { current = false; };
  }, [token, entityId, kind, files, tr]);

  const cashAccount = cashAccounts.find((c) => c.id === form?.cashAccountId);
  const currency = cashAccount?.currency ?? '';

  // The chosen party's open invoices in the cash account's currency.
  useEffect(() => {
    setOpenInvoices([]);
    if (!token || !entityId || !form?.partyId || !currency) return;
    let current = true;
    listOpenInvoices(token, entityId, kind, form.partyId, currency).then(
      (list) => { if (current) setOpenInvoices(list); },
      (e: unknown) => { if (current) setError(errorText(e, tr, tr('fail.loadTheOpenInvoices'))); },
    );
    return () => { current = false; };
  }, [token, entityId, kind, form?.partyId, currency, tr]);

  async function reload() {
    const page = await listSettlements(token, entityId, kind, null, fetch, { files });
    setSettlements(page.settlements);
    setNextCursor(page.nextCursor);
  }

  async function loadMore() {
    if (!nextCursor) return;
    setBusy(true);
    try {
      const page = await listSettlements(token, entityId, kind, nextCursor, fetch, { files });
      setSettlements((list) => [...(list ?? []), ...page.settlements.filter((s) => !list?.some((k) => k.id === s.id))]);
      setNextCursor(page.nextCursor);
    } catch (e) {
      setError(errorText(e, tr, tr(`fail.${kind}.loadSettlements`)));
    } finally {
      setBusy(false);
    }
  }

  // A bank statement line sent here (settlementHref) opens the form filled in from it, once.
  const [fromLine, setFromLine] = useState<number | null>(null);
  const [backToBank, setBackToBank] = useState<string | null>(null);
  // The bank statement line it came from, matched to it once recorded.
  const [bankLineId, setBankLineId] = useState<string | null>(null);
  // The line's description, to choose the party it names once the parties are listed.
  const [lineText, setLineText] = useState('');
  const [guessed, setGuessed] = useState<Party | null>(null);
  // The line's words and reference, to set the receipt or payment against the invoices it names once they are listed.
  const [bankText, setBankText] = useState('');
  const [allocGuess, setAllocGuess] = useState<{ invoices: string; why: 'named' | 'amount' } | null>(null);
  const asked = useRef(false);
  useEffect(() => {
    if (!allowCreate || asked.current) return;
    asked.current = true;
    const wanted = settlementFromAddress(globalThis.location?.search ?? '', localToday(new Date()));
    if (!wanted) return;
    setForm(wanted.form);
    setFromLine(wanted.line);
    setBackToBank(wanted.back);
    setBankLineId(wanted.lineId);
    setLineText(wanted.text);
    setBankText(`${wanted.text} ${wanted.form.reference}`.trim() || ' ');
    setSubmitted(false);
  }, [allowCreate]);

  useEffect(() => {
    if (!lineText || parties.length === 0) return;
    setLineText('');
    const named = partyNamedIn(parties, lineText);
    if (!named) return;
    setForm((f) => (f && !f.partyId ? { ...f, partyId: named.id } : f));
    setGuessed(named);
  }, [lineText, parties]);

  useEffect(() => {
    if (!bankText || openInvoices.length === 0 || !form || Object.keys(form.allocations).length > 0) return;
    setBankText('');
    const found = invoicesNamedIn(openInvoices, bankText, form.amount);
    if (!found) return;
    setForm((f) => (f ? { ...f, allocations: found.allocations } : f));
    setAllocGuess({ invoices: found.invoices.map((i) => i.invoiceNumber).join(', '), why: found.why });
  }, [bankText, openInvoices, form]);

  const edit = (change: Partial<SettlementForm>) => setForm((f) => (f ? { ...f, ...change } : f));
  // The receipt or payment series, read again after each one recorded so the next number shown is current.
  const series = useSeries(token, entityId, kind === 'ar' ? 'AR_RECEIPT' : 'AP_PAYMENT', allowCreate, formKey, form?.date);
  const numbered = series !== null;
  const problem = form ? settlementFormProblem(kind, form, openInvoices, cashAccount, baseCurrency, locale, numbered) : null;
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
      const realized = Number(saved.realizedFx) !== 0 ? tr('set.realizedSuffix', { value: gainOrLoss(saved.realizedFx, baseCurrency, tr) }) : '';
      let matched = '';
      if (bankLineId && fromLine !== null && can(access, 'reconcileBank')) {
        const entry = { kind: kind === 'ar' ? 'receipt' : 'payment', id: saved.id, number: saved.number, date: form.date, amount: form.amount, partyName: '', reference: null } as const;
        matched = await matchLine(token, entityId, bankLineId, entry).then(
          () => tr('set.matchedLine', { line: fromLine }),
          (e: unknown) => tr('set.matchFailed', { line: fromLine, reason: errorText(e, tr, tr('bank.failed')) }),
        );
      }
      setNotice(tr(`set.${kind}.recorded`, { number: saved.number || form.number.trim(), realized }) + matched);
      setBankLineId(null);
      setForm(null);
      setFromLine(null);
      setSubmitted(false);
      setFormKey(newKey());
      await reload();
    } catch (e) {
      // The key stays: if it was recorded but the reply was lost, trying again finds it instead of recording a second one.
      setMissingAccounts(e instanceof MissingRealizedAccountsError);
      setError(errorText(e, tr, tr(`fail.${kind}.recordSettlement`)));
    } finally {
      setBusy(false);
    }
  }

  const startNew = () => { setFormKey(newKey()); setForm(newSettlementForm(localToday(new Date()))); setFromLine(null); setBackToBank(null); setBankLineId(null); setGuessed(null); setBankText(''); setAllocGuess(null); setSubmitted(false); };

  return (
    <div className="shell">
      <Sidebar active={kind === 'ar' ? 'ar-receipts' : 'ap-payments'} />
      <main className="main">
        <PageHeader screen={kind === 'ar' ? 'ar-receipts' : 'ap-payments'} title={t.settlements}
          actions={<>
            <Link className="button secondary" href={kind === 'ar' ? '/ar/invoices' : '/ap/invoices'}>{tr(`set.${kind}.invoices`)}</Link>
            {allowCreate && (
              <button className="button" type="button" disabled={!entityId || !baseCurrency} onClick={startNew}>
                <Plus size={16} aria-hidden="true" /> {tr(`set.${kind}.new`)}
              </button>
            )}
          </>} />

        <SessionNotice />
        <LoadProblem loads={loads} />
        {error && (
          <div className="error" role="alert">
            <p>{error}</p>
            {missingAccounts && <p>{tr('set.missingBefore')} <Link href="/fx-revaluation">{screenLabel('fx-revaluation', 'FX revaluation', locale)}</Link> {tr('set.missingAfter')}</p>}
          </div>
        )}
        <ScreenMessage ok text={notice} />
        {backToBank && <p><Link className="button secondary" href={backToBank}><Landmark size={16} aria-hidden="true" /> {tr('set.backToBank')}</Link></p>}

        {form && (
          <FormDialog title={tr(`set.${kind}.new`)} onClose={() => setForm(null)}>
            <p className="muted">{tr(`set.${kind}.intro`)}</p>
            {fromLine !== null && (
              <p className="warning-text" role="note"><Landmark size={16} aria-hidden="true" /> {tr('set.fromBank', { line: fromLine })}
                {guessed && form.partyId === guessed.id && <> {tr('set.partyGuessed', { party: `${guessed.code} ${guessed.name}` })}</>}
                {allocGuess && Object.keys(form.allocations).length > 0 && <> {tr(allocGuess.why === 'named' ? 'set.allocNamed' : 'set.allocAmount', { invoices: allocGuess.invoices })}</>}</p>
            )}
            <form className="form" onSubmit={(e) => void save(e)}>
              <div className="field">
                <label htmlFor="set-party">{tr(`inv.${kind}.party`)}</label>
                <select id="set-party" required value={form.partyId} onChange={(e) => edit({ partyId: e.target.value, allocations: {} })}>
                  <option value="">{tr(`inv.${kind}.chooseParty`)}</option>
                  {parties.filter((p) => p.is_active).map((p) => <option key={p.id} value={p.id}>{p.code} {p.name}</option>)}
                </select>
                {kind === 'ap' && <PartyHoldNote party={parties.find((p) => p.id === form.partyId)} kind="ap" />}
              </div>
              <div className="field">
                <label htmlFor="set-cash">{tr(`set.${kind}.cash`)}</label>
                <select id="set-cash" required value={form.cashAccountId} onChange={(e) => edit({ cashAccountId: e.target.value, allocations: {}, rate: noRate() })}>
                  <option value="">{tr('set.chooseCash')}</option>
                  {cashAccounts.map((c) => <option key={c.id} value={c.id}>{c.code} {c.name} ({c.currency})</option>)}
                </select>
                {cashAccounts.length === 0 && <span className="muted">{tr('set.noCash')}</span>}
              </div>
              <div className="field">
                <label htmlFor="set-number">{tr(`set.${kind}.number`)}</label>
                <input id="set-number" required={!numbered} maxLength={100} value={form.number} onChange={(e) => edit({ number: e.target.value })}
                  placeholder={series?.next} aria-describedby={series ? "set-number-hint" : undefined} />
                {series && <span className="muted" id="set-number-hint">{tr("dseries.leaveEmpty", { next: series.next })}</span>}
              </div>
              <div className="field">
                <label htmlFor="set-date">{tr('set.date')}</label>
                <input id="set-date" type="date" required value={form.date} onChange={(e) => edit({ date: e.target.value })} />
              </div>
              <div className="field">
                <label htmlFor="set-amount">{tr('set.amount')}{currency ? ` (${currency})` : ''}</label>
                <input id="set-amount" inputMode="decimal" required value={form.amount} onChange={(e) => edit({ amount: e.target.value })} />
              </div>
              <RateField id="set-rate" token={token} currency={currency} baseCurrency={baseCurrency} date={form.date}
                value={form.rate} onChange={(rate) => edit({ rate })} required />
              <div className="field">
                <label htmlFor="set-method">{tr('set.method')}</label>
                <select id="set-method" value={form.paymentMethod} onChange={(e) => edit({ paymentMethod: e.target.value })}>
                  {PAYMENT_METHODS.map((m) => <option key={m} value={m}>{paymentMethodLabel(m, locale)}</option>)}
                </select>
              </div>
              <div className="field">
                <label htmlFor="set-ref">{tr('set.reference')}</label>
                <input id="set-ref" maxLength={255} placeholder={tr('set.referencePlaceholder')} value={form.reference} onChange={(e) => edit({ reference: e.target.value })} />
              </div>
              {form.paymentMethod === 'CHEQUE' && (
                <>
                  <div className="field">
                    <label htmlFor="set-cheque-number">{tr('chq.number')}</label>
                    <input id="set-cheque-number" required maxLength={50} value={form.chequeNumber ?? ''} onChange={(e) => edit({ chequeNumber: e.target.value })} />
                  </div>
                  <div className="field">
                    <label htmlFor="set-cheque-bank">{tr('chq.bank')}</label>
                    <input id="set-cheque-bank" maxLength={100} value={form.chequeBank ?? ''} onChange={(e) => edit({ chequeBank: e.target.value })} />
                  </div>
                  <div className="field">
                    <label htmlFor="set-cheque-date">{tr('chq.dueDate')}</label>
                    <input id="set-cheque-date" type="date" value={form.chequeDueDate ?? ''} onChange={(e) => edit({ chequeDueDate: e.target.value })} />
                    <p className="muted">{tr('chq.dueDateHelp')}</p>
                  </div>
                </>
              )}

              {form.partyId && currency && (
                <div className="full-line">
                  <h3>{tr('set.settles')}</h3>
                  {openInvoices.length === 0 ? (
                    <p className="empty">{tr(`set.${kind}.noOpen`, { currency })}</p>
                  ) : (
                    <>
                      <div className="actions">
                        <button className="button secondary" type="button" onClick={() => edit({ allocations: autoAllocate(form.amount, openInvoices) })}>
                          {tr('set.allocate')}
                        </button>
                      </div>
                      <div className="table-wrap">
                        <table>
                          <thead><tr><th>{tr('set.invoice')}</th><th>{tr('set.due')}</th><th className="number">{tr('set.stillOwed')}</th><th>{tr('set.rate')}</th><th className="number">{tr('set.settle')}</th><th className="number">{tr('set.realized')}</th></tr></thead>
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
                                    <input id={`set-allocate-${invoice.id}`} aria-label={tr('set.settleLabel', { number: invoice.invoiceNumber })} className="number" inputMode="decimal"
                                      value={form.allocations[invoice.id] ?? ''}
                                      onChange={(e) => edit({ allocations: { ...form.allocations, [invoice.id]: e.target.value } })} />
                                  </td>
                                  <td className="number">{realized && realized.realized !== BigInt(0) ? gainOrLoss(realized.realized, baseCurrency, tr) : ''}</td>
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
                  <dt>{tr('set.allocated')}</dt><dd>{formatAmount(amountString(preview.allocated))} {currency}</dd>
                  <dt>{tr('set.leftOnAccount')}</dt><dd>{formatAmount(amountString(preview.unapplied > BigInt(0) ? preview.unapplied : BigInt(0)))} {currency}</dd>
                  {currency !== baseCurrency && preview.amountFunc !== null && (<><dt>{tr('set.inBase', { currency: baseCurrency })}</dt><dd>{formatAmount(amountString(preview.amountFunc))} {baseCurrency}</dd></>)}
                  {preview.realizedTotal !== null && preview.realizedTotal !== BigInt(0) && (
                    <><dt>{tr('set.realized')}</dt><dd>{tr('set.about', { value: gainOrLoss(preview.realizedTotal, baseCurrency, tr) })}</dd></>
                  )}
                </dl>
              )}
              <FormProblem problem={submitted && problem} form="set" />
              <div className="actions">
                <button className="button" type="submit" disabled={busy}>{tr('set.recordAndPost')}</button>
                <button className="button secondary" type="button" onClick={() => setForm(null)}>{tr('set.cancel')}</button>
              </div>
            </form>
          </FormDialog>
        )}

        {selected && (
          <RecordDialog recordId={selected.id} onClose={() => setSelected(null)}>
            <section className="panel">
              <div className="topbar">
                <h2>{tr(`set.${kind}.title`, { number: selected.number })} {selected.bounce
                  ? <span className="state tone-danger">{tr(RETURN_WORDS[kind].state)}</span>
                  : <span className="state tone-success">{tr('set.posted')}</span>}</h2>
                <div className="actions">
                  {selected.paymentMethod !== OPENING_METHOD && (
                    <Link className="button secondary" href={receiptPrintHref(selected.id, kind)}><Printer size={16} aria-hidden="true" /> {tr('print.open')}</Link>
                  )}
                </div>
              </div>
              <dl className="facts">
                <dt>{tr(`inv.${kind}.party`)}</dt><dd>{selected.partyName}</dd>
                <dt>{tr('set.date')}</dt><dd>{selected.date}</dd>
                <dt>{tr('set.amount')}</dt><dd>{formatAmount(selected.amount)} {selected.currency}</dd>
                {selected.currency !== baseCurrency && selected.exchangeRate && (<><dt>{tr('set.rate')}</dt><dd>{selected.exchangeRate}</dd></>)}
                <dt>{tr('set.method')}</dt><dd>{paymentMethodLabel(selected.paymentMethod, locale)}</dd>
                {selected.reference && (<><dt>{tr('set.reference')}</dt><dd>{selected.reference}</dd></>)}
                {selected.cheque && (<><dt>{tr('chq.cheque')}</dt><dd><bdi>{chequeText(selected.cheque, tr)}</bdi></dd></>)}
                {selected.bounce && (<><dt>{tr(RETURN_WORDS[kind].state)}</dt><dd>
                  <bdi>{selected.bounce.date}</bdi>{selected.bounce.reason ? ` · ${selected.bounce.reason}` : ''}
                  {selected.bounce.journalId && <> · <Link href={`/journals?id=${encodeURIComponent(selected.bounce.journalId)}`}>{selected.bounce.number}</Link></>}
                </dd></>)}
                {selected.cashAccount && (<><dt>{tr(`set.${kind}.cashAccount`)}</dt><dd><span className="account-code">{selected.cashAccount.code}</span> {selected.cashAccount.name}</dd></>)}
                <dt>{tr('set.onAccount')}</dt><dd>{formatAmount(selected.unapplied)} {selected.currency}</dd>
                {Number(selected.realizedFx) !== 0 && (<><dt>{tr('set.realized')}</dt><dd>{gainOrLoss(selected.realizedFx, baseCurrency, tr)}</dd></>)}
                <dt>{tr('set.settles')}</dt>
                <dd>
                  {selected.allocations.length === 0 ? tr('set.noAllocations') : (
                    <ul className="history">
                      {selected.allocations.map((a) => (
                        <li key={a.invoiceId}>
                          {a.invoiceNumber}: {formatAmount(a.amount)} {selected.currency}
                          {Number(a.realizedFx) !== 0 && ` · ${gainOrLoss(a.realizedFx, baseCurrency, tr)}`}
                        </li>
                      ))}
                    </ul>
                  )}
                </dd>
                {selected.journalId && (<><dt>{tr('set.journal')}</dt><dd><Link href={`/journals?id=${encodeURIComponent(selected.journalId)}`}>{tr('set.openJournal')}</Link></dd></>)}
              </dl>
              {entityId && allowCreate && selected.cheque && !selected.bounce && (
                <ChequeBouncePanel kind={kind} token={token} entityId={entityId} receipt={{ id: selected.id, number: selected.number, date: selected.date }}
                  onBounced={async (invoices) => {
                    const page = await listSettlements(token, entityId, kind, null, fetch, { files });
                    setSettlements(page.settlements);
                    setNextCursor(page.nextCursor);
                    const fresh = page.settlements.find((s) => s.id === selected.id);
                    if (fresh) setSelected(fresh);
                    setNotice(tr(RETURN_WORDS[kind].done, { number: selected.number, count: invoices }));
                  }} />
              )}
              {entityId && (
                <RefundPanel kind={kind} token={token} entityId={entityId} baseCurrency={baseCurrency} canRefund={allowCreate}
                  source={{ type: 'SETTLEMENT', id: selected.id, number: selected.number, date: selected.date, currency: selected.currency, available: selected.unapplied }}
                  label={tr(kind === 'ar' ? 'apl.receipt' : 'apl.payment', { number: selected.number })}
                  onRefunded={async () => {
                    const page = await listSettlements(token, entityId, kind, null, fetch, { files });
                    setSettlements(page.settlements);
                    setNextCursor(page.nextCursor);
                    const fresh = page.settlements.find((s) => s.id === selected.id);
                    if (fresh) setSelected(fresh);
                  }} />
              )}
              {entityId && (
                <AttachmentsPanel token={token} entityId={entityId} ownerType={kind === 'ar' ? 'ar_receipt' : 'ap_payment'} ownerId={selected.id} onCount={countFiles} status="POSTED"
                  canRead={can(access, 'readAttachments')} canAttach={can(access, 'attachFiles')} canRemove={can(access, 'removeAttachments')} />
              )}
              <RecordHistory token={token} subjectType={kind === 'ar' ? 'ar_receipt' : 'ap_payment'} subjectId={selected.id} canRead={can(access, 'readAudit')} />
            </section>
          </RecordDialog>
        )}

        <section className="panel">
          <div className="toolbar">
            <h2>{tr(`set.${kind}.list`)}</h2>
            {can(access, 'readAttachments') && (
              <div className="toolbar-end inline-form no-print">
                <label htmlFor="set-filter-files">{tr('inv.files')}</label>
                <select id="set-filter-files" value={files ?? ''} onChange={(e) => { setSettlements(null); setFiles((e.target.value || undefined) as typeof files); }}>
                  <option value="">{tr('inv.any')}</option>
                  <option value="with">{tr('inv.filesWith')}</option>
                  <option value="without">{tr('inv.filesWithout')}</option>
                </select>
              </div>
            )}
          </div>
          {entityId && !settlements && !error && <p className="empty">{tr('set.loading')}</p>}
          {settlements && settlements.length === 0 && files && <p className="empty">{tr('set.noMatch')}</p>}
          {settlements && settlements.length === 0 && !files && (
            <EmptyState icon={kind === 'ar' ? HandCoins : Wallet} title={tr(`set.${kind}.none`)}
              action={allowCreate ? <button className="button" type="button" disabled={!entityId || !baseCurrency} onClick={startNew}><Plus size={16} aria-hidden="true" /> {tr(`set.${kind}.new`)}</button> : undefined}>
              {tr(`set.${kind}.noneText`)}
            </EmptyState>
          )}
          {settlements && settlements.length > 0 && (
            <div className="table-wrap">
              <table>
                <thead>
                  <tr><th>{tr('set.date')}</th><th>{tr('set.colNumber')}</th><th>{tr(`inv.${kind}.party`)}</th><th className="number">{tr('set.amount')}</th><th className="number">{tr('set.onAccount')}</th><th>{tr('set.rate')}</th><th>{tr('set.settlesCol')}</th><th>{tr('set.realized')}</th><th><span className="visually-hidden">{tr('inv.open')}</span></th></tr>
                </thead>
                <tbody>
                  {settlements.map((s) => (
                    <tr key={s.id} className={selected?.id === s.id ? 'selected' : undefined}>
                      <td>{s.date}</td>
                      <td>{s.journalId ? <Link href={`/journals?id=${encodeURIComponent(s.journalId)}`}>{s.number}</Link> : s.number}
                        {(s.fileCount ?? 0) > 0 && (
                          <span className="file-count" title={tr('inv.fileCount', { count: String(s.fileCount) })} aria-label={tr('inv.fileCount', { count: String(s.fileCount) })}>
                            <Paperclip size={13} aria-hidden="true" />{s.fileCount}
                          </span>
                        )}
                        {s.bounce && <> <span className="state tone-danger">{tr(RETURN_WORDS[kind].state)}</span></>}</td>
                      <td>{s.partyName}</td>
                      <td className="number">{formatAmount(s.amount)} {s.currency}</td>
                      <td className="number">{formatAmount(s.unapplied)}</td>
                      <td>{s.currency === baseCurrency ? '' : s.exchangeRate}</td>
                      <td>{s.allocations.map((a) => `${a.invoiceNumber} (${formatAmount(a.amount)})`).join(', ')}</td>
                      <td>{Number(s.realizedFx) !== 0 ? gainOrLoss(s.realizedFx, baseCurrency, tr) : ''}</td>
                      <td className="row-actions"><button className="button secondary" type="button" onClick={() => setSelected(s)}>{tr('inv.open')}</button></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {nextCursor && (
            <div className="actions"><button className="button secondary" type="button" disabled={busy} onClick={() => void loadMore()}>{tr('set.showMore')}</button></div>
          )}
        </section>
      </main>
    </div>
  );
}
