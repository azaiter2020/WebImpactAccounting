'use client';

import { Paperclip, Plus, Printer, Upload } from 'lucide-react';
import Link from 'next/link';
import { FormEvent, useCallback, useEffect, useState, type ReactNode } from 'react';
import { withFileCount } from '../../lib/attachments';
import { FormDialog } from '../../components/FormDialog';
import { ScreenMessage } from '../../components/ScreenMessage';
import { AttachmentsPanel } from '../../components/AttachmentsPanel';
import { RecordHistory } from '../../components/RecordHistory';
import { AppLink } from '../../components/AppLink';
import { useLocale } from '../../components/LocaleProvider';
import { useShownRecord } from '../../components/useShownRecord';
import { PageHeader } from '../../components/PageHeader';
import { Sidebar } from '../../components/Sidebar';
import { useSession } from '../../components/SessionProvider';
import { SessionNotice } from '../../components/SessionNotice';
import { can } from '../../lib/access';
import { amountString, formatAmount, parseAmount } from '../../lib/amounts';
import { listAccounts, type Account } from '../../lib/fx-revaluation';
import { journalPrintHref } from '../../lib/journal-print';
import { journalRegisterHref } from '../../lib/journal-register-print';
import type { Locale, Translate } from '../../lib/i18n';
import {
  JOURNAL_STATUSES, VersionConflictError, describeTags, hasDimensions, createJournal, describeSource, describeStatus, editableHere,
  firstOfNextMonth, getJournal, journalAction, journalActions, journalForm, journalFormProblem, journalRequest, listJournals, newJournalForm,
  reverseJournal, updateJournal, filterFromAddress,
  type Journal, type JournalFilter, type JournalForm, type JournalSummary, type WorkflowAction,
} from '../../lib/journals';
import { listCurrencies, type Currency } from '../../lib/currencies';
import { localToday } from '../../lib/periods';
import { listEntities } from '../../lib/session';
import { loadTagLists, type TagLists } from '../../lib/structure';
import { loadControlParties } from '../../lib/ar-ap';
import type { ControlParties } from '../../lib/journals';

type Dimensions = TagLists;

