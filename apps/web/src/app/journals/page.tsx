'use client';

import { Paperclip, Plus, Printer, Upload } from 'lucide-react';
import Link from 'next/link';
import { FormEvent, useCallback, useEffect, useState } from 'react';
import { withFileCount } from '../../lib/attachments';
import { FormDialog } from '../../components/FormDialog';
import { ScreenMessage } from '../../components/ScreenMessage';
import { AttachmentsPanel } from '../../components/AttachmentsPanel';
import { RecordHistory } from '../../components/RecordHistory';
import { useLocale } from '../../components/LocaleProvider';
import { JournalDetail } from '../../components/JournalDetail';
import { PageHeader } from '../../components/PageHeader';
import { Sidebar } from '../../components/Sidebar';
import { useSession } from '../../components/SessionProvider';
import { SessionNotice } from '../../components/SessionNotice';
import { can } from '../../lib/access';
import { formatAmount } from '../../lib/amounts';
import { listAccounts, type Account } from '../../lib/fx-revaluation';
import { journalRegisterHref } from '../../lib/journal-register-print';
import type { Locale, Translate } from '../../lib/i18n';
import {
  JOURNAL_STATUSES, VersionConflictError, hasDimensions, createJournal, describeSource, describeStatus,
  firstOfNextMonth, getJournal, journalAction, journalForm, journalFormProblem, journalRequest, listJournals, newJournalForm,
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

import { errorText } from '../../lib/api-error';
import { JournalEditor } from '../../components/JournalEditor';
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
