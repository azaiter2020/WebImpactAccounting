'use client';

import { ChevronRight, Download, ListTree, Pencil, Plus, Search, Upload, X } from 'lucide-react';
import { FormEvent, Fragment, useCallback, useEffect, useMemo, useState } from 'react';
import { ChartImportPanel } from '../../components/ChartImportPanel';
import { PageHeader } from '../../components/PageHeader';
import { chartFileName, exportChart } from '../../lib/coa-transfer';
import { Sidebar } from '../../components/Sidebar';
import { SessionNotice } from '../../components/SessionNotice';
import { useSession } from '../../components/SessionProvider';
import { can } from '../../lib/access';
import {
  ACCOUNT_TYPES, CLASSIFICATION_LABELS, TYPE_LABELS, TYPE_PLURALS, accountChanges, accountEdit, accountTree, classificationLabel,
  classificationOptions, createAccount, defaultNormalBalance, listAccounts, newAccountForm, newAccountInput, newAccountProblem,
  parentChoices, saveAccount, type Account, type AccountEdit, type AccountType, type Classification, type NewAccountForm,
} from '../../lib/accounts';
import { listCurrencies, type Currency } from '../../lib/currencies';
import { localToday } from '../../lib/periods';

const message = (e: unknown, fallback: string) => (e instanceof Error ? e.message : fallback);
type Tab = 'ALL' | AccountType;

