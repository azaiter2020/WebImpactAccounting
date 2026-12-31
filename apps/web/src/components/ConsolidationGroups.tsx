'use client';

import { Plus } from 'lucide-react';
import Link from 'next/link';
import { FormEvent, useEffect, useState } from 'react';
import { can } from '../lib/access';
import { errorText, readApiError } from '../lib/api-error';
import {
  METHODS, groupForm, groupFormProblem, groupLockReason, groupUpdateRequest, listGroups, updateGroup,
  methodLabel, type ConsolidationMethod, type Group, type GroupForm,
} from '../lib/consolidation';
import { listCurrencies, type Currency } from '../lib/currencies';
import { listEntities, type Entity } from '../lib/session';
import { ScreenMessage } from './ScreenMessage';
import { FormDialog } from './FormDialog';
import { CurrencySelect } from './CurrencySelect';
import { GroupMembers } from './GroupMembers';
import { LoadProblem } from './LoadProblem';
import { useLocale } from './LocaleProvider';
import { useSession } from './SessionProvider';
import { useLoads } from '../lib/use-loads';
import { FormProblem } from './FormProblem';


/** Consolidation groups: create, list, edit, deactivate and reactivate. */
export function ConsolidationGroups() {
  const { token, entityId, access } = useSession();
  const { locale, t } = useLocale();
  const canManage = can(access, 'manageGroups');
  const [groups, setGroups] = useState<Group[]>([]);
  const [entities, setEntities] = useState<Entity[]>([]);
  const [currencies, setCurrencies] = useState<Currency[]>([]);
  const [editing, setEditing] = useState<{ group: Group; form: GroupForm } | null>(null);
  /** The group whose members are shown. */
  const [membersOf, setMembersOf] = useState<string | null>(null);
  const [message, setMessage] = useState<{ text: string; ok: boolean } | null>(null);
  const [adding, setAdding] = useState(false);
  const [busy, setBusy] = useState(false);

  async function load() {
    if (!token) return;
    try {
      setGroups(await listGroups(token));
    } catch (e) {
      setMessage({ text: errorText(e, t, t('grp.loadFailed')), ok: false });
    }
  }

  const loads = useLoads();
  const { watch } = loads;

  useEffect(() => {
    if (!token) return;
    let current = true;
    void load();
    watch('listEntities', listEntities(token).then((list) => { if (current) setEntities(list); }));
    watch('listCurrencies', listCurrencies(token).then((list) => { if (current) setCurrencies(list); }));
    return () => { current = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token, watch]);

  const entityName = (id: string) => entities.find((e) => e.id === id)?.name ?? id;

  async function createGroup(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setMessage(null);
    const element = event.currentTarget;
    const form = new FormData(element);
    setBusy(true);
    try {
      const response = await fetch('/api/v1/consolidation/groups', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
        body: JSON.stringify({
          parentEntityId: form.get('parentEntityId'),
          name: form.get('name'),
          functionalCurrency: form.get('functionalCurrency'),
          consolidationMethod: form.get('consolidationMethod'),
        }),
      });
      if (!response.ok) throw await readApiError(response, t('grp.createFailed'));
      element.reset();
      setAdding(false);
      setMessage({ text: t('grp.created', { name: String(form.get('name')) }), ok: true });
    } catch (e) {
      setMessage({ text: errorText(e, t, t('grp.createFailed')), ok: false });
      return;
    } finally {
      setBusy(false);
    }
    await load();
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!editing || groupFormProblem(editing.form, locale)) return;
    const changes = groupUpdateRequest(editing.form, editing.group);
    setBusy(true);
    setMessage(null);
    try {
      if (Object.keys(changes).length > 0) await updateGroup(token, editing.group.id, changes);
      setMessage({ text: t('grp.saved', { name: editing.form.name.trim() }), ok: true });
      setEditing(null);
      await load();
    } catch (e) {
      setMessage({ text: errorText(e, t, t('grp.saveFailed')), ok: false });
    } finally {
      setBusy(false);
    }
  }

  async function setStatus(group: Group, status: Group['status']) {
    setBusy(true);
    setMessage(null);
    try {
      await updateGroup(token, group.id, { status });
      setMessage({ text: t(status === 'ACTIVE' ? 'grp.activeAgain' : 'grp.inactiveNow', { name: group.name }), ok: true });
      if (editing?.group.id === group.id) setEditing(null);
      await load();
    } catch (e) {
      setMessage({ text: errorText(e, t, t('grp.changeFailed')), ok: false });
    } finally {
      setBusy(false);
    }
  }

  const change = (field: keyof GroupForm, value: string) =>
    setEditing((e) => (e ? { ...e, form: { ...e.form, [field]: value } } : e));
  const form = editing?.form;
  const lock = editing ? groupLockReason(editing.group, locale) : null;
  const problem = form ? groupFormProblem(form, locale) : null;
  const currencyText = (c: Currency) => `${c.code} ${locale === 'ar' && c.nameAr ? c.nameAr : c.nameEn}`;
  // The group's own currency stays choosable even if the company no longer uses it.
  const currencyOptions = form && !currencies.some((c) => c.code === form.functionalCurrency)
    ? [...currencies.map((c) => ({ code: c.code, label: currencyText(c) })), { code: form.functionalCurrency, label: t('grp.noLongerUsed', { code: form.functionalCurrency }) }]
    : currencies.map((c) => ({ code: c.code, label: currencyText(c) }));

  return (
    <>
      <section className="cards">
        <div className="card"><h2>{t('grp.groups')}</h2><strong>{groups.length}</strong></div>
        <div className="card"><h2>{t('grp.activeGroups')}</h2><strong>{groups.filter((g) => g.status === 'ACTIVE').length}</strong></div>
        <div className="card"><h2>{t('grp.runs')}</h2><strong>{groups.reduce((sum, g) => sum + (g.runs ?? 0), 0)}</strong></div>
      </section>
      <LoadProblem loads={loads} />
      <ScreenMessage ok={message?.ok} text={message?.text} />

      {canManage && adding && (
        <FormDialog title={t('grp.new')} onClose={() => setAdding(false)}>
          <form className="form" onSubmit={(e) => void createGroup(e)}>
            <div className="field">
              <label htmlFor="parentEntityId">{t('grp.parent')}</label>
              <select id="parentEntityId" name="parentEntityId" key={entityId} defaultValue={entityId || undefined} required>
                {entities.map((e) => <option key={e.id} value={e.id}>{e.name}</option>)}
              </select>
            </div>
            <div className="field"><label htmlFor="name">{t('grp.name')}</label><input id="name" name="name" required maxLength={255} /></div>
            <CurrencySelect id="functionalCurrency" name="functionalCurrency" label={t('grp.currency')} />
            <div className="field">
              <label htmlFor="consolidationMethod">{t('grp.method')}</label>
              <select id="consolidationMethod" name="consolidationMethod">
                {METHODS.map((value) => <option key={value} value={value}>{methodLabel(value, locale)}</option>)}
              </select>
            </div>
            <div className="actions">
              <button className="button" type="submit" disabled={busy}>{t('grp.create')}</button>
              <button className="button secondary" type="button" onClick={() => setAdding(false)}>{t('grp.cancel')}</button>
            </div>
          </form>
        </FormDialog>
      )}

      {editing && form && (
        <FormDialog title={t('grp.edit', { name: editing.group.name })} onClose={() => setEditing(null)}>
          <form className="form" onSubmit={(e) => void save(e)}>
            <div className="field">
              <label htmlFor="group-name">{t('grp.name')}</label>
              <input id="group-name" value={form.name} maxLength={255} onChange={(e) => change('name', e.target.value)} required />
            </div>
            <div className="field">
              <label htmlFor="group-parent">{t('grp.parent')}</label>
              <select id="group-parent" value={form.parentEntityId} disabled={lock !== null} onChange={(e) => change('parentEntityId', e.target.value)}>
                {!entities.some((e) => e.id === form.parentEntityId) && <option value={form.parentEntityId}>{form.parentEntityId}</option>}
                {entities.map((e) => <option key={e.id} value={e.id}>{e.name}</option>)}
              </select>
            </div>
            <div className="field">
              <label htmlFor="group-currency">{t('grp.currency')}</label>
              <select id="group-currency" value={form.functionalCurrency} disabled={lock !== null} onChange={(e) => change('functionalCurrency', e.target.value)}>
                {currencyOptions.map((c) => <option key={c.code} value={c.code}>{c.label}</option>)}
              </select>
              <span className="muted">{t('csel.only')} <Link href="/currencies">{t('csel.more')}</Link>.</span>
            </div>
            <div className="field">
              <label htmlFor="group-method">{t('grp.method')}</label>
              <select id="group-method" value={form.consolidationMethod} disabled={lock !== null}
                onChange={(e) => change('consolidationMethod', e.target.value as ConsolidationMethod)}>
                {METHODS.map((value) => <option key={value} value={value}>{methodLabel(value, locale)}</option>)}
              </select>
            </div>
            {lock && <p className="muted full-line">{lock}</p>}
            <FormProblem hint problem={problem} form="group" className="warning-text full-line" />
            <div className="actions">
              <button className="button" type="submit" disabled={busy || problem !== null}>{t('grp.save')}</button>
              <button className="button secondary" type="button" onClick={() => setEditing(null)}>{t('grp.cancel')}</button>
            </div>
          </form>
        </FormDialog>
      )}

      {membersOf && groups.some((g) => g.id === membersOf) && (
        <GroupMembers token={token} group={groups.find((g) => g.id === membersOf)!} entities={entities} canManage={canManage}
          onClose={() => setMembersOf(null)} />
      )}

      <section className="panel">
        <div className="panel-head">
          <h2>{t('grp.groups')}</h2>
          {canManage && (
            <button className="button" type="button" onClick={() => { setMessage(null); setAdding(true); }}><Plus size={16} aria-hidden="true" /> {t('grp.new')}</button>
          )}
        </div>
        <div className="table-wrap">
          <table>
            <thead>
              <tr><th>{t('grp.col.name')}</th><th>{t('grp.parent')}</th><th>{t('grp.col.currency')}</th><th>{t('grp.method')}</th><th className="number">{t('grp.col.runs')}</th><th>{t('grp.col.status')}</th><th aria-label={t('grp.col.actions')} /></tr>
            </thead>
            <tbody>
              {groups.length === 0 && <tr><td colSpan={7} className="empty">{t('grp.none')}</td></tr>}
              {groups.map((g) => (
                <tr key={g.id}>
                  <td>{g.name}</td>
                  <td>{entityName(g.parent_entity_id)}</td>
                  <td>{g.functional_currency}</td>
                  <td>{methodLabel(g.consolidation_method, locale)}</td>
                  <td className="number">{g.runs ?? 0}</td>
                  <td><span className="status">{g.status === 'ACTIVE' ? t('grp.active') : t('grp.inactive')}</span></td>
                  <td className="row-actions">
                    <button className="link-button" type="button" onClick={() => setMembersOf(g.id)}>{t('grp.members')}</button>
                    {canManage && (
                      <>
                        <button className="link-button" type="button" disabled={busy}
                          onClick={() => { setMessage(null); setEditing({ group: g, form: groupForm(g) }); }}>{t('grp.editAction')}</button>
                        {g.status === 'ACTIVE'
                          ? <button className="link-button" type="button" disabled={busy} onClick={() => void setStatus(g, 'INACTIVE')}>{t('grp.deactivate')}</button>
                          : <button className="link-button" type="button" disabled={busy} onClick={() => void setStatus(g, 'ACTIVE')}>{t('grp.reactivate')}</button>}
                      </>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </>
  );
}
