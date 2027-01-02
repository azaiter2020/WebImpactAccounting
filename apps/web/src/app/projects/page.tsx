'use client';

import { Plus } from 'lucide-react';
import { FormEvent, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ScreenMessage } from '../../components/ScreenMessage';
import { FormDialog } from '../../components/FormDialog';
import { ProjectProfitPanel, ProjectsPanel, TaskChoice } from '../../components/ProjectWork';
import { ProjectTimePanel } from '../../components/ProjectTime';
import { LoadProblem } from '../../components/LoadProblem';
import { useLocale } from '../../components/LocaleProvider';
import { PageHeader } from '../../components/PageHeader';
import { SessionNotice } from '../../components/SessionNotice';
import { useSession } from '../../components/SessionProvider';
import { useSeries } from '../../components/useSeries';
import { Sidebar } from '../../components/Sidebar';
import { can } from '../../lib/access';
import { typedAmount } from '../../lib/amounts';
import { errorText } from '../../lib/api-error';
import { addToEntity, newRecordKey, readEntityPart } from '../../lib/entity-calls';
import { projectName, type Project } from '../../lib/projects';
import { addressId, useAddress } from '../../lib/use-address';
import { useLoads } from '../../lib/use-loads';

const COST_TYPES = ['LABOR', 'MATERIAL', 'EXPENSE', 'OTHER'] as const;

