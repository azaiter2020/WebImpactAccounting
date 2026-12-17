'use client';

import { FolderKanban } from 'lucide-react';
import { Fragment, useState, type ReactNode } from 'react';
import { formatAmount } from '../lib/amounts';
import { errorText } from '../lib/api-error';
import { budgetUse, changeProject, listProjectCosts, projectName, type Project, type ProjectCost } from '../lib/projects';
import { EmptyState } from './EmptyState';
import { useLocale } from './LocaleProvider';

/** Projects with budget, spending and status; each opens to its costs, and a manager can close or reopen it. */
export function ProjectsPanel({ projects, token, entityId, manage, addAction, onChanged, notify }: {
  projects: Project[]; token: string | null; entityId: string; manage: boolean; addAction?: ReactNode;
  onChanged: () => Promise<void>; notify: (text: string, ok: boolean) => void;
}) {
  const { t, locale } = useLocale();
  const [open, setOpen] = useState<string | null>(null);
  const [costs, setCosts] = useState<Record<string, ProjectCost[] | 'failed'>>({});
  const [busy, setBusy] = useState(false);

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
                  <tr className={open === project.id ? 'selected' : undefined}>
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
                    <tr className="inline-row"><td colSpan={7}>
                      {shown === undefined && <p className="muted">{t('prj.loadingCosts')}</p>}
                      {shown === 'failed' && <p className="error">{t('prj.err.costs')}</p>}
                      {Array.isArray(shown) && shown.length === 0 && <p className="muted">{t('prj.noCosts')}</p>}
                      {Array.isArray(shown) && shown.length > 0 && (
                        <table className="project-costs">
                          <thead><tr><th>{t('p4.costDate')}</th><th>{t('p4.costType')}</th><th>{t('p4.docRef')}</th><th>{t('prj.col.by')}</th><th className="number">{t('p4.amount')}</th></tr></thead>
                          <tbody>{shown.map((c) => (
                            <tr key={c.id}>
                              <td className="date-range">{c.cost_date}</td>
                              <td>{t(`p4.ct.${c.cost_type}`)}</td>
                              <td>{c.document_reference ?? ''}</td>
                              <td>{c.created_by_name ?? ''}</td>
                              <td className="number">{formatAmount(Number(c.amount))}</td>
                            </tr>
                          ))}</tbody>
                        </table>
                      )}
                      <p className="muted project-note">{t('prj.memoNote')}</p>
                    </td></tr>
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
