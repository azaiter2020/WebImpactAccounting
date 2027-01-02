'use client';

import { Plus } from 'lucide-react';
import { errorText } from '../../../lib/api-error';
import { Fragment, FormEvent, useEffect, useState } from 'react';
import { FormDialog } from '../../../components/FormDialog';
import { ScreenMessage } from '../../../components/ScreenMessage';
import { useLocale } from '../../../components/LocaleProvider';
import { PageHeader } from '../../../components/PageHeader';
import { Sidebar } from '../../../components/Sidebar';
import { useSession } from '../../../components/SessionProvider';
import { SessionNotice } from '../../../components/SessionNotice';
import { can, canOpen } from '../../../lib/access';
import {
  PACKAGE_KEYS, PLANS, STEP_STATUS, administratorFormProblem, createTenant, editTenantForm, filterTenants, getTenantModules, inviteFirstAdministrator, lifecycleSteps,
  listTenants, moduleChanges, needsFirstAdministrator, newAdministratorForm, newTenantForm, packageState, setTenantModules, sortTenants, tenantChanges,
  tenantFormProblem, toggleModule, togglePackage, unmetModuleNeed, updateTenant,
  type AdministratorForm, type LifecycleStep, type Tenant, type TenantForm, type TenantModule, type TenantStatus,
} from '../../../lib/platform-tenants';
import { FormProblem } from '../../../components/FormProblem';

const STATUS_TONE: Record<TenantStatus, string> = { ACTIVE: 'tone-success', SUSPENDED: 'tone-warning', CANCELLED: 'tone-neutral' };

