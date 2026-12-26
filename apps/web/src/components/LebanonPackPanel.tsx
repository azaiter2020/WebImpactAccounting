'use client';

import { Download } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { errorText } from '../lib/api-error';
import { localToday } from '../lib/periods';
import { getLebanonPack, lbpRateProblem, loadLebanonPayrollItems, loadLebanonTaxCodes, type LebanonPack } from '../lib/rule-pack';
import { useLocale } from './LocaleProvider';

type Props = { token: string | null; entityId: string; part: 'taxCodes' | 'payrollItems'; onLoaded: () => Promise<void> | void };

/**
 * Loads the Lebanese tax codes or payroll items from public sources into the company. Folded until
 * opened; says plainly that no CPA has reviewed them, and never picks an exchange rate (PD-005).
 */
export function LebanonPackPanel({ token, entityId, part, onLoaded }: Props) {
  const { t, locale } = useLocale();
  const [pack, setPack] = useState<LebanonPack | null>(null);
  const [from, setFrom] = useState(localToday(new Date()));
  const [rate, setRate] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [done, setDone] = useState('');

  async function open() {
    if (pack) return;
    try { setPack(await getLebanonPack(token, entityId)); } catch (e) { setError(errorText(e, t, t('lp.err.load'))); }
  }

  const needsRate = part === 'payrollItems' && pack !== null && pack.companyCurrency !== 'LBP';

  async function load(event: FormEvent) {
    event.preventDefault();
    if (needsRate && lbpRateProblem(rate)) { setError(t('lp.rateProblem')); return; }
    setBusy(true);
    setError('');
    setDone('');
    try {
      const result = part === 'taxCodes'
        ? await loadLebanonTaxCodes(token, entityId, from)
        : await loadLebanonPayrollItems(token, entityId, needsRate ? rate.trim() : null);
      setDone(t('lp.done', { created: String(result.created.length), skipped: String(result.skipped.length) }));
      setPack(await getLebanonPack(token, entityId));
      await onLoaded();
    } catch (e) {
      setError(errorText(e, t, t('lp.err.save')));
    } finally {
      setBusy(false);
    }
  }

  const rows = pack ? (part === 'taxCodes'
    ? pack.taxCodes.map((c) => ({ code: c.code, name: locale === 'ar' ? c.nameAr : c.nameEn, note: undefined as string | undefined, reference: c.reference, present: c.present }))
    : pack.payrollItems.map((i) => ({ code: i.code, name: locale === 'ar' ? i.nameAr : i.name, note: locale === 'ar' ? i.noteAr : i.note, reference: i.reference, present: i.present }))) : [];

  return (
    <details className="panel no-print" onToggle={(e) => { if (e.currentTarget.open) void open(); }}>
      <summary><strong>{t(part === 'taxCodes' ? 'lp.titleTax' : 'lp.titlePayroll')}</strong></summary>
      <p className="note" role="note">{t('lp.unreviewed')}</p>
      {error && <p className="error" role="alert">{error}</p>}
      {done && <p className="success" role="status">{done}</p>}
      {!pack && !error && <p className="muted">{t('lp.loading')}</p>}
      {pack && (
        <>
          <div className="table-wrap">
            <table>
              <thead><tr><th>{t('lp.col.code')}</th><th>{t('lp.col.name')}</th><th>{t('lp.col.source')}</th><th>{t('lp.col.state')}</th></tr></thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.code}>
                    <td><span className="account-code">{r.code}</span></td>
                    <td>{r.name}{r.note && <span className="note" style={{ display: 'block' }}>{r.note}</span>}</td>
                    <td className="muted">{r.reference}</td>
                    <td>{r.present ? <span className="tag">{t('lp.present')}</span> : t('lp.toAdd')}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <form className="form" noValidate onSubmit={load}>
            {part === 'taxCodes' && (
              <div className="field">
                <label htmlFor="lp-from">{t('lp.from')}</label>
                <input id="lp-from" type="date" required value={from} onChange={(e) => setFrom(e.target.value)} />
              </div>
            )}
            {part === 'payrollItems' && (needsRate ? (
              <div className="field">
                <label htmlFor="lp-rate">{t('lp.rate', { currency: pack.companyCurrency })}</label>
                <input id="lp-rate" type="number" min="0" step="any" inputMode="decimal" value={rate} onChange={(e) => setRate(e.target.value)} />
                <span className="note">{t('lp.rateNote')}</span>
              </div>
            ) : <p className="muted full-line">{t('lp.inLbp')}</p>)}
            <p className="muted full-line">{t('lp.after', { doc: pack.document })}</p>
            <div className="actions">
              <button className="button" type="submit" disabled={busy || rows.every((r) => r.present)}>
                <Download size={16} aria-hidden="true" /> {busy ? t('lp.loadingButton') : t('lp.load')}
              </button>
            </div>
          </form>
        </>
      )}
    </details>
  );
}
