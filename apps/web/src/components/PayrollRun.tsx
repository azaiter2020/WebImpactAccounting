'use client';

import { Calculator, Check, Download, FileText, Printer, Send, Trash2, Undo2, WalletMinimal, X } from 'lucide-react';
import Link from 'next/link';
import { FormEvent, useCallback, useEffect, useState } from 'react';
import { amountString, formatAmount, parseAmount } from '../lib/amounts';
import { errorText } from '../lib/api-error';
import { saveText } from '../lib/audit';
import {
  changeRunLine, createRun, deleteRun, getRun, instalmentRecoveries, lineToPay, payslipsPrintHref, removeRunLine, runActions, runRecovers, runRegisterCsv, runStep, setRecoveries, unpaidLeaveDays,
  type Employee, type RunDetail, type RunLine, type RunStep,
} from '../lib/payroll';
import { listAdvances, type AdvanceSummary } from '../lib/employee-advances';
import { dayCount } from '../lib/employee-leave';
import { today } from '../lib/reconciliation';
import { registerPrintHref } from '../lib/register-print';
import { FormDialog } from './FormDialog';
import { ScreenMessage } from './ScreenMessage';
import { ConfirmButton } from './ConfirmButton';
import { FormProblem } from './FormProblem';
import { problemIn, type Problem } from '../lib/form-problem';
import { useLocale } from './LocaleProvider';
import { useSeries } from './useSeries';
import { useLatest } from '../lib/use-loads';

type Notify = (text: string, ok: boolean) => void;
type Common = { token: string | null; entityId: string; notify: Notify; onChanged: () => Promise<void> };

export type RunStatus = 'DRAFT' | 'SUBMITTED' | 'POSTED';
export const RUN_TONE: Record<string, string> = { DRAFT: 'tone-neutral', SUBMITTED: 'tone-info', POSTED: 'tone-success' };

/** A new run worked out from the employees' salaries and pay items: the number, the date and who is on it. */
export function NewCalculatedRun({ token, entityId, notify, onChanged, employees, onCreated, onClose }: Common & {
  employees: Employee[]; onCreated: (runId: string) => void; onClose: () => void;
}) {
  const [runNumber, setRunNumber] = useState('');
  const [payrollDate, setPayrollDate] = useState(today);
  const [chosen, setChosen] = useState<Set<string>>(() => new Set(employees.map((e) => e.id)));
  const [key] = useState(() => `ui-payroll-${Date.now()}`);
  const [problem, setProblem] = useState<Problem | string>('');
  const [busy, setBusy] = useState(false);
  const { t, locale } = useLocale();
  // The payroll run series: a run left without a number takes its next one.
  const series = useSeries(token, entityId, 'PAYROLL_RUN', true, null, payrollDate);
  const onDate = employees.filter((e) => e.contract_start_date <= payrollDate && (!e.contract_end_date || e.contract_end_date >= `${payrollDate.slice(0, 8)}01`));

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!runNumber.trim() && !series) { setProblem(problemIn('number', t('pay.run.problem.number'))); return; }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(payrollDate)) { setProblem(problemIn('date', t('pay.run.problem.date'))); return; }
    const ids = onDate.filter((e) => chosen.has(e.id)).map((e) => e.id);
    if (ids.length === 0) { setProblem(t('pay.run.problem.noLines')); return; }
    setProblem('');
    setBusy(true);
    try {
      const all = ids.length === onDate.length;
      const run = await createRun(token, entityId, { runNumber: runNumber.trim(), payrollDate, idempotencyKey: key, ...(all ? {} : { employeeIds: ids }) });
      notify(t('pr.created', { number: run.run_number }), true);
      await onChanged();
      onCreated(run.id);
    } catch (e) {
      setProblem(errorText(e, t, t('pr.createFailed')));
    } finally {
      setBusy(false);
    }
  }

  return (
    <FormDialog title={t('pay.run.new')} onClose={onClose}>
      <form className="form" onSubmit={(e) => void save(e)} noValidate>
        <div className="field"><label htmlFor="crun-number">{t('pay.run.number')}</label><input id="crun-number" maxLength={100} value={runNumber} onChange={(e) => setRunNumber(e.target.value)} autoFocus
          placeholder={series?.next} aria-describedby={series ? 'crun-number-hint' : undefined} />
          {series && <span className="muted" id="crun-number-hint">{t('dseries.leaveEmpty', { next: series.next })}</span>}</div>
        <div className="field"><label htmlFor="crun-date">{t('pay.run.date')}</label><input id="crun-date" type="date" value={payrollDate} onChange={(e) => setPayrollDate(e.target.value)} /></div>
        <fieldset className="full-line checkbox-list">
          <legend>{t('pr.whoIsPaid', { count: onDate.filter((e) => chosen.has(e.id)).length })}</legend>
          {onDate.length === 0 && <p className="muted">{t('pr.nobodyOnDate')}</p>}
          {onDate.map((e) => (
            <label key={e.id} className="checkbox">
              <input type="checkbox" checked={chosen.has(e.id)} onChange={(ev) => setChosen((s) => {
                const next = new Set(s);
                if (ev.target.checked) next.add(e.id); else next.delete(e.id);
                return next;
              })} />
              <span><span className="account-code">{e.employee_number}</span> {(locale === 'ar' && e.name_ar) || `${e.first_name} ${e.last_name}`} · {formatAmount(e.gross_salary)}</span>
            </label>
          ))}
        </fieldset>
        <p className="muted full-line">{t('pr.calculatedIntro')}</p>
        <FormProblem problem={problem} form="crun" />
        <div className="actions">
          <button className="button" type="submit" disabled={busy}><Calculator size={16} aria-hidden="true" /> {t('pr.workOut')}</button>
          <button className="button secondary" type="button" onClick={onClose}>{t('p4.cancel')}</button>
        </div>
      </form>
    </FormDialog>
  );
}

