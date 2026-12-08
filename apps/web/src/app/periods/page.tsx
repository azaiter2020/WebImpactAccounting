'use client';

import { FormEvent, Fragment, useEffect, useState } from 'react';
import { ChecklistPanel } from '../../components/ChecklistPanel';
import { Sidebar } from '../../components/Sidebar';
import {
  ACTION_LABELS, STATE_LABELS, PeriodError, actionsFor, describePending, groupByYear, isOverdue, listPeriods, localToday,
  periodAction, periodLabel, unposted, type PendingJournals, type Period, type PeriodAction,
} from '../../lib/periods';

/** What the row under a period shows while an action needs more from the user. */
type Pending =
  | { periodId: string; kind: 'confirm-close'; journals: PendingJournals }
  | { periodId: string; kind: 'reopen' }
  | { periodId: string; kind: 'checklist' };

export default function PeriodsPage() {
  const entityId = process.env['NEXT_PUBLIC_ENTITY_ID'] || '';
  const token = process.env['NEXT_PUBLIC_API_TOKEN'] || '';
  const [periods, setPeriods] = useState<Period[] | null>(null);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [pending, setPending] = useState<Pending | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [highlight, setHighlight] = useState('');

  useEffect(() => {
    if (!entityId) return;
    let current = true;
    listPeriods(token, entityId).then(
      (loaded) => { if (current) setPeriods(loaded); },
      (e: unknown) => { if (current) setError(e instanceof Error ? e.message : 'Unable to load periods'); },
    );
    return () => { current = false; };
  }, [entityId, token]);

  // A link such as /periods#period-<id> (from a close reminder) points at one period.
  useEffect(() => {
    if (!periods) return;
    const target = globalThis.location.hash.replace(/^#/, '');
    if (!target) return;
    setHighlight(target);
    globalThis.document.getElementById(target)?.scrollIntoView({ block: 'center' });
  }, [periods]);

  async function run(period: Period, action: PeriodAction, options: { force?: boolean; reason?: string } = {}) {
    setError('');
    setMessage('');
    setBusy(period.id);
    try {
      const updated = await periodAction(token, period.id, action, options);
      setPeriods((list) => list?.map((p) => (p.id === updated.id ? updated : p)) ?? list);
      setPending(null);
      setMessage(`${periodLabel(updated)} ${updated.fiscalYear} is now ${STATE_LABELS[updated.state].toLowerCase()}.`);
    } catch (e) {
      if (e instanceof PeriodError && e.remainingSteps) {
        // The close checklist is not complete: show it with the reason.
        setPending({ periodId: period.id, kind: 'checklist' });
        setError(e.message);
      } else if (e instanceof PeriodError && e.pendingJournals) {
        // The server saw journals this page did not: ask again with its numbers.
        setPending({ periodId: period.id, kind: 'confirm-close', journals: e.pendingJournals });
      } else {
        setError(e instanceof Error ? e.message : 'Unable to update the period');
      }
    } finally {
      setBusy(null);
    }
  }

  function start(period: Period, action: PeriodAction) {
    setError('');
    setMessage('');
    if (action === 'reopen') {
      setPending({ periodId: period.id, kind: 'reopen' });
    } else if (action === 'close' && unposted(period.pendingJournals) > 0) {
      setPending({ periodId: period.id, kind: 'confirm-close', journals: period.pendingJournals });
    } else {
      void run(period, action);
    }
  }

  function reopen(period: Period, event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const reason = String(new FormData(event.currentTarget).get('reason') ?? '').trim();
    if (!reason) {
      setError('Give a reason for reopening the period.');
      return;
    }
    void run(period, 'reopen', { reason });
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
        <div className="topbar">
          <h1>Accounting periods</h1>
          <div className="topbar-actions">
            {overdue.length > 0 && <span className="status warning">{overdue.length} to close</span>}
            <a className="button secondary" href="/fiscal-years">Fiscal years</a>
          </div>
        </div>
        <section className="cards">
          <div className="card"><h2>Open for posting</h2><strong>{open.length}</strong></div>
          <div className="card"><h2>Ended, still open</h2><strong>{overdue.length}</strong></div>
          <div className="card"><h2>Unposted journals in open periods</h2><strong>{openUnposted}</strong></div>
        </section>

        {!entityId && <p className="error">Set NEXT_PUBLIC_ENTITY_ID to use this screen.</p>}
        {error && <p className="error" role="alert">{error}</p>}
        {message && <p className="success" role="status">{message}</p>}
        {entityId && periods && periods.length === 0 && (
          <section className="panel"><p className="empty">This entity has no periods yet. <a href="/fiscal-years">Create a fiscal year</a> to add them.</p></section>
        )}

        {groupByYear(all).map(({ year, periods: yearPeriods }) => (
          <section className="panel" key={year} id={`fiscal-year-${year}`}>
            <h2>Fiscal year {year}</h2>
            <div className="table-wrap">
              <table>
                <thead>
                  <tr><th>Period</th><th>Dates</th><th>State</th><th>Unposted journals</th><th aria-label="Actions" /></tr>
                </thead>
                <tbody>
                  {yearPeriods.map((period) => {
                    const rowId = `period-${period.id}`;
                    const late = isOverdue(period, today);
                    const waiting = pending?.periodId === period.id ? pending : null;
                    return (
                      <Fragment key={period.id}>
                        <tr id={rowId} className={highlight === rowId ? 'highlight' : undefined}>
                          <td><strong>{periodLabel(period)}</strong></td>
                          <td>{period.startDate} – {period.endDate}</td>
                          <td>
                            <span className={`state state-${period.state.toLowerCase()}`}>{STATE_LABELS[period.state]}</span>
                            {late && <span className="status warning">Ended</span>}
                            {period.state === 'OPEN' && period.reopenReason && (
                              <div className="note" title={period.reopenedAt ?? undefined}>Reopened: {period.reopenReason}</div>
                            )}
                          </td>
                          <td>{describePending(period.pendingJournals) || <span className="muted">None</span>}</td>
                          <td className="row-actions">
                            {period.state !== 'FUTURE' && (
                              <button type="button" className="button secondary"
                                aria-expanded={waiting?.kind === 'checklist'}
                                onClick={() => setPending(waiting?.kind === 'checklist' ? null : { periodId: period.id, kind: 'checklist' })}>
                                Checklist
                              </button>
                            )}
                            {actionsFor(period.state).map((action) => (
                              <button key={action} type="button" disabled={!token || busy === period.id}
                                className={action === 'close' ? 'button' : 'button secondary'}
                                onClick={() => start(period, action)}>
                                {ACTION_LABELS[action]}
                              </button>
                            ))}
                          </td>
                        </tr>
                        {waiting?.kind === 'confirm-close' && (
                          <tr className="inline-row">
                            <td colSpan={5}>
                              <div className="inline-form">
                                <span>
                                  <strong>{unposted(waiting.journals)} journal(s) are not posted</strong> ({describePending(waiting.journals)}).
                                  {' '}Once the period is closed they cannot be posted in it.
                                </span>
                                <button className="button danger" type="button" disabled={busy === period.id}
                                  onClick={() => void run(period, 'close', { force: true })}>Close anyway</button>
                                <button className="button secondary" type="button" onClick={() => setPending(null)}>Cancel</button>
                              </div>
                            </td>
                          </tr>
                        )}
                        {waiting?.kind === 'checklist' && (
                          <tr className="inline-row">
                            <td colSpan={5}><ChecklistPanel token={token} periodId={period.id} /></td>
                          </tr>
                        )}
                        {waiting?.kind === 'reopen' && (
                          <tr className="inline-row">
                            <td colSpan={5}>
                              <form className="inline-form" onSubmit={(event) => reopen(period, event)}>
                                <label htmlFor={`reason-${period.id}`}>Reason for reopening (this clears the close checklist)</label>
                                <input id={`reason-${period.id}`} name="reason" required maxLength={1000} autoFocus />
                                <button className="button" type="submit" disabled={busy === period.id}>Reopen</button>
                                <button className="button secondary" type="button" onClick={() => setPending(null)}>Cancel</button>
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
          </section>
        ))}
      </main>
    </div>
  );
}
