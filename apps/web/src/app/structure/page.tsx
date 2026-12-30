'use client';

import { errorText } from '../../lib/api-error';
import { useToday } from '../../lib/use-today';
import { Archive, ArchiveRestore, Pencil, Plus, Printer, X } from 'lucide-react';
import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import { useLocale } from '../../components/LocaleProvider';
import { PageHeader } from '../../components/PageHeader';
import { SessionNotice } from '../../components/SessionNotice';
import { Sidebar } from '../../components/Sidebar';
import { useSession } from '../../components/SessionProvider';
import { can } from '../../lib/access';
import {
  KIND_RULES, STRUCTURE_KINDS, changedFields, createBody, createStructureItem, departmentChoices, emptyStructureForm, formFromItem,
  itemName, listStructure, sortItems, structureFormProblem, updateStructureItem,
  type StructureForm, type StructureItem, type StructureKind,
} from '../../lib/structure';
import { TabList } from '../../components/TabList';
import { FormProblem } from '../../components/FormProblem';
import type { Problem } from '../../lib/form-problem';


/** The add/edit form: `editing` is the item changed, null when adding one. */
type Editor = { editing: StructureItem | null; form: StructureForm };
type Lists = Record<StructureKind, StructureItem[] | null>;

export default function StructurePage() {
  const { token, entityId, access } = useSession();
  const { locale, t } = useLocale();
  const [kind, setKind] = useState<StructureKind>('branches');
  const today = useToday();
  const [lists, setLists] = useState<Lists>({ branches: null, departments: null, cost_centers: null, profit_centers: null });
  const [editor, setEditor] = useState<Editor | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<Problem | string>('');
  const [notice, setNotice] = useState('');
  const branch = kind === 'branches';
  const canAdd = can(access, branch ? 'addBranch' : 'addDimension');
  const canEdit = can(access, branch ? 'editBranch' : 'editDimension');
  const rules = KIND_RULES[kind];

  const load = useCallback(async (which: readonly StructureKind[]) => {
    if (!token || !entityId) return;
    const loaded = await Promise.all(which.map(async (k) => [k, await listStructure(token, entityId, k)] as const));
    setLists((current) => ({ ...current, ...Object.fromEntries(loaded) }));
  }, [token, entityId]);

  useEffect(() => {
    load(STRUCTURE_KINDS).catch((e: unknown) => setError(errorText(e, t, t('str.err.load'))));
  }, [load, t]);

  const departments = useMemo(() => lists.departments ?? [], [lists.departments]);
  const items = lists[kind];
  const shown = useMemo(() => (items ? sortItems(items) : null), [items]);
  const departmentName = (id: string | null) => {
    const found = id ? departments.find((d) => d.id === id) : null;
    return found ? `${found.code ? `${found.code} · ` : ''}${itemName(found, locale)}` : '—';
  };

  function switchKind(next: StructureKind) {
    setKind(next);
    setEditor(null);
    setError('');
    setNotice('');
  }

  function open(next: Editor | null) {
    setEditor(next);
    setError('');
    setNotice('');
  }

  async function save(event: FormEvent) {
    event.preventDefault();
    if (!editor || !entityId) return;
    const problem = structureFormProblem(kind, editor.form, departments, editor.editing, locale);
    if (problem) { setError(problem); return; }
    setBusy(true);
    setError('');
    try {
      const name = editor.form.name.trim();
      if (editor.editing) {
        const change = changedFields(kind, editor.editing, editor.form);
        if (Object.keys(change).length > 0) await updateStructureItem(token, entityId, kind, editor.editing.id, change);
        setNotice(t('str.saved', { name }));
      } else {
        await createStructureItem(token, entityId, kind, createBody(kind, editor.form));
        setNotice(t('str.added', { name }));
      }
      setEditor(null);
      await load([kind]);
    } catch (e) {
      setError(errorText(e, t, t('str.err.save')));
    } finally {
      setBusy(false);
    }
  }

  async function setActive(item: StructureItem, isActive: boolean) {
    if (!entityId) return;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      await updateStructureItem(token, entityId, kind, item.id, { isActive });
      setNotice(t(isActive ? 'str.reactivated' : 'str.retiredDone', { name: itemName(item, locale) }));
      await load([kind]);
    } catch (e) {
      setError(errorText(e, t, t('str.err.save')));
    } finally {
      setBusy(false);
    }
  }

  const set = <K extends keyof StructureForm>(key: K, value: StructureForm[K]) =>
    setEditor((current) => (current ? { ...current, form: { ...current.form, [key]: value } } : current));
  const otherName = (item: StructureItem) => (locale === 'ar' ? (item.nameAr ? item.name : null) : item.nameAr);
  const choices = editor ? departmentChoices(kind, departments, editor.editing) : [];

  return (
    <div className="shell">
      <Sidebar active="structure" />
      <main className="main">
        <PageHeader screen="structure" title="Company structure" actionsClassName="no-print" actions={<>
          <button type="button" className="button secondary" disabled={!shown || shown.length === 0} onClick={() => globalThis.print()}>
            <Printer size={16} aria-hidden="true" /> {t('report.print')}
          </button>
          {canAdd && entityId && (
            <button type="button" className="button" onClick={() => open({ editing: null, form: emptyStructureForm() })}>
              <Plus size={16} aria-hidden="true" /> {t(`str.new.${kind}`)}
            </button>
          )}
        </>} />

        <SessionNotice />
        <FormProblem problem={error} form="str" className="error" />
        {notice && <p className="success" role="status">{notice}</p>}

        {editor && (
          <section className="panel no-print" aria-labelledby="str-form-title">
            <div className="panel-head">
              <h2 id="str-form-title">{editor.editing ? t('str.edit', { name: itemName(editor.editing, locale) }) : t(`str.new.${kind}`)}</h2>
              <button type="button" className="icon-button" aria-label={t('str.close')} onClick={() => setEditor(null)}><X size={18} aria-hidden="true" /></button>
            </div>
            <form className="form" onSubmit={save}>
              {rules.code !== 'none' && (
                <div className="field">
                  <label htmlFor="str-code">{t(rules.code === 'required' ? 'str.code' : 'str.codeOptional')}</label>
                  <input id="str-code" dir="ltr" maxLength={50} required={rules.code === 'required'} value={editor.form.code} onChange={(e) => set('code', e.target.value)} />
                </div>
              )}
              <div className="field">
                <label htmlFor="str-name">{t('str.nameEn')}</label>
                <input id="str-name" dir="ltr" required maxLength={255} value={editor.form.name} onChange={(e) => set('name', e.target.value)} />
              </div>
              <div className="field">
                <label htmlFor="str-name-ar">{t('str.nameAr')}</label>
                <input id="str-name-ar" dir="rtl" maxLength={255} value={editor.form.nameAr} onChange={(e) => set('nameAr', e.target.value)} />
              </div>
              {rules.department && (
                <div className="field">
                  <label htmlFor="str-dept">{t(kind === 'departments' ? 'str.parent' : 'str.department')}</label>
                  <select id="str-dept" value={editor.form.departmentId} onChange={(e) => set('departmentId', e.target.value)}>
                    <option value="">{t('str.noDepartment')}</option>
                    {choices.map((d) => <option key={d.id} value={d.id}>{d.code ? `${d.code} · ` : ''}{itemName(d, locale)}</option>)}
                  </select>
                </div>
              )}
              <div className="actions">
                <button type="button" className="button secondary" onClick={() => setEditor(null)}>{t('str.cancel')}</button>
                <button type="submit" className="button" disabled={busy}>{busy ? t('str.saving') : editor.editing ? t('str.save') : t('str.add')}</button>
              </div>
            </form>
          </section>
        )}

        <section className="panel">
          <div className="toolbar">
            <h2 className="print-only">{t(`str.kind.${kind}`)}{today && ` · ${t('lst.printAsOf', { date: today })}`}</h2>
            <TabList className="tabs no-print" aria-label={t('page.structure')}>
              {STRUCTURE_KINDS.map((k) => (
                <button key={k} type="button" role="tab" aria-selected={kind === k} className={kind === k ? 'tab active' : 'tab'} onClick={() => switchKind(k)}>
                  {t(`str.kind.${k}`)} <span className="tab-count">{lists[k]?.filter((i) => i.isActive).length ?? '…'}</span>
                </button>
              ))}
            </TabList>
          </div>
          <p className="muted no-print">{t('str.retireNote')}</p>
          {token && entityId && !shown && !error && <p className="empty">{t('str.loading')}</p>}
          {shown && shown.length === 0 && <p className="empty">{t(`str.none.${kind}`)}</p>}
          {shown && shown.length > 0 && (
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    {rules.code !== 'none' && <th>{t('str.code')}</th>}
                    <th>{t('str.name')}</th>
                    {rules.department && <th>{t(kind === 'departments' ? 'str.parent' : 'str.department')}</th>}
                    <th>{t('str.status')}</th>
                    {canEdit && <th className="no-print"><span className="visually-hidden">{t('str.actions')}</span></th>}
                  </tr>
                </thead>
                <tbody>
                  {shown.map((item) => {
                    const other = otherName(item);
                    const name = itemName(item, locale);
                    return (
                      <tr key={item.id} className={item.isActive ? undefined : 'muted-row'}>
                        {rules.code !== 'none' && <td><strong className="account-code">{item.code ?? '—'}</strong></td>}
                        <td>{name}{other && <span className="secondary-name" dir={locale === 'ar' ? 'ltr' : 'rtl'}>{other}</span>}</td>
                        {rules.department && <td>{departmentName(item.departmentId)}</td>}
                        <td><span className={`state ${item.isActive ? 'tone-success' : 'tone-neutral'}`}>{t(item.isActive ? 'str.active' : 'str.retired')}</span></td>
                        {canEdit && (
                          <td className="row-actions no-print">
                            <button type="button" className="icon-button" aria-label={t('str.edit', { name })} title={t('str.edit', { name })}
                              onClick={() => open({ editing: item, form: formFromItem(item) })}><Pencil size={16} aria-hidden="true" /></button>
                            {item.isActive ? (
                              <button type="button" className="icon-button" disabled={busy} aria-label={t('str.retireLabel', { name })} title={t('str.retireLabel', { name })}
                                onClick={() => void setActive(item, false)}><Archive size={16} aria-hidden="true" /></button>
                            ) : (
                              <button type="button" className="button secondary" disabled={busy} onClick={() => void setActive(item, true)}>
                                <ArchiveRestore size={15} aria-hidden="true" /> {t('str.reactivate')}
                              </button>
                            )}
                          </td>
                        )}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </section>
      </main>
    </div>
  );
}