/** One employee's line on a draft: amounts typed for pay items, or the three amounts of a typed-in line. */
function LineEditor({ token, entityId, runId, line, onSaved, onClose, notify }: {
  token: string | null; entityId: string; runId: string; line: RunLine; onSaved: (run: RunDetail) => void; onClose: () => void; notify: Notify;
}) {
  const { t, locale } = useLocale();
  const items = line.items.filter((i) => i.elementId);
  const [typed, setTyped] = useState<Record<string, string>>(() =>
    Object.fromEntries(items.map((i) => [i.elementId!, line.overrides[i.elementId!] !== undefined ? String(Number(line.overrides[i.elementId!])) : ''])));
  const hourly = items.filter((i) => i.calculation === 'HOURLY');
  const [hours, setHours] = useState<Record<string, string>>(() =>
    Object.fromEntries(hourly.map((i) => [i.elementId!, line.hours?.[i.elementId!] !== undefined ? String(Number(line.hours[i.elementId!])) : ''])));
  const [manual, setManual] = useState(() => ({
    grossPay: String(Number(line.grossPay)), employeeDeductions: String(Number(line.employeeDeductions)), employerContributions: String(Number(line.employerContributions)),
  }));
  const [problem, setProblem] = useState<Problem | string>('');
  const [busy, setBusy] = useState(false);

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setProblem('');
    try {
      const body = line.calculated
        ? {
          overrides: items.map((i) => ({ elementId: i.elementId!, amount: typed[i.elementId!]?.trim() ? typed[i.elementId!]!.trim() : null })),
          hours: hourly.map((i) => ({ elementId: i.elementId!, hours: hours[i.elementId!]?.trim() ? hours[i.elementId!]!.trim() : null })),
        }
        : manual;
      const run = await changeRunLine(token, entityId, runId, line.employeeId, body);
      notify(t('pr.lineSaved', { number: line.employeeNumber }), true);
      onSaved(run);
      onClose();
    } catch (e) {
      setProblem(errorText(e, t, t('pr.lineFailed')));
    } finally {
      setBusy(false);
    }
  }

  return (
    <FormDialog title={t('pr.changeLine', { number: line.employeeNumber })} onClose={onClose}>
      <form className="form" onSubmit={(e) => void save(e)} noValidate aria-label={t('pr.changeLine', { number: line.employeeNumber })}>
        {line.calculated ? (
          <>
            {hourly.length > 0 && <p className="muted full-line">{t('pr.hoursIntro')}</p>}
            {hourly.map((i) => (
              <div className="field" key={`h-${i.elementId}`}>
                <label htmlFor={`hr-${i.elementId}`}>{t('pr.hoursOf', { item: (locale === 'ar' && i.nameAr) || i.name })}</label>
                <input id={`hr-${i.elementId}`} type="number" min="0" max="744" step="0.25" inputMode="decimal" placeholder="0"
                  value={hours[i.elementId!] ?? ''} onChange={(e) => setHours((s) => ({ ...s, [i.elementId!]: e.target.value }))} />
              </div>
            ))}
            <p className="muted full-line">{t('pr.overrideIntro')}</p>
            {items.map((i) => (
              <div className="field" key={i.elementId}>
                <label htmlFor={`ov-${i.elementId}`}>{(locale === 'ar' && i.nameAr) || i.name}</label>
                <input id={`ov-${i.elementId}`} type="number" min="0" step="0.01" inputMode="decimal" placeholder={formatAmount(i.amount)}
                  value={typed[i.elementId!] ?? ''} onChange={(e) => setTyped((s) => ({ ...s, [i.elementId!]: e.target.value }))} />
              </div>
            ))}
          </>
        ) : (
          (['grossPay', 'employeeDeductions', 'employerContributions'] as const).map((field) => (
            <div className="field" key={field}>
              <label htmlFor={`ml-${field}`}>{t(field === 'grossPay' ? 'pay.run.gross' : field === 'employeeDeductions' ? 'pay.run.deductions' : 'pay.run.contributions')}</label>
              <input id={`ml-${field}`} type="number" min="0" step="0.01" inputMode="decimal" value={manual[field]} onChange={(e) => setManual((m) => ({ ...m, [field]: e.target.value }))} />
            </div>
          ))
        )}
        <FormProblem problem={problem} form="ml" />
        <div className="actions">
          <button className="button" type="submit" disabled={busy}>{t('pr.saveLine')}</button>
          <button className="button secondary" type="button" onClick={onClose}>{t('p4.cancel')}</button>
        </div>
      </form>
    </FormDialog>
  );
}

