'use client';

import { Plus } from 'lucide-react';
import { Fragment, FormEvent, useEffect, useState, type ReactNode } from 'react';
import { AttachmentsPanel } from '../../components/AttachmentsPanel';
import { useLocale } from '../../components/LocaleProvider';
import { PageHeader } from '../../components/PageHeader';
import { Sidebar } from '../../components/Sidebar';
import { useSession } from '../../components/SessionProvider';
import { SessionNotice } from '../../components/SessionNotice';
import { can, type Access } from '../../lib/access';
import { amountString, formatAmount } from '../../lib/amounts';
import { listAccounts, postableAccounts, type Account } from '../../lib/fx-revaluation';
import type { Locale, Translate } from '../../lib/i18n';
import {
  JOURNAL_STATUSES, LINE_DIMENSIONS, VersionConflictError, hasDimensions, createJournal, describeSource, describeStatus, editableHere, emptyLine, formTotals,
  getJournal, journalAction, lineAmounts, suggestRate, journalActions, journalForm, journalFormProblem, journalRequest, listJournals, newJournalForm,
  reverseJournal, updateJournal,
  type Journal, type JournalFilter, type JournalForm, type JournalSummary, type LineForm, type SuggestedRate, type WorkflowAction,
} from '../../lib/journals';
import { listCurrencies, type Currency } from '../../lib/currencies';
import { localToday } from '../../lib/periods';
import { listEntities } from '../../lib/session';
import { activeChoices, itemName, listStructure, type StructureItem, type StructureKind } from '../../lib/structure';

/** The company's branches and dimensions, by kind; a kind the user may not read, or that failed to load, is left out. */
type Dimensions = Partial<Record<StructureKind, StructureItem[]>>;

async function loadDimensions(token: string, entityId: string, access: Access | null): Promise<Dimensions> {
  const lists = await Promise.all(LINE_DIMENSIONS.map(async ({ kind }) => {
    if (!can(access, kind === 'branches' ? 'readBranches' : 'readDimensions')) return null;
    try {
      return [kind, await listStructure(token, entityId, kind)] as const;
    } catch {
      return null;
    }
  }));
  return Object.fromEntries(lists.filter((l) => l !== null));
}

/** "Branch: Beirut · Cost centre: CC-100 Finance desk" for a stored line, or '' when it has none. */
function dimensionText(line: Journal['lines'][number], dimensions: Dimensions | null, locale: Locale, t: Translate): string {
  return LINE_DIMENSIONS.flatMap(({ field, kind }) => {
    const id = line[field];
    if (!id) return [];
    const found = dimensions?.[kind]?.find((i) => i.id === id);
    const name = found ? [found.code, itemName(found, locale)].filter(Boolean).join(' ') : '…';
    return [`${t(`jr.dim.${kind}`)}: ${name}`];
  }).join(' · ');
}

