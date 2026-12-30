'use client';

import { CheckCheck, CircleCheck, Clock, Hourglass, Inbox, Printer, RefreshCw, Send, Undo2 } from 'lucide-react';
import Link from 'next/link';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { EmptyState } from '../../components/EmptyState';
import { useLocale } from '../../components/LocaleProvider';
import { PageHeader } from '../../components/PageHeader';
import { SessionNotice } from '../../components/SessionNotice';
import { useSession } from '../../components/SessionProvider';
import { Sidebar } from '../../components/Sidebar';
import { StatTile } from '../../components/StatTile';
import { can } from '../../lib/access';
import { formatAmount } from '../../lib/amounts';
import { errorText } from '../../lib/api-error';
import {
  approvesOtherWork, batchSummary, loadWaitingApprovals, reviewQueue, runBatch, waitingFor, waitingHref, waitingReference, type BatchAction, type BatchResult, type WaitingItem,
} from '../../lib/approvals';
import { journalAction, listJournals, type JournalSummary } from '../../lib/journals';
import { useToday } from '../../lib/use-today';
import { TabList } from '../../components/TabList';

type Tab = 'approve' | 'post' | 'mine';

/** Every journal in one status (the list pages by 50). */
async function allWithStatus(token: string, entityId: string, status: string): Promise<JournalSummary[]> {
  const out: JournalSummary[] = [];
  let cursor: string | null = null;
  do {
    const page = await listJournals(token, entityId, { status }, cursor);
    out.push(...page.journals);
    cursor = page.nextCursor;
  } while (cursor && out.length < 1000);
  return out;
}

/**
 * The reviewer's inbox: journals others submitted, to approve or send back;
 * approved journals to post; and the user's own, waiting on someone else.
 */