/** The classification selects an account type takes. */
function ClassificationFields({ type, values, onChange, idPrefix }: {
  type: AccountType;
  values: Record<Classification, string>;
  onChange: (field: Classification, value: string) => void;
  idPrefix: string;
}) {
  const options = classificationOptions(type);
  return (
    <>
      {(Object.keys(options) as Classification[]).map((field) => (
        <div className="field" key={field}>
          <label htmlFor={`${idPrefix}-${field}`}>{CLASSIFICATION_LABELS[field]}</label>
          <select id={`${idPrefix}-${field}`} value={values[field]} onChange={(e) => onChange(field, e.target.value)}>
            <option value="">Not classified</option>
            {options[field]!.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
          </select>
        </div>
      ))}
    </>
  );
}

function ParentSelect({ id, accounts, type, accountId, value, onChange }: {
  id: string; accounts: Account[]; type: AccountType; accountId?: string; value: string; onChange: (value: string) => void;
}) {
  const choices = parentChoices(accounts, type, accountId);
  return (
    <div className="field">
      <label htmlFor={id}>Parent account</label>
      <select id={id} value={value} onChange={(e) => onChange(e.target.value)}>
        <option value="">None (top level)</option>
        {choices.map((a) => <option key={a.id} value={a.id}>{a.code} · {a.nameEn}{a.isActive ? '' : ' (inactive)'}</option>)}
      </select>
    </div>
  );
}

export default function AccountsPage() {
  const { token, entityId, access, session } = useSession();
  const manage = can(access, 'manageAccounts');
  const [accounts, setAccounts] = useState<Account[] | null>(null);
  const [currencies, setCurrencies] = useState<Currency[]>([]);
  const [tab, setTab] = useState<Tab>('ALL');
  const [search, setSearch] = useState('');
  const [showInactive, setShowInactive] = useState(false);
  const [creating, setCreating] = useState<NewAccountForm | null>(null);
  const [editing, setEditing] = useState<{ id: string; edit: AccountEdit } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [importing, setImporting] = useState(false);

  async function downloadChart() {
    setBusy(true);
    setError('');
    try {
      const { csv } = await exportChart(token, entityId);
      const blob = new globalThis.Blob([String.fromCharCode(0xfeff), csv], { type: 'text/csv;charset=utf-8' });
      const url = globalThis.URL.createObjectURL(blob);
      const link = globalThis.document.createElement('a');
      link.href = url;
      link.download = chartFileName(session?.entityName, localToday(new Date()));
      link.click();
      globalThis.URL.revokeObjectURL(url);
    } catch (e) {
      setError(message(e, 'Unable to export the chart of accounts'));
    } finally {
      setBusy(false);
    }
  }

  const load = useCallback(async () => {
    if (!token || !entityId) return;
    try {
      setAccounts(await listAccounts(token, entityId));
    } catch (e) {
      setError(message(e, 'Unable to load the chart of accounts'));
    }
  }, [token, entityId]);

  useEffect(() => { void load(); }, [load]);
  useEffect(() => {
    if (!token) return;
    let current = true;
    listCurrencies(token).then((list) => { if (current) setCurrencies(list); }, () => { /* Then no currency choice. */ });
    return () => { current = false; };
  }, [token]);

  const visible = useMemo(() => (accounts ?? []).filter((a) => (showInactive || a.isActive) && (tab === 'ALL' || a.accountType === tab)), [accounts, showInactive, tab]);
  const rows = useMemo(() => accountTree(visible, search), [visible, search]);
  const counts = useMemo(() => {
    const shown = (accounts ?? []).filter((a) => showInactive || a.isActive);
    return Object.fromEntries([['ALL', shown.length], ...ACCOUNT_TYPES.map((t) => [t, shown.filter((a) => a.accountType === t).length])]) as Record<Tab, number>;
  }, [accounts, showInactive]);
  const inactive = (accounts ?? []).filter((a) => !a.isActive).length;
  const byId = useMemo(() => new Map((accounts ?? []).map((a) => [a.id, a])), [accounts]);

  function startCreate(parent?: Account) {
    const type = parent?.accountType ?? (tab === 'ALL' ? 'ASSET' : tab);
    setCreating({ ...newAccountForm(localToday(new Date()), type), parentId: parent?.id ?? '' });
    setEditing(null);
    setNotice('');
    setError('');
  }

  async function submitCreate(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!creating || !accounts) return;
    const problem = newAccountProblem(creating, accounts);
    if (problem) { setError(problem); return; }
    setBusy(true);
    setError('');
    try {
      await createAccount(token, entityId, newAccountInput(creating));
      setNotice(`Account ${creating.code.trim()} ${creating.name.trim()} was created.`);
      setCreating(null);
      await load();
    } catch (e) {
      setError(message(e, 'Unable to create the account'));
    } finally {
      setBusy(false);
    }
  }

  async function submitEdit(event: FormEvent<HTMLFormElement>, account: Account) {
    event.preventDefault();
    if (!editing) return;
    const { fields, classifications } = accountChanges(account, editing.edit);
    if (Object.keys(fields).length + Object.keys(classifications).length === 0) { setEditing(null); return; }
    if (!editing.edit.name.trim() || !editing.edit.nameAr.trim()) { setError('Both names are needed.'); return; }
    setBusy(true);
    setError('');
    try {
      await saveAccount(token, entityId, account, editing.edit);
      setNotice(`Account ${account.code} was saved.`);
      setEditing(null);
      await load();
    } catch (e) {
      setError(message(e, 'Unable to save the account'));
    } finally {
      setBusy(false);
    }
  }

  const setNew = <K extends keyof NewAccountForm>(key: K, value: NewAccountForm[K]) => setCreating((f) => (f ? { ...f, [key]: value } : f));
  const setEdit = <K extends keyof AccountEdit>(key: K, value: AccountEdit[K]) => setEditing((e) => (e ? { ...e, edit: { ...e.edit, [key]: value } } : e));

  return (
    <div className="shell">
      <Sidebar active="accounts" />
      <main className="main">
        <PageHeader screen="accounts" title="Chart of accounts"
          subtitle={accounts
            ? `${counts.ALL} ${showInactive ? '' : 'active '}account${counts.ALL === 1 ? '' : 's'}${inactive > 0 && !showInactive ? ` · ${inactive} inactive hidden` : ''}`
            : 'The ledger accounts, their hierarchy and how each is reported.'}
          actions={accounts && accounts.length > 0 ? <>
            <button type="button" className="button secondary" disabled={busy} onClick={() => void downloadChart()}><Download size={16} aria-hidden="true" /> Export CSV</button>
            {manage && !importing && <button type="button" className="button secondary" onClick={() => { setImporting(true); setCreating(null); setNotice(''); }}><Upload size={16} aria-hidden="true" /> Import</button>}
            {manage && !creating && <button type="button" className="button" onClick={() => startCreate()}><Plus size={16} aria-hidden="true" /> New account</button>}
          </> : undefined} />

        <SessionNotice />
        {error && <p className="error" role="alert">{error}</p>}
        {notice && <p className="success" role="status">{notice}</p>}

        {manage && accounts && (importing || accounts.length === 0) && !creating && (
          <ChartImportPanel token={token} entityId={entityId} chartIsEmpty={accounts.length === 0}
            onCancel={accounts.length > 0 ? () => setImporting(false) : undefined}
            onDone={(created) => { setImporting(false); setNotice(`${created} account${created === 1 ? ' was' : 's were'} added.`); void load(); }} />
        )}

        {creating && accounts && (
          <section className="panel">
            <div className="panel-head">
              <h2>New account</h2>
              <button type="button" className="icon-button" aria-label="Close" onClick={() => setCreating(null)}><X size={18} aria-hidden="true" /></button>
            </div>
            <form className="form" onSubmit={submitCreate}>
              <div className="field">
                <label htmlFor="na-type">Type</label>
                <select id="na-type" value={creating.accountType} onChange={(e) => {
                  const type = e.target.value as AccountType;
                  setCreating((f) => (f ? { ...newAccountForm(f.activeFrom, type), code: f.code, name: f.name, nameAr: f.nameAr, currencyRestriction: f.currencyRestriction } : f));
                }}>
                  {ACCOUNT_TYPES.map((t) => <option key={t} value={t}>{TYPE_LABELS[t]}</option>)}
                </select>
              </div>
              <div className="field">
                <label htmlFor="na-code">Code</label>
                <input id="na-code" required maxLength={50} autoFocus placeholder="e.g. 1110" value={creating.code} onChange={(e) => setNew('code', e.target.value)} />
              </div>
              <div className="field">
                <label htmlFor="na-name">Name</label>
                <input id="na-name" required maxLength={255} placeholder="e.g. Bank – current account" value={creating.name} onChange={(e) => setNew('name', e.target.value)} />
              </div>
              <div className="field">
                <label htmlFor="na-name-ar">Arabic name</label>
                <input id="na-name-ar" dir="rtl" maxLength={255} value={creating.nameAr} onChange={(e) => setNew('nameAr', e.target.value)} />
                <span className="note">Optional: the English name is used until you add one.</span>
              </div>
              <ParentSelect id="na-parent" accounts={accounts} type={creating.accountType} value={creating.parentId} onChange={(v) => setNew('parentId', v)} />
              <div className="field">
                <label htmlFor="na-normal">Normal balance</label>
                <select id="na-normal" value={creating.normalBalance} onChange={(e) => setNew('normalBalance', e.target.value as NewAccountForm['normalBalance'])}>
                  <option value="DEBIT">Debit</option>
                  <option value="CREDIT">Credit</option>
                </select>
                {creating.normalBalance !== defaultNormalBalance(creating.accountType) && (
                  <span className="note">A contra account: {TYPE_LABELS[creating.accountType].toLowerCase()} accounts usually take the {defaultNormalBalance(creating.accountType).toLowerCase()} side.</span>
                )}
              </div>
              <div className="field">
                <label htmlFor="na-from">Active from</label>
                <input id="na-from" type="date" required value={creating.activeFrom} onChange={(e) => setNew('activeFrom', e.target.value)} />
              </div>
              <div className="field">
                <label htmlFor="na-currency">Currency</label>
                <select id="na-currency" value={creating.currencyRestriction} onChange={(e) => setNew('currencyRestriction', e.target.value)}>
                  <option value="">Any currency</option>
                  {currencies.map((c) => <option key={c.code} value={c.code}>Only {c.code} · {c.nameEn}</option>)}
                </select>
                <span className="note">Fixed once created.</span>
              </div>
              <ClassificationFields type={creating.accountType} idPrefix="na" values={creating} onChange={(field, value) => setNew(field, value)} />
              <fieldset className="choice full">
                <legend>Options</legend>
                <label><input type="checkbox" checked={creating.isControlAccount} onChange={(e) => setNew('isControlAccount', e.target.checked)} /> Control account (customers or suppliers post to it)</label>
                <label><input type="checkbox" checked={creating.reconciliationRequired} onChange={(e) => setNew('reconciliationRequired', e.target.checked)} /> Needs reconciliation</label>
              </fieldset>
              <div className="actions">
                <button type="button" className="button secondary" onClick={() => setCreating(null)}>Cancel</button>
                <button type="submit" className="button" disabled={busy}>Create account</button>
              </div>
            </form>
          </section>
        )}

        <section className="panel">
          <div className="toolbar">
            <div className="tabs" role="tablist" aria-label="Account type">
              {(['ALL', ...ACCOUNT_TYPES] as Tab[]).map((t) => (
                <button key={t} type="button" role="tab" aria-selected={tab === t} className={`tab${tab === t ? ' active' : ''}`} onClick={() => setTab(t)}>
                  {t === 'ALL' ? 'All' : TYPE_PLURALS[t]} <span className="tab-count">{counts[t]}</span>
                </button>
              ))}
            </div>
            <div className="toolbar-end">
              <label className="check-label"><input type="checkbox" checked={showInactive} onChange={(e) => setShowInactive(e.target.checked)} /> Show inactive</label>
              <div className="search-input">
                <Search size={16} aria-hidden="true" />
                <input type="search" placeholder="Search code or name" aria-label="Search accounts" value={search} onChange={(e) => setSearch(e.target.value)} />
              </div>
            </div>
          </div>

          {!accounts && !error && entityId && <p className="empty">Loading…</p>}
          {accounts && accounts.length === 0 && (
            <div className="empty-state">
              <span className="empty-icon"><ListTree size={26} aria-hidden="true" /></span>
              <h3>No accounts yet</h3>
              <p>Every journal, invoice and report posts to the chart of accounts. {manage
                ? 'Start from a template above, or build it yourself from the main headings (assets, liabilities, equity, revenue, expenses) down.'
                : 'Someone who manages the chart sets it up.'}</p>
              {manage && !creating && <button type="button" className="button secondary" onClick={() => startCreate()}><Plus size={17} aria-hidden="true" /> Create the first account by hand</button>}
            </div>
          )}
          {accounts && accounts.length > 0 && rows.length === 0 && <p className="empty">No account matches.</p>}

          {rows.length > 0 && (
            <div className="table-wrap">
              <table className="accounts-table">
                <thead>
                  <tr>
                    <th style={{ width: '14%' }}>Code</th>
                    <th>Name</th>
                    <th>Type</th>
                    <th>Reporting</th>
                    <th>Status</th>
                    {manage && <th aria-label="Actions" />}
                  </tr>
                </thead>
                <tbody>
                  {rows.map(({ account, depth, hasChildren, matches }) => {
                    const open = editing?.id === account.id;
                    const parent = account.parentId ? byId.get(account.parentId) : undefined;
                    const reporting = [account.balanceSheetClassification, account.plClassification, account.cashFlowClassification, account.ociClassification]
                      .map(classificationLabel).filter((l): l is string => Boolean(l));
                    return (
                      <Fragment key={account.id}>
                        <tr className={`${account.isActive ? '' : 'muted'}${open ? ' selected' : ''}${matches ? '' : ' context-row'}`}>
                          <td><span className="account-code">{account.code}</span></td>
                          <td>
                            <div className="tree-name" style={{ paddingInlineStart: `${depth * 22}px` }}>
                              {depth > 0 && <ChevronRight size={14} className="tree-branch" aria-hidden="true" />}
                              <span>
                                <span className={hasChildren ? 'heading-name' : undefined}>{account.nameEn}</span>
                                {account.nameAr && account.nameAr !== account.nameEn && <span className="secondary-name" dir="rtl">{account.nameAr}</span>}
                              </span>
                            </div>
                          </td>
                          <td>
                            <span className={`type-pill type-${account.accountType.toLowerCase()}`}>{TYPE_LABELS[account.accountType]}</span>
                            {account.normalBalance !== defaultNormalBalance(account.accountType) && <span className="tag" title="Takes the other side from its type">Contra</span>}
                          </td>
                          <td>
                            {reporting.length > 0 ? reporting.map((l) => <span key={l} className="tag">{l}</span>) : <span className="muted">—</span>}
                          </td>
                          <td>
                            <div className="tag-row">
                              {!account.isActive && <span className="tag">Inactive</span>}
                              {account.isControlAccount && <span className="tag info">Control</span>}
                              {account.blockedForPosting && <span className="tag warn">Blocked</span>}
                              {account.reconciliationRequired && <span className="tag">Reconcile</span>}
                              {account.currencyRestriction && <span className="tag">{account.currencyRestriction} only</span>}
                              {account.activeTo && <span className="tag">Until {account.activeTo}</span>}
                              {account.isActive && !account.isControlAccount && !account.blockedForPosting && !account.reconciliationRequired && !account.currencyRestriction && !account.activeTo && <span className="muted">Active</span>}
                            </div>
                          </td>
                          {manage && (
                            <td>
                              <div className="row-actions">
                                <button type="button" className="icon-button" title={`Add an account under ${account.code}`} aria-label={`Add an account under ${account.code}`} onClick={() => startCreate(account)}>
                                  <Plus size={16} aria-hidden="true" />
                                </button>
                                <button type="button" className="icon-button" title={`Edit ${account.code}`} aria-label={`Edit ${account.code}`} aria-expanded={open}
                                  onClick={() => { setEditing(open ? null : { id: account.id, edit: accountEdit(account) }); setCreating(null); setNotice(''); setError(''); }}>
                                  <Pencil size={16} aria-hidden="true" />
                                </button>
                              </div>
                            </td>
                          )}
                        </tr>
                        {open && editing && (
                          <tr className="inline-row">
                            <td colSpan={manage ? 6 : 5}>
                              <form className="form edit-form" onSubmit={(e) => void submitEdit(e, account)}>
                                <p className="full note">
                                  {TYPE_LABELS[account.accountType]} · {account.normalBalance === 'DEBIT' ? 'debit' : 'credit'} balance{account.currencyRestriction ? ` · ${account.currencyRestriction} only` : ''} · active from {account.activeFrom}
                                  {parent ? ` · under ${parent.code}` : ''}. The code, type, normal balance and currency are fixed.
                                </p>
                                <div className="field">
                                  <label htmlFor="ea-name">Name</label>
                                  <input id="ea-name" required maxLength={255} value={editing.edit.name} onChange={(e) => setEdit('name', e.target.value)} />
                                </div>
                                <div className="field">
                                  <label htmlFor="ea-name-ar">Arabic name</label>
                                  <input id="ea-name-ar" dir="rtl" required maxLength={255} value={editing.edit.nameAr} onChange={(e) => setEdit('nameAr', e.target.value)} />
                                </div>
                                <ParentSelect id="ea-parent" accounts={accounts ?? []} type={account.accountType} accountId={account.id} value={editing.edit.parentId} onChange={(v) => setEdit('parentId', v)} />
                                <div className="field">
                                  <label htmlFor="ea-to">Last active day</label>
                                  <input id="ea-to" type="date" min={account.activeFrom} value={editing.edit.activeTo} onChange={(e) => setEdit('activeTo', e.target.value)} />
                                </div>
                                <ClassificationFields type={account.accountType} idPrefix="ea" values={editing.edit} onChange={(field, value) => setEdit(field, value)} />
                                <fieldset className="choice full">
                                  <legend>Status</legend>
                                  <label><input type="checkbox" checked={editing.edit.isActive} onChange={(e) => setEdit('isActive', e.target.checked)} /> Active</label>
                                  <label><input type="checkbox" checked={editing.edit.blockedForPosting} onChange={(e) => setEdit('blockedForPosting', e.target.checked)} /> Blocked for posting</label>
                                  <label><input type="checkbox" checked={editing.edit.reconciliationRequired} onChange={(e) => setEdit('reconciliationRequired', e.target.checked)} /> Needs reconciliation</label>
                                </fieldset>
                                <div className="actions">
                                  <button type="button" className="button secondary" onClick={() => setEditing(null)}>Cancel</button>
                                  <button type="submit" className="button" disabled={busy}>Save changes</button>
                                </div>
                              </form>
                            </td>
                          </tr>
                        )}
                      </Fragment>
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
