'use client';

import {
  ArrowDownRight, ArrowRight, ArrowUpRight, BookOpen, CalendarDays, CircleCheck, Clock, FilePlus2, Landmark, Layers, Scale, ChartColumn,
  TrendingUp, TriangleAlert, Wallet,
} from 'lucide-react';
import Link from 'next/link';
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { SessionNotice } from '../../components/SessionNotice';
import { useSession } from '../../components/SessionProvider';
import { Sidebar } from '../../components/Sidebar';
import { canOpen } from '../../lib/access';
import { describeStatus, listJournals, type JournalSummary } from '../../lib/journals';
import { balanceSheetDate, compactAmount, daysLeft, expenseBreakdown, greeting, profitMargin } from '../../lib/overview';
import { STATE_LABELS, listPeriods, localToday, periodLabel, unposted, type Period } from '../../lib/periods';
import { defaultPeriodId, fetchReport, money, type BalanceSheet, type CashFlow, type ProfitAndLoss, type ReportOptions } from '../../lib/reports';

type Load<T> = { data: T | null; error: string; loading: boolean };
const idle = <T,>(): Load<T> => ({ data: null, error: '', loading: false });
const message = (e: unknown, fallback: string) => (e instanceof Error ? e.message : fallback);

/** Loads `run()` whenever its inputs change; `run` null means nothing to load. */
function useLoad<T>(run: (() => Promise<T>) | null, deps: readonly unknown[]): Load<T> {
  const [state, setState] = useState<Load<T>>(idle);
  useEffect(() => {
    if (!run) { setState(idle()); return; }
    let current = true;
    setState({ data: null, error: '', loading: true });
    run().then(
      (data) => { if (current) setState({ data, error: '', loading: false }); },
      (e: unknown) => { if (current) setState({ data: null, error: message(e, 'Unable to load'), loading: false }); },
    );
    return () => { current = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
  return state;
}

const options = (periodId: string, extra: Partial<ReportOptions> = {}): ReportOptions => ({
  periodId, mode: 'PERIOD', date: '', fromDate: '', toDate: '', compareTo: '', includeZero: false, ...extra,
});

/** A KPI: label, the figure (exact amount on hover), and a line under it. */
function StatTile({ label, icon, value, exact, foot, loading, error }: {
  label: string; icon: ReactNode; value: string; exact?: string | undefined; foot?: ReactNode;
  loading?: boolean; error?: string;
}) {
  return (
    <div className="stat-tile">
      <div className="stat-label"><span className="stat-icon" aria-hidden="true">{icon}</span>{label}</div>
      {loading ? <div className="stat-value skeleton" aria-label="Loading">&nbsp;</div>
        : error ? <div className="stat-error"><TriangleAlert size={14} aria-hidden="true" /> {error}</div>
          : <div className="stat-value" title={exact}>{value}</div>}
      {!loading && !error && foot && <div className="stat-foot">{foot}</div>}
    </div>
  );
}

/** "+12.5% vs previous period", coloured by whether up is good. */
function Delta({ now, before, upIsGood = true }: { now: number; before: number | undefined; upIsGood?: boolean }) {
  if (before === undefined || Math.abs(before) < 0.005) return <span className="muted">No figures for the previous period</span>;
  const change = ((now - before) / Math.abs(before)) * 100;
  const good = change >= 0 === upIsGood;
  const Icon = change >= 0 ? ArrowUpRight : ArrowDownRight;
  return (
    <span className={good ? 'delta good' : 'delta bad'}>
      <Icon size={14} aria-hidden="true" />{change >= 0 ? '+' : ''}{change.toFixed(1)}% <span className="muted">vs previous period</span>
    </span>
  );
}

/**
 * The home screen: how the current period stands for the entity, the figures
 * people check first, and the journals waiting for someone.
 */
export default function OverviewPage() {
  const { ready, session, token, entityId, access } = useSession();
  const today = useMemo(() => localToday(new Date()), []);
  const [hour] = useState(() => new Date().getHours());
  const canReports = canOpen('/reports/profit-and-loss', access);
  const canJournals = canOpen('/journals', access);
  const signedIn = Boolean(token && entityId);

  const periods = useLoad(signedIn ? () => listPeriods(token, entityId) : null, [token, entityId]);
  const period: Period | null = useMemo(() => {
    const list = periods.data ?? [];
    const id = defaultPeriodId(list, today);
    return list.find((p) => p.id === id) ?? null;
  }, [periods.data, today]);
  const periodId = period?.id ?? '';

  // The P&L with the previous period beside it; without one (the first period) the API refuses, so ask again without.
  const pnl = useLoad<ProfitAndLoss>(signedIn && periodId && canReports ? async () => {
    try {
      return await fetchReport('profit-and-loss', token, entityId, options(periodId, { compareTo: 'PREVIOUS_PERIOD' }));
    } catch {
      return fetchReport('profit-and-loss', token, entityId, options(periodId));
    }
  } : null, [token, entityId, periodId, canReports]);
  const cash = useLoad<CashFlow>(signedIn && periodId && canReports
    ? () => fetchReport('cash-flow', token, entityId, options(periodId)) : null, [token, entityId, periodId, canReports]);
  const bsDate = period ? balanceSheetDate(period, today) : '';
  const bs = useLoad<BalanceSheet>(signedIn && bsDate && canReports
    ? () => fetchReport('balance-sheet', token, entityId, options('', { date: bsDate })) : null, [token, entityId, bsDate, canReports]);
  const submitted = useLoad(signedIn && canJournals ? () => listJournals(token, entityId, { status: 'SUBMITTED' }) : null, [token, entityId, canJournals]);
  const approved = useLoad(signedIn && canJournals ? () => listJournals(token, entityId, { status: 'APPROVED' }) : null, [token, entityId, canJournals]);

  const currency = pnl.data?.currency ?? cash.data?.currency ?? bs.data?.currency ?? '';
  const reportLoading = periods.loading || (Boolean(periodId) && canReports && (pnl.loading || cash.loading));
  const expenses = pnl.data ? expenseBreakdown(pnl.data) : [];
  const margin = pnl.data ? profitMargin(pnl.data) : null;
  const waiting = submitted.data?.journals ?? [];
  const toPost = approved.data?.journals.length ?? 0;
  const user = session?.user;

  return (
    <div className="shell">
      <Sidebar active="overview" />
      <main className="main overview">
        <div className="topbar">
          <div>
            <h1>{ready && user ? `${greeting(hour)}, ${user.firstName || 'there'}` : 'Overview'}</h1>
            <p className="subtitle">
              {session?.entityName ?? 'Your entity'}
              {period && <> · {periodLabel(period)} · {currency}</>}
            </p>
          </div>
          <div className="topbar-actions">
            {canJournals && <Link className="button" href="/journals"><FilePlus2 size={16} aria-hidden="true" /> Journals</Link>}
          </div>
        </div>
        <SessionNotice />

        {ready && signedIn && !periods.loading && periods.data && !period && (
          <div className="panel empty-state">
            <span className="empty-icon"><CalendarDays size={24} aria-hidden="true" /></span>
            <h3>No fiscal period yet</h3>
            <p>Create the fiscal year to see the entity&apos;s figures here.</p>
            <Link className="button" href="/fiscal-years">Set up fiscal years</Link>
          </div>
        )}

        {(period || periods.loading) && (
          <>
            {canReports && (
              <section className="kpi-row" aria-label="Key figures for the period">
                <StatTile label="Revenue" icon={<TrendingUp size={16} />} loading={reportLoading} error={pnl.error}
                  value={pnl.data ? `${compactAmount(pnl.data.revenue.total)} ${currency}` : ''} exact={pnl.data ? `${money(pnl.data.revenue.total)} ${currency}` : undefined}
                  foot={pnl.data && <Delta now={pnl.data.revenue.total} before={pnl.data.comparative?.revenue.total} />} />
                <StatTile label="Net profit" icon={<ChartColumn size={16} />} loading={reportLoading} error={pnl.error}
                  value={pnl.data ? `${compactAmount(pnl.data.netProfit)} ${currency}` : ''} exact={pnl.data ? `${money(pnl.data.netProfit)} ${currency}` : undefined}
                  foot={pnl.data && (margin === null ? <span className="muted">No revenue this period</span> : <span className="muted">{margin.toFixed(1)}% margin on revenue</span>)} />
                <StatTile label="Cash at period end" icon={<Landmark size={16} />} loading={reportLoading} error={cash.error}
                  value={cash.data ? `${compactAmount(cash.data.closingCash)} ${currency}` : ''} exact={cash.data ? `${money(cash.data.closingCash)} ${currency}` : undefined}
                  foot={cash.data && (
                    <span className={cash.data.netChange >= 0 ? 'delta good' : 'delta bad'}>
                      {cash.data.netChange >= 0 ? <ArrowUpRight size={14} aria-hidden="true" /> : <ArrowDownRight size={14} aria-hidden="true" />}
                      {cash.data.netChange >= 0 ? '+' : ''}{compactAmount(cash.data.netChange)} <span className="muted">net change in the period</span>
                    </span>
                  )} />
                {canJournals && (
                  <StatTile label="Awaiting approval" icon={<Clock size={16} />} loading={submitted.loading} error={submitted.error}
                    value={submitted.data ? `${waiting.length}${submitted.data.nextCursor ? '+' : ''}` : ''}
                    foot={<span className="muted">{toPost === 0 ? 'Nothing approved waiting to post' : `${toPost} approved, waiting to post`}</span>} />
                )}
              </section>
            )}

            <div className="overview-grid">
              {canReports && (
                <section className="panel" aria-labelledby="ov-expenses">
                  <div className="panel-head">
                    <h2 id="ov-expenses">Expenses by function</h2>
                    <Link href="/reports/profit-and-loss" className="panel-link">Profit and loss <ArrowRight size={14} aria-hidden="true" /></Link>
                  </div>
                  <p className="panel-sub">Share of the period&apos;s expenses on each P&amp;L line{pnl.data && <> · total {compactAmount(expenses.reduce((s, e) => s + Math.abs(e.amount), 0))} {currency}</>}</p>
                  {pnl.loading && <p className="muted">Loading…</p>}
                  {pnl.error && <p className="error">{pnl.error}</p>}
                  {pnl.data && expenses.length === 0 && <p className="muted">No expenses posted in this period.</p>}
                  {expenses.length > 0 && (
                    <ul className="meter-list">
                      {expenses.map((e) => (
                        <li key={e.key} title={`${e.label}: ${money(e.amount)} ${currency}`}>
                          <span className="meter-name">{e.label}</span>
                          <span className="meter-track" aria-hidden="true"><span className="meter-fill" style={{ width: `${Math.max(e.share * 100, 1)}%` }} /></span>
                          <span className="meter-figure">{compactAmount(e.amount)}</span>
                          <span className="meter-share">{e.share < 0.005 ? '<1' : (e.share * 100).toFixed(0)}%</span>
                        </li>
                      ))}
                    </ul>
                  )}
                </section>
              )}

              {period && (
                <section className="panel period-card" aria-labelledby="ov-period">
                  <div className="panel-head">
                    <h2 id="ov-period">Current period</h2>
                    <span className={`state state-${period.state.toLowerCase()}`}>{STATE_LABELS[period.state]}</span>
                  </div>
                  <p className="period-name">{period.name ?? `Period ${period.periodNumber}`} <span className="muted">FY{period.fiscalYear}</span></p>
                  <p className="muted">{period.startDate} – {period.endDate}</p>
                  {(() => {
                    const total = daysLeft(period.endDate, period.startDate);
                    const left = daysLeft(period.endDate, today);
                    const elapsed = total === 0 ? 1 : (total - left) / total;
                    return (
                      <div className="period-progress" title={`${Math.round(elapsed * 100)}% of the period has passed`}>
                        <span className="meter-track"><span className="meter-fill" style={{ width: `${Math.min(100, Math.max(0, elapsed * 100))}%` }} /></span>
                        <span className="muted">{left === 0 ? 'Period has ended' : `${left} day${left === 1 ? '' : 's'} left`}</span>
                      </div>
                    );
                  })()}
                  <ul className="fact-list">
                    <li><span>Unposted journals</span><strong>{unposted(period.pendingJournals)}</strong></li>
                    {bs.data && <li><span>Total assets</span><strong title={`${money(bs.data.assets.total)} ${currency}`}>{compactAmount(bs.data.assets.total)}</strong></li>}
                    {bs.data && <li><span>Liabilities and equity</span><strong title={`${money(bs.data.totalLiabilitiesAndEquity)} ${currency}`}>{compactAmount(bs.data.totalLiabilitiesAndEquity)}</strong></li>}
                    {bs.data && (
                      <li>
                        <span>Balance sheet</span>
                        {bs.data.balanced
                          ? <strong className="ok"><CircleCheck size={14} aria-hidden="true" /> Balanced</strong>
                          : <strong className="bad"><TriangleAlert size={14} aria-hidden="true" /> Off by {money(bs.data.difference)}</strong>}
                      </li>
                    )}
                  </ul>
                  <Link href="/periods" className="panel-link">Period close <ArrowRight size={14} aria-hidden="true" /></Link>
                </section>
              )}

              {canJournals && (
                <section className="panel wide" aria-labelledby="ov-queue">
                  <div className="panel-head">
                    <h2 id="ov-queue">Waiting for approval</h2>
                    <Link href="/journals" className="panel-link">All journals <ArrowRight size={14} aria-hidden="true" /></Link>
                  </div>
                  {submitted.loading && <p className="muted">Loading…</p>}
                  {submitted.error && <p className="error">{submitted.error}</p>}
                  {submitted.data && waiting.length === 0 && (
                    <p className="all-clear"><CircleCheck size={18} aria-hidden="true" /> Nothing is waiting for approval.</p>
                  )}
                  {waiting.length > 0 && (
                    <div className="table-wrap">
                      <table>
                        <thead><tr><th>Journal</th><th>Date</th><th>Description</th><th>Status</th><th className="number">Amount ({currency})</th></tr></thead>
                        <tbody>
                          {waiting.slice(0, 6).map((j: JournalSummary) => (
                            <tr key={j.id}>
                              <td><Link href={`/journals?id=${encodeURIComponent(j.id)}`}>{j.journalNumber}</Link></td>
                              <td>{j.accountingDate}</td>
                              <td>{j.description}</td>
                              <td><span className="status warning">{describeStatus(j.status)}</span></td>
                              <td className="number">{money(j.totalDebitFunc)}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                  {waiting.length > 6 && <p className="muted">And {waiting.length - 6} more.</p>}
                </section>
              )}

              <section className="panel shortcuts" aria-labelledby="ov-shortcuts">
                <h2 id="ov-shortcuts">Shortcuts</h2>
                <div className="shortcut-grid">
                  {[
                    ['/journals', 'Journals', BookOpen], ['/reports/trial-balance', 'Trial balance', Scale],
                    ['/reports/balance-sheet', 'Balance sheet', Layers], ['/reports/profit-and-loss', 'Profit and loss', ChartColumn],
                    ['/ar/receipts', 'Receipts', Wallet], ['/periods', 'Periods', CalendarDays],
                  ].filter(([href]) => canOpen(href as string, access)).map(([href, label, Icon]) => {
                    const I = Icon as typeof BookOpen;
                    return <Link key={href as string} href={href as string} className="shortcut"><I size={18} aria-hidden="true" />{label as string}</Link>;
                  })}
                </div>
              </section>
            </div>
          </>
        )}
      </main>
    </div>
  );
}
