'use client';

import { FormEvent, useEffect, useState } from 'react';
import { FormDialog } from './FormDialog';
import { FormProblem } from './FormProblem';
import { problemIn } from '../lib/form-problem';
import { useLocale } from './LocaleProvider';
import { errorText } from '../lib/api-error';
import { RETURN_WORDS, bounceCheque, bounceProblem, type ChequeBounce } from '../lib/cheques';
import { localToday } from '../lib/periods';

const newKey = () => globalThis.crypto?.randomUUID?.() ?? `bn-${Date.now()}-${Math.random().toString(36).slice(2)}`;

/**
 * For a customer receipt taken by cheque (ar): record that the cheque came back unpaid. For a supplier
 * payment by cheque (ap): cancel the cheque. The document is reversed on that day and the invoices it
 * paid open again; a bank charge is entered separately.
 */
export function ChequeBouncePanel({ kind = 'ar', token, entityId, receipt, onBounced }: {
  kind?: 'ar' | 'ap';
  token: string;
  entityId: string;
  receipt: { id: string; number: string; date: string };
  onBounced: (invoices: number) => Promise<void> | void;
}) {
  const { t } = useLocale();
  const words = RETURN_WORDS[kind];
  const [form, setForm] = useState<ChequeBounce | null>(null);
  const [key, setKey] = useState(newKey);
  const [submitted, setSubmitted] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => { setForm(null); setError(''); setSubmitted(false); }, [receipt.id]);

  const problem = form ? bounceProblem(form, receipt.date, kind) : null;

  async function save(event: FormEvent) {
    event.preventDefault();
    if (!form) return;
    setSubmitted(true);
    if (problem) return;
    setBusy(true);
    setError('');
    try {
      const done = await bounceCheque(token, entityId, receipt.id, form, key, fetch, kind);
      setForm(null);
      setSubmitted(false);
      setKey(newKey());
      await onBounced(done.reopened?.length ?? 0);
    } catch (e) {
      setError(errorText(e, t, t(words.fail)));
    } finally {
      setBusy(false);
    }
  }

  if (!form) {
    return (
      <div className="actions">
        <button className="button secondary small" type="button"
          onClick={() => { const today = localToday(new Date()); setForm({ date: today < receipt.date ? receipt.date : today, reason: '' }); }}>
          {t(words.open)}
        </button>
      </div>
    );
  }
  return (
    <FormDialog title={t(words.title, { number: receipt.number })} onClose={() => { setForm(null); setError(''); setSubmitted(false); }}>
      <form className="form" onSubmit={(e) => void save(e)} noValidate>
        <p className="muted full-line">{t(words.text)}</p>
        <div className="field">
          <label htmlFor="bounce-date">{t(words.date)}</label>
          <input id="bounce-date" type="date" required min={receipt.date} value={form.date}
            onChange={(e) => setForm({ ...form, date: e.target.value })} />
        </div>
        <div className="field">
          <label htmlFor="bounce-reason">{t('chq.bounceReason')}</label>
          <input id="bounce-reason" maxLength={500} value={form.reason} onChange={(e) => setForm({ ...form, reason: e.target.value })} />
        </div>
        {submitted && problem && <FormProblem form="bounce" problem={problemIn('date', t(problem, { date: receipt.date }))} />}
        {error && <p className="error full-line" role="alert">{error}</p>}
        <div className="actions full-line">
          <button className="button" type="submit" disabled={busy}>{t(words.save)}</button>
          <button className="button secondary" type="button" disabled={busy} onClick={() => { setForm(null); setError(''); setSubmitted(false); }}>{t('inv.cancel')}</button>
        </div>
      </form>
    </FormDialog>
  );
}
