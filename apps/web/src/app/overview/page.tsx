'use client';

import { errorText } from '../../lib/api-error';
import {
  ArrowDownRight, ArrowRight, ArrowUpRight, BookOpen, CalendarDays, CircleCheck, Clock, FilePlus2, Landmark, Layers, Scale, ChartColumn,
  TrendingUp, TriangleAlert, Wallet,
} from 'lucide-react';
import Link from 'next/link';
import { useEffect, useMemo, useState } from 'react';
import { useLocale } from '../../components/LocaleProvider';
import { SessionNotice } from '../../components/SessionNotice';
import { useSession } from '../../components/SessionProvider';
import { usePageTitle } from '../../components/PageTitle';
import { Sidebar } from '../../components/Sidebar';
import { StatTile } from '../../components/StatTile';
import { can, canOpen } from '../../lib/access';
import type { MessageKey, Translate } from '../../lib/i18n';
import { listJournals, type JournalSummary } from '../../lib/journals';
import { screenLabel } from '../../lib/navigation';
import { balanceSheetDate, calendarEnded, compactAmount, daysLeft, expenseBreakdown, partOfDay, profitMargin } from '../../lib/overview';
import { listPeriods, localToday, periodLabel, unposted, type Period } from '../../lib/periods';
import { defaultPeriodId, fetchReport, money, type BalanceSheet, type CashFlow, type ProfitAndLoss, type ReportOptions } from '../../lib/reports';
import { formatAmount, isNegativeAmount } from '../../lib/amounts';

type Load<T> = { data: T | null; error: string; loading: boolean };
const idle = <T,>(): Load<T> => ({ data: null, error: '', loading: false });

