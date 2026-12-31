'use client';

import { Check, Clock, Download, Plus, Printer } from 'lucide-react';
import Link from 'next/link';
import { FormEvent, useCallback, useEffect, useState } from 'react';
import { errorText } from '../lib/api-error';
import { saveText } from '../lib/audit';
import { listProjectTasks, projectName, type Project, type ProjectTask } from '../lib/projects';
import {
  approvable, approveTime, blankTime, changeTime, hoursText, listTime, listWorkers, monthOf, waitingRange, recordTime, rejectTime, removeTime, summaryTotals,
  timeForm, timeProblem, timeSummary, timeSummaryCsv, type TimeEntry, type TimeForm, type TimePerson, type TimeStatus, type TimeSummaryRow, type Worker,
} from '../lib/project-time';
import { today } from '../lib/reconciliation';
import { timesheetPrintHref } from '../lib/timesheet-print';
import { FormDialog } from './FormDialog';
import { ScreenMessage } from './ScreenMessage';
import { ConfirmButton } from './ConfirmButton';
import { FormProblem } from './FormProblem';
import { problemIn, type Problem } from '../lib/form-problem';
import { useLocale } from './LocaleProvider';
import { useLatest } from '../lib/use-loads';

type Notify = (text: string, ok: boolean) => void;
const TONE: Record<TimeStatus, string> = { DRAFT: 'tone-warning', APPROVED: 'tone-success', REJECTED: 'tone-neutral' };

/**
 * Hours worked on projects: recorded by day, approved by someone who neither recorded nor changed them,
 * and counted by project, task and employee. Hours are not costed.
 */
