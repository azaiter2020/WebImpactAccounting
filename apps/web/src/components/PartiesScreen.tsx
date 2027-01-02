'use client';

import { Contact, CirclePause, Download, FileText, Pencil, Plus, Printer, Search, Truck, Upload, MessagesSquare, Users } from 'lucide-react';
import { errorText } from '../lib/api-error';
import Link from 'next/link';
import { FormEvent, useEffect, useRef, useState } from 'react';
import { FormDialog } from './FormDialog';
import { Hidden } from './Hidden';
import { ScreenMessage } from './ScreenMessage';
import { EmptyState } from './EmptyState';
import { LoadProblem } from './LoadProblem';
import { useLocale } from './LocaleProvider';
import { PageHeader } from './PageHeader';
import { CustomerActivitiesPanel } from './CrmActivities';
import { PartyContactsPanel } from './PartyContacts';
import { PartyImportPanel } from './PartyImportPanel';
import { PartyHold } from './PartyHold';
import { AttachmentsPanel } from './AttachmentsPanel';
import { saveText } from '../lib/audit';
import { exportParties } from '../lib/party-import';
import { localToday } from '../lib/periods';
import { Sidebar } from './Sidebar';
import { SessionNotice } from './SessionNotice';
import { useSession } from './SessionProvider';
import { useSeries } from './useSeries';
import { can, canOpen } from '../lib/access';
import { KIND_TEXT, type Kind } from '../lib/ar-ap';
import { formatAmount } from '../lib/amounts';
import { listCurrencies, type Currency } from '../lib/currencies';
import { listAccounts, postableAccounts, type Account } from '../lib/fx-revaluation';
import { screenLabel } from '../lib/navigation';
import { listEntities } from '../lib/session';
import { statementHref } from '../lib/statements';
import {
  PARTY_TEXT, accountLockReason, holdOf, assignControlAccount, bankDetailsChanged, createParty, partiesWithoutAccount, createPartyRequest, listPartyRecords, newPartyForm, partyForm, partyFormProblem,
  updateParty, updatePartyRequest, type PartyForm, type PartyRecord,
} from '../lib/parties';
import { useLoads } from '../lib/use-loads';
import { FormProblem } from './FormProblem';
import { RecordDialog } from './RecordDialog';

