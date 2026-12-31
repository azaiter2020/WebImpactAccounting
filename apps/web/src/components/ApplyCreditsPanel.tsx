'use client';

import { FormEvent, useEffect, useState } from 'react';
import { FormDialog } from './FormDialog';
import { ScreenMessage } from './ScreenMessage';
import { FormProblem } from './FormProblem';
import { problemIn } from '../lib/form-problem';
import { useLocale } from './LocaleProvider';
import { errorText } from '../lib/api-error';
import { formatAmount } from '../lib/amounts';
import type { InvoiceDetail, Kind } from '../lib/ar-ap';
import {
  applicationProblem, applicationRequest, applyCredit, listAvailableCredits, newApplicationForm,
  type ApplicationForm, type AvailableCredit,
} from '../lib/applications';
import { localToday } from '../lib/periods';

const newKey = () => globalThis.crypto?.randomUUID?.() ?? `apl-${Date.now()}-${Math.random().toString(36).slice(2)}`;

/**
 * On an open invoice: what the customer (supplier) has left on the account in the
 * invoice's currency, from receipts (payments) and credit notes, and a form to use
 * some of it on this invoice. Shown only when there is something to use.
 */
export function ApplyCreditsPanel({ kind, token, entityId, invoice, onApplied }: {
  kind: Kind;
  token: string;
  entityId: string;
  invoice: InvoiceDetail;
  onApplied: () => Promise<void> | void;
}) {
  const { t } = useLocale();
  const [credits, setCredits] = useState<AvailableCredit[] | null>(null);
  const [form, setForm] = useState<ApplicationForm | null>(null);
  const [key, setKey] = useState(newKey);
  const [submitted, setSubmitted] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [reloads, setReloads] = useState(0);

  useEffect(() => {
    let current = true;
    listAvailableCredits(token, entityId, kind, invoice.id).then(
      (list) => { if (current) setCredits(list); },
      (e: unknown) => { if (current) setError(errorText(e, t, t('fail.loadTheCredits'))); },
    );
    return () => { current = false; };
  }, [token, entityId, kind, invoice.id, reloads, t]);

  useEffect(() => { setForm(null); setNotice(''); setError(''); }, [invoice.id]);

  const credit = credits?.find((c) => c.id === form?.creditId);
  const problem = form ? applicationProblem(form, credit, invoice) : null;
  const typeLabel = (c: AvailableCredit) => t(c.type === 'CREDIT_NOTE' ? 'apl.creditNote' : kind === 'ar' ? 'apl.receipt' : 'apl.payment', { number: c.number });

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSubmitted(true);
    if (!form || !credit || problem) return;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const done = await applyCredit(token, entityId, kind, applicationRequest(form, credit, invoice.id, key));
      const fx = Number(done.realizedFx);
      setNotice(t('apl.done', { amount: formatAmount(done.applied), currency: invoice.currency, credit: typeLabel(credit) })
        + (fx !== 0 ? ` ${t(fx > 0 ? 'apl.gain' : 'apl.loss', { amount: formatAmount(done.realizedFx.replace('-', '')) })}` : ''));
      setForm(null);
      setKey(newKey());
      setReloads((n) => n + 1);
      await onApplied();
    } catch (e) {
      setError(errorText(e, t, t('fail.applyTheCredit')));
    } finally {
      setBusy(false);
    }
  }

  if (invoice.status !== 'POSTED' || Number(invoice.open) <= 0) return notice ? <p className="success" role="status">{notice}</p> : null;
  if (!error && (credits === null || credits.length === 0)) return notice ? <p className="success" role="status">{notice}</p> : null;

  return (
    <section className="apply-credits" aria-labelledby={`apl-${invoice.id}`}>
      <h3 id={`apl-${invoice.id}`}>{t(`apl.${kind}.title`)}</h3>
      <ScreenMessage text={error} />
      <ScreenMessage ok text={notice} />
      {credits && credits.length > 0 && (
        <div className="table-wrap">
          <table>
            <thead>
              <tr><th>{t('apl.credit')}</th><th>{t('apl.date')}</th><th className="number">{t('apl.available')}</th><th><span className="visually-hidden">{t('cn.actions')}</span></th></tr>
            </thead>
            <tbody>
              {credits.map((c) => (
                <tr key={c.id}>
                  <td><bdi>{typeLabel(c)}</bdi></td>
                  <td className="nowrap">{c.date}</td>
                  <td className="number nowrap">{formatAmount(c.available)} {c.currency}</td>
                  <td>
                    <button className="button secondary small" type="button" disabled={busy}
                      onClick={() => { setForm(newApplicationForm(c, invoice, localToday(new Date()))); setSubmitted(false); }}>
                      {t('apl.use', { number: c.number })}
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {form && credit && (
        <FormDialog title={typeLabel(credit)} onClose={() => setForm(null)}>
          <form className="form" onSubmit={(e) => void submit(e)} noValidate>
            <p className="muted full-line">{t('apl.intro', { credit: typeLabel(credit), open: formatAmount(invoice.open), currency: invoice.currency })}</p>
            <div className="field">
              <label htmlFor="apl-amount">{t('apl.amount')}</label>
              <input id="apl-amount" className="number" inputMode="decimal" value={form.amount} onChange={(e) => setForm({ ...form, amount: e.target.value })} />
            </div>
            <div className="field">
              <label htmlFor="apl-date">{t('apl.date')}</label>
              <input id="apl-date" type="date" value={form.date} onChange={(e) => setForm({ ...form, date: e.target.value })} />
            </div>
            {submitted && problem && <FormProblem form="apl" problem={problemIn(problem.key === 'apl.needCredit' ? undefined : ['apl.needDate', 'err.application_too_early'].includes(problem.key) ? 'date' : 'amount', t(problem.key, problem.params))} />}
            <div className="actions full-line">
              <button className="button" type="submit" disabled={busy}>{t('apl.apply')}</button>
              <button className="button secondary" type="button" onClick={() => setForm(null)}>{t('cn.cancel')}</button>
            </div>
          </form>
        </FormDialog>
      )}
    </section>
  );
}
