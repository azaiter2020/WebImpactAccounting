/**
 * Financial reports of a legal entity (API: /api/v1/entities/:entityId/reports/...):
 * the trial balance with drill-down, and the four IFRS statements. Amounts are in the
 * entity's functional currency. This module builds the queries and turns each report
 * into rows the screens render and export.
 */
import { formatAmount } from './amounts';

export const REPORTS = {
  'trial-balance': { title: 'Trial balance', blurb: 'Opening balances, movements and closing balances of every account.' },
  'balance-sheet': { title: 'Balance sheet', blurb: 'Assets, liabilities and equity at a date.' },
  'profit-and-loss': { title: 'Profit and loss', blurb: 'Income and expenses by function, down to total comprehensive income.' },
  'cash-flow': { title: 'Cash flow', blurb: 'Where cash came from and went, by the indirect method.' },
  'changes-in-equity': { title: 'Changes in equity', blurb: 'Each equity component from opening to closing.' },
} as const;
export type ReportKind = keyof typeof REPORTS;
export const REPORT_KINDS = Object.keys(REPORTS) as ReportKind[];

/** The flow statements cover a window of dates; the balance sheet and trial balance a point (or period). */
export const isFlow = (kind: ReportKind) => kind === 'profit-and-loss' || kind === 'cash-flow' || kind === 'changes-in-equity';

export type WindowMode = 'PERIOD' | 'YEAR_TO_DATE' | 'CUSTOM';
export type CompareTo = '' | 'PREVIOUS_PERIOD' | 'PREVIOUS_YEAR' | 'PREVIOUS_YEAR_END';

export const COMPARE_LABELS: Record<Exclude<CompareTo, ''>, string> = {
  PREVIOUS_PERIOD: 'Previous period',
  PREVIOUS_YEAR: 'Same time last year',
  PREVIOUS_YEAR_END: 'Previous year end',
};

/** The comparisons a report takes (the trial balance takes none). */
export function compareChoices(kind: ReportKind): Exclude<CompareTo, ''>[] {
  if (kind === 'trial-balance') return [];
  if (kind === 'balance-sheet') return ['PREVIOUS_YEAR_END', 'PREVIOUS_YEAR', 'PREVIOUS_PERIOD'];
  return ['PREVIOUS_PERIOD', 'PREVIOUS_YEAR'];
}

export type ReportOptions = {
  /** Fiscal period, '' for none. */
  periodId: string;
  /** Flow statements: the period, the fiscal year to the period's end, or a custom range. */
  mode: WindowMode;
  /** Trial balance: up to this date inside the period; balance sheet: the date. '' for none. */
  date: string;
  fromDate: string;
  toDate: string;
  compareTo: CompareTo;
  /** Trial balance: list accounts with nothing on them too. */
  includeZero: boolean;
};

export type PeriodChoice = { id: string; startDate: string; endDate: string; name: string | null; periodNumber: number; fiscalYear: number };

/** The period covering today, else the latest that has started, else the first. '' with no periods. */
export function defaultPeriodId(periods: PeriodChoice[], today: string): string {
  const covering = periods.find((p) => p.startDate <= today && today <= p.endDate);
  if (covering) return covering.id;
  const started = periods.filter((p) => p.startDate <= today).sort((a, b) => b.startDate.localeCompare(a.startDate));
  return (started[0] ?? [...periods].sort((a, b) => a.startDate.localeCompare(b.startDate))[0])?.id ?? '';
}

export function periodLabel(p: PeriodChoice): string {
  return `${p.name ?? `Period ${p.periodNumber}`} · FY${p.fiscalYear} (${p.startDate} – ${p.endDate})`;
}

export function defaultOptions(kind: ReportKind, periods: PeriodChoice[], today: string): ReportOptions {
  return {
    periodId: defaultPeriodId(periods, today),
    mode: 'PERIOD',
    date: kind === 'balance-sheet' ? today : '',
    fromDate: '',
    toDate: '',
    compareTo: '',
    includeZero: false,
  };
}

/** What stops the report from being asked for, or null. */
export function optionsProblem(kind: ReportKind, o: ReportOptions): string | null {
  if (kind === 'balance-sheet') return o.date ? null : 'Choose the balance sheet date.';
  if (isFlow(kind) && o.mode === 'CUSTOM') {
    if (!o.fromDate || !o.toDate) return 'Choose both dates of the range.';
    if (o.fromDate > o.toDate) return 'The range starts after it ends.';
    return null;
  }
  return o.periodId ? null : 'Choose a fiscal period.';
}

