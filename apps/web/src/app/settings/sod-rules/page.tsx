'use client';

import { Pencil, Plus, Power, Printer, ShieldAlert, Trash2, X } from 'lucide-react';
import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import { EmptyState } from '../../../components/EmptyState';
import { FormProblem } from '../../../components/FormProblem';
import { problemIn, type Problem } from '../../../lib/form-problem';
import { useLocale } from '../../../components/LocaleProvider';
import { PageHeader } from '../../../components/PageHeader';
import { SessionNotice } from '../../../components/SessionNotice';
import { Sidebar } from '../../../components/Sidebar';
import { useSession } from '../../../components/SessionProvider';
import { can } from '../../../lib/access';
import { errorText } from '../../../lib/api-error';
import { hasMessage } from '../../../lib/api-error';
import { roleName, type MessageKey, type Translate } from '../../../lib/i18n';
import { localToday } from '../../../lib/periods';
import {
  createSodRule, editSodForm, hasConflicts, listSodRules, listTenantPermissions, newSodForm, permissionGroups, permissionName, permissionText, removeSodRule,
  sodChanges, sodFormProblem, sodInput, updateSodRule, type Permission, type SodAppliesTo, type SodForm, type SodRule, type SodSeverity,
} from '../../../lib/sod-rules';

const APPLIES: SodAppliesTo[] = ['USER', 'ROLE', 'BOTH'];
const SEVERITIES: SodSeverity[] = ['ERROR', 'WARNING'];

const moduleLabel = (module: string, t: Translate) => (hasMessage(`sod.mod.${module}`) ? t(`sod.mod.${module}` as MessageKey) : module);

/**
 * Settings › Duty separation: permissions no one person (or role) may hold all at once,
 * such as entering a supplier invoice and releasing its payment. A blocking rule stops
 * any role being given that would complete the combination; a warning only reports.
 * Whoever already holds the combination is listed, so it can be cleared.
 */