export default function PlatformTenantsPage() {
  const { token, access, session } = useSession();
  const { locale, t } = useLocale();
  // Only once the user's access is known: the screen is for platform operators.
  const allowed = access !== null && canOpen('/platform/tenants', access);
  const mayAdd = can(access, 'createTenant');
  const mayEdit = can(access, 'configureTenant');
  const mayChangeStatus = can(access, 'tenantLifecycle');
  const ownTenant = session?.user?.tenantId ?? '';
  const [tenants, setTenants] = useState<Tenant[] | null>(null);
  const [search, setSearch] = useState('');
  const [show, setShow] = useState<TenantStatus | 'all'>('all');
  const [adding, setAdding] = useState<TenantForm>(newTenantForm);
  const [addOpen, setAddOpen] = useState(false);
  const [addSubmitted, setAddSubmitted] = useState(false);
  const [editing, setEditing] = useState<{ id: string; form: TenantForm; submitted: boolean } | null>(null);
  const [inviting, setInviting] = useState<{ id: string; form: AdministratorForm; submitted: boolean } | null>(null);
  const [moduling, setModuling] = useState<{ id: string; current: TenantModule[] | null; wanted: Record<string, boolean> } | null>(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!token || !allowed) return;
    let current = true;
    listTenants(token).then(
      (loaded) => { if (current) setTenants(loaded); },
      (e: unknown) => { if (current) setError(errorText(e, t, t('ten.loadFailed'))); },
    );
    return () => { current = false; };
  }, [token, allowed, t]);

  const list = tenants ?? [];
  const shown = filterTenants(list, search, show);
  const addProblem = tenantFormProblem(adding, locale);
  const editProblem = editing ? tenantFormProblem(editing.form, locale) : null;
  const inviteProblem = inviting ? administratorFormProblem(inviting.form, locale) : null;
  const replace = (saved: Tenant) => setTenants((all) => sortTenants([...(all ?? []).filter((x) => x.id !== saved.id), saved]));
  const planLabel = (plan: string) => ((PLANS as readonly string[]).includes(plan) ? t(`ten.plan.${plan}` as 'ten.plan.STARTER') : plan);
  const statusLabel = (status: string) => t(`ten.status.${status}` as 'ten.status.ACTIVE');

  async function add(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setAddSubmitted(true);
    if (addProblem) return;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const saved = await createTenant(token, adding);
      replace(saved);
      setAdding(newTenantForm());
      setAddOpen(false);
      setAddSubmitted(false);
      setNotice(t('ten.added', { name: saved.name }));
    } catch (e) {
      setError(errorText(e, t, t('ten.addFailed')));
    } finally {
      setBusy(false);
    }
  }

  async function save(event: FormEvent<HTMLFormElement>, tenant: Tenant) {
    event.preventDefault();
    if (!editing) return;
    setEditing({ ...editing, submitted: true });
    if (editProblem) return;
    const changes = tenantChanges(tenant, editing.form);
    if (Object.keys(changes).length === 0) { setEditing(null); return; }
    await change(tenant, changes, t('ten.saved', { name: editing.form.name.trim() }));
    setEditing(null);
  }

  async function invite(event: FormEvent<HTMLFormElement>, tenant: Tenant) {
    event.preventDefault();
    if (!inviting) return;
    setInviting({ ...inviting, submitted: true });
    if (inviteProblem) return;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const sent = await inviteFirstAdministrator(token, tenant.id, inviting.form);
      replace({ ...tenant, members: 1, awaitingFirstAdministrator: true });
      setInviting(null);
      setNotice(t(sent.resent ? 'ten.inviteResent' : 'ten.inviteSent', { email: sent.email, name: tenant.name }));
    } catch (e) {
      setError(errorText(e, t, t('ten.inviteFailed')));
    } finally {
      setBusy(false);
    }
  }

  async function openModules(tenant: Tenant) {
    setError('');
    setNotice('');
    setModuling({ id: tenant.id, current: null, wanted: {} });
    try {
      const current = await getTenantModules(token, tenant.id);
      setModuling({ id: tenant.id, current, wanted: Object.fromEntries(current.map((m) => [m.key, m.on])) });
    } catch (e) {
      setModuling(null);
      setError(errorText(e, t, t('ten.modulesLoadFailed')));
    }
  }

  async function saveModules(event: FormEvent<HTMLFormElement>, tenant: Tenant) {
    event.preventDefault();
    if (!moduling?.current) return;
    const changes = moduleChanges(moduling.current, moduling.wanted);
    if (Object.keys(changes).length === 0) { setModuling(null); setNotice(t('ten.modulesUnchanged')); return; }
    setBusy(true);
    setError('');
    setNotice('');
    try {
      await setTenantModules(token, tenant.id, changes);
      setModuling(null);
      setNotice(t('ten.modulesSaved', { name: tenant.name }));
    } catch (e) {
      setError(errorText(e, t, t('ten.modulesFailed', { name: tenant.name })));
    } finally {
      setBusy(false);
    }
  }

  async function step(tenant: Tenant, which: LifecycleStep) {
    if (which !== 'reactivate' && !globalThis.confirm(t(`ten.confirm.${which}`, { name: tenant.name }))) return;
    await change(tenant, { status: STEP_STATUS[which] }, t(`ten.done.${which}`, { name: tenant.name }));
  }

  async function change(tenant: Tenant, changes: Parameters<typeof updateTenant>[2], done: string) {
    setBusy(true);
    setError('');
    setNotice('');
    try {
      replace(await updateTenant(token, tenant, changes));
      setNotice(done);
    } catch (e) {
      setError(errorText(e, t, t('ten.changeFailed', { name: tenant.name })));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="shell">
      <Sidebar active="platform-tenants" />
      <main className="main">
        <PageHeader screen="platform-tenants" title="Tenants"
          actions={allowed && mayAdd ? (
            <button type="button" className="button" onClick={() => { setError(''); setNotice(''); setAddOpen(true); }}>
              <Plus size={16} aria-hidden="true" /> {t('ten.addTitle')}
            </button>
          ) : undefined} />

        <SessionNotice needsEntity={false} />
        {access && !allowed && <p className="error">{t('plat.operatorsOnly')}</p>}
        <ScreenMessage text={error} />
        <ScreenMessage ok text={notice} />

        {allowed && mayAdd && addOpen && (
          <FormDialog title={t('ten.addTitle')} onClose={() => setAddOpen(false)}>
            <p className="muted">{t('ten.intro')}</p>
            <form className="form" onSubmit={(e) => void add(e)}>
              <TenantFields id="add" form={adding} onChange={setAdding} />
              <FormProblem problem={addSubmitted && addProblem} form="add" />
              <div className="actions">
                <button className="button" type="submit" disabled={!token || busy}>{t('ten.addButton')}</button>
                <button className="button secondary" type="button" onClick={() => setAddOpen(false)}>{t('ten.cancelEdit')}</button>
              </div>
            </form>
          </FormDialog>
        )}

        {allowed && (
          <section className="panel">
            <h2>{t('ten.listTitle')}</h2>
            <p className="muted">{t('ten.planNote')}</p>
            <div className="inline-form">
              <label htmlFor="ten-search">{t('ten.find')}</label>
              <input id="ten-search" type="search" placeholder={t('ten.findHint')} value={search} onChange={(e) => setSearch(e.target.value)} />
              <label htmlFor="ten-show">{t('ten.show')}</label>
              <select id="ten-show" value={show} onChange={(e) => setShow(e.target.value as typeof show)}>
                <option value="all">{t('ten.all')}</option>
                <option value="ACTIVE">{statusLabel('ACTIVE')}</option>
                <option value="SUSPENDED">{statusLabel('SUSPENDED')}</option>
                <option value="CANCELLED">{statusLabel('CANCELLED')}</option>
              </select>
              {tenants && <span className="muted">{t('ten.activeOf', { active: list.filter((x) => x.status === 'ACTIVE').length, total: list.length })}</span>}
            </div>
            {token && !tenants && !error && <p className="empty">{t('ten.loading')}</p>}
            {tenants && shown.length === 0 && <p className="empty">{t('ten.noMatch')}</p>}
            {shown.length > 0 && (
              <div className="table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th>{t('ten.col.name')}</th><th>{t('ten.col.plan')}</th><th>{t('ten.col.status')}</th>
                      <th>{t('ten.col.users')}</th><th>{t('ten.col.created')}</th><th aria-label={t('ten.col.actions')} />
                    </tr>
                  </thead>
                  <tbody>
                    {shown.map((x) => {
                      const own = x.id === ownTenant;
                      const steps = mayChangeStatus ? lifecycleSteps(x.status, own) : [];
                      return (
                        <Fragment key={x.id}>
                          <tr>
                            <td><strong>{x.name}</strong>{own && <span className="muted"> {t('ten.yours')}</span>}
                              {x.legalName && <div className="muted tenant-legal">{x.legalName}</div>}</td>
                            <td>{planLabel(x.plan)}</td>
                            <td><span className={`state ${STATUS_TONE[x.status]}`}>{statusLabel(x.status)}</span></td>
                            <td>{x.members === 0
                              ? <span className="muted">{t('ten.noUsers')}</span>
                              : x.awaitingFirstAdministrator ? <span className="muted">{t('ten.awaiting')}</span> : x.members}</td>
                            <td className="nowrap">{x.createdAt.slice(0, 10)}</td>
                            <td className="tenant-actions">
                              <div className="row-actions">
                                {mayChangeStatus && needsFirstAdministrator(x) && (
                                  <button className="button" type="button" disabled={busy}
                                    onClick={() => setInviting({ id: x.id, form: newAdministratorForm(locale), submitted: false })}>
                                    {t(x.members === 0 ? 'ten.inviteButton' : 'ten.inviteAgain')}
                                  </button>
                                )}
                                {mayEdit && x.status !== 'CANCELLED' && (
                                  <button className="button secondary" type="button" disabled={busy}
                                    onClick={() => setEditing({ id: x.id, form: editTenantForm(x), submitted: false })}>{t('ten.edit')}</button>
                                )}
                                <button className="button secondary" type="button" disabled={busy}
                                  onClick={() => void openModules(x)}>{t('ten.modules')}</button>
                                {steps.map((s) => (
                                  <button key={s} className={s === 'cancel' ? 'button secondary tone-text-danger' : 'button secondary'} type="button"
                                    disabled={busy} onClick={() => void step(x, s)}>{t(`ten.step.${s}`)}</button>
                                ))}
                              </div>
                            </td>
                          </tr>
                          {inviting?.id === x.id && (
                            <FormDialog title={`${t('ten.inviteButton')}: ${x.name}`} onClose={() => setInviting(null)}>
                              <form className="form" onSubmit={(e) => void invite(e, x)}>
                                <p className="muted full-line">{t('ten.inviteIntro', { name: x.name })}</p>
                                <AdministratorFields id={`invite-${x.id}`} form={inviting.form} onChange={(form) => setInviting({ ...inviting, form })} />
                                <FormProblem problem={inviting.submitted && inviteProblem} form={`invite-${x.id}`} />
                                <div className="actions">
                                  <button className="button" type="submit" disabled={busy}>{t('ten.inviteSend')}</button>
                                  <button className="button secondary" type="button" onClick={() => setInviting(null)}>{t('ten.cancelEdit')}</button>
                                </div>
                              </form>
                            </FormDialog>
                          )}
                          {moduling?.id === x.id && (
                            <FormDialog title={`${t('ten.modules')}: ${x.name}`} onClose={() => setModuling(null)}>
                              <ModulesForm tenant={x} state={moduling} mayEdit={mayEdit && x.status !== 'CANCELLED'} busy={busy}
                                onChange={(wanted) => setModuling({ ...moduling, wanted })}
                                onSubmit={(e) => void saveModules(e, x)} onCancel={() => setModuling(null)} />
                            </FormDialog>
                          )}
                          {editing?.id === x.id && (
                            <FormDialog title={`${t('ten.edit')}: ${x.name}`} onClose={() => setEditing(null)}>
                              <form className="form" onSubmit={(e) => void save(e, x)}>
                                <TenantFields id={`edit-${x.id}`} form={editing.form} onChange={(form) => setEditing({ ...editing, form })} />
                                <FormProblem problem={editing.submitted && editProblem} form={`edit-${x.id}`} />
                                <div className="actions">
                                  <button className="button" type="submit" disabled={busy}>{t('ten.save')}</button>
                                  <button className="button secondary" type="button" onClick={() => setEditing(null)}>{t('ten.cancelEdit')}</button>
                                </div>
                              </form>
                            </FormDialog>
                          )}
                        </Fragment>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        )}
      </main>
    </div>
  );
}

function ModulesForm({ tenant, state, mayEdit, busy, onChange, onSubmit, onCancel }: {
  tenant: Tenant;
  state: { current: TenantModule[] | null; wanted: Record<string, boolean> };
  mayEdit: boolean;
  busy: boolean;
  onChange: (wanted: Record<string, boolean>) => void;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
  onCancel: () => void;
}) {
  const { t } = useLocale();
  const label = (key: string) => t(`mod.${key}` as 'mod.payroll');
  if (!state.current) return <p className="empty">{t('ten.modulesLoading')}</p>;
  const current = state.current;
  const goingOff = current.filter((m) => m.on && state.wanted[m.key] === false).map((m) => label(m.key));
  const unmet = unmetModuleNeed(current, state.wanted);
  return (
    <form className="form" onSubmit={onSubmit}>
      <p className="muted full-line">{t('ten.modulesIntro', { name: tenant.name })}</p>
      <fieldset className="full-line form-group" aria-describedby={`${tenant.id}-packages`}>
        <legend>{t('pkg.title')}</legend>
        <p className="muted" id={`${tenant.id}-packages`}>{t('pkg.intro', { name: tenant.name })}</p>
        <div className="module-switches">
          {PACKAGE_KEYS.map((p) => {
            const taken = packageState(state.wanted, p);
            return (
              <label key={p} className="check-label package-choice">
                <input type="checkbox" checked={taken === 'on'} disabled={!mayEdit || busy} ref={(box) => { if (box) box.indeterminate = taken === 'some'; }}
                  onChange={(e) => onChange(togglePackage(current, state.wanted, p, e.target.checked))} />
                <span><strong>{t(`pkg.${p}`)}</strong><span className="muted">{t(`pkg.${p}.note`)}</span></span>
              </label>
            );
          })}
        </div>
      </fieldset>
      <fieldset className="full-line module-switches" aria-label={t('ten.modules')}>
        {current.map((m) => (
          <label key={m.key} className="check-label">
            <input type="checkbox" checked={state.wanted[m.key] ?? true} disabled={!mayEdit || busy}
              onChange={(e) => onChange(toggleModule(current, state.wanted, m.key, e.target.checked))} />
            <span>{label(m.key)}</span>
            {m.needs.length > 0 && <span className="muted"> · {t('ten.moduleNeeds', { module: m.needs.map(label).join(t('per.sep')) })}</span>}
          </label>
        ))}
      </fieldset>
      {goingOff.length > 0 && <p className="warning-text full-line">{t('ten.modulesOffWarning', { modules: goingOff.join(t('per.sep')), name: tenant.name })}</p>}
      {unmet && <p className="error full-line">{t('err.module_needs_module', { module: label(unmet[0]), requiredModule: label(unmet[1]) })}</p>}
      <div className="actions">
        {mayEdit && <button className="button" type="submit" disabled={busy || unmet !== null}>{t('ten.modulesSave')}</button>}
        <button className="button secondary" type="button" onClick={onCancel}>{t('ten.cancelEdit')}</button>
      </div>
    </form>
  );
}

function AdministratorFields({ id, form, onChange }: { id: string; form: AdministratorForm; onChange: (form: AdministratorForm) => void }) {
  const { t } = useLocale();
  const edit = <K extends keyof AdministratorForm>(field: K, value: AdministratorForm[K]) => onChange({ ...form, [field]: value });
  return (
    <>
      <div className="field">
        <label htmlFor={`${id}-email`}>{t('ten.adminEmail')}</label>
        <input id={`${id}-email`} type="email" required maxLength={255} autoComplete="off" value={form.email} onChange={(e) => edit('email', e.target.value)} />
      </div>
      <div className="field">
        <label htmlFor={`${id}-first`}>{t('ten.adminFirst')}</label>
        <input id={`${id}-first`} required maxLength={100} value={form.firstName} onChange={(e) => edit('firstName', e.target.value)} />
      </div>
      <div className="field">
        <label htmlFor={`${id}-last`}>{t('ten.adminLast')}</label>
        <input id={`${id}-last`} required maxLength={100} value={form.lastName} onChange={(e) => edit('lastName', e.target.value)} />
      </div>
      <div className="field">
        <label htmlFor={`${id}-language`}>{t('ten.adminLanguage')}</label>
        <select id={`${id}-language`} value={form.language} onChange={(e) => edit('language', e.target.value as AdministratorForm['language'])}>
          <option value="en">English</option>
          <option value="ar">العربية</option>
        </select>
      </div>
    </>
  );
}

function TenantFields({ id, form, onChange }: { id: string; form: TenantForm; onChange: (form: TenantForm) => void }) {
  const { t } = useLocale();
  const edit = <K extends keyof TenantForm>(field: K, value: TenantForm[K]) => onChange({ ...form, [field]: value });
  return (
    <>
      <div className="field">
        <label htmlFor={`${id}-name`}>{t('ten.col.name')}</label>
        <input id={`${id}-name`} required maxLength={255} value={form.name} onChange={(e) => edit('name', e.target.value)} />
      </div>
      <div className="field">
        <label htmlFor={`${id}-legal`}>{t('ten.col.legalName')}</label>
        <input id={`${id}-legal`} maxLength={255} value={form.legalName} onChange={(e) => edit('legalName', e.target.value)} />
      </div>
      <div className="field">
        <label htmlFor={`${id}-plan`}>{t('ten.col.plan')}</label>
        <select id={`${id}-plan`} value={form.plan} onChange={(e) => edit('plan', e.target.value as TenantForm['plan'])}>
          {PLANS.map((p) => <option key={p} value={p}>{t(`ten.plan.${p}`)}</option>)}
        </select>
      </div>
    </>
  );
}