/**
 * Taking employees' open advances out of their net pay on a draft run: each open advance of an
 * employee on the run, with how much of it to recover (blank or zero: none).
 */
function RecoveryEditor({ token, entityId, run, onSaved, onClose, notify }: {
  token: string | null; entityId: string; run: RunDetail; onSaved: (run: RunDetail) => void; onClose: () => void; notify: Notify;
}) {
  const { t, locale } = useLocale();
  const [open, setOpen] = useState<AdvanceSummary[] | null>(null);
  const [typed, setTyped] = useState<Record<string, string>>(() => Object.fromEntries(run.lines.flatMap((l) =>
    (l.advanceRecoveries ?? []).map((x) => [x.advanceId, amountString(parseAmount(x.amount) ?? BigInt(0))]))));
  const [problem, setProblem] = useState<Problem | string>('');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let current = true;
    const onRun = new Set(run.lines.map((l) => l.employeeId));
    listAdvances(token ?? '', entityId, { open: true }).then(
      (list) => { if (current) setOpen(list.filter((a) => onRun.has(a.employeeId))); },
      (e: unknown) => { if (current) setProblem(errorText(e, t, t('pr.rec.loadFailed'))); },
    );
    return () => { current = false; };
  }, [token, entityId, run.lines, t]);

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!open) return;
    const recoveries = [];
    for (const a of open) {
      const text = (typed[a.id] ?? '').trim();
      if (!text) continue;
      const amount = parseAmount(text);
      if (amount === null || amount < BigInt(0)) { setProblem(problemIn(a.id, t('pr.rec.badAmount', { number: a.number }))); return; }
      if (amount > (parseAmount(a.open) ?? BigInt(0))) { setProblem(problemIn(a.id, t('pr.rec.overOpen', { number: a.number, open: formatAmount(a.open) }))); return; }
      if (amount > BigInt(0)) recoveries.push({ employeeId: a.employeeId, advanceId: a.id, amount: text });
    }
    setBusy(true);
    setProblem('');
    try {
      const next = await setRecoveries(token, entityId, run.id, recoveries);
      notify(t('pr.rec.saved'), true);
      onSaved(next);
      onClose();
    } catch (e) {
      setProblem(errorText(e, t, t('pr.rec.failed')));
    } finally {
      setBusy(false);
    }
  }

  function fillInstalments() {
    if (!open) return;
    const proposed = instalmentRecoveries(open, run.lines);
    const count = Object.keys(proposed).length;
    if (count === 0) { setNote(t('pr.rec.noInstalments')); return; }
    setTyped((s) => ({ ...s, ...proposed }));
    setNote(t('pr.rec.filled', { count: String(count) }));
  }

  const lineOf = (employeeId: string) => run.lines.find((l) => l.employeeId === employeeId);
  const anyInstalment = (open ?? []).some((a) => a.instalment);
  return (
    <FormDialog title={t('pr.rec.title')} onClose={onClose}>
      <form className="form" onSubmit={(e) => void save(e)} noValidate aria-label={t('pr.rec.title')}>
        <p className="muted full-line">{t('pr.rec.intro')}</p>
        {!open && !problem && <p className="muted full-line" role="status">{t('pr.loading')}</p>}
        {open && open.length === 0 && <p className="muted full-line">{t('pr.rec.none')}</p>}
        {open && open.length > 0 && (
          <div className="table-wrap full-line">
            <table className="journal-lines">
              <thead><tr><th>{t('pay.emp.name')}</th><th>{t('pr.rec.advance')}</th><th className="number">{t('pr.rec.open')}</th>{anyInstalment && <th className="number">{t('pr.rec.instalment')}</th>}<th className="number">{t('pay.run.net')}</th><th className="number">{t('pr.rec.amount')}</th></tr></thead>
              <tbody>
                {open.map((a) => {
                  const line = lineOf(a.employeeId);
                  return (
                    <tr key={a.id}>
                      <td>{line ? ((locale === 'ar' && line.nameAr) || `${line.firstName} ${line.lastName}`) : a.employeeName}</td>
                      <td><span className="account-code">{a.number}</span> {a.description}</td>
                      <td className="number">{formatAmount(a.open)}</td>
                      {anyInstalment && <td className="number">{a.instalment ? formatAmount(a.instalment) : ''}</td>}
                      <td className="number">{line ? formatAmount(line.netPay) : ''}</td>
                      <td><input id={`rec-${a.id}`} aria-label={t('pr.rec.amountFor', { number: a.number })} className="number" inputMode="decimal" value={typed[a.id] ?? ''}
                        onChange={(e) => setTyped((s) => ({ ...s, [a.id]: e.target.value }))} /></td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
        {note && <p className="muted full-line" role="status">{note}</p>}
        <FormProblem problem={problem} form="rec" />
        <div className="actions">
          <button className="button" type="submit" disabled={busy || !open}>{t('pr.rec.save')}</button>
          {anyInstalment && <button className="button secondary" type="button" disabled={busy} onClick={fillInstalments}>{t('pr.rec.fill')}</button>}
          <button className="button secondary" type="button" onClick={onClose}>{t('p4.cancel')}</button>
        </div>
      </form>
    </FormDialog>
  );
}

/** One run: its lines, changing a draft, submitting, approving or sending back, and the register. */
export function RunView({ token, entityId, notify, onChanged, runId, employees, userId, canRun, canApprove, canPay, onPay, onClose }: Common & {
  runId: string; employees: Employee[]; userId: string | null; canRun: boolean; canApprove: boolean; canPay: boolean;
  onPay: (runId: string) => void; onClose: () => void;
}) {
  const [run, setRun] = useState<RunDetail | null>(null);
  const [error, setError] = useState('');
  const [editing, setEditing] = useState<string | null>(null);
  const [returning, setReturning] = useState(false);
  const [reason, setReason] = useState('');
  const [adding, setAdding] = useState('');
  const [recovering, setRecovering] = useState(false);
  const [busy, setBusy] = useState(false);
  const { t, locale } = useLocale();

  const begin = useLatest();
  const load = useCallback(async () => {
    const latest = begin();
    try {
      const found = await getRun(token, entityId, runId);
      if (!latest()) return;
      setRun(found);
      setError('');
    } catch (e) {
      if (latest()) setError(errorText(e, t, t('pr.loadFailed')));
    }
  }, [token, entityId, runId, t, begin]);
  useEffect(() => { void load(); }, [load]);

  async function act(work: () => Promise<RunDetail | null>, done: string) {
    setBusy(true);
    setError('');
    try {
      const next = await work();
      if (next) setRun(next);
      notify(done, true);
      await onChanged();
      return true;
    } catch (e) {
      setError(errorText(e, t, t('pr.stepFailed')));
      return false;
    } finally {
      setBusy(false);
    }
  }
  const step = (name: RunStep, done: string, body: Record<string, unknown> = {}) => act(() => runStep(token, entityId, runId, name, body), done);

  if (!run) {
    return (
      <section className="panel" aria-busy={!error}>
        {error ? <p className="error" role="alert">{error}</p> : <p className="muted" role="status">{t('pr.loading')}</p>}
      </section>
    );
  }

  const may = runActions(run, userId, { run: canRun, approve: canApprove, pay: canPay });
  const name = (l: RunLine) => (locale === 'ar' && l.nameAr) || `${l.firstName} ${l.lastName}`;
  const notOnRun = employees.filter((e) => e.employment_status === 'ACTIVE' && !run.lines.some((l) => l.employeeId === e.id));
  const recovers = runRecovers(run);
  const register = () => saveText(`payroll-${run.run_number}.csv`, runRegisterCsv(run, {
    number: t('pay.emp.number'), name: t('pay.emp.name'), gross: t('pay.run.gross'), deductions: t('pay.run.deductions'),
    contributions: t('pay.run.contributions'), net: t('pay.run.net'), total: t('pay.run.total'),
  }, locale === 'ar'));

  return (
    <section className="panel run-view" aria-label={t('pr.runTitle', { number: run.run_number })}>
      <div className="panel-head">
        <h2>{t('pr.runTitle', { number: run.run_number })} <span className={`state ${RUN_TONE[run.status] ?? 'tone-neutral'}`}>{t(`pr.status.${run.status as RunStatus}`)}</span></h2>
        <button className="button secondary" type="button" onClick={onClose}><X size={16} aria-hidden="true" /> {t('pr.close')}</button>
      </div>
      <dl className="facts">
        <dt>{t('pay.run.date')}</dt><dd>{run.payroll_date}</dd>
        <dt>{t('pay.run.people')}</dt><dd>{run.employee_count}</dd>
        {run.journal_number && (<><dt>{t('cash.col.journal')}</dt><dd>{run.journal_number}</dd></>)}
        {recovers && (<><dt>{t('pr.rec.total')}</dt><dd>{formatAmount(run.advance_recovery_total ?? '0')} · {t('pr.rec.toPay', { amount: formatAmount(run.net_to_pay ?? run.net_total) })}</dd></>)}
        {run.paid_date && (<><dt>{t('pay.run.payment')}</dt><dd>{t('pay.run.paidOn', { date: run.paid_date })}</dd></>)}
        {run.created_by_name && (<><dt>{t('regprint.preparedBy')}</dt><dd><bdi>{run.created_by_name}</bdi></dd></>)}
        {run.submitted_by_name && (<><dt>{t('regprint.submittedBy')}</dt><dd><bdi>{run.submitted_by_name}</bdi></dd></>)}
        {run.approved_by_name && (<><dt>{t('regprint.approvedBy')}</dt><dd><bdi>{run.approved_by_name}</bdi></dd></>)}
      </dl>
      {run.status === 'DRAFT' && run.returned_reason && <p className="state tone-warning">{t('pr.returnedBecause', { reason: run.returned_reason })}</p>}
      {may.approveOwn && <p className="muted">{t('pr.ownRun')}</p>}
      {run.status === 'SUBMITTED' && !canApprove && <p className="muted">{t('pr.waitingApproval')}</p>}
      <ScreenMessage text={error} />

      <div className="actions">
        {may.edit && run.lines.some((l) => l.calculated) && (
          <button className="button secondary" type="button" disabled={busy} onClick={() => void step('recalculate', t('pr.recalculated'))}>
            <Calculator size={16} aria-hidden="true" /> {t('pr.recalculate')}
          </button>
        )}
        {may.submit && (
          <button className="button" type="button" disabled={busy} onClick={() => void step('submit', t('pr.submitted', { number: run.run_number }))}>
            <Send size={16} aria-hidden="true" className="flip-rtl" /> {t('pr.submit')}
          </button>
        )}
        {may.approve && (
          <button className="button" type="button" disabled={busy} onClick={() => void step('approve', t('pr.approved', { number: run.run_number }))}>
            <Check size={16} aria-hidden="true" /> {t('pr.approve')}
          </button>
        )}
        {may.sendBack && !returning && (
          <button className="button secondary" type="button" disabled={busy} onClick={() => setReturning(true)}>
            <Undo2 size={16} aria-hidden="true" /> {t('pr.sendBack')}
          </button>
        )}
        {may.edit && !recovering && (
          <button className="button secondary" type="button" disabled={busy} onClick={() => setRecovering(true)}>
            <WalletMinimal size={16} aria-hidden="true" /> {t('pr.rec.button')}
          </button>
        )}
        {may.pay && <button className="button secondary" type="button" onClick={() => onPay(run.id)}>{t('pay.pay.button')}</button>}
        <button className="button secondary" type="button" onClick={register}><Download size={16} aria-hidden="true" /> {t('pr.register')}</button>
        <Link className="button secondary" href={registerPrintHref(run.id)}><Printer size={16} aria-hidden="true" /> {t('pr.registerPrint')}</Link>
        {run.lines.length > 0 && <Link className="button secondary" href={payslipsPrintHref(run.id)}><FileText size={16} aria-hidden="true" /> {t('pr.allPayslips')}</Link>}
        {may.remove && (
          <button className="button danger" type="button" disabled={busy} onClick={() => {
            if (!globalThis.confirm(t('pr.deleteConfirm', { number: run.run_number }))) return;
            void act(async () => { await deleteRun(token, entityId, run.id); return null; }, t('pr.deleted', { number: run.run_number })).then((ok) => { if (ok) onClose(); });
          }}>
            <Trash2 size={16} aria-hidden="true" /> {t('pr.delete')}
          </button>
        )}
      </div>

      {returning && (
        <form className="form" noValidate onSubmit={(e) => {
          e.preventDefault();
          if (!reason.trim()) { setError(t('pr.reasonNeeded')); return; }
          void step('return', t('pr.returned', { number: run.run_number }), { reason: reason.trim() }).then((ok) => { if (ok) { setReturning(false); setReason(''); } });
        }}>
          <div className="field full-line"><label htmlFor="run-return-reason">{t('pr.reason')}</label><input id="run-return-reason" maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} autoFocus /></div>
          <div className="actions">
            <button className="button" type="submit" disabled={busy}>{t('pr.sendBack')}</button>
            <button className="button secondary" type="button" onClick={() => setReturning(false)}>{t('p4.cancel')}</button>
          </div>
        </form>
      )}

      {run.lines.some((l) => l.belowMinimumWage) && (
        <div className="warning-text" role="note" aria-label={t('pr.minWage.title')}>
          <p><strong>{t('pr.minWage.title')}</strong> {t('pr.minWage.intro')}</p>
          <ul>
            {run.lines.filter((l) => l.belowMinimumWage).map((l) => (
              <li key={l.employeeId}>
                <span className="account-code">{l.employeeNumber}</span> {name(l)}: {t('pr.minWage.item', { minimum: formatAmount(l.belowMinimumWage!) })}
              </li>
            ))}
          </ul>
        </div>
      )}

      {run.lines.some((l) => unpaidLeaveDays(l) > 0) && (
        <div className="warning-text" role="note" aria-label={t('pr.unpaid.title')}>
          <p><strong>{t('pr.unpaid.title')}</strong> {run.status === 'DRAFT' ? t('pr.unpaid.intro') : t('pr.unpaid.introDone')}</p>
          <ul>
            {run.lines.filter((l) => unpaidLeaveDays(l) > 0).flatMap((l) => (l.unpaidLeave ?? []).map((u) => (
              <li key={u.id}>
                <span className="account-code">{l.employeeNumber}</span> {name(l)}: {t('pr.unpaid.item', { days: dayCount(u.days), from: u.startDate, to: u.endDate })}
              </li>
            )))}
          </ul>
        </div>
      )}

      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              <th>{t('pay.emp.number')}</th><th>{t('pay.emp.name')}</th><th className="number">{t('pay.run.gross')}</th>
              <th className="number">{t('pay.run.deductions')}</th><th className="number">{t('pay.run.contributions')}</th>
              <th className="number">{t('pay.run.net')}</th>
              {recovers && <><th className="number">{t('pr.rec.column')}</th><th className="number">{t('slip.toPay')}</th></>}
              <th><span className="visually-hidden">{t('pr.lineActions')}</span></th>
            </tr>
          </thead>
          <tbody>
            {run.lines.map((l) => (
              <tr key={l.employeeId}>
                <td><span className="account-code">{l.employeeNumber}</span></td>
                <td>{name(l)}{!l.calculated && <span className="muted"> · {t('pr.typedIn')}</span>}{Object.keys(l.overrides).length > 0 && <span className="muted"> · {t('pr.hasTyped')}</span>}{unpaidLeaveDays(l) > 0 && <span className="muted"> · {t('pr.unpaid.mark', { days: dayCount(unpaidLeaveDays(l)) })}</span>}{l.belowMinimumWage && <> <span className="tag tone-warning">{t('pr.minWage.mark')}</span></>}</td>
                <td className="number">{formatAmount(l.grossPay)}</td>
                <td className="number">{formatAmount(l.employeeDeductions)}</td>
                <td className="number">{formatAmount(l.employerContributions)}</td>
                <td className="number"><strong>{formatAmount(l.netPay)}</strong></td>
                {recovers && (
                  <>
                    <td className="number" title={(l.advanceRecoveries ?? []).map((x) => `${x.advanceNumber} ${formatAmount(x.amount)}`).join(', ')}>
                      {(parseAmount(l.advanceRecovery ?? '0') ?? BigInt(0)) > BigInt(0) ? formatAmount(l.advanceRecovery!) : ''}
                    </td>
                    <td className="number">{formatAmount(lineToPay(l))}</td>
                  </>
                )}
                <td className="nowrap row-actions">
                  <Link className="button secondary small" href={`/phase4/payslip?run=${encodeURIComponent(run.id)}&employee=${encodeURIComponent(l.employeeId)}`}>
                    <FileText size={14} aria-hidden="true" /> {t('pr.payslip')}
                  </Link>
                  {may.edit && <button className="button secondary small" type="button" onClick={() => setEditing(editing === l.employeeId ? null : l.employeeId)}>{t('pr.change')}</button>}
                  {may.edit && (
                    <ConfirmButton className="button secondary small" disabled={busy || run.lines.length === 1} label={t('pr.takeOffOne', { name: name(l) })}
                      question={t('pr.takeOffAsk', { name: name(l) })} yes={t('pr.takeOffYes')}
                      onConfirm={() => void act(() => removeRunLine(token, entityId, run.id, l.employeeId), t('pr.takenOff', { number: l.employeeNumber }))}>
                      <Trash2 size={14} aria-hidden="true" />
                    </ConfirmButton>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr>
              <th colSpan={2} scope="row">{t('pay.run.total')}</th>
              <td className="number">{formatAmount(run.gross_total)}</td><td className="number">{formatAmount(run.deduction_total)}</td>
              <td className="number">{formatAmount(run.employer_cost_total)}</td><td className="number"><strong>{formatAmount(run.net_total)}</strong></td>
              {recovers && <><td className="number">{formatAmount(run.advance_recovery_total ?? '0')}</td><td className="number"><strong>{formatAmount(run.net_to_pay ?? run.net_total)}</strong></td></>}
              <td />
            </tr>
          </tfoot>
        </table>
      </div>
      {editing && run.lines.find((l) => l.employeeId === editing) && (
        <LineEditor key={editing} token={token} entityId={entityId} runId={run.id} line={run.lines.find((l) => l.employeeId === editing)!}
          notify={notify} onSaved={(next) => { setRun(next); void onChanged(); }} onClose={() => setEditing(null)} />
      )}
      {recovering && (
        <RecoveryEditor token={token} entityId={entityId} run={run} notify={notify}
          onSaved={(next) => { setRun(next); void onChanged(); }} onClose={() => setRecovering(false)} />
      )}
      {may.edit && notOnRun.length > 0 && (
        <form className="inline-form" onSubmit={(e) => {
          e.preventDefault();
          if (!adding) return;
          void act(() => changeRunLine(token, entityId, run.id, adding, { overrides: [] }), t('pr.added')).then((ok) => { if (ok) setAdding(''); });
        }}>
          <label htmlFor="run-add-employee">{t('pr.addEmployee')}</label>
          <select id="run-add-employee" value={adding} onChange={(e) => setAdding(e.target.value)}>
            <option value="">{t('pr.chooseEmployee')}</option>
            {notOnRun.map((e) => <option key={e.id} value={e.id}>{e.employee_number} · {(locale === 'ar' && e.name_ar) || `${e.first_name} ${e.last_name}`}</option>)}
          </select>
          <button className="button secondary" type="submit" disabled={busy || !adding}>{t('pr.add')}</button>
        </form>
      )}
    </section>
  );
}
