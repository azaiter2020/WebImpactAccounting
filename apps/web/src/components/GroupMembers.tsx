'use client';

import { FormEvent, useEffect, useState } from 'react';
import {
  METHODS, addMember, methodLabel, addMemberRequest, listMembers, memberForm, memberFormProblem, memberUpdateRequest, newMemberForm, removeMember,
  updateMember, type ConsolidationMethod, type Group, type Member, type MemberForm,
} from '../lib/consolidation';
import { errorText } from '../lib/api-error';
import type { Entity } from '../lib/session';
import { ScreenMessage } from './ScreenMessage';
import { FormDialog } from './FormDialog';
import { useLocale } from './LocaleProvider';
import { FormProblem } from './FormProblem';
import { RecordDialog } from './RecordDialog';

const percentText = (value: string) => `${value.includes('.') ? value.replace(/0+$/, '').replace(/\.$/, '') : value}%`;

/** One group's members: add, edit ownership/control/method, deactivate, remove (while nothing uses the membership). */
export function GroupMembers({ token, group, entities, canManage, onClose }: {
  token: string; group: Group; entities: Entity[]; canManage: boolean; onClose: () => void;
}) {
  const { locale, t } = useLocale();
  const [members, setMembers] = useState<Member[] | null>(null);
  const [adding, setAdding] = useState<MemberForm | null>(null);
  const [editing, setEditing] = useState<{ member: Member; form: MemberForm } | null>(null);
  const [confirmRemove, setConfirmRemove] = useState<string | null>(null);
  const [message, setMessage] = useState<{ text: string; ok: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const active = group.status === 'ACTIVE';

  async function load() {
    try {
      setMembers(await listMembers(token, group.id));
    } catch (e) {
      setMessage({ text: errorText(e, t, t('mem.loadFailed')), ok: false });
    }
  }

  useEffect(() => {
    setMembers(null);
    setAdding(null);
    setEditing(null);
    setMessage(null);
  }, [group.id]);

  // Read again with a renewed access token, keeping a member being entered.
  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token, group.id]);

  async function act(work: () => Promise<unknown>, done: string, fallback: string) {
    setBusy(true);
    setMessage(null);
    try {
      await work();
      setMessage({ text: done, ok: true });
      await load();
      return true;
    } catch (e) {
      setMessage({ text: errorText(e, t, fallback), ok: false });
      return false;
    } finally {
      setBusy(false);
    }
  }

  async function add(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!adding || memberFormProblem(adding, true, locale)) return;
    const name = entities.find((e) => e.id === adding.legalEntityId)?.name ?? t('mem.theEntity');
    if (await act(() => addMember(token, group.id, addMemberRequest(adding)), t('mem.added', { name }), t('mem.addFailed'))) setAdding(null);
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!editing || memberFormProblem(editing.form, false, locale)) return;
    const changes = memberUpdateRequest(editing.form, editing.member);
    if (Object.keys(changes).length === 0) { setEditing(null); return; }
    if (await act(() => updateMember(token, group.id, editing.member.id, changes), t('mem.saved', { name: editing.member.entity_name }), t('mem.saveFailed'))) {
      setEditing(null);
    }
  }

  const memberIds = new Set((members ?? []).map((m) => m.legal_entity_id));
  const candidates = entities.filter((e) => !memberIds.has(e.id));
  const form = adding ?? editing?.form ?? null;
  const problem = form ? memberFormProblem(form, adding !== null, locale) : null;
  const change = (field: keyof MemberForm, value: string) => {
    if (adding) setAdding({ ...adding, [field]: value });
    else if (editing) setEditing({ ...editing, form: { ...editing.form, [field]: value } });
  };

  const fields = form && (
    <>
      <div className="field">
        <label htmlFor="member-ownership">{t('mem.ownership')}</label>
        <input id="member-ownership" inputMode="decimal" value={form.ownershipPercentage} onChange={(e) => change('ownershipPercentage', e.target.value)} />
      </div>
      <div className="field">
        <label htmlFor="member-control">{t('mem.control')}</label>
        <input id="member-control" inputMode="decimal" value={form.controlPercentage} onChange={(e) => change('controlPercentage', e.target.value)} />
      </div>
      <div className="field">
        <label htmlFor="member-method">{t('grp.method')}</label>
        <select id="member-method" value={form.consolidationMethod} onChange={(e) => change('consolidationMethod', e.target.value as ConsolidationMethod)}>
          {METHODS.map((value) => <option key={value} value={value}>{methodLabel(value, locale)}</option>)}
        </select>
      </div>
      <FormProblem hint problem={problem} form="member" className="warning-text full-line" />
    </>
  );

  return (
    <RecordDialog onClose={onClose}>
      <section className="panel">
        <div className="topbar">
          <h2>{t('mem.title', { name: group.name })}</h2>
        </div>
        <ScreenMessage ok={message?.ok} text={message?.text} />
        {!active && <p className="muted">{t('mem.groupInactive')}</p>}

        {canManage && active && (
          <div className="actions">
            <button className="button" type="button" disabled={candidates.length === 0} onClick={() => { setMessage(null); setAdding(newMemberForm()); }}>{t('mem.add')}</button>
            {members && candidates.length === 0 && <span className="muted">{t('mem.allMembers')}</span>}
          </div>
        )}

        {adding && (
          <FormDialog title={t('mem.add')} onClose={() => setAdding(null)}>
            <form className="form" onSubmit={(e) => void add(e)}>
              <div className="field">
                <label htmlFor="member-entity">{t('mem.entity')}</label>
                <select id="member-entity" value={adding.legalEntityId} onChange={(e) => change('legalEntityId', e.target.value)} required>
                  <option value="">{t('mem.chooseEntity')}</option>
                  {candidates.map((e) => <option key={e.id} value={e.id}>{e.name}</option>)}
                </select>
              </div>
              {fields}
              <div className="actions">
                <button className="button" type="submit" disabled={busy || problem !== null}>{t('mem.addButton')}</button>
                <button className="button secondary" type="button" onClick={() => setAdding(null)}>{t('grp.cancel')}</button>
              </div>
            </form>
          </FormDialog>
        )}

        {editing && (
          <FormDialog title={`${t('grp.editAction')}: ${editing.member.entity_name}`} onClose={() => setEditing(null)}>
            <form className="form" onSubmit={(e) => void save(e)}>
              {fields}
              <div className="actions">
                <button className="button" type="submit" disabled={busy || problem !== null}>{t('grp.save')}</button>
                <button className="button secondary" type="button" onClick={() => setEditing(null)}>{t('grp.cancel')}</button>
              </div>
            </form>
          </FormDialog>
        )}

        {!members && !message && <p className="empty">{t('mem.loading')}</p>}
        {members && (
          <div className="table-wrap">
            <table>
              <thead>
                <tr><th>{t('mem.entity')}</th><th className="number">{t('mem.col.ownership')}</th><th className="number">{t('mem.col.control')}</th><th>{t('grp.method')}</th><th>{t('grp.col.status')}</th><th aria-label={t('grp.col.actions')} /></tr>
              </thead>
              <tbody>
                {members.length === 0 && <tr><td colSpan={6} className="empty">{t('mem.none')}</td></tr>}
                {members.map((m) => (
                  <tr key={m.id}>
                    <td>{m.entity_name}{m.is_parent && <span className="muted">{t('mem.parent')}</span>}</td>
                    <td className="number">{percentText(m.ownership_percentage)}</td>
                    <td className="number">{percentText(m.control_percentage)}</td>
                    <td>{methodLabel(m.consolidation_method, locale)}</td>
                    <td><span className="status">{m.is_active ? t('mem.active') : t('mem.inactive')}</span></td>
                    <td className="row-actions">
                      {canManage && confirmRemove === m.id && (
                        <>
                          <span className="warning-text">{t('mem.removeAsk', { name: m.entity_name })}</span>
                          <button className="button danger" type="button" disabled={busy}
                            onClick={() => void act(() => removeMember(token, group.id, m.id), t('mem.removed', { name: m.entity_name }), t('mem.removeFailed')).then(() => setConfirmRemove(null))}>
                            {t('mem.removeIt')}
                          </button>
                          <button className="link-button" type="button" onClick={() => setConfirmRemove(null)}>{t('mem.keepIt')}</button>
                        </>
                      )}
                      {canManage && confirmRemove !== m.id && (
                        <>
                          <button className="link-button" type="button" disabled={busy}
                            onClick={() => { setMessage(null); setAdding(null); setEditing({ member: m, form: memberForm(m) }); }}>{t('grp.editAction')}</button>
                          <button className="link-button" type="button" disabled={busy}
                            onClick={() => void act(() => updateMember(token, group.id, m.id, { isActive: !m.is_active }),
                              t(m.is_active ? 'mem.inactiveNow' : 'mem.activeAgain', { name: m.entity_name }),
                              t('mem.changeFailed'))}>
                            {m.is_active ? t('grp.deactivate') : t('grp.reactivate')}
                          </button>
                          <button className="link-button" type="button" disabled={busy} onClick={() => setConfirmRemove(m.id)}>{t('mem.remove')}</button>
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
    </RecordDialog>
  );
}
