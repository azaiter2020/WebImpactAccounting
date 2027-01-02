'use client';

import { errorText } from '../lib/api-error';
import { CalendarRange, ChevronDown, ChevronRight, Download, FileBarChart, Printer, TriangleAlert } from 'lucide-react';
import Link from 'next/link';
import { Fragment, useEffect, useMemo, useState } from 'react';
import { listAccounts } from '../lib/accounts';
import { isZeroAmount, subtractAmounts } from '../lib/amounts';
import { LINE_DIMENSIONS, describeTags, noDimensions } from '../lib/journals';
import { listPeriods, localToday } from '../lib/periods';
import { itemLabel, loadTagLists, sortItems, type TagLists } from '../lib/structure';
import {
  EQUITY_MOVEMENTS, NO_PERIOD_CODES, REPORTS, REPORT_KINDS, ReportError, compareChoices, csvFileName, defaultOptions, fetchAccountLines,
  compareLabel, fetchReport, isFlow, isLedger, money, narrowed, takesDimensions, movementLabel, componentLabel, sourceLabel, optionsProblem, percent, periodLabel, reportCsv, statementRows,
  type AccountLines, type ChangesInEquity, type GeneralLedger, type CompareTo, type PeriodChoice, type ReportData, type ReportKind, type ReportOptions,
  type StatementRow, type TrialBalance, type WindowMode, type KpiReport, formatKpi, kpiWorking,
} from '../lib/reports';
import { DraftInvoicesNote } from './DraftInvoicesNote';
import { SessionNotice } from './SessionNotice';
import { useSession } from './SessionProvider';
import { useLocale } from './LocaleProvider';
import { PageHeader } from './PageHeader';
import { Sidebar } from './Sidebar';
import { TabList } from './TabList';

const MODES: WindowMode[] = ['PERIOD', 'YEAR_TO_DATE', 'CUSTOM'];

