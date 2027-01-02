'use client';

import { ChevronDown, ChevronRight, Download, FolderKanban, Printer } from 'lucide-react';
import Link from 'next/link';
import { Fragment, useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { formatAmount } from '../lib/amounts';
import { errorText } from '../lib/api-error';
import {
  PROFIT_COLUMNS, budgetUse, changeProject, listProjectCosts, loadProjectLines, loadProjectProfit, projectName, projectProfitCsv,
  changeProjectTask, createProjectTask, listProjectTasks,
  type Project, type ProjectCost, type ProjectLines, type ProjectProfit, type ProjectTask,
} from '../lib/projects';
import { localToday } from '../lib/periods';
import { projectStatementHref } from '../lib/project-statement-print';
import { isZeroAmount } from '../lib/amounts';
import { sourceLabel } from '../lib/reports';
import { FormDialog } from './FormDialog';
import { ScreenMessage } from './ScreenMessage';
import { EmptyState } from './EmptyState';
import { AttachmentsPanel } from './AttachmentsPanel';
import { useSession } from './SessionProvider';
import { can } from '../lib/access';
import { useLocale } from './LocaleProvider';
import { RecordDialog } from './RecordDialog';

/** Projects with budget, spending and status; each opens to its costs, and a manager can close or reopen it. */
export function ProjectsPanel({ projects, token, entityId, manage, addAction, onChanged, notify, openId = null }: {
  projects: Project[]; token: string | null; entityId: string; manage: boolean; addAction?: ReactNode;
  onChanged: () => Promise<void>; notify: (text: string, ok: boolean) => void;
  /** A project the address names (from the file register): its row opens once it is listed. */
  openId?: string | null;
}) {
  const { t, locale } = useLocale();
  const [open, setOpen] = useState<string | null>(null);
  const { access } = useSession();
  const [costs, setCosts] = useState<Record<string, ProjectCost[] | 'failed'>>({});
  const [busy, setBusy] = useState(false);

  const opened = useRef<string | null>(null);
  useEffect(() => {
    if (!openId || opened.current === openId || !projects.some((p) => p.id === openId)) return;
    opened.current = openId;
    setOpen(openId);
    listProjectCosts(token, entityId, openId).then(
      (loaded) => setCosts((c) => ({ ...c, [openId]: loaded })),
      () => setCosts((c) => ({ ...c, [openId]: 'failed' })),
    );
    globalThis.requestAnimationFrame(() => globalThis.document.getElementById(`project-${openId}`)?.scrollIntoView({ block: 'center' }));
  }, [openId, projects, token, entityId]);

  async function toggle(project: Project) {
    if (open === project.id) {
      setOpen(null);
      return;
    }
    setOpen(project.id);
    try {
      const loaded = await listProjectCosts(token, entityId, project.id);
      setCosts((c) => ({ ...c, [project.id]: loaded }));
    } catch {
      setCosts((c) => ({ ...c, [project.id]: 'failed' }));
    }
  }

  async function setStatus(project: Project, status: Project['status']) {
    setBusy(true);
    try {
      await changeProject(token, entityId, project.id, { status });
      notify(t(status === 'CLOSED' ? 'prj.closed' : 'prj.reopened', { code: project.code }), true);
      await onChanged();
    } catch (e) {
      notify(errorText(e, t, t('prj.err.change')), false);
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="panel">
      <h2>{t('p4.profitability')}</h2>
      {projects.length === 0 ? (
        <EmptyState icon={FolderKanban} title={t('p4.noProjects')} action={addAction}>{t('p4.noProjectsBody')}</EmptyState>
      ) : (
        <div className="table-wrap">
          <table>
            <thead><tr>
              <th>{t('p4.col.code')}</th><th>{t('p4.name')}</th><th>{t('prj.col.status')}</th>
              <th className="number">{t('p4.budget')}</th><th className="number">{t('p4.col.actual')}</th><th className="number">{t('p4.col.remaining')}</th>
              <th aria-label={t('prj.col.actions')} />
            </tr></thead>
            <tbody>{projects.map((project) => {
              const { remaining, usedPercent } = budgetUse(project);
              const shown = costs[project.id];
              return (
                <Fragment key={project.id}>
                  <tr id={`project-${project.id}`} className={open === project.id ? 'selected' : undefined}>
                    <td><span className="account-code">{project.code}</span></td>
                    <td>
                      <strong className="cell-title">{projectName(project, locale)}</strong>
                      {(project.start_date || project.end_date) && (
                        <><br /><span className="muted project-nowrap">{t('per.range', { start: project.start_date ?? '…', end: project.end_date ?? '…' })}</span></>
                      )}
                    </td>
                    <td><span className={`state ${project.status === 'ACTIVE' ? 'tone-success' : 'tone-neutral'}`}>{t(project.status === 'ACTIVE' ? 'prj.active' : 'prj.closedState')}</span></td>
                    <td className="number">{formatAmount(Number(project.budget_amount ?? 0))} <span className="muted">{project.budget_currency ?? ''}</span></td>
                    <td className="number">{formatAmount(Number(project.actual_cost))}{usedPercent !== null && <><br /><span className="muted project-nowrap">{t('prj.used', { percent: usedPercent })}</span></>}</td>
                    <td className={remaining < 0 ? 'number variance bad' : 'number'}>{formatAmount(remaining)}</td>
                    <td className="row-actions">
                      <button type="button" className="button secondary" aria-expanded={open === project.id} onClick={() => void toggle(project)}>
                        {t(open === project.id ? 'prj.hideCosts' : 'prj.showCosts', { n: project.cost_count })}
                      </button>
                      {manage && (project.status === 'ACTIVE'
                        ? <button type="button" className="button secondary" disabled={busy} onClick={() => void setStatus(project, 'CLOSED')}>{t('prj.close')}</button>
                        : <button type="button" className="button secondary" disabled={busy} onClick={() => void setStatus(project, 'ACTIVE')}>{t('prj.reopen')}</button>)}
                    </td>
                  </tr>
                  {open === project.id && (
                    <RecordDialog recordId={project.id} title={<><span className="account-code">{project.code}</span> {projectName(project, locale)}</>} onClose={() => setOpen(null)}>
                      <ProjectTasks token={token} entityId={entityId} project={project} manage={manage} notify={notify} />
                      {shown === undefined && <p className="muted">{t('prj.loadingCosts')}</p>}
                      {shown === 'failed' && <p className="error" role="alert">{t('prj.err.costs')}</p>}
                      {Array.isArray(shown) && shown.length === 0 && <p className="muted">{t('prj.noCosts')}</p>}
                      {Array.isArray(shown) && shown.length > 0 && (
                        <table className="project-costs">
                          <thead><tr><th>{t('p4.costDate')}</th><th>{t('p4.costType')}</th><th>{t('prj.task')}</th><th>{t('p4.docRef')}</th><th>{t('prj.col.by')}</th><th className="number">{t('p4.amount')}</th></tr></thead>
                          <tbody>{shown.map((c) => (
                            <tr key={c.id}>
                              <td className="date-range">{c.cost_date}</td>
                              <td>{t(`p4.ct.${c.cost_type}`)}</td>
                              <td>{c.task_code ? <><span className="account-code">{c.task_code}</span> {c.task_name ?? ''}</> : ''}</td>
                              <td>{c.document_reference ?? ''}</td>
                              <td>{c.created_by_name ?? ''}</td>
                              <td className="number">{formatAmount(Number(c.amount))}</td>
                            </tr>
                          ))}</tbody>
                        </table>
                      )}
                      <p className="muted project-note">{t('prj.memoNote')}</p>
                      <AttachmentsPanel token={token} entityId={entityId} ownerType="project" ownerId={project.id} status={project.status}
                        canRead={can(access, 'readAttachments')} canAttach={can(access, 'attachFiles')} canRemove={can(access, 'removeAttachments')} />
                    </RecordDialog>
                  )}
                </Fragment>
              );
            })}</tbody>
          </table>
        </div>
      )}
    </section>
  );
}

/** Each project's income, costs and profit over a window of dates, from the ledger, beside its budget. */
export function ProjectProfitPanel({ token, entityId }: { token: string | null; entityId: string }) {
  const { t, locale } = useLocale();
  const [fromDate, setFromDate] = useState(() => `${localToday(new Date()).slice(0, 4)}-01-01`);
  const [toDate, setToDate] = useState(() => localToday(new Date()));
  const [report, setReport] = useState<ProjectProfit | null>(null);
  const [error, setError] = useState('');
  const [open, setOpen] = useState<string | null>(null);

  useEffect(() => {
    if (!fromDate || !toDate || !entityId) return;
    let current = true;
    loadProjectProfit(token, entityId, fromDate, toDate).then(
      (loaded) => { if (current) { setReport(loaded); setError(''); } },
      (e: unknown) => { if (current) { setReport(null); setError(errorText(e, t, t('fail.loadTheProjectProfit'))); } },
    );
    return () => { current = false; };
  }, [token, entityId, fromDate, toDate, t]);

  function exportCsv() {
    if (!report) return;
    const csv = projectProfitCsv(report, (key) => t(key), locale);
    const blob = new globalThis.Blob([String.fromCharCode(0xfeff), csv], { type: 'text/csv;charset=utf-8' });
    const url = globalThis.URL.createObjectURL(blob);
    const link = globalThis.document.createElement('a');
    link.href = url;
    link.download = `project-profit_${report.fromDate}_${report.toDate}.csv`;
    link.click();
    globalThis.URL.revokeObjectURL(url);
  }

  return (
    <section className="panel">
      <div className="panel-head">
        <h2>{t('p4.pp.title')}</h2>
        <div className="inline-form">
          <label htmlFor="pp-from">{t('rep.from')}</label>
          <input id="pp-from" type="date" required value={fromDate} onChange={(e) => setFromDate(e.target.value)} />
          <label htmlFor="pp-to">{t('rep.to')}</label>
          <input id="pp-to" type="date" required value={toDate} onChange={(e) => setToDate(e.target.value)} />
          <button type="button" className="button secondary" disabled={!report} onClick={exportCsv}><Download size={16} aria-hidden="true" /> {t('report.exportCsv')}</button>
        </div>
      </div>
      <ScreenMessage text={error} />
      {report && <>
        <p className="muted">{t('p4.pp.intro')} {t('cash.currency', { currency: report.currency })}</p>
        {report.projects.length === 0 ? <p className="empty">{t('p4.pp.empty')}</p> : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr><th>{t('p4.pp.project')}</th>{PROFIT_COLUMNS.map(([key]) => <th key={key} className="number">{t(key)}</th>)}</tr>
              </thead>
              <tbody>
                {report.projects.map((r) => {
                  const expanded = open === r.projectId;
                  return (
                    <Fragment key={r.projectId}>
                      <tr className={`clickable${expanded ? ' selected' : ''}`} onClick={() => setOpen(expanded ? null : r.projectId)}>
                        <td>
                          <button type="button" className="drill-toggle" aria-expanded={expanded} aria-label={t(expanded ? 'p4.pp.hideLines' : 'p4.pp.showLines', { code: r.code })}
                            onClick={(e) => { e.stopPropagation(); setOpen(expanded ? null : r.projectId); }}>
                            {expanded ? <ChevronDown size={15} aria-hidden="true" /> : <ChevronRight size={15} aria-hidden="true" />}
                          </button>
                          <span className="account-code">{r.code}</span> {locale === 'ar' && r.nameAr ? r.nameAr : r.name}
                          {r.status === 'CLOSED' && <span className="tag">{t('p4.pp.closed')}</span>}
                        </td>
                        {PROFIT_COLUMNS.map(([key, f]) => <td key={key} className="number">{formatAmount(r[f])}</td>)}
                      </tr>
                      {expanded && <ProjectLinesRow token={token} entityId={entityId} projectId={r.projectId} fromDate={report.fromDate} toDate={report.toDate} colSpan={PROFIT_COLUMNS.length + 1} />}
                    </Fragment>
                  );
                })}
              </tbody>
              <tfoot>
                <tr>
                  <th scope="row">{t('p4.sch.total')}</th>
                  <td className="number">{formatAmount(report.totals.income)}</td>
                  <td className="number">{formatAmount(report.totals.costs)}</td>
                  <td className="number">{formatAmount(report.totals.profit)}</td>
                  <td /><td /><td />
                </tr>
              </tfoot>
            </table>
          </div>
        )}
      </>}
    </section>
  );
}

/** A project's posted income and expense lines in the window, each linking to its journal. */
function ProjectLinesRow({ token, entityId, projectId, fromDate, toDate, colSpan }: {
  token: string | null; entityId: string; projectId: string; fromDate: string; toDate: string; colSpan: number;
}) {
  const { t, locale } = useLocale();
  const [data, setData] = useState<ProjectLines | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    let current = true;
    loadProjectLines(token, entityId, projectId, fromDate, toDate).then(
      (loaded) => { if (current) setData(loaded); },
      (e: unknown) => { if (current) setError(errorText(e, t, t('fail.loadTheProjectLines'))); },
    );
    return () => { current = false; };
  }, [token, entityId, projectId, fromDate, toDate, t]);
  return (
    <tr className="inline-row drill-row">
      <td colSpan={colSpan}>
        <ScreenMessage text={error} />
        {!data && !error && <p className="muted">{t('rep.loadingLines')}</p>}
        {data && (
          <div className="drill">
            <div className="drill-head">
              <strong>{data.project.code} · {locale === 'ar' && data.project.nameAr ? data.project.nameAr : data.project.name}</strong>
              <span className="muted">{data.fromDate} – {data.toDate} · {t('rep.postedLines', { count: data.count })}</span>
              <Link className="button secondary" href={projectStatementHref(projectId, fromDate, toDate)} aria-label={t('pstmt.printOf', { code: data.project.code })}>
                <Printer size={16} aria-hidden="true" /> {t('valprint.print')}
              </Link>
            </div>
            {data.lines.length === 0 ? <p className="muted">{t('rep.noLines')}</p> : (
              <table className="drill-table">
                <thead>
                  <tr><th>{t('rep.date')}</th><th>{t('rep.journal')}</th><th>{t('rep.account')}</th><th>{t('rep.description')}</th><th className="number">{t('rep.debit')}</th><th className="number">{t('rep.credit')}</th></tr>
                </thead>
                <tbody>
                  {data.lines.map((l) => (
                    <tr key={`${l.journalId}-${l.lineNumber}`}>
                      <td>{l.accountingDate}</td>
                      <td><Link href={`/journals?id=${encodeURIComponent(l.journalId)}`}>{l.journalNumber}</Link>{l.source !== 'MANUAL' && <span className="tag">{sourceLabel(l.source, locale)}</span>}</td>
                      <td><span className="account-code">{l.accountCode}</span> {locale === 'ar' && l.accountNameAr ? l.accountNameAr : l.accountNameEn}</td>
                      <td>{l.description ?? ''}</td>
                      <td className="number">{isZeroAmount(l.debit) ? '' : formatAmount(l.debit)}</td>
                      <td className="number">{isZeroAmount(l.credit) ? '' : formatAmount(l.credit)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
            {data.count > data.lines.length && <p className="muted">{t('p4.pp.linesCapped', { shown: data.lines.length, count: data.count })}</p>}
          </div>
        )}
      </td>
    </tr>
  );
}

/** A project's tasks: budget, recorded cost and what is left of each; a manager adds them and closes or reopens them. */
function ProjectTasks({ token, entityId, project, manage, notify }: {
  token: string | null; entityId: string; project: Project; manage: boolean; notify: (text: string, ok: boolean) => void;
}) {
  const { t } = useLocale();
  const [tasks, setTasks] = useState<ProjectTask[] | 'failed' | null>(null);
  const [adding, setAdding] = useState(false);
  const [busy, setBusy] = useState(false);
  const [reloads, setReloads] = useState(0);

  useEffect(() => {
    let current = true;
    listProjectTasks(token, entityId, project.id).then((loaded) => { if (current) setTasks(loaded); }, () => { if (current) setTasks('failed'); });
    return () => { current = false; };
  }, [token, entityId, project.id, reloads]);

  async function add(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const code = String(form.get('code') ?? '').trim();
    setBusy(true);
    try {
      const made = await createProjectTask(token, entityId, project.id, { code, name: String(form.get('name') ?? '').trim(), budgetAmount: String(form.get('budgetAmount') || '0') });
      notify(t('prj.taskAdded', { code: made.code }), true);
      setAdding(false);
      setReloads((n) => n + 1);
    } catch (e) {
      notify(errorText(e, t, t('prj.err.task')), false);
    } finally {
      setBusy(false);
    }
  }

  async function setStatus(task: ProjectTask, status: ProjectTask['status']) {
    setBusy(true);
    try {
      await changeProjectTask(token, entityId, project.id, task.id, { status });
      notify(t(status === 'CLOSED' ? 'prj.taskClosed' : 'prj.taskReopened', { code: task.code }), true);
      setReloads((n) => n + 1);
    } catch (e) {
      notify(errorText(e, t, t('prj.err.task')), false);
    } finally {
      setBusy(false);
    }
  }

  const id = `task-${project.id}`;
  return (
    <div className="project-tasks">
      <div className="panel-head">
        <h3>{t('prj.tasks')}</h3>
        {manage && project.status === 'ACTIVE' && <button type="button" className="button secondary" onClick={() => setAdding(true)}>{t('prj.addTask')}</button>}
      </div>
      {tasks === null && <p className="muted">{t('prj.loadingTasks')}</p>}
      {tasks === 'failed' && <p className="error" role="alert">{t('prj.err.tasks')}</p>}
      {Array.isArray(tasks) && tasks.length === 0 && <p className="muted">{t('prj.noTasks')}</p>}
      {Array.isArray(tasks) && tasks.length > 0 && (
        <table className="project-costs">
          <thead><tr>
            <th>{t('p4.col.code')}</th><th>{t('p4.name')}</th><th>{t('prj.col.status')}</th>
            <th className="number">{t('p4.budget')}</th><th className="number">{t('p4.col.actual')}</th><th className="number">{t('p4.col.remaining')}</th>
            {manage && <th aria-label={t('prj.col.actions')} />}
          </tr></thead>
          <tbody>{tasks.map((task) => {
            const { remaining } = budgetUse({ budget_amount: task.budget_amount, actual_cost: task.actual_cost });
            return (
              <tr key={task.id}>
                <td><span className="account-code">{task.code}</span></td>
                <td>{task.name}</td>
                <td><span className={`state ${task.status === 'ACTIVE' ? 'tone-success' : 'tone-neutral'}`}>{t(task.status === 'ACTIVE' ? 'prj.active' : 'prj.closedState')}</span></td>
                <td className="number">{formatAmount(Number(task.budget_amount))}</td>
                <td className="number">{formatAmount(Number(task.actual_cost))}</td>
                <td className={remaining < 0 ? 'number variance bad' : 'number'}>{formatAmount(remaining)}</td>
                {manage && (
                  <td className="row-actions">
                    {task.status === 'ACTIVE'
                      ? <button type="button" className="button secondary small" disabled={busy} aria-label={t('prj.closeTask', { code: task.code })} onClick={() => void setStatus(task, 'CLOSED')}>{t('prj.close')}</button>
                      : <button type="button" className="button secondary small" disabled={busy || project.status !== 'ACTIVE'} aria-label={t('prj.reopenTask', { code: task.code })} onClick={() => void setStatus(task, 'ACTIVE')}>{t('prj.reopen')}</button>}
                  </td>
                )}
              </tr>
            );
          })}</tbody>
        </table>
      )}
      {adding && (
        <FormDialog title={t('prj.addTask')} onClose={() => setAdding(false)}>
          <form className="inline-form" onSubmit={(e) => void add(e)}>
            <label htmlFor={`${id}-code`}>{t('p4.col.code')}</label>
            <input id={`${id}-code`} name="code" maxLength={50} aria-describedby={`${id}-code-hint`} />
            <span className="muted" id={`${id}-code-hint`}>{t('prj.taskCodeEmpty')}</span>
            <label htmlFor={`${id}-name`}>{t('p4.name')}</label>
            <input id={`${id}-name`} name="name" required maxLength={255} />
            <label htmlFor={`${id}-budget`}>{t('p4.budget')}</label>
            <input id={`${id}-budget`} name="budgetAmount" type="number" min="0" step="0.0001" defaultValue="0" />
            <button className="button" type="submit" disabled={busy}>{t('prj.saveTask')}</button>
            <button className="button secondary" type="button" onClick={() => setAdding(false)}>{t('p4.cancel')}</button>
          </form>
        </FormDialog>
      )}
    </div>
  );
}

/** The task field of the cost form: the open tasks of the chosen project, or none. */
export function TaskChoice({ token, entityId, projectId }: { token: string | null; entityId: string; projectId: string }) {
  const { t } = useLocale();
  const [tasks, setTasks] = useState<ProjectTask[]>([]);
  useEffect(() => {
    if (!projectId) return;
    let current = true;
    listProjectTasks(token, entityId, projectId).then((loaded) => { if (current) setTasks(loaded.filter((x) => x.status === 'ACTIVE')); }, () => { if (current) setTasks([]); });
    return () => { current = false; };
  }, [token, entityId, projectId]);
  const shown = projectId ? tasks : [];
  return (
    <div className="field">
      <label htmlFor="taskId">{t('prj.task')}</label>
      <select id="taskId" name="taskId" disabled={shown.length === 0}>
        <option value="">{t('prj.noTask')}</option>
        {shown.map((x) => <option key={x.id} value={x.id}>{x.code} {x.name}</option>)}
      </select>
    </div>
  );
}
