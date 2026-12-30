'use client';

import { Download } from 'lucide-react';
import { useEffect, useState, type FormEvent } from 'react';
import { errorText } from '../lib/api-error';
import { localToday } from '../lib/periods';
import { getLebanonPack, lbpRateProblem, loadLebanonAnnualLeave, loadLebanonPayrollItems, loadLebanonTaxCodes, indemnityFor, noticeFor, sickLeaveFor, type LebanonPack } from '../lib/rule-pack';
import { formatAmount } from '../lib/amounts';
import { FormProblem } from './FormProblem';
import { problemIn, type Problem } from '../lib/form-problem';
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
  const [error, setError] = useState<Problem | string>('');
  const [done, setDone] = useState('');

  async function open() {
    if (pack) return;
    try { setPack(await getLebanonPack(token, entityId)); } catch (e) { setError(errorText(e, t, t('lp.err.load'))); }
  }

  const needsRate = part === 'payrollItems' && pack !== null && pack.companyCurrency !== 'LBP';

  async function load(event: FormEvent) {
    event.preventDefault();
    if (needsRate && lbpRateProblem(rate)) { setError(problemIn('rate', t('lp.rateProblem'))); return; }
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
      <FormProblem problem={error} form="lp" className="error" />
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

/**
 * Gives the Lebanese labour-law annual leave (15 days after 12 months' service) to active employees
 * with no entitlement. Employees with their own entitlement keep it; newer ones are listed, not guessed.
 */
export function LebanonLeavePanel({ token, entityId, onLoaded }: Omit<Props, 'part'>) {
  const { t } = useLocale();
  const [pack, setPack] = useState<LebanonPack | null>(null);
  const [asOf, setAsOf] = useState(localToday(new Date()));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [done, setDone] = useState<string[]>([]);

  async function open() {
    if (pack) return;
    try { setPack(await getLebanonPack(token, entityId)); } catch (e) { setError(errorText(e, t, t('lp.err.load'))); }
  }

  async function load(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError('');
    setDone([]);
    try {
      const result = await loadLebanonAnnualLeave(token, entityId, asOf);
      const list = (numbers: string[]) => (numbers.length ? numbers.join(', ') : t('lp.leave.none'));
      setDone([
        t('lp.leave.set', { list: list(result.set) }),
        t('lp.leave.kept', { list: list(result.kept) }),
        t('lp.leave.tooNew', { list: list(result.tooNew) }),
      ]);
      await onLoaded();
    } catch (e) {
      setError(errorText(e, t, t('lp.err.save')));
    } finally {
      setBusy(false);
    }
  }

  const rule = pack?.annualLeave;
  return (
    <details className="panel no-print" onToggle={(e) => { if (e.currentTarget.open) void open(); }}>
      <summary><strong>{t('lp.titleLeave')}</strong></summary>
      <p className="note" role="note">{t('lp.unreviewedLeave')}</p>
      {error && <p className="error" role="alert">{error}</p>}
      {done.length > 0 && <div className="success" role="status">{done.map((line) => <p key={line}>{line}</p>)}</div>}
      {!pack && !error && <p className="muted">{t('lp.loading')}</p>}
      {pack && !rule && <p className="muted">{t('lp.leave.unavailable')}</p>}
      {rule && (
        <form className="form" noValidate onSubmit={load}>
          <p className="full-line">{t('lp.leave.rule', { days: String(Number(rule.days)), months: String(rule.minimumServiceMonths) })} <span className="muted">({rule.reference})</span></p>
          <p className="muted full-line">{t('lp.leave.how')}</p>
          <div className="field">
            <label htmlFor="lp-leave-as-of">{t('lp.leave.asOf', { months: String(rule.minimumServiceMonths) })}</label>
            <input id="lp-leave-as-of" type="date" required value={asOf} onChange={(e) => setAsOf(e.target.value)} />
          </div>
          <div className="actions">
            <button className="button" type="submit" disabled={busy}>
              <Download size={16} aria-hidden="true" /> {busy ? t('lp.loadingButton') : t('lp.leave.load')}
            </button>
          </div>
        </form>
      )}
    </details>
  );
}

/**
 * The Lebanese notice period for a contract being ended, as guidance: shown only to a company that uses the
 * Lebanese payroll items, from the rule loaded with the pack (public sources, not reviewed). Nothing is checked.
 */
export function LebanonNoticeNote({ token, entityId, startDate, endDate }: { token: string | null; entityId: string; startDate: string; endDate: string }) {
  const { t } = useLocale();
  const [pack, setPack] = useState<LebanonPack | null>(null);
  useEffect(() => {
    let live = true;
    getLebanonPack(token, entityId).then((p) => { if (live) setPack(p); }, () => undefined);
    return () => { live = false; };
  }, [token, entityId]);
  if (!pack?.notice || !pack.payrollItems.some((i) => i.present)) return null;
  const notice = noticeFor(startDate, endDate, pack.notice);
  if (!notice) return null;
  return (
    <p className="note full-line" role="note">
      {t('lp.notice.text', { years: String(notice.years), months: String(notice.months) })} <span className="muted">({pack.notice.reference}; {t('lp.notReviewed')})</span>
    </p>
  );
}

/**
 * The Lebanese sick leave a year for an employee's service on a date, as guidance beside the sick days already
 * taken: shown only to a company that uses the Lebanese payroll items (public sources, not reviewed).
 */
export function LebanonSickLeaveNote({ token, entityId, startDate, onDate, sickTaken }: {
  token: string | null; entityId: string; startDate: string; onDate: string; sickTaken: string | null;
}) {
  const { t } = useLocale();
  const [pack, setPack] = useState<LebanonPack | null>(null);
  useEffect(() => {
    let live = true;
    getLebanonPack(token, entityId).then((p) => { if (live) setPack(p); }, () => undefined);
    return () => { live = false; };
  }, [token, entityId]);
  if (!pack?.sickLeave || !pack.payrollItems.some((i) => i.present)) return null;
  const found = sickLeaveFor(startDate, onDate, pack.sickLeave);
  if (!found) return null;
  return (
    <p className="note full-line" role="note">
      {found.step
        ? t('lp.sick.text', { months: String(found.months), full: found.step.fullPayMonths, half: found.step.halfPayMonths })
        : t('lp.sick.none', { months: String(found.months), from: String(pack.sickLeave.scale[0]?.serviceMonthsFrom ?? '') })}
      {found.step?.disputed && <> {t('lp.sick.disputed')}</>}
      {sickTaken !== null && <> {t('lp.sick.taken', { days: sickTaken })}</>}
      {' '}<span className="muted">({pack.sickLeave.reference}; {t('lp.notReviewed')})</span>
    </p>
  );
}

/**
 * An estimate of the Lebanese end-of-service indemnity for a contract being ended, from the salary on file:
 * shown only to a company that uses the Lebanese payroll items (public sources, not reviewed). Nothing is posted.
 */
export function LebanonIndemnityNote({ token, entityId, startDate, endDate, monthlyWage }: {
  token: string | null; entityId: string; startDate: string; endDate: string; monthlyWage: string;
}) {
  const { t } = useLocale();
  const [pack, setPack] = useState<LebanonPack | null>(null);
  useEffect(() => {
    let live = true;
    getLebanonPack(token, entityId).then((p) => { if (live) setPack(p); }, () => undefined);
    return () => { live = false; };
  }, [token, entityId]);
  if (!pack?.endOfService || !pack.payrollItems.some((i) => i.present)) return null;
  const found = indemnityFor(startDate, endDate, monthlyWage, pack.endOfService);
  if (!found) return null;
  return (
    <p className="note full-line" role="note">
      {t('lp.eos.text', { months: String(found.months), wage: formatAmount(monthlyWage), amount: formatAmount(found.amount) })}
      {found.early && <> {t('lp.eos.early', { percent: String(found.early.percent), amount: formatAmount(found.early.amount) })}</>}
      {' '}{t('lp.eos.nssf')} <span className="muted">({pack.endOfService.reference}; {t('lp.notReviewed')})</span>
    </p>
  );
}

/** The Lebanese maternity leave, as guidance when it is recorded: only for a company using the Lebanese payroll items. */
export function LebanonMaternityNote({ token, entityId }: { token: string | null; entityId: string }) {
  const { t } = useLocale();
  const [pack, setPack] = useState<LebanonPack | null>(null);
  useEffect(() => {
    let live = true;
    getLebanonPack(token, entityId).then((p) => { if (live) setPack(p); }, () => undefined);
    return () => { live = false; };
  }, [token, entityId]);
  if (!pack?.maternity || !pack.payrollItems.some((i) => i.present)) return null;
  return (
    <p className="note full-line" role="note">
      {t('lp.maternity.text', { weeks: String(pack.maternity.weeks), days: String(pack.maternity.days) })} <span className="muted">({pack.maternity.reference}; {t('lp.notReviewed')})</span>
    </p>
  );
}
