'use client';

import { FormEvent, useEffect, useState } from 'react';
import {
  METHOD_TEXT, addMember, addMemberRequest, listMembers, memberForm, memberFormProblem, memberUpdateRequest, newMemberForm, removeMember,
  updateMember, type ConsolidationMethod, type Group, type Member, type MemberForm,
} from '../lib/consolidation';
import type { Entity } from '../lib/session';

const errorText = (e: unknown, fallback: string) => (e instanceof Error ? e.message : fallback);
const percentText = (value: string) => `${value.includes('.') ? value.replace(/0+$/, '').replace(/\.$/, '') : value}%`;

/** One group's members: add, edit ownership/control/method, deactivate, remove (while nothing uses the membership). */
export function GroupMembers({ token, group, entities, canManage, onClose }: {
  token: string; group: Group; entities: Entity[]; canManage: boolean; onClose: () => void;
}) {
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
      setMessage({ text: errorText(e, 'Unable to load the members'), ok: false });
    }
  }

  useEffect(() => {
    setMembers(null);
    setAdding(null);
    setEditing(null);
    setMessage(null);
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
      setMessage({ text: errorText(e, fallback), ok: false });
      return false;
    } finally {
      setBusy(false);
    }
  }

  async function add(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!adding || memberFormProblem(adding, true)) return;
    const name = entities.find((e) => e.id === adding.legalEntityId)?.name ?? 'The entity';
    if (await act(() => addMember(token, group.id, addMemberRequest(adding)), `${name} added.`, 'Unable to add the member')) setAdding(null);
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!editing || memberFormProblem(editing.form, false)) return;
    const changes = memberUpdateRequest(editing.form, editing.member);
    if (Object.keys(changes).length === 0) { setEditing(null); return; }
    if (await act(() => updateMember(token, group.id, editing.member.id, changes), `Saved ${editing.member.entity_name}.`, 'Unable to save the member')) {
      setEditing(null);
    }
  }

  const memberIds = new Set((members ?? []).map((m) => m.legal_entity_id));
  const candidates = entities.filter((e) => !memberIds.has(e.id));
  const form = adding ?? editing?.form ?? null;
  const problem = form ? memberFormProblem(form, adding !== null) : null;
  const change = (field: keyof MemberForm, value: string) => {
    if (adding) setAdding({ ...adding, [field]: value });
    else if (editing) setEditing({ ...editing, form: { ...editing.form, [field]: value } });
  };

  const fields = form && (
    <>
      <div className="field">
        <label htmlFor="member-ownership">Ownership (%)</label>
        <input id="member-ownership" inputMode="decimal" value={form.ownershipPercentage} onChange={(e) => change('ownershipPercentage', e.target.value)} />
      </div>
      <div className="field">
        <label htmlFor="member-control">Control (%)</label>
        <input id="member-control" inputMode="decimal" value={form.controlPercentage} onChange={(e) => change('controlPercentage', e.target.value)} />
      </div>
      <div className="field">
        <label htmlFor="member-method">Method</label>
        <select id="member-method" value={form.consolidationMethod} onChange={(e) => change('consolidationMethod', e.target.value as ConsolidationMethod)}>
          {Object.entries(METHOD_TEXT).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </select>
      </div>
      {problem && <p className="warning-text full-line">{problem}</p>}
    </>
  );

  return (
    <section className="panel">
      <div className="topbar">
        <h2>Members of {group.name}</h2>
        <button className="button secondary" type="button" onClick={onClose}>Close</button>
      </div>
      {message && <p className={message.ok ? 'success' : 'error'} role={message.ok ? 'status' : 'alert'}>{message.text}</p>}
      {!active && <p className="muted">This group is inactive: reactivate it to add members.</p>}

      {canManage && active && !adding && !editing && (
        <div className="actions">
          <button className="button" type="button" disabled={candidates.length === 0} onClick={() => { setMessage(null); setAdding(newMemberForm()); }}>Add a member</button>
          {members && candidates.length === 0 && <span className="muted">Every entity is already a member.</span>}
        </div>
      )}

      {adding && (
        <form className="form" onSubmit={(e) => void add(e)}>
          <div className="field">
            <label htmlFor="member-entity">Entity</label>
            <select id="member-entity" value={adding.legalEntityId} onChange={(e) => change('legalEntityId', e.target.value)} required>
              <option value="">Choose the entity</option>
              {candidates.map((e) => <option key={e.id} value={e.id}>{e.name}</option>)}
            </select>
          </div>
          {fields}
          <div className="actions">
            <button className="button" type="submit" disabled={busy || problem !== null}>Add</button>
            <button className="button secondary" type="button" onClick={() => setAdding(null)}>Cancel</button>
          </div>
        </form>
      )}

      {editing && (
        <form className="form" onSubmit={(e) => void save(e)}>
          <p className="full-line"><strong>{editing.member.entity_name}</strong></p>
          {fields}
          <div className="actions">
            <button className="button" type="submit" disabled={busy || problem !== null}>Save</button>
            <button className="button secondary" type="button" onClick={() => setEditing(null)}>Cancel</button>
          </div>
        </form>
      )}

      {!members && !message && <p className="empty">Loading the members…</p>}
      {members && (
        <div className="table-wrap">
          <table>
            <thead>
              <tr><th>Entity</th><th className="number">Ownership</th><th className="number">Control</th><th>Method</th><th>Status</th><th aria-label="Actions" /></tr>
            </thead>
            <tbody>
              {members.length === 0 && <tr><td colSpan={6} className="empty">No members yet.</td></tr>}
              {members.map((m) => (
                <tr key={m.id}>
                  <td>{m.entity_name}{m.is_parent && <span className="muted"> (parent)</span>}</td>
                  <td className="number">{percentText(m.ownership_percentage)}</td>
                  <td className="number">{percentText(m.control_percentage)}</td>
                  <td>{METHOD_TEXT[m.consolidation_method] ?? m.consolidation_method}</td>
                  <td><span className="status">{m.is_active ? 'Active' : 'Inactive'}</span></td>
                  <td className="row-actions">
                    {canManage && confirmRemove === m.id && (
                      <>
                        <span className="warning-text">Remove {m.entity_name}?</span>
                        <button className="button danger" type="button" disabled={busy}
                          onClick={() => void act(() => removeMember(token, group.id, m.id), `${m.entity_name} removed.`, 'Unable to remove the member').then(() => setConfirmRemove(null))}>
                          Remove it
                        </button>
                        <button className="link-button" type="button" onClick={() => setConfirmRemove(null)}>Keep it</button>
                      </>
                    )}
                    {canManage && confirmRemove !== m.id && (
                      <>
                        <button className="link-button" type="button" disabled={busy}
                          onClick={() => { setMessage(null); setAdding(null); setEditing({ member: m, form: memberForm(m) }); }}>Edit</button>
                        <button className="link-button" type="button" disabled={busy}
                          onClick={() => void act(() => updateMember(token, group.id, m.id, { isActive: !m.is_active }),
                            `${m.entity_name} is ${m.is_active ? 'inactive: it is left out of new consolidations and intercompany entries' : 'active again'}.`,
                            'Unable to change the member')}>
                          {m.is_active ? 'Deactivate' : 'Reactivate'}
                        </button>
                        <button className="link-button" type="button" disabled={busy} onClick={() => setConfirmRemove(m.id)}>Remove</button>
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