/** The query string the report's route takes for these options. */
export function reportQuery(kind: ReportKind, o: ReportOptions): string {
  const q = new globalThis.URLSearchParams();
  if (kind === 'trial-balance') {
    if (o.periodId) q.set('periodId', o.periodId);
    if (o.date) q.set('accountingDate', o.date);
    if (o.includeZero) q.set('includeZeroBalances', 'true');
    return q.toString();
  }
  if (kind === 'balance-sheet') {
    q.set('accountingDate', o.date);
  } else if (o.mode === 'CUSTOM') {
    q.set('fromDate', o.fromDate);
    q.set('toDate', o.toDate);
  } else {
    if (o.periodId) q.set('periodId', o.periodId);
    if (o.mode === 'YEAR_TO_DATE') q.set('yearToDate', 'true');
  }
  if (o.compareTo && (compareChoices(kind) as string[]).includes(o.compareTo)) q.set('compareTo', o.compareTo);
  return q.toString();
}

// ── Report shapes (as the API returns them) ─────────────────────────────

export type Variance = { amount: number; percent: number | null; favourable?: boolean | null };
type Compared = { comparativeAmount?: number; variance?: number; variancePercent?: number | null; varianceFavourable?: boolean | null };
type Line = { accountId?: string; accountCode: string; accountName: string; amount: number } & Compared;
type Section = { accounts: Line[]; total: number };
type Classified = { current: Section; nonCurrent: Section; unclassified: Section; total: number };
type WithComparison<T> = T & { comparative?: T; variance?: Record<string, Variance> };

export type TrialBalanceAccount = {
  accountId: string; accountCode: string; accountNameEn: string; accountNameAr: string; accountType: string;
  openingDebit: number; openingCredit: number; periodDebit: number; periodCredit: number; closingDebit: number; closingCredit: number;
};
export type TrialBalance = {
  reportDate: string; fromDate: string; toDate: string; currency: string;
  accounts: TrialBalanceAccount[];
  totals: {
    totalOpeningDebit: number; totalOpeningCredit: number; totalPeriodDebit: number; totalPeriodCredit: number;
    totalClosingDebit: number; totalClosingCredit: number;
  };
};

export type BalanceSheet = WithComparison<{
  reportDate: string; currency: string;
  assets: Classified; liabilities: Classified;
  equity: { accounts: Line[]; currentEarnings: number; total: number };
  totalLiabilitiesAndEquity: number; difference: number; balanced: boolean;
}>;

export type ProfitAndLoss = WithComparison<{
  fromDate: string; toDate: string; currency: string;
  revenue: Section; costOfSales: Section; grossProfit: number; otherIncome: Section; distributionCosts: Section;
  administrativeExpenses: Section; otherExpenses: Section; unclassifiedExpenses: Section; operatingProfit: number;
  financeIncome: Section; financeCosts: Section; profitBeforeTax: number; incomeTax: Section; netProfit: number;
  otherComprehensiveIncome: { notReclassified: Section; mayBeReclassified: Section; total: number };
  totalComprehensiveIncome: number;
}>;

export type CashFlow = WithComparison<{
  fromDate: string; toDate: string; currency: string; method: 'INDIRECT';
  operating: { netProfit: number; reclassified: Line[]; changes: Line[]; total: number };
  investing: Section; financing: Section; unclassified: Section;
  netChange: number; openingCash: number; closingCash: number; difference: number; balanced: boolean;
}>;

export const EQUITY_MOVEMENTS = [
  ['opening', 'Opening balance'],
  ['profit', 'Profit for the period'],
  ['otherComprehensiveIncome', 'Other comprehensive income'],
  ['comprehensiveIncome', 'Total comprehensive income'],
  ['contributions', 'Contributions by owners'],
  ['distributions', 'Distributions to owners'],
  ['transfers', 'Transfers between components'],
  ['closing', 'Closing balance'],
] as const;
export type EquityMovement = (typeof EQUITY_MOVEMENTS)[number][0];
type Movements = Record<EquityMovement, number>;
export type ChangesInEquity = WithComparison<{
  fromDate: string; toDate: string; currency: string;
  components: (Movements & { accountId: string | null; accountCode: string | null; name: string })[];
  total: Movements;
}>;

export type ReportData = {
  'trial-balance': TrialBalance;
  'balance-sheet': BalanceSheet;
  'profit-and-loss': ProfitAndLoss;
  'cash-flow': CashFlow;
  'changes-in-equity': ChangesInEquity;
};

