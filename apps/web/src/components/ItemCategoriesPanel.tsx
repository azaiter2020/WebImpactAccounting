'use client';

import { SeriesHint } from './SeriesHint';
import { useSeries } from './useSeries';
import { Archive, ArchiveRestore, Pencil, Plus } from 'lucide-react';
import { FormEvent, useState } from 'react';
import { errorText } from '../lib/api-error';
import { categoryChoices, categoryPath, createCategory, parentChoices, updateCategory, type ItemCategory } from '../lib/item-categories';
import { FormDialog } from './FormDialog';
import { ScreenMessage } from './ScreenMessage';
import { useLocale } from './LocaleProvider';

type Notify = (text: string, ok: boolean) => void;

/** A select of the categories an item may be put in; '' is none. */
export function CategorySelect({ id, name, categories, value, onChange }: {
  id: string; name?: string; categories: ItemCategory[]; value?: string; onChange?: (value: string) => void;
}) {
  const { t, locale } = useLocale();
  const choices = categoryChoices(categories, value || null);
  return (
    <div className="field">
      <label htmlFor={id}>{t('icat.category')}</label>
      <select id={id} name={name} {...(onChange ? { value: value ?? '', onChange: (e) => onChange(e.target.value) } : { defaultValue: '' })}>
        <option value="">{t('icat.none')}</option>
        {choices.map((c) => <option key={c.id} value={c.id}>{categoryPath(categories, c.id, locale)}</option>)}
      </select>
    </div>
  );
}

