'use client';

import { Download, ListChecks, Mail, Plus, Printer } from 'lucide-react';
import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { FormDialog } from './FormDialog';
import { Hidden } from './Hidden';
import { ScreenMessage } from './ScreenMessage';
import { EmptyState } from './EmptyState';
import { ListLimit } from './ListLimit';
import { useLocale } from './LocaleProvider';
import { RecordDialog } from './RecordDialog';
import { PageHeader } from './PageHeader';
import { RateField } from './RateField';
import { Sidebar } from './Sidebar';
import { useSession } from './SessionProvider';
import { useRecordInAddress } from './useRecordInAddress';
import { SessionNotice } from './SessionNotice';
import { errorText } from '../lib/api-error';
import { can, canOpen } from '../lib/access';
import { formatAmount } from '../lib/amounts';
import { PAYMENT_METHODS, listCashAccounts, noRate, paymentMethodLabel, rateProblem, statedRate, type CashAccount, type RateField as Rate } from '../lib/ar-ap';
import type { MessageKey } from '../lib/i18n';
import {
  adviceState, bySupplier, cancelPaymentRun, emailPaymentAdvice, changeForm, changeProblem, changeRequest, createPaymentRun, daysOverdue, getPaymentRun, getProposal, listPaymentRuns, newRunForm, onAccountPaid, pickAll, pickedTotals,
  payeeWarnings, releasePaymentRun, runActions, runFormProblem, runRequest, transferListCsv, updatePaymentRun,
  type ChangeForm, type PaymentRun, type PaymentRunDetail, type Proposal, type RunForm, type RunStatus,
} from '../lib/payment-runs';
import { saveText } from '../lib/audit';
import { useSeries } from './useSeries';
import { emailStatusKey } from '../lib/payment-reminders';
import { formatIban } from '@impact-erp/domain/bank-account';
import { localToday } from '../lib/periods';
import { runPrintHref } from '../lib/run-print';
import { listEntities } from '../lib/session';
import { FormProblem } from './FormProblem';
import type { Problem } from '../lib/form-problem';

const STATUS_TONE: Record<RunStatus, string> = { DRAFT: 'tone-warning', RELEASED: 'tone-success', CANCELLED: 'tone-neutral' };
const newKey = () => globalThis.crypto?.randomUUID?.() ?? `run-${Date.now()}-${Math.random().toString(36).slice(2)}`;

