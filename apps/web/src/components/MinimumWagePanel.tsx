'use client';

import { Download } from 'lucide-react';
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { formatAmount } from '../lib/amounts';
import { errorText } from '../lib/api-error';
import { loadPayrollSettings, savePayrollSettings, typedMinimumWage, type PayrollSettings } from '../lib/payroll';
import { getLebanonPack, lbpRateProblem, loadLebanonMinimumWage, type LebanonPack } from '../lib/rule-pack';
import { FormDialog } from './FormDialog';
import { FormProblem } from './FormProblem';
import { problemIn, type Problem } from '../lib/form-problem';
import { useLocale } from './LocaleProvider';

type Notify = (text: string, ok: boolean) => void;

/**
 * The company's minimum monthly wage: payroll runs flag a line whose basic pay is below it, and never
 * refuse one. A value loaded from the Lebanese rules is marked "Not reviewed" until someone accepts it.
 */
export function MinimumWagePanel({ token, entityId, notify, canManage, onChanged }: {
  token: string | null; entityId: string; notify: Notify; canManage: boolean; onChanged?: () => Promise<void> | void;
}) {
  const { t } = useLocale();
  const [settings, setSettings] = useState<PayrollSettings | null>(null);
  const [form, setForm] = useState<string | null>(null);
  const [problem, setProblem] = useState<Problem | string>('');
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try { setSettings(await loadPayrollSettings(token, entityId)); } catch (e) { setProblem(errorText(e, t, t('mw.err.load'))); }
  }, [token, entityId, t]);
  useEffect(() => { void load(); }, [load]);

  async function save(value: string | null, done: string) {
    setBusy(true);
    setProblem('');
    try {
      setSettings(await savePayrollSettings(token, entityId, value));
      setForm(null);
      notify(done, true);
      await onChanged?.();
    } catch (e) {
      setProblem(errorText(e, t, t('mw.err.save')));
    } finally {
      setBusy(false);
    }
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    const value = typedMinimumWage(form ?? '');
    if (value === undefined) { setProblem(problemIn('amount', t('mw.problem'))); return; }
    void save(value, t('mw.saved'));
  }

  const minimum = settings?.minimumMonthlyWage ?? null;
  return (
    <section className="panel" aria-labelledby="mw-title">
      <div className="panel-head">
        <h2 id="mw-title">{t('mw.title')}</h2>
        {canManage && settings && form === null && (
          <button className="button secondary" type="button" onClick={() => { setForm(minimum ?? ''); setProblem(''); }}>
            {minimum === null ? t('mw.set') : t('mw.change')}
          </button>
        )}
      </div>
      <p className="muted">{t('mw.intro')}</p>
      <FormProblem problem={problem} form="mw" className="error" />
      {form !== null && (
        <FormDialog title={minimum === null ? t('mw.set') : t('mw.title')} onClose={() => { setForm(null); setProblem(''); }}>
          <form className="form" onSubmit={submit} noValidate>
            <div className="field">
              <label htmlFor="mw-amount">{t('mw.amount')}</label>
              <input id="mw-amount" inputMode="decimal" value={form} onChange={(e) => setForm(e.target.value)} aria-describedby="mw-amount-hint" />
              <span className="muted" id="mw-amount-hint">{t('mw.emptyHint')}</span>
            </div>
            <div className="actions">
              <button className="button" type="submit" disabled={busy}>{t('mw.save')}</button>
              <button className="button secondary" type="button" onClick={() => { setForm(null); setProblem(''); }}>{t('p4.cancel')}</button>
            </div>
          </form>
        </FormDialog>
      )}
      {settings && (
        minimum === null ? <p className="state tone-neutral">{t('mw.none')}</p> : (
          <p>
            <strong>{formatAmount(minimum)}</strong> {t('mw.perMonth')}
            {settings.source && <> <span className="tag tone-warning" title={settings.source}>{t('lp.notReviewed')}</span></>}
            {settings.source && canManage && (
              <> <button className="button secondary small" type="button" disabled={busy} title={settings.source}
                onClick={() => void save(minimum, t('mw.accepted'))}>{t('lp.accept')}</button></>
            )}
          </p>
        )
      )}
      {canManage && settings && minimum === null && <LebanonMinimumWage token={token} entityId={entityId} onLoaded={load} />}
    </section>
  );
}

/** Sets the minimum wage from the Lebanese rules (public sources, not reviewed), at the LBP rate the company types. */
function LebanonMinimumWage({ token, entityId, onLoaded }: { token: string | null; entityId: string; onLoaded: () => Promise<void> }) {
  const { t } = useLocale();
  const [pack, setPack] = useState<LebanonPack | null>(null);
  const [rate, setRate] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<Problem | string>('');

  async function open() {
    if (pack) return;
    try { setPack(await getLebanonPack(token, entityId)); } catch (e) { setError(errorText(e, t, t('lp.err.load'))); }
  }

  const needsRate = pack !== null && pack.companyCurrency !== 'LBP';
  async function load(event: FormEvent) {
    event.preventDefault();
    if (needsRate && lbpRateProblem(rate)) { setError(problemIn('lbp-rate', t('lp.rateProblem'))); return; }
    setBusy(true);
    setError('');
    try {
      await loadLebanonMinimumWage(token, entityId, needsRate ? rate.trim() : null);
      await onLoaded();
    } catch (e) {
      setError(errorText(e, t, t('lp.err.save')));
    } finally {
      setBusy(false);
    }
  }

  const rule = pack?.minimumWage;
  return (
    <details className="no-print" onToggle={(e) => { if (e.currentTarget.open) void open(); }}>
      <summary>{t('mw.lebanon.title')}</summary>
      <p className="note" role="note">{t('mw.lebanon.unreviewed')}</p>
      <FormProblem problem={error} form="mw" className="error" />
      {!pack && !error && <p className="muted">{t('lp.loading')}</p>}
      {pack && !rule && <p className="muted">{t('mw.lebanon.unavailable')}</p>}
      {rule && (
        <form className="form" noValidate onSubmit={load}>
          <p className="full-line">{t('mw.lebanon.rule', { amount: formatAmount(rule.amount), from: rule.effectiveFrom })} <span className="muted">({rule.reference})</span></p>
          {needsRate ? (
            <div className="field">
              <label htmlFor="mw-lbp-rate">{t('lp.rate', { currency: pack!.companyCurrency })}</label>
              <input id="mw-lbp-rate" inputMode="decimal" value={rate} onChange={(e) => setRate(e.target.value)} aria-describedby="mw-lbp-note" />
              <span className="muted" id="mw-lbp-note">{t('lp.rateNote')}</span>
            </div>
          ) : <p className="muted full-line">{t('lp.inLbp')}</p>}
          <div className="actions">
            <button className="button" type="submit" disabled={busy}>
              <Download size={16} aria-hidden="true" /> {busy ? t('lp.loadingButton') : t('mw.lebanon.load')}
            </button>
          </div>
        </form>
      )}
    </details>
  );
}