// ── Rows for the statements ─────────────────────────────────────────────

export type RowKind = 'section' | 'heading' | 'line' | 'subtotal' | 'total' | 'grand';
export type StatementRow = {
  kind: RowKind;
  label: string;
  code?: string;
  accountId?: string;
  amount?: number;
  comparative?: number;
  variance?: Variance;
};

const at = (value: unknown, path: string): unknown =>
  path.split('.').reduce<unknown>((v, key) => (v && typeof v === 'object' ? (v as Record<string, unknown>)[key] : undefined), value);

function rowsBuilder(data: WithComparison<object>) {
  const rows: StatementRow[] = [];
  const compared = Boolean(data.comparative);
  const lineRow = (l: Line): StatementRow => ({
    kind: 'line', label: l.accountName, code: l.accountCode, amount: l.amount,
    ...(l.accountId ? { accountId: l.accountId } : {}),
    ...(compared ? {
      comparative: l.comparativeAmount ?? 0,
      variance: { amount: l.variance ?? l.amount - (l.comparativeAmount ?? 0), percent: l.variancePercent ?? null, ...(l.varianceFavourable === undefined ? {} : { favourable: l.varianceFavourable }) },
    } : {}),
  });
  /** A row for the number at `path` (a total or subtotal), with its comparison. */
  const valueRow = (kind: RowKind, label: string, path: string): StatementRow => {
    const amount = Number(at(data, path) ?? 0);
    const variance = data.variance?.[path];
    return {
      kind, label, amount,
      ...(compared ? { comparative: Number(at(data.comparative, path) ?? 0), variance: variance ?? { amount: amount - Number(at(data.comparative, path) ?? 0), percent: null } } : {}),
    };
  };
  return { rows, lineRow, valueRow };
}

export function balanceSheetRows(data: BalanceSheet): StatementRow[] {
  const { rows, lineRow, valueRow } = rowsBuilder(data);
  const classified = (key: 'assets' | 'liabilities', title: string, noun: string) => {
    rows.push({ kind: 'section', label: title });
    const groups = [['current', `Current ${noun}`], ['nonCurrent', `Non-current ${noun}`], ['unclassified', `Unclassified ${noun}`]] as const;
    for (const [group, label] of groups) {
      const section = data[key][group];
      if (group === 'unclassified' && section.accounts.length === 0 && section.total === 0) continue;
      rows.push({ kind: 'heading', label });
      rows.push(...section.accounts.map(lineRow));
      rows.push(valueRow('subtotal', `Total ${label.toLowerCase()}`, `${key}.${group}.total`));
    }
    rows.push(valueRow('total', `Total ${noun}`, `${key}.total`));
  };
  classified('assets', 'Assets', 'assets');
  classified('liabilities', 'Liabilities', 'liabilities');
  rows.push({ kind: 'section', label: 'Equity' });
  rows.push(...data.equity.accounts.map(lineRow));
  rows.push(valueRow('line', 'Earnings not yet closed to equity', 'equity.currentEarnings'));
  rows.push(valueRow('total', 'Total equity', 'equity.total'));
  rows.push(valueRow('grand', 'Total liabilities and equity', 'totalLiabilitiesAndEquity'));
  return rows;
}

export function profitAndLossRows(data: ProfitAndLoss): StatementRow[] {
  const { rows, lineRow, valueRow } = rowsBuilder(data);
  const section = (key: string, label: string, always = false) => {
    const s = at(data, key) as Section;
    if (!always && s.accounts.length === 0 && s.total === 0) return;
    rows.push({ kind: 'heading', label });
    rows.push(...s.accounts.map(lineRow));
    rows.push(valueRow('subtotal', `Total ${label.toLowerCase()}`, `${key}.total`));
  };
  section('revenue', 'Revenue', true);
  section('costOfSales', 'Cost of sales', true);
  rows.push(valueRow('total', 'Gross profit', 'grossProfit'));
  section('otherIncome', 'Other income');
  section('distributionCosts', 'Distribution costs');
  section('administrativeExpenses', 'Administrative expenses');
  section('otherExpenses', 'Other expenses');
  section('unclassifiedExpenses', 'Unclassified expenses');
  rows.push(valueRow('total', 'Operating profit', 'operatingProfit'));
  section('financeIncome', 'Finance income');
  section('financeCosts', 'Finance costs');
  rows.push(valueRow('total', 'Profit before tax', 'profitBeforeTax'));
  section('incomeTax', 'Income tax');
  rows.push(valueRow('grand', 'Net profit for the period', 'netProfit'));
  const oci = data.otherComprehensiveIncome;
  if (oci.notReclassified.accounts.length + oci.mayBeReclassified.accounts.length > 0 || oci.total !== 0) {
    rows.push({ kind: 'section', label: 'Other comprehensive income' });
    section('otherComprehensiveIncome.notReclassified', 'Not reclassified to profit');
    section('otherComprehensiveIncome.mayBeReclassified', 'May be reclassified to profit');
    rows.push(valueRow('total', 'Total other comprehensive income', 'otherComprehensiveIncome.total'));
  }
  rows.push(valueRow('grand', 'Total comprehensive income', 'totalComprehensiveIncome'));
  return rows;
}

