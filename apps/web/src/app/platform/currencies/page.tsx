'use client';

import { Plus } from 'lucide-react';
import { errorText } from '../../../lib/api-error';
import { Fragment, FormEvent, useEffect, useState } from 'react';
import { FormDialog } from '../../../components/FormDialog';
import { ScreenMessage } from '../../../components/ScreenMessage';
import { useLocale } from '../../../components/LocaleProvider';
import { PageHeader } from '../../../components/PageHeader';
import { Sidebar } from '../../../components/Sidebar';
import { useSession } from '../../../components/SessionProvider';
import { SessionNotice } from '../../../components/SessionNotice';
import { canOpen } from '../../../lib/access';
import {
  activeLocked, addCurrency, currencyChanges, currencyFormProblem, decimalsLocked, editForm, filterCatalogue, listCatalogue,
  newCurrencyForm, updateCurrency,
  type CatalogueCurrency, type CurrencyForm,
} from '../../../lib/platform-currencies';
import { FormProblem } from '../../../components/FormProblem';


export default function PlatformCurrenciesPage() {
  const { token, access } = useSession();
  const { locale, t } = useLocale();
  // Only once the user's access is known: the screen is for platform operators.
  const allowed = access !== null && canOpen('/platform/currencies', access);
  const [catalogue, setCatalogue] = useState<CatalogueCurrency[] | null>(null);
  const [search, setSearch] = useState('');
  const [show, setShow] = useState<'all' | 'active' | 'inactive'>('all');
  const [adding, setAdding] = useState<CurrencyForm>(newCurrencyForm);
  const [addOpen, setAddOpen] = useState(false);
  const [addSubmitted, setAddSubmitted] = useState(false);
  const [editing, setEditing] = useState<{ code: string; form: CurrencyForm; submitted: boolean } | null>(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!token || !allowed) return;
    let current = true;
    listCatalogue(token).then(
      (loaded) => { if (current) setCatalogue(loaded); },
      (e: unknown) => { if (current) setError(errorText(e, t, t('pcur.loadFailed'))); },
    );
    return () => { current = false; };
  }, [token, allowed, t]);

  const list = catalogue ?? [];
  const addProblem = currencyFormProblem(adding, list, null, locale);
  const editingCurrency = editing ? list.find((c) => c.code === editing.code) ?? null : null;
  const editProblem = editing && editingCurrency ? currencyFormProblem(editing.form, list, editingCurrency, locale) : null;
  const shown = filterCatalogue(list, search, show);

  const replace = (saved: CatalogueCurrency) =>
    setCatalogue((all) => [...(all ?? []).filter((c) => c.code !== saved.code), saved].sort((a, b) => a.code.localeCompare(b.code)));

  async function add(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setAddSubmitted(true);
    if (addProblem) return;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const saved = await addCurrency(token, adding);
      replace(saved);
      setAdding(newCurrencyForm());
      setAddOpen(false);
      setAddSubmitted(false);
      setNotice(t(saved.isActive ? 'pcur.addedActive' : 'pcur.addedInactive', { code: saved.code, name: locale === 'ar' && saved.nameAr ? saved.nameAr : saved.nameEn }));
    } catch (e) {
      setError(errorText(e, t, t('pcur.addFailed')));
    } finally {
      setBusy(false);
    }
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!editing || !editingCurrency) return;
    setEditing({ ...editing, submitted: true });
    if (editProblem) return;
    const changes = currencyChanges(editingCurrency, editing.form);
    if (Object.keys(changes).length === 0) { setEditing(null); return; }
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const saved = await updateCurrency(token, editing.code, changes);
      replace(saved);
      setEditing(null);
      setNotice(changes.isActive === false
        ? t('pcur.deactivated', { code: saved.code })
        : t('pcur.saved', { code: saved.code }));
    } catch (e) {
      setError(errorText(e, t, t('pcur.changeFailed', { code: editing.code })));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="shell">
      <Sidebar active="platform-currencies" />
      <main className="main">
        <PageHeader screen="platform-currencies" title="Currency catalogue"
          actions={allowed ? (
            <button type="button" className="button" onClick={() => { setError(''); setNotice(''); setAddOpen(true); }}>
              <Plus size={16} aria-hidden="true" /> {t('pcur.addTitle')}
            </button>
          ) : undefined} />

        <SessionNotice needsEntity={false} />
        {access && !allowed && <p className="error">{t('plat.operatorsOnly')}</p>}
        <ScreenMessage text={error} />
        <ScreenMessage ok text={notice} />

        {allowed && addOpen && (
          <FormDialog title={t('pcur.addTitle')} onClose={() => setAddOpen(false)}>
            <p className="muted">{t('pcur.intro')}</p>
            <form className="form" onSubmit={(e) => void add(e)}>
              <CurrencyFields id="add" form={adding} onChange={setAdding} codeEditable />
              <FormProblem problem={addSubmitted && addProblem} form="add" />
              <div className="actions">
                <button className="button" type="submit" disabled={!token || busy}>{t('pcur.addButton')}</button>
                <button className="button secondary" type="button" onClick={() => setAddOpen(false)}>{t('pcur.cancel')}</button>
              </div>
            </form>
          </FormDialog>
        )}

        {allowed && (
          <section className="panel">
            <h2>{t('pcur.catalogue')}</h2>
            <div className="inline-form">
              <label htmlFor="pc-search">{t('pcur.find')}</label>
              <input id="pc-search" type="search" placeholder={t('pcur.findHint')} value={search} onChange={(e) => setSearch(e.target.value)} />
              <label htmlFor="pc-show">{t('pcur.show')}</label>
              <select id="pc-show" value={show} onChange={(e) => setShow(e.target.value as typeof show)}>
                <option value="all">{t('pcur.all')}</option>
                <option value="active">{t('pcur.active')}</option>
                <option value="inactive">{t('pcur.inactive')}</option>
              </select>
              {catalogue && <span className="muted">{t('pcur.activeOf', { active: list.filter((c) => c.isActive).length, total: list.length })}</span>}
            </div>
            {token && !catalogue && !error && <p className="empty">{t('pcur.loading')}</p>}
            {catalogue && shown.length === 0 && <p className="empty">{t('pcur.noMatch')}</p>}
            {shown.length > 0 && (
              <div className="table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th>{t('pcur.col.code')}</th><th>{t('pcur.col.name')}</th><th>{t('pcur.col.symbol')}</th><th className="number">{t('pcur.col.decimals')}</th><th className="number">{t('pcur.col.precision')}</th>
                      <th className="number">{t('pcur.col.companies')}</th><th className="number">{t('pcur.col.entities')}</th><th>{t('pcur.col.status')}</th><th aria-label={t('pcur.col.actions')} />
                    </tr>
                  </thead>
                  <tbody>
                    {shown.map((c) => (
                      <Fragment key={c.code}>
                        <tr>
                          <td><strong>{c.code}</strong></td>
                          <td>{c.nameEn}{c.nameAr && <span className="muted" lang="ar" dir="rtl"> {c.nameAr}</span>}</td>
                          <td>{c.symbol ?? ''}</td>
                          <td className="number">{c.minorUnits}</td>
                          <td className="number">{c.precision}</td>
                          <td className="number">{c.companies}</td>
                          <td className="number">{c.entities}</td>
                          <td>{c.isActive ? t('pcur.active') : <span className="status">{t('pcur.inactive')}</span>}</td>
                          <td className="row-actions">
                            <button className="button secondary" type="button" disabled={busy}
                              onClick={() => setEditing({ code: c.code, form: editForm(c), submitted: false })}>{t('pcur.edit')}</button>
                          </td>
                        </tr>
                        {editing?.code === c.code && (
                        <FormDialog title={`${t('pcur.edit')} ${c.code}`} onClose={() => setEditing(null)}>
                          <form className="form" onSubmit={(e) => void save(e)}>
                            <CurrencyFields
                              id={`edit-${c.code}`}
                              form={editing.form}
                              onChange={(form) => setEditing({ ...editing, form })}
                              decimalsNote={decimalsLocked(c, locale)}
                              activeNote={c.isActive ? activeLocked(c, locale) : null}
                            />
                            <FormProblem problem={editing.submitted && editProblem} form={`edit-${c.code}`} />
                            {!editing.form.isActive && c.isActive && !activeLocked(c) && c.companies > 0 && (
                              <p className="warning-text full-line">
                                {t(c.companies === 1 ? 'pcur.usersOne' : 'pcur.usersMany', { n: c.companies, code: c.code })}
                              </p>
                            )}
                            <div className="actions">
                              <button className="button" type="submit" disabled={busy}>{t('pcur.save')}</button>
                              <button className="button secondary" type="button" onClick={() => setEditing(null)}>{t('pcur.cancel')}</button>
                            </div>
                          </form>
                        </FormDialog>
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

function CurrencyFields({ id, form, onChange, codeEditable = false, decimalsNote = null, activeNote = null }: {
  id: string;
  form: CurrencyForm;
  onChange: (form: CurrencyForm) => void;
  codeEditable?: boolean;
  decimalsNote?: string | null;
  activeNote?: string | null;
}) {
  const { t } = useLocale();
  const edit = <K extends keyof CurrencyForm>(field: K, value: CurrencyForm[K]) => onChange({ ...form, [field]: value });
  return (
    <>
      {codeEditable && (
        <div className="field">
          <label htmlFor={`${id}-code`}>{t('pcur.col.code')}</label>
          <input id={`${id}-code`} required maxLength={3} placeholder={t('pcur.codeHint')} value={form.code}
            onChange={(e) => edit('code', e.target.value.toUpperCase())} />
        </div>
      )}
      <div className="field">
        <label htmlFor={`${id}-name`}>{t('pcur.col.name')}</label>
        <input id={`${id}-name`} required maxLength={100} value={form.nameEn} onChange={(e) => edit('nameEn', e.target.value)} />
      </div>
      <div className="field">
        <label htmlFor={`${id}-name-ar`}>{t('pcur.nameAr')}</label>
        <input id={`${id}-name-ar`} lang="ar" dir="rtl" maxLength={100} value={form.nameAr} onChange={(e) => edit('nameAr', e.target.value)} />
      </div>
      <div className="field">
        <label htmlFor={`${id}-symbol`}>{t('pcur.col.symbol')}</label>
        <input id={`${id}-symbol`} maxLength={10} value={form.symbol} onChange={(e) => edit('symbol', e.target.value)} />
      </div>
      <div className="field">
        <label htmlFor={`${id}-minor`}>{t('pcur.col.decimals')}</label>
        <input id={`${id}-minor`} inputMode="numeric" disabled={decimalsNote !== null} value={form.minorUnits}
          onChange={(e) => edit('minorUnits', e.target.value)} />
        {decimalsNote && <span className="muted">{decimalsNote}</span>}
      </div>
      <div className="field">
        <label htmlFor={`${id}-precision`}>{t('pcur.col.precision')}</label>
        <input id={`${id}-precision`} inputMode="numeric" disabled={decimalsNote !== null} value={form.precision}
          onChange={(e) => edit('precision', e.target.value)} />
      </div>
      <fieldset className="field choice">
        <legend>{t('pcur.col.status')}</legend>
        <label>
          <input type="checkbox" checked={form.isActive} disabled={activeNote !== null} onChange={(e) => edit('isActive', e.target.checked)} />
          {' '}{t('pcur.activeLabel')}
        </label>
        {activeNote && <span className="muted">{activeNote}</span>}
      </fieldset>
    </>
  );
}
