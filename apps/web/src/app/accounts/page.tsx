'use client';

import { errorText } from '../../lib/api-error';
import { ChevronRight, Download, ListTree, Pencil, Plus, Printer, Search, Upload, X } from 'lucide-react';
import Link from 'next/link';
import { chartPrintHref } from '../../lib/chart-print';
import { FormEvent, Fragment, useCallback, useEffect, useMemo, useState } from 'react';
import { ChartImportPanel } from '../../components/ChartImportPanel';
import { useLocale } from '../../components/LocaleProvider';
import { PageHeader } from '../../components/PageHeader';
import { chartFileName, exportChart } from '../../lib/coa-transfer';
import { Sidebar } from '../../components/Sidebar';
import { SessionNotice } from '../../components/SessionNotice';
import { useSession } from '../../components/SessionProvider';
import { can } from '../../lib/access';
import {
  ACCOUNT_TYPES, accountChanges, accountEdit, accountTree, classificationLabel, classificationTitle,
  classificationOptions, createAccount, defaultNormalBalance, typeLabel, typePlural, listAccounts, newAccountForm, newAccountInput, newAccountProblem,
  parentChoices, saveAccount, type Account, type AccountEdit, type AccountType, type Classification, type NewAccountForm,
} from '../../lib/accounts';
import { listCurrencies, type Currency } from '../../lib/currencies';
import type { Locale, Translate } from '../../lib/i18n';
import { localToday } from '../../lib/periods';
import { TabList } from '../../components/TabList';
import { FormProblem } from '../../components/FormProblem';
import type { Problem } from '../../lib/form-problem';

type Tab = 'ALL' | AccountType;
/** The account's name in the language, and the other one to show under it (if it differs). */
const names = (a: Pick<Account, 'nameEn' | 'nameAr'>, locale: Locale) => {
  const [first, second] = locale === 'ar' ? [a.nameAr || a.nameEn, a.nameEn] : [a.nameEn, a.nameAr];
  return { first, second: second && second !== first ? second : null };
};