/** The item categories: add, rename, put one under another, retire and restore. */
export function ItemCategoriesPanel({ token, entityId, categories, canManage, onChanged, notify }: {
  token: string | null; entityId: string; categories: ItemCategory[] | null; canManage: boolean;
  onChanged: () => Promise<void> | void; notify: Notify;
}) {
  const { t, locale } = useLocale();
  const [adding, setAdding] = useState(false);
  const series = useSeries(token, entityId, 'ITEM_CATEGORY', canManage, adding);
  const [editing, setEditing] = useState<{ id: string; name: string; nameAr: string; parentId: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const list = categories ?? [];
  const sorted = [...list].sort((a, b) => categoryPath(list, a.id).localeCompare(categoryPath(list, b.id)));

  async function run<T>(work: () => Promise<T>, done: string | ((made: T) => string)) {
    setBusy(true);
    setError('');
    try {
      const made = await work();
      notify(typeof done === 'string' ? done : done(made), true);
      await onChanged();
      return true;
    } catch (e) {
      setError(errorText(e, t, t('icat.failed')));
      return false;
    } finally {
      setBusy(false);
    }
  }

  async function add(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const formElement = event.currentTarget;
    const form = new FormData(formElement);
    const code = String(form.get('code') ?? '').trim();
    const nameAr = String(form.get('nameAr') ?? '').trim();
    const parentId = String(form.get('parentId') ?? '');
    const ok = await run(() => createCategory(token, entityId, {
      code, name: String(form.get('name') ?? '').trim(), ...(nameAr ? { nameAr } : {}), ...(parentId ? { parentId } : {}),
    }), (made) => t('icat.added', { code: made.code }));
    if (ok) { formElement.reset(); setAdding(false); }
  }

  async function save(category: ItemCategory) {
    if (!editing) return;
    const ok = await run(() => updateCategory(token, entityId, category.id, {
      name: editing.name.trim(), nameAr: editing.nameAr.trim() || null, parentId: editing.parentId || null,
    }), t('icat.saved', { code: category.code }));
    if (ok) setEditing(null);
  }

  const edited = editing && list.find((c) => c.id === editing.id);

  return (
    <section className="panel" aria-labelledby="icat-title">
      <div className="panel-head">
        <h2 id="icat-title">{t('icat.title')} {categories && <span className="tab-count">{list.length}</span>}</h2>
        {canManage && (
          <button className="button secondary" type="button" onClick={() => { setAdding(true); setError(''); }}><Plus size={16} aria-hidden="true" /> {t('icat.new')}</button>
        )}
      </div>
      <p className="muted">{t('icat.intro')}</p>
      <ScreenMessage text={error} />
      {canManage && adding && (
        <FormDialog title={t('icat.new')} onClose={() => setAdding(false)}>
          <form className="form" onSubmit={(e) => void add(e)}>
            <div className="field"><label htmlFor="icat-code">{t('icat.code')}</label><input id="icat-code" name="code" required={!series} maxLength={30} autoFocus placeholder={series?.next} aria-describedby={series ? 'icat-code-hint' : undefined} />
              <SeriesHint id="icat-code-hint" series={series} /></div>
            <div className="field"><label htmlFor="icat-name">{t('icat.name')}</label><input id="icat-name" name="name" required maxLength={255} /></div>
            <div className="field"><label htmlFor="icat-name-ar">{t('icat.nameAr')}</label><input id="icat-name-ar" name="nameAr" maxLength={255} dir="rtl" /></div>
            <div className="field">
              <label htmlFor="icat-parent">{t('icat.parent')}</label>
              <select id="icat-parent" name="parentId" defaultValue="">
                <option value="">{t('icat.topLevel')}</option>
                {sorted.filter((c) => c.isActive).map((c) => <option key={c.id} value={c.id}>{categoryPath(list, c.id, locale)}</option>)}
              </select>
            </div>
            <div className="actions">
              <button className="button" type="submit" disabled={busy}>{t('icat.add')}</button>
              <button className="button secondary" type="button" onClick={() => setAdding(false)}>{t('stk.cancel')}</button>
            </div>
          </form>
        </FormDialog>
      )}
      {editing && edited && (
        <FormDialog title={`${t('icat.edit')} ${edited.code}`} onClose={() => setEditing(null)}>
          <form className="form" onSubmit={(e) => { e.preventDefault(); if (editing.name.trim()) void save(edited); }}>
            <div className="field"><label htmlFor="icat-edit-name">{t('icat.name')}</label><input id="icat-edit-name" value={editing.name} maxLength={255} onChange={(e) => setEditing({ ...editing, name: e.target.value })} /></div>
            <div className="field"><label htmlFor="icat-edit-name-ar">{t('icat.nameAr')}</label><input id="icat-edit-name-ar" value={editing.nameAr} maxLength={255} dir="rtl" onChange={(e) => setEditing({ ...editing, nameAr: e.target.value })} /></div>
            <div className="field">
              <label htmlFor="icat-edit-parent">{t('icat.parent')}</label>
              <select id="icat-edit-parent" value={editing.parentId} onChange={(e) => setEditing({ ...editing, parentId: e.target.value })}>
                <option value="">{t('icat.topLevel')}</option>
                {parentChoices(list, edited.id).map((p) => <option key={p.id} value={p.id}>{categoryPath(list, p.id, locale)}</option>)}
              </select>
            </div>
            <div className="actions">
              <button className="button" type="submit" disabled={busy || !editing.name.trim()}>{t('icat.save')}</button>
              <button className="button secondary" type="button" onClick={() => setEditing(null)}>{t('stk.cancel')}</button>
            </div>
          </form>
        </FormDialog>
      )}
      {!categories && <p className="empty">{t('stk.loading')}</p>}
      {categories && list.length === 0 && <p className="empty">{t('icat.empty')}</p>}
      {list.length > 0 && (
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>{t('icat.category')}</th><th>{t('icat.nameAr')}</th><th className="number">{t('icat.items')}</th><th>{t('stk.colStatus')}</th>
                {canManage && <th aria-label={t('icat.actions')} />}
              </tr>
            </thead>
            <tbody>
              {sorted.map((c) => (
                <tr key={c.id}>
                  <td>{categoryPath(list, c.parentId, locale) && <span className="muted">{categoryPath(list, c.parentId, locale)} › </span>}<span className="account-code">{c.code}</span> {c.name}</td>
                  <td>{c.nameAr ?? ''}</td>
                  <td className="number">{c.items}</td>
                  <td><span className={`state ${c.isActive ? 'tone-success' : 'tone-neutral'}`}>{c.isActive ? t('stk.active') : t('stk.inactive')}</span></td>
                  {canManage && (
                    <td className="row-actions"><span className="nowrap">
                      <button className="icon-button" type="button" disabled={busy} title={t('icat.edit')} aria-label={`${t('icat.edit')} ${c.code}`}
                        onClick={() => { setEditing({ id: c.id, name: c.name, nameAr: c.nameAr ?? '', parentId: c.parentId ?? '' }); setError(''); }}><Pencil size={16} aria-hidden="true" /></button>
                      <button className="icon-button" type="button" disabled={busy}
                        title={t(c.isActive ? 'stk.wh.retire' : 'stk.wh.restore')} aria-label={`${t(c.isActive ? 'stk.wh.retire' : 'stk.wh.restore')} ${c.code}`}
                        onClick={() => void run(() => updateCategory(token, entityId, c.id, { isActive: !c.isActive }), t(c.isActive ? 'icat.retired' : 'icat.restored', { code: c.code }))}>
                        {c.isActive ? <Archive size={16} aria-hidden="true" /> : <ArchiveRestore size={16} aria-hidden="true" />}
                      </button>
                    </span></td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
