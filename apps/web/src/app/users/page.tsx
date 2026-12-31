'use client';

import { errorText } from '../../lib/api-error';
import { Plus, Printer } from 'lucide-react';
import Link from 'next/link';
import { FormEvent, Fragment, useEffect, useState } from 'react';
import { FormDialog } from '../../components/FormDialog';
import { ScreenMessage } from '../../components/ScreenMessage';
import { AppLink } from '../../components/AppLink';
import { useLocale } from '../../components/LocaleProvider';
import { PageHeader } from '../../components/PageHeader';
import { USER_ACCESS_HREF } from '../../lib/user-access-print';
import { SessionNotice } from '../../components/SessionNotice';
import { useSession } from '../../components/SessionProvider';
import { Sidebar } from '../../components/Sidebar';
import { can } from '../../lib/access';
import { checkSodRoles, permissionText, type SodConflict } from '../../lib/sod-rules';
import {
  CreateUserError, MANAGED_ELSEWHERE, listRemovedUsers, restoreUser, type RemovedUser, MIN_PASSWORD_LENGTH, assignableRoles, createUser, displayName, filterUsers, listRoles, listUsers,
  emailUnconfirmed, invitationPending, newUserProblem, removeBlocker, removeUser, resendInvitation, resetBlocker, resetPassword, roleIds, roleLabel, selfLockoutWarning, updateUser, managedElsewhere, statusLabel, type Role, type User, type UserChanges,
} from '../../lib/users';

const EMPTY_FORM = { email: '', firstName: '', lastName: '', password: '', roles: [] as string[] };

