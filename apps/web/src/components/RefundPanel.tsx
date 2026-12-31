'use client';

import Link from 'next/link';
import { FormEvent, useEffect, useState } from 'react';
import { FormDialog } from './FormDialog';
import { ScreenMessage } from './ScreenMessage';
import { useLocale } from './LocaleProvider';
import { useSeries } from './useSeries';
import { RateField } from './RateField';
import { errorText } from '../lib/api-error';
import { formatAmount } from '../lib/amounts';
import { listCashAccounts, type CashAccount, type Kind } from '../lib/ar-ap';
import { localToday } from '../lib/periods';
import { refundPrintHref } from '../lib/refund-print';
import {
  createRefund, listRefunds, newRefundForm, refundAccounts, refundProblem, refundRequest, type Refund, type RefundForm, type RefundSource,
} from '../lib/refunds';
import { FormProblem } from './FormProblem';

const newKey = () => globalThis.crypto?.randomUUID?.() ?? `rf-${Date.now()}-${Math.random().toString(36).slice(2)}`;

/**
 * What has been paid back from a receipt's (payment's) unapplied cash or a credit
 * note's credit, and, for someone who records receipts (payments), a form to pay back
 * (take back) what is left through one of the company's cash or bank accounts.
 */
export function RefundPanel({ kind, token, entityId, source, label, baseCurrency, canRefund, onRefunded }: {
  kind: Kind;
  token: string;
  entityId: string;
  source: RefundSource;
  /** How the source is named to the reader, e.g. "Receipt R-1". */
  label: string;
  baseCurrency: string;
  canRefund: boolean;
  onRefunded: () => Promise<void> | void;
}) {
  const { locale, t } = useLocale();
  const [refunds, setRefunds] = useState<Refund[]>([]);
  const [accounts, setAccounts] = useState<CashAccount[]>([]);
  const [form, setForm] = useState<RefundForm | null>(null);
  const [key, setKey] = useState(newKey);
  // The refund series: a refund left without a number takes its next one.
  const series = useSeries(token, entityId, 'REFUND', canRefund, key, form?.date);
  const [submitted, setSubmitted] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [reloads, setReloads] = useState(0);

  useEffect(() => {
    let current = true;
    listRefunds(token, entityId, kind, source.id).then(
      (list) => { if (current) setRefunds(list); },
      (e: unknown) => { if (current) setError(errorText(e, t, t('fail.loadTheRefunds'))); },
    );
    return () => { current = false; };
  }, [token, entityId, kind, source.id, reloads, t]);

  useEffect(() => {
    if (!canRefund) return;
    let current = true;
    listCashAccounts(token, entityId).then((list) => { if (current) setAccounts(list); }, () => { /* The form says none fits. */ });
    return () => { current = false; };
  }, [token, entityId, canRefund]);

  useEffect(() => { setForm(null); setNotice(''); setError(''); }, [source.id]);

  const fits = refundAccounts(source, accounts);
  const problem = form ? refundProblem(form, source, accounts, baseCurrency, locale, series !== null) : null;
  const edit = (change: Partial<RefundForm>) => setForm((f) => (f ? { ...f, ...change } : f));

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSubmitted(true);
    if (!form || problem) return;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const done = await createRefund(token, entityId, kind, refundRequest(form, source, baseCurrency, key));
      const fx = Number(done.realizedFx);
      setNotice(t('refund.done', { number: done.number || form.refundNumber.trim(), amount: formatAmount(done.refunded), currency: source.currency })
        + (fx !== 0 ? ` ${t(fx > 0 ? 'apl.gain' : 'apl.loss', { amount: formatAmount(done.realizedFx.replace('-', '')) })}` : ''));
      setForm(null);
      setKey(newKey());
      setReloads((n) => n + 1);
      await onRefunded();
    } catch (e) {
      setError(errorText(e, t, t('fail.recordTheRefund')));
    } finally {
      setBusy(false);
    }
  }

  const available = Number(source.available) > 0;
  if (refunds.length === 0 && !(canRefund && available) && !notice && !error) return null;
  const id = `refund-${source.id}`;

  return (
    <section className="refunds" aria-labelledby={id}>
      <h3 id={id}>{refunds.length > 0 ? t('refund.list', { source: label }) : t(`refund.${kind}.title`)}</h3>
      <ScreenMessage text={error} />
      <ScreenMessage ok text={notice} />
      {refunds.length > 0 && (
        <div className="table-wrap">
          <table>
            <thead>
              <tr><th>{t('refund.col.number')}</th><th>{t('refund.col.date')}</th><th>{t('refund.col.account')}</th><th className="number">{t('refund.col.amount')}</th><th><span className="visually-hidden">{t('rfprint.print')}</span></th></tr>
            </thead>
            <tbody>
              {refunds.map((r) => (
                <tr key={r.id}>
                  <td className="nowrap"><bdi>{r.number}</bdi></td>
                  <td className="nowrap">{r.date}</td>
                  <td><bdi>{r.cashAccount}</bdi></td>
                  <td className="number nowrap">{formatAmount(r.amount)} {r.currency}</td>
                  <td className="nowrap"><Link className="button secondary small" href={refundPrintHref(r.id, kind)} aria-label={t('rfprint.printOne', { number: r.number })}>{t('rfprint.print')}</Link></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {canRefund && available && (
        <div className="actions">
          <button className="button secondary small" type="button" disabled={busy}
            onClick={() => { setForm(newRefundForm(source, accounts, localToday(new Date()))); setSubmitted(false); setNotice(''); }}>
            {t(`refund.${kind}.open`)}
          </button>
        </div>
      )}
      {form && (
        <FormDialog title={t(`refund.${kind}.open`)} onClose={() => setForm(null)}>
          <form className="form" onSubmit={(e) => void submit(e)} noValidate>
            <p className="muted full-line">{t(`refund.${kind}.intro`, { available: formatAmount(source.available), currency: source.currency, source: label })}</p>
            <div className="field">
              <label htmlFor={`${id}-cash`}>{t(`refund.${kind}.cashAccount`)}</label>
              <select id={`${id}-cash`} value={form.cashAccountId} onChange={(e) => edit({ cashAccountId: e.target.value })}>
                <option value="">{t('refund.choose')}</option>
                {fits.map((a) => <option key={a.id} value={a.id}>{a.code} {a.name}</option>)}
              </select>
            </div>
            <div className="field">
              <label htmlFor={`${id}-number`}>{t('refund.number')}</label>
              <input id={`${id}-number`} value={form.refundNumber} onChange={(e) => edit({ refundNumber: e.target.value })}
              placeholder={series?.next} aria-describedby={series ? `${id}-number-hint` : undefined} />
              {series && <span className="muted" id={`${id}-number-hint`}>{t('dseries.leaveEmpty', { next: series.next })}</span>}
            </div>
            <div className="field">
              <label htmlFor={`${id}-date`}>{t('refund.date')}</label>
              <input id={`${id}-date`} type="date" value={form.date} onChange={(e) => edit({ date: e.target.value })} />
            </div>
            <div className="field">
              <label htmlFor={`${id}-amount`}>{t('refund.amount')}</label>
              <input id={`${id}-amount`} className="number" inputMode="decimal" value={form.amount} onChange={(e) => edit({ amount: e.target.value })} />
            </div>
            <RateField id={`${id}-rate`} token={token} currency={source.currency} baseCurrency={baseCurrency} date={form.date}
              value={form.rate} onChange={(rate) => edit({ rate })} required />
            <div className="field">
              <label htmlFor={`${id}-reference`}>{t('refund.reference')}</label>
              <input id={`${id}-reference`} value={form.reference} onChange={(e) => edit({ reference: e.target.value })} />
            </div>
            <FormProblem problem={submitted && problem} form="id" />
            <div className="actions full-line">
              <button className="button" type="submit" disabled={busy}>{t(`refund.${kind}.save`)}</button>
              <button className="button secondary" type="button" onClick={() => setForm(null)}>{t('cn.cancel')}</button>
            </div>
          </form>
        </FormDialog>
      )}
    </section>
  );
}