/** The classification selects an account type takes. */
function ClassificationFields({ type, values, onChange, idPrefix, locale, t }: {
  type: AccountType;
  values: Record<Classification, string>;
  onChange: (field: Classification, value: string) => void;
  idPrefix: string;
  locale: Locale;
  t: Translate;
}) {
  const options = classificationOptions(type, locale);
  return (
    <>
      {(Object.keys(options) as Classification[]).map((field) => (
        <div className="field" key={field}>
          <label htmlFor={`${idPrefix}-${field}`}>{classificationTitle(field, locale)}</label>
          <select id={`${idPrefix}-${field}`} value={values[field]} onChange={(e) => onChange(field, e.target.value)}>
            <option value="">{t('ca.notClassified')}</option>
            {options[field]!.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
          </select>
        </div>
      ))}
    </>
  );
}

function ParentSelect({ id, accounts, type, accountId, value, onChange, locale, t }: {
  id: string; accounts: Account[]; type: AccountType; accountId?: string; value: string; onChange: (value: string) => void; locale: Locale; t: Translate;
}) {
  const choices = parentChoices(accounts, type, accountId);
  return (
    <div className="field">
      <label htmlFor={id}>{t('ca.parent')}</label>
      <select id={id} value={value} onChange={(e) => onChange(e.target.value)}>
        <option value="">{t('ca.topLevel')}</option>
        {choices.map((a) => <option key={a.id} value={a.id}>{a.code} · {names(a, locale).first}{a.isActive ? '' : t('ca.inactiveSuffix')}</option>)}
      </select>
    </div>
  );
}

export default function AccountsPage() {
  const { token, entityId, access, session } = useSession();
  const { locale, t } = useLocale();
  const manage = can(access, 'manageAccounts');
  const [accounts, setAccounts] = useState<Account[] | null>(null);
  const [currencies, setCurrencies] = useState<Currency[]>([]);
  const [tab, setTab] = useState<Tab>('ALL');
  const [search, setSearch] = useState('');
  const [showInactive, setShowInactive] = useState(false);
  const [creating, setCreating] = useState<NewAccountForm | null>(null);
  const [editing, setEditing] = useState<{ id: string; edit: AccountEdit } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<Problem | string>('');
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
      setError(errorText(e, t, t('fail.exportTheChartOfAccounts')));
    } finally {
      setBusy(false);
    }
  }

  const load = useCallback(async () => {
    if (!token || !entityId) return;
    try {
      setAccounts(await listAccounts(token, entityId));
    } catch (e) {
      setError(errorText(e, t, t('fail.loadTheChartOfAccounts')));
    }
  }, [token, entityId, t]);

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
    const problem = newAccountProblem(creating, accounts, locale);
    if (problem) { setError(problem); return; }
    setBusy(true);
    setError('');
    try {
      await createAccount(token, entityId, newAccountInput(creating));
      setNotice(t('ca.created', { code: creating.code.trim(), name: creating.name.trim() }));
      setCreating(null);
      await load();
    } catch (e) {
      setError(errorText(e, t, t('fail.createTheAccount')));
    } finally {
      setBusy(false);
    }
  }

  async function submitEdit(event: FormEvent<HTMLFormElement>, account: Account) {
    event.preventDefault();
    if (!editing) return;
    const { fields, classifications } = accountChanges(account, editing.edit);
    if (Object.keys(fields).length + Object.keys(classifications).length === 0) { setEditing(null); return; }
    if (!editing.edit.name.trim() || !editing.edit.nameAr.trim()) { setError(t('ca.bothNames')); return; }
    setBusy(true);
    setError('');
    try {
      await saveAccount(token, entityId, account, editing.edit);
      setNotice(t('ca.saved', { code: account.code }));
      setEditing(null);
      await load();
    } catch (e) {
      setError(errorText(e, t, t('fail.saveTheAccount')));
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
            ? `${t(showInactive ? 'ca.count' : 'ca.countActive', { count: counts.ALL })}${inactive > 0 && !showInactive ? t('ca.inactiveHidden', { count: inactive }) : ''}`
            : undefined}
          actions={accounts && accounts.length > 0 ? <>
            <button type="button" className="button secondary" disabled={busy} onClick={() => void downloadChart()}><Download size={16} aria-hidden="true" /> {t('ca.exportCsv')}</button>
            <Link className="button secondary" href={chartPrintHref(showInactive)}><Printer size={16} aria-hidden="true" /> {t('coaprint.print')}</Link>
            {manage && !importing && <button type="button" className="button secondary" onClick={() => { setImporting(true); setCreating(null); setNotice(''); }}><Upload size={16} aria-hidden="true" /> {t('ca.import')}</button>}
            {manage && !creating && <button type="button" className="button" onClick={() => startCreate()}><Plus size={16} aria-hidden="true" /> {t('ca.new')}</button>}
          </> : undefined} />

        <SessionNotice />
        <FormProblem problem={error} form="na" className="error" />
        {notice && <p className="success" role="status">{notice}</p>}

        {manage && accounts && (importing || accounts.length === 0) && !creating && (
          <ChartImportPanel token={token} entityId={entityId} chartIsEmpty={accounts.length === 0}
            onCancel={accounts.length > 0 ? () => setImporting(false) : undefined}
            onDone={(created) => { setImporting(false); setNotice(t('ca.added', { count: created })); void load(); }} />
        )}

        {creating && accounts && (
          <section className="panel">
            <div className="panel-head">
              <h2>{t('ca.new')}</h2>
              <button type="button" className="icon-button" aria-label={t('ca.close')} onClick={() => setCreating(null)}><X size={18} aria-hidden="true" /></button>
            </div>
            <form className="form" onSubmit={submitCreate}>
              <div className="field">
                <label htmlFor="na-type">{t('ca.type')}</label>
                <select id="na-type" value={creating.accountType} onChange={(e) => {
                  const type = e.target.value as AccountType;
                  setCreating((f) => (f ? { ...newAccountForm(f.activeFrom, type), code: f.code, name: f.name, nameAr: f.nameAr, currencyRestriction: f.currencyRestriction } : f));
                }}>
                  {ACCOUNT_TYPES.map((type) => <option key={type} value={type}>{typeLabel(type, locale)}</option>)}
                </select>
              </div>
              <div className="field">
                <label htmlFor="na-code">{t('ca.code')}</label>
                <input id="na-code" required maxLength={50} autoFocus placeholder={t('ca.codePlaceholder')} value={creating.code} onChange={(e) => setNew('code', e.target.value)} />
              </div>
              <div className="field">
                <label htmlFor="na-name">{t(locale === 'ar' ? 'ca.nameEn' : 'ca.name')}</label>
                <input id="na-name" dir="ltr" required maxLength={255} placeholder={t('ca.namePlaceholder')} value={creating.name} onChange={(e) => setNew('name', e.target.value)} />
              </div>
              <div className="field">
                <label htmlFor="na-name-ar">{t('ca.nameAr')}</label>
                <input id="na-name-ar" dir="rtl" maxLength={255} value={creating.nameAr} onChange={(e) => setNew('nameAr', e.target.value)} />
                <span className="note">{t('ca.nameArNote')}</span>
              </div>
              <ParentSelect id="na-parent" accounts={accounts} type={creating.accountType} value={creating.parentId} onChange={(v) => setNew('parentId', v)} locale={locale} t={t} />
              <div className="field">
                <label htmlFor="na-normal">{t('ca.normalBalance')}</label>
                <select id="na-normal" value={creating.normalBalance} onChange={(e) => setNew('normalBalance', e.target.value as NewAccountForm['normalBalance'])}>
                  <option value="DEBIT">{t('ca.debit')}</option>
                  <option value="CREDIT">{t('ca.credit')}</option>
                </select>
                {creating.normalBalance !== defaultNormalBalance(creating.accountType) && (
                  <span className="note">{t('ca.contraNote', {
                    type: locale === 'en' ? typeLabel(creating.accountType, locale).toLowerCase() : typeLabel(creating.accountType, locale),
                    side: locale === 'en' ? defaultNormalBalance(creating.accountType).toLowerCase() : t(defaultNormalBalance(creating.accountType) === 'DEBIT' ? 'ca.debit' : 'ca.credit'),
                  })}</span>
                )}
              </div>
              <div className="field">
                <label htmlFor="na-from">{t('ca.activeFrom')}</label>
                <input id="na-from" type="date" required value={creating.activeFrom} onChange={(e) => setNew('activeFrom', e.target.value)} />
              </div>
              <div className="field">
                <label htmlFor="na-currency">{t('ca.currency')}</label>
                <select id="na-currency" value={creating.currencyRestriction} onChange={(e) => setNew('currencyRestriction', e.target.value)}>
                  <option value="">{t('ca.anyCurrency')}</option>
                  {currencies.map((c) => <option key={c.code} value={c.code}>{t('ca.only', { code: c.code, name: c.nameEn })}</option>)}
                </select>
                <span className="note">{t('ca.fixed')}</span>
              </div>
              <ClassificationFields type={creating.accountType} idPrefix="na" values={creating} onChange={(field, value) => setNew(field, value)} locale={locale} t={t} />
              <fieldset className="choice full">
                <legend>{t('ca.options')}</legend>
                <label><input type="checkbox" checked={creating.isControlAccount} onChange={(e) => setNew('isControlAccount', e.target.checked)} /> {t('ca.control')}</label>
                <label><input type="checkbox" checked={creating.reconciliationRequired} onChange={(e) => setNew('reconciliationRequired', e.target.checked)} /> {t('ca.reconcile')}</label>
              </fieldset>
              <div className="actions">
                <button type="button" className="button secondary" onClick={() => setCreating(null)}>{t('ca.cancel')}</button>
                <button type="submit" className="button" disabled={busy}>{t('ca.create')}</button>
              </div>
            </form>
          </section>
        )}

        <section className="panel">
          <div className="toolbar">
            <TabList className="tabs" aria-label={t('ca.accountType')}>
              {(['ALL', ...ACCOUNT_TYPES] as Tab[]).map((key) => (
                <button key={key} type="button" role="tab" aria-selected={tab === key} className={`tab${tab === key ? ' active' : ''}`} onClick={() => setTab(key)}>
                  {key === 'ALL' ? t('ca.all') : typePlural(key, locale)} <span className="tab-count">{counts[key]}</span>
                </button>
              ))}
            </TabList>
            <div className="toolbar-end">
              <label className="check-label"><input type="checkbox" checked={showInactive} onChange={(e) => setShowInactive(e.target.checked)} /> {t('ca.showInactive')}</label>
              <div className="search-input">
                <Search size={16} aria-hidden="true" />
                <input type="search" placeholder={t('ca.search')} aria-label={t('ca.searchLabel')} value={search} onChange={(e) => setSearch(e.target.value)} />
              </div>
            </div>
          </div>

          {!accounts && !error && entityId && <p className="empty">{t('ca.loading')}</p>}
          {accounts && accounts.length === 0 && (
            <div className="empty-state">
              <span className="empty-icon"><ListTree size={26} aria-hidden="true" /></span>
              <h3>{t('ca.none')}</h3>
              <p>{t('ca.noneText')} {manage ? t('ca.noneManage') : t('ca.noneOther')}</p>
              {manage && !creating && <button type="button" className="button secondary" onClick={() => startCreate()}><Plus size={17} aria-hidden="true" /> {t('ca.byHand')}</button>}
            </div>
          )}
          {accounts && accounts.length > 0 && rows.length === 0 && <p className="empty">{t('ca.noMatch')}</p>}

          {rows.length > 0 && (
            <div className="table-wrap">
              <table className="accounts-table">
                <thead>
                  <tr>
                    <th style={{ width: '14%' }}>{t('ca.code')}</th>
                    <th>{t('ca.name')}</th>
                    <th>{t('ca.type')}</th>
                    <th>{t('ca.reporting')}</th>
                    <th>{t('ca.status')}</th>
                    {manage && <th aria-label={t('ca.actions')} />}
                  </tr>
                </thead>
                <tbody>
                  {rows.map(({ account, depth, hasChildren, matches }) => {
                    const open = editing?.id === account.id;
                    const parent = account.parentId ? byId.get(account.parentId) : undefined;
                    const reporting = [account.balanceSheetClassification, account.plClassification, account.cashFlowClassification, account.ociClassification]
                      .map((value) => classificationLabel(value, locale)).filter((l): l is string => Boolean(l));
                    const name = names(account, locale);
                    return (
                      <Fragment key={account.id}>
                        <tr className={`${account.isActive ? '' : 'muted'}${open ? ' selected' : ''}${matches ? '' : ' context-row'}`}>
                          <td><span className="account-code">{account.code}</span></td>
                          <td>
                            <div className="tree-name" style={{ paddingInlineStart: `${depth * 22}px` }}>
                              {depth > 0 && <ChevronRight size={14} className="tree-branch" aria-hidden="true" />}
                              <span>
                                <span className={hasChildren ? 'heading-name' : undefined}>{name.first}</span>
                                {name.second && <span className="secondary-name" dir={locale === 'ar' ? 'ltr' : 'rtl'}>{name.second}</span>}
                              </span>
                            </div>
                          </td>
                          <td>
                            <span className={`type-pill type-${account.accountType.toLowerCase()}`}>{typeLabel(account.accountType, locale)}</span>
                            {account.normalBalance !== defaultNormalBalance(account.accountType) && <span className="tag" title={t('ca.contraTitle')}>{t('ca.contra')}</span>}
                          </td>
                          <td>
                            {reporting.length > 0 ? reporting.map((l) => <span key={l} className="tag">{l}</span>) : <span className="muted">—</span>}
                          </td>
                          <td>
                            <div className="tag-row">
                              {!account.isActive && <span className="tag">{t('ca.inactive')}</span>}
                              {account.isControlAccount && <span className="tag info">{t('ca.controlTag')}</span>}
                              {account.blockedForPosting && <span className="tag warn">{t('ca.blocked')}</span>}
                              {account.reconciliationRequired && <span className="tag">{t('ca.reconcileTag')}</span>}
                              {account.currencyRestriction && <span className="tag">{t('ca.onlyTag', { code: account.currencyRestriction })}</span>}
                              {account.activeTo && <span className="tag">{t('ca.until', { date: account.activeTo })}</span>}
                              {account.isActive && !account.isControlAccount && !account.blockedForPosting && !account.reconciliationRequired && !account.currencyRestriction && !account.activeTo && <span className="muted">{t('ca.active')}</span>}
                            </div>
                          </td>
                          {manage && (
                            <td>
                              <div className="row-actions">
                                <button type="button" className="icon-button" title={t('ca.addUnder', { code: account.code })} aria-label={t('ca.addUnder', { code: account.code })} onClick={() => startCreate(account)}>
                                  <Plus size={16} aria-hidden="true" />
                                </button>
                                <button type="button" className="icon-button" title={t('ca.edit', { code: account.code })} aria-label={t('ca.edit', { code: account.code })} aria-expanded={open}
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
                                  {t('ca.editNote', {
                                    type: typeLabel(account.accountType, locale),
                                    side: locale === 'en' ? account.normalBalance.toLowerCase() : t(account.normalBalance === 'DEBIT' ? 'ca.debit' : 'ca.credit'),
                                    currency: account.currencyRestriction ? t('ca.editNoteCurrency', { code: account.currencyRestriction }) : '',
                                    from: account.activeFrom,
                                    parent: parent ? t('ca.editNoteParent', { code: parent.code }) : '',
                                  })}
                                </p>
                                <div className="field">
                                  <label htmlFor="ea-name">{t(locale === 'ar' ? 'ca.nameEn' : 'ca.name')}</label>
                                  <input id="ea-name" dir="ltr" required maxLength={255} value={editing.edit.name} onChange={(e) => setEdit('name', e.target.value)} />
                                </div>
                                <div className="field">
                                  <label htmlFor="ea-name-ar">{t('ca.nameAr')}</label>
                                  <input id="ea-name-ar" dir="rtl" required maxLength={255} value={editing.edit.nameAr} onChange={(e) => setEdit('nameAr', e.target.value)} />
                                </div>
                                <ParentSelect id="ea-parent" accounts={accounts ?? []} type={account.accountType} accountId={account.id} value={editing.edit.parentId} onChange={(v) => setEdit('parentId', v)} locale={locale} t={t} />
                                <div className="field">
                                  <label htmlFor="ea-to">{t('ca.lastActive')}</label>
                                  <input id="ea-to" type="date" min={account.activeFrom} value={editing.edit.activeTo} onChange={(e) => setEdit('activeTo', e.target.value)} />
                                </div>
                                <ClassificationFields type={account.accountType} idPrefix="ea" values={editing.edit} onChange={(field, value) => setEdit(field, value)} locale={locale} t={t} />
                                <fieldset className="choice full">
                                  <legend>{t('ca.statusLegend')}</legend>
                                  <label><input type="checkbox" checked={editing.edit.isActive} onChange={(e) => setEdit('isActive', e.target.checked)} /> {t('ca.activeCheck')}</label>
                                  <label><input type="checkbox" checked={editing.edit.blockedForPosting} onChange={(e) => setEdit('blockedForPosting', e.target.checked)} /> {t('ca.blockedCheck')}</label>
                                  <label><input type="checkbox" checked={editing.edit.reconciliationRequired} onChange={(e) => setEdit('reconciliationRequired', e.target.checked)} /> {t('ca.reconcile')}</label>
                                </fieldset>
                                <div className="actions">
                                  <button type="button" className="button secondary" onClick={() => setEditing(null)}>{t('ca.cancel')}</button>
                                  <button type="submit" className="button" disabled={busy}>{t('ca.saveChanges')}</button>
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