/** Supplier payment runs: list the invoices due, have someone else release them as one payment per supplier. */
export function PaymentRunsScreen() {
  const { token, entityId, access, session } = useSession();
  const seesBank = can(access, 'seeBankDetails');
  const { locale, t } = useLocale();
  const userId = session?.user?.id ?? null;
  const mayPrepare = can(access, 'createPayment');
  const mayRelease = can(access, 'releasePayments');
  const [list, setList] = useState<PaymentRun[] | null>(null);
  const [selected, setSelected] = useState<PaymentRunDetail | null>(null);
  const [form, setForm] = useState<RunForm | null>(null);
  const [formKey, setFormKey] = useState(newKey);
  // The payment run series: a run saved without a number takes its next one.
  const series = useSeries(token, entityId, 'PAYMENT_RUN', mayPrepare, formKey, form?.paymentDate);
  const [proposal, setProposal] = useState<Proposal | null>(null);
  const [cashAccounts, setCashAccounts] = useState<CashAccount[] | null>(null);
  const [baseCurrency, setBaseCurrency] = useState<string | null>(null);
  const [rate, setRate] = useState<Rate>(noRate);
  const [changing, setChanging] = useState<ChangeForm | null>(null);
  const [submitted, setSubmitted] = useState(false);
  const [error, setError] = useState<Problem | string>('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const [adviceLanguage, setAdviceLanguage] = useState<'en' | 'ar' | null>(null);

  const reload = useCallback(async () => {
    if (!entityId) return;
    setList(await listPaymentRuns(token, entityId));
  }, [token, entityId]);

  useEffect(() => {
    if (!entityId || !canOpen('/ap/payment-runs', access)) return;
    reload().catch((e: unknown) => setError(errorText(e, t, t('prun.loadFailed'))));
    listEntities(token).then((all) => setBaseCurrency(all.find((e) => e.id === entityId)?.baseCurrency ?? null), () => { /* Rates then stay hidden. */ });
  }, [entityId, access, token, reload, t]);

  // A run named in the address (from a payment or a link) opens on load.
  useRecordInAddress(Boolean(token && entityId), (id) => {
    getPaymentRun(token, entityId, id).then(setSelected, () => { /* Then the list shows. */ });
  });

  async function open(id: string) {
    setError('');
    setNotice('');
    setForm(null);
    setRate(noRate());
    try {
      setChanging(null);
      setSelected(await getPaymentRun(token, entityId, id));
    } catch (e) {
      setError(errorText(e, t, t('prun.loadFailed')));
    }
  }

  async function startNew() {
    setError('');
    setNotice('');
    setSelected(null);
    setProposal(null);
    setSubmitted(false);
    try {
      const accounts = cashAccounts ?? await listCashAccounts(token, entityId);
      setCashAccounts(accounts);
      const active = accounts.filter((a) => a.isActive);
      setForm({ ...newRunForm(localToday(new Date())), ...(series ? { runNumber: '' } : {}), cashAccountId: active.length === 1 ? active[0]!.id : '' });
      setFormKey(newKey());
    } catch (e) {
      setError(errorText(e, t, t('prun.loadFailed')));
    }
  }

  async function loadProposal(f: RunForm) {
    if (!f.cashAccountId || !f.dueBy) return;
    setError('');
    try {
      const found = await getProposal(token, entityId, f.cashAccountId, f.dueBy);
      setProposal(found);
      setForm({ ...f, picks: pickAll(found.invoices) });
    } catch (e) {
      setError(errorText(e, t, t('prun.proposalFailed')));
    }
  }

  const problem = form ? runFormProblem(form, proposal?.invoices ?? null, locale, series !== null) : null;

  async function save() {
    setSubmitted(true);
    if (!form || !proposal || problem) return;
    setBusy(true);
    setError('');
    try {
      const saved = await createPaymentRun(token, entityId, runRequest(form, proposal.invoices, formKey));
      setForm(null);
      setProposal(null);
      setSelected(saved);
      setNotice(t('prun.saved', { number: saved.runNumber }));
      await reload();
    } catch (e) {
      setError(errorText(e, t, t('prun.saveFailed')));
    } finally {
      setBusy(false);
    }
  }

  const foreign = selected && baseCurrency ? selected.currency !== baseCurrency : false;
  const rateIssue = selected && baseCurrency ? rateProblem(rate, selected.currency, baseCurrency, true, locale) : null;

  const changeIssue = changing && selected ? changeProblem(changing, selected, locale) : null;

  async function saveChange(run: PaymentRunDetail) {
    setSubmitted(true);
    if (!changing || changeIssue) return;
    const change = changeRequest(changing, run);
    if (Object.keys(change).length === 0) { setChanging(null); return; }
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const after = await updatePaymentRun(token, entityId, run, change);
      setSelected(after);
      setChanging(null);
      setNotice(t('prun.changed', { number: run.runNumber }));
      await reload();
    } catch (e) {
      setError(errorText(e, t, t('prun.saveFailed')));
    } finally {
      setBusy(false);
    }
  }

  async function act(run: PaymentRunDetail, which: 'release' | 'cancel') {
    if (which === 'release' && rateIssue) { setError(rateIssue); return; }
    const question = which === 'release'
      ? t('prun.confirmRelease', { number: run.runNumber, total: formatAmount(run.total), currency: run.currency, suppliers: run.supplierCount })
      : t('prun.confirmCancel', { number: run.runNumber });
    if (!globalThis.confirm(question)) return;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const after = which === 'release'
        ? await releasePaymentRun(token, entityId, run, baseCurrency ? statedRate(rate, run.currency, baseCurrency) : {})
        : await cancelPaymentRun(token, entityId, run);
      setSelected(after);
      setNotice(t(which === 'release' ? 'prun.released' : 'prun.cancelled', { number: run.runNumber, suppliers: after.supplierCount }));
      await reload();
    } catch (e) {
      setError(errorText(e, t, t('prun.actFailed')));
    } finally {
      setBusy(false);
    }
  }

  async function sendAdvice(run: PaymentRunDetail) {
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const result = await emailPaymentAdvice(token, entityId, run, adviceLanguage ?? locale);
      setSelected(result.run);
      setNotice(result.queued > 0 ? t('prun.advice.queued', { count: result.queued }) : t('prun.advice.allSent'));
    } catch (e) {
      setError(errorText(e, t, t('prun.advice.failedSend')));
    } finally {
      setBusy(false);
    }
  }

  const statusLabel = (s: RunStatus) => t(`prun.status.${s}` as MessageKey);
  const newButton = mayPrepare
    ? <button className="button" type="button" disabled={!entityId} onClick={() => void startNew()}><Plus size={16} aria-hidden="true" /> {t('prun.new')}</button>
    : undefined;

  if (!canOpen('/ap/payment-runs', access)) {
    return (
      <div className="shell">
        <Sidebar active="ap-payment-runs" />
        <main className="main"><PageHeader screen="ap-payment-runs" title="Payment runs" /></main>
      </div>
    );
  }

  const totals = form && proposal ? pickedTotals(form, proposal.invoices) : null;
  const edit = (change: Partial<RunForm>) => form && setForm({ ...form, ...change });
  const today = localToday(new Date());
  const view = selected ? runActions(selected, userId, mayPrepare, mayRelease) : null;

  return (
    <div className="shell">
      <Sidebar active="ap-payment-runs" />
      <main className="main">
        <PageHeader screen="ap-payment-runs" title="Payment runs" actions={<>
          <Link className="button secondary" href="/ap/payments">{t('prun.payments')}</Link>
          {newButton}
        </>} />
        <SessionNotice />
        <FormProblem problem={error} form="prun" className="error" />
        <ScreenMessage ok text={notice} />

        {form && cashAccounts && (
          <FormDialog title={t('prun.newTitle')} onClose={() => { setForm(null); setProposal(null); }}>
            <p className="muted">{t('prun.formIntro')}</p>
            <form className="form" onSubmit={(e) => { e.preventDefault(); void save(); }}>
              <div className="field">
                <label htmlFor="prun-number">{t('prun.col.number')}</label>
                <input id="prun-number" required={!series} maxLength={50} value={form.runNumber} onChange={(e) => edit({ runNumber: e.target.value })}
                  placeholder={series?.next} aria-describedby="prun-number-hint" />
                <span className="muted" id="prun-number-hint">
                  {series && !form.runNumber.trim() && <>{t('dseries.leaveEmpty', { next: series.next })} </>}
                  {t('prun.numberHint', { example: `${form.runNumber.trim() || series?.next || 'PR'}-1` })}
                </span>
              </div>
              <div className="field">
                <label htmlFor="prun-account">{t('prun.account')}</label>
                <select id="prun-account" required value={form.cashAccountId} onChange={(e) => { setProposal(null); edit({ cashAccountId: e.target.value, picks: {} }); }}>
                  <option value="">{t('prun.chooseAccount')}</option>
                  {cashAccounts.filter((a) => a.isActive).map((a) => <option key={a.id} value={a.id}>{a.code} {a.name} ({a.currency})</option>)}
                </select>
              </div>
              <div className="field">
                <label htmlFor="prun-date">{t('prun.col.date')}</label>
                <input id="prun-date" type="date" required value={form.paymentDate} onChange={(e) => edit({ paymentDate: e.target.value })} />
              </div>
              <div className="field">
                <label htmlFor="prun-method">{t('prun.method')}</label>
                <select id="prun-method" value={form.paymentMethod} onChange={(e) => edit({ paymentMethod: e.target.value })}>
                  {PAYMENT_METHODS.map((m) => <option key={m} value={m}>{paymentMethodLabel(m, locale)}</option>)}
                </select>
              </div>
              <div className="field">
                <label htmlFor="prun-due">{t('prun.dueBy')}</label>
                <span className="inline-form">
                  <input id="prun-due" type="date" required value={form.dueBy} onChange={(e) => { setProposal(null); edit({ dueBy: e.target.value, picks: {} }); }} />
                  <button className="button secondary" type="button" disabled={!form.cashAccountId || !form.dueBy} onClick={() => void loadProposal(form)}>
                    {t('prun.showDue')}
                  </button>
                </span>
              </div>
              <div className="field">
                <label htmlFor="prun-note">{t('prun.note')}</label>
                <input id="prun-note" maxLength={500} value={form.note} onChange={(e) => edit({ note: e.target.value })} />
              </div>

              {proposal && (
                <div className="full-line">
                  {proposal.inOtherRuns > 0 && <p className="muted" role="note">{t('prun.inOtherRuns', { count: proposal.inOtherRuns })}</p>}
                  {(proposal.held ?? []).map((h) => (
                    <p key={h.supplier.id} className="warning-text" role="note">
                      {t('prun.held', { name: `${h.supplier.code} ${h.supplier.name}`, count: h.invoices, amount: `${formatAmount(h.open)} ${proposal.currency}`, reason: h.reason })}
                    </p>
                  ))}
                  {onAccountPaid(proposal, form).map((o) => (
                    <p key={o.supplier.id} className="warning-text" role="note">
                      {t('prun.onAccount', {
                        supplier: `${o.supplier.code} ${o.supplier.name}`, amount: formatAmount(o.total), currency: proposal.currency,
                        documents: o.documents.map((d) => d.number).join(t('per.sep')),
                      })}{' '}
                      <Link href="/ap/invoices">{t('prun.applyThere')}</Link>
                    </p>
                  ))}
                  {proposal.invoices.length === 0 ? <p className="empty">{t('prun.noneDue', { date: form.dueBy, currency: proposal.currency })}</p> : (
                    <>
                      <div className="actions">
                        <button className="button secondary" type="button" onClick={() => edit({ picks: pickAll(proposal.invoices) })}>{t('prun.pickAll')}</button>
                        <button className="button secondary" type="button" onClick={() => edit({ picks: {} })}>{t('prun.pickNone')}</button>
                      </div>
                      <div className="table-wrap">
                        <table>
                          <thead>
                            <tr>
                              <th>{t('prun.col.supplier')}</th><th>{t('prun.col.invoice')}</th><th>{t('prun.col.due')}</th>
                              <th className="number">{t('prun.col.open')}</th><th className="number">{t('prun.col.pay')}</th>
                            </tr>
                          </thead>
                          <tbody>
                            {proposal.invoices.map((i) => {
                              const late = daysOverdue(i.dueDate, form.paymentDate || today);
                              return (
                                <tr key={i.invoiceId}>
                                  <td>{i.supplier.code} {i.supplier.name}</td>
                                  <td>{i.invoiceNumber}</td>
                                  <td className="nowrap">{i.dueDate}{late > 0 && <span className="muted"> · {t('prun.late', { days: late })}</span>}</td>
                                  <td className="number nowrap">{formatAmount(i.open)}</td>
                                  <td className="number">
                                    <input id={`prun-pay-${i.invoiceId}`} aria-label={t('prun.payOn', { invoice: i.invoiceNumber })} className="number" inputMode="decimal"
                                      value={form.picks[i.invoiceId] ?? ''} onChange={(e) => edit({ picks: { ...form.picks, [i.invoiceId]: e.target.value } })} />
                                  </td>
                                </tr>
                              );
                            })}
                          </tbody>
                        </table>
                      </div>
                      {totals && (
                        <p><strong>{t('prun.totals', { total: formatAmount(totals.total), currency: proposal.currency, invoices: totals.invoices, suppliers: totals.suppliers })}</strong></p>
                      )}
                    </>
                  )}
                </div>
              )}
              {!proposal && <p className="muted full-line">{t('prun.pickFirst')}</p>}
              <FormProblem problem={submitted && problem} form="prun" />
              <div className="actions full-line">
                <button className="button" type="submit" disabled={busy || !proposal}>{t('prun.save')}</button>
                <button className="button secondary" type="button" onClick={() => { setForm(null); setProposal(null); }}>{t('prun.close')}</button>
              </div>
            </form>
          </FormDialog>
        )}

        {selected && view && (
          <RecordDialog recordId={selected.id} onClose={() => { setSelected(null); setChanging(null); }}>
            <section className="panel run-view">
              <div className="panel-head">
                <h2>{t('prun.runTitle', { number: selected.runNumber })}</h2>
                <span className={`state ${STATUS_TONE[selected.status]}`}>{statusLabel(selected.status)}</span>
              </div>
              <dl className="facts">
                <div><dt>{t('prun.account')}</dt><dd>{selected.cashAccount.code} {selected.cashAccount.name}</dd></div>
                <div><dt>{t('prun.col.date')}</dt><dd>{selected.paymentDate}</dd></div>
                <div><dt>{t('prun.method')}</dt><dd>{paymentMethodLabel(selected.paymentMethod, locale)}</dd></div>
                <div><dt>{t('prun.col.total')}</dt><dd className="number">{formatAmount(selected.total)} {selected.currency}</dd></div>
                {selected.dueBy && <div><dt>{t('prun.dueBy')}</dt><dd>{selected.dueBy}</dd></div>}
                <div><dt>{t('prun.preparedBy')}</dt><dd>{selected.preparedBy.name}</dd></div>
                {selected.updatedBy && <div><dt>{t('prun.changedBy')}</dt><dd>{selected.updatedBy.name}</dd></div>}
                {selected.releasedBy && <div><dt>{t('prun.releasedBy')}</dt><dd>{selected.releasedBy.name} · {selected.releasedAt?.slice(0, 10)}</dd></div>}
                {selected.cancelledBy && <div><dt>{t('prun.cancelledBy')}</dt><dd>{selected.cancelledBy.name} · {selected.cancelledAt?.slice(0, 10)}</dd></div>}
                {selected.status === 'RELEASED' && foreign && selected.exchangeRate && <div><dt>{t('prun.rate')}</dt><dd>{selected.exchangeRate}</dd></div>}
                {selected.note && <div><dt>{t('prun.note')}</dt><dd>{selected.note}</dd></div>}
              </dl>
              {selected.status === 'DRAFT' && <p className="muted">{t('prun.releaseNote')}</p>}
              {view.releaseBlocked && (
                <p className="warning-text" role="note">
                  {view.releaseBlocked === 'bank' ? t('prun.blockedBank', { name: view.bankSupplier ?? '' }) : t(view.releaseBlocked === 'own' ? 'prun.blockedOwn' : 'prun.blockedEdited')}
                </p>
              )}
              {view.actions.includes('release') && foreign && baseCurrency && (
                <div className="form">
                  <RateField id="prun-rate" token={token} currency={selected.currency} baseCurrency={baseCurrency} date={selected.paymentDate}
                    value={rate} onChange={setRate} required />
                </div>
              )}
              <div className="actions">
                {view.actions.includes('release') && !changing && (
                  <button className="button" type="button" disabled={busy} onClick={() => void act(selected, 'release')}>{t('prun.release')}</button>
                )}
                {view.actions.includes('change') && !changing && (
                  <button className="button secondary" type="button" disabled={busy} onClick={() => { setSubmitted(false); setChanging(changeForm(selected)); }}>{t('prun.change')}</button>
                )}
                {view.actions.includes('cancel') && (
                  <button className="button secondary" type="button" disabled={busy} onClick={() => void act(selected, 'cancel')}>{t('prun.cancel')}</button>
                )}
                <Link className="button secondary" href={runPrintHref(selected.id)}><Printer size={16} aria-hidden="true" /> {t('prun.print')}</Link>
              </div>
              {changing && (
                <FormDialog title={t('prun.changeTitle')} onClose={() => setChanging(null)}>
                  <form className="form" onSubmit={(e) => { e.preventDefault(); void saveChange(selected); }}>
                    <p className="muted full-line">{t('prun.changeNote')}</p>
                    <div className="field">
                      <label htmlFor="prun-change-date">{t('prun.col.date')}</label>
                      <input id="prun-change-date" type="date" required value={changing.paymentDate} onChange={(e) => setChanging({ ...changing, paymentDate: e.target.value })} />
                    </div>
                    <div className="field">
                      <label htmlFor="prun-change-method">{t('prun.method')}</label>
                      <select id="prun-change-method" value={changing.paymentMethod} onChange={(e) => setChanging({ ...changing, paymentMethod: e.target.value })}>
                        {PAYMENT_METHODS.map((m) => <option key={m} value={m}>{paymentMethodLabel(m, locale)}</option>)}
                      </select>
                    </div>
                    <div className="field full-line">
                      <label htmlFor="prun-change-note">{t('prun.note')}</label>
                      <input id="prun-change-note" maxLength={500} value={changing.note} onChange={(e) => setChanging({ ...changing, note: e.target.value })} />
                    </div>
                    <div className="table-wrap full-line">
                      <table>
                        <thead>
                          <tr>
                            <th>{t('prun.col.supplier')}</th><th>{t('prun.col.invoice')}</th>
                            <th className="number">{t('prun.col.openNow')}</th><th className="number">{t('prun.col.pay')}</th>
                          </tr>
                        </thead>
                        <tbody>
                          {selected.lines.map((l) => (
                            <tr key={l.invoiceId}>
                              <td>{l.supplier.code} {l.supplier.name}</td>
                              <td>{l.invoiceNumber}</td>
                              <td className="number nowrap">{formatAmount(l.open)}</td>
                              <td className="number">
                                <input id={`prun-change-pay-${l.invoiceId}`} aria-label={t('prun.payOn', { invoice: l.invoiceNumber })} className="number" inputMode="decimal"
                                  value={changing.amounts[l.invoiceId] ?? ''} onChange={(e) => setChanging({ ...changing, amounts: { ...changing.amounts, [l.invoiceId]: e.target.value } })} />
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                    <p className="muted full-line">{t('prun.dropHint')}</p>
                    <FormProblem problem={submitted && changeIssue} form="prun" />
                    <div className="actions full-line">
                      <button className="button" type="submit" disabled={busy}>{t('prun.saveChange')}</button>
                      <button className="button secondary" type="button" onClick={() => setChanging(null)}>{t('prun.discard')}</button>
                    </div>
                  </form>
                </FormDialog>
              )}
              {!changing && selected.payees && selected.payees.length > 0 && (() => {
                const warnings = payeeWarnings(selected, seesBank);
                const names = (list: typeof warnings.noBank) => list.map((p) => p.supplier.name).join(', ');
                const advice = adviceState(selected);
                const showAdvice = selected.status === 'RELEASED' && selected.payees.some((p) => p.payment);
                return (
                  <div className="transfer-list">
                    <div className="panel-head">
                      <h3>{t('prun.payees')}</h3>
                      {seesBank && <button className="button secondary" type="button"
                        onClick={() => saveText(`transfers-${selected.runNumber}.csv`, transferListCsv(selected, locale))}>
                        <Download size={16} aria-hidden="true" /> {t('prun.download')}
                      </button>}
                    </div>
                    {selected.status !== 'CANCELLED' && <p className="muted">{t(selected.status === 'RELEASED' ? 'prun.payeesReleased' : 'prun.payeesDraft')}</p>}
                    {warnings.recent.length > 0 && <p className="warning-text" role="note">{t('prun.recentBank', { names: names(warnings.recent) })}</p>}
                    {warnings.noBank.length > 0 && <p className="warning-text" role="note">{t('prun.noBank', { names: names(warnings.noBank) })}</p>}
                    {showAdvice && (
                      <div className="advice-bar">
                        <p className="muted">{t('prun.advice.intro')}</p>
                        {advice.ready.length > 0 && (mayPrepare || mayRelease) && (
                          <div className="mail-bar">
                            <label className="check-label" htmlFor="prun-advice-language">{t('prun.advice.language')}</label>
                            <select id="prun-advice-language" value={adviceLanguage ?? locale} onChange={(e) => setAdviceLanguage(e.target.value as 'en' | 'ar')}>
                              <option value="en">English</option>
                              <option value="ar">العربية</option>
                            </select>
                            <button className="button secondary" type="button" disabled={busy} onClick={() => void sendAdvice(selected)}>
                              <Mail size={16} aria-hidden="true" /> {t('prun.advice.send', { count: advice.ready.length })}
                            </button>
                          </div>
                        )}
                        {advice.ready.length === 0 && advice.advised.length > 0 && <p className="muted">{t('prun.advice.allSent')}</p>}
                        {advice.noAddress.length > 0 && <p className="warning-text" role="note">{t('prun.advice.noAddress', { names: names(advice.noAddress) })}</p>}
                      </div>
                    )}
                    <div className="table-wrap">
                      <table>
                        <thead>
                          <tr>
                            <th>{t('prun.col.supplier')}</th><th>{t('prun.col.bank')}</th><th>{t('prun.col.account')}</th>
                            <th className="number">{t('prun.col.pay')}</th><th>{t('prun.col.payment')}</th>
                            {showAdvice && <th>{t('prun.col.advice')}</th>}
                          </tr>
                        </thead>
                        <tbody>
                          {selected.payees.map((p) => (
                            <tr key={p.supplier.id}>
                              <td>
                                <span className="account-code">{p.supplier.code}</span> {p.supplier.name}
                                {p.bank?.accountName && <div className="muted">{p.bank.accountName}</div>}
                              </td>
                              <td>
                                {seesBank ? p.bank?.bankName || '—' : <Hidden />}
                                {p.bank?.swiftBic && <div className="muted" dir="ltr">{p.bank.swiftBic}</div>}
                              </td>
                              <td>
                                {p.bank?.iban && <div className="nowrap" dir="ltr">{formatIban(p.bank.iban)}</div>}
                                {p.bank?.accountNumber && <div className="muted" dir="ltr">{p.bank.accountNumber}</div>}
                                {!seesBank ? <Hidden /> : !p.bank?.iban && !p.bank?.accountNumber && <span className="tag warn">—</span>}
                                {p.bankChangedRecently && p.bankChangedAt && (
                                  <div className="warning-text">{t('prun.bankChangedOn', { date: p.bankChangedAt.slice(0, 10), name: p.bankChangedBy?.name ?? '' })}</div>
                                )}
                              </td>
                              <td className="number nowrap">{formatAmount(p.amount)} {selected.currency}</td>
                              <td>{p.payment ? <Link href={`/ap/payments?id=${encodeURIComponent(p.payment.id)}`}>{p.payment.number}</Link> : '—'}</td>
                              {showAdvice && (
                                <td>
                                  {p.advice
                                    ? t('prun.advice.state', { email: p.advice.to, date: p.advice.at.slice(0, 10), status: t(emailStatusKey(p.advice.status)) })
                                    : p.email?.trim() ? '—' : <span className="muted">{t('prun.advice.none')}</span>}
                                </td>
                              )}
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>
                );
              })()}
              {!changing && bySupplier(selected.lines).map((group) => (
                <div key={group.supplier.id}>
                  <h3>
                    {group.supplier.code} {group.supplier.name} · {formatAmount(group.total)} {selected.currency}
                    {group.payment && <> · <Link href={`/ap/payments?id=${encodeURIComponent(group.payment.id)}`}>{group.payment.number}</Link></>}
                  </h3>
                  <div className="table-wrap">
                    <table>
                      <thead>
                        <tr>
                          <th>{t('prun.col.invoice')}</th><th>{t('prun.col.due')}</th>
                          <th className="number">{t('prun.col.pay')}</th><th className="number">{t('prun.col.openNow')}</th>
                        </tr>
                      </thead>
                      <tbody>
                        {group.lines.map((l) => (
                          <tr key={l.invoiceId}>
                            <td><Link href={`/ap/invoices?id=${encodeURIComponent(l.invoiceId)}`}>{l.invoiceNumber}</Link></td>
                            <td className="nowrap">{l.dueDate}</td>
                            <td className="number nowrap">{formatAmount(l.amount)}</td>
                            <td className="number nowrap">{formatAmount(l.open)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              ))}
            </section>
          </RecordDialog>
        )}

        <section className="panel">
          <h2>{t('prun.listTitle')} {list && <span className="tab-count">{list.length}</span>}</h2>
          {!list && entityId && !error && <p className="empty">{t('prun.loading')}</p>}
          {list && list.length === 0 && (
            <EmptyState icon={ListChecks} title={t('prun.emptyTitle')} action={newButton}>{t('prun.emptyBody')}</EmptyState>
          )}
          {list && list.length > 0 && (
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>{t('prun.col.number')}</th><th>{t('prun.col.date')}</th><th>{t('prun.account')}</th>
                    <th className="number">{t('prun.col.total')}</th><th className="number">{t('prun.col.suppliers')}</th>
                    <th>{t('prun.preparedBy')}</th><th>{t('prun.col.status')}</th>
                  </tr>
                </thead>
                <tbody>
                  {list.map((r) => (
                    <tr key={r.id} className={selected?.id === r.id ? 'selected' : undefined}>
                      <td><button className="link-button" type="button" onClick={() => void open(r.id)}>{r.runNumber}</button></td>
                      <td className="nowrap">{r.paymentDate}</td>
                      <td>{r.cashAccount.code}</td>
                      <td className="number nowrap">{formatAmount(r.total)} {r.currency}</td>
                      <td className="number">{r.supplierCount}</td>
                      <td>{r.preparedBy.name}</td>
                      <td><span className={`state ${STATUS_TONE[r.status]}`}>{statusLabel(r.status)}</span></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {list && <ListLimit count={list.length} max={200} />}
        </section>
      </main>
    </div>
  );
}
