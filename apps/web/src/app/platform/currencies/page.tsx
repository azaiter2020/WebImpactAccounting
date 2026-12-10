'use client';

import { FormEvent, useEffect, useState } from 'react';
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

const message = (e: unknown, fallback: string) => (e instanceof Error ? e.message : fallback);

export default function PlatformCurrenciesPage() {
  const { token, access } = useSession();
  // Only once the user's access is known: the screen is for platform operators.
  const allowed = access !== null && canOpen('/platform/currencies', access);
  const [catalogue, setCatalogue] = useState<CatalogueCurrency[] | null>(null);
  const [search, setSearch] = useState('');
  const [show, setShow] = useState<'all' | 'active' | 'inactive'>('all');
  const [adding, setAdding] = useState<CurrencyForm>(newCurrencyForm);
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
      (e: unknown) => { if (current) setError(message(e, 'Unable to load the currency catalogue')); },
    );
    return () => { current = false; };
  }, [token, allowed]);

  const list = catalogue ?? [];
  const addProblem = currencyFormProblem(adding, list);
  const editingCurrency = editing ? list.find((c) => c.code === editing.code) ?? null : null;
  const editProblem = editing && editingCurrency ? currencyFormProblem(editing.form, list, editingCurrency) : null;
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
      setAddSubmitted(false);
      setNotice(`Added ${saved.code} ${saved.nameEn}.${saved.isActive ? ' Every company can now choose it.' : ' It is inactive: no company can choose it yet.'}`);
    } catch (e) {
      setError(message(e, 'Unable to add the currency'));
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
        ? `Deactivated ${saved.code}: companies can no longer use it for new entries. What was recorded in it stays.`
        : `Saved ${saved.code}.`);
    } catch (e) {
      setError(message(e, `Unable to change ${editing.code}`));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="shell">
      <Sidebar active="platform-currencies" />
      <main className="main">
        <PageHeader screen="platform-currencies" title="Currency catalogue" subtitle="Platform: the currencies every company can choose from." />

        <SessionNotice needsEntity={false} />
        {access && !allowed && <p className="error">This screen is for platform operators.</p>}
        {error && <p className="error" role="alert">{error}</p>}
        {notice && <p className="success" role="status">{notice}</p>}

        {allowed && (
          <section className="panel">
            <h2>Add a currency</h2>
            <p className="muted">
              The catalogue is the same for every company; each company chooses from it the currencies it uses.
              {' '}A currency is never deleted. Deactivate it instead, and companies can no longer choose it.
            </p>
            <form className="form" onSubmit={(e) => void add(e)}>
              <CurrencyFields id="add" form={adding} onChange={setAdding} codeEditable />
              {addSubmitted && addProblem && <p className="error full-line">{addProblem}</p>}
              <div className="actions">
                <button className="button" type="submit" disabled={!token || busy}>Add the currency</button>
              </div>
            </form>
          </section>
        )}

        {allowed && (
          <section className="panel">
            <h2>Catalogue</h2>
            <div className="inline-form">
              <label htmlFor="pc-search">Find</label>
              <input id="pc-search" type="search" placeholder="Code or name" value={search} onChange={(e) => setSearch(e.target.value)} />
              <label htmlFor="pc-show">Show</label>
              <select id="pc-show" value={show} onChange={(e) => setShow(e.target.value as typeof show)}>
                <option value="all">All</option>
                <option value="active">Active</option>
                <option value="inactive">Inactive</option>
              </select>
              {catalogue && <span className="muted">{list.filter((c) => c.isActive).length} active of {list.length}</span>}
            </div>
            {token && !catalogue && !error && <p className="empty">Loading the catalogue…</p>}
            {catalogue && shown.length === 0 && <p className="empty">No currency matches.</p>}
            {shown.length > 0 && (
              <div className="table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th>Code</th><th>Name</th><th>Symbol</th><th className="number">Decimals</th><th className="number">Rate precision</th>
                      <th className="number">Companies</th><th className="number">Entities based in it</th><th>Status</th><th aria-label="Actions" />
                    </tr>
                  </thead>
                  <tbody>
                    {shown.map((c) => (editing?.code === c.code ? (
                      <tr key={c.code}>
                        <td colSpan={9}>
                          <form className="form" onSubmit={(e) => void save(e)}>
                            <CurrencyFields
                              id={`edit-${c.code}`}
                              form={editing.form}
                              onChange={(form) => setEditing({ ...editing, form })}
                              decimalsNote={decimalsLocked(c)}
                              activeNote={c.isActive ? activeLocked(c) : null}
                            />
                            {editing.submitted && editProblem && <p className="error full-line">{editProblem}</p>}
                            {!editing.form.isActive && c.isActive && !activeLocked(c) && c.companies > 0 && (
                              <p className="warning-text full-line">
                                {c.companies} {c.companies === 1 ? 'company uses' : 'companies use'} {c.code}: they will no longer be able to choose it for new entries.
                              </p>
                            )}
                            <div className="actions">
                              <button className="button" type="submit" disabled={busy}>Save</button>
                              <button className="button secondary" type="button" onClick={() => setEditing(null)}>Cancel</button>
                            </div>
                          </form>
                        </td>
                      </tr>
                    ) : (
                      <tr key={c.code}>
                        <td><strong>{c.code}</strong></td>
                        <td>{c.nameEn}{c.nameAr && <span className="muted" lang="ar" dir="rtl"> {c.nameAr}</span>}</td>
                        <td>{c.symbol ?? ''}</td>
                        <td className="number">{c.minorUnits}</td>
                        <td className="number">{c.precision}</td>
                        <td className="number">{c.companies}</td>
                        <td className="number">{c.entities}</td>
                        <td>{c.isActive ? 'Active' : <span className="status">Inactive</span>}</td>
                        <td className="row-actions">
                          <button className="button secondary" type="button" disabled={busy || editing !== null}
                            onClick={() => setEditing({ code: c.code, form: editForm(c), submitted: false })}>Edit</button>
                        </td>
                      </tr>
                    )))}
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
  const edit = <K extends keyof CurrencyForm>(field: K, value: CurrencyForm[K]) => onChange({ ...form, [field]: value });
  return (
    <>
      {codeEditable && (
        <div className="field">
          <label htmlFor={`${id}-code`}>Code</label>
          <input id={`${id}-code`} required maxLength={3} placeholder="e.g. KES" value={form.code}
            onChange={(e) => edit('code', e.target.value.toUpperCase())} />
        </div>
      )}
      <div className="field">
        <label htmlFor={`${id}-name`}>Name</label>
        <input id={`${id}-name`} required maxLength={100} value={form.nameEn} onChange={(e) => edit('nameEn', e.target.value)} />
      </div>
      <div className="field">
        <label htmlFor={`${id}-name-ar`}>Arabic name</label>
        <input id={`${id}-name-ar`} lang="ar" dir="rtl" maxLength={100} value={form.nameAr} onChange={(e) => edit('nameAr', e.target.value)} />
      </div>
      <div className="field">
        <label htmlFor={`${id}-symbol`}>Symbol</label>
        <input id={`${id}-symbol`} maxLength={10} value={form.symbol} onChange={(e) => edit('symbol', e.target.value)} />
      </div>
      <div className="field">
        <label htmlFor={`${id}-minor`}>Decimals</label>
        <input id={`${id}-minor`} inputMode="numeric" disabled={decimalsNote !== null} value={form.minorUnits}
          onChange={(e) => edit('minorUnits', e.target.value)} />
        {decimalsNote && <span className="muted">{decimalsNote}</span>}
      </div>
      <div className="field">
        <label htmlFor={`${id}-precision`}>Rate precision</label>
        <input id={`${id}-precision`} inputMode="numeric" disabled={decimalsNote !== null} value={form.precision}
          onChange={(e) => edit('precision', e.target.value)} />
      </div>
      <fieldset className="field choice">
        <legend>Status</legend>
        <label>
          <input type="checkbox" checked={form.isActive} disabled={activeNote !== null} onChange={(e) => edit('isActive', e.target.checked)} />
          {' '}Active: companies can choose it
        </label>
        {activeNote && <span className="muted">{activeNote}</span>}
      </fieldset>
    </>
  );
}
