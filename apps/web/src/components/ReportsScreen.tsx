'use client';

import { CalendarRange, ChevronDown, ChevronRight, Download, FileBarChart, Printer, TriangleAlert } from 'lucide-react';
import Link from 'next/link';
import { Fragment, useEffect, useMemo, useState } from 'react';
import { listPeriods, localToday } from '../lib/periods';
import {
  COMPARE_LABELS, EQUITY_MOVEMENTS, REPORTS, REPORT_KINDS, ReportError, compareChoices, csvFileName, defaultOptions, fetchAccountLines,
  fetchReport, isFlow, money, sourceLabel, optionsProblem, percent, periodLabel, reportCsv, statementRows,
  type AccountLines, type ChangesInEquity, type CompareTo, type PeriodChoice, type ReportData, type ReportKind, type ReportOptions,
  type StatementRow, type TrialBalance, type WindowMode,
} from '../lib/reports';
import { SessionNotice } from './SessionNotice';
import { useSession } from './SessionProvider';
import { useLocale } from './LocaleProvider';
import { PageHeader } from './PageHeader';
import { Sidebar } from './Sidebar';

const message = (e: unknown, fallback: string) => (e instanceof Error ? e.message : fallback);
const MODES: [WindowMode, string][] = [['PERIOD', 'Period'], ['YEAR_TO_DATE', 'Year to date'], ['CUSTOM', 'Custom range']];