export default function ApprovalsPage() {
  const { token, entityId, access, session } = useSession();
  const { locale, t } = useLocale();
  const userId = session?.user?.id ?? null;
  const [submitted, setSubmitted] = useState<JournalSummary[] | null>(null);
  const [approved, setApproved] = useState<JournalSummary[] | null>(null);
  const [tab, setTab] = useState<Tab>('approve');
  const today = useToday();
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [rejecting, setRejecting] = useState(false);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [outcome, setOutcome] = useState<{ text: string; ok: boolean } | null>(null);
  const [now, setNow] = useState(() => Date.now());
  // Budgets, payroll runs and supplier payment runs waiting for this user (null until loaded, or when they approve none).
  const [other, setOther] = useState<WaitingItem[] | null>(null);
  const [otherError, setOtherError] = useState('');
  const approvesOther = approvesOtherWork(access);
  const mayApprove = can(access, 'approveJournal');
  const mayPost = can(access, 'postJournal');
  /** Someone may be here only for the other work, and then may not read journals. */
  const journals = mayApprove || mayPost;

  const load = useCallback(async () => {
    if (!token || !entityId) return;
    if (approvesOther) {
      loadWaitingApprovals(token, entityId).then(
        (w) => { setOther(w.items); setOtherError(''); },
        (e: unknown) => { setOther(null); setOtherError(errorText(e, t, t('approvals.otherFailed'))); },
      );
    }
    if (!journals) return;
    try {
      const [s, a] = await Promise.all([allWithStatus(token, entityId, 'SUBMITTED'), allWithStatus(token, entityId, 'APPROVED')]);
      setSubmitted(s);
      setApproved(a);
      setNow(Date.now());
      setError('');
    } catch (e) {
      setError(errorText(e, t, t('fail.loadTheJournals')));
    }
  }, [token, entityId, t, approvesOther, journals]);

  useEffect(() => { void load(); }, [load]);

  const queue = useMemo(() => reviewQueue(submitted ?? [], approved ?? [], access, userId), [submitted, approved, access, userId]);
  const list = tab === 'approve' ? queue.toApprove : tab === 'post' ? queue.toPost : queue.mine;
  const chosen = list.filter((j) => selected.has(j.id));
  const allChosen = list.length > 0 && chosen.length === list.length;
  /** Chosen manual journals with no supporting file, for someone who may see files. */
  const chosenUnbacked = can(access, 'readAttachments') ? chosen.filter((j) => j.source === 'MANUAL' && j.fileCount === 0).length : 0;
  const loading = journals && (!submitted || !approved);

  function switchTab(next: Tab) {
    setTab(next);
    setSelected(new Set());
    setRejecting(false);
  }

  function toggle(id: string) {
    setSelected((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  }

  async function run(step: (j: JournalSummary) => Promise<unknown>, done: BatchAction) {
    if (chosen.length === 0) return;
    setBusy(true);
    setOutcome(null);
    const results: BatchResult[] = await runBatch(chosen, step, (e) => errorText(e, t, t('apr.failed')));
    setOutcome({ text: batchSummary(results, done, t), ok: results.every((r) => r.ok) });
    setSelected(new Set(results.filter((r) => !r.ok).map((r) => r.id)));
    setRejecting(false);
    setReason('');
    setBusy(false);
    await load();
  }

  const version = (j: JournalSummary) => j.version ?? 1;
  const approve = () => run((j) => journalAction(token, j.id, 'approve', version(j)), 'approved');
  const approveAndPost = () => run(async (j) => {
    const next = await journalAction(token, j.id, 'approve', version(j));
    await journalAction(token, j.id, 'post', next ?? version(j) + 1);
  }, 'approvedPosted');
  const post = () => run((j) => journalAction(token, j.id, 'post', version(j)), 'posted');
  const reject = () => run((j) => journalAction(token, j.id, 'reject', version(j), reason), 'rejected');

  const tabs: [Tab, string, number, boolean][] = [
    ['approve', t('approvals.toApprove'), queue.toApprove.length, mayApprove],
    ['post', t('approvals.toPost'), queue.toPost.length, mayPost],
    ['mine', t('approvals.mine'), queue.mine.length, true],
  ];

  return (
    <div className="shell">
      <Sidebar active="approvals" />
      <main className="main">
        <PageHeader screen="approvals" title="Approvals" actionsClassName="no-print"
          actions={<>
            <button type="button" className="button secondary" disabled={loading} onClick={() => globalThis.print()}><Printer size={16} aria-hidden="true" /> {t('report.print')}</button>
            <button type="button" className="button secondary" disabled={busy || loading} onClick={() => void load()}><RefreshCw size={16} aria-hidden="true" /> {t('approvals.refresh')}</button>
          </>} />
        <SessionNotice />
        {journals && error && <p className="error" role="alert">{error}</p>}
        {outcome && <p className={outcome.ok ? 'success' : 'warning-text'} role="status">{outcome.text}</p>}

        {journals && <><section className="kpi-row kpi-3" aria-label={t('approvals.waitingLabel')}>
          <StatTile label={t('approvals.toApprove')} icon={<Inbox size={16} />} loading={loading} value={String(queue.toApprove.length)}
            foot={<span className="muted">{queue.toApprove.length > 0 ? t('approvals.oldest', { time: waitingFor(queue.toApprove[0]!.submittedAt, now, locale) }) : t('approvals.nothingWaiting')}</span>} />
          <StatTile label={t('approvals.toPost')} icon={<Send size={16} />} loading={loading} value={String(queue.toPost.length)}
            foot={<span className="muted">{t('approvals.notInLedger')}</span>} />
          <StatTile label={t('approvals.mine')} icon={<Hourglass size={16} />} loading={loading} value={String(queue.mine.length)}
            foot={<span className="muted">{t('approvals.otherReviewer')}</span>} />
        </section>

        <section className="panel">
          <div className="toolbar">
            <h2 className="print-only">{tabs.find(([key]) => key === tab)?.[1]}{today && ` · ${t('lst.printAsOf', { date: today })}`}</h2>
            <TabList className="tabs no-print" aria-label={t('approvals.queue')}>
              {tabs.filter(([, , , allowed]) => allowed).map(([key, label, count]) => (
                <button key={key} type="button" role="tab" aria-selected={tab === key} className={tab === key ? 'tab active' : 'tab'} onClick={() => switchTab(key)}>
                  {label} <span className="tab-count">{count}</span>
                </button>
              ))}
            </TabList>
            {tab !== 'mine' && list.length > 0 && (
              <div className="toolbar-end no-print">
                <span className="muted">{t('approvals.selected', { count: chosen.length })}</span>
                {chosenUnbacked > 0 && <span className="warning-text" role="note">{t('approvals.chosenNoFile', { count: chosenUnbacked })}</span>}
                {tab === 'approve' && <>
                  <button type="button" className="button secondary" disabled={busy || chosen.length === 0} onClick={() => setRejecting((r) => !r)} aria-expanded={rejecting}>
                    <Undo2 size={16} aria-hidden="true" /> {t('approvals.sendBack')}
                  </button>
                  {mayPost && <button type="button" className="button secondary" disabled={busy || chosen.length === 0} onClick={() => void approveAndPost()}>
                    <CheckCheck size={16} aria-hidden="true" /> {t('approvals.approveAndPost')}
                  </button>}
                  <button type="button" className="button" disabled={busy || chosen.length === 0} onClick={() => void approve()}>
                    <CircleCheck size={16} aria-hidden="true" /> {t('approvals.approve')}
                  </button>
                </>}
                {tab === 'post' && (
                  <button type="button" className="button" disabled={busy || chosen.length === 0} onClick={() => void post()}>
                    <Send size={16} aria-hidden="true" /> {t('approvals.post')}
                  </button>
                )}
              </div>
            )}
          </div>

          {rejecting && tab === 'approve' && (
            <form className="inline-form reject-form no-print" onSubmit={(e) => { e.preventDefault(); if (reason.trim()) void reject(); }}>
              <label htmlFor="reject-reason">{t('approvals.why')}</label>
              <input id="reject-reason" required maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} placeholder={t('approvals.reasonPlaceholder')} autoFocus />
              <button type="submit" className="button danger" disabled={busy || !reason.trim()}>{t('approvals.sendBackCount', { count: chosen.length })}</button>
              <button type="button" className="button secondary" onClick={() => setRejecting(false)}>{t('approvals.cancel')}</button>
            </form>
          )}

          {loading && !error && <p className="empty">{t('approvals.loading')}</p>}
          {!loading && list.length === 0 && (
            tab === 'approve' ? <EmptyState icon={CircleCheck} title={t('approvals.noneToApprove')}>{t('approvals.noneToApproveText')}</EmptyState>
              : tab === 'post' ? <EmptyState icon={CircleCheck} title={t('approvals.noneToPost')}>{t('approvals.noneToPostText')}</EmptyState>
                : <EmptyState icon={Clock} title={t('approvals.noneMine')}>{t('approvals.noneMineText')}</EmptyState>
          )}
          {!loading && list.length > 0 && (
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    {tab !== 'mine' && (
                      <th className="select-cell no-print">
                        <input type="checkbox" aria-label={t('approvals.selectAll')} checked={allChosen}
                          onChange={() => setSelected(allChosen ? new Set() : new Set(list.map((j) => j.id)))} />
                      </th>
                    )}
                    <th>{t('approvals.colJournal')}</th><th>{t('approvals.colDate')}</th><th>{t('approvals.colDescription')}</th><th>{t('approvals.colPreparedBy')}</th><th>{t('approvals.colWaiting')}</th><th className="number">{t('approvals.colAmount')}</th>
                  </tr>
                </thead>
                <tbody>
                  {list.map((j) => (
                    <tr key={j.id} className={selected.has(j.id) ? 'selected' : undefined}>
                      {tab !== 'mine' && (
                        <td className="select-cell no-print"><input type="checkbox" aria-label={t('approvals.select', { number: j.journalNumber })} checked={selected.has(j.id)} onChange={() => toggle(j.id)} /></td>
                      )}
                      <td><Link href={`/journals?id=${encodeURIComponent(j.id)}`}><strong>{j.journalNumber}</strong></Link>
                        {j.source === 'MANUAL' && j.fileCount === 0 && can(access, 'readAttachments') && <>{' '}<span className="tag warn">{t('approvals.noJournalFile')}</span></>}</td>
                      <td>{j.accountingDate}</td>
                      <td>{j.description}</td>
                      <td>{j.createdBy === userId ? t('approvals.you') : j.createdByEmail ?? '—'}</td>
                      <td>{waitingFor(j.submittedAt, now, locale)}</td>
                      <td className="number" title="In the entity's functional currency">{formatAmount(j.totalDebitFunc)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section></>}

        {approvesOther && (
          <section className="panel" aria-labelledby="other-approvals">
            <div className="panel-head">
              <h2 id="other-approvals">{t('approvals.other')} {other && <span className="tab-count">{other.length}</span>}</h2>
            </div>
            <p className="muted">{t('approvals.otherIntro')}</p>
            {otherError && <p className="error" role="alert">{otherError}</p>}
            {!other && !otherError && <p className="empty">{t('approvals.loading')}</p>}
            {other && other.length === 0 && <EmptyState icon={CircleCheck} title={t('approvals.otherNone')}>{t('approvals.otherNoneText')}</EmptyState>}
            {other && other.length > 0 && (
              <div className="table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th>{t('approvals.colWork')}</th><th>{t('approvals.colReference')}</th><th>{t('approvals.colDate')}</th><th>{t('approvals.colPreparedBy')}</th>
                      <th>{t('approvals.colWaiting')}</th><th className="number">{t('approvals.colAmount')}</th><th className="no-print" aria-label={t('approvals.open')} />
                    </tr>
                  </thead>
                  <tbody>
                    {other.map((item) => (
                      <tr key={`${item.kind}/${item.id}`}>
                        <td>{t(`approvals.kind.${item.kind}`)}</td>
                        <td><strong>{waitingReference(item, t)}</strong>
                          {item.files === 0 && <>{' '}<span className="tag warn">{t(item.kind === 'expense_claim' ? 'approvals.noReceipt' : 'approvals.noFile')}</span></>}</td>
                        <td>{item.date}</td>
                        <td>{item.preparedBy.name}</td>
                        <td>{waitingFor(item.since, now, locale)}</td>
                        <td className="number">{item.amount === null ? '—' : item.kind === 'project_time' ? t('approvals.hours', { hours: formatAmount(item.amount) })
                          : `${formatAmount(item.amount)} ${item.currency ?? ''}`.trim()}</td>
                        <td className="row-actions no-print"><Link className="button secondary" href={waitingHref(item)}>{t('approvals.open')}</Link></td>
                      </tr>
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
