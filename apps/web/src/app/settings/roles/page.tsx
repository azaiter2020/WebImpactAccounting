'use client';

import { Copy, Eye, KeyRound, Pencil, Plus, Trash2 } from 'lucide-react';
import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import { AppLink } from '../../../components/AppLink';
import { FormDialog } from '../../../components/FormDialog';
import { FormProblem } from '../../../components/FormProblem';
import { useLocale } from '../../../components/LocaleProvider';
import { PageHeader } from '../../../components/PageHeader';
import { ScreenMessage } from '../../../components/ScreenMessage';
import { SessionNotice } from '../../../components/SessionNotice';
import { useSession } from '../../../components/SessionProvider';
import { Sidebar } from '../../../components/Sidebar';
import { can } from '../../../lib/access';
import { errorText, hasMessage } from '../../../lib/api-error';
import { problemIn, type Problem } from '../../../lib/form-problem';
import type { MessageKey, Translate } from '../../../lib/i18n';
import {
  SENSITIVE, createRole, deleteRole, getRole, listGrantable, listRoleSummaries, newRoleForm, offered, roleFormProblem, setModule, sortRoles, updateRole, withPermissions,
  type GrantablePermission, type RoleForm, type RoleSummary,
} from '../../../lib/roles';
import { permissionGroups, permissionName, permissionText } from '../../../lib/sod-rules';
import { roleLabel } from '../../../lib/users';

const moduleLabel = (module: string, t: Translate) => (hasMessage(`sod.mod.${module}`) ? t(`sod.mod.${module}` as MessageKey) : module);

/** The window over the page: adding a role (from nothing or as a copy), changing one, or only looking at it. */
type Open = { mode: 'add' | 'edit' | 'view'; id: string | null; form: RoleForm; of?: string };

/**
 * Settings › Roles and permissions: what each role lets its people do. The system's roles are the same
 * everywhere and can only be looked at or copied; a company's own are made of the permissions ticked
 * here, down to single sensitive fields, and are given to people on the Users screen.
 */