import { apiErrorOf, errorText } from '../../lib/api-error';
import { JournalEditor, accountName } from '../../components/JournalEditor';
import { JournalImportPanel } from '../../components/JournalImportPanel';
import type { JournalImportResult } from '../../lib/journal-import';
const newKey = () => globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`;

/** The journal id in the address (/journals?id=...), so other screens can link to one journal. */
function addressedJournal(): string | null {
  const id = new globalThis.URLSearchParams(globalThis.location?.search ?? '').get('id');
  return id && /^[0-9a-f-]{36}$/i.test(id) ? id : null;
}

function addressJournal(id: string | null) {
  const url = new URL(globalThis.location.href);
  if (id) url.searchParams.set('id', id);
  else url.searchParams.delete('id');
  globalThis.history?.replaceState(null, '', url);
}

type Editor = { kind: 'new'; form: JournalForm; key: string } | { kind: 'edit'; form: JournalForm; journal: Journal };

export default function JournalsPage() {
  const { token, entityId, access, session } = useSession();
  const { locale, t } = useLocale();
  const userId = session?.user?.id ?? null;
  const [filter, setFilter] = useState<JournalFilter>({});
  const [journals, setJournals] = useState<JournalSummary[] | null>(null);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [selected, setSelected] = useState<Journal | null>(null);
  // The list's paperclip count follows uploads and removals in the open record's files panel.
  const openId = selected?.id ?? null;
  const countFiles = useCallback((count: number) => setJournals((rows) => withFileCount(rows, openId, count)), [openId]);
  const [editor, setEditor] = useState<Editor | null>(null);
  const [accounts, setAccounts] = useState<Account[] | null>(null);
  const [currency, setCurrency] = useState<string | null>(null);
  const [currencies, setCurrencies] = useState<Currency[] | null>(null);
  const [dimensions, setDimensions] = useState<Dimensions | null>(null);
  const [parties, setParties] = useState<ControlParties | null>(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const [importing, setImporting] = useState(false);
  // A filter in the address (a link from the close checklist) applies before the first load.
  const [addressRead, setAddressRead] = useState(false);

  useEffect(() => {
    setFilter(filterFromAddress(globalThis.location.search));
    setAddressRead(true);
  }, []);

  useEffect(() => {
    if (!entityId || !addressRead) return;
    let current = true;
    listJournals(token, entityId, filter).then(
      (page) => { if (current) { setJournals(page.journals); setNextCursor(page.nextCursor); } },
      (e: unknown) => { if (current) setError(errorText(e, t, t('fail.loadTheJournals'))); },
    );
    return () => { current = false; };
  }, [entityId, token, filter, t, addressRead]);

  // A journal named in the address opens on load.
  useEffect(() => {
    const id = addressedJournal();
    if (!entityId || !id) return;
    let current = true;
    getJournal(token, id).then(
      (journal) => { if (current) setSelected(journal); },
      (e: unknown) => { if (current) setError(errorText(e, t, t('fail.loadTheJournal'))); },
    );
    return () => { current = false; };
  }, [entityId, token, t]);

  // In Arabic, journal lines show their accounts' Arabic names: load the chart once.
  useEffect(() => {
    if (locale !== 'ar' || accounts || !token || !entityId) return;
    let current = true;
    listAccounts(token, entityId).then((list) => { if (current) setAccounts(list); }, () => { /* Then the English names stay. */ });
    return () => { current = false; };
  }, [locale, accounts, token, entityId]);

  // A journal whose lines are tagged shows the names: load the lists once.
  useEffect(() => {
    if (dimensions || !selected || !hasDimensions(selected.lines) || !entityId) return;
    let current = true;
    loadTagLists(token, entityId, access).then((found) => { if (current) setDimensions(found); }, () => { /* The tags show as … */ });
    return () => { current = false; };
  }, [dimensions, selected, token, entityId, access]);

  async function reloadList() {
    const page = await listJournals(token, entityId, filter);
    setJournals(page.journals);
    setNextCursor(page.nextCursor);
  }

  async function loadMore() {
    if (!nextCursor) return;
    setBusy(true);
    try {
      const page = await listJournals(token, entityId, filter, nextCursor);
      setJournals((list) => [...(list ?? []), ...page.journals.filter((j) => !list?.some((k) => k.id === j.id))]);
      setNextCursor(page.nextCursor);
    } catch (e) {
      setError(errorText(e, t, t('fail.loadTheJournals')));
    } finally {
      setBusy(false);
    }
  }

  async function open(id: string) {
    setError('');
    setNotice('');
    setEditor(null);
    try {
      setSelected(await getJournal(token, id));
      addressJournal(id);
      globalThis.scrollTo?.({ top: 0, behavior: 'smooth' });
    } catch (e) {
      setError(errorText(e, t, t('fail.loadTheJournal')));
    }
  }

  async function imported(result: JournalImportResult) {
    setImporting(false);
    const numbers = result.journals.map((j) => j.journal?.number).filter(Boolean).join(', ');
    setNotice(t(result.existed ? 'jimp.savedBefore' : result.journals.length === 1 ? 'jimp.savedOne' : 'jimp.savedMany', { n: result.journals.length, numbers }));
    try { await reloadList(); } catch (e) { setError(errorText(e, t, t('fail.loadTheJournals'))); }
  }

  function close() {
    setSelected(null);
    addressJournal(null);
  }

  /** Accounts, currencies and the entity's own currency, for the form. */
  async function formData(): Promise<string | null> {
    try {
      if (!accounts) setAccounts(await listAccounts(token, entityId));
      if (!currencies) setCurrencies(await listCurrencies(token));
      if (!dimensions) setDimensions(await loadTagLists(token, entityId, access));
      if (!parties) setParties(await loadControlParties(token, entityId, access));
      if (currency) return currency;
      const entity = (await listEntities(token)).find((e) => e.id === entityId);
      if (!entity) throw new Error('Unable to find the entity’s currency');
      setCurrency(entity.baseCurrency);
      return entity.baseCurrency;
    } catch (e) {
      setError(errorText(e, t, t('fail.loadTheAccounts')));
      return null;
    }
  }

  async function startNew() {
    setError('');
    setNotice('');
    close();
    const base = await formData();
    if (base) setEditor({ kind: 'new', form: newJournalForm(localToday(new Date()), base), key: newKey() });
  }

  async function startEdit(journal: Journal) {
    setError('');
    setNotice('');
    if (await formData()) setEditor({ kind: 'edit', form: journalForm(journal), journal });
  }

  async function save() {
    if (!editor || !currency || journalFormProblem(editor.form, currency, locale, parties)) return;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const body = journalRequest(editor.form, currency);
      const saved = editor.kind === 'new'
        ? await createJournal(token, entityId, body, editor.key)
        : await updateJournal(token, editor.journal.id, body, editor.journal.version);
      setEditor(null);
      const status = describeStatus(saved.status, locale);
      setNotice(t('jr.saved', { number: saved.journalNumber, status: locale === 'en' ? status.toLowerCase() : status }));
      setSelected(await getJournal(token, saved.id));
      addressJournal(saved.id);
      await reloadList();
    } catch (e) {
      setError(errorText(e, t, t('fail.saveTheJournal')));
    } finally {
      setBusy(false);
    }
  }

  /**
   * Runs a step on the selected journal, then shows the journal as it is now: the
   * one the step names (a new reversal), else the same one, reloaded either way.
   */
  async function act(journal: Journal, step: () => Promise<{ text: string; show?: string }>) {
    setBusy(true);
    setError('');
    setNotice('');
    let show = journal.id;
    try {
      const done = await step();
      setNotice(done.text);
      if (done.show) show = done.show;
    } catch (e) {
      setError(e instanceof VersionConflictError ? t('jr.conflict') : errorText(e, t, t('fail.updateTheJournal')));
    }
    try {
      setSelected(await getJournal(token, show));
      addressJournal(show);
      await reloadList();
    } catch {
      // The list and the journal load again on the next visit.
    }
    setBusy(false);
  }

  const step = (journal: Journal, action: WorkflowAction, reason?: string) => act(journal, async () => {
    await journalAction(token, journal.id, action, journal.version, reason);
    return { text: t(`jr.done.${action}`, { number: journal.journalNumber }) };
  });

  const reverse = (journal: Journal, date: string, reason: string) => act(journal, async () => {
    const reversal = await reverseJournal(token, journal.id, date, reason);
    return { text: t('jr.reversalDrafted', { reversal: reversal.journalNumber, number: journal.journalNumber }), show: reversal.id };
  });

  return (
    <div className="shell">
      <Sidebar active="journals" />
      <main className="main">
        <PageHeader screen="journals" title="Journals"
          actions={can(access, 'createJournal') && !importing
            ? (
              <>
                <button className="button secondary" type="button" disabled={!token || !entityId || busy} onClick={() => { setNotice(''); setError(''); setImporting(true); }}>
                  <Upload size={16} aria-hidden="true" /> {t('jimp.open')}
                </button>
                <button className="button" type="button" disabled={!token || !entityId || busy} onClick={() => void startNew()}><Plus size={16} aria-hidden="true" /> {t('jr.new')}</button>
              </>
            )
            : undefined} />

        <SessionNotice />
        <ScreenMessage text={error} />
        <ScreenMessage ok text={notice} />

        {importing && entityId && (
          <JournalImportPanel token={token} entityId={entityId} locale={locale} t={t}
            onCancel={() => setImporting(false)} onDone={(result) => void imported(result)} />
        )}

        {editor && accounts && currency && currencies && dimensions && (
          <FormDialog title={editor.kind === 'new' ? t('jr.new') : t('jr.edit', { number: editor.journal.journalNumber })} onClose={() => setEditor(null)}>
            <JournalEditor form={editor.form} accounts={accounts} currency={currency} currencies={currencies} dimensions={dimensions} parties={parties} token={token} busy={busy}
              locale={locale} t={t}
              onChange={(form) => setEditor({ ...editor, form })}
              onSave={() => void save()} onCancel={() => setEditor(null)}
              extraFields={(
                <div className="field">
                  <label className="checkbox">
                    <input type="checkbox" checked={Boolean(editor.form.reverseOn)}
                      onChange={(e) => setEditor({ ...editor, form: { ...editor.form, reverseOn: e.target.checked && /^\d{4}-\d{2}-\d{2}$/.test(editor.form.accountingDate) ? firstOfNextMonth(editor.form.accountingDate) : '' } })} />
                    {' '}{t('jr.autoReverse')}
                  </label>
                  {editor.form.reverseOn && (
                    <>
                      <label htmlFor="je-reverse-on">{t('jr.reverseOn')}</label>
                      <input id="je-reverse-on" type="date" required value={editor.form.reverseOn} min={editor.form.accountingDate || undefined}
                        onChange={(e) => setEditor({ ...editor, form: { ...editor.form, reverseOn: e.target.value } })} />
                      <p className="muted">{t('jr.reverseOnHint')}</p>
                    </>
                  )}
                </div>
              )} />
          </FormDialog>
        )}

        {selected && (
          <JournalDetail journal={selected} access={access} userId={userId} busy={busy} accounts={accounts} dimensions={dimensions} locale={locale} t={t}
            onStep={(action, reason) => void step(selected, action, reason)}
            onReverse={(date, reason) => void reverse(selected, date, reason)}
            onEdit={() => void startEdit(selected)}
            onOpen={(id) => void open(id)}
            onClose={close}
            fileCount={can(access, 'readAttachments') ? journals?.find((j) => j.id === selected.id)?.fileCount : undefined}
            files={entityId && (
              <>
                <AttachmentsPanel token={token} entityId={entityId} ownerType="journal" ownerId={selected.id} onCount={countFiles} status={selected.status}
                  canRead={can(access, 'readAttachments')} canAttach={can(access, 'attachFiles')} canRemove={can(access, 'removeAttachments')} />
                <RecordHistory token={token} subjectType="journal_header" subjectId={selected.id} canRead={can(access, 'readAudit')} />
              </>
            )} />
        )}

        <section className="panel">
          <h2>{t('jr.all')}</h2>
          <FilterForm key={JSON.stringify(filter)} filter={filter} locale={locale} t={t} byFiles={can(access, 'readAttachments')} onChange={(f) => { setJournals(null); setFilter(f); }} />
          {entityId && !journals && !error && <p className="empty">{t('jr.loading')}</p>}
          {journals && journals.length === 0 && <p className="empty">{t('jr.noMatch')}</p>}
          {journals && journals.length > 0 && (
            <div className="table-wrap">
              <table>
                <thead>
                  <tr><th>{t('jr.number')}</th><th>{t('jr.date')}</th><th>{t('jr.description')}</th><th>{t('jr.source')}</th><th>{t('jr.status')}</th><th className="number">{t('jr.amount')}</th></tr>
                </thead>
                <tbody>
                  {journals.map((j) => (
                    <tr key={j.id} className={selected?.id === j.id ? 'selected' : undefined}>
                      <td>
                        <button className="link" type="button" onClick={() => void open(j.id)}>{j.journalNumber}</button>
                        {(j.fileCount ?? 0) > 0 && (
                          <span className="file-count" title={t('jr.fileCount', { count: String(j.fileCount) })} aria-label={t('jr.fileCount', { count: String(j.fileCount) })}>
                            <Paperclip size={13} aria-hidden="true" />{j.fileCount}
                          </span>
                        )}
                      </td>
                      <td>{j.accountingDate.slice(0, 10)}</td>
                      <td>{j.description}</td>
                      <td>{describeSource(j.source, locale)}</td>
                      <td><span className={`state journal-${j.status.toLowerCase()}`}>{describeStatus(j.status, locale)}</span></td>
                      <td className="number">{formatAmount(j.totalDebitFunc)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {nextCursor && (
            <div className="actions">
              <button className="button secondary" type="button" disabled={busy} onClick={() => void loadMore()}>{t('jr.showMore')}</button>
            </div>
          )}
        </section>
      </main>
    </div>
  );
}

/** byFiles: offer the with/without files choice (for those who may read attached files). */
function FilterForm({ filter, locale, t, byFiles, onChange }: {
  filter: JournalFilter; locale: Locale; t: Translate; byFiles: boolean; onChange: (filter: JournalFilter) => void;
}) {
  const [draft, setDraft] = useState(filter);
  const apply = (event: FormEvent<HTMLFormElement>) => { event.preventDefault(); onChange(draft); };
  return (
    <form className="inline-form" onSubmit={apply}>
      <label htmlFor="jf-status">{t('jr.status')}</label>
      <select id="jf-status" value={draft.status ?? ''} onChange={(e) => setDraft({ ...draft, status: e.target.value || undefined })}>
        <option value="">{t('jr.any')}</option>
        {JOURNAL_STATUSES.map((s) => <option key={s} value={s}>{describeStatus(s, locale)}</option>)}
      </select>
      <label htmlFor="jf-from">{t('jr.from')}</label>
      <input id="jf-from" type="date" value={draft.from ?? ''} onChange={(e) => setDraft({ ...draft, from: e.target.value || undefined })} />
      <label htmlFor="jf-to">{t('jr.to')}</label>
      <input id="jf-to" type="date" value={draft.to ?? ''} onChange={(e) => setDraft({ ...draft, to: e.target.value || undefined })} />
      {byFiles && (
        <>
          <label htmlFor="jf-files">{t('jr.files')}</label>
          <select id="jf-files" value={draft.files ?? ''} onChange={(e) => setDraft({ ...draft, files: (e.target.value || undefined) as JournalFilter['files'] })}>
            <option value="">{t('jr.any')}</option>
            <option value="with">{t('jr.filesWith')}</option>
            <option value="without">{t('jr.filesWithout')}</option>
          </select>
        </>
      )}
      <label className="check-label">
        <input type="checkbox" checked={draft.source === 'MANUAL'} onChange={(e) => setDraft({ ...draft, source: e.target.checked ? 'MANUAL' : undefined })} /> {t('jr.manualOnly')}
      </label>
      <button className="button secondary" type="submit">{t('jr.filter')}</button>
      {(filter.status || filter.from || filter.to || filter.files || filter.source) && (
        <button className="button secondary" type="button" onClick={() => { setDraft({}); onChange({}); }}>{t('jr.clear')}</button>
      )}
      <Link className="button secondary" href={journalRegisterHref(filter)}><Printer size={16} aria-hidden="true" /> {t('jregprint.link')}</Link>
    </form>
  );
}

type Prompt = { kind: 'reject' | 'cancel' | 'reverse' | 'post'; reason: string; date: string };

function JournalDetail({ journal, access, userId, busy, accounts, dimensions, locale, t, onStep, onReverse, onEdit, onOpen, onClose, files, fileCount }: {
  journal: Journal;
  access: Parameters<typeof journalActions>[1];
  userId: string | null;
  busy: boolean;
  /** The chart, when loaded: for the accounts' Arabic names. */
  accounts: Account[] | null;
  /** The branches and dimensions, when loaded: for the names lines are tagged with. */
  dimensions: Dimensions | null;
  locale: Locale;
  t: Translate;
  onStep: (action: WorkflowAction, reason?: string) => void;
  onReverse: (date: string, reason: string) => void;
  onEdit: () => void;
  onOpen: (id: string) => void;
  onClose: () => void;
  /** Files attached, as the list counts them (undefined: not known, or not the reader's to see). */
  fileCount?: number | undefined;
  /** The journal's attached files. */
  files?: ReactNode;
}) {
  const [prompt, setPrompt] = useState<Prompt | null>(null);
  const recordPanel = useShownRecord(journal.id);
  const actions = journalActions(journal, access, userId);
  const who = (id: string | null) => (id && id === userId ? t('jr.byYou') : '');
  const when = (at: string | null) => (at ? at.slice(0, 16).replace('T', ' ') : '');
  // Exact: the lines' decimal strings summed as ten-thousandths.
  const totals = journal.lines.reduce((sum, l) => ({ debit: sum.debit + (parseAmount(l.debitFunc) ?? BigInt(0)), credit: sum.credit + (parseAmount(l.creditFunc) ?? BigInt(0)) }), { debit: BigInt(0), credit: BigInt(0) });
  const foreign = journal.lines.some((l) => l.currency !== journal.functionalCurrency);
  const ask = (kind: Prompt['kind']) => setPrompt({ kind, reason: '', date: localToday(new Date()) });
  const nameOf = (accountId: string, english: string) => {
    const account = accounts?.find((a) => a.id === accountId);
    return account ? accountName(account, locale) : english;
  };

  // Close a prompt the journal no longer allows (after it changed).
  useEffect(() => { setPrompt(null); }, [journal.id, journal.version]);

  return (
    <section ref={recordPanel} className="panel">
      <div className="topbar">
        <h2>
          {journal.journalNumber} <span className={`state journal-${journal.status.toLowerCase()}`}>{describeStatus(journal.status, locale)}</span>
        </h2>
        <div className="actions">
          <Link className="button secondary" href={journalPrintHref(journal.id)}>{t('jvprint.open')}</Link>
          <button className="button secondary" type="button" onClick={onClose}>{t('jr.close')}</button>
        </div>
      </div>
      <dl className="facts">
        <dt>{t('jr.description')}</dt><dd>{journal.description || '—'}</dd>
        <dt>{t('jr.accountingDate')}</dt><dd>{journal.accountingDate.slice(0, 10)}</dd>
        <dt>{t('jr.source')}</dt><dd>{describeSource(journal.source, locale)}</dd>
        <dt>{t('jr.currency')}</dt>
        <dd>{journal.transactionCurrency !== journal.functionalCurrency
          ? t('jr.atRate', { currency: journal.transactionCurrency, rate: journal.exchangeRate, base: journal.functionalCurrency })
          : journal.transactionCurrency}</dd>
        <dt>{t('jr.history')}</dt>
        <dd>
          <ul className="history">
            <li>{t('jr.created', { when: when(journal.createdAt), who: who(journal.createdBy) })}</li>
            {journal.lastEditedAt && <li>{t('jr.edited', { when: when(journal.lastEditedAt), who: who(journal.lastEditedBy) })}</li>}
            {journal.submittedAt && <li>{t('jr.submitted', { when: when(journal.submittedAt), who: who(journal.submittedBy) })}</li>}
            {journal.rejectedAt && <li>{t('jr.sentBack', { when: when(journal.rejectedAt), who: who(journal.rejectedBy), reason: journal.rejectionReason ?? '' })}</li>}
            {journal.approvedAt && <li>{t('jr.approved', { when: when(journal.approvedAt), who: who(journal.approvedBy) })}</li>}
            {journal.postedAt && <li>{t('jr.posted', { when: when(journal.postedAt), who: who(journal.postedBy) })}</li>}
            {journal.cancelledAt && <li>{t('jr.cancelled', { when: when(journal.cancelledAt) })}{journal.cancellationReason && `: ${journal.cancellationReason}`}</li>}
            {journal.reversedAt && <li>{t('jr.reversed', { when: when(journal.reversedAt) })}{journal.reversalReason && `: ${journal.reversalReason}`}</li>}
          </ul>
        </dd>
        {journal.recurringJournal && (
          <><dt>{t('jr.fromRecurring')}</dt><dd><AppLink href={`/journals/recurring?id=${encodeURIComponent(journal.recurringJournal.id)}`}>
            {t('jr.fromRecurringValue', { code: journal.recurringJournal.code, date: journal.recurringJournal.occurrence })}</AppLink></dd></>
        )}
        {journal.journalImport && (
          <><dt>{t('jimp.from')}</dt><dd>{t('jimp.fromValue', { file: journal.journalImport.fileName, reference: journal.journalImport.reference })}</dd></>
        )}
        {journal.reversesJournalId && (
          <><dt>{t('jr.reverses')}</dt><dd><button className="link" type="button" onClick={() => onOpen(journal.reversesJournalId!)}>{t('jr.original')}</button></dd></>
        )}
        {journal.reverseOn && !journal.reversalJournalId && (
          <>
            <dt>{t('jr.reverseOn')}</dt>
            <dd>
              {t('jr.reverseOnValue', { date: journal.reverseOn })}
              {journal.autoReversalProblem && (
                <span className="warning-text"> {t('jr.reverseWaiting', {
                  why: errorText(apiErrorOf(journal.autoReversalProblem, journal.autoReversalProblem.error), t, journal.autoReversalProblem.error),
                })}</span>
              )}
            </dd>
          </>
        )}
        {journal.reversalJournalId && (
          <><dt>{t('jr.reversedBy')}</dt><dd><button className="link" type="button" onClick={() => onOpen(journal.reversalJournalId!)}>{t('jr.reversal')}</button></dd></>
        )}
      </dl>

      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              <th>#</th><th>{t('jr.account')}</th><th>{t('jr.description')}</th>
              {foreign && <th>{t('jr.currencyAmount')}</th>}
              <th className="number">{t('jr.debitIn', { currency: journal.functionalCurrency })}</th><th className="number">{t('jr.creditIn', { currency: journal.functionalCurrency })}</th>
            </tr>
          </thead>
          <tbody>
            {journal.lines.map((l) => (
              <tr key={l.id}>
                <td>{l.lineNumber}</td>
                <td><span className="account-code">{l.accountCode}</span> {nameOf(l.accountId, l.accountNameEn)}</td>
                <td>
                  {l.description}
                  {hasDimensions([l]) && <span className="line-tags">{describeTags(l, dimensions, locale, (kind) => t(`jr.dim.${kind}`))}</span>}
                </td>
                {foreign && (
                  <td>
                    {l.currency === journal.functionalCurrency
                      ? l.currency
                      : t('jr.lineAt', { amount: formatAmount(l.debitTxn ?? l.creditTxn ?? 0), currency: l.currency, rate: l.exchangeRate })}
                  </td>
                )}
                <td className="number">{l.debitFunc ? formatAmount(l.debitFunc) : ''}</td>
                <td className="number">{l.creditFunc ? formatAmount(l.creditFunc) : ''}</td>
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr>
              <th colSpan={foreign ? 4 : 3}>{t('jr.total')}</th>
              <th className="number">{formatAmount(amountString(totals.debit))}</th><th className="number">{formatAmount(amountString(totals.credit))}</th>
            </tr>
          </tfoot>
        </table>
      </div>

      {actions.approveBlocked && <p className="muted">{t('jr.approveBlocked')}</p>}
      {actions.approve && journal.source === 'MANUAL' && fileCount === 0 && <p className="warning-text" role="note">{t('jr.noFileApprove')}</p>}
      {actions.reverseBlocked && <p className="muted">{t(`jr.reverseBlocked.${actions.reverseBlocked}`)}</p>}
      {actions.edit && !editableHere(journal) && <p className="muted">{t('jr.notEditableHere')}</p>}

      {!prompt && (
        <div className="actions">
          {actions.edit && editableHere(journal) && <button className="button secondary" type="button" disabled={busy} onClick={onEdit}>{t('jr.editButton')}</button>}
          {actions.submit && <button className="button" type="button" disabled={busy} onClick={() => onStep('submit')}>{t('jr.submit')}</button>}
          {actions.approve && <button className="button" type="button" disabled={busy} onClick={() => onStep('approve')}>{t('jr.approve')}</button>}
          {actions.post && <button className="button" type="button" disabled={busy} onClick={() => ask('post')}>{t('jr.post')}</button>}
          {actions.reject && <button className="button secondary" type="button" disabled={busy} onClick={() => ask('reject')}>{t('jr.sendBack')}</button>}
          {actions.reverse && <button className="button secondary" type="button" disabled={busy} onClick={() => ask('reverse')}>{t('jr.reverse')}</button>}
          {actions.cancel && <button className="button secondary" type="button" disabled={busy} onClick={() => ask('cancel')}>{t('jr.cancelJournal')}</button>}
        </div>
      )}

      {prompt?.kind === 'post' && (
        <div className="inline-form">
          <span>{t('jr.confirmPost', { number: journal.journalNumber, date: journal.accountingDate.slice(0, 10) })}</span>
          <button className="button" type="button" disabled={busy} onClick={() => onStep('post')}>{t('jr.post')}</button>
          <button className="button secondary" type="button" onClick={() => setPrompt(null)}>{t('jr.back')}</button>
        </div>
      )}
      {(prompt?.kind === 'reject' || prompt?.kind === 'cancel') && (
        <form className="inline-form" onSubmit={(e) => { e.preventDefault(); onStep(prompt.kind as WorkflowAction, prompt.reason); }}>
          <label htmlFor="j-reason">{prompt.kind === 'reject' ? t('jr.whySentBack') : t('jr.reasonOptional')}</label>
          <input id="j-reason" maxLength={500} required={prompt.kind === 'reject'} value={prompt.reason}
            onChange={(e) => setPrompt({ ...prompt, reason: e.target.value })} />
          <button className={prompt.kind === 'cancel' ? 'button danger' : 'button'} type="submit"
            disabled={busy || (prompt.kind === 'reject' && !prompt.reason.trim())}>
            {prompt.kind === 'reject' ? t('jr.sendBack') : t('jr.cancelJournal')}
          </button>
          <button className="button secondary" type="button" onClick={() => setPrompt(null)}>{t('jr.back')}</button>
        </form>
      )}
      {prompt?.kind === 'reverse' && (
        <form className="inline-form" onSubmit={(e) => { e.preventDefault(); onReverse(prompt.date, prompt.reason); }}>
          <span className="muted full-line">{t('jr.reverseExplain', { number: journal.journalNumber })}</span>
          <label htmlFor="j-rev-date">{t('jr.reversalDate')}</label>
          <input id="j-rev-date" type="date" required value={prompt.date} onChange={(e) => setPrompt({ ...prompt, date: e.target.value })} />
          <label htmlFor="j-rev-reason">{t('jr.reason')}</label>
          <input id="j-rev-reason" required maxLength={500} value={prompt.reason} onChange={(e) => setPrompt({ ...prompt, reason: e.target.value })} />
          <button className="button" type="submit" disabled={busy || !prompt.reason.trim() || !prompt.date}>{t('jr.draftReversal')}</button>
          <button className="button secondary" type="button" onClick={() => setPrompt(null)}>{t('jr.back')}</button>
        </form>
      )}
      {files}
    </section>
  );
}