export default function UsersPage() {
  const { token, session, access } = useSession();
  const { locale, t } = useLocale();
  // Buttons the user's current permissions allow (all while unknown; the API decides anyway).
  const allowed = {
    create: can(access, 'createUser'), edit: can(access, 'editUser'), assign: can(access, 'assignRoles'),
    reset: can(access, 'resetPassword'), remove: can(access, 'removeUser'), restore: can(access, 'restoreUser'),
    activity: can(access, 'readAudit'),
  };
  const me = session?.user?.id ?? null;
  const [users, setUsers] = useState<User[] | null>(null);
  const [roles, setRoles] = useState<Role[]>([]);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const [search, setSearch] = useState('');
  const [editing, setEditing] = useState<string | null>(null);
  const [resetting, setResetting] = useState<string | null>(null);
  const [removing, setRemoving] = useState<string | null>(null);
  // A generated temporary password, shown once until dismissed.
  const [revealed, setRevealed] = useState<{ userId: string; email: string; password: string } | null>(null);
  const [adding, setAdding] = useState(false);
  const [removed, setRemoved] = useState<RemovedUser[]>([]);
  const [showRemoved, setShowRemoved] = useState(false);
  const [restoring, setRestoring] = useState<string | null>(null);
  // Set when the new-user form's email belongs to someone removed from this company.
  const [removedMatch, setRemovedMatch] = useState<string | null>(null);
  const [form, setForm] = useState(EMPTY_FORM);

  async function reload() {
    const [loadedUsers, loadedRoles, loadedRemoved] = await Promise.all([listUsers(token), listRoles(token), listRemovedUsers(token)]);
    setUsers(loadedUsers);
    setRoles(loadedRoles);
    setRemoved(loadedRemoved);
  }

  useEffect(() => {
    if (!token) return;
    let current = true;
    Promise.all([listUsers(token), listRoles(token), listRemovedUsers(token)]).then(
      ([loadedUsers, loadedRoles, loadedRemoved]) => {
        if (current) { setUsers(loadedUsers); setRoles(loadedRoles); setRemoved(loadedRemoved); }
      },
      (e: unknown) => { if (current) setError(errorText(e, t, t('usr.err.load'))); },
    );
    return () => { current = false; };
  }, [token, t]);

  async function run(work: () => Promise<string>, fallback: string, onError?: (e: unknown) => void) {
    setBusy(true);
    setError('');
    setRemovedMatch(null);
    setNotice('');
    try {
      setNotice(await work());
      await reload();
      return true;
    } catch (e) {
      setError(errorText(e, t, fallback));
      onError?.(e);
      return false;
    } finally {
      setBusy(false);
    }
  }

  const formProblem = newUserProblem(form, locale);

  async function submitNew(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (formProblem) { setError(formProblem); return; }
    const ok = await run(async () => {
      const created = await createUser(token, {
        email: form.email.trim().toLowerCase(), firstName: form.firstName.trim(), lastName: form.lastName.trim(), roles: form.roles,
        ...(form.password ? { password: form.password } : {}),
      });
      if (created.invited) return t('usr.createdInvited', { email: created.email });
      return form.password
        ? t('usr.createdWithPassword', { email: created.email })
        : t('usr.createdNoPassword', { email: created.email });
    }, t('usr.err.create'), (e) => { if (e instanceof CreateUserError && e.removedUserId) setRemovedMatch(e.removedUserId); });
    if (ok) { setForm(EMPTY_FORM); setAdding(false); }
  }

  /** Opens the re-add panel for a removed person, keeping the roles picked in the new-user form. */
  function offerRestore(id: string) {
    setAdding(false);
    setShowRemoved(true);
    setRestoring(id);
    setError('');
    setNotice('');
    setRemovedMatch(null);
  }

  async function restore(person: RemovedUser, roleIdList: string[]) {
    const ok = await run(async () => {
      const result = await restoreUser(token, person.id, roleIdList);
      return t(result.roles.length ? 'usr.restored' : 'usr.restoredNoRole', { name: displayName(person) });
    }, t('usr.err.restore'));
    if (ok) { setRestoring(null); setForm(EMPTY_FORM); }
  }

  async function invite(user: User) {
    await run(async () => {
      await resendInvitation(token, user.id);
      return t('usr.invitationSent', { email: user.email });
    }, t('usr.err.invite'));
  }

  async function save(user: User, changes: UserChanges) {
    const ok = await run(async () => {
      const updated = await updateUser(token, user.id, changes);
      return t('usr.saved', { name: displayName(updated) });
    }, t('usr.err.update'));
    if (ok) setEditing(null);
  }

  async function reset(user: User, password: string | undefined) {
    setBusy(true);
    setError('');
    setNotice('');
    setRevealed(null);
    try {
      const result = await resetPassword(token, user.id, password);
      setResetting(null);
      if (result.temporaryPassword) {
        setRevealed({ userId: user.id, email: user.email, password: result.temporaryPassword });
      } else {
        setNotice(t('usr.resetToSet', { name: displayName(user) }));
      }
    } catch (e) {
      setError(errorText(e, t, t('usr.err.reset')));
    } finally {
      setBusy(false);
    }
  }

  async function remove(user: User) {
    const ok = await run(async () => {
      await removeUser(token, user.id);
      return t('usr.removed', { name: displayName(user) });
    }, t('usr.err.remove'));
    if (ok) setRemoving(null);
  }

  // One inline panel per row at a time.
  function open(panel: 'edit' | 'reset' | 'remove', id: string) {
    setError('');
    setNotice('');
    setEditing(panel === 'edit' && editing !== id ? id : null);
    setResetting(panel === 'reset' && resetting !== id ? id : null);
    setRemoving(panel === 'remove' && removing !== id ? id : null);
  }

  const assignable = assignableRoles(roles);
  const shown = users ? filterUsers(users, search) : [];
  const roleName = (name: string) => {
    const role = roles.find((r) => r.name === name);
    return role ? roleLabel(role, locale) : name;
  };

  return (
    <div className="shell">
      <Sidebar active="users" />
      <main className="main">
        <PageHeader screen="users" title="Users"
          actions={<>
            <AppLink className="button secondary" href="/external-auditors">{t('usr.externalAuditors')}</AppLink>
            <Link className="button secondary" href={USER_ACCESS_HREF}><Printer size={16} aria-hidden="true" /> {t('uaprint.link')}</Link>
            {allowed.create && (
              <button className="button" type="button" disabled={!token} onClick={() => { setAdding((a) => !a); setError(''); setNotice(''); }}
                aria-expanded={adding}><Plus size={16} aria-hidden="true" /> {t('usr.new')}</button>
            )}
          </>} />

        <SessionNotice needsEntity={false} />
        {error && (
          <ScreenMessage text={error}>
            {removedMatch && allowed.restore && <> <button className="button secondary" type="button" onClick={() => offerRestore(removedMatch)}>{t('usr.readd')}</button></>}
          </ScreenMessage>
        )}
        <ScreenMessage ok text={notice} />

        {adding && allowed.create && (
          <FormDialog title={t('usr.new')} onClose={() => { setAdding(false); setForm(EMPTY_FORM); }}>
            <form className="form" onSubmit={submitNew}>
              <div className="field">
                <label htmlFor="nu-email">{t('usr.email')}</label>
                <input id="nu-email" type="email" required autoComplete="off" value={form.email} onChange={(e) => setForm((f) => ({ ...f, email: e.target.value }))} />
              </div>
              <div className="field">
                <label htmlFor="nu-password">{t('usr.password')}</label>
                <input id="nu-password" type="password" autoComplete="new-password" minLength={MIN_PASSWORD_LENGTH} value={form.password}
                  placeholder={t('usr.passwordOptional', { n: MIN_PASSWORD_LENGTH })} onChange={(e) => setForm((f) => ({ ...f, password: e.target.value }))} />
              </div>
              <div className="field">
                <label htmlFor="nu-first">{t('usr.firstName')}</label>
                <input id="nu-first" required maxLength={100} value={form.firstName} onChange={(e) => setForm((f) => ({ ...f, firstName: e.target.value }))} />
              </div>
              <div className="field">
                <label htmlFor="nu-last">{t('usr.lastName')}</label>
                <input id="nu-last" required maxLength={100} value={form.lastName} onChange={(e) => setForm((f) => ({ ...f, lastName: e.target.value }))} />
              </div>
              {allowed.assign && (
                <RolePicker idPrefix="nu" roles={assignable} selected={form.roles}
                  onChange={(ids) => setForm((f) => ({ ...f, roles: ids }))} />
              )}
              <div className="actions">
                <button className="button" type="submit" disabled={busy || Boolean(formProblem)}>{t('usr.create')}</button>
                <button className="button secondary" type="button" onClick={() => { setAdding(false); setForm(EMPTY_FORM); }}>{t('usr.cancel')}</button>
              </div>
            </form>
          </FormDialog>
        )}

        <section className="panel">
          <div className="panel-head">
            <h2>{users ? t(users.length === 1 ? 'usr.countOne' : 'usr.countMany', { n: users.length }) : t('usr.users')}</h2>
            <input type="search" aria-label={t('usr.find')} placeholder={t('usr.findHint')} value={search} onChange={(e) => setSearch(e.target.value)} />
          </div>
          {users && shown.length === 0 && <p className="empty">{search ? t('usr.noMatch') : t('usr.none')}</p>}
          {shown.length > 0 && (
            <div className="table-wrap">
              <table>
                <thead><tr><th>{t('usr.col.user')}</th><th>{t('usr.col.status')}</th><th>{t('usr.col.roles')}</th><th aria-label={t('usr.col.actions')} /></tr></thead>
                <tbody>
                  {shown.map((user) => (
                    <Fragment key={user.id}>
                      <tr className={user.status === 'ACTIVE' ? undefined : 'muted'}>
                        <td>
                          <strong>{displayName(user)}</strong>{user.id === me && <span className="status">{t('usr.you')}</span>}
                          <br /><span className="muted">{user.email}</span>
                        </td>
                        <td>
                          {user.status === 'ACTIVE' ? statusLabel(user.status, locale) : <span className="status warning">{statusLabel(user.status, locale)}</span>}
                          {invitationPending(user) && <><br /><span className="status">{t('usr.invited')}</span></>}
                          {emailUnconfirmed(user) && <><br /><span className="status muted">{t('usr.emailUnconfirmed')}</span></>}
                        </td>
                        <td>{user.roles.length ? user.roles.map(roleName).join(t('per.sep')) : <span className="muted">{t('usr.noRole')}</span>}</td>
                        <td className="row-actions">
                          {allowed.create && invitationPending(user) && (
                            <button className="button secondary" type="button" disabled={!token || busy}
                              onClick={() => void invite(user)}>{t('usr.inviteAgain')}</button>
                          )}
                          {allowed.edit && (
                            <button className="button secondary" type="button" disabled={!token || busy}
                              aria-expanded={editing === user.id}
                              onClick={() => open('edit', user.id)}>{t('usr.edit')}</button>
                          )}
                          {allowed.reset && (
                            <button className="button secondary" type="button" disabled={!token || busy}
                              aria-expanded={resetting === user.id}
                              onClick={() => open('reset', user.id)}>{t('usr.resetPassword')}</button>
                          )}
                          {allowed.remove && (
                            <button className="button secondary" type="button" disabled={!token || busy}
                              aria-expanded={removing === user.id}
                              onClick={() => open('remove', user.id)}>{t('usr.remove')}</button>
                          )}
                          {allowed.activity && (
                            <Link className="button secondary" href={`/audit?actorId=${encodeURIComponent(user.id)}`}>{t('usr.activity')}</Link>
                          )}
                        </td>
                      </tr>
                      {resetting === user.id && (
                        <tr className="inline-row"><td colSpan={4}>
                          <ResetPassword user={user} blocker={resetBlocker(user, me, locale)} busy={busy}
                            onReset={(password) => void reset(user, password)} onCancel={() => setResetting(null)} />
                        </td></tr>
                      )}
                      {removing === user.id && (
                        <tr className="inline-row"><td colSpan={4}>
                          <RemoveUser user={user} blocker={removeBlocker(user, me, users ?? [], locale)} busy={busy}
                            onRemove={() => void remove(user)} onCancel={() => setRemoving(null)} />
                        </td></tr>
                      )}
                      {revealed?.userId === user.id && (
                        <tr className="inline-row"><td colSpan={4}>
                          <TemporaryPassword email={revealed.email} password={revealed.password} onDone={() => setRevealed(null)} />
                        </td></tr>
                      )}
                      {editing === user.id && (
                          <EditUser user={user} roles={roles} assignable={assignable} canAssign={allowed.assign} me={me} busy={busy}
                            onSave={(changes) => void save(user, changes)} onCancel={() => setEditing(null)} />
                      )}
                    </Fragment>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>

        {removed.length > 0 && (
          <section className="panel">
            <div className="panel-head">
              <h2>{t('usr.removedTitle', { n: removed.length })}</h2>
              <button className="button secondary" type="button" aria-expanded={showRemoved} onClick={() => setShowRemoved((v) => !v)}>
                {showRemoved ? t('usr.hide') : t('usr.show')}
              </button>
            </div>
            {showRemoved && (
              <div className="table-wrap">
                <table>
                  <thead><tr><th>{t('usr.col.person')}</th><th>{t('usr.col.removed')}</th><th aria-label={t('usr.col.actions')} /></tr></thead>
                  <tbody>
                    {removed.map((person) => (
                      <Fragment key={person.id}>
                        <tr className="muted">
                          <td><strong>{displayName(person)}</strong><br /><span className="muted">{person.email}</span></td>
                          <td>{new Date(person.removedAt).toLocaleString()}</td>
                          <td className="row-actions">
                            {allowed.restore && (
                              <button className="button secondary" type="button" disabled={!token || busy} aria-expanded={restoring === person.id}
                                onClick={() => { setError(''); setNotice(''); setRestoring(restoring === person.id ? null : person.id); }}>{t('usr.readdButton')}</button>
                            )}
                          </td>
                        </tr>
                        {restoring === person.id && (
                          <tr className="inline-row"><td colSpan={3}>
                            <RestoreUser person={person} assignable={assignable} canAssign={allowed.assign} initialRoles={form.roles} busy={busy}
                              onRestore={(ids) => void restore(person, ids)} onCancel={() => setRestoring(null)} />
                          </td></tr>
                        )}
                      </Fragment>
                    ))}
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

function RolePicker({ idPrefix, roles, selected, onChange, alsoHeld = [] }: {
  idPrefix: string; roles: Role[]; selected: string[]; onChange: (ids: string[]) => void;
  /** Roles the person keeps that are managed elsewhere (they count towards duty separation). */
  alsoHeld?: string[];
}) {
  const toggle = (id: string, on: boolean) => onChange(on ? [...selected, id] : selected.filter((r) => r !== id));
  const { locale, t } = useLocale();
  return (
    <fieldset className="field full role-picker">
      <legend>{t('usr.roles')}</legend>
      {roles.map((role) => (
        <label key={role.id} htmlFor={`${idPrefix}-role-${role.id}`} title={role.description ?? undefined}>
          <input id={`${idPrefix}-role-${role.id}`} type="checkbox" checked={selected.includes(role.id)} onChange={(e) => toggle(role.id, e.target.checked)} />
          {' '}{roleLabel(role, locale)}{!role.isSystem && <span className="muted">{t('usr.custom')}</span>}
        </label>
      ))}
      <SodWarnings roleIds={[...selected, ...alsoHeld]} />
    </fieldset>
  );
}

/**
 * The duty separation rules one person holding these roles would break: a blocking rule means
 * saving will be refused; a warning is flagged for review before saving.
 */
function SodWarnings({ roleIds }: { roleIds: string[] }) {
  const { token } = useSession();
  const { t } = useLocale();
  const key = [...new Set(roleIds)].sort().join();
  const [conflicts, setConflicts] = useState<SodConflict[]>([]);
  useEffect(() => {
    const ids = key ? key.split(',') : [];
    let live = true;
    if (!token || ids.length === 0) {
      setConflicts([]);
      return;
    }
    const timer = setTimeout(() => {
      checkSodRoles(token, ids).then((found) => { if (live) setConflicts(found); }, () => { if (live) setConflicts([]); });
    }, 200);
    return () => { live = false; clearTimeout(timer); };
  }, [token, key]);
  if (conflicts.length === 0) return null;
  const named = (c: SodConflict) => c.permissions.map((p) => permissionText(p, t, p) ?? p).join(t('per.sep'));
  return (
    <div className="sod-warnings" role="status">
      {conflicts.map((c) => (
        <p key={c.id} className={c.severity === 'ERROR' ? 'tone-text-danger' : 'warning-text'}>
          {t(c.severity === 'ERROR' ? 'sod.check.blocks' : 'sod.check.warns', { rule: `\u2068${c.name}\u2069`, permissions: named(c) })}
        </p>
      ))}
    </div>
  );
}

function EditUser({ user, roles, assignable, canAssign, me, busy, onSave, onCancel }: {
  user: User; roles: Role[]; assignable: Role[]; canAssign: boolean; me: string | null; busy: boolean;
  onSave: (changes: UserChanges) => void; onCancel: () => void;
}) {
  const elsewhere = user.roles.filter((name) => name in MANAGED_ELSEWHERE);
  const { locale, t } = useLocale();
  const [firstName, setFirstName] = useState(user.firstName);
  const [lastName, setLastName] = useState(user.lastName);
  const [status, setStatus] = useState(user.status === 'PENDING_VERIFICATION' ? 'ACTIVE' : user.status);
  const [selected, setSelected] = useState(roleIds(user.roles.filter((name) => !(name in MANAGED_ELSEWHERE)), roles));

  const selectedNames = [...roles.filter((r) => selected.includes(r.id)).map((r) => r.name), ...elsewhere];
  const rolesChanged = [...selected].sort().join() !== [...roleIds(user.roles.filter((n) => !(n in MANAGED_ELSEWHERE)), roles)].sort().join();
  const changes: UserChanges = {
    ...(firstName.trim() !== user.firstName ? { firstName: firstName.trim() } : {}),
    ...(lastName.trim() !== user.lastName ? { lastName: lastName.trim() } : {}),
    ...(status !== user.status ? { status } : {}),
    ...(rolesChanged ? { roles: selected } : {}),
  };
  const warning = selfLockoutWarning(user, me, { ...(changes.status ? { status: changes.status } : {}), ...(rolesChanged ? { roleNames: selectedNames } : {}) }, locale);
  const nothing = Object.keys(changes).length === 0;

  return (
    <FormDialog title={`${t('usr.edit')}: ${displayName(user)}`} onClose={onCancel}>
      <form className="form" onSubmit={(e) => { e.preventDefault(); if (!nothing && firstName.trim() && lastName.trim()) onSave(changes); }}>
        <div className="field">
          <label htmlFor={`fn-${user.id}`}>{t('usr.firstName')}</label>
          <input id={`fn-${user.id}`} required maxLength={100} value={firstName} onChange={(e) => setFirstName(e.target.value)} />
        </div>
        <div className="field">
          <label htmlFor={`ln-${user.id}`}>{t('usr.lastName')}</label>
          <input id={`ln-${user.id}`} required maxLength={100} value={lastName} onChange={(e) => setLastName(e.target.value)} />
        </div>
        <div className="field">
          <label htmlFor={`st-${user.id}`}>{t('usr.status')}</label>
          <select id={`st-${user.id}`} value={status} onChange={(e) => setStatus(e.target.value as typeof status)}>
            <option value="ACTIVE">{t('usr.opt.ACTIVE')}</option>
            <option value="SUSPENDED">{t('usr.opt.SUSPENDED')}</option>
            <option value="LOCKED">{t('usr.opt.LOCKED')}</option>
          </select>
        </div>
        {canAssign && <RolePicker idPrefix={`ed-${user.id}`} roles={assignable} selected={selected} onChange={setSelected} alsoHeld={roleIds(elsewhere, roles)} />}
        {elsewhere.length > 0 && (
          <p className="field full muted">
            {elsewhere.map((name) => `${roleLabel({ name, description: null }, locale)}: ${managedElsewhere(name, locale)}`).join(' ')}
            {elsewhere.includes('external_auditor') && <> <AppLink href="/external-auditors">{t('usr.manageThere')}</AppLink></>}
          </p>
        )}
        {warning && <p className="field full warning-text">{warning}</p>}
        <div className="actions">
          <button className={warning ? 'button danger' : 'button'} type="submit" disabled={busy || nothing}>{t('usr.save')}</button>
          <button className="button secondary" type="button" onClick={onCancel}>{t('usr.cancel')}</button>
        </div>
      </form>
    </FormDialog>
  );
}

function ResetPassword({ user, blocker, busy, onReset, onCancel }: {
  user: User; blocker: string | null; busy: boolean; onReset: (password: string | undefined) => void; onCancel: () => void;
}) {
  const [mode, setMode] = useState<'generate' | 'set'>('generate');
  const { t } = useLocale();
  const [password, setPassword] = useState('');
  if (blocker) {
    return (
      <div className="inline-form">
        <span>{blocker}</span>
        <button className="button secondary" type="button" onClick={onCancel}>{t('usr.close')}</button>
      </div>
    );
  }
  const tooShort = mode === 'set' && password.length < MIN_PASSWORD_LENGTH;
  return (
    <form className="form" onSubmit={(e) => { e.preventDefault(); if (!tooShort) onReset(mode === 'set' ? password : undefined); }}>
      <p className="field full">
        <strong>{t('usr.resetAsk', { name: displayName(user) })}</strong> {t('usr.resetExplain')}
      </p>
      <fieldset className="field full choice">
        <legend>{t('usr.tempPassword')}</legend>
        <label><input type="radio" name={`mode-${user.id}`} checked={mode === 'generate'} onChange={() => setMode('generate')} /> {t('usr.generate')}</label>
        <label><input type="radio" name={`mode-${user.id}`} checked={mode === 'set'} onChange={() => setMode('set')} /> {t('usr.setMyself')}</label>
      </fieldset>
      {mode === 'set' && (
        <div className="field">
          <label htmlFor={`tp-${user.id}`}>{t('usr.tempPassword')}</label>
          <input id={`tp-${user.id}`} type="password" autoComplete="new-password" minLength={MIN_PASSWORD_LENGTH} required value={password}
            placeholder={t('usr.atLeast', { n: MIN_PASSWORD_LENGTH })} onChange={(e) => setPassword(e.target.value)} />
        </div>
      )}
      <div className="actions">
        <button className="button danger" type="submit" disabled={busy || tooShort}>{t('usr.resetPassword')}</button>
        <button className="button secondary" type="button" onClick={onCancel}>{t('usr.cancel')}</button>
      </div>
    </form>
  );
}

function RemoveUser({ user, blocker, busy, onRemove, onCancel }: {
  user: User; blocker: string | null; busy: boolean; onRemove: () => void; onCancel: () => void;
}) {
  const { t } = useLocale();
  if (blocker) {
    return (
      <div className="inline-form">
        <span>{blocker}</span>
        <button className="button secondary" type="button" onClick={onCancel}>{t('usr.close')}</button>
      </div>
    );
  }
  return (
    <form className="form" onSubmit={(e) => { e.preventDefault(); onRemove(); }}>
      <p className="field full">
        <strong>{t('usr.removeAsk', { name: displayName(user), email: user.email })}</strong>
        {' '}{t(user.roles.includes('external_auditor') ? 'usr.removeExplainAuditor' : 'usr.removeExplain')}
      </p>
      <div className="actions">
        <button className="button danger" type="submit" disabled={busy}>{t('usr.removeFromCompany')}</button>
        <button className="button secondary" type="button" onClick={onCancel}>{t('usr.cancel')}</button>
      </div>
    </form>
  );
}

function RestoreUser({ person, assignable, canAssign, initialRoles, busy, onRestore, onCancel }: {
  person: RemovedUser; assignable: Role[]; canAssign: boolean; initialRoles: string[]; busy: boolean;
  onRestore: (roleIds: string[]) => void; onCancel: () => void;
}) {
  const { t } = useLocale();
  const [selected, setSelected] = useState(canAssign ? initialRoles.filter((id) => assignable.some((r) => r.id === id)) : []);
  return (
    <form className="form" onSubmit={(e) => { e.preventDefault(); onRestore(selected); }}>
      <p className="field full">
        <strong>{t('usr.readdAsk', { name: displayName(person), email: person.email })}</strong> {t('usr.readdExplain')}
      </p>
      {canAssign
        ? <RolePicker idPrefix={`rs-${person.id}`} roles={assignable} selected={selected} onChange={setSelected} />
        : <p className="field full muted">{t('usr.readdNoAssign')}</p>}
      <div className="actions">
        <button className="button" type="submit" disabled={busy}>{selected.length ? t('usr.readdButton') : t('usr.readdNoRole')}</button>
        <button className="button secondary" type="button" onClick={onCancel}>{t('usr.cancel')}</button>
      </div>
    </form>
  );
}

function TemporaryPassword({ email, password, onDone }: { email: string; password: string; onDone: () => void }) {
  const [copied, setCopied] = useState(false);
  const { t } = useLocale();
  const copy = () => {
    globalThis.navigator?.clipboard?.writeText(password).then(() => setCopied(true), () => setCopied(false));
  };
  return (
    <div className="temporary-password" role="status">
      <p>
        <strong>{t('usr.tempFor', { email })}</strong> {t('usr.tempExplain')}
      </p>
      <div className="inline-form">
        <code>{password}</code>
        <button className="button secondary" type="button" onClick={copy}>{copied ? t('usr.copied') : t('usr.copy')}</button>
        <button className="button" type="button" onClick={onDone}>{t('usr.done')}</button>
      </div>
    </div>
  );
}