/** Customers (kind 'ar') or suppliers (kind 'ap'): the list, a new one, and editing one. */
export function PartiesScreen({ kind }: { kind: Kind }) {
  const k = KIND_TEXT[kind];
  const p = PARTY_TEXT[kind];
  const { token, entityId, access } = useSession();
  /** The sensitive part: a customer's credit limit, a supplier's bank details. */
  const sees = can(access, kind === 'ar' ? 'seeCreditLimits' : 'seeBankDetails');
  const sets = sees && can(access, kind === 'ar' ? 'changeCreditLimits' : 'changeBankDetails');
  const { locale, t } = useLocale();
  const [records, setRecords] = useState<PartyRecord[]>([]);
  const [loadError, setLoadError] = useState('');
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [currencies, setCurrencies] = useState<Currency[]>([]);
  const [baseCurrency, setBaseCurrency] = useState('');
  const [showInactive, setShowInactive] = useState(false);
  const [heldOnly, setHeldOnly] = useState(false);
  const [query, setQuery] = useState('');
  /** The party being edited (null: a new one), or no form open. */
  const [editing, setEditing] = useState<{ record: PartyRecord | null; form: PartyForm } | null>(null);
  const [message, setMessage] = useState<{ text: string; ok: boolean } | null>(null);
  const [saving, setSaving] = useState(false);
  const [importing, setImporting] = useState(false);
  /** The party whose contacts are open. */
  const [contactsOf, setContactsOf] = useState<PartyRecord | null>(null);
  /** The customer whose calls and follow-ups are open (?activities= from a follow-up). */
  const [activitiesOf, setActivitiesOf] = useState<string | null>(null);
  useEffect(() => { if (kind === 'ar') setActivitiesOf(new globalThis.URLSearchParams(globalThis.location.search).get('activities')); }, [kind]);
  /** The party whose hold is open, for someone who may change the hold but not the party. */
  const [holdOfId, setHoldOfId] = useState<string | null>(null);
  /** The account chosen for the parties that have none. */
  const [backfillAccount, setBackfillAccount] = useState('');

  const canCreate = can(access, kind === 'ar' ? 'createCustomer' : 'createSupplier');
  const canEdit = can(access, kind === 'ar' ? 'editCustomer' : 'editSupplier');
  const canHold = can(access, kind === 'ar' ? 'holdCustomer' : 'holdSupplier');
  const canActivities = kind === 'ar' && can(access, 'readCrm');
  const active = canActivities ? records.find((r) => r.id === activitiesOf) : undefined;
  const holding = !canEdit && canHold ? records.find((r) => r.id === holdOfId) : undefined;
  // The customer or supplier series: one added without a code takes its next code.
  const [added, setAdded] = useState(0);
  const series = useSeries(token, entityId, kind === 'ar' ? 'CUSTOMER' : 'SUPPLIER', canCreate, added);
  const canStatement = canOpen(`/${kind}/statement`, access);
  const label = (a: Pick<Account, 'code' | 'nameEn' | 'nameAr'>) => `${a.code} ${locale === 'ar' && a.nameAr ? a.nameAr : a.nameEn}`;

  /** A customer or supplier the address names (from the file register), until the list has it. */
  const wanted = useRef<string | null>(null);
  useEffect(() => { wanted.current = new globalThis.URLSearchParams(globalThis.location?.search ?? '').get('id'); }, []);
  // Once listed: open it for editing (where its files are), or else narrow the list to it.
  useEffect(() => {
    const record = wanted.current ? records.find((r) => r.id === wanted.current) : undefined;
    if (!record) return;
    wanted.current = null;
    if (!record.is_active) setShowInactive(true);
    if (canEdit) setEditing({ record, form: partyForm(record, kind) });
    else setQuery(record.code);
  }, [records, canEdit, kind]);

  async function load() {
    if (!token || !entityId) return;
    try {
      setRecords(await listPartyRecords(token, entityId, kind));
      setLoadError('');
    } catch (error) {
      setLoadError(errorText(error, t, t(`fail.${kind}.loadParties`)));
    }
  }

  const loads = useLoads();
  const { watch } = loads;

  useEffect(() => {
    if (!token || !entityId) return;
    let current = true;
    void load();
    listAccounts(token, entityId).then(
      (list) => { if (current) setAccounts(list.filter((a) => a.accountType === p.accountType)); },
      () => { /* Then none to choose; the screen says so. */ },
    );
    watch('listCurrencies', listCurrencies(token).then((list) => { if (current) setCurrencies(list); }));
    listEntities(token).then(
      (entities) => { if (current) setBaseCurrency(entities.find((e) => e.id === entityId)?.baseCurrency ?? ''); },
      () => {},
    );
    return () => { current = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token, entityId, kind, watch]);

  async function download() {
    if (!token || !entityId) return;
    try {
      const { csv } = await exportParties(token, entityId, kind);
      saveText(`${kind === 'ar' ? 'customers' : 'suppliers'}-${localToday(new Date())}.csv`, csv);
    } catch (error) {
      setMessage({ text: errorText(error, t, t('exp.failed')), ok: false });
    }
  }

  function open(record: PartyRecord | null) {
    setMessage(null);
    setEditing({ record, form: record ? partyForm(record, kind) : newPartyForm(baseCurrency) });
  }

  function change<K extends keyof PartyForm>(field: K, value: PartyForm[K]) {
    setEditing((e) => (e ? { ...e, form: { ...e.form, [field]: value } } : e));
  }

  const problem = editing ? partyFormProblem(editing.form, kind, editing.record === null, locale, series !== null) : null;
  const lockReason = editing ? accountLockReason(editing.record, kind, locale) : null;

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!editing || problem || !token || !entityId) return;
    setSaving(true);
    setMessage(null);
    try {
      if (editing.record) {
        const changes = updatePartyRequest(editing.form, editing.record, kind);
        if (Object.keys(changes).length > 0) await updateParty(token, entityId, kind, editing.record.id, changes);
        setMessage({ text: t('party.saved', { name: editing.form.name.trim() }), ok: true });
      } else {
        await createParty(token, entityId, kind, createPartyRequest(editing.form, kind, sets));
        setAdded((n) => n + 1);
        setMessage({ text: t('party.created', { name: editing.form.name.trim() }), ok: true });
      }
      setEditing(null);
      await load();
    } catch (error) {
      setMessage({ text: errorText(error, t, t(`fail.${kind}.saveParty`)), ok: false });
    } finally {
      setSaving(false);
    }
  }

  async function backfill() {
    if (!token || !entityId || !backfillAccount) return;
    setSaving(true);
    setMessage(null);
    try {
      const result = await assignControlAccount(token, entityId, kind, backfillAccount);
      const account = accounts.find((a) => a.id === backfillAccount);
      const codes = result.codes.length > 0 ? ` (${result.codes.slice(0, 10).join(', ')}${result.codes.length > 10 ? ', …' : ''})` : '';
      setMessage({ text: t(`party.${kind}.backfillDone`, { account: account ? label(account) : t('party.theAccount'), count: result.updated, codes }), ok: true });
      setBackfillAccount('');
      await load();
    } catch (error) {
      setMessage({ text: errorText(error, t, t(`fail.${kind}.setAccount`)), ok: false });
    } finally {
      setSaving(false);
    }
  }

  const missing = partiesWithoutAccount(records);
  const needle = query.trim().toLowerCase();
  const anyHeld = records.some((r) => holdOf(r, kind).held);
  const shown = records.filter((r) => (showInactive || r.is_active) && (!heldOnly || holdOf(r, kind).held)
    && (!needle || [r.code, r.name, r.email ?? ''].some((v) => v.toLowerCase().includes(needle))));
  const accountName = (id: string | null) => {
    const account = accounts.find((a) => a.id === id);
    return account ? label(account) : id ? t('party.notActive') : '-';
  };
  const form = editing?.form;
  // A usual currency the company no longer uses is still shown, so the form keeps it unless changed.
  const currencyOptions = form && form.currency && !currencies.some((c) => c.code === form.currency)
    ? [...currencies.map((c) => ({ code: c.code, label: `${c.code} ${c.nameEn}` })), { code: form.currency, label: t('party.noLongerUsed', { code: form.currency }) }]
    : currencies.map((c) => ({ code: c.code, label: `${c.code} ${c.nameEn}` }));
  // Only accounts that can take postings are offered; the current account stays choosable even
  // if it is no longer active, open for posting, or of the right type.
  const postable = postableAccounts(accounts, undefined, form?.accountId);
  const accountOptions: Pick<Account, 'id' | 'code' | 'nameEn' | 'nameAr'>[] = form && form.accountId && !accounts.some((a) => a.id === form.accountId)
    ? [...postable, { id: form.accountId, code: '', nameEn: t('party.currentNotActive') }]
    : postable;
  const newButton = canCreate
    ? <button className="button" type="button" onClick={() => open(null)} disabled={!entityId}><Plus size={16} aria-hidden="true" /> {t(`party.${kind}.new`)}</button>
    : undefined;

  return (
    <div className="shell">
      <Sidebar active={kind} />
      <main className="main">
        <PageHeader screen={kind} title={`${k.Party}s`} actionsClassName="no-print"
          actions={<>
            <Link className="button secondary" href={`/${kind}/invoices`}>{screenLabel(`${kind}-invoices`, k.invoices, locale)}</Link>
            <Link className="button secondary" href={kind === 'ar' ? '/ar/receipts' : '/ap/payments'}>{screenLabel(kind === 'ar' ? 'ar-receipts' : 'ap-payments', k.settlements, locale)}</Link>
            {records.length > 0 && (
              <button className="button secondary" type="button" disabled={shown.length === 0} onClick={() => globalThis.print()}><Printer size={16} aria-hidden="true" /> {t('report.print')}</button>
            )}
            {records.length > 0 && (
              <button className="button secondary" type="button" onClick={() => void download()}><Download size={16} aria-hidden="true" /> {t('exp.button')}</button>
            )}
            {canCreate && !importing && (
              <button className="button secondary" type="button" disabled={!entityId} onClick={() => { setMessage(null); setImporting(true); }}>
                <Upload size={16} aria-hidden="true" /> {t('jimp.open')}
              </button>
            )}
            {newButton}
          </>} />
        <SessionNotice />
        <LoadProblem loads={loads} />
        <ScreenMessage ok={message?.ok} text={message?.text} />

        {importing && token && entityId && (
          <div className="no-print"><PartyImportPanel kind={kind} token={token} entityId={entityId} accounts={postableAccounts(accounts)} locale={locale} t={t}
            onCancel={() => setImporting(false)}
            onDone={(result) => {
              setImporting(false);
              setMessage({ ok: true, text: t(result.existed ? 'pimp.addedBefore' : result.rows.length === 1 ? `pimp.${kind}.addedOne` : `pimp.${kind}.addedMany`, { n: result.rows.length }) });
              void load();
            }} /></div>
        )}

        {canEdit && missing.length > 0 && (
          <section className="panel no-print">
            <h2>{t(`party.${kind}.missingTitle`, { count: missing.length })}</h2>
            <p className="muted">{t(`party.${kind}.missingText`, { codes: `${missing.slice(0, 10).map((r) => r.code).join(', ')}${missing.length > 10 ? ', …' : ''}` })}</p>
            <div className="inline-form">
              <label htmlFor="backfill-account">{t(`party.${kind}.account`)}</label>
              <select id="backfill-account" value={backfillAccount} onChange={(e) => setBackfillAccount(e.target.value)}>
                <option value="">{t('party.chooseAccount')}</option>
                {postableAccounts(accounts).map((a) => <option key={a.id} value={a.id}>{label(a)}</option>)}
              </select>
              <button className="button" type="button" disabled={saving || !backfillAccount} onClick={() => void backfill()}>
                {t('party.setAll', { count: missing.length })}
              </button>
            </div>
          </section>
        )}

        {editing && form && (
          <FormDialog title={editing.record ? t('party.edit', { code: editing.record.code }) : t(`party.${kind}.new`)} onClose={() => setEditing(null)}>
            <form className="form" onSubmit={save}>
              <div className="field">
                <label htmlFor="party-code">{t('party.code')}</label>
                <input id="party-code" value={form.code} onChange={(e) => change('code', e.target.value)} disabled={editing.record !== null} required={!series}
                  placeholder={editing.record ? undefined : series?.next} aria-describedby={!editing.record && series ? 'party-code-hint' : undefined} />
                {!editing.record && series && <span className="muted" id="party-code-hint">{t('dseries.leaveEmpty', { next: series.next })}</span>}
                {editing.record && <span className="muted">{t('party.codeStays')}</span>}
              </div>
              <div className="field"><label htmlFor="party-name">{t('party.name')}</label><input id="party-name" value={form.name} onChange={(e) => change('name', e.target.value)} required /></div>
              <div className="field"><label htmlFor="party-name-ar">{t('party.nameAr')}</label><input id="party-name-ar" dir="rtl" value={form.nameAr} onChange={(e) => change('nameAr', e.target.value)} /></div>
              <div className="field"><label htmlFor="party-tax">{t('party.taxId')}</label><input id="party-tax" value={form.taxId} onChange={(e) => change('taxId', e.target.value)} /></div>
              <div className="field"><label htmlFor="party-email">{t('party.email')}</label><input id="party-email" type="email" dir="ltr" value={form.email} onChange={(e) => change('email', e.target.value)} /></div>
              <div className="field"><label htmlFor="party-phone">{t('party.phone')}</label><input id="party-phone" dir="ltr" value={form.phone} onChange={(e) => change('phone', e.target.value)} /></div>
              <div className="field">
                <label htmlFor="party-currency">{t('party.usualCurrency')}</label>
                <select id="party-currency" value={form.currency} onChange={(e) => change('currency', e.target.value)}>
                  <option value="">{t('party.noneOption')}</option>
                  {currencyOptions.map((c) => <option key={c.code} value={c.code}>{c.label}</option>)}
                </select>
                <span className="muted">{t('party.onlyCompany')} <Link href="/currencies">{t('party.chooseMore')}</Link>.</span>
              </div>
              <div className="field">
                <label htmlFor="party-account">{t(`party.${kind}.account`)}</label>
                <select id="party-account" value={form.accountId} onChange={(e) => change('accountId', e.target.value)} disabled={lockReason !== null} required>
                  <option value="">{t('party.chooseAccount')}</option>
                  {accountOptions.map((a) => <option key={a.id} value={a.id}>{a.code ? label(a) : a.nameEn}</option>)}
                </select>
                {lockReason && <span className="muted">{lockReason}</span>}
                {accounts.length === 0 && <span className="warning-text">{t(`party.${kind}.noAccounts`)}</span>}
              </div>
              <div className="field"><label htmlFor="party-terms">{t('party.terms')}</label><input id="party-terms" inputMode="numeric" value={form.paymentTermDays} onChange={(e) => change('paymentTermDays', e.target.value)} /></div>
              {(kind === 'ap' || (sees && (sets || editing.record))) && <div className="field"><label htmlFor="party-extra">{t(`party.${kind}.extra`)}</label><input id="party-extra" inputMode="decimal" value={form.extra} disabled={kind === 'ar' && !sets} onChange={(e) => change('extra', e.target.value)} />{kind === 'ar' && <span className="muted">{t('credit.limitHint')}</span>}</div>}
              {kind === 'ap' && sees && (sets || editing.record) && (
                <fieldset className="full-line form-group" disabled={!sets}>
                  <legend>{t('party.bank.title')}</legend>
                  <p className="muted">{t('party.bank.note')}</p>
                  <div className="form">
                    <div className="field"><label htmlFor="party-bank">{t('party.bank.name')}</label><input id="party-bank" maxLength={255} value={form.bankName} onChange={(e) => change('bankName', e.target.value)} /></div>
                    <div className="field"><label htmlFor="party-holder">{t('party.bank.holder')}</label><input id="party-holder" maxLength={255} value={form.bankAccountName} onChange={(e) => change('bankAccountName', e.target.value)} /></div>
                    <div className="field"><label htmlFor="party-iban">{t('party.bank.iban')}</label><input id="party-iban" dir="ltr" autoComplete="off" spellCheck={false} maxLength={42} value={form.iban} onChange={(e) => change('iban', e.target.value)} /></div>
                    <div className="field"><label htmlFor="party-account-number">{t('party.bank.number')}</label><input id="party-account-number" dir="ltr" autoComplete="off" maxLength={50} value={form.bankAccountNumber} onChange={(e) => change('bankAccountNumber', e.target.value)} /></div>
                    <div className="field"><label htmlFor="party-swift">{t('party.bank.swift')}</label><input id="party-swift" dir="ltr" autoComplete="off" spellCheck={false} maxLength={14} value={form.swiftBic} onChange={(e) => change('swiftBic', e.target.value)} /></div>
                  </div>
                  {editing.record?.bank_details_changed_at && (
                    <p className="muted">{t('party.bank.changed', { name: editing.record.bank_details_changed_by_name ?? '', date: editing.record.bank_details_changed_at.slice(0, 10) })}</p>
                  )}
                  {bankDetailsChanged(form, editing.record) && <p className="warning-text" role="note">{t('party.bank.changing')}</p>}
                </fieldset>
              )}
              {editing.record && (
                <div className="field">
                  <label htmlFor="party-active">
                    <input id="party-active" type="checkbox" checked={form.isActive} onChange={(e) => change('isActive', e.target.checked)} /> {t('party.active')}
                  </label>
                  <span className="muted">{t(`party.${kind}.inactiveNote`)}</span>
                </div>
              )}
              <FormProblem hint problem={problem} form="party" className="warning-text full-line" />
              <div className="actions">
                <button className="button" type="submit" disabled={saving || problem !== null}>{saving ? t('party.saving') : editing.record ? t('party.save') : t(`party.${kind}.create`)}</button>
                <button className="button secondary" type="button" onClick={() => setEditing(null)}>{t('party.cancel')}</button>
              </div>
            </form>
            {editing.record && token && entityId && (
              <PartyHold token={token} entityId={entityId} kind={kind} record={editing.record} canHold={canHold}
                onChanged={(changed, text) => {
                  setEditing((e) => (e ? { ...e, record: changed } : e));
                  setRecords((all) => all.map((r) => (r.id === changed.id ? changed : r)));
                  setMessage({ text, ok: true });
                }} />
            )}
            {editing.record && entityId && (
              <AttachmentsPanel token={token} entityId={entityId} ownerType={kind === 'ar' ? 'customer' : 'supplier'} ownerId={editing.record.id} status="OPEN"
                canRead={can(access, 'readAttachments')} canAttach={can(access, 'attachFiles')} canRemove={can(access, 'removeAttachments')} />
            )}
          </FormDialog>
        )}

        {holding && token && entityId && (
          <RecordDialog recordId={holding.id} onClose={() => setHoldOfId(null)}>
            <section className="panel no-print">
              <h2>{holding.code} · {locale === 'ar' && holding.name_ar ? holding.name_ar : holding.name}</h2>
              <PartyHold key={holding.id} token={token} entityId={entityId} kind={kind} record={holding} canHold={canHold}
                onChanged={(changed, text) => {
                  setRecords((all) => all.map((r) => (r.id === changed.id ? changed : r)));
                  setMessage({ text, ok: true });
                }} />
            </section>
          </RecordDialog>
        )}

        {contactsOf && entityId && (
          <div className="no-print"><PartyContactsPanel key={contactsOf.id} token={token} entityId={entityId} kind={kind} canEdit={canEdit}
            party={{ id: contactsOf.id, code: contactsOf.code, name: locale === 'ar' && contactsOf.name_ar ? contactsOf.name_ar : contactsOf.name }}
            onClose={() => setContactsOf(null)} /></div>
        )}

        {active && entityId && (
          <div className="no-print"><CustomerActivitiesPanel key={active.id} token={token} entityId={entityId} canManage={can(access, 'manageCrm')}
            customer={{ id: active.id, code: active.code, name: locale === 'ar' && active.name_ar ? active.name_ar : active.name }} onClose={() => setActivitiesOf(null)} /></div>
        )}

        <section className="panel">
          <div className="toolbar">
            <h2>{t(`party.${kind}.list`)} <span className="tab-count">{shown.length}</span></h2>
            <div className="toolbar-end no-print">
              <label className="check-label">
                <input type="checkbox" checked={showInactive} onChange={(e) => setShowInactive(e.target.checked)} /> {t('party.showInactive')}
              </label>
              {(anyHeld || heldOnly) && (
                <label className="check-label">
                  <input type="checkbox" checked={heldOnly} onChange={(e) => setHeldOnly(e.target.checked)} /> {t(`hold.${kind}.only`)}
                </label>
              )}
              <div className="search-input">
                <Search size={16} aria-hidden="true" />
                <input type="search" placeholder={t('party.searchPlaceholder')} value={query} onChange={(e) => setQuery(e.target.value)} aria-label={t(`party.${kind}.search`)} />
              </div>
            </div>
          </div>
          {shown.length > 0 && (
            <p className="print-only muted">
              {[
                t('party.printAsOf', { date: localToday(new Date()) }),
                query.trim() ? `${t('party.printSearch')}: ${query.trim()}` : null,
                t(showInactive ? 'party.printWithInactive' : 'party.printActiveOnly'),
                heldOnly ? t(`hold.${kind}.only`) : null,
              ].filter(Boolean).join(' · ')}
            </p>
          )}
          <ScreenMessage text={loadError} />
          {records.length === 0 && !loadError ? (
            <EmptyState icon={kind === 'ar' ? Contact : Truck} title={t(`party.${kind}.none`)} action={newButton}>
              {t(`party.${kind}.noneText`)}
            </EmptyState>
          ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr><th>{t('party.code')}</th><th>{t('party.name')}</th><th>{t('party.colCurrency')}</th><th>{t(`party.${kind}.account`)}</th><th>{t('party.colTerms')}</th><th className="number">{t(`party.${kind}.extra`)}</th><th>{t('party.colStatus')}</th><th className="no-print" /></tr>
              </thead>
              <tbody>
                {shown.length === 0 && <tr><td colSpan={8} className="empty">{t(`party.${kind}.noMatch`)}</td></tr>}
                {shown.map((r) => (
                  <tr key={r.id}>
                    <td><span className="account-code">{r.code}</span></td>
                    <td><strong className="cell-title">{locale === 'ar' && r.name_ar ? r.name_ar : r.name}</strong>{r.email && <div className="muted" dir="ltr">{r.email}</div>}</td>
                    <td>{r.currency || '—'}</td>
                    <td>{r.account_id ? accountName(r.account_id) : <span className="tag warn">{t('party.noneNeeded')}</span>}</td>
                    <td>{t('party.days', { count: r.payment_term_days })}</td>
                    <td className="number">{kind === 'ar' ? sees ? formatAmount(r.credit_limit ?? '0') : <Hidden /> : `${formatAmount(r.withholding_tax_rate ?? '0')}%`}</td>
                    <td><span className={r.is_active ? 'state state-open' : 'state state-future'}>{r.is_active ? t('party.active') : t('party.inactive')}</span>
                      {holdOf(r, kind).held && <span className="tag warn" title={holdOf(r, kind).reason ?? undefined}>{t(`hold.${kind}.tag`)}</span>}</td>
                    <td className="row-actions no-print"><button className="icon-button" type="button" onClick={() => setContactsOf(contactsOf?.id === r.id ? null : r)}
                      aria-pressed={contactsOf?.id === r.id} title={t('pcon.open', { name: r.name })} aria-label={t('pcon.open', { name: r.name })}><Users size={16} aria-hidden="true" /></button>{canActivities && (
                      <button className="icon-button" type="button" aria-pressed={activitiesOf === r.id} title={t('crm.act.open', { name: r.name })} aria-label={t('crm.act.open', { name: r.name })}
                        onClick={() => setActivitiesOf(activitiesOf === r.id ? null : r.id)}><MessagesSquare size={16} aria-hidden="true" /></button>
                    )}{canStatement && (
                      <Link className="icon-button" href={statementHref(kind, r.id)} title={t('stmt.open', { name: r.name })} aria-label={t('stmt.open', { name: r.name })}><FileText size={16} aria-hidden="true" /></Link>
                    )}{canEdit && (
                      <button className="icon-button" type="button" onClick={() => open(r)} title={t('party.edit', { code: r.code })} aria-label={t('party.edit', { code: r.code })}><Pencil size={16} aria-hidden="true" /></button>
                    )}{!canEdit && canHold && (
                      <button className="icon-button" type="button" onClick={() => setHoldOfId(holdOfId === r.id ? null : r.id)} aria-pressed={holdOfId === r.id}
                        title={`${t(`hold.${kind}.title`)}: ${r.name}`} aria-label={`${t(`hold.${kind}.title`)}: ${r.name}`}><CirclePause size={16} aria-hidden="true" /></button>
                    )}</td>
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
