'use client';

import { CalendarDays, Download, Plus, Printer } from 'lucide-react';
import Link from 'next/link';
import { FormEvent, useCallback, useEffect, useState } from 'react';
import { errorText } from '../lib/api-error';
import { saveText } from '../lib/audit';
import {
  LEAVE_TYPES, blankLeave, changeLeave, dayCount, daysOver, leaveBalances, leaveBalancesCsv, leaveForm, leaveProblem, leaveRequestsCsv, leaveStep, listLeave, recordLeave,
  setEntitlement, weekdays, type Leave, type LeaveBalance, type LeaveForm, type LeaveStatus,
} from '../lib/employee-leave';
import type { Employee } from '../lib/payroll';
import { today } from '../lib/reconciliation';
import { leavePrintHref } from '../lib/leave-print';
import { FormDialog } from './FormDialog';
import { ScreenMessage } from './ScreenMessage';
import { LebanonLeavePanel, LebanonMaternityNote, LebanonSickLeaveNote } from './LebanonPackPanel';
import { ConfirmButton } from './ConfirmButton';
import { FormProblem } from './FormProblem';
import { problemIn, type Problem } from '../lib/form-problem';
import { useLocale } from './LocaleProvider';
import { useLatest } from '../lib/use-loads';

type Notify = (text: string, ok: boolean) => void;
const TONE: Record<LeaveStatus, string> = { DRAFT: 'tone-warning', APPROVED: 'tone-success', REJECTED: 'tone-neutral', CANCELLED: 'tone-neutral' };

/**
 * Leave: each employee's year (the annual entitlement the company set, what was approved, what
 * waits, and the other kinds taken), and the requests, recorded by whoever manages leave and
 * decided by someone else. Unpaid leave is not taken off pay here: the payroll run is adjusted.
 */