export function cashFlowRows(data: CashFlow): StatementRow[] {
  const { rows, lineRow, valueRow } = rowsBuilder(data);
  rows.push({ kind: 'section', label: 'Operating activities' });
  rows.push(valueRow('line', 'Net profit', 'operating.netProfit'));
  if (data.operating.reclassified.length > 0) {
    rows.push({ kind: 'heading', label: 'Adjustments for items shown elsewhere' });
    rows.push(...data.operating.reclassified.map(lineRow));
  }
  if (data.operating.changes.length > 0) {
    rows.push({ kind: 'heading', label: 'Changes in working capital and other items' });
    rows.push(...data.operating.changes.map(lineRow));
  }
  rows.push(valueRow('total', 'Net cash from operating activities', 'operating.total'));
  const section = (key: 'investing' | 'financing' | 'unclassified', title: string, total: string) => {
    if (key === 'unclassified' && data.unclassified.accounts.length === 0 && data.unclassified.total === 0) return;
    rows.push({ kind: 'section', label: title });
    rows.push(...data[key].accounts.map(lineRow));
    rows.push(valueRow('total', total, `${key}.total`));
  };
  section('investing', 'Investing activities', 'Net cash from investing activities');
  section('financing', 'Financing activities', 'Net cash from financing activities');
  section('unclassified', 'Not classified', 'Net cash from unclassified accounts');
  rows.push(valueRow('grand', 'Net change in cash', 'netChange'));
  rows.push(valueRow('line', 'Cash at the start', 'openingCash'));
  rows.push(valueRow('grand', 'Cash at the end', 'closingCash'));
  return rows;
}

export function statementRows(kind: 'balance-sheet' | 'profit-and-loss' | 'cash-flow', data: BalanceSheet | ProfitAndLoss | CashFlow): StatementRow[] {
  if (kind === 'balance-sheet') return balanceSheetRows(data as BalanceSheet);
  if (kind === 'profit-and-loss') return profitAndLossRows(data as ProfitAndLoss);
  return cashFlowRows(data as CashFlow);
}

// ── Formatting and export ───────────────────────────────────────────────

/** An amount as statements show it: two places, negatives in brackets, nothing for no amount. */
export function money(value: number | undefined): string {
  if (value === undefined) return '';
  const text = formatAmount(Math.abs(value));
  return value < 0 && Math.abs(value) >= 0.005 ? `(${text})` : text;
}

export function percent(value: number | null | undefined): string {
  if (value === null || value === undefined) return '—';
  return `${value > 0 ? '+' : ''}${value.toFixed(1)}%`;
}

/** A journal source as people say it: AR_RECEIPT -> "AR receipt", YEAR_END_CLOSE -> "Year end close". */
export function sourceLabel(source: string): string {
  const words = source.split('_').map((w) => (['AR', 'AP', 'FX', 'VAT'].includes(w) ? w : w.toLowerCase()));
  const first = words[0] ?? '';
  return [first.charAt(0).toUpperCase() + first.slice(1), ...words.slice(1)].join(' ');
}

/** Comma-separated text with quoting, for a spreadsheet. */
export function toCsv(rows: (string | number | null | undefined)[][]): string {
  const cell = (v: string | number | null | undefined) => {
    const text = v === null || v === undefined ? '' : String(v);
    return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
  };
  return rows.map((r) => r.map(cell).join(',')).join('\r\n');
}