export function ProjectTimePanel({ token, entityId, projects, userId, canRecord, canApprove, notify, linked = null }: {
  token: string | null; entityId: string; projects: readonly Project[]; userId: string | null; canRecord: boolean; canApprove: boolean; notify: Notify;
  /** Opened from the approvals inbox: the project, from the earliest day waiting. */
  linked?: { projectId: string; from: string } | null;
}) {
  const { locale, t } = useLocale();
  const [range, setRange] = useState(() => monthOf(today()));
  const [projectId, setProjectId] = useState('');
  const [entries, setEntries] = useState<TimeEntry[] | null>(null);
  const [more, setMore] = useState(false);
  const [summary, setSummary] = useState<TimeSummaryRow[] | null>(null);
  const [workers, setWorkers] = useState<Worker[]>([]);
  const [tasks, setTasks] = useState<ProjectTask[]>([]);
  const [form, setForm] = useState<{ id: string | null; key: string; f: TimeForm } | null>(null);
  const [problem, setProblem] = useState<Problem | string>('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [chosen, setChosen] = useState<Set<string>>(new Set());
  const [refusing, setRefusing] = useState<{ id: string; note: string } | null>(null);
  const name = (p: TimePerson) => (locale === 'ar' && p.nameAr) || p.name;
  const open = projects.filter((p) => p.status === 'ACTIVE');

  const begin = useLatest();
  const load = useCallback(async () => {
    if (range.to < range.from) return;
    const latest = begin();
    try {
      const [list, rows] = await Promise.all([
        listTime(token, entityId, range.from, range.to, projectId), timeSummary(token, entityId, range.from, range.to, projectId),
      ]);
      if (!latest()) return;
      setEntries(list.entries); setMore(list.more); setSummary(rows); setError(''); setChosen(new Set());
    } catch (e) {
      if (latest()) setError(errorText(e, t, t('ptime.loadFailed')));
    }
  }, [token, entityId, range, projectId, t, begin]);
  useEffect(() => { void load(); }, [load]);
  useEffect(() => {
    if (!linked) return;
    setProjectId(linked.projectId);
    setRange(waitingRange(linked.from, today()));
  }, [linked]);

  useEffect(() => {
    if (!canRecord) return;
    let current = true;
    listWorkers(token, entityId).then((w) => { if (current) setWorkers(w); }, () => undefined);
    return () => { current = false; };
  }, [token, entityId, canRecord]);

  const formProject = form?.f.projectId ?? '';
  useEffect(() => {
    if (!formProject) { setTasks([]); return; }
    let current = true;
    listProjectTasks(token, entityId, formProject).then((x) => { if (current) setTasks(x.filter((k) => k.status === 'ACTIVE')); }, () => { if (current) setTasks([]); });
    return () => { current = false; };
  }, [token, entityId, formProject]);

  async function act(work: () => Promise<unknown>, done: string) {
    setBusy(true);
    try {
      await work();
      notify(done, true);
      await load();
      return true;
    } catch (e) {
      notify(errorText(e, t, t('ptime.saveFailed')), false);
      return false;
    } finally {
      setBusy(false);
    }
  }

  async function save(e: FormEvent) {
    e.preventDefault();
    if (!form) return;
    const p = timeProblem(form.f, workers);
    if (p) { setProblem(problemIn(p === 'notEmployed' ? 'date' : p, t(`ptime.problem.${p}`))); return; }
    setProblem('');
    const ok = await act(() => (form.id ? changeTime(token, entityId, form.id, form.f) : recordTime(token, entityId, form.f, form.key)),
      t(form.id ? 'ptime.changed' : 'ptime.recorded', { hours: hoursText(form.f.hours) }));
    if (ok) setForm(null);
  }

  const set = (patch: Partial<TimeForm>) => form && setForm({ ...form, f: { ...form.f, ...patch } });
  const mayApprove = (entries ?? []).filter((x) => canApprove && approvable(x, userId));
  const totals = summaryTotals(summary ?? []);

  return (
    <section className="panel" aria-labelledby="ptime-title">
      <div className="panel-head">
        <h2 id="ptime-title"><Clock size={18} aria-hidden="true" /> {t('ptime.title')}</h2>
        <div className="inline-form">
          <label htmlFor="ptime-from">{t('leave.from')}</label>
          <input id="ptime-from" type="date" value={range.from} onChange={(e) => setRange({ ...range, from: e.target.value })} />
          <label htmlFor="ptime-to">{t('leave.to')}</label>
          <input id="ptime-to" type="date" value={range.to} onChange={(e) => setRange({ ...range, to: e.target.value })} />
          <label htmlFor="ptime-project" className="visually-hidden">{t('p4.project')}</label>
          <select id="ptime-project" value={projectId} onChange={(e) => setProjectId(e.target.value)}>
            <option value="">{t('ptime.allProjects')}</option>
            {projects.map((p) => <option key={p.id} value={p.id}>{p.code} {projectName(p, locale)}</option>)}
          </select>
          {canRecord && open.length > 0 && (
            <button className="button" type="button" onClick={() => { setForm({ id: null, key: crypto.randomUUID(), f: blankTime(today(), projectId && open.some((p) => p.id === projectId) ? projectId : '') }); setProblem(''); }}>
              <Plus size={16} aria-hidden="true" /> {t('ptime.record')}
            </button>
          )}
        </div>
      </div>
      <p className="muted">{t('ptime.intro')}</p>
      <ScreenMessage text={error} />

      {form && (
        <FormDialog title={t(form.id ? 'ptime.changeTitle' : 'ptime.recordTitle')} onClose={() => setForm(null)}>
          <form className="form" noValidate onSubmit={(e) => void save(e)} aria-label={t(form.id ? 'ptime.changeTitle' : 'ptime.recordTitle')}>
            <div className="field">
              <label htmlFor="ptime-f-employee">{t('leave.employee')}</label>
              <select id="ptime-f-employee" value={form.f.employeeId} onChange={(e) => set({ employeeId: e.target.value })}>
                <option value="">{t('ptime.chooseEmployee')}</option>
                {workers.map((w) => <option key={w.id} value={w.id}>{w.number} {name(w)}</option>)}
              </select>
            </div>
            <div className="field">
              <label htmlFor="ptime-f-project">{t('p4.project')}</label>
              <select id="ptime-f-project" value={form.f.projectId} onChange={(e) => set({ projectId: e.target.value, taskId: '' })}>
                <option value="">{t('p4.chooseProject')}</option>
                {open.map((p) => <option key={p.id} value={p.id}>{p.code} {projectName(p, locale)}</option>)}
              </select>
            </div>
            <div className="field">
              <label htmlFor="ptime-f-task">{t('ptime.task')}</label>
              <select id="ptime-f-task" value={form.f.taskId} onChange={(e) => set({ taskId: e.target.value })} disabled={tasks.length === 0}>
                <option value="">{t('ptime.noTask')}</option>
                {tasks.map((k) => <option key={k.id} value={k.id}>{k.code} {k.name}</option>)}
              </select>
            </div>
            <div className="field"><label htmlFor="ptime-f-date">{t('ptime.date')}</label><input id="ptime-f-date" type="date" value={form.f.workDate} onChange={(e) => set({ workDate: e.target.value })} /></div>
            <div className="field"><label htmlFor="ptime-f-hours">{t('ptime.hours')}</label><input id="ptime-f-hours" inputMode="decimal" value={form.f.hours} onChange={(e) => set({ hours: e.target.value })} /></div>
            <div className="field full-line"><label htmlFor="ptime-f-note">{t('leave.note')}</label><input id="ptime-f-note" maxLength={500} value={form.f.note} onChange={(e) => set({ note: e.target.value })} /></div>
            <FormProblem problem={problem} form="ptime-f" className="warning-text full-line" />
            <div className="actions">
              <button className="button" type="submit" disabled={busy}>{t(form.id ? 'ptime.saveChange' : 'ptime.save')}</button>
              <button className="button secondary" type="button" onClick={() => setForm(null)}>{t('p4.cancel')}</button>
            </div>
          </form>
        </FormDialog>
      )}

      <div className="panel-head">
        <h3>{t('ptime.byProject')}</h3>
        {summary && summary.length > 0 && (
          <button className="button secondary" type="button"
            onClick={() => saveText(`project-hours_${range.from}_${range.to}.csv`, timeSummaryCsv(summary, (c) => t(`ptime.csv.${c}`), name))}>
            <Download size={16} aria-hidden="true" /> {t('report.exportCsv')}
          </button>
        )}
        {summary && summary.length > 0 && range.from <= range.to && (
          <Link className="button secondary" href={timesheetPrintHref(range, projectId)}>
            <Printer size={16} aria-hidden="true" /> {t('tsprint.open')}
          </Link>
        )}
      </div>
      {summary && summary.length === 0 && <p className="muted">{t('ptime.none')}</p>}
      {summary && summary.length > 0 && (
        <div className="table-wrap">
          <table>
            <thead><tr><th>{t('p4.project')}</th><th>{t('ptime.task')}</th><th>{t('leave.employee')}</th>
              <th className="number">{t('ptime.approved')}</th><th className="number">{t('ptime.waiting')}</th></tr></thead>
            <tbody>
              {summary.map((r) => (
                <tr key={`${r.project.id}-${r.task?.id ?? ''}-${r.employee.id}`}>
                  <td><span className="account-code">{r.project.code}</span> {r.project.name}</td>
                  <td>{r.task ? <><span className="account-code">{r.task.code}</span> {r.task.name}</> : <span className="muted">—</span>}</td>
                  <td><span className="account-code">{r.employee.number}</span> {name(r.employee)}</td>
                  <td className="number">{hoursText(r.approved)}</td>
                  <td className="number">{hoursText(r.waiting)}</td>
                </tr>
              ))}
            </tbody>
            <tfoot><tr><th colSpan={3} scope="row">{t('pay.run.total')}</th><td className="number">{hoursText(totals.approved)}</td><td className="number">{hoursText(totals.waiting)}</td></tr></tfoot>
          </table>
        </div>
      )}

      <div className="panel-head">
        <h3>{t('ptime.entries')}</h3>
        {mayApprove.length > 0 && (
          <button className="button" type="button" disabled={busy || chosen.size === 0}
            onClick={() => void act(() => approveTime(token, entityId, [...chosen]), t('ptime.approvedDone', { count: chosen.size }))}>
            <Check size={16} aria-hidden="true" /> {t('ptime.approveChosen', { count: chosen.size })}
          </button>
        )}
      </div>
      {more && <p className="warning-text" role="note">{t('ptime.more')}</p>}
      {entries && entries.length > 0 && (
        <div className="table-wrap">
          <table>
            <thead><tr>
              {mayApprove.length > 0 && (
                <th><input type="checkbox" aria-label={t('ptime.chooseAll')} checked={chosen.size === mayApprove.length}
                  onChange={(e) => setChosen(e.target.checked ? new Set(mayApprove.map((x) => x.id)) : new Set())} /></th>
              )}
              <th>{t('ptime.date')}</th><th>{t('leave.employee')}</th><th>{t('p4.project')}</th><th className="number">{t('ptime.hours')}</th>
              <th>{t('p4.col.status')}</th><th>{t('leave.by')}</th><th><span className="visually-hidden">{t('p4.disp.actions')}</span></th>
            </tr></thead>
            <tbody>
              {entries.map((x) => (
                <tr key={x.id}>
                  {mayApprove.length > 0 && (
                    <td>{canApprove && approvable(x, userId) && (
                      <input type="checkbox" aria-label={t('ptime.choose', { number: x.employee.number, date: x.workDate })} checked={chosen.has(x.id)}
                        onChange={(e) => { const next = new Set(chosen); if (e.target.checked) next.add(x.id); else next.delete(x.id); setChosen(next); }} />
                    )}</td>
                  )}
                  <td className="nowrap">{x.workDate}</td>
                  <td><span className="account-code">{x.employee.number}</span> {name(x.employee)}</td>
                  <td>
                    <span className="account-code">{x.project.code}</span>{x.task && <> · {x.task.code}</>}
                    {x.note && <div className="muted">{x.note}</div>}
                    {x.decisionNote && <div className="muted">{t('ptime.refusedFor', { note: x.decisionNote })}</div>}
                  </td>
                  <td className="number">{hoursText(x.hours)}</td>
                  <td><span className={`state ${TONE[x.status]}`}>{t(`ptime.status.${x.status}`)}</span></td>
                  <td>{x.createdBy}{x.decidedBy && <><br /><span className="muted">{t('leave.decidedBy', { name: x.decidedBy })}</span></>}</td>
                  <td className="nowrap row-actions">
                    {x.status === 'DRAFT' && canApprove && approvable(x, userId) && (
                      refusing?.id === x.id ? (
                        <span className="inline-form">
                          <input aria-label={t('ptime.refuseReason')} placeholder={t('ptime.refuseReason')} maxLength={500} value={refusing.note}
                            onChange={(e) => setRefusing({ id: x.id, note: e.target.value })} />
                          <button className="button secondary small" type="button" disabled={busy || !refusing.note.trim()}
                            onClick={() => void act(() => rejectTime(token, entityId, x.id, refusing.note.trim()), t('ptime.refused')).then((ok) => { if (ok) setRefusing(null); })}>
                            {t('ptime.refuse')}
                          </button>
                        </span>
                      ) : <button className="button secondary small" type="button" onClick={() => setRefusing({ id: x.id, note: '' })}>{t('ptime.refuse')}</button>
                    )}
                    {x.status === 'DRAFT' && canRecord && (
                      <>
                        <button className="button secondary small" type="button" disabled={busy}
                          onClick={() => { setForm({ id: x.id, key: '', f: timeForm(x) }); setProblem(''); }}>{t('pcon.change')}</button>
                        <ConfirmButton className="button secondary small" disabled={busy} question={t('ptime.removeAsk')}
                          onConfirm={() => void act(() => removeTime(token, entityId, x.id), t('ptime.removed'))}>{t('ptime.remove')}</ConfirmButton>
                      </>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