export function LeavePanel({ token, entityId, employees, canManage, canApprove, notify, openLeaveId = null }: {
  token: string | null; entityId: string; employees: Employee[] | null; canManage: boolean; canApprove: boolean; notify: Notify;
  /** A request named in the address (from the approvals inbox): its year opens with it marked. */
  openLeaveId?: string | null;
}) {
  const { t, locale } = useLocale();
  const [year, setYear] = useState(() => Number(today().slice(0, 4)));
  const [balances, setBalances] = useState<LeaveBalance[] | null>(null);
  const [leave, setLeave] = useState<Leave[] | null>(null);
  const [error, setError] = useState('');
  const [form, setForm] = useState<{ id: string | null; key: string; f: LeaveForm } | null>(null);
  const [problem, setProblem] = useState<Problem | string>('');
  const [busy, setBusy] = useState(false);
  const [entitlements, setEntitlements] = useState<Record<string, string>>({});
  const [marked, setMarked] = useState<string | null>(null);

  const begin = useLatest();
  const load = useCallback(async () => {
    const latest = begin();
    try {
      const [b, l] = await Promise.all([leaveBalances(token, entityId, year), listLeave(token, entityId, year)]);
      if (!latest()) return;
      setBalances(b);
      setLeave(l);
      setEntitlements(Object.fromEntries(b.map((x) => [x.employee.id, x.entitlement === null ? '' : dayCount(x.entitlement)])));
      setError('');
    } catch (e) {
      if (!latest()) return;
      setError(errorText(e, t, t('leave.loadFailed')));
    }
  }, [token, entityId, year, t, begin]);
  useEffect(() => { void load(); }, [load]);

  // A request named in the address opens its year, marked.
  useEffect(() => {
    if (!openLeaveId) return;
    void listLeave(token, entityId, null).then((all) => {
      const found = all.find((l) => l.id === openLeaveId);
      if (found) { setYear(Number(found.startDate.slice(0, 4))); setMarked(found.id); }
    }, () => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once, on load
  }, []);

  const name = (p: { name: string; nameAr: string | null }) => (locale === 'ar' && p.nameAr) || p.name;
  const set = (change: Partial<LeaveForm>) => setForm((x) => {
    if (!x) return x;
    const f = { ...x.f, ...change };
    // New dates: the weekdays between them, as a start for the days.
    if ((change.startDate !== undefined || change.endDate !== undefined) && weekdays(f.startDate, f.endDate) > 0) f.days = String(weekdays(f.startDate, f.endDate));
    return { ...x, f };
  });

  async function act(run: () => Promise<unknown>, done: string) {
    setBusy(true);
    setProblem('');
    try {
      await run();
      notify(done, true);
      await load();
    } catch (e) {
      notify(errorText(e, t, t('leave.failed')), false);
    } finally {
      setBusy(false);
    }
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!form) return;
    const p = leaveProblem(form.f);
    if (p) {
      const wrong = { employee: 'employee', dates: form.f.startDate ? 'to' : 'from', order: 'to', year: 'to', days: 'days', tooMany: 'days' }[p];
      setProblem(problemIn(wrong, t(`leave.problem.${p}`)));
      return;
    }
    setBusy(true);
    setProblem('');
    try {
      if (form.id) await changeLeave(token, entityId, form.id, form.f);
      else await recordLeave(token, entityId, form.f, form.key);
      notify(t(form.id ? 'leave.changed' : 'leave.recorded'), true);
      setForm(null);
      if (form.f.startDate.slice(0, 4) !== String(year)) setYear(Number(form.f.startDate.slice(0, 4)));
      else await load();
    } catch (e) {
      setProblem(errorText(e, t, t('leave.failed')));
    } finally {
      setBusy(false);
    }
  }

  async function saveEntitlement(b: LeaveBalance) {
    const typed = (entitlements[b.employee.id] ?? '').trim();
    if (typed && (!/^\d{1,3}(\.\d{1,2})?$/.test(typed) || Number(typed) > 366)) { notify(t('leave.problem.entitlement'), false); return; }
    await act(() => setEntitlement(token, entityId, b.employee.id, typed || null), t('leave.entitlementSaved', { number: b.employee.number }));
  }

  const active = (employees ?? []).filter((e) => e.employment_status === 'ACTIVE');
  const byEmployee = new Map((balances ?? []).map((b) => [b.employee.id, b]));

  return (
    <section className="panel" aria-labelledby="leave-title">
      <div className="panel-head">
        <h2 id="leave-title">{t('leave.title')}</h2>
        <div className="inline-form">
          <label htmlFor="leave-year">{t('leave.year')}</label>
          <input id="leave-year" className="narrow" type="number" min={2000} max={2100} value={year} onChange={(e) => { const y = Number(e.target.value); if (y >= 2000 && y <= 2100) setYear(y); }} />
          {canManage && (
            <button className="button secondary" type="button" onClick={() => { setForm({ id: null, key: globalThis.crypto.randomUUID(), f: blankLeave(today()) }); setProblem(''); }}>
              <Plus size={16} aria-hidden="true" /> {t('leave.record')}
            </button>
          )}
        </div>
      </div>
      <p className="muted">{t('leave.intro')}</p>
      <ScreenMessage text={error} />

      {form && (
        <FormDialog title={t(form.id ? 'leave.changeTitle' : 'leave.recordTitle')} onClose={() => setForm(null)}>
          <form className="form" onSubmit={(e) => void save(e)} noValidate aria-label={t(form.id ? 'leave.changeTitle' : 'leave.recordTitle')}>
            <div className="field"><label htmlFor="leave-employee">{t('leave.employee')}</label>
              <select id="leave-employee" value={form.f.employeeId} disabled={Boolean(form.id)} onChange={(e) => set({ employeeId: e.target.value })}>
                <option value="">{t('leave.chooseEmployee')}</option>
                {active.map((e) => <option key={e.id} value={e.id}>{e.employee_number} {e.first_name} {e.last_name}</option>)}
              </select></div>
            <div className="field"><label htmlFor="leave-type">{t('leave.type')}</label>
              <select id="leave-type" value={form.f.leaveType} onChange={(e) => set({ leaveType: e.target.value as LeaveForm['leaveType'] })}>
                {LEAVE_TYPES.map((k) => <option key={k} value={k}>{t(`leave.type.${k}`)}</option>)}
              </select></div>
            <div className="field"><label htmlFor="leave-from">{t('leave.from')}</label>
              <input id="leave-from" type="date" value={form.f.startDate} onChange={(e) => set({ startDate: e.target.value })} /></div>
            <div className="field"><label htmlFor="leave-to">{t('leave.to')}</label>
              <input id="leave-to" type="date" value={form.f.endDate} onChange={(e) => set({ endDate: e.target.value })} /></div>
            <div className="field"><label htmlFor="leave-days">{t('leave.days')}</label>
              <input id="leave-days" inputMode="decimal" value={form.f.days} onChange={(e) => set({ days: e.target.value })} aria-describedby="leave-days-hint" />
              <span id="leave-days-hint" className="muted">{t('leave.daysHint')}</span></div>
            {form.f.leaveType === 'ANNUAL' && (() => {
              const b = byEmployee.get(form.f.employeeId);
              return b && b.annualLeft !== null ? <p className="muted full-line">{t('leave.leftNow', { days: dayCount(b.annualLeft) })}</p> : null;
            })()}
            {form.f.leaveType === 'MATERNITY' && <LebanonMaternityNote token={token} entityId={entityId} />}
            {form.f.leaveType === 'SICK' && (() => {
              const e = active.find((x) => x.id === form.f.employeeId);
              const b = byEmployee.get(form.f.employeeId);
              return e ? <LebanonSickLeaveNote token={token} entityId={entityId} startDate={e.contract_start_date} onDate={form.f.startDate}
                sickTaken={b ? dayCount(b.sick) : null} /> : null;
            })()}
            <div className="field full-line"><label htmlFor="leave-note">{t('leave.note')}</label>
              <input id="leave-note" maxLength={500} value={form.f.note} onChange={(e) => set({ note: e.target.value })} /></div>
            <FormProblem problem={problem} form="leave" />
            <div className="actions">
              <button className="button" type="submit" disabled={busy}>{t(form.id ? 'leave.saveChange' : 'leave.save')}</button>
              <button className="button secondary" type="button" onClick={() => setForm(null)}>{t('p4.cancel')}</button>
            </div>
          </form>
        </FormDialog>
      )}

      <div className="panel-head">
        <h3>{t('leave.balances', { year })}</h3>
        {balances && balances.length > 0 && (
          <button className="button secondary" type="button"
            onClick={() => saveText(`leave-balances_${year}.csv`, leaveBalancesCsv(balances, (c) => t(`leave.csv.${c}`), name))}>
            <Download size={16} aria-hidden="true" /> {t('leave.csvBalances')}
          </button>
        )}
      </div>
      {balances && balances.length === 0 && <p className="muted">{t('leave.noEmployees')}</p>}
      {balances && balances.length > 0 && (
        <div className="table-wrap">
          <table>
            <thead><tr><th>{t('leave.employee')}</th><th className="number">{t('leave.entitlement')}</th><th className="number">{t('leave.taken')}</th>
              <th className="number">{t('leave.waiting')}</th><th className="number">{t('leave.left')}</th><th className="number">{t('leave.type.SICK')}</th>
              <th className="number">{t('leave.type.UNPAID')}</th><th className="number">{t('leave.type.MATERNITY')}</th><th className="number">{t('leave.type.OTHER')}</th></tr></thead>
            <tbody>
              {balances.map((b) => (
                <tr key={b.employee.id}>
                  <td><span className="account-code">{b.employee.number}</span> {name(b.employee)}{!b.active && <span className="muted"> · {t('leave.ended')}</span>}</td>
                  <td className="number nowrap">{canManage && b.active ? (
                    <span className="inline-form" style={{ justifyContent: 'flex-end' }}>
                      <input className="narrow" inputMode="decimal" aria-label={t('leave.entitlementFor', { number: b.employee.number })} placeholder={t('leave.notSet')}
                        value={entitlements[b.employee.id] ?? ''} onChange={(e) => setEntitlements({ ...entitlements, [b.employee.id]: e.target.value })} />
                      {(entitlements[b.employee.id] ?? '') !== (b.entitlement === null ? '' : dayCount(b.entitlement)) && (
                        <button className="button secondary" type="button" disabled={busy} onClick={() => void saveEntitlement(b)}>{t('leave.saveEntitlement')}</button>
                      )}
                    </span>
                  ) : b.entitlement === null ? <span className="muted">{t('leave.notSet')}</span> : dayCount(b.entitlement)}</td>
                  <td className="number">{dayCount(b.annualTaken)}</td>
                  <td className="number">{dayCount(b.annualWaiting)}</td>
                  <td className="number">{b.annualLeft === null ? '—' : <span className={Number(b.annualLeft) < 0 ? 'warning-text' : undefined}>{dayCount(b.annualLeft)}</span>}</td>
                  <td className="number">{dayCount(b.sick)}</td>
                  <td className="number">{dayCount(b.unpaid)}</td>
                  <td className="number">{dayCount(b.maternity ?? '0')}</td>
                  <td className="number">{dayCount(b.other)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {canManage && <LebanonLeavePanel token={token} entityId={entityId} onLoaded={load} />}

      <div className="panel-head">
        <h3>{t('leave.requests', { year })}</h3>
        {leave && leave.length > 0 && (
          <button className="button secondary" type="button"
            onClick={() => saveText(`leave-requests_${year}.csv`, leaveRequestsCsv(leave, (c) => t(`leave.csv.${c}`), name,
              (k) => t(`leave.type.${k}`), (s) => t(`leave.status.${s}`)))}>
            <Download size={16} aria-hidden="true" /> {t('leave.csvRequests')}
          </button>
        )}
      </div>
      {leave && leave.length === 0 && <p className="muted"><CalendarDays size={14} aria-hidden="true" /> {t('leave.none')}</p>}
      {leave && leave.length > 0 && (
        <div className="table-wrap">
          <table>
            <thead><tr><th>{t('leave.employee')}</th><th>{t('leave.type')}</th><th>{t('leave.from')}</th><th>{t('leave.to')}</th>
              <th className="number">{t('leave.days')}</th><th>{t('p4.col.status')}</th><th>{t('leave.by')}</th><th><span className="visually-hidden">{t('p4.disp.actions')}</span></th></tr></thead>
            <tbody>
              {leave.map((l) => {
                const over = daysOver(l, byEmployee.get(l.employee.id));
                return (
                  <tr key={l.id} className={marked === l.id ? 'selected' : undefined}>
                    <td><span className="account-code">{l.employee.number}</span> {name(l.employee)}{l.note ? <><br /><span className="muted">{l.note}</span></> : null}</td>
                    <td>{t(`leave.type.${l.leaveType}`)}</td>
                    <td className="nowrap">{l.startDate}</td>
                    <td className="nowrap">{l.endDate}</td>
                    <td className="number">{dayCount(l.days)}</td>
                    <td><span className={`state ${TONE[l.status]}`}>{t(`leave.status.${l.status}`)}</span>
                      {over > 0 && <><br /><span className="warning-text">{t('leave.over', { days: dayCount(over) })}</span></>}</td>
                    <td>{l.lastEditedBy ?? l.createdBy}{l.decidedBy ? <><br /><span className="muted">{t('leave.decidedBy', { name: l.decidedBy })}</span></> : null}</td>
                    <td className="nowrap row-actions">
                      <Link className="icon-button" href={leavePrintHref(l.id, l.startDate.slice(0, 4))} aria-label={t('lvprint.printOf', { name: name(l.employee) })} title={t('lvprint.printOf', { name: name(l.employee) })}>
                        <Printer size={16} aria-hidden="true" />
                      </Link>{' '}
                      {canApprove && l.status === 'DRAFT' && <>
                        <button className="button secondary" type="button" disabled={busy} aria-label={t('leave.approveFor', { number: l.employee.number, from: l.startDate })}
                          onClick={() => void act(() => leaveStep(token, entityId, l.id, 'approve'), t('leave.approved', { number: l.employee.number }))}>{t('leave.approve')}</button>{' '}
                        <button className="button secondary" type="button" disabled={busy} aria-label={t('leave.rejectFor', { number: l.employee.number, from: l.startDate })}
                          onClick={() => void act(() => leaveStep(token, entityId, l.id, 'reject'), t('leave.rejected', { number: l.employee.number }))}>{t('leave.reject')}</button>{' '}
                      </>}
                      {canManage && l.status === 'DRAFT' && <>
                        <button className="button secondary" type="button" disabled={busy}
                          onClick={() => { setForm({ id: l.id, key: l.id, f: leaveForm(l) }); setProblem(''); }}>{t('leave.change')}</button>{' '}
                      </>}
                      {canManage && (l.status === 'DRAFT' || l.status === 'APPROVED') && (
                        <ConfirmButton disabled={busy} question={t('leave.cancelAsk', { number: l.employee.number, from: l.startDate })} yes={t('leave.cancelYes')}
                          onConfirm={() => void act(() => leaveStep(token, entityId, l.id, 'cancel'), t('leave.cancelled', { number: l.employee.number }))}>{t('leave.cancel')}</ConfirmButton>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