/** The entity's projects: their costs against budget, profit, and the time recorded on them. */
export default function ProjectsPage() {
  const { token, entityId, session, access } = useSession();
  const mayRead = can(access, 'readProjects');
  // A project, or its time to approve from a day, named in the address opens on load.
  const address = useAddress();
  const linkedTime = useMemo(() => {
    const projectId = addressId(address, 'time');
    const from = address?.get('from');
    return projectId ? { projectId, from: from && /^\d{4}-\d{2}-\d{2}$/.test(from) ? from : '' } : null;
  }, [address]);
  const [projects, setProjects] = useState<Project[]>([]);
  /** Asked for and answered: an empty list is not shown before its answer. */
  const [loaded, setLoaded] = useState(false);
  // The project chosen on the cost form, whose open tasks it offers.
  const [costProject, setCostProject] = useState('');
  const [message, setMessage] = useState<{ text: string; ok: boolean } | null>(null);
  const [adding, setAdding] = useState(false);
  const [addingCost, setAddingCost] = useState(false);
  const [saving, setSaving] = useState(false);
  // One key per cost being recorded: trying again after a lost reply finds it instead of recording a second one.
  const costKey = useRef<string | null>(null);
  const { t, locale } = useLocale();
  const loads = useLoads();
  const { settle } = loads;
  const notify = (text: string, ok: boolean) => setMessage({ text, ok });

  /** Kept as it was when it cannot be loaded, and the page says so. */
  const loadProjects = useCallback(async () => {
    if (!entityId || !mayRead) return;
    const body = await settle('project-costs', readEntityPart(token, entityId, 'project-costs'), null);
    if (body) setProjects(body['projects'] ?? []);
    setLoaded(true);
  }, [entityId, token, mayRead, settle]);
  useEffect(() => { void loadProjects(); }, [loadProjects]);

  /** Posts a form to the API; on success clears it (the element is kept: React clears the event after an await). */
  async function send(event: FormEvent<HTMLFormElement>, path: string, body: Record<string, unknown>, done: (made: Record<string, unknown>) => string, failed: string) {
    event.preventDefault();
    const formElement = event.currentTarget;
    setMessage(null);
    setSaving(true);
    try {
      const made = await addToEntity(token, entityId, path, body, failed);
      costKey.current = null;
      formElement.reset();
      setAdding(false);
      setAddingCost(false);
      setMessage({ text: done(made), ok: true });
    } catch (e) {
      setMessage({ text: errorText(e, t, failed), ok: false });
      return;
    } finally {
      setSaving(false);
    }
    await loadProjects();
  }

  function submitProject(event: FormEvent<HTMLFormElement>) {
    const form = new FormData(event.currentTarget);
    return send(event, 'projects', {
      code: form.get('code'),
      name: form.get('name'),
      nameAr: form.get('nameAr') || undefined,
      startDate: form.get('startDate') || undefined,
      endDate: form.get('endDate') || undefined,
      budgetAmount: typedAmount(String(form.get('budgetAmount') ?? '')),
    }, (made) => t('p4.projectCreated', { code: String(made['code'] ?? '') }), t('p4.projectFailed'));
  }

  function submitProjectCost(event: FormEvent<HTMLFormElement>) {
    const form = new FormData(event.currentTarget);
    return send(event, 'project-costs', {
      projectId: form.get('projectId'),
      costDate: form.get('costDate'),
      costType: form.get('costType'),
      amount: typedAmount(String(form.get('amount') ?? '')),
      documentReference: form.get('documentReference') || undefined,
      ...(form.get('taskId') ? { taskId: form.get('taskId') } : {}),
      idempotencyKey: (costKey.current ??= newRecordKey()),
    }, () => t('p4.costRecorded'), t('p4.costFailed'));
  }

  const mayManageProjects = can(access, 'manageProjects');
  // Numbering series: a project added without a code takes the next one (re-read after each save).
  const projectSeries = useSeries(token, entityId, 'PROJECT', mayManageProjects, projects.length);
  const addButton = (
    <button className="button" type="button" disabled={!entityId} onClick={() => { setAdding(true); setMessage(null); }}><Plus size={16} aria-hidden="true" /> {t('p4.newProject')}</button>
  );

  return (
    <div className="shell">
      <Sidebar active="projects" />
      <main className="main">
        <PageHeader screen="projects" title="Projects" actions={mayManageProjects ? addButton : undefined} />
        <SessionNotice />
        <LoadProblem loads={loads} />
        <ScreenMessage ok={message?.ok} text={message?.text} />

        {mayRead && !loaded && entityId && <p className="muted" role="status">{t('rep.loading')}</p>}
        {mayRead && address && (loaded || !entityId) && (
          <>
            {mayManageProjects && adding && (
              <FormDialog title={t('p4.newProject')} onClose={() => setAdding(false)}>
                <form className="form" onSubmit={(e) => void submitProject(e)}>
                  <div className="field"><label htmlFor="code">{t('p4.projectCode')}</label><input id="code" name="code" required={!projectSeries}
                    placeholder={projectSeries?.next} aria-describedby={projectSeries ? 'code-hint' : undefined} />
                    {projectSeries && <span className="muted" id="code-hint">{t('dseries.leaveEmpty', { next: projectSeries.next })}</span>}</div>
                  <div className="field"><label htmlFor="name">{t('p4.name')}</label><input id="name" name="name" required /></div>
                  <div className="field"><label htmlFor="nameAr">{t('prj.nameAr')}</label><input id="nameAr" name="nameAr" dir="rtl" /></div>
                  <div className="field"><label htmlFor="startDate">{t('p4.startDate')}</label><input id="startDate" name="startDate" type="date" /></div>
                  <div className="field"><label htmlFor="endDate">{t('p4.endDate')}</label><input id="endDate" name="endDate" type="date" /></div>
                  <div className="field"><label htmlFor="budgetAmount">{t('p4.budget')}</label><input id="budgetAmount" name="budgetAmount" type="number" min="0" step="0.0001" defaultValue="0" /></div>
                  <div className="actions">
                    <button className="button" type="submit" disabled={!entityId || saving}>{t('p4.createProject')}</button>
                    <button className="button secondary" type="button" onClick={() => setAdding(false)}>{t('p4.cancel')}</button>
                  </div>
                </form>
              </FormDialog>
            )}
            <ProjectsPanel projects={projects} token={token} entityId={entityId ?? ''} manage={mayManageProjects}
              addAction={mayManageProjects ? addButton : undefined}
              onChanged={loadProjects} notify={notify} openId={addressId(address, 'project')} />
            {mayManageProjects && projects.some((p) => p.status === 'ACTIVE') && (
              <div className="actions">
                <button className="button secondary" type="button" onClick={() => { setMessage(null); setAddingCost(true); }}><Plus size={16} aria-hidden="true" /> {t('p4.recordCost')}</button>
              </div>
            )}
            {entityId && <ProjectProfitPanel token={token} entityId={entityId} />}
            {entityId && (
              <ProjectTimePanel token={token} entityId={entityId} projects={projects} userId={session?.user?.id ?? null}
                canRecord={can(access, 'recordProjectTime')} canApprove={can(access, 'approveProjectTime')} notify={notify} linked={linkedTime} />
            )}
            {mayManageProjects && addingCost && (
              <FormDialog title={t('p4.recordCost')} onClose={() => setAddingCost(false)}>
                <form className="form" onSubmit={(e) => void submitProjectCost(e)}>
                  <div className="field">
                    <label htmlFor="projectId">{t('p4.project')}</label>
                    <select id="projectId" name="projectId" required value={costProject} onChange={(e) => setCostProject(e.target.value)}>
                      <option value="">{t('p4.chooseProject')}</option>
                      {projects.filter((p) => p.status === 'ACTIVE').map((p) => <option key={p.id} value={p.id}>{p.code} {projectName(p, locale)}</option>)}
                    </select>
                  </div>
                  {entityId && <TaskChoice token={token} entityId={entityId} projectId={costProject} />}
                  <div className="field"><label htmlFor="costDate">{t('p4.costDate')}</label><input id="costDate" name="costDate" type="date" required /></div>
                  <div className="field"><label htmlFor="costType">{t('p4.costType')}</label><select id="costType" name="costType">{COST_TYPES.map((c) => <option key={c} value={c}>{t(`p4.ct.${c}`)}</option>)}</select></div>
                  <div className="field"><label htmlFor="amount">{t('p4.amount')}</label><input id="amount" name="amount" type="number" min="0" step="0.0001" required /></div>
                  <div className="field full"><label htmlFor="documentReference">{t('p4.docRef')}</label><input id="documentReference" name="documentReference" /></div>
                  <div className="actions">
                    <button className="button" type="submit" disabled={!entityId || saving}>{t('p4.recordCostButton')}</button>
                    <button className="button secondary" type="button" onClick={() => setAddingCost(false)}>{t('p4.cancel')}</button>
                  </div>
                </form>
              </FormDialog>
            )}
          </>
        )}
      </main>
    </div>
  );
}