/** Loads `run()` whenever its inputs change; `run` null means nothing to load. */
function useLoad<T>(run: (() => Promise<T>) | null, deps: readonly unknown[]): Load<T> {
  const [state, setState] = useState<Load<T>>(idle);
  const { t } = useLocale();
  useEffect(() => {
    if (!run) { setState(idle()); return; }
    let current = true;
    setState({ data: null, error: '', loading: true });
    run().then(
      (data) => { if (current) setState({ data, error: '', loading: false }); },
      (e: unknown) => { if (current) setState({ data: null, error: errorText(e, t, t('fail.load')), loading: false }); },
    );
    return () => { current = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
  return state;
}

const options = (periodId: string, extra: Partial<ReportOptions> = {}): ReportOptions => ({
  periodId, mode: 'PERIOD', date: '', fromDate: '', toDate: '', compareTo: '', includeZero: false, ...extra,
});

const EXPENSE_KEYS: Record<string, MessageKey> = {
  costOfSales: 'overview.costOfSales', administrativeExpenses: 'overview.administrative', distributionCosts: 'overview.distribution',
  otherExpenses: 'overview.otherExpenses', unclassifiedExpenses: 'overview.unclassified', financeCosts: 'overview.financeCosts', incomeTax: 'overview.incomeTax',
};

/** "+12.5% vs previous period", coloured by whether up is good. */
function Delta({ now: nowAmount, before: beforeAmount, upIsGood = true, t }: { now: string; before: string | undefined; upIsGood?: boolean; t: Translate }) {
  // A percentage change: approximate is fine.
  const now = Number(nowAmount);
  const before = beforeAmount === undefined ? undefined : Number(beforeAmount);
  if (before === undefined || Math.abs(before) < 0.005) return <span className="muted">{t('overview.noPrevious')}</span>;
  const change = ((now - before) / Math.abs(before)) * 100;
  const good = change >= 0 === upIsGood;
  const Icon = change >= 0 ? ArrowUpRight : ArrowDownRight;
  return (
    <span className={good ? 'delta good' : 'delta bad'}>
      <Icon size={14} aria-hidden="true" />{change >= 0 ? '+' : ''}{change.toFixed(1)}% <span className="muted">{t('overview.vsPrevious')}</span>
    </span>
  );
}

/**
 * The home screen: how the current period stands for the entity, the figures
 * people check first, and the journals waiting for someone.
 */
export default function OverviewPage() {
  const { ready, session, token, entityId, access } = useSession();
  const { locale, t } = useLocale();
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
  const ended = useMemo(() => calendarEnded(periods.data ?? [], today), [periods.data, today]);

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
  usePageTitle(t('overview.title'));

  return (
    <div className="shell">
      <Sidebar active="overview" />
      <main className="main overview">
        <div className="topbar">
          <div>
            <h1>{ready && user ? t(`overview.${partOfDay(hour)}`, { name: user.firstName || t('overview.there') }) : t('overview.title')}</h1>
            <p className="subtitle">
              {session?.entityName ?? t('overview.yourEntity')}
              {period && <> · {periodLabel(period, locale)}{currency && <> · {currency}</>}</>}
            </p>
          </div>
          <div className="topbar-actions">
            {canJournals && <Link className="button" href="/journals"><FilePlus2 size={16} aria-hidden="true" /> {t('overview.journals')}</Link>}
          </div>
        </div>
        <SessionNotice />

        {ended && (
          <p className="warning-text" role="status">
            {t('overview.calendarEnded', { date: ended })}{' '}
            {can(access, 'manageCalendar') ? <Link href="/fiscal-years">{t('overview.addNextYear')}</Link> : t('overview.askNextYear')}
          </p>
        )}

        {ready && signedIn && !periods.loading && periods.data && !period && (
          <div className="panel empty-state">
            <span className="empty-icon"><CalendarDays size={24} aria-hidden="true" /></span>
            <h3>{t('overview.noPeriod')}</h3>
            <p>{t('overview.noPeriodText')}</p>
            <Link className="button" href="/fiscal-years">{t('overview.setUpYears')}</Link>
          </div>
        )}

        {(period || periods.loading) && (
          <>
            {canReports && (
              <section className="kpi-row" aria-label={t('overview.keyFigures')}>
                <StatTile label={t('overview.revenue')} icon={<TrendingUp size={16} />} loading={reportLoading} error={pnl.error}
                  value={pnl.data ? `${compactAmount(pnl.data.revenue.total)} ${currency}` : ''} exact={pnl.data ? `${money(pnl.data.revenue.total)} ${currency}` : undefined}
                  foot={pnl.data && <Delta now={pnl.data.revenue.total} before={pnl.data.comparative?.revenue.total} t={t} />} />
                <StatTile label={t('overview.netProfit')} icon={<ChartColumn size={16} />} loading={reportLoading} error={pnl.error}
                  value={pnl.data ? `${compactAmount(pnl.data.netProfit)} ${currency}` : ''} exact={pnl.data ? `${money(pnl.data.netProfit)} ${currency}` : undefined}
                  foot={pnl.data && (margin === null ? <span className="muted">{t('overview.noRevenue')}</span> : <span className="muted">{t('overview.margin', { value: margin.toFixed(1) })}</span>)} />
                <StatTile label={t('overview.cash')} icon={<Landmark size={16} />} loading={reportLoading} error={cash.error}
                  value={cash.data ? `${compactAmount(cash.data.closingCash)} ${currency}` : ''} exact={cash.data ? `${money(cash.data.closingCash)} ${currency}` : undefined}
                  foot={cash.data && (
                    <span className={!isNegativeAmount(cash.data.netChange) ? 'delta good' : 'delta bad'}>
                      {!isNegativeAmount(cash.data.netChange) ? <ArrowUpRight size={14} aria-hidden="true" /> : <ArrowDownRight size={14} aria-hidden="true" />}
                      {!isNegativeAmount(cash.data.netChange) ? '+' : ''}{compactAmount(cash.data.netChange)} <span className="muted">{t('overview.netChange')}</span>
                    </span>
                  )} />
                {canJournals && (
                  <StatTile label={t('overview.awaiting')} icon={<Clock size={16} />} loading={submitted.loading} error={submitted.error}
                    value={submitted.data ? `${waiting.length}${submitted.data.nextCursor ? '+' : ''}` : ''}
                    foot={<Link href="/approvals">{toPost === 0 ? t('overview.openInbox') : t('overview.toPost', { count: toPost })}</Link>} />
                )}
              </section>
            )}

            <div className="overview-grid">
              {canReports && (
                <section className="panel" aria-labelledby="ov-expenses">
                  <div className="panel-head">
                    <h2 id="ov-expenses">{t('overview.expensesTitle')}</h2>
                    <Link href="/reports/profit-and-loss" className="panel-link">{screenLabel('profit-and-loss', 'Profit and loss', locale)} <ArrowRight size={14} aria-hidden="true" className="flip-rtl" /></Link>
                  </div>
                  <p className="panel-sub">{t('overview.expensesSub')}{pnl.data && <> · {t('overview.total')} {compactAmount(expenses.reduce((s, e) => s + Math.abs(e.amount), 0))} {currency}</>}</p>
                  {pnl.loading && <p className="muted">{t('overview.loading')}</p>}
                  {pnl.error && <p className="error" role="alert">{pnl.error}</p>}
                  {pnl.data && expenses.length === 0 && <p className="muted">{t('overview.noExpenses')}</p>}
                  {expenses.length > 0 && (
                    <ul className="meter-list">
                      {expenses.map((e) => (
                        <li key={e.key} title={`${EXPENSE_KEYS[e.key] ? t(EXPENSE_KEYS[e.key]!) : e.label}: ${money(e.amount)} ${currency}`}>
                          <span className="meter-name">{EXPENSE_KEYS[e.key] ? t(EXPENSE_KEYS[e.key]!) : e.label}</span>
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
                    <h2 id="ov-period">{t(ended ? 'overview.latestPeriod' : 'overview.currentPeriod')}</h2>
                    <span className={`state state-${period.state.toLowerCase()}`}>{t(`state.${period.state}`)}</span>
                  </div>
                  <p className="period-name">{periodLabel(period, locale)} <span className="muted">FY{period.fiscalYear}</span></p>
                  <p className="muted">{period.startDate} – {period.endDate}</p>
                  {(() => {
                    const total = daysLeft(period.endDate, period.startDate);
                    const left = daysLeft(period.endDate, today);
                    const elapsed = total === 0 ? 1 : (total - left) / total;
                    return (
                      <div className="period-progress" title={t('overview.passed', { value: Math.round(elapsed * 100) })}>
                        <span className="meter-track"><span className="meter-fill" style={{ width: `${Math.min(100, Math.max(0, elapsed * 100))}%` }} /></span>
                        <span className="muted">{left === 0 ? t('overview.periodEnded') : left === 1 ? t('overview.dayLeft') : t('overview.daysLeft', { count: left })}</span>
                      </div>
                    );
                  })()}
                  <ul className="fact-list">
                    <li><span>{t('overview.unposted')}</span><strong>{unposted(period.pendingJournals)}</strong></li>
                    {bs.data && <li><span>{t('overview.totalAssets')}</span><strong title={`${money(bs.data.assets.total)} ${currency}`}>{compactAmount(bs.data.assets.total)}</strong></li>}
                    {bs.data && <li><span>{t('overview.liabilitiesEquity')}</span><strong title={`${money(bs.data.totalLiabilitiesAndEquity)} ${currency}`}>{compactAmount(bs.data.totalLiabilitiesAndEquity)}</strong></li>}
                    {bs.data && (
                      <li>
                        <span>{t('overview.balanceSheet')}</span>
                        {bs.data.balanced
                          ? <strong className="ok"><CircleCheck size={14} aria-hidden="true" /> {t('overview.balanced')}</strong>
                          : <strong className="bad"><TriangleAlert size={14} aria-hidden="true" /> {t('overview.offBy', { amount: money(bs.data.difference) })}</strong>}
                      </li>
                    )}
                  </ul>
                  <Link href="/periods" className="panel-link">{t('overview.periodClose')} <ArrowRight size={14} aria-hidden="true" className="flip-rtl" /></Link>
                </section>
              )}

              {canJournals && (
                <section className="panel wide" aria-labelledby="ov-queue">
                  <div className="panel-head">
                    <h2 id="ov-queue">{t('overview.waiting')}</h2>
                    <Link href="/journals" className="panel-link">{t('overview.allJournals')} <ArrowRight size={14} aria-hidden="true" className="flip-rtl" /></Link>
                  </div>
                  {submitted.loading && <p className="muted">{t('overview.loading')}</p>}
                  {submitted.error && <p className="error" role="alert">{submitted.error}</p>}
                  {submitted.data && waiting.length === 0 && (
                    <p className="all-clear"><CircleCheck size={18} aria-hidden="true" /> {t('overview.nothingWaiting')}</p>
                  )}
                  {waiting.length > 0 && (
                    <div className="table-wrap">
                      <table>
                        <thead><tr><th>{t('overview.colJournal')}</th><th>{t('overview.colDate')}</th><th>{t('overview.colDescription')}</th><th>{t('overview.colStatus')}</th><th className="number">{t('overview.colAmount', { currency })}</th></tr></thead>
                        <tbody>
                          {waiting.slice(0, 6).map((j: JournalSummary) => (
                            <tr key={j.id}>
                              <td><Link href={`/journals?id=${encodeURIComponent(j.id)}`}>{j.journalNumber}</Link></td>
                              <td>{j.accountingDate}</td>
                              <td>{j.description}</td>
                              <td><span className="status warning">{t('overview.waitingStatus')}</span></td>
                              <td className="number">{formatAmount(j.totalDebitFunc)}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                  {waiting.length > 6 && <p className="muted">{t('overview.andMore', { count: waiting.length - 6 })}</p>}
                </section>
              )}

              <section className="panel shortcuts" aria-labelledby="ov-shortcuts">
                <h2 id="ov-shortcuts">{t('overview.shortcuts')}</h2>
                <div className="shortcut-grid">
                  {([
                    ['/journals', 'journals', 'Journals', BookOpen], ['/reports/trial-balance', 'trial-balance', 'Trial balance', Scale],
                    ['/reports/balance-sheet', 'balance-sheet', 'Balance sheet', Layers], ['/reports/profit-and-loss', 'profit-and-loss', 'Profit and loss', ChartColumn],
                    ['/ar/receipts', 'ar-receipts', 'Receipts', Wallet], ['/periods', 'periods', 'Periods', CalendarDays],
                  ] as const).filter(([href]) => canOpen(href, access)).map(([href, key, label, Icon]) => (
                    <Link key={href} href={href} className="shortcut"><Icon size={18} aria-hidden="true" />{screenLabel(key, label, locale)}</Link>
                  ))}
                </div>
              </section>
            </div>
          </>
        )}
      </main>
    </div>
  );
}
