'use client';

import Link from 'next/link';
import { useEffect, useState, type ReactNode } from 'react';
import { AppLink } from './AppLink';
import { accountName } from './JournalEditor';
import { RecordDialog } from './RecordDialog';
import { amountString, formatAmount, parseAmount } from '../lib/amounts';
import { apiErrorOf, errorText } from '../lib/api-error';
import type { Account } from '../lib/fx-revaluation';
import type { Locale, Translate } from '../lib/i18n';
import { journalPrintHref } from '../lib/journal-print';
import { describeSource, describeStatus, describeTags, editableHere, hasDimensions, journalActions, type Journal, type WorkflowAction } from '../lib/journals';
import { localToday } from '../lib/periods';
import type { TagLists } from '../lib/structure';

type Prompt = { kind: 'reject' | 'cancel' | 'reverse' | 'post'; reason: string; date: string };

/**
 * One journal in its window: what it says, its lines and its next steps. `reading`: opened from another
 * screen, to look at; its steps are then taken on the journals screen, which it links to.
 */
export function JournalDetail({ journal, access, userId, busy = false, accounts, dimensions, locale, t, reading = false, onStep, onReverse, onEdit, onOpen, onClose, files, fileCount }: {
  journal: Journal;
  access: Parameters<typeof journalActions>[1];
  userId: string | null;
  busy?: boolean;
  /** The chart, when loaded: for the accounts' Arabic names. */
  accounts: Account[] | null;
  /** The branches and dimensions, when loaded: for the names lines are tagged with. */
  dimensions: TagLists | null;
  locale: Locale;
  t: Translate;
  reading?: boolean;
  onStep?: (action: WorkflowAction, reason?: string) => void;
  onReverse?: (date: string, reason: string) => void;
  onEdit?: () => void;
  onOpen: (id: string) => void;
  onClose: () => void;
  /** Files attached, as the list counts them (undefined: not known, or not the reader's to see). */
  fileCount?: number | undefined;
  /** The journal's attached files. */
  files?: ReactNode;
}) {
  const [prompt, setPrompt] = useState<Prompt | null>(null);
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
    <RecordDialog recordId={journal.id} onClose={onClose}>
      <section className="panel">
        <div className="topbar">
          <h2>
            {journal.journalNumber} <span className={`state journal-${journal.status.toLowerCase()}`}>{describeStatus(journal.status, locale)}</span>
          </h2>
          <div className="actions">
            {reading && <Link className="button secondary" data-screen="" href={`/journals?id=${encodeURIComponent(journal.id)}`}>{t('jr.openScreen')}</Link>}
              <Link className="button secondary" href={journalPrintHref(journal.id)}>{t('jvprint.open')}</Link>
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

        {!reading && actions.approveBlocked && <p className="muted">{t('jr.approveBlocked')}</p>}
        {!reading && actions.approve && journal.source === 'MANUAL' && fileCount === 0 && <p className="warning-text" role="note">{t('jr.noFileApprove')}</p>}
        {!reading && actions.reverseBlocked && <p className="muted">{t(`jr.reverseBlocked.${actions.reverseBlocked}`)}</p>}
        {!reading && actions.edit && !editableHere(journal) && <p className="muted">{t('jr.notEditableHere')}</p>}

        {!reading && !prompt && (
          <div className="actions">
            {actions.edit && editableHere(journal) && <button className="button secondary" type="button" disabled={busy} onClick={onEdit}>{t('jr.editButton')}</button>}
            {actions.submit && <button className="button" type="button" disabled={busy} onClick={() => onStep?.('submit')}>{t('jr.submit')}</button>}
            {actions.approve && <button className="button" type="button" disabled={busy} onClick={() => onStep?.('approve')}>{t('jr.approve')}</button>}
            {actions.post && <button className="button" type="button" disabled={busy} onClick={() => ask('post')}>{t('jr.post')}</button>}
            {actions.reject && <button className="button secondary" type="button" disabled={busy} onClick={() => ask('reject')}>{t('jr.sendBack')}</button>}
            {actions.reverse && <button className="button secondary" type="button" disabled={busy} onClick={() => ask('reverse')}>{t('jr.reverse')}</button>}
            {actions.cancel && <button className="button secondary" type="button" disabled={busy} onClick={() => ask('cancel')}>{t('jr.cancelJournal')}</button>}
          </div>
        )}

        {prompt?.kind === 'post' && (
          <div className="inline-form">
            <span>{t('jr.confirmPost', { number: journal.journalNumber, date: journal.accountingDate.slice(0, 10) })}</span>
            <button className="button" type="button" disabled={busy} onClick={() => onStep?.('post')}>{t('jr.post')}</button>
            <button className="button secondary" type="button" onClick={() => setPrompt(null)}>{t('jr.back')}</button>
          </div>
        )}
        {(prompt?.kind === 'reject' || prompt?.kind === 'cancel') && (
          <form className="inline-form" onSubmit={(e) => { e.preventDefault(); onStep?.(prompt.kind as WorkflowAction, prompt.reason); }}>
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
          <form className="inline-form" onSubmit={(e) => { e.preventDefault(); onReverse?.(prompt.date, prompt.reason); }}>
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
    </RecordDialog>
  );
}