export default function SodRulesPage() {
  const { token, access } = useSession();
  const { locale, t } = useLocale();
  const mayManage = can(access, 'manageSodRules');
  const [rules, setRules] = useState<SodRule[] | null>(null);
  const [permissions, setPermissions] = useState<Permission[]>([]);
  const [editing, setEditing] = useState<{ id: string | null; form: SodForm } | null>(null);
  const [removing, setRemoving] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<Problem | string>('');
  const [notice, setNotice] = useState('');

  const load = useCallback(async () => {
    if (!token) return;
    try {
      setRules(await listSodRules(token));
    } catch (e) {
      setError(errorText(e, t, t('sod.err.load')));
    }
  }, [token, t]);
  useEffect(() => { void load(); }, [load]);

  useEffect(() => {
    if (!token || !mayManage) return;
    listTenantPermissions(token).then(setPermissions, (e) => setError(errorText(e, t, t('sod.err.load'))));
  }, [token, mayManage, t]);

  const described = useMemo(() => new Map(permissions.map((p) => [permissionName(p), p.description])), [permissions]);
  const describe = (name: string) => permissionText(name, t, described.get(name) ?? null);

  async function run(work: () => Promise<string>) {
    setBusy(true);
    setError('');
    setNotice('');
    try {
      setNotice(await work());
      return true;
    } catch (e) {
      setError(errorText(e, t, t('sod.err.save')));
      return false;
    } finally {
      await load();
      setBusy(false);
    }
  }

  async function save(event: FormEvent) {
    event.preventDefault();
    if (!editing) return;
    const problem = sodFormProblem(editing.form);
    if (problem) {
      setError(problemIn(problem === 'sod.pv.name' ? 'name' : undefined, t(problem)));
      return;
    }
    const { id, form } = editing;
    const rule = rules?.find((r) => r.id === id);
    const done = await run(async () => {
      if (id && rule) {
        const change = sodChanges(rule, form);
        if (Object.keys(change).length > 0) await updateSodRule(token, id, change);
        return t('sod.saved', { name: form.name.trim() });
      }
      await createSodRule(token, sodInput(form));
      return t('sod.added', { name: form.name.trim() });
    });
    if (done) setEditing(null);
  }

  const people = (rule: SodRule) => rule.conflicts.users
    .map((u) => [u.firstName, u.lastName].filter(Boolean).join(' ') || u.email).join(', ');
  const roleNames = (rule: SodRule) => rule.conflicts.roles.map((r) => roleName(locale, r.name)).join(', ');

  return (
    <div className="shell">
      <Sidebar active="sod-rules" />
      <main className="main">
        <PageHeader screen="sod-rules" title="Duty separation" actionsClassName="no-print" actions={<>
          <button type="button" className="button secondary" disabled={!rules || rules.length === 0} onClick={() => globalThis.print()}>
            <Printer size={16} aria-hidden="true" /> {t('report.print')}
          </button>
          {mayManage && !editing && (
            <button type="button" className="button" onClick={() => { setEditing({ id: null, form: newSodForm() }); setError(''); setNotice(''); }}>
              <Plus size={16} aria-hidden="true" /> {t('sod.add')}
            </button>
          )}
        </>} />

        <SessionNotice needsEntity={false} />
        <FormProblem problem={error} form="sod" className="error" />
        {notice && <p className="success" role="status">{notice}</p>}

        {editing && (
          <div className="no-print"><RuleFormPanel
            form={editing.form} isNew={editing.id === null} permissions={permissions} busy={busy}
            onChange={(form) => { setEditing({ ...editing, form }); setError(''); }} onSubmit={save} onClose={() => setEditing(null)}
          /></div>
        )}

        <section className="panel">
          <h2>{t('sod.listTitle')}</h2>
          <p className="muted">{t('sod.intro')}</p>
          {rules && rules.length > 0 && (
            <p className="print-only muted">
              {t('sod.printSummary', { date: localToday(new Date()), count: String(rules.length), on: String(rules.filter((r) => r.isActive).length) })}
            </p>
          )}
          {rules === null && !error && <p className="muted">{t('sod.loading')}</p>}
          {rules?.length === 0 && <EmptyState icon={ShieldAlert} title={t('sod.none')}>{t('sod.noneBody')}</EmptyState>}
          {rules && rules.length > 0 && (
            <ul className="key-list sod-list">
              {rules.map((rule) => (
                <li key={rule.id}>
                  <div className="key-row">
                    <ShieldAlert size={18} aria-hidden="true" className="key-icon" />
                    <span className="key-name">
                      <strong>
                        <bdi>{rule.name}</bdi>
                        <span className={rule.severity === 'ERROR' ? 'status danger' : 'status warning'}>
                          {t(rule.severity === 'ERROR' ? 'sod.blocks' : 'sod.warns')}
                        </span>
                        {!rule.isActive && <span className="status muted-status">{t('sod.off')}</span>}
                      </strong>
                      {rule.description && <span><bdi>{rule.description}</bdi></span>}
                      <span className="muted">{t(`sod.applies.${rule.appliesTo}`)}</span>
                      <span className="tag-row">
                        {rule.permissions.map((p) => (
                          <span key={p} className="tag" title={p}><bdi>{describe(p) ?? p}</bdi></span>
                        ))}
                      </span>
                      {hasConflicts(rule) ? (
                        <>
                          {rule.conflicts.users.length > 0 && <span className="warning-text">{t('sod.heldByPeople', { names: people(rule) })}</span>}
                          {rule.conflicts.roles.length > 0 && <span className="warning-text">{t('sod.heldByRoles', { names: roleNames(rule) })}</span>}
                        </>
                      ) : <span className="muted">{t('sod.clear')}</span>}
                    </span>
                  </div>
                  {mayManage && (
                    <div className="actions hook-actions no-print">
                      <button type="button" className="button secondary" disabled={busy || editing !== null}
                        onClick={() => { setEditing({ id: rule.id, form: editSodForm(rule) }); setError(''); setNotice(''); }}>
                        <Pencil size={15} aria-hidden="true" /> {t('sod.edit')}
                      </button>
                      <button type="button" className="button secondary" disabled={busy}
                        onClick={() => void run(async () => {
                          await updateSodRule(token, rule.id, { isActive: !rule.isActive });
                          return t(rule.isActive ? 'sod.switchedOff' : 'sod.switchedOn', { name: rule.name });
                        })}>
                        <Power size={15} aria-hidden="true" /> {t(rule.isActive ? 'sod.switchOff' : 'sod.switchOn')}
                      </button>
                      <button type="button" className="icon-button" disabled={busy} aria-label={t('sod.removeName', { name: rule.name })}
                        onClick={() => setRemoving(rule.id)}>
                        <Trash2 size={16} aria-hidden="true" />
                      </button>
                    </div>
                  )}
                  {removing === rule.id && (
                    <div className="confirm-change no-print">
                      <p role="alert">{t('sod.confirmRemove', { name: rule.name })}</p>
                      <div className="actions">
                        <button type="button" className="button danger" disabled={busy}
                          onClick={() => { setRemoving(null); void run(async () => { await removeSodRule(token, rule.id); return t('sod.removed', { name: rule.name }); }); }}>
                          {t('sod.remove')}
                        </button>
                        <button type="button" className="button secondary" onClick={() => setRemoving(null)}>{t('sod.cancel')}</button>
                      </div>
                    </div>
                  )}
                </li>
              ))}
            </ul>
          )}
        </section>
      </main>
    </div>
  );
}