const message = (e: unknown, fallback: string) => (e instanceof Error ? e.message : fallback);
const newKey = () => globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`;
/** An account's name in the language: the Arabic one in Arabic when the chart has it. */
const accountName = (a: Pick<Account, 'nameEn' | 'nameAr'>, locale: Locale) => (locale === 'ar' && a.nameAr ? a.nameAr : a.nameEn);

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
  const [editor, setEditor] = useState<Editor | null>(null);
  const [accounts, setAccounts] = useState<Account[] | null>(null);
  const [currency, setCurrency] = useState<string | null>(null);
  const [currencies, setCurrencies] = useState<Currency[] | null>(null);
  const [dimensions, setDimensions] = useState<Dimensions | null>(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!entityId) return;
    let current = true;
    listJournals(token, entityId, filter).then(
      (page) => { if (current) { setJournals(page.journals); setNextCursor(page.nextCursor); } },
      (e: unknown) => { if (current) setError(message(e, 'Unable to load the journals')); },
    );
    return () => { current = false; };
  }, [entityId, token, filter]);

  // A journal named in the address opens on load.
  useEffect(() => {
    const id = addressedJournal();
    if (!entityId || !id) return;
    let current = true;
    getJournal(token, id).then(
      (journal) => { if (current) setSelected(journal); },
      (e: unknown) => { if (current) setError(message(e, 'Unable to load the journal')); },
    );
    return () => { current = false; };
  }, [entityId, token]);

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
    loadDimensions(token, entityId, access).then((found) => { if (current) setDimensions(found); }, () => { /* The tags show as … */ });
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
      setError(message(e, 'Unable to load the journals'));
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
      setError(message(e, 'Unable to load the journal'));
    }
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
      if (!dimensions) setDimensions(await loadDimensions(token, entityId, access));
      if (currency) return currency;
      const entity = (await listEntities(token)).find((e) => e.id === entityId);
      if (!entity) throw new Error('Unable to find the entity’s currency');
      setCurrency(entity.baseCurrency);
      return entity.baseCurrency;
    } catch (e) {
      setError(message(e, 'Unable to load the accounts'));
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
    if (!editor || !currency || journalFormProblem(editor.form, currency, locale)) return;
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
      setError(message(e, 'Unable to save the journal'));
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
      setError(e instanceof VersionConflictError ? t('jr.conflict') : message(e, 'Unable to update the journal'));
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
          actions={can(access, 'createJournal') && !editor
            ? <button className="button" type="button" disabled={!token || !entityId || busy} onClick={() => void startNew()}><Plus size={16} aria-hidden="true" /> {t('jr.new')}</button>
            : undefined} />

        <SessionNotice />
        {error && <p className="error" role="alert">{error}</p>}
        {notice && <p className="success" role="status">{notice}</p>}

        {editor && accounts && currency && currencies && dimensions && (
          <section className="panel">
            <h2>{editor.kind === 'new' ? t('jr.new') : t('jr.edit', { number: editor.journal.journalNumber })}</h2>
            <JournalEditor form={editor.form} accounts={accounts} currency={currency} currencies={currencies} dimensions={dimensions} token={token} busy={busy}
              locale={locale} t={t}
              onChange={(form) => setEditor({ ...editor, form })}
              onSave={() => void save()} onCancel={() => setEditor(null)} />
          </section>
        )}

        {selected && !editor && (
          <JournalDetail journal={selected} access={access} userId={userId} busy={busy} accounts={accounts} dimensions={dimensions} locale={locale} t={t}
            onStep={(action, reason) => void step(selected, action, reason)}
            onReverse={(date, reason) => void reverse(selected, date, reason)}
            onEdit={() => void startEdit(selected)}
            onOpen={(id) => void open(id)}
            onClose={close}
            files={entityId && (
              <AttachmentsPanel token={token} entityId={entityId} ownerType="journal" ownerId={selected.id} status={selected.status}
                canRead={can(access, 'readAttachments')} canAttach={can(access, 'attachFiles')} canRemove={can(access, 'removeAttachments')} />
            )} />
        )}

        <section className="panel">
          <h2>{t('jr.all')}</h2>
          <FilterForm filter={filter} locale={locale} t={t} onChange={(f) => { setJournals(null); setFilter(f); }} />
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
                      <td><button className="link" type="button" onClick={() => void open(j.id)}>{j.journalNumber}</button></td>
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

function FilterForm({ filter, locale, t, onChange }: { filter: JournalFilter; locale: Locale; t: Translate; onChange: (filter: JournalFilter) => void }) {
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
      <button className="button secondary" type="submit">{t('jr.filter')}</button>
      {(filter.status || filter.from || filter.to) && (
        <button className="button secondary" type="button" onClick={() => { setDraft({}); onChange({}); }}>{t('jr.clear')}</button>
      )}
    </form>
  );
}

type Prompt = { kind: 'reject' | 'cancel' | 'reverse' | 'post'; reason: string; date: string };

function JournalDetail({ journal, access, userId, busy, accounts, dimensions, locale, t, onStep, onReverse, onEdit, onOpen, onClose, files }: {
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
  /** The journal's attached files. */
  files?: ReactNode;
}) {
  const [prompt, setPrompt] = useState<Prompt | null>(null);
  const actions = journalActions(journal, access, userId);
  const who = (id: string | null) => (id && id === userId ? t('jr.byYou') : '');
  const when = (at: string | null) => (at ? at.slice(0, 16).replace('T', ' ') : '');
  const totals = journal.lines.reduce((sum, l) => ({ debit: sum.debit + l.debitFunc, credit: sum.credit + l.creditFunc }), { debit: 0, credit: 0 });
  const foreign = journal.lines.some((l) => l.currency !== journal.functionalCurrency);
  const ask = (kind: Prompt['kind']) => setPrompt({ kind, reason: '', date: localToday(new Date()) });
  const nameOf = (accountId: string, english: string) => {
    const account = accounts?.find((a) => a.id === accountId);
    return account ? accountName(account, locale) : english;
  };

  // Close a prompt the journal no longer allows (after it changed).
  useEffect(() => { setPrompt(null); }, [journal.id, journal.version]);

  return (
    <section className="panel">
      <div className="topbar">
        <h2>
          {journal.journalNumber} <span className={`state journal-${journal.status.toLowerCase()}`}>{describeStatus(journal.status, locale)}</span>
        </h2>
        <button className="button secondary" type="button" onClick={onClose}>{t('jr.close')}</button>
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
        {journal.reversesJournalId && (
          <><dt>{t('jr.reverses')}</dt><dd><button className="link" type="button" onClick={() => onOpen(journal.reversesJournalId!)}>{t('jr.original')}</button></dd></>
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
                  {hasDimensions([l]) && <span className="line-tags">{dimensionText(l, dimensions, locale, t)}</span>}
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
              <th className="number">{formatAmount(totals.debit)}</th><th className="number">{formatAmount(totals.credit)}</th>
            </tr>
          </tfoot>
        </table>
      </div>

      {actions.approveBlocked && <p className="muted">{t('jr.approveBlocked')}</p>}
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

function JournalEditor({ form, accounts, currency, currencies, dimensions, token, busy, locale, t, onChange, onSave, onCancel }: {
  form: JournalForm;
  accounts: Account[];
  /** The entity's own (functional) currency. */
  currency: string;
  currencies: Currency[];
  /** The branches and dimensions lines can be tagged with. */
  dimensions: Dimensions;
  token: string;
  busy: boolean;
  locale: Locale;
  t: Translate;
  onChange: (form: JournalForm) => void;
  onSave: () => void;
  onCancel: () => void;
}) {
  const [submitted, setSubmitted] = useState(false);
  const [suggested, setSuggested] = useState<SuggestedRate | null | undefined>(undefined);
  const [rateError, setRateError] = useState('');
  const problem = journalFormProblem(form, currency, locale);
  const totals = formTotals(form, currency);
  const foreign = form.currency !== currency;
  const setLine = (key: string, change: Partial<LineForm>) =>
    onChange({ ...form, lines: form.lines.map((l) => (l.key === key ? { ...l, ...change } : l)) });
  const showAmount = (scaled: bigint) => formatAmount(amountString(scaled));
  const abs = (n: bigint) => (n < BigInt(0) ? -n : n);
  // The journal's currency first, then the entity's, then the rest.
  // Only the kinds the company has; a line keeps a tag whose item was retired since.
  const tagKinds = LINE_DIMENSIONS.filter(({ kind, field }) =>
    (dimensions[kind] ?? []).some((i) => i.isActive || form.lines.some((l) => l.dimensions[field] === i.id)));
  const columns = foreign ? 7 : 5;
  const offered = currencies.some((c) => c.code === currency) ? currencies : [{ code: currency, nameEn: currency, isActive: true }, ...currencies];

  // Offer the recorded rate for the currency and date; the user can type another.
  useEffect(() => {
    setSuggested(undefined);
    setRateError('');
    if (!foreign || !/^\d{4}-\d{2}-\d{2}$/.test(form.accountingDate)) return;
    let current = true;
    suggestRate(token, form.currency, currency, form.accountingDate).then(
      (found) => { if (current) setSuggested(found); },
      (e: unknown) => { if (current) { setSuggested(null); setRateError(message(e, 'Unable to load the exchange rates')); } },
    );
    return () => { current = false; };
  }, [token, foreign, form.currency, form.accountingDate, currency]);

  // A new journal currency with no rate typed yet takes the recorded one.
  useEffect(() => {
    if (suggested && foreign && !form.rate) onChange({ ...form, rate: String(suggested.rate) });
    // Only when a suggestion arrives.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [suggested]);

  function chooseCurrency(code: string) {
    // Lines in the entity's currency stay so only while the journal is foreign.
    onChange({ ...form, currency: code, rate: '', lines: form.lines.map((l) => ({ ...l, base: code === currency ? false : l.base })) });
  }

  return (
    <form className="form" onSubmit={(e) => { e.preventDefault(); setSubmitted(true); if (!problem) onSave(); }}>
      <div className="field">
        <label htmlFor="je-date">{t('jr.accountingDate')}</label>
        <input id="je-date" type="date" required value={form.accountingDate} onChange={(e) => onChange({ ...form, accountingDate: e.target.value })} />
      </div>
      <div className="field">
        <label htmlFor="je-description">{t('jr.description')}</label>
        <input id="je-description" required maxLength={500} value={form.description} onChange={(e) => onChange({ ...form, description: e.target.value })} />
      </div>
      <div className="field">
        <label htmlFor="je-currency">{t('jr.currency')}</label>
        <select id="je-currency" value={form.currency} onChange={(e) => chooseCurrency(e.target.value)}>
          {offered.map((c) => <option key={c.code} value={c.code}>{c.code}{c.code === currency ? t('jr.entityCurrency') : ` ${c.nameEn}`}</option>)}
        </select>
      </div>
      {foreign && (
        <div className="field">
          <label htmlFor="je-rate">{t('jr.rateLabel', { base: currency, currency: form.currency })}</label>
          <input id="je-rate" inputMode="decimal" required value={form.rate} onChange={(e) => onChange({ ...form, rate: e.target.value })} />
          <span className="muted">
            {suggested === undefined && !rateError && t('jr.lookingRate')}
            {suggested === null && !rateError && t('jr.noRate', { currency: form.currency, date: form.accountingDate })}
            {suggested && (
              <>
                {t('jr.recorded', { rate: suggested.rate, type: suggested.rateType.toLowerCase(), source: suggested.source, date: suggested.effectiveAt.slice(0, 10) })}
                {form.rate !== String(suggested.rate) && (
                  <> <button className="link" type="button" onClick={() => onChange({ ...form, rate: String(suggested.rate) })}>{t('jr.useIt')}</button></>
                )}
              </>
            )}
            {rateError}
          </span>
        </div>
      )}
      <div className="field full">
        <div className="table-wrap">
          <table className="journal-lines">
            <thead>
              <tr>
                <th>{t('jr.account')}</th><th>{t('jr.lineDescription')}</th>
                {foreign && <th>{t('jr.lineCurrency')}</th>}
                <th className="number">{t('jr.debit')}</th><th className="number">{t('jr.credit')}</th>
                {foreign && <th className="number">{t('jr.inCurrency', { currency })}</th>}
                <th aria-label={t('jr.remove')} />
              </tr>
            </thead>
            <tbody>
              {form.lines.map((line, index) => {
                const a = lineAmounts(line, form, currency);
                return (
                  <Fragment key={line.key}>
                  <tr className={tagKinds.length > 0 ? 'has-tags' : undefined}>
                    <td>
                      <select aria-label={`${t('jr.account')} ${index + 1}`} value={line.accountId} onChange={(e) => setLine(line.key, { accountId: e.target.value })}>
                        <option value="">{t('jr.chooseAccount')}</option>
                        {postableAccounts(accounts, form.accountingDate, line.accountId).map((acc) => <option key={acc.id} value={acc.id}>{acc.code} {accountName(acc, locale)}</option>)}
                      </select>
                    </td>
                    <td>
                      <input aria-label={`${t('jr.lineDescription')} ${index + 1}`} maxLength={500} placeholder={t('jr.asJournal')}
                        value={line.description} onChange={(e) => setLine(line.key, { description: e.target.value })} />
                    </td>
                    {foreign && (
                      <td>
                        <select aria-label={`${t('jr.lineCurrency')} ${index + 1}`} value={line.base ? 'base' : 'journal'}
                          onChange={(e) => setLine(line.key, { base: e.target.value === 'base' })}>
                          <option value="journal">{form.currency}</option>
                          <option value="base">{currency}</option>
                        </select>
                      </td>
                    )}
                    <td>
                      <input aria-label={`${t('jr.debit')} ${index + 1}`} inputMode="decimal" className="number" value={line.debit}
                        onChange={(e) => setLine(line.key, { debit: e.target.value, ...(e.target.value ? { credit: '' } : {}) })} />
                    </td>
                    <td>
                      <input aria-label={`${t('jr.credit')} ${index + 1}`} inputMode="decimal" className="number" value={line.credit}
                        onChange={(e) => setLine(line.key, { credit: e.target.value, ...(e.target.value ? { debit: '' } : {}) })} />
                    </td>
                    {foreign && (
                      <td className="number">
                        {a.debitFunc ? `${showAmount(a.debitFunc)} ${t('jr.dr')}` : a.creditFunc ? `${showAmount(a.creditFunc)} ${t('jr.cr')}` : ''}
                      </td>
                    )}
                    <td>
                      <button className="button secondary" type="button" disabled={form.lines.length <= 2}
                        onClick={() => onChange({ ...form, lines: form.lines.filter((l) => l.key !== line.key) })}>{t('jr.remove')}</button>
                    </td>
                  </tr>
                  {tagKinds.length > 0 && (
                    <tr className="line-dims">
                      <td colSpan={columns}>
                        {tagKinds.map(({ kind, field }) => (
                          <label key={field}>
                            <span>{t(`jr.dim.${kind}`)}</span>
                            <select aria-label={`${t(`jr.dim.${kind}`)} ${index + 1}`} value={line.dimensions[field]}
                              onChange={(e) => setLine(line.key, { dimensions: { ...line.dimensions, [field]: e.target.value } })}>
                              <option value="">—</option>
                              {activeChoices(dimensions[kind] ?? [], line.dimensions[field]).map((i) => (
                                <option key={i.id} value={i.id}>{[i.code, itemName(i, locale)].filter(Boolean).join(' ')}{i.isActive ? '' : ` (${t('jr.dim.retired')})`}</option>
                              ))}
                            </select>
                          </label>
                        ))}
                      </td>
                    </tr>
                  )}
                  </Fragment>
                );
              })}
            </tbody>
            <tfoot>
              {foreign && (
                <tr>
                  <th colSpan={3}>{t('jr.totalLines', { currency: form.currency })}</th>
                  <th className="number">{showAmount(totals.foreignDebit)}</th>
                  <th className="number">{showAmount(totals.foreignCredit)}</th>
                  <th /><th />
                </tr>
              )}
              <tr>
                <th colSpan={foreign ? 3 : 2}>
                  {t('jr.totalIn', { currency })}{totals.difference !== BigInt(0) && (
                    <span className="warning-text">{t('jr.difference', { amount: showAmount(abs(totals.difference)) })}</span>
                  )}
                </th>
                {foreign
                  ? <><th /><th /><th className="number">{showAmount(totals.debit)} {t('jr.dr')} / {showAmount(totals.credit)} {t('jr.cr')}</th></>
                  : <><th className="number">{showAmount(totals.debit)}</th><th className="number">{showAmount(totals.credit)}</th></>}
                <th />
              </tr>
            </tfoot>
          </table>
        </div>
        <button className="button secondary" type="button" onClick={() => onChange({ ...form, lines: [...form.lines, emptyLine()] })}>{t('jr.addLine')}</button>
        {foreign && <p className="muted">{t('jr.foreignNote', { currency: form.currency, base: currency })}</p>}
      </div>
      {submitted && problem && <p className="error full-line">{problem}</p>}
      <div className="actions">
        <button className="button" type="submit" disabled={busy}>{t('jr.saveDraft')}</button>
        <button className="button secondary" type="button" onClick={onCancel}>{t('jr.cancel')}</button>
      </div>
    </form>
  );
}