/** One account's posted lines, under its trial balance row. */
function AccountDrillDown({ accountId, options, colSpan }: { accountId: string; options: ReportOptions; colSpan: number }) {
  const { token, entityId } = useSession();
  const [data, setData] = useState<AccountLines | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    let current = true;
    fetchAccountLines(token, entityId, accountId, options).then(
      (loaded) => { if (current) setData(loaded); },
      (e: unknown) => { if (current) setError(message(e, 'Unable to load the account lines')); },
    );
    return () => { current = false; };
  }, [token, entityId, accountId, options]);

  async function more() {
    if (!data) return;
    try {
      const next = await fetchAccountLines(token, entityId, accountId, options, data.lines.length);
      setData({ ...next, lines: [...data.lines, ...next.lines] });
    } catch (e) {
      setError(message(e, 'Unable to load more lines'));
    }
  }

  return (
    <tr className="inline-row drill-row">
      <td colSpan={colSpan}>
        {error && <p className="error">{error}</p>}
        {!data && !error && <p className="muted">Loading lines…</p>}
        {data && (
          <div className="drill">
            <div className="drill-head">
              <strong>{data.account.accountCode} · {data.account.accountNameEn}</strong>
              <span className="muted">{data.fromDate} – {data.toDate} · {data.pagination.total} posted line{data.pagination.total === 1 ? '' : 's'}</span>
            </div>
            {data.lines.length === 0 ? <p className="muted">No posted lines in this window.</p> : (
              <table className="drill-table">
                <thead>
                  <tr><th>Date</th><th>Journal</th><th>Description</th><th className="number">Debit</th><th className="number">Credit</th><th className="number">Balance</th></tr>
                </thead>
                <tbody>
                  <tr className="drill-opening"><td colSpan={5}>Opening balance</td><td className="number">{money(data.opening.debit - data.opening.credit)}</td></tr>
                  {data.lines.map((l) => (
                    <tr key={`${l.journalId}-${l.lineNumber}`}>
                      <td>{l.accountingDate}</td>
                      <td><Link href={`/journals?id=${encodeURIComponent(l.journalId)}`}>{l.journalNumber}</Link>{l.source !== 'MANUAL' && <span className="tag">{sourceLabel(l.source)}</span>}</td>
                      <td>{l.description ?? l.journalDescription ?? ''}</td>
                      <td className="number">{l.debit ? money(l.debit) : ''}</td>
                      <td className="number">{l.credit ? money(l.credit) : ''}</td>
                      <td className="number">{money(l.runningBalance)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
            {data.pagination.hasMore && <button type="button" className="link-button" onClick={() => void more()}>Show more lines</button>}
          </div>
        )}
      </td>
    </tr>
  );
}

function TrialBalanceTable({ data, options }: { data: TrialBalance; options: ReportOptions }) {
  const [open, setOpen] = useState<string | null>(null);
  // In Arabic, each account's Arabic name (the chart keeps both).
  const { locale } = useLocale();
  const t = data.totals;
  const balanced = Math.abs(t.totalClosingDebit - t.totalClosingCredit) < 0.005;
  if (data.accounts.length === 0) return <p className="empty">No account has a balance or movement in this window.</p>;
  return (
    <>
      {!balanced && <p className="error"><TriangleAlert size={16} aria-hidden="true" /> Debits and credits differ by {money(t.totalClosingDebit - t.totalClosingCredit)}.</p>}
      <div className="table-wrap">
        <table className="report-table tb-table">
          <thead>
            <tr className="group-head">
              <th colSpan={2} />
              <th colSpan={2} className="center">Opening</th>
              <th colSpan={2} className="center">Movements</th>
              <th colSpan={2} className="center">Closing</th>
            </tr>
            <tr>
              <th>Code</th><th>Account</th>
              <th className="number">Debit</th><th className="number">Credit</th>
              <th className="number">Debit</th><th className="number">Credit</th>
              <th className="number">Debit</th><th className="number">Credit</th>
            </tr>
          </thead>
          <tbody>
            {data.accounts.map((a) => {
              const expanded = open === a.accountId;
              return (
                <Fragment key={a.accountId}>
                  <tr className={`clickable${expanded ? ' selected' : ''}`} onClick={() => setOpen(expanded ? null : a.accountId)}>
                    <td>
                      <button type="button" className="drill-toggle" aria-expanded={expanded} aria-label={`${expanded ? 'Hide' : 'Show'} the lines of ${a.accountCode}`}
                        onClick={(e) => { e.stopPropagation(); setOpen(expanded ? null : a.accountId); }}>
                        {expanded ? <ChevronDown size={15} aria-hidden="true" /> : <ChevronRight size={15} aria-hidden="true" />}
                      </button>
                      <span className="account-code">{a.accountCode}</span>
                    </td>
                    <td>{locale === 'ar' ? a.accountNameAr || a.accountNameEn : a.accountNameEn}</td>
                    <td className="number">{a.openingDebit ? money(a.openingDebit) : ''}</td>
                    <td className="number">{a.openingCredit ? money(a.openingCredit) : ''}</td>
                    <td className="number">{a.periodDebit ? money(a.periodDebit) : ''}</td>
                    <td className="number">{a.periodCredit ? money(a.periodCredit) : ''}</td>
                    <td className="number strong">{a.closingDebit ? money(a.closingDebit) : ''}</td>
                    <td className="number strong">{a.closingCredit ? money(a.closingCredit) : ''}</td>
                  </tr>
                  {expanded && <AccountDrillDown accountId={a.accountId} options={options} colSpan={8} />}
                </Fragment>
              );
            })}
          </tbody>
          <tfoot>
            <tr>
              <th colSpan={2}>Total {balanced && <span className="status">Balanced</span>}</th>
              <th className="number">{money(t.totalOpeningDebit)}</th><th className="number">{money(t.totalOpeningCredit)}</th>
              <th className="number">{money(t.totalPeriodDebit)}</th><th className="number">{money(t.totalPeriodCredit)}</th>
              <th className="number">{money(t.totalClosingDebit)}</th><th className="number">{money(t.totalClosingCredit)}</th>
            </tr>
          </tfoot>
        </table>
      </div>
    </>
  );
}

function StatementTable({ rows, comparisonLabel }: { rows: StatementRow[]; comparisonLabel: string | null }) {
  const compared = comparisonLabel !== null;
  return (
    <div className="table-wrap">
      <table className="report-table statement-table">
        <thead>
          <tr>
            <th />
            <th className="number">Amount</th>
            {compared && <><th className="number">{comparisonLabel}</th><th className="number">Change</th><th className="number">%</th></>}
          </tr>
        </thead>
        <tbody>
          {rows.map((r, i) => {
            const v = r.variance;
            const tone = v?.favourable === true ? 'good' : v?.favourable === false ? 'bad' : '';
            return (
              <tr key={`${r.kind}-${r.label}-${i}`} className={`row-${r.kind}`}>
                <td>{r.code && <span className="account-code">{r.code}</span>}{r.label}</td>
                <td className="number">{money(r.amount)}</td>
                {compared && (
                  <>
                    <td className="number muted-number">{money(r.comparative)}</td>
                    <td className={`number variance ${tone}`}>{v ? money(v.amount) : ''}</td>
                    <td className={`number variance ${tone}`}>{v && r.kind !== 'section' && r.kind !== 'heading' ? percent(v.percent) : ''}</td>
                  </>
                )}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function EquityTable({ data }: { data: ChangesInEquity }) {
  return (
    <div className="table-wrap">
      <table className="report-table equity-table">
        <thead>
          <tr>
            <th />
            {data.components.map((c) => <th key={c.accountId ?? c.name} className="number">{c.accountCode && <span className="account-code">{c.accountCode}</span>}{c.name}</th>)}
            <th className="number">Total equity</th>
          </tr>
        </thead>
        <tbody>
          {EQUITY_MOVEMENTS.map(([key, label]) => (
            <tr key={key} className={key === 'opening' || key === 'closing' ? 'row-total' : key === 'comprehensiveIncome' ? 'row-subtotal' : 'row-line'}>
              <td>{label}</td>
              {data.components.map((c) => <td key={c.accountId ?? c.name} className="number">{money(c[key])}</td>)}
              <td className="number strong">{money(data.total[key])}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/**
 * A financial report: its options (period, window, comparison), the report itself,
 * and export. The five report pages are this screen with a different `kind`.
 */
export function ReportsScreen({ kind }: { kind: ReportKind }) {
  const { token, entityId, session } = useSession();
  const { t } = useLocale();
  const [periods, setPeriods] = useState<PeriodChoice[] | null>(null);
  const [options, setOptions] = useState<ReportOptions | null>(null);
  const [data, setData] = useState<ReportData[ReportKind] | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<ReportError | Error | null>(null);
  const info = REPORTS[kind];

  useEffect(() => {
    if (!token || !entityId) return;
    let current = true;
    listPeriods(token, entityId).then(
      (loaded) => {
        if (!current) return;
        const choices = [...loaded].sort((a, b) => a.startDate.localeCompare(b.startDate));
        setPeriods(choices);
        setOptions(defaultOptions(kind, choices, localToday(new Date())));
      },
      () => { if (current) { setPeriods([]); setOptions(defaultOptions(kind, [], localToday(new Date()))); } },
    );
    return () => { current = false; };
  }, [token, entityId, kind]);

  const problem = options ? optionsProblem(kind, options) : null;
  useEffect(() => {
    if (!options || problem || !token || !entityId) return;
    let current = true;
    setLoading(true);
    setError(null);
    fetchReport(kind, token, entityId, options).then(
      (loaded) => { if (current) { setData(loaded); setLoading(false); } },
      (e: unknown) => { if (current) { setData(null); setError(e instanceof Error ? e : new Error(message(e, 'Unable to run the report'))); setLoading(false); } },
    );
    return () => { current = false; };
  }, [kind, options, problem, token, entityId]);

  const set = <K extends keyof ReportOptions>(key: K, value: ReportOptions[K]) => setOptions((o) => (o ? { ...o, [key]: value } : o));
  const rows = useMemo(
    () => (data && (kind === 'balance-sheet' || kind === 'profit-and-loss' || kind === 'cash-flow') ? statementRows(kind, data as never) : null),
    [data, kind],
  );
  const comparisonLabel = data && 'comparative' in data && data.comparative && options?.compareTo ? COMPARE_LABELS[options.compareTo as Exclude<CompareTo, ''>] : null;
  const dates = data ? ('fromDate' in data && kind !== 'balance-sheet' ? `${data.fromDate} – ${data.toDate}` : `At ${'reportDate' in data ? data.reportDate : ''}`) : '';
  const noPeriods = periods !== null && periods.length === 0;

  function exportCsv() {
    if (!data) return;
    const blob = new globalThis.Blob([String.fromCharCode(0xfeff), reportCsv(kind, data)], { type: 'text/csv;charset=utf-8' });
    const url = globalThis.URL.createObjectURL(blob);
    const link = globalThis.document.createElement('a');
    link.href = url;
    link.download = csvFileName(kind, data as { fromDate?: string; toDate?: string; reportDate?: string });
    link.click();
    globalThis.URL.revokeObjectURL(url);
  }

  return (
    <div className="shell">
      <Sidebar active={kind} />
      <main className="main report-main">
        <PageHeader screen={kind} title={info.title}
          subtitle={<>{session?.entityName ?? 'Legal entity'}{data ? ` · ${dates} · ${data.currency}` : ` · ${info.blurb}`}</>}
          actionsClassName="no-print"
          actions={<>
            <button type="button" className="button secondary" disabled={!data} onClick={exportCsv}><Download size={16} aria-hidden="true" /> {t('report.exportCsv')}</button>
            <button type="button" className="button secondary" disabled={!data} onClick={() => globalThis.print()}><Printer size={16} aria-hidden="true" /> {t('report.print')}</button>
          </>} />

        <nav className="report-tabs no-print" aria-label={t('report.tabs')}>
          {REPORT_KINDS.map((k) => (
            <Link key={k} href={`/reports/${k}`} className={k === kind ? 'active' : undefined} aria-current={k === kind ? 'page' : undefined}>{t(`report.${k}`)}</Link>
          ))}
        </nav>

        <SessionNotice />

        {options && (
          <section className="panel report-options no-print" aria-label="Report options">
            {isFlow(kind) && (
              <div className="tabs" role="tablist" aria-label="Window">
                {MODES.map(([mode, label]) => (
                  <button key={mode} type="button" role="tab" aria-selected={options.mode === mode} className={`tab${options.mode === mode ? ' active' : ''}`} onClick={() => set('mode', mode)}>{label}</button>
                ))}
              </div>
            )}
            {kind !== 'balance-sheet' && !(isFlow(kind) && options.mode === 'CUSTOM') && (
              <div className="field">
                <label htmlFor="rp-period">{isFlow(kind) && options.mode === 'YEAR_TO_DATE' ? 'Up to the end of' : 'Fiscal period'}</label>
                <select id="rp-period" value={options.periodId} onChange={(e) => set('periodId', e.target.value)} disabled={!periods?.length}>
                  {!periods?.length && <option value="">No fiscal periods</option>}
                  {periods?.map((p) => <option key={p.id} value={p.id}>{periodLabel(p)}</option>)}
                </select>
              </div>
            )}
            {kind === 'trial-balance' && (
              <div className="field">
                <label htmlFor="rp-date">Up to (optional)</label>
                <input id="rp-date" type="date" value={options.date} onChange={(e) => set('date', e.target.value)} />
              </div>
            )}
            {kind === 'balance-sheet' && (
              <div className="field">
                <label htmlFor="rp-asof">As of</label>
                <input id="rp-asof" type="date" required value={options.date} onChange={(e) => set('date', e.target.value)} />
              </div>
            )}
            {isFlow(kind) && options.mode === 'CUSTOM' && (
              <>
                <div className="field">
                  <label htmlFor="rp-from">From</label>
                  <input id="rp-from" type="date" value={options.fromDate} onChange={(e) => set('fromDate', e.target.value)} />
                </div>
                <div className="field">
                  <label htmlFor="rp-to">To</label>
                  <input id="rp-to" type="date" value={options.toDate} onChange={(e) => set('toDate', e.target.value)} />
                </div>
              </>
            )}
            {compareChoices(kind).length > 0 && (
              <div className="field">
                <label htmlFor="rp-compare">Compare with</label>
                <select id="rp-compare" value={options.compareTo} onChange={(e) => set('compareTo', e.target.value as CompareTo)}>
                  <option value="">No comparison</option>
                  {compareChoices(kind).map((c) => <option key={c} value={c}>{COMPARE_LABELS[c]}</option>)}
                </select>
              </div>
            )}
            {kind === 'trial-balance' && (
              <label className="check-label"><input type="checkbox" checked={options.includeZero} onChange={(e) => set('includeZero', e.target.checked)} /> Show accounts with no balance</label>
            )}
          </section>
        )}

        <section className="panel report-body">
          {!options && entityId && <p className="empty">Loading…</p>}
          {problem && !(noPeriods && kind !== 'balance-sheet') && <p className="empty">{problem}</p>}
          {(noPeriods && kind !== 'balance-sheet' && !(isFlow(kind) && options?.mode === 'CUSTOM')) || (error instanceof ReportError && /fiscal period/i.test(error.message)) ? (
            <div className="empty-state">
              <span className="empty-icon"><CalendarRange size={26} aria-hidden="true" /></span>
              <h3>No fiscal period to report on</h3>
              <p>The {info.title.toLowerCase()} runs over fiscal periods. Create the entity&apos;s fiscal year first{isFlow(kind) ? ', or choose a custom range' : ''}.</p>
              <Link className="button" href="/fiscal-years">Set up fiscal years</Link>
            </div>
          ) : error ? (
            <p className="error" role="alert">{error.message}</p>
          ) : null}
          {loading && !data && <p className="empty">Running the report…</p>}

          {data && !error && (
            <div className={loading ? 'report-stale' : undefined}>
              {kind === 'balance-sheet' && 'balanced' in data && !data.balanced && (
                <p className="error"><TriangleAlert size={16} aria-hidden="true" /> The balance sheet is out by {money((data as { difference: number }).difference)}.</p>
              )}
              {kind === 'cash-flow' && 'balanced' in data && !data.balanced && (
                <p className="warning-text"><TriangleAlert size={16} aria-hidden="true" /> The movements explain the cash balance up to {money((data as { difference: number }).difference)}: some accounts may lack a cash flow classification.</p>
              )}
              {kind === 'trial-balance' && options && <TrialBalanceTable data={data as TrialBalance} options={options} />}
              {rows && <StatementTable rows={rows} comparisonLabel={comparisonLabel} />}
              {kind === 'changes-in-equity' && (
                <>
                  <EquityTable data={data as ChangesInEquity} />
                  {(data as ChangesInEquity).comparative && (
                    <>
                      <h2 className="comparative-head">{comparisonLabel}: {(data as ChangesInEquity).comparative!.fromDate} – {(data as ChangesInEquity).comparative!.toDate}</h2>
                      <EquityTable data={(data as ChangesInEquity).comparative!} />
                    </>
                  )}
                </>
              )}
              {rows && rows.every((r) => !r.amount && !r.comparative) && (
                <p className="note"><FileBarChart size={14} aria-hidden="true" /> Nothing has been posted in this window yet.</p>
              )}
            </div>
          )}
        </section>
      </main>
    </div>
  );
}