function RuleFormPanel({ form, isNew, permissions, busy, onChange, onSubmit, onClose }: {
  form: SodForm; isNew: boolean; permissions: Permission[]; busy: boolean;
  onChange: (form: SodForm) => void; onSubmit: (event: FormEvent) => void; onClose: () => void;
}) {
  const { t } = useLocale();
  const [search, setSearch] = useState('');
  const groups = useMemo(() => permissionGroups(permissions, search, (p) => permissionText(permissionName(p), t, p.description)), [permissions, search, t]);
  const chosen = new Set(form.permissions);
  const toggle = (name: string, on: boolean) =>
    onChange({ ...form, permissions: on ? [...form.permissions, name] : form.permissions.filter((p) => p !== name) });

  return (
    <section className="panel" aria-labelledby="sod-form-title">
      <div className="panel-head">
        <h2 id="sod-form-title">{t(isNew ? 'sod.add' : 'sod.editTitle')}</h2>
        <button type="button" className="icon-button" aria-label={t('sod.close')} onClick={onClose}><X size={18} aria-hidden="true" /></button>
      </div>
      <form className="form" onSubmit={onSubmit}>
        <div className="field">
          <label htmlFor="sod-name">{t('sod.name')}</label>
          <input id="sod-name" required maxLength={255} value={form.name} onChange={(e) => onChange({ ...form, name: e.target.value })} />
        </div>
        <div className="field">
          <label htmlFor="sod-applies">{t('sod.appliesTo')}</label>
          <select id="sod-applies" value={form.appliesTo} onChange={(e) => onChange({ ...form, appliesTo: e.target.value as SodAppliesTo })}>
            {APPLIES.map((a) => <option key={a} value={a}>{t(`sod.appliesOpt.${a}`)}</option>)}
          </select>
        </div>
        <div className="field full">
          <label htmlFor="sod-desc">{t('sod.description')}</label>
          <input id="sod-desc" maxLength={2000} value={form.description} onChange={(e) => onChange({ ...form, description: e.target.value })} />
        </div>
        <fieldset className="field full">
          <legend>{t('sod.severity')}</legend>
          {SEVERITIES.map((s) => (
            <label key={s} className="check-label sod-choice">
              <input type="radio" name="sod-severity" checked={form.severity === s} onChange={() => onChange({ ...form, severity: s })} />
              {' '}{t(`sod.severityOpt.${s}`)}
            </label>
          ))}
          <label className="check-label sod-choice">
            <input type="checkbox" checked={form.isActive} onChange={(e) => onChange({ ...form, isActive: e.target.checked })} />
            {' '}{t('sod.active')}
          </label>
        </fieldset>
        <fieldset className="field full">
          <legend>{t('sod.permissions', { count: chosen.size })}</legend>
          <span className="note">{t('sod.permissionsNote')}</span>
          {chosen.size > 0 && (
            <span className="tag-row">
              {[...chosen].sort().map((p) => (
                <button key={p} type="button" className="tag sod-chosen" dir="ltr" aria-label={t('sod.unchoose', { name: p })} onClick={() => toggle(p, false)}>
                  {p} <X size={12} aria-hidden="true" />
                </button>
              ))}
            </span>
          )}
          <input type="search" aria-label={t('sod.find')} placeholder={t('sod.find')} value={search} onChange={(e) => setSearch(e.target.value)} />
          <div className="sod-picker">
            {groups.length === 0 && <p className="muted">{t('sod.noMatch')}</p>}
            {groups.map((g) => (
              <div key={g.module} className="sod-group">
                <strong>{moduleLabel(g.module, t)}</strong>
                {g.permissions.map((p) => {
                  const name = permissionName(p);
                  return (
                    <label key={p.id} className="check-label sod-permission">
                      <input type="checkbox" checked={chosen.has(name)} onChange={(e) => toggle(name, e.target.checked)} />
                      <code dir="ltr">{name}</code>
                      {permissionText(name, t, p.description) && <span className="muted"><bdi>{permissionText(name, t, p.description)}</bdi></span>}
                    </label>
                  );
                })}
              </div>
            ))}
          </div>
        </fieldset>
        <div className="actions">
          <button type="button" className="button secondary" onClick={onClose}>{t('sod.cancel')}</button>
          <button type="submit" className="button" disabled={busy}>{t('sod.save')}</button>
        </div>
      </form>
    </section>
  );
}