/** One account's posted lines, under its trial balance row. */
function AccountDrillDown({ accountId, options, colSpan }: { accountId: string; options: ReportOptions; colSpan: number }) {
  const { token, entityId } = useSession();
  const { locale, t } = useLocale();
  const [data, setData] = useState<AccountLines | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    let current = true;
    fetchAccountLines(token, entityId, accountId, options).then(
      (loaded) => { if (current) setData(loaded); },
      (e: unknown) => { if (current) setError(errorText(e, t, t('fail.loadTheAccountLines'))); },
    );
    return () => { current = false; };
  }, [token, entityId, accountId, options, t]);

  async function more() {
    if (!data) return;
    try {
      const next = await fetchAccountLines(token, entityId, accountId, options, data.lines.length);
      setData({ ...next, lines: [...data.lines, ...next.lines] });
    } catch (e) {
      setError(errorText(e, t, t('fail.loadMoreLines')));
    }
  }

  return (
    <tr className="inline-row drill-row">
      <td colSpan={colSpan}>
        {error && <p className="error" role="alert">{error}</p>}
        {!data && !error && <p className="muted">{t('rep.loadingLines')}</p>}
        {data && (
          <div className="drill">
            <div className="drill-head">
              <strong>{data.account.accountCode} · {locale === 'ar' ? data.account.accountNameAr || data.account.accountNameEn : data.account.accountNameEn}</strong>
              <span className="muted">{data.fromDate} – {data.toDate} · {t('rep.postedLines', { count: data.pagination.total })}</span>
            </div>
            {data.lines.length === 0 ? <p className="muted">{t('rep.noLines')}</p> : (
              <table className="drill-table">
                <thead>
                  <tr><th>{t('rep.date')}</th><th>{t('rep.journal')}</th><th>{t('rep.description')}</th><th className="number">{t('rep.debit')}</th><th className="number">{t('rep.credit')}</th><th className="number">{t('rep.balance')}</th></tr>
                </thead>
                <tbody>
                  <tr className="drill-opening"><td colSpan={5}>{t('rep.openingBalance')}</td><td className="number">{money(subtractAmounts(data.opening.debit, data.opening.credit))}</td></tr>
                  {data.lines.map((l) => (
                    <tr key={`${l.journalId}-${l.lineNumber}`}>
                      <td>{l.accountingDate}</td>
                      <td><Link href={`/journals?id=${encodeURIComponent(l.journalId)}`}>{l.journalNumber}</Link>{l.source !== 'MANUAL' && <span className="tag">{sourceLabel(l.source, locale)}</span>}</td>
                      <td>{l.description ?? l.journalDescription ?? ''}</td>
                      <td className="number">{isZeroAmount(l.debit) ? '' : money(l.debit)}</td>
                      <td className="number">{isZeroAmount(l.credit) ? '' : money(l.credit)}</td>
                      <td className="number">{money(l.runningBalance)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
            {data.pagination.hasMore && <button type="button" className="link-button" onClick={() => void more()}>{t('rep.moreLines')}</button>}
          </div>
        )}
      </td>
    </tr>
  );
}

function TrialBalanceTable({ data, options, partial }: { data: TrialBalance; options: ReportOptions; partial: boolean }) {
  const [open, setOpen] = useState<string | null>(null);
  // In Arabic, each account's Arabic name (the chart keeps both).
  const { locale, t: tr } = useLocale();
  const t = data.totals;
  const balanced = isZeroAmount(subtractAmounts(t.totalClosingDebit, t.totalClosingCredit));
  if (data.accounts.length === 0) return <p className="empty">{tr('rep.noBalances')}</p>;
  return (
    <>
      {!balanced && !partial && <p className="error"><TriangleAlert size={16} aria-hidden="true" /> {tr('rep.tbOut', { amount: money(subtractAmounts(t.totalClosingDebit, t.totalClosingCredit)) })}</p>}
      <div className="table-wrap">
        <table className="report-table tb-table">
          <thead>
            <tr className="group-head">
              <th colSpan={2} />
              <th colSpan={2} className="center">{tr('rep.opening')}</th>
              <th colSpan={2} className="center">{tr('rep.movements')}</th>
              <th colSpan={2} className="center">{tr('rep.closing')}</th>
            </tr>
            <tr>
              <th>{tr('rep.code')}</th><th>{tr('rep.account')}</th>
              <th className="number">{tr('rep.debit')}</th><th className="number">{tr('rep.credit')}</th>
              <th className="number">{tr('rep.debit')}</th><th className="number">{tr('rep.credit')}</th>
              <th className="number">{tr('rep.debit')}</th><th className="number">{tr('rep.credit')}</th>
            </tr>
          </thead>
          <tbody>
            {data.accounts.map((a) => {
              const expanded = open === a.accountId;
              return (
                <Fragment key={a.accountId}>
                  <tr className={`clickable${expanded ? ' selected' : ''}`} onClick={() => setOpen(expanded ? null : a.accountId)}>
                    <td>
                      <button type="button" className="drill-toggle" aria-expanded={expanded} aria-label={tr(expanded ? 'rep.hideLines' : 'rep.showLines', { code: a.accountCode })}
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
              <th colSpan={2}>{tr('rep.total')} {balanced && <span className="status">{tr('rep.balanced')}</span>}</th>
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

/** Every account's posted lines in the window, each running on from its opening balance. */
function GeneralLedgerTable({ data }: { data: GeneralLedger }) {
  const { locale, t } = useLocale();
  if (data.accounts.length === 0) return <p className="empty">{t('rep.noLedger')}</p>;
  const net = (p: { debit: string; credit: string }) => money(subtractAmounts(p.debit, p.credit));
  return (
    <>
      <p className="muted gl-summary">{t('rep.glSummary', { accounts: data.accounts.length, count: data.lineCount })}</p>
      <div className="table-wrap">
        <table className="report-table gl-table">
          <thead>
            <tr><th>{t('rep.date')}</th><th>{t('rep.journal')}</th><th>{t('rep.description')}</th><th className="number">{t('rep.debit')}</th><th className="number">{t('rep.credit')}</th><th className="number">{t('rep.balance')}</th></tr>
          </thead>
          {data.accounts.map((a) => (
            <tbody key={a.accountId} className="gl-account">
              <tr className="gl-account-head">
                <th colSpan={6} scope="rowgroup"><span className="account-code">{a.accountCode}</span> {locale === 'ar' ? a.accountNameAr || a.accountNameEn : a.accountNameEn}</th>
              </tr>
              <tr className="drill-opening"><td>{data.fromDate}</td><td colSpan={4}>{t('rep.openingBalance')}</td><td className="number">{net(a.opening)}</td></tr>
              {a.lines.map((l) => (
                <tr key={`${l.journalId}-${l.lineNumber}`}>
                  <td>{l.accountingDate}</td>
                  <td><Link href={`/journals?id=${encodeURIComponent(l.journalId)}`}>{l.journalNumber}</Link>{l.source !== 'MANUAL' && <span className="tag">{sourceLabel(l.source, locale)}</span>}</td>
                  <td>{l.description ?? l.journalDescription ?? ''}</td>
                  <td className="number">{isZeroAmount(l.debit) ? '' : money(l.debit)}</td>
                  <td className="number">{isZeroAmount(l.credit) ? '' : money(l.credit)}</td>
                  <td className="number">{money(l.runningBalance)}</td>
                </tr>
              ))}
              <tr className="gl-account-foot">
                <td>{data.toDate}</td><td colSpan={2}>{t('rep.closingBalance')}</td>
                <td className="number">{money(a.period.debit)}</td><td className="number">{money(a.period.credit)}</td>
                <td className="number strong">{net(a.closing)}</td>
              </tr>
            </tbody>
          ))}
          <tfoot>
            <tr>
              <th colSpan={3}>{t('rep.periodTotal')}</th>
              <th className="number">{money(data.totals.period.debit)}</th><th className="number">{money(data.totals.period.credit)}</th><th />
            </tr>
          </tfoot>
        </table>
      </div>
    </>
  );
}

function StatementTable({ rows, comparisonLabel }: { rows: StatementRow[]; comparisonLabel: string | null }) {
  const { t } = useLocale();
  const compared = comparisonLabel !== null;
  return (
    <div className="table-wrap">
      <table className="report-table statement-table">
        <thead>
          <tr>
            <th />
            <th className="number">{t('rep.amount')}</th>
            {compared && <><th className="number">{comparisonLabel}</th><th className="number">{t('rep.change')}</th><th className="number">%</th></>}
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

function KpiTable({ data }: { data: KpiReport }) {
  const { locale, t } = useLocale();
  return (
    <>
      <div className="table-wrap">
        <table className="report-table kpi-table">
          <thead>
            <tr><th>{t('kpi.ratio')}</th><th className="number">{t('kpi.value')}</th><th className="number">{t('kpi.working')}</th></tr>
          </thead>
          <tbody>
            {data.kpis.map((k) => (
              <tr key={k.code}>
                <td><strong>{t(`kpi.${k.code}`)}</strong><div className="muted kpi-formula">{t(`kpi.${k.code}.formula`)}</div></td>
                <td className={`number strong${k.value === null ? ' muted' : ''}`}><bdi>{formatKpi(k, locale)}</bdi></td>
                <td className="number muted-number"><bdi>{kpiWorking(k, data.inputs)}</bdi></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {data.unclassified.length > 0 && (
        <p className="note"><TriangleAlert size={14} aria-hidden="true" /> {t('kpi.unclassified')} <bdi>{data.unclassified.join(', ')}</bdi>{' '}<Link href="/accounts">{t('kpi.classify')}</Link></p>
      )}
    </>
  );
}

function EquityTable({ data }: { data: ChangesInEquity }) {
  const { locale, t } = useLocale();
  return (
    <div className="table-wrap">
      <table className="report-table equity-table">
        <thead>
          <tr>
            <th />
            {data.components.map((c) => <th key={c.accountId ?? c.name} className="number">{c.accountCode && <span className="account-code">{c.accountCode}</span>}{componentLabel(c, locale)}</th>)}
            <th className="number">{t('rep.totalEquity')}</th>
          </tr>
        </thead>
        <tbody>
          {EQUITY_MOVEMENTS.map(([key]) => (
            <tr key={key} className={key === 'opening' || key === 'closing' ? 'row-total' : key === 'comprehensiveIncome' ? 'row-subtotal' : 'row-line'}>
              <td>{movementLabel(key, locale)}</td>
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
  const { token, entityId, session, access } = useSession();
  const { locale, t } = useLocale();
  const [tagLists, setTagLists] = useState<TagLists | null>(null);
  const [periods, setPeriods] = useState<PeriodChoice[] | null>(null);
  const [options, setOptions] = useState<ReportOptions | null>(null);
  const [data, setData] = useState<ReportData[ReportKind] | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<ReportError | Error | null>(null);
  const info = REPORTS[kind];
  // In Arabic, statement lines show each account's Arabic name (by code, from the chart; the report itself stays as the API gives it).
  const [arabicNames, setArabicNames] = useState<Map<string, string> | null>(null);
  // The general ledger's account range is chosen from the chart.
  const [chart, setChart] = useState<{ code: string; nameEn: string; nameAr: string }[] | null>(null);
  useEffect(() => {
    if (kind !== 'general-ledger' || !token || !entityId) return;
    let current = true;
    listAccounts(token, entityId).then(
      (accounts) => { if (current) setChart([...accounts].sort((a, b) => a.code.localeCompare(b.code))); },
      () => { if (current) setChart([]); },
    );
    return () => { current = false; };
  }, [kind, token, entityId]);
  useEffect(() => {
    if (locale !== 'ar' || !token || !entityId || arabicNames) return;
    let current = true;
    listAccounts(token, entityId).then(
      (accounts) => { if (current) setArabicNames(new Map(accounts.filter((a) => a.nameAr).map((a) => [a.code, a.nameAr]))); },
      () => { /* Then the English names stay. */ },
    );
    return () => { current = false; };
  }, [locale, token, entityId, arabicNames]);

  // The branches and dimensions a report can be narrowed to.
  useEffect(() => {
    if (!takesDimensions(kind) || !token || !entityId) return;
    let current = true;
    loadTagLists(token, entityId, access).then((lists) => { if (current) setTagLists(lists); }, () => { if (current) setTagLists({}); });
    return () => { current = false; };
  }, [kind, token, entityId, access]);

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
      (e: unknown) => { if (current) { setData(null); setError(e instanceof Error ? e : new Error('Unable to run the report')); setLoading(false); } },
    );
    return () => { current = false; };
  }, [kind, options, problem, token, entityId]);

  const set = <K extends keyof ReportOptions>(key: K, value: ReportOptions[K]) => setOptions((o) => (o ? { ...o, [key]: value } : o));
  const rows = useMemo(
    () => (data && (kind === 'balance-sheet' || kind === 'profit-and-loss' || kind === 'cash-flow') ? statementRows(kind, data as never, locale).map((r) => (locale === 'ar' && r.code && arabicNames?.get(r.code) ? { ...r, label: arabicNames.get(r.code)! } : r)) : null),
    [data, kind, locale, arabicNames],
  );
  const comparisonLabel = data && 'comparative' in data && data.comparative && options?.compareTo ? compareLabel(options.compareTo as Exclude<CompareTo, ''>, locale) : null;
  const dates = data ? ('fromDate' in data && kind !== 'balance-sheet' ? `${data.fromDate} – ${data.toDate}` : t('rep.at', { date: 'reportDate' in data ? data.reportDate : '' })) : '';
  const noPeriods = periods !== null && periods.length === 0;
  const partial = takesDimensions(kind) && options !== null && narrowed(options);
  const narrowedTo = partial && options ? describeTags(options.dimensions ?? {}, tagLists, locale, (k) => t(`jr.dim.${k}`)) : '';
  const tagKinds = takesDimensions(kind) ? LINE_DIMENSIONS.filter(({ kind: k }) => (tagLists?.[k]?.length ?? 0) > 0) : [];

  function exportCsv() {
    if (!data) return;
    const blob = new globalThis.Blob([String.fromCharCode(0xfeff), reportCsv(kind, data, locale, narrowedTo)], { type: 'text/csv;charset=utf-8' });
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
          subtitle={<>{session?.entityName ?? t('rep.legalEntity')}{data ? ` · ${dates} · ${data.currency}` : ''}{narrowedTo ? ` · ${narrowedTo}` : ''}</>}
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
          <section className="panel report-options no-print" aria-label={t('rep.options')}>
            {isFlow(kind) && (
              <TabList className="tabs" aria-label={t('rep.window')}>
                {MODES.map((mode) => (
                  <button key={mode} type="button" role="tab" aria-selected={options.mode === mode} className={`tab${options.mode === mode ? ' active' : ''}`} onClick={() => set('mode', mode)}>{t(`rep.mode.${mode}`)}</button>
                ))}
              </TabList>
            )}
            {kind !== 'balance-sheet' && !(isFlow(kind) && options.mode === 'CUSTOM') && (
              <div className="field">
                <label htmlFor="rp-period">{isFlow(kind) && options.mode === 'YEAR_TO_DATE' ? t('rep.upToEndOf') : t('rep.fiscalPeriod')}</label>
                <select id="rp-period" value={options.periodId} onChange={(e) => set('periodId', e.target.value)} disabled={!periods?.length}>
                  {!periods?.length && <option value="">{t('rep.noPeriods')}</option>}
                  {periods?.map((p) => <option key={p.id} value={p.id}>{periodLabel(p, locale)}</option>)}
                </select>
              </div>
            )}
            {isLedger(kind) && (
              <div className="field">
                <label htmlFor="rp-date">{t('rep.upTo')}</label>
                <input id="rp-date" type="date" value={options.date} onChange={(e) => set('date', e.target.value)} />
              </div>
            )}
            {kind === 'general-ledger' && (['fromAccount', 'toAccount'] as const).map((key) => (
              <div className="field" key={key}>
                <label htmlFor={`rp-${key}`}>{t(key === 'fromAccount' ? 'rep.fromAccount' : 'rep.toAccount')}</label>
                <select id={`rp-${key}`} value={options[key] ?? ''} onChange={(e) => set(key, e.target.value)} disabled={!chart?.length}>
                  <option value="">{t(key === 'fromAccount' ? 'rep.firstAccount' : 'rep.lastAccount')}</option>
                  {chart?.map((a) => <option key={a.code} value={a.code}>{a.code} · {locale === 'ar' ? a.nameAr || a.nameEn : a.nameEn}</option>)}
                </select>
              </div>
            ))}
            {kind === 'balance-sheet' && (
              <div className="field">
                <label htmlFor="rp-asof">{t('rep.asOf')}</label>
                <input id="rp-asof" type="date" required value={options.date} onChange={(e) => set('date', e.target.value)} />
              </div>
            )}
            {isFlow(kind) && options.mode === 'CUSTOM' && (
              <>
                <div className="field">
                  <label htmlFor="rp-from">{t('rep.from')}</label>
                  <input id="rp-from" type="date" value={options.fromDate} onChange={(e) => set('fromDate', e.target.value)} />
                </div>
                <div className="field">
                  <label htmlFor="rp-to">{t('rep.to')}</label>
                  <input id="rp-to" type="date" value={options.toDate} onChange={(e) => set('toDate', e.target.value)} />
                </div>
              </>
            )}
            {compareChoices(kind).length > 0 && (
              <div className="field">
                <label htmlFor="rp-compare">{t('rep.compareWith')}</label>
                <select id="rp-compare" value={options.compareTo} onChange={(e) => set('compareTo', e.target.value as CompareTo)}>
                  <option value="">{t('rep.noComparison')}</option>
                  {compareChoices(kind).map((c) => <option key={c} value={c}>{compareLabel(c, locale)}</option>)}
                </select>
              </div>
            )}
            {options && tagKinds.map(({ kind: k, field }) => (
              <div className="field" key={field}>
                <label htmlFor={`rp-${field}`}>{t(`jr.dim.${k}`)}</label>
                <select id={`rp-${field}`} value={options.dimensions?.[field] ?? ''}
                  onChange={(e) => set('dimensions', { ...(options.dimensions ?? noDimensions()), [field]: e.target.value })}>
                  <option value="">{t('rep.dimAll')}</option>
                  {sortItems(tagLists?.[k] ?? []).map((i) => (
                    <option key={i.id} value={i.id}>{itemLabel(i, locale)}{i.isActive ? '' : ` (${t('jr.dim.retired')})`}</option>
                  ))}
                </select>
              </div>
            ))}
            {kind === 'trial-balance' && (
              <label className="check-label"><input type="checkbox" checked={options.includeZero} onChange={(e) => set('includeZero', e.target.checked)} /> {t('rep.showZero')}</label>
            )}
          </section>
        )}

        <section className="panel report-body">
          {!options && entityId && <p className="empty">{t('rep.loading')}</p>}
          {problem && !(noPeriods && kind !== 'balance-sheet') && <p className="empty">{t(problem)}</p>}
          {(noPeriods && kind !== 'balance-sheet' && !(isFlow(kind) && options?.mode === 'CUSTOM')) || (error instanceof ReportError && (error.code ? NO_PERIOD_CODES.has(error.code) : /fiscal period/i.test(error.message))) ? (
            <div className="empty-state">
              <span className="empty-icon"><CalendarRange size={26} aria-hidden="true" /></span>
              <h3>{t('rep.noPeriodTitle')}</h3>
              <p>{isFlow(kind) ? t('rep.noPeriodTextFlow') : t('rep.noPeriodText')}</p>
              <Link className="button" href="/fiscal-years">{t('rep.setUpYears')}</Link>
            </div>
          ) : error ? (
            <p className="error" role="alert">{errorText(error, t, error.message)}</p>
          ) : null}
          {loading && !data && <p className="empty">{t('rep.running')}</p>}

          {data && !error && (
            <div className={loading ? 'report-stale' : undefined}>
              {kind === 'balance-sheet' && 'balanced' in data && !data.balanced && (
                <p className="error"><TriangleAlert size={16} aria-hidden="true" /> {t('rep.bsOut', { amount: money((data as { difference: string }).difference) })}</p>
              )}
              {kind === 'cash-flow' && 'balanced' in data && !data.balanced && (
                <p className="warning-text"><TriangleAlert size={16} aria-hidden="true" /> {t('rep.cashOut', { amount: money((data as { difference: string }).difference) })}</p>
              )}
              {partial && <p className="note"><FileBarChart size={14} aria-hidden="true" /> {t(isLedger(kind) ? 'rep.narrowedTb' : 'rep.narrowedPl', { tags: narrowedTo })}</p>}
              {isLedger(kind) && 'toDate' in data && <DraftInvoicesNote to={data.toDate} />}
              {kind === 'trial-balance' && options && <TrialBalanceTable data={data as TrialBalance} options={options} partial={partial} />}
              {kind === 'general-ledger' && <GeneralLedgerTable data={data as GeneralLedger} />}
              {rows && <StatementTable rows={rows} comparisonLabel={comparisonLabel} />}
              {kind === 'kpis' && <KpiTable data={data as KpiReport} />}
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
                <p className="note"><FileBarChart size={14} aria-hidden="true" /> {t('rep.nothingPosted')}</p>
              )}
            </div>
          )}
        </section>
      </main>
    </div>
  );
}