/** The report as spreadsheet rows (raw numbers, so a spreadsheet can add them up). */
export function reportCsv(kind: ReportKind, data: ReportData[ReportKind]): string {
  if (kind === 'trial-balance') {
    const tb = data as TrialBalance;
    return toCsv([
      ['Code', 'Account', 'Type', 'Opening debit', 'Opening credit', 'Period debit', 'Period credit', 'Closing debit', 'Closing credit'],
      ...tb.accounts.map((a) => [a.accountCode, a.accountNameEn, a.accountType, a.openingDebit, a.openingCredit, a.periodDebit, a.periodCredit, a.closingDebit, a.closingCredit]),
      ['', 'Total', '', tb.totals.totalOpeningDebit, tb.totals.totalOpeningCredit, tb.totals.totalPeriodDebit, tb.totals.totalPeriodCredit, tb.totals.totalClosingDebit, tb.totals.totalClosingCredit],
    ]);
  }
  if (kind === 'changes-in-equity') {
    const ce = data as ChangesInEquity;
    return toCsv([
      ['', ...ce.components.map((c) => c.name), 'Total'],
      ...EQUITY_MOVEMENTS.map(([key, label]) => [label, ...ce.components.map((c) => c[key]), ce.total[key]]),
    ]);
  }
  const rows = statementRows(kind, data as BalanceSheet);
  const compared = rows.some((r) => r.comparative !== undefined);
  return toCsv([
    ['Code', 'Line', 'Amount', ...(compared ? ['Comparative', 'Variance', 'Variance %'] : [])],
    ...rows.map((r) => [r.code ?? '', r.label, r.amount ?? '', ...(compared ? [r.comparative ?? '', r.variance?.amount ?? '', r.variance?.percent ?? ''] : [])]),
  ]);
}

export function csvFileName(kind: ReportKind, data: { fromDate?: string; toDate?: string; reportDate?: string }): string {
  const dates = data.fromDate && data.toDate && kind !== 'balance-sheet' ? `${data.fromDate}_${data.toDate}` : (data.reportDate ?? data.toDate ?? '');
  return `${kind}_${dates}.csv`;
}

// ── API ─────────────────────────────────────────────────────────────────

type Fetch = typeof fetch;

/** The API refused the options (e.g. no fiscal period covers the date). */
export class ReportError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
  }
}

function headers(token: string): Record<string, string> {
  return token ? { Authorization: `Bearer ${token}` } : {};
}

async function failure(response: Response, fallback: string): Promise<ReportError> {
  let text = fallback;
  try {
    const body = await response.json();
    const message = body?.issues?.[0]?.message ?? body?.error;
    if (typeof message === 'string') text = message;
  } catch {
    // Not JSON: use the fallback.
  }
  return new ReportError(text, response.status);
}

const base = (entityId: string) => `/api/v1/entities/${encodeURIComponent(entityId)}/reports`;

export async function fetchReport<K extends ReportKind>(kind: K, token: string, entityId: string, options: ReportOptions, fetcher: Fetch = fetch): Promise<ReportData[K]> {
  const query = reportQuery(kind, options);
  const response = await fetcher(`${base(entityId)}/${kind}${query ? `?${query}` : ''}`, { headers: headers(token), cache: 'no-store' });
  if (!response.ok) throw await failure(response, `Unable to run the ${REPORTS[kind].title.toLowerCase()}`);
  return response.json();
}

export type AccountLine = {
  journalId: string; journalNumber: string; journalStatus: string; source: string; accountingDate: string;
  journalDescription: string | null; lineNumber: number; description: string | null; transactionCurrency: string;
  debit: number; credit: number; runningBalance: number;
};
export type AccountLines = {
  account: { accountId: string; accountCode: string; accountNameEn: string; accountNameAr: string; accountType: string };
  fromDate: string; toDate: string; currency: string;
  opening: { debit: number; credit: number }; period: { debit: number; credit: number }; closing: { debit: number; credit: number };
  lines: AccountLine[];
  pagination: { limit: number; offset: number; total: number; hasMore: boolean };
};

/** The posted lines behind a trial balance row, in the trial balance's window. */
export async function fetchAccountLines(
  token: string, entityId: string, accountId: string, options: Pick<ReportOptions, 'periodId' | 'date'>, offset = 0, fetcher: Fetch = fetch,
): Promise<AccountLines> {
  const q = new globalThis.URLSearchParams();
  if (options.periodId) q.set('periodId', options.periodId);
  if (options.date) q.set('accountingDate', options.date);
  q.set('limit', '100');
  if (offset) q.set('offset', String(offset));
  const response = await fetcher(`${base(entityId)}/trial-balance/accounts/${encodeURIComponent(accountId)}/lines?${q.toString()}`, { headers: headers(token), cache: 'no-store' });
  if (!response.ok) throw await failure(response, 'Unable to load the account lines');
  return response.json();
}
