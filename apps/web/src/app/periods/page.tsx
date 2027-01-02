'use client';

import { errorText } from '../../lib/api-error';
import { CalendarCheck, CalendarClock, CalendarRange, FileClock, Printer } from 'lucide-react';
import { FormEvent, Fragment, useEffect, useState } from 'react';
import { ChecklistPanel } from '../../components/ChecklistPanel';
import { AppLink } from '../../components/AppLink';
import { useLocale } from '../../components/LocaleProvider';
import { PageHeader } from '../../components/PageHeader';
import { StatTile } from '../../components/StatTile';
import { ReopenRequestPanel } from '../../components/ReopenRequestPanel';
import { Sidebar } from '../../components/Sidebar';
import { useSession } from '../../components/SessionProvider';
import { SessionNotice } from '../../components/SessionNotice';
import { can, type Action } from '../../lib/access';
import {
  PeriodError, actionLabel, actionsFor, describePending, groupByYear, isOverdue, listPeriods, localToday, lockBlocker,
  periodAction, periodLabel, periodTitle, stateLabel, unposted, type PendingJournals, type Period, type PeriodAction, type TransitionAction,
} from '../../lib/periods';
import {
  REOPEN_RULES, describeCapacities, listReopenRequests, pendingByPeriod, requestReopen, type ReopenRequest,
} from '../../lib/reopen-requests';
import { RecordDialog } from '../../components/RecordDialog';

/** The permission behind each period action (reopen: asking; see allowedAction). */
const PERIOD_ACTIONS: Record<Exclude<PeriodAction, 'reopen'>, Action> = {
  open: 'openPeriod', 'soft-close': 'closePeriod', close: 'closePeriod', lock: 'lockPeriod',
};

/** What the row under a period shows while an action needs more from the user. */
type Pending =
  | { periodId: string; kind: 'confirm-close'; journals: PendingJournals }
  | { periodId: string; kind: 'confirm-lock' }
  | { periodId: string; kind: 'reopen' }
  | { periodId: string; kind: 'checklist' }
  | { periodId: string; kind: 'reopen-request' };

