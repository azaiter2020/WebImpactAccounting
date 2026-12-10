'use client';

import { Plus } from 'lucide-react';
import { FormEvent, Fragment, useEffect, useState } from 'react';
import { PageHeader } from '../../components/PageHeader';
import { SessionNotice } from '../../components/SessionNotice';
import { useSession } from '../../components/SessionProvider';
import { Sidebar } from '../../components/Sidebar';
import { can } from '../../lib/access';
import {
  CreateUserError, MANAGED_ELSEWHERE, listRemovedUsers, restoreUser, type RemovedUser, MIN_PASSWORD_LENGTH, STATUS_LABELS, assignableRoles, createUser, displayName, filterUsers, listRoles, listUsers,
  newUserProblem, removeBlocker, removeUser, resetBlocker, resetPassword, roleIds, roleLabel, selfLockoutWarning, updateUser, type Role, type User, type UserChanges,
} from '../../lib/users';

const message = (e: unknown, fallback: string) => (e instanceof Error ? e.message : fallback);
const EMPTY_FORM = { email: '', firstName: '', lastName: '', password: '', roles: [] as string[] };

export default function UsersPage() {
  const { token, session, access } = useSession();
  // Buttons the user's current permissions allow (all while unknown; the API decides anyway).
  const allowed = {
    create: can(access, 'createUser'), edit: can(access, 'editUser'), assign: can(access, 'assignRoles'),
    reset: can(access, 'resetPassword'), remove: can(access, 'removeUser'), restore: can(access, 'restoreUser'),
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
      (e: unknown) => { if (current) setError(message(e, 'Unable to load users')); },
    );
    return () => { current = false; };
  }, [token]);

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
      setError(message(e, fallback));
      onError?.(e);
      return false;
    } finally {
      setBusy(false);
    }
  }

  const formProblem = newUserProblem(form);

  async function submitNew(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (formProblem) { setError(formProblem); return; }
    const ok = await run(async () => {
      const created = await createUser(token, {
        email: form.email.trim().toLowerCase(), firstName: form.firstName.trim(), lastName: form.lastName.trim(), roles: form.roles,
        ...(form.password ? { password: form.password } : {}),
      });
      return form.password
        ? `${created.email} can now sign in with the password you set.`
        : `${created.email} was added without a password: they cannot sign in until one is set (npm run dev:user -- --email ${created.email}).`;
    }, 'Unable to create the user', (e) => { if (e instanceof CreateUserError && e.removedUserId) setRemovedMatch(e.removedUserId); });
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
      return `${displayName(person)} is back in this company${result.roles.length ? '' : ', with no role yet'}.`;
    }, 'Unable to re-add the user');
    if (ok) { setRestoring(null); setForm(EMPTY_FORM); }
  }

  async function save(user: User, changes: UserChanges) {
    const ok = await run(async () => {
      const updated = await updateUser(token, user.id, changes);
      return `${displayName(updated)} saved.`;
    }, 'Unable to update the user');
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
        setNotice(`${displayName(user)}'s password was reset to the one you set. They must choose their own at their next sign-in.`);
      }
    } catch (e) {
      setError(message(e, 'Unable to reset the password'));
    } finally {
      setBusy(false);
    }
  }

  async function remove(user: User) {
    const ok = await run(async () => {
      await removeUser(token, user.id);
      return `${displayName(user)} was removed from this company.`;
    }, 'Unable to remove the user');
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
    return role ? roleLabel(role) : name;
  };

  return (
    <div className="shell">
      <Sidebar active="users" />
      <main className="main">
        <PageHeader screen="users" title="Users" subtitle="The people who can sign in to this company, and the roles that decide what they can do."
          actions={<>
            <a className="button secondary" href="/external-auditors">External auditors</a>
            {allowed.create && (
              <button className="button" type="button" disabled={!token} onClick={() => { setAdding((a) => !a); setError(''); setNotice(''); }}
                aria-expanded={adding}><Plus size={16} aria-hidden="true" /> New user</button>
            )}
          </>} />

        <SessionNotice needsEntity={false} />
        {error && (
          <p className="error" role="alert">
            {error}
            {removedMatch && allowed.restore && <> <button className="button secondary" type="button" onClick={() => offerRestore(removedMatch)}>Re-add them</button></>}
          </p>
        )}
        {notice && <p className="success" role="status">{notice}</p>}

        {adding && allowed.create && (
          <section className="panel">
            <h2>New user</h2>
            <form className="form" onSubmit={submitNew}>
              <div className="field">
                <label htmlFor="nu-email">Email</label>
                <input id="nu-email" type="email" required autoComplete="off" value={form.email} onChange={(e) => setForm((f) => ({ ...f, email: e.target.value }))} />
              </div>
              <div className="field">
                <label htmlFor="nu-password">Password</label>
                <input id="nu-password" type="password" autoComplete="new-password" minLength={MIN_PASSWORD_LENGTH} value={form.password}
                  placeholder={`Optional, at least ${MIN_PASSWORD_LENGTH} characters`} onChange={(e) => setForm((f) => ({ ...f, password: e.target.value }))} />
              </div>
              <div className="field">
                <label htmlFor="nu-first">First name</label>
                <input id="nu-first" required maxLength={100} value={form.firstName} onChange={(e) => setForm((f) => ({ ...f, firstName: e.target.value }))} />
              </div>
              <div className="field">
                <label htmlFor="nu-last">Last name</label>
                <input id="nu-last" required maxLength={100} value={form.lastName} onChange={(e) => setForm((f) => ({ ...f, lastName: e.target.value }))} />
              </div>
              {allowed.assign && (
                <RolePicker idPrefix="nu" roles={assignable} selected={form.roles}
                  onChange={(ids) => setForm((f) => ({ ...f, roles: ids }))} />
              )}
              <div className="actions">
                <button className="button" type="submit" disabled={busy || Boolean(formProblem)}>Create user</button>
                <button className="button secondary" type="button" onClick={() => { setAdding(false); setForm(EMPTY_FORM); }}>Cancel</button>
              </div>
            </form>
          </section>
        )}

        <section className="panel">
          <div className="panel-head">
            <h2>{users ? `${users.length} user${users.length === 1 ? '' : 's'}` : 'Users'}</h2>
            <input type="search" aria-label="Find a user" placeholder="Find by name or email" value={search} onChange={(e) => setSearch(e.target.value)} />
          </div>
          {users && shown.length === 0 && <p className="empty">{search ? 'No user matches.' : 'This company has no users yet.'}</p>}
          {shown.length > 0 && (
            <div className="table-wrap">
              <table>
                <thead><tr><th>User</th><th>Status</th><th>Roles</th><th aria-label="Actions" /></tr></thead>
                <tbody>
                  {shown.map((user) => (
                    <Fragment key={user.id}>
                      <tr className={user.status === 'ACTIVE' ? undefined : 'muted'}>
                        <td>
                          <strong>{displayName(user)}</strong>{user.id === me && <span className="status">You</span>}
                          <br /><span className="muted">{user.email}</span>
                        </td>
                        <td>{user.status === 'ACTIVE' ? STATUS_LABELS[user.status] : <span className="status warning">{STATUS_LABELS[user.status] ?? user.status}</span>}</td>
                        <td>{user.roles.length ? user.roles.map(roleName).join(', ') : <span className="muted">No role</span>}</td>
                        <td className="row-actions">
                          {allowed.edit && (
                            <button className="button secondary" type="button" disabled={!token || busy}
                              aria-expanded={editing === user.id}
                              onClick={() => open('edit', user.id)}>Edit</button>
                          )}
                          {allowed.reset && (
                            <button className="button secondary" type="button" disabled={!token || busy}
                              aria-expanded={resetting === user.id}
                              onClick={() => open('reset', user.id)}>Reset password</button>
                          )}
                          {allowed.remove && (
                            <button className="button secondary" type="button" disabled={!token || busy}
                              aria-expanded={removing === user.id}
                              onClick={() => open('remove', user.id)}>Remove</button>
                          )}
                        </td>
                      </tr>
                      {resetting === user.id && (
                        <tr className="inline-row"><td colSpan={4}>
                          <ResetPassword user={user} blocker={resetBlocker(user, me)} busy={busy}
                            onReset={(password) => void reset(user, password)} onCancel={() => setResetting(null)} />
                        </td></tr>
                      )}
                      {removing === user.id && (
                        <tr className="inline-row"><td colSpan={4}>
                          <RemoveUser user={user} blocker={removeBlocker(user, me, users ?? [])} busy={busy}
                            onRemove={() => void remove(user)} onCancel={() => setRemoving(null)} />
                        </td></tr>
                      )}
                      {revealed?.userId === user.id && (
                        <tr className="inline-row"><td colSpan={4}>
                          <TemporaryPassword email={revealed.email} password={revealed.password} onDone={() => setRevealed(null)} />
                        </td></tr>
                      )}
                      {editing === user.id && (
                        <tr className="inline-row"><td colSpan={4}>
                          <EditUser user={user} roles={roles} assignable={assignable} canAssign={allowed.assign} me={me} busy={busy}
                            onSave={(changes) => void save(user, changes)} onCancel={() => setEditing(null)} />
                        </td></tr>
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
              <h2>Removed from this company ({removed.length})</h2>
              <button className="button secondary" type="button" aria-expanded={showRemoved} onClick={() => setShowRemoved((v) => !v)}>
                {showRemoved ? 'Hide' : 'Show'}
              </button>
            </div>
            {showRemoved && (
              <div className="table-wrap">
                <table>
                  <thead><tr><th>Person</th><th>Removed</th><th aria-label="Actions" /></tr></thead>
                  <tbody>
                    {removed.map((person) => (
                      <Fragment key={person.id}>
                        <tr className="muted">
                          <td><strong>{displayName(person)}</strong><br /><span className="muted">{person.email}</span></td>
                          <td>{new Date(person.removedAt).toLocaleString()}</td>
                          <td className="row-actions">
                            {allowed.restore && (
                              <button className="button secondary" type="button" disabled={!token || busy} aria-expanded={restoring === person.id}
                                onClick={() => { setError(''); setNotice(''); setRestoring(restoring === person.id ? null : person.id); }}>Re-add</button>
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

function RolePicker({ idPrefix, roles, selected, onChange }: {
  idPrefix: string; roles: Role[]; selected: string[]; onChange: (ids: string[]) => void;
}) {
  const toggle = (id: string, on: boolean) => onChange(on ? [...selected, id] : selected.filter((r) => r !== id));
  return (
    <fieldset className="field full role-picker">
      <legend>Roles</legend>
      {roles.map((role) => (
        <label key={role.id} htmlFor={`${idPrefix}-role-${role.id}`} title={role.description ?? undefined}>
          <input id={`${idPrefix}-role-${role.id}`} type="checkbox" checked={selected.includes(role.id)} onChange={(e) => toggle(role.id, e.target.checked)} />
          {' '}{roleLabel(role)}{!role.isSystem && <span className="muted"> (custom)</span>}
        </label>
      ))}
    </fieldset>
  );
}

function EditUser({ user, roles, assignable, canAssign, me, busy, onSave, onCancel }: {
  user: User; roles: Role[]; assignable: Role[]; canAssign: boolean; me: string | null; busy: boolean;
  onSave: (changes: UserChanges) => void; onCancel: () => void;
}) {
  const elsewhere = user.roles.filter((name) => name in MANAGED_ELSEWHERE);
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
  const warning = selfLockoutWarning(user, me, { ...(changes.status ? { status: changes.status } : {}), ...(rolesChanged ? { roleNames: selectedNames } : {}) });
  const nothing = Object.keys(changes).length === 0;

  return (
    <form className="form" onSubmit={(e) => { e.preventDefault(); if (!nothing && firstName.trim() && lastName.trim()) onSave(changes); }}>
      <div className="field">
        <label htmlFor={`fn-${user.id}`}>First name</label>
        <input id={`fn-${user.id}`} required maxLength={100} value={firstName} onChange={(e) => setFirstName(e.target.value)} />
      </div>
      <div className="field">
        <label htmlFor={`ln-${user.id}`}>Last name</label>
        <input id={`ln-${user.id}`} required maxLength={100} value={lastName} onChange={(e) => setLastName(e.target.value)} />
      </div>
      <div className="field">
        <label htmlFor={`st-${user.id}`}>Status</label>
        <select id={`st-${user.id}`} value={status} onChange={(e) => setStatus(e.target.value as typeof status)}>
          <option value="ACTIVE">Active: can sign in</option>
          <option value="SUSPENDED">Suspended: cannot sign in</option>
          <option value="LOCKED">Locked: cannot sign in</option>
        </select>
      </div>
      {canAssign && <RolePicker idPrefix={`ed-${user.id}`} roles={assignable} selected={selected} onChange={setSelected} />}
      {elsewhere.length > 0 && (
        <p className="field full muted">
          {elsewhere.map((name) => `${name.replace(/_/g, ' ')}: ${MANAGED_ELSEWHERE[name]}`).join(' ')}
          {elsewhere.includes('external_auditor') && <> <a href="/external-auditors">Manage it there.</a></>}
        </p>
      )}
      {warning && <p className="field full warning-text">{warning}</p>}
      <div className="actions">
        <button className={warning ? 'button danger' : 'button'} type="submit" disabled={busy || nothing}>Save</button>
        <button className="button secondary" type="button" onClick={onCancel}>Cancel</button>
      </div>
    </form>
  );
}

function ResetPassword({ user, blocker, busy, onReset, onCancel }: {
  user: User; blocker: string | null; busy: boolean; onReset: (password: string | undefined) => void; onCancel: () => void;
}) {
  const [mode, setMode] = useState<'generate' | 'set'>('generate');
  const [password, setPassword] = useState('');
  if (blocker) {
    return (
      <div className="inline-form">
        <span>{blocker}</span>
        <button className="button secondary" type="button" onClick={onCancel}>Close</button>
      </div>
    );
  }
  const tooShort = mode === 'set' && password.length < MIN_PASSWORD_LENGTH;
  return (
    <form className="form" onSubmit={(e) => { e.preventDefault(); if (!tooShort) onReset(mode === 'set' ? password : undefined); }}>
      <p className="field full">
        Reset <strong>{displayName(user)}</strong>&apos;s password? They are signed out everywhere, a lockout from failed sign-ins is
        {' '}cleared, and at their next sign-in they must choose a new password before doing anything else.
      </p>
      <fieldset className="field full choice">
        <legend>Temporary password</legend>
        <label><input type="radio" name={`mode-${user.id}`} checked={mode === 'generate'} onChange={() => setMode('generate')} /> Generate one (shown once, to pass on)</label>
        <label><input type="radio" name={`mode-${user.id}`} checked={mode === 'set'} onChange={() => setMode('set')} /> Set one myself</label>
      </fieldset>
      {mode === 'set' && (
        <div className="field">
          <label htmlFor={`tp-${user.id}`}>Temporary password</label>
          <input id={`tp-${user.id}`} type="password" autoComplete="new-password" minLength={MIN_PASSWORD_LENGTH} required value={password}
            placeholder={`At least ${MIN_PASSWORD_LENGTH} characters`} onChange={(e) => setPassword(e.target.value)} />
        </div>
      )}
      <div className="actions">
        <button className="button danger" type="submit" disabled={busy || tooShort}>Reset password</button>
        <button className="button secondary" type="button" onClick={onCancel}>Cancel</button>
      </div>
    </form>
  );
}

function RemoveUser({ user, blocker, busy, onRemove, onCancel }: {
  user: User; blocker: string | null; busy: boolean; onRemove: () => void; onCancel: () => void;
}) {
  if (blocker) {
    return (
      <div className="inline-form">
        <span>{blocker}</span>
        <button className="button secondary" type="button" onClick={onCancel}>Close</button>
      </div>
    );
  }
  return (
    <form className="form" onSubmit={(e) => { e.preventDefault(); onRemove(); }}>
      <p className="field full">
        Remove <strong>{displayName(user)}</strong> ({user.email}) from this company? Their roles here
        {user.roles.includes('external_auditor') && ', including the external auditor engagement,'}
        {' '}and their notifications here are deleted, and they are signed out of this company at once. Their journals, approvals
        {' '}and audit history stay, and so does their access to any other company.
      </p>
      <div className="actions">
        <button className="button danger" type="submit" disabled={busy}>Remove from company</button>
        <button className="button secondary" type="button" onClick={onCancel}>Cancel</button>
      </div>
    </form>
  );
}

function RestoreUser({ person, assignable, canAssign, initialRoles, busy, onRestore, onCancel }: {
  person: RemovedUser; assignable: Role[]; canAssign: boolean; initialRoles: string[]; busy: boolean;
  onRestore: (roleIds: string[]) => void; onCancel: () => void;
}) {
  const [selected, setSelected] = useState(canAssign ? initialRoles.filter((id) => assignable.some((r) => r.id === id)) : []);
  return (
    <form className="form" onSubmit={(e) => { e.preventDefault(); onRestore(selected); }}>
      <p className="field full">
        Re-add <strong>{displayName(person)}</strong> ({person.email}) to this company? They sign in with their existing password.
        {' '}The roles they had before are not given back: choose them again.
      </p>
      {canAssign
        ? <RolePicker idPrefix={`rs-${person.id}`} roles={assignable} selected={selected} onChange={setSelected} />
        : <p className="field full muted">They come back with no role: someone who may assign roles gives them one.</p>}
      <div className="actions">
        <button className="button" type="submit" disabled={busy}>{selected.length ? 'Re-add' : 'Re-add with no role'}</button>
        <button className="button secondary" type="button" onClick={onCancel}>Cancel</button>
      </div>
    </form>
  );
}

function TemporaryPassword({ email, password, onDone }: { email: string; password: string; onDone: () => void }) {
  const [copied, setCopied] = useState(false);
  const copy = () => {
    globalThis.navigator?.clipboard?.writeText(password).then(() => setCopied(true), () => setCopied(false));
  };
  return (
    <div className="temporary-password" role="status">
      <p>
        Temporary password for <strong>{email}</strong>. It is shown only now: pass it on privately. They will be asked to
        {' '}choose their own when they sign in.
      </p>
      <div className="inline-form">
        <code>{password}</code>
        <button className="button secondary" type="button" onClick={copy}>{copied ? 'Copied' : 'Copy'}</button>
        <button className="button" type="button" onClick={onDone}>Done</button>
      </div>
    </div>
  );
}
