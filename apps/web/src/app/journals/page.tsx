'use client';

import { Plus } from 'lucide-react';
import { FormEvent, useEffect, useState } from 'react';
import { PageHeader } from '../../components/PageHeader';
import { Sidebar } from '../../components/Sidebar';
import { useSession } from '../../components/SessionProvider';
import { SessionNotice } from '../../components/SessionNotice';
import { can } from '../../lib/access';
import { amountString, formatAmount } from '../../lib/amounts';
import { listAccounts, type Account } from '../../lib/fx-revaluation';
import {
  JOURNAL_STATUSES, VersionConflictError, createJournal, describeSource, describeStatus, editableHere, emptyLine, formTotals,
  getJournal, journalAction, lineAmounts, suggestRate, journalActions, journalForm, journalFormProblem, journalRequest, listJournals, newJournalForm,
  reverseJournal, updateJournal,
  type Journal, type JournalFilter, type JournalForm, type JournalSummary, type LineForm, type SuggestedRate, type WorkflowAction,
} from '../../lib/journals';
import { listCurrencies, type Currency } from '../../lib/currencies';
import { localToday } from '../../lib/periods';
import { listEntities } from '../../lib/session';

const message = (e: unknown, fallback: string) => (e instanceof Error ? e.message : fallback);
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
  const userId = session?.user?.id ?? null;
  const [filter, setFilter] = useState<JournalFilter>({});
  const [journals, setJournals] = useState<JournalSummary[] | null>(null);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [selected, setSelected] = useState<Journal | null>(null);
  const [editor, setEditor] = useState<Editor | null>(null);
  const [accounts, setAccounts] = useState<Account[] | null>(null);
  const [currency, setCurrency] = useState<string | null>(null);
  const [currencies, setCurrencies] = useState<Currency[] | null>(null);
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
    if (!editor || !currency || journalFormProblem(editor.form, currency)) return;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const body = journalRequest(editor.form, currency);
      const saved = editor.kind === 'new'
        ? await createJournal(token, entityId, body, editor.key)
        : await updateJournal(token, editor.journal.id, body, editor.journal.version);
      setEditor(null);
      setNotice(`${saved.journalNumber} saved as ${describeStatus(saved.status).toLowerCase()}. Submit it for approval when it is ready.`);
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
      setError(e instanceof VersionConflictError
        ? 'Someone changed this journal while you had it open. It has been reloaded: check it and try again.'
        : message(e, 'Unable to update the journal'));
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

  const DONE: Record<WorkflowAction, string> = {
    submit: 'submitted for approval',
    approve: 'approved. It can now be posted',
    reject: 'sent back to the preparer',
    cancel: 'cancelled',
    post: 'posted to the ledger',
  };

  const step = (journal: Journal, action: WorkflowAction, reason?: string) => act(journal, async () => {
    await journalAction(token, journal.id, action, journal.version, reason);
    return { text: `${journal.journalNumber} ${DONE[action]}.` };
  });

  const reverse = (journal: Journal, date: string, reason: string) => act(journal, async () => {
    const reversal = await reverseJournal(token, journal.id, date, reason);
    return {
      text: `Reversal ${reversal.journalNumber} drafted. It reverses ${journal.journalNumber} once it is approved and posted.`,
      show: reversal.id,
    };
  });

  return (
    <div className="shell">
      <Sidebar active="journals" />
      <main className="main">
        <PageHeader screen="journals" title="Journals"
          subtitle="Manual journals and those posted from the subledgers: prepare, submit, approve, post and reverse."
          actions={can(access, 'createJournal') && !editor
            ? <button className="button" type="button" disabled={!token || !entityId || busy} onClick={() => void startNew()}><Plus size={16} aria-hidden="true" /> New journal</button>
            : undefined} />

        <SessionNotice />
        {error && <p className="error" role="alert">{error}</p>}
        {notice && <p className="success" role="status">{notice}</p>}

        {editor && accounts && currency && currencies && (
          <section className="panel">
            <h2>{editor.kind === 'new' ? 'New journal' : `Edit ${editor.journal.journalNumber}`}</h2>
            <JournalEditor form={editor.form} accounts={accounts} currency={currency} currencies={currencies} token={token} busy={busy}
              onChange={(form) => setEditor({ ...editor, form })}
              onSave={() => void save()} onCancel={() => setEditor(null)} />
          </section>
        )}

        {selected && !editor && (
          <JournalDetail journal={selected} access={access} userId={userId} busy={busy}
            onStep={(action, reason) => void step(selected, action, reason)}
            onReverse={(date, reason) => void reverse(selected, date, reason)}
            onEdit={() => void startEdit(selected)}
            onOpen={(id) => void open(id)}
            onClose={close} />
        )}

        <section className="panel">
          <h2>All journals</h2>
          <FilterForm filter={filter} onChange={(f) => { setJournals(null); setFilter(f); }} />
          {entityId && !journals && !error && <p className="empty">Loading the journals…</p>}
          {journals && journals.length === 0 && <p className="empty">No journal matches.</p>}
          {journals && journals.length > 0 && (
            <div className="table-wrap">
              <table>
                <thead>
                  <tr><th>Number</th><th>Date</th><th>Description</th><th>Source</th><th>Status</th><th className="number">Amount</th></tr>
                </thead>
                <tbody>
                  {journals.map((j) => (
                    <tr key={j.id} className={selected?.id === j.id ? 'selected' : undefined}>
                      <td><button className="link" type="button" onClick={() => void open(j.id)}>{j.journalNumber}</button></td>
                      <td>{j.accountingDate.slice(0, 10)}</td>
                      <td>{j.description}</td>
                      <td>{describeSource(j.source)}</td>
                      <td><span className={`state journal-${j.status.toLowerCase()}`}>{describeStatus(j.status)}</span></td>
                      <td className="number">{formatAmount(j.totalDebitFunc)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {nextCursor && (
            <div className="actions">
              <button className="button secondary" type="button" disabled={busy} onClick={() => void loadMore()}>Show more</button>
            </div>
          )}
        </section>
      </main>
    </div>
  );
}

function FilterForm({ filter, onChange }: { filter: JournalFilter; onChange: (filter: JournalFilter) => void }) {
  const [draft, setDraft] = useState(filter);
  const apply = (event: FormEvent<HTMLFormElement>) => { event.preventDefault(); onChange(draft); };
  return (
    <form className="inline-form" onSubmit={apply}>
      <label htmlFor="jf-status">Status</label>
      <select id="jf-status" value={draft.status ?? ''} onChange={(e) => setDraft({ ...draft, status: e.target.value || undefined })}>
        <option value="">Any</option>
        {JOURNAL_STATUSES.map((s) => <option key={s} value={s}>{describeStatus(s)}</option>)}
      </select>
      <label htmlFor="jf-from">From</label>
      <input id="jf-from" type="date" value={draft.from ?? ''} onChange={(e) => setDraft({ ...draft, from: e.target.value || undefined })} />
      <label htmlFor="jf-to">To</label>
      <input id="jf-to" type="date" value={draft.to ?? ''} onChange={(e) => setDraft({ ...draft, to: e.target.value || undefined })} />
      <button className="button secondary" type="submit">Filter</button>
      {(filter.status || filter.from || filter.to) && (
        <button className="button secondary" type="button" onClick={() => { setDraft({}); onChange({}); }}>Clear</button>
      )}
    </form>
  );
}

type Prompt = { kind: 'reject' | 'cancel' | 'reverse' | 'post'; reason: string; date: string };

function JournalDetail({ journal, access, userId, busy, onStep, onReverse, onEdit, onOpen, onClose }: {
  journal: Journal;
  access: Parameters<typeof journalActions>[1];
  userId: string | null;
  busy: boolean;
  onStep: (action: WorkflowAction, reason?: string) => void;
  onReverse: (date: string, reason: string) => void;
  onEdit: () => void;
  onOpen: (id: string) => void;
  onClose: () => void;
}) {
  const [prompt, setPrompt] = useState<Prompt | null>(null);
  const actions = journalActions(journal, access, userId);
  const who = (id: string | null) => (id && id === userId ? ' by you' : '');
  const when = (at: string | null) => (at ? at.slice(0, 16).replace('T', ' ') : '');
  const totals = journal.lines.reduce((t, l) => ({ debit: t.debit + l.debitFunc, credit: t.credit + l.creditFunc }), { debit: 0, credit: 0 });
  const foreign = journal.lines.some((l) => l.currency !== journal.functionalCurrency);
  const ask = (kind: Prompt['kind']) => setPrompt({ kind, reason: '', date: localToday(new Date()) });

  // Close a prompt the journal no longer allows (after it changed).
  useEffect(() => { setPrompt(null); }, [journal.id, journal.version]);

  return (
    <section className="panel">
      <div className="topbar">
        <h2>
          {journal.journalNumber} <span className={`state journal-${journal.status.toLowerCase()}`}>{describeStatus(journal.status)}</span>
        </h2>
        <button className="button secondary" type="button" onClick={onClose}>Close</button>
      </div>
      <dl className="facts">
        <dt>Description</dt><dd>{journal.description || '—'}</dd>
        <dt>Accounting date</dt><dd>{journal.accountingDate.slice(0, 10)}</dd>
        <dt>Source</dt><dd>{describeSource(journal.source)}</dd>
        <dt>Currency</dt>
        <dd>{journal.transactionCurrency}{journal.transactionCurrency !== journal.functionalCurrency && ` at ${journal.exchangeRate} to ${journal.functionalCurrency}`}</dd>
        <dt>History</dt>
        <dd>
          <ul className="history">
            <li>Created {when(journal.createdAt)}{who(journal.createdBy)}</li>
            {journal.lastEditedAt && <li>Edited {when(journal.lastEditedAt)}{who(journal.lastEditedBy)}</li>}
            {journal.submittedAt && <li>Submitted {when(journal.submittedAt)}{who(journal.submittedBy)}</li>}
            {journal.rejectedAt && <li>Sent back {when(journal.rejectedAt)}{who(journal.rejectedBy)}: {journal.rejectionReason}</li>}
            {journal.approvedAt && <li>Approved {when(journal.approvedAt)}{who(journal.approvedBy)}</li>}
            {journal.postedAt && <li>Posted {when(journal.postedAt)}{who(journal.postedBy)}</li>}
            {journal.cancelledAt && <li>Cancelled {when(journal.cancelledAt)}{journal.cancellationReason && `: ${journal.cancellationReason}`}</li>}
            {journal.reversedAt && <li>Reversed {when(journal.reversedAt)}{journal.reversalReason && `: ${journal.reversalReason}`}</li>}
          </ul>
        </dd>
        {journal.reversesJournalId && (
          <><dt>Reverses</dt><dd><button className="link" type="button" onClick={() => onOpen(journal.reversesJournalId!)}>the original journal</button></dd></>
        )}
        {journal.reversalJournalId && (
          <><dt>Reversed by</dt><dd><button className="link" type="button" onClick={() => onOpen(journal.reversalJournalId!)}>the reversal journal</button></dd></>
        )}
      </dl>

      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              <th>#</th><th>Account</th><th>Description</th>
              {foreign && <th>Currency amount</th>}
              <th className="number">Debit ({journal.functionalCurrency})</th><th className="number">Credit ({journal.functionalCurrency})</th>
            </tr>
          </thead>
          <tbody>
            {journal.lines.map((l) => (
              <tr key={l.id}>
                <td>{l.lineNumber}</td>
                <td>{l.accountCode} {l.accountNameEn}</td>
                <td>{l.description}</td>
                {foreign && (
                  <td>
                    {l.currency === journal.functionalCurrency
                      ? l.currency
                      : `${formatAmount(l.debitTxn ?? l.creditTxn ?? 0)} ${l.currency} at ${l.exchangeRate}`}
                  </td>
                )}
                <td className="number">{l.debitFunc ? formatAmount(l.debitFunc) : ''}</td>
                <td className="number">{l.creditFunc ? formatAmount(l.creditFunc) : ''}</td>
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr>
              <th colSpan={foreign ? 4 : 3}>Total</th>
              <th className="number">{formatAmount(totals.debit)}</th><th className="number">{formatAmount(totals.credit)}</th>
            </tr>
          </tfoot>
        </table>
      </div>

      {actions.approveBlocked && <p className="muted">{actions.approveBlocked}</p>}
      {actions.edit && !editableHere(journal) && (
        <p className="muted">This journal mixes currencies or rates in a way this screen does not edit: edit it through the API.</p>
      )}

      {!prompt && (
        <div className="actions">
          {actions.edit && editableHere(journal) && <button className="button secondary" type="button" disabled={busy} onClick={onEdit}>Edit</button>}
          {actions.submit && <button className="button" type="button" disabled={busy} onClick={() => onStep('submit')}>Submit for approval</button>}
          {actions.approve && <button className="button" type="button" disabled={busy} onClick={() => onStep('approve')}>Approve</button>}
          {actions.post && <button className="button" type="button" disabled={busy} onClick={() => ask('post')}>Post</button>}
          {actions.reject && <button className="button secondary" type="button" disabled={busy} onClick={() => ask('reject')}>Send back</button>}
          {actions.reverse && <button className="button secondary" type="button" disabled={busy} onClick={() => ask('reverse')}>Reverse</button>}
          {actions.cancel && <button className="button secondary" type="button" disabled={busy} onClick={() => ask('cancel')}>Cancel journal</button>}
        </div>
      )}

      {prompt?.kind === 'post' && (
        <div className="inline-form">
          <span>Post {journal.journalNumber} to the ledger on {journal.accountingDate.slice(0, 10)}? A posted journal can only be undone by a reversal.</span>
          <button className="button" type="button" disabled={busy} onClick={() => onStep('post')}>Post</button>
          <button className="button secondary" type="button" onClick={() => setPrompt(null)}>Back</button>
        </div>
      )}
      {(prompt?.kind === 'reject' || prompt?.kind === 'cancel') && (
        <form className="inline-form" onSubmit={(e) => { e.preventDefault(); onStep(prompt.kind as WorkflowAction, prompt.reason); }}>
          <label htmlFor="j-reason">{prompt.kind === 'reject' ? 'Why is it sent back?' : 'Reason (optional)'}</label>
          <input id="j-reason" maxLength={500} required={prompt.kind === 'reject'} value={prompt.reason}
            onChange={(e) => setPrompt({ ...prompt, reason: e.target.value })} />
          <button className={prompt.kind === 'cancel' ? 'button danger' : 'button'} type="submit"
            disabled={busy || (prompt.kind === 'reject' && !prompt.reason.trim())}>
            {prompt.kind === 'reject' ? 'Send back' : 'Cancel journal'}
          </button>
          <button className="button secondary" type="button" onClick={() => setPrompt(null)}>Back</button>
        </form>
      )}
      {prompt?.kind === 'reverse' && (
        <form className="inline-form" onSubmit={(e) => { e.preventDefault(); onReverse(prompt.date, prompt.reason); }}>
          <span className="muted full-line">
            Drafts a journal with every line of {journal.journalNumber} the other way round. It needs approval and posting like any journal.
          </span>
          <label htmlFor="j-rev-date">Reversal date</label>
          <input id="j-rev-date" type="date" required value={prompt.date} onChange={(e) => setPrompt({ ...prompt, date: e.target.value })} />
          <label htmlFor="j-rev-reason">Reason</label>
          <input id="j-rev-reason" required maxLength={500} value={prompt.reason} onChange={(e) => setPrompt({ ...prompt, reason: e.target.value })} />
          <button className="button" type="submit" disabled={busy || !prompt.reason.trim() || !prompt.date}>Draft the reversal</button>
          <button className="button secondary" type="button" onClick={() => setPrompt(null)}>Back</button>
        </form>
      )}
    </section>
  );
}

function JournalEditor({ form, accounts, currency, currencies, token, busy, onChange, onSave, onCancel }: {
  form: JournalForm;
  accounts: Account[];
  /** The entity's own (functional) currency. */
  currency: string;
  currencies: Currency[];
  token: string;
  busy: boolean;
  onChange: (form: JournalForm) => void;
  onSave: () => void;
  onCancel: () => void;
}) {
  const [submitted, setSubmitted] = useState(false);
  const [suggested, setSuggested] = useState<SuggestedRate | null | undefined>(undefined);
  const [rateError, setRateError] = useState('');
  const problem = journalFormProblem(form, currency);
  const totals = formTotals(form, currency);
  const foreign = form.currency !== currency;
  const setLine = (key: string, change: Partial<LineForm>) =>
    onChange({ ...form, lines: form.lines.map((l) => (l.key === key ? { ...l, ...change } : l)) });
  const showAmount = (scaled: bigint) => formatAmount(amountString(scaled));
  const abs = (n: bigint) => (n < BigInt(0) ? -n : n);
  // The journal's currency first, then the entity's, then the rest.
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
        <label htmlFor="je-date">Accounting date</label>
        <input id="je-date" type="date" required value={form.accountingDate} onChange={(e) => onChange({ ...form, accountingDate: e.target.value })} />
      </div>
      <div className="field">
        <label htmlFor="je-description">Description</label>
        <input id="je-description" required maxLength={500} value={form.description} onChange={(e) => onChange({ ...form, description: e.target.value })} />
      </div>
      <div className="field">
        <label htmlFor="je-currency">Currency</label>
        <select id="je-currency" value={form.currency} onChange={(e) => chooseCurrency(e.target.value)}>
          {offered.map((c) => <option key={c.code} value={c.code}>{c.code}{c.code === currency ? ' (entity currency)' : ` ${c.nameEn}`}</option>)}
        </select>
      </div>
      {foreign && (
        <div className="field">
          <label htmlFor="je-rate">Rate: {currency} per 1 {form.currency}</label>
          <input id="je-rate" inputMode="decimal" required value={form.rate} onChange={(e) => onChange({ ...form, rate: e.target.value })} />
          <span className="muted">
            {suggested === undefined && !rateError && 'Looking for a recorded rate…'}
            {suggested === null && !rateError && `No ${form.currency} rate recorded on or before ${form.accountingDate}: type the rate.`}
            {suggested && (
              <>
                Recorded: {suggested.rate} ({suggested.rateType.toLowerCase()}, {suggested.source}, {suggested.effectiveAt.slice(0, 10)})
                {form.rate !== String(suggested.rate) && (
                  <> <button className="link" type="button" onClick={() => onChange({ ...form, rate: String(suggested.rate) })}>Use it</button></>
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
                <th>Account</th><th>Line description</th>
                {foreign && <th>Line currency</th>}
                <th className="number">Debit</th><th className="number">Credit</th>
                {foreign && <th className="number">In {currency}</th>}
                <th aria-label="Remove" />
              </tr>
            </thead>
            <tbody>
              {form.lines.map((line, index) => {
                const a = lineAmounts(line, form, currency);
                return (
                  <tr key={line.key}>
                    <td>
                      <select aria-label={`Line ${index + 1} account`} value={line.accountId} onChange={(e) => setLine(line.key, { accountId: e.target.value })}>
                        <option value="">Choose an account</option>
                        {accounts.map((acc) => <option key={acc.id} value={acc.id}>{acc.code} {acc.nameEn}</option>)}
                      </select>
                    </td>
                    <td>
                      <input aria-label={`Line ${index + 1} description`} maxLength={500} placeholder="As the journal"
                        value={line.description} onChange={(e) => setLine(line.key, { description: e.target.value })} />
                    </td>
                    {foreign && (
                      <td>
                        <select aria-label={`Line ${index + 1} currency`} value={line.base ? 'base' : 'journal'}
                          onChange={(e) => setLine(line.key, { base: e.target.value === 'base' })}>
                          <option value="journal">{form.currency}</option>
                          <option value="base">{currency}</option>
                        </select>
                      </td>
                    )}
                    <td>
                      <input aria-label={`Line ${index + 1} debit`} inputMode="decimal" className="number" value={line.debit}
                        onChange={(e) => setLine(line.key, { debit: e.target.value, ...(e.target.value ? { credit: '' } : {}) })} />
                    </td>
                    <td>
                      <input aria-label={`Line ${index + 1} credit`} inputMode="decimal" className="number" value={line.credit}
                        onChange={(e) => setLine(line.key, { credit: e.target.value, ...(e.target.value ? { debit: '' } : {}) })} />
                    </td>
                    {foreign && (
                      <td className="number">
                        {a.debitFunc ? `${showAmount(a.debitFunc)} Dr` : a.creditFunc ? `${showAmount(a.creditFunc)} Cr` : ''}
                      </td>
                    )}
                    <td>
                      <button className="button secondary" type="button" disabled={form.lines.length <= 2}
                        onClick={() => onChange({ ...form, lines: form.lines.filter((l) => l.key !== line.key) })}>Remove</button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
            <tfoot>
              {foreign && (
                <tr>
                  <th colSpan={3}>Total {form.currency} lines</th>
                  <th className="number">{showAmount(totals.foreignDebit)}</th>
                  <th className="number">{showAmount(totals.foreignCredit)}</th>
                  <th /><th />
                </tr>
              )}
              <tr>
                <th colSpan={foreign ? 3 : 2}>
                  Total in {currency}{totals.difference !== BigInt(0) && (
                    <span className="warning-text"> (difference {showAmount(abs(totals.difference))})</span>
                  )}
                </th>
                {foreign
                  ? <><th /><th /><th className="number">{showAmount(totals.debit)} Dr / {showAmount(totals.credit)} Cr</th></>
                  : <><th className="number">{showAmount(totals.debit)}</th><th className="number">{showAmount(totals.credit)}</th></>}
                <th />
              </tr>
            </tfoot>
          </table>
        </div>
        <button className="button secondary" type="button" onClick={() => onChange({ ...form, lines: [...form.lines, emptyLine()] })}>Add line</button>
        {foreign && (
          <p className="muted">
            Amounts are in each line&apos;s currency. {form.currency} lines are converted at the rate and rounded to 0.0001 {currency};
            {' '}if rounding leaves a difference, add a {currency} line for it.
          </p>
        )}
      </div>
      {submitted && problem && <p className="error full-line">{problem}</p>}
      <div className="actions">
        <button className="button" type="submit" disabled={busy}>Save as draft</button>
        <button className="button secondary" type="button" onClick={onCancel}>Cancel</button>
      </div>
    </form>
  );
}
