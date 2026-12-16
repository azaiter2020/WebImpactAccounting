'use client';

import { errorText } from '../../../lib/api-error';
import { FormEvent, useEffect, useState } from 'react';
import { useLocale } from '../../../components/LocaleProvider';
import { PageHeader } from '../../../components/PageHeader';
import { Sidebar } from '../../../components/Sidebar';
import { useSession } from '../../../components/SessionProvider';
import { SessionNotice } from '../../../components/SessionNotice';
import { can, canOpen } from '../../../lib/access';
import {
  PLANS, STEP_STATUS, createTenant, editTenantForm, filterTenants, lifecycleSteps, listTenants, newTenantForm, sortTenants,
  tenantChanges, tenantFormProblem, updateTenant,
  type LifecycleStep, type Tenant, type TenantForm, type TenantStatus,
} from '../../../lib/platform-tenants';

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
  const [addSubmitted, setAddSubmitted] = useState(false);
  const [editing, setEditing] = useState<{ id: string; form: TenantForm; submitted: boolean } | null>(null);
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
        <PageHeader screen="platform-tenants" title="Tenants" />

        <SessionNotice needsEntity={false} />
        {access && !allowed && <p className="error">{t('plat.operatorsOnly')}</p>}
        {error && <p className="error" role="alert">{error}</p>}
        {notice && <p className="success" role="status">{notice}</p>}

        {allowed && mayAdd && (
          <section className="panel">
            <h2>{t('ten.addTitle')}</h2>
            <p className="muted">{t('ten.intro')}</p>
            <form className="form" onSubmit={(e) => void add(e)}>
              <TenantFields id="add" form={adding} onChange={setAdding} />
              {addSubmitted && addProblem && <p className="error full-line">{addProblem}</p>}
              <div className="actions">
                <button className="button" type="submit" disabled={!token || busy}>{t('ten.addButton')}</button>
              </div>
            </form>
          </section>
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
                      <th>{t('ten.col.name')}</th><th>{t('ten.col.legalName')}</th><th>{t('ten.col.plan')}</th><th>{t('ten.col.status')}</th>
                      <th>{t('ten.col.created')}</th><th aria-label={t('ten.col.actions')} />
                    </tr>
                  </thead>
                  <tbody>
                    {shown.map((x) => {
                      const own = x.id === ownTenant;
                      const steps = mayChangeStatus ? lifecycleSteps(x.status, own) : [];
                      return editing?.id === x.id ? (
                        <tr key={x.id}>
                          <td colSpan={6}>
                            <form className="form" onSubmit={(e) => void save(e, x)}>
                              <TenantFields id={`edit-${x.id}`} form={editing.form} onChange={(form) => setEditing({ ...editing, form })} />
                              {editing.submitted && editProblem && <p className="error full-line">{editProblem}</p>}
                              <div className="actions">
                                <button className="button" type="submit" disabled={busy}>{t('ten.save')}</button>
                                <button className="button secondary" type="button" onClick={() => setEditing(null)}>{t('ten.cancelEdit')}</button>
                              </div>
                            </form>
                          </td>
                        </tr>
                      ) : (
                        <tr key={x.id}>
                          <td><strong>{x.name}</strong>{own && <span className="muted"> {t('ten.yours')}</span>}</td>
                          <td>{x.legalName ?? ''}</td>
                          <td>{planLabel(x.plan)}</td>
                          <td><span className={`state ${STATUS_TONE[x.status]}`}>{statusLabel(x.status)}</span></td>
                          <td className="nowrap">{x.createdAt.slice(0, 10)}</td>
                          <td className="row-actions">
                            {mayEdit && x.status !== 'CANCELLED' && (
                              <button className="button secondary" type="button" disabled={busy || editing !== null}
                                onClick={() => setEditing({ id: x.id, form: editTenantForm(x), submitted: false })}>{t('ten.edit')}</button>
                            )}
                            {steps.map((s) => (
                              <button key={s} className={s === 'cancel' ? 'button secondary tone-text-danger' : 'button secondary'} type="button"
                                disabled={busy || editing !== null} onClick={() => void step(x, s)}>{t(`ten.step.${s}`)}</button>
                            ))}
                          </td>
                        </tr>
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