export default function RolesPage() {
  const { token, access } = useSession();
  const { locale, t } = useLocale();
  const may = { create: can(access, 'createRole'), edit: can(access, 'editRole'), remove: can(access, 'deleteRole') };
  const [roles, setRoles] = useState<RoleSummary[] | null>(null);
  const [permissions, setPermissions] = useState<GrantablePermission[]>([]);
  const [open, setOpen] = useState<Open | null>(null);
  const [removing, setRemoving] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<Problem | string>('');
  const [notice, setNotice] = useState('');

  const load = useCallback(async () => {
    if (!token) return;
    try {
      const [loaded, known] = await Promise.all([listRoleSummaries(token), listGrantable(token)]);
      setRoles(loaded);
      setPermissions(known);
    } catch (e) {
      setError(errorText(e, t, t('rol.err.load')));
    }
  }, [token, t]);
  useEffect(() => { void load(); }, [load]);

  const label = useCallback((role: RoleSummary) => roleLabel(role, locale), [locale]);
  const shown = useMemo(() => sortRoles(roles ?? [], label), [roles, label]);

  async function run(work: () => Promise<string>) {
    setBusy(true);
    setError('');
    setNotice('');
    try {
      setNotice(await work());
      return true;
    } catch (e) {
      setError(errorText(e, t, t('rol.err.save')));
      return false;
    } finally {
      await load();
      setBusy(false);
    }
  }

  async function openRole(role: RoleSummary, mode: 'copy' | 'edit' | 'view') {
    setError('');
    setNotice('');
    setRemoving(null);
    try {
      const detail = await getRole(token, role.id);
      const grantable = new Set(permissions.map(permissionName));
      if (mode === 'copy') {
        setOpen({ mode: 'add', id: null, form: { name: t('rol.copyName', { name: label(role) }), description: '', permissions: detail.permissions.filter((p) => grantable.has(p)) } });
      } else {
        setOpen({ mode, id: role.id, of: label(role), form: { name: role.name, description: role.description ?? '', permissions: detail.permissions } });
      }
    } catch (e) {
      setError(errorText(e, t, t('rol.err.load')));
    }
  }

  async function save(event: FormEvent) {
    event.preventDefault();
    if (!open || open.mode === 'view') return;
    const problem = roleFormProblem(open.form);
    if (problem) { setError(problemIn(problem === 'rol.pv.name' ? 'name' : undefined, t(problem))); return; }
    const { id, form } = open;
    const done = await run(async () => {
      const saved = id ? await updateRole(token, id, form) : await createRole(token, form);
      return t(id ? 'rol.saved' : 'rol.added', { name: saved.name });
    });
    if (done) setOpen(null);
  }

  return (
    <div className="shell">
      <Sidebar active="roles" />
      <main className="main">
        <PageHeader screen="roles" title="Roles and permissions"
          actions={<>
            <AppLink className="button secondary" href="/users">{t('rol.toUsers')}</AppLink>
            {may.create && (
              <button className="button" type="button" disabled={!token || roles === null} aria-expanded={open?.mode === 'add'}
                onClick={() => { setError(''); setNotice(''); setOpen({ mode: 'add', id: null, form: newRoleForm(permissions) }); }}>
                <Plus size={16} aria-hidden="true" /> {t('rol.new')}
              </button>
            )}
          </>} />
        <SessionNotice needsEntity={false} />
        <FormProblem form="rol" problem={error} className="error" />
        <ScreenMessage ok text={notice} />

        {open && (
          <RoleDialog open={open} permissions={permissions} modulesOff={access?.modulesOff ?? []} busy={busy}
            onChange={(form) => setOpen({ ...open, form })} onSubmit={save} onClose={() => { setOpen(null); setError(''); }} />
        )}

        <section className="panel">
          <div className="panel-head"><h2><KeyRound size={17} aria-hidden="true" /> {t('rol.title')}</h2></div>
          {roles === null ? <p className="empty">{t('rol.loading')}</p> : (
            <div className="table-wrap">
              <table>
                <thead>
                  <tr><th>{t('rol.col.role')}</th><th>{t('rol.col.kind')}</th><th className="number">{t('rol.col.people')}</th><th className="number">{t('rol.col.permissions')}</th><th aria-label={t('rol.col.actions')} /></tr>
                </thead>
                <tbody>
                  {shown.map((role) => (
                    <tr key={role.id}>
                      <td><strong><bdi>{label(role)}</bdi></strong>{!role.isSystem && role.description && <><br /><span className="muted"><bdi>{role.description}</bdi></span></>}</td>
                      <td>{t(role.isSystem ? 'rol.kind.system' : 'rol.kind.own')}</td>
                      <td className="number">{role.users}</td>
                      <td className="number">{role.permissionCount}</td>
                      <td className="row-actions">
                        {(role.isSystem || !may.edit) && (
                          <button className="button secondary" type="button" disabled={busy} aria-label={t('rol.viewNamed', { name: label(role) })}
                            onClick={() => void openRole(role, 'view')}><Eye size={15} aria-hidden="true" /> {t('rol.view')}</button>
                        )}
                        {!role.isSystem && may.edit && (
                          <button className="button secondary" type="button" disabled={busy} aria-label={t('rol.editNamed', { name: label(role) })}
                            onClick={() => void openRole(role, 'edit')}><Pencil size={15} aria-hidden="true" /> {t('rol.edit')}</button>
                        )}
                        {may.create && role.name !== 'platform_operator' && (
                          <button className="button secondary" type="button" disabled={busy} aria-label={t('rol.copyNamed', { name: label(role) })}
                            onClick={() => void openRole(role, 'copy')}><Copy size={15} aria-hidden="true" /> {t('rol.copy')}</button>
                        )}
                        {!role.isSystem && may.remove && (
                          <button className="button secondary" type="button" disabled={busy || role.users > 0} aria-label={t('rol.removeNamed', { name: label(role) })}
                            title={role.users > 0 ? t('rol.inUse') : undefined} aria-expanded={removing === role.id}
                            onClick={() => { setError(''); setNotice(''); setRemoving(removing === role.id ? null : role.id); }}><Trash2 size={15} aria-hidden="true" /> {t('rol.remove')}</button>
                        )}
                        {removing === role.id && (
                          <div className="confirm-change">
                            <p role="alert">{t('rol.confirmRemove', { name: role.name })}</p>
                            <div className="actions">
                              <button type="button" className="button danger" disabled={busy}
                                onClick={() => { setRemoving(null); void run(async () => { await deleteRole(token, role.id); return t('rol.removed', { name: role.name }); }); }}>{t('rol.remove')}</button>
                              <button type="button" className="button secondary" onClick={() => setRemoving(null)}>{t('rol.cancel')}</button>
                            </div>
                          </div>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      </main>
    </div>
  );
}

function RoleDialog({ open, permissions, modulesOff, busy, onChange, onSubmit, onClose }: {
  open: Open; permissions: GrantablePermission[]; modulesOff: string[]; busy: boolean;
  onChange: (form: RoleForm) => void; onSubmit: (event: FormEvent) => void; onClose: () => void;
}) {
  const { t } = useLocale();
  const { form, mode } = open;
  const viewing = mode === 'view';
  const [search, setSearch] = useState('');
  const chosen = useMemo(() => new Set(form.permissions), [form.permissions]);
  const groups = useMemo(() => {
    const all = offered(permissions, modulesOff);
    return permissionGroups(viewing ? all.filter((p) => chosen.has(permissionName(p))) : all, search, (p) => permissionText(permissionName(p), t, p.description));
  }, [permissions, modulesOff, viewing, chosen, search, t]);
  const set = (next: string[]) => onChange({ ...form, permissions: next });
  const title = viewing ? open.of! : mode === 'edit' ? t('rol.editTitle', { name: open.of! }) : t('rol.new');

  return (
    <FormDialog title={title} onClose={onClose}>
      <form className="form" onSubmit={onSubmit}>
        {viewing ? <p className="muted full-line">{t('rol.viewNote')}</p> : (
          <>
            <div className="field">
              <label htmlFor="rol-name">{t('rol.name')}</label>
              <input id="rol-name" required maxLength={100} value={form.name} onChange={(e) => onChange({ ...form, name: e.target.value })} />
            </div>
            <div className="field">
              <label htmlFor="rol-description">{t('rol.description')}</label>
              <input id="rol-description" maxLength={500} value={form.description} onChange={(e) => onChange({ ...form, description: e.target.value })} />
            </div>
          </>
        )}
        <fieldset className="field full">
          <legend>{t('rol.permissions', { count: chosen.size })}</legend>
          {!viewing && <span className="note">{t('rol.permissionsNote')}</span>}
          <input type="search" aria-label={t('rol.find')} placeholder={t('rol.find')} value={search} onChange={(e) => setSearch(e.target.value)} />
          {groups.length === 0 && <p className="muted">{t('rol.noMatch')}</p>}
          {groups.map((g) => {
            const held = g.permissions.filter((p) => chosen.has(permissionName(p))).length;
            const name = moduleLabel(g.module, t);
            return (
              <details key={g.module} className="role-module" open={viewing || search.trim() !== '' || undefined}>
                <summary><strong>{name}</strong> <span className="muted">{t('rol.heldOf', { held, total: g.permissions.length })}</span></summary>
                {!viewing && !search.trim() && (
                  <div className="actions" role="group" aria-label={name}>
                    {(['none', 'see', 'all'] as const).map((level) => (
                      <button key={level} type="button" className="button secondary small" onClick={() => set(setModule(form.permissions, g.permissions, level, permissions))}>{t(`rol.level.${level}`)}</button>
                    ))}
                  </div>
                )}
                {g.permissions.map((p) => {
                  const permission = permissionName(p);
                  return (
                    <label key={p.id} className="check-label">
                      <input type="checkbox" checked={chosen.has(permission)} disabled={viewing}
                        onChange={(e) => set(withPermissions(form.permissions, [permission], e.target.checked, permissions))} />
                      <span><bdi>{permissionText(permission, t, p.description) ?? permission}</bdi></span>
                      {SENSITIVE.has(permission) && <span className="tag">{t('rol.sensitive')}</span>}
                    </label>
                  );
                })}
              </details>
            );
          })}
        </fieldset>
        <div className="actions">
          {!viewing && <button type="submit" className="button" disabled={busy}>{t('rol.save')}</button>}
          <button type="button" className="button secondary" onClick={onClose}>{t(viewing ? 'rol.close' : 'rol.cancel')}</button>
        </div>
      </form>
    </FormDialog>
  );
}