export default function PeriodsPage() {
  const { token, entityId, access } = useSession();
  const { locale, t } = useLocale();
  const named = (p: Period) => periodTitle(p, locale);
  // Actions the user's current permissions allow; an existing reopen request can always be viewed.
  const allowedAction = (action: PeriodAction, hasRequest: boolean) =>
    action === 'reopen' ? hasRequest || can(access, 'requestReopen') : can(access, PERIOD_ACTIONS[action]);
  const [periods, setPeriods] = useState<Period[] | null>(null);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [pending, setPending] = useState<Pending | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [highlight, setHighlight] = useState('');
  const [requests, setRequests] = useState<Map<string, ReopenRequest>>(new Map());

  useEffect(() => {
    if (!entityId) return;
    let current = true;
    Promise.all([listPeriods(token, entityId), listReopenRequests(token, entityId, 'PENDING')]).then(
      ([loaded, pendingRequests]) => {
        if (!current) return;
        setPeriods(loaded);
        setRequests(pendingByPeriod(pendingRequests));
      },
      (e: unknown) => { if (current) setError(errorText(e, t, t('per.err.load'))); },
    );
    return () => { current = false; };
  }, [entityId, token, t]);

  async function refresh() {
    const [loaded, pendingRequests] = await Promise.all([listPeriods(token, entityId), listReopenRequests(token, entityId, 'PENDING')]);
    setPeriods(loaded);
    setRequests(pendingByPeriod(pendingRequests));
  }

  // A link such as /periods#period-<id> (from a close reminder) points at one period.
  useEffect(() => {
    if (!periods) return;
    const target = globalThis.location.hash.replace(/^#/, '');
    if (!target) return;
    setHighlight(target);
    // A pending reopen request of that period (the link came from its notification) is opened too.
    const periodId = target.replace(/^period-/, '');
    if (requests.has(periodId)) setPending({ periodId, kind: 'reopen-request' });
    globalThis.document.getElementById(target)?.scrollIntoView({ block: 'center' });
    // Only when the periods arrive (with their requests), not on every request change.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [periods]);

  async function run(period: Period, action: TransitionAction, options: { force?: boolean } = {}) {
    setError('');
    setMessage('');
    setBusy(period.id);
    try {
      const updated = await periodAction(token, period.id, action, options);
      setPeriods((list) => list?.map((p) => (p.id === updated.id ? updated : p)) ?? list);
      setPending(null);
      setMessage(t('per.nowState', { period: named(updated), state: stateLabel(updated.state, locale).toLowerCase() }));
    } catch (e) {
      if (e instanceof PeriodError && e.remainingSteps) {
        // The close checklist is not complete: show it with the reason.
        setPending({ periodId: period.id, kind: 'checklist' });
        setError(errorText(e, t, e.message));
      } else if (e instanceof PeriodError && e.unlockedEarlierPeriods?.length) {
        // Someone else changed an earlier period: point at the first one to lock.
        setPending(null);
        setError(errorText(e, t, e.message));
        setHighlight(`period-${e.unlockedEarlierPeriods[0]}`);
        await refresh().catch(() => undefined);
      } else if (e instanceof PeriodError && e.pendingJournals) {
        // The server saw journals this page did not: ask again with its numbers.
        setPending({ periodId: period.id, kind: 'confirm-close', journals: e.pendingJournals });
      } else {
        setError(errorText(e, t, t('per.err.update')));
      }
    } finally {
      setBusy(null);
    }
  }

  function start(period: Period, action: PeriodAction) {
    setError('');
    setMessage('');
    if (action === 'reopen') {
      setPending({ periodId: period.id, kind: requests.has(period.id) ? 'reopen-request' : 'reopen' });
    } else if (action === 'lock') {
      setPending({ periodId: period.id, kind: 'confirm-lock' });
    } else if (action === 'close' && unposted(period.pendingJournals) > 0) {
      setPending({ periodId: period.id, kind: 'confirm-close', journals: period.pendingJournals });
    } else {
      void run(period, action);
    }
  }

  async function reopen(period: Period, event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const reason = String(form.get('reason') ?? '').trim();
    const evidence = String(form.get('evidence') ?? '').trim();
    if (!reason) {
      setError(t('per.err.reason'));
      return;
    }
    setError('');
    setBusy(period.id);
    try {
      const created = await requestReopen(token, period.id, { reason, ...(evidence ? { evidence } : {}) });
      setRequests((map) => new Map(map).set(period.id, created));
      setPending({ periodId: period.id, kind: 'reopen-request' });
      setMessage(t('per.requested', { period: named(period), who: describeCapacities(created.requiredCapacities, locale).toLowerCase() }));
    } catch (e) {
      setError(errorText(e, t, t('per.err.request')));
    } finally {
      setBusy(null);
    }
  }

  async function decided(period: Period, request: ReopenRequest) {
    if (request.status === 'PENDING') {
      setRequests((map) => new Map(map).set(period.id, request));
      setMessage(t('per.approvalRecorded', { who: describeCapacities(request.outstandingCapacities, locale).toLowerCase() }));
      return;
    }
    setPending(null);
    setMessage(request.status === 'APPROVED'
      ? t('per.nowState', { period: named(period), state: stateLabel(request.toState, locale).toLowerCase() })
      : t(request.status === 'REJECTED' ? 'per.requestRejected' : 'per.requestCancelled'));
    try {
      await refresh();
    } catch (e) {
      setError(errorText(e, t, t('per.err.load')));
    }
  }

  const today = localToday(new Date());
  const all = periods ?? [];
  const overdue = all.filter((p) => isOverdue(p, today));
  const open = all.filter((p) => p.state === 'OPEN' || p.state === 'SOFT_CLOSE');
  const openUnposted = open.reduce((sum, p) => sum + unposted(p.pendingJournals), 0);

  return (
    <div className="shell">
      <Sidebar active="periods" />
      <main className="main">
        <PageHeader screen="periods" title="Accounting periods" actionsClassName="no-print"
          actions={<>
            <button type="button" className="button secondary" disabled={all.length === 0} onClick={() => globalThis.print()}>
              <Printer size={16} aria-hidden="true" /> {t('report.print')}
            </button>
            <AppLink className="button secondary" href="/fiscal-years"><CalendarRange size={16} aria-hidden="true" /> {t('per.fiscalYears')}</AppLink>
          </>} />
        {all.length > 0 && <p className="print-only muted">{t('per.printAsOf', { date: today })}</p>}
        <section className="kpi-row kpi-3" aria-label={t('per.figures')}>
          <StatTile label={t('per.kpi.open')} icon={<CalendarCheck size={16} />} value={String(open.length)}
            foot={<span className="muted">{t('per.kpi.openFoot')}</span>} />
          <StatTile label={t('per.kpi.overdue')} icon={<CalendarClock size={16} />} value={String(overdue.length)}
            foot={overdue.length > 0 ? <span className="delta bad">{t('per.kpi.due')}</span> : <span className="muted">{t('per.kpi.noneOverdue')}</span>} />
          <StatTile label={t('per.kpi.unposted')} icon={<FileClock size={16} />} value={String(openUnposted)}
            foot={<span className="muted">{t('per.kpi.inOpen')}</span>} />
        </section>

        <SessionNotice />
        {error && <p className="error" role="alert">{error}</p>}
        {message && <p className="success" role="status">{message}</p>}
        {entityId && periods && periods.length === 0 && (
          <section className="panel"><p className="empty">{t('per.none')} <AppLink href="/fiscal-years">{t('per.createFy')}</AppLink> {t('per.toAdd')}</p></section>
        )}

        {groupByYear(all).map(({ year, periods: yearPeriods }) => (
          <section className="panel" key={year} id={`fiscal-year-${year}`}>
            <h2>{t('per.fy', { year })}</h2>
            <div className="table-wrap">
              <table>
                <thead>
                  <tr><th>{t('per.col.period')}</th><th>{t('per.col.dates')}</th><th>{t('per.col.state')}</th><th>{t('per.col.unposted')}</th><th className="no-print" aria-label={t('per.col.actions')} /></tr>
                </thead>
                <tbody>
                  {yearPeriods.map((period) => {
                    const rowId = `period-${period.id}`;
                    const late = isOverdue(period, today);
                    const waiting = pending?.periodId === period.id ? pending : null;
                    return (
                      <Fragment key={period.id}>
                        <tr id={rowId} className={highlight === rowId ? 'highlight' : undefined}>
                          <td><strong>{periodLabel(period, locale)}</strong></td>
                          <td className="date-range">{t('per.range', { start: period.startDate, end: period.endDate })}</td>
                          <td>
                            <span className={`state state-${period.state.toLowerCase()}`}>{stateLabel(period.state, locale)}</span>
                            {late && <span className="status warning">{t('per.ended')}</span>}
                            {requests.has(period.id) && <span className="status warning">{t('per.reopenRequested')}</span>}
                            {period.state === 'LOCKED' && period.lockedAt && (
                              <div className="note" title={period.lockedAt}>{t('per.lockedOn', { date: period.lockedAt.slice(0, 10) })}</div>
                            )}
                            {period.state === 'OPEN' && period.reopenReason && (
                              <div className="note" title={period.reopenedAt ?? undefined}>{t('per.reopened', { reason: period.reopenReason })}</div>
                            )}
                          </td>
                          <td>{describePending(period.pendingJournals, locale) || <span className="muted">{t('per.noneUnposted')}</span>}</td>
                          <td className="row-actions no-print">
                            {period.state !== 'FUTURE' && (
                              <button type="button" className="button secondary"
                                aria-expanded={waiting?.kind === 'checklist'}
                                onClick={() => setPending(waiting?.kind === 'checklist' ? null : { periodId: period.id, kind: 'checklist' })}>
                                {t('per.checklist')}
                              </button>
                            )}
                            {actionsFor(period.state).filter((action) => allowedAction(action, requests.has(period.id))).map((action) => (
                              <button key={action} type="button" disabled={!token || busy === period.id}
                                className={action === 'close' ? 'button' : 'button secondary'}
                                onClick={() => start(period, action)}>
                                {action === 'reopen' && requests.has(period.id) ? t('per.reopenRequest') : actionLabel(action, locale)}
                              </button>
                            ))}
                          </td>
                        </tr>
                        {waiting?.kind === 'confirm-close' && (
                          <tr className="inline-row no-print">
                            <td colSpan={5}>
                              <div className="inline-form">
                                <span>
                                  <strong>{t('per.close.notPosted', { n: unposted(waiting.journals) })}</strong> ({describePending(waiting.journals, locale)}).
                                  {' '}{t('per.close.warn')}
                                </span>
                                <button className="button danger" type="button" disabled={busy === period.id}
                                  onClick={() => void run(period, 'close', { force: true })}>{t('per.close.anyway')}</button>
                                <button className="button secondary" type="button" onClick={() => setPending(null)}>{t('per.cancel')}</button>
                              </div>
                            </td>
                          </tr>
                        )}
                        {waiting?.kind === 'confirm-lock' && (
                          <tr className="inline-row no-print">
                            <td colSpan={5}>
                              <LockConfirmation period={period} blocker={lockBlocker(period, all, requests.has(period.id), locale)}
                                busy={busy === period.id} onLock={() => void run(period, 'lock')} onCancel={() => setPending(null)} />
                            </td>
                          </tr>
                        )}
                        {waiting?.kind === 'checklist' && (
                          <RecordDialog title={`${t('per.checklist')} · ${period.name}`} onClose={() => setPending(null)}><ChecklistPanel token={token} periodId={period.id} /></RecordDialog>
                        )}
                        {waiting?.kind === 'reopen' && REOPEN_RULES[period.state] && (
                          <tr className="inline-row no-print">
                            <td colSpan={5}>
                              <form className="inline-form" onSubmit={(event) => void reopen(period, event)}>
                                <span className="muted full-line">
                                  {t('per.reopen.needs', {
                                    state: stateLabel(REOPEN_RULES[period.state]!.to, locale).toLowerCase(),
                                    who: describeCapacities(REOPEN_RULES[period.state]!.approvals, locale).toLowerCase(),
                                  })}
                                  {REOPEN_RULES[period.state]!.to === 'OPEN' && t('per.reopen.restart')}
                                </span>
                                <label htmlFor={`reason-${period.id}`}>{t('per.reason')}</label>
                                <input id={`reason-${period.id}`} name="reason" required maxLength={2000} autoFocus />
                                {REOPEN_RULES[period.state]!.evidence && (
                                  <>
                                    <label htmlFor={`evidence-${period.id}`}>{t('per.evidence')}</label>
                                    <input id={`evidence-${period.id}`} name="evidence" required maxLength={4000} placeholder={t('per.evidenceHint')} />
                                  </>
                                )}
                                <button className="button" type="submit" disabled={busy === period.id}>{actionLabel('reopen', locale)}</button>
                                <button className="button secondary" type="button" onClick={() => setPending(null)}>{t('per.cancel')}</button>
                              </form>
                            </td>
                          </tr>
                        )}
                        {waiting?.kind === 'reopen-request' && requests.get(period.id) && (
                          <RecordDialog title={`${t('per.reopenRequest')} · ${period.name}`} onClose={() => setPending(null)}>
                            <ReopenRequestPanel token={token} request={requests.get(period.id)!} onChange={(r) => void decided(period, r)} />
                          </RecordDialog>
                        )}
                      </Fragment>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </section>
        ))}
      </main>
    </div>
  );
}

function LockConfirmation({ period, blocker, busy, onLock, onCancel }: {
  period: Period;
  blocker: string | null;
  busy: boolean;
  onLock: () => void;
  onCancel: () => void;
}) {
  const { locale, t } = useLocale();
  if (blocker) {
    return (
      <div className="inline-form">
        <span>{blocker}</span>
        <button className="button secondary" type="button" onClick={onCancel}>{t('per.closeBox')}</button>
      </div>
    );
  }
  return (
    <div className="inline-form">
      <span>
        <strong>{t('per.lock.ask', { period: periodTitle(period, locale) })}</strong> {t('per.lock.explain')}
      </span>
      <button className="button danger" type="button" disabled={busy} onClick={onLock}>{t('per.lockPeriod')}</button>
      <button className="button secondary" type="button" onClick={onCancel}>{t('per.cancel')}</button>
    </div>
  );
}
