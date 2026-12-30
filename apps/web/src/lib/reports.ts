/**
 * Financial reports of a legal entity (API: /api/v1/entities/:entityId/reports/...):
 * the trial balance with drill-down, and the four IFRS statements. Amounts are in the
 * entity's functional currency. This module builds the queries and turns each report
 * into rows the screens render and export.
 */
import { formatAmount, isNegativeAmount, isZeroAmount, subtractAmounts } from './amounts';
import { ApiError, readApiError } from './api-error';
import { LINE_DIMENSIONS, describeSource, noDimensions, type LineDimensions } from './journals';
import { translate, type Locale, type MessageKey } from './i18n';
import { periodLabel as periodName } from './periods';

export const REPORTS = {
  'trial-balance': { title: 'Trial balance', blurb: 'Opening balances, movements and closing balances of every account.' },
  'general-ledger': { title: 'General ledger', blurb: 'Every posted line of each account, with its running balance.' },
  'balance-sheet': { title: 'Balance sheet', blurb: 'Assets, liabilities and equity at a date.' },
  'profit-and-loss': { title: 'Profit and loss', blurb: 'Income and expenses by function, down to total comprehensive income.' },
  'cash-flow': { title: 'Cash flow', blurb: 'Where cash came from and went, by the indirect method.' },
  'changes-in-equity': { title: 'Changes in equity', blurb: 'Each equity component from opening to closing.' },
  kpis: { title: 'Key ratios', blurb: 'Liquidity, margins, leverage and how fast customers and suppliers are paid.' },
} as const;
export type ReportKind = keyof typeof REPORTS;
export const REPORT_KINDS = Object.keys(REPORTS) as ReportKind[];

/** The flow statements cover a window of dates; the balance sheet and trial balance a point (or period). */
export const isFlow = (kind: ReportKind) => kind === 'profit-and-loss' || kind === 'cash-flow' || kind === 'changes-in-equity' || kind === 'kpis';

export type WindowMode = 'PERIOD' | 'YEAR_TO_DATE' | 'CUSTOM';
export type CompareTo = '' | 'PREVIOUS_PERIOD' | 'PREVIOUS_YEAR' | 'PREVIOUS_YEAR_END';

/**
 * The reports that can be narrowed to the lines tagged with a branch, department,
 * cost centre or profit centre. The others cover the whole company (a balance sheet
 * of one branch would not balance), and the API refuses a filter on them.
 */
export const takesDimensions = (kind: ReportKind) => kind === 'trial-balance' || kind === 'general-ledger' || kind === 'profit-and-loss';

/** The trial balance and the general ledger cover a fiscal period, optionally up to a date inside it. */
export const isLedger = (kind: ReportKind) => kind === 'trial-balance' || kind === 'general-ledger';

/** The comparisons a report takes (the trial balance takes none). */
export function compareChoices(kind: ReportKind): Exclude<CompareTo, ''>[] {
  if (isLedger(kind) || kind === 'kpis') return [];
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
  /** Trial balance and P&L: only lines tagged with these ('' for any). */
  dimensions?: LineDimensions;
  /** General ledger: the account codes from and to ('' for open). */
  fromAccount?: string;
  toAccount?: string;
};

export type PeriodChoice = { id: string; startDate: string; endDate: string; name: string | null; periodNumber: number; fiscalYear: number };

/** The period covering today, else the latest that has started, else the first. '' with no periods. */
export function defaultPeriodId(periods: PeriodChoice[], today: string): string {
  const covering = periods.find((p) => p.startDate <= today && today <= p.endDate);
  if (covering) return covering.id;
  const started = periods.filter((p) => p.startDate <= today).sort((a, b) => b.startDate.localeCompare(a.startDate));
  return (started[0] ?? [...periods].sort((a, b) => a.startDate.localeCompare(b.startDate))[0])?.id ?? '';
}

export function periodLabel(p: PeriodChoice, locale: Locale = 'en'): string {
  const name = periodName({ name: p.name, periodNumber: p.periodNumber, startDate: p.startDate }, locale);
  return `${name} · FY${p.fiscalYear} (${translate(locale, 'per.range', { start: p.startDate, end: p.endDate })})`;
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
    dimensions: noDimensions(),
    fromAccount: '',
    toAccount: '',
  };
}

/** What stops the report from being asked for, or null. */
export function optionsProblem(kind: ReportKind, o: ReportOptions): MessageKey | null {
  if (kind === 'balance-sheet') return o.date ? null : 'rep.problem.date';
  if (isFlow(kind) && o.mode === 'CUSTOM') {
    if (!o.fromDate || !o.toDate) return 'rep.problem.bothDates';
    if (o.fromDate > o.toDate) return 'rep.problem.order';
    return null;
  }
  return o.periodId ? null : 'rep.problem.period';
}

/** Adds the dimensions chosen (none for a report that doesn't take them). */
function setDimensions(q: InstanceType<typeof globalThis.URLSearchParams>, kind: ReportKind, dimensions: LineDimensions | undefined) {
  if (!takesDimensions(kind) || !dimensions) return;
  for (const { field } of LINE_DIMENSIONS) if (dimensions[field]) q.set(field, dimensions[field]);
}

/** Whether a dimension is chosen. */
export const narrowed = (o: Pick<ReportOptions, 'dimensions'>) => LINE_DIMENSIONS.some(({ field }) => Boolean(o.dimensions?.[field]));

/** The query string the report's route takes for these options. */
export function reportQuery(kind: ReportKind, o: ReportOptions): string {
  const q = new globalThis.URLSearchParams();
  if (kind === 'trial-balance') {
    if (o.periodId) q.set('periodId', o.periodId);
    if (o.date) q.set('accountingDate', o.date);
    if (o.includeZero) q.set('includeZeroBalances', 'true');
    setDimensions(q, kind, o.dimensions);
    return q.toString();
  }
  if (kind === 'general-ledger') {
    if (o.periodId) q.set('periodId', o.periodId);
    if (o.date) q.set('accountingDate', o.date);
    if (o.fromAccount) q.set('fromAccount', o.fromAccount);
    if (o.toAccount) q.set('toAccount', o.toAccount);
    setDimensions(q, kind, o.dimensions);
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
  setDimensions(q, kind, o.dimensions);
  return q.toString();
}

// ── Report shapes (as the API returns them) ─────────────────────────────

export type Variance = { amount: string; percent: number | null; favourable?: boolean | null };
type Compared = { comparativeAmount?: string; variance?: string; variancePercent?: number | null; varianceFavourable?: boolean | null };
type Line = { accountId?: string; accountCode: string; accountName: string; amount: string } & Compared;
type Section = { accounts: Line[]; total: string };
type Classified = { current: Section; nonCurrent: Section; unclassified: Section; total: string };
type WithComparison<T> = T & { comparative?: T; variance?: Record<string, Variance> };

export type TrialBalanceAccount = {
  accountId: string; accountCode: string; accountNameEn: string; accountNameAr: string; accountType: string;
  openingDebit: string; openingCredit: string; periodDebit: string; periodCredit: string; closingDebit: string; closingCredit: string;
};
export type TrialBalance = {
  reportDate: string; fromDate: string; toDate: string; currency: string;
  accounts: TrialBalanceAccount[];
  totals: {
    totalOpeningDebit: string; totalOpeningCredit: string; totalPeriodDebit: string; totalPeriodCredit: string;
    totalClosingDebit: string; totalClosingCredit: string;
  };
};

export type BalanceSheet = WithComparison<{
  reportDate: string; currency: string;
  assets: Classified; liabilities: Classified;
  equity: { accounts: Line[]; currentEarnings: string; total: string };
  totalLiabilitiesAndEquity: string; difference: string; balanced: boolean;
}>;

export type ProfitAndLoss = WithComparison<{
  fromDate: string; toDate: string; currency: string;
  revenue: Section; costOfSales: Section; grossProfit: string; otherIncome: Section; distributionCosts: Section;
  administrativeExpenses: Section; otherExpenses: Section; unclassifiedExpenses: Section; operatingProfit: string;
  financeIncome: Section; financeCosts: Section; profitBeforeTax: string; incomeTax: Section; netProfit: string;
  otherComprehensiveIncome: { notReclassified: Section; mayBeReclassified: Section; total: string };
  totalComprehensiveIncome: string;
}>;

export type CashFlow = WithComparison<{
  fromDate: string; toDate: string; currency: string; method: 'INDIRECT';
  operating: { netProfit: string; reclassified: Line[]; changes: Line[]; total: string };
  investing: Section; financing: Section; unclassified: Section;
  netChange: string; openingCash: string; closingCash: string; difference: string; balanced: boolean;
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
type Movements = Record<EquityMovement, string>;
export type ChangesInEquity = WithComparison<{
  fromDate: string; toDate: string; currency: string;
  components: (Movements & { accountId: string | null; accountCode: string | null; name: string })[];
  total: Movements;
}>;

export const KPI_CODES = [
  'current_ratio', 'quick_ratio', 'working_capital', 'gross_margin', 'operating_margin', 'net_margin', 'debt_to_equity', 'receivable_days', 'payable_days',
] as const;
export type KpiCode = (typeof KPI_CODES)[number];
/** One ratio: its value (null when there is nothing to divide by; percentages out of 100) and what it is worked out from. */
export type Kpi = { code: KpiCode; unit: 'ratio' | 'percent' | 'amount' | 'days'; value: string | null; numerator: string; denominator: string | null };
export type KpiReport = {
  legalEntityId: string; fromDate: string; toDate: string; currency: string; kpis: Kpi[];
  inputs: Record<string, string | number>;
  /** Asset and liability accounts not classified as current or non-current: left out of the current ratios. */
  unclassified: string[];
};

/** A ratio's value as shown: two decimals, a percentage, days, or an amount. */
export function formatKpi(k: Pick<Kpi, 'unit' | 'value'>, locale: Locale = 'en'): string {
  if (k.value === null) return translate(locale, 'kpi.none');
  const v = Number(k.value);
  // A tiny negative rounds to "-0.0"; show it as plain zero.
  const fixed = (digits: number) => { const s = v.toFixed(digits); return Number(s) === 0 ? (0).toFixed(digits) : s; };
  if (k.unit === 'percent') return `${fixed(1)}%`;
  if (k.unit === 'days') return translate(locale, 'kpi.days', { days: fixed(1) });
  if (k.unit === 'amount') return formatAmount(k.value);
  return fixed(2);
}

/** How a ratio is worked out, with the figures: "1,380.00 ÷ 200.00". */
export function kpiWorking(k: Kpi, inputs: KpiReport['inputs']): string {
  const days = inputs['days'];
  if (k.code === 'working_capital' && inputs['currentAssets'] !== undefined && inputs['currentLiabilities'] !== undefined) {
    return `${formatAmount(inputs['currentAssets'])} − ${formatAmount(inputs['currentLiabilities'])}`;
  }
  if (k.denominator === null) return formatAmount(k.numerator);
  const base = `${formatAmount(k.numerator)} ÷ ${formatAmount(k.denominator)}`;
  if (k.unit === 'percent') return `${base} × 100`;
  if (k.unit === 'days') return `${base} × ${days ?? ''}`;
  return base;
}

type DebitCredit = { debit: string; credit: string };
export type GeneralLedgerAccount = {
  accountId: string; accountCode: string; accountNameEn: string; accountNameAr: string; accountType: string;
  opening: DebitCredit; period: DebitCredit; closing: DebitCredit; lines: AccountLine[];
};
export type GeneralLedger = {
  reportDate: string; fromDate: string; toDate: string; currency: string; fromAccount: string | null; toAccount: string | null;
  accounts: GeneralLedgerAccount[];
  totals: { opening: DebitCredit; period: DebitCredit; closing: DebitCredit };
  lineCount: number;
};

export type ReportData = {
  'trial-balance': TrialBalance;
  'general-ledger': GeneralLedger;
  'balance-sheet': BalanceSheet;
  'profit-and-loss': ProfitAndLoss;
  'cash-flow': CashFlow;
  'changes-in-equity': ChangesInEquity;
  kpis: KpiReport;
};

// ── Rows for the statements ─────────────────────────────────────────────

export type RowKind = 'section' | 'heading' | 'line' | 'subtotal' | 'total' | 'grand';
export type StatementRow = {
  kind: RowKind;
  label: string;
  code?: string;
  accountId?: string;
  amount?: string;
  comparative?: string;
  variance?: Variance;
};

const at = (value: unknown, path: string): unknown =>
  path.split('.').reduce<unknown>((v, key) => (v && typeof v === 'object' ? (v as Record<string, unknown>)[key] : undefined), value);

function rowsBuilder(data: WithComparison<object>, locale: Locale) {
  const rows: StatementRow[] = [];
  const L = (key: MessageKey) => translate(locale, key);
  /** "Total current assets" / "مجموع الأصول المتداولة". */
  const totalOf = (label: string) => translate(locale, 'st.totalOf', { label: locale === 'en' ? label.toLowerCase() : label });
  const compared = Boolean(data.comparative);
  const lineRow = (l: Line): StatementRow => ({
    kind: 'line', label: l.accountName, code: l.accountCode, amount: l.amount,
    ...(l.accountId ? { accountId: l.accountId } : {}),
    ...(compared ? {
      comparative: l.comparativeAmount ?? '0',
      variance: { amount: l.variance ?? subtractAmounts(l.amount, l.comparativeAmount), percent: l.variancePercent ?? null, ...(l.varianceFavourable === undefined ? {} : { favourable: l.varianceFavourable }) },
    } : {}),
  });
  /** A row for the number at `path` (a total or subtotal), with its comparison. */
  const valueRow = (kind: RowKind, label: string, path: string): StatementRow => {
    const amount = String(at(data, path) ?? '0');
    const comparative = String(at(data.comparative, path) ?? '0');
    const variance = data.variance?.[path];
    return {
      kind, label, amount,
      ...(compared ? { comparative, variance: variance ?? { amount: subtractAmounts(amount, comparative), percent: null } } : {}),
    };
  };
  return { rows, lineRow, valueRow, L, totalOf };
}

export function balanceSheetRows(data: BalanceSheet, locale: Locale = 'en'): StatementRow[] {
  const { rows, lineRow, valueRow, L, totalOf } = rowsBuilder(data, locale);
  const classified = (key: 'assets' | 'liabilities', title: MessageKey, groupLabels: [MessageKey, MessageKey, MessageKey]) => {
    rows.push({ kind: 'section', label: L(title) });
    const groups = [['current', groupLabels[0]], ['nonCurrent', groupLabels[1]], ['unclassified', groupLabels[2]]] as const;
    for (const [group, labelKey] of groups) {
      const section = data[key][group];
      if (group === 'unclassified' && section.accounts.length === 0 && isZeroAmount(section.total)) continue;
      rows.push({ kind: 'heading', label: L(labelKey) });
      rows.push(...section.accounts.map(lineRow));
      rows.push(valueRow('subtotal', totalOf(L(labelKey)), `${key}.${group}.total`));
    }
    rows.push(valueRow('total', totalOf(L(title)), `${key}.total`));
  };
  classified('assets', 'st.assets', ['st.currentAssets', 'st.nonCurrentAssets', 'st.unclassifiedAssets']);
  classified('liabilities', 'st.liabilities', ['st.currentLiabilities', 'st.nonCurrentLiabilities', 'st.unclassifiedLiabilities']);
  rows.push({ kind: 'section', label: L('st.equity') });
  rows.push(...data.equity.accounts.map(lineRow));
  rows.push(valueRow('line', L('st.unclosedEarnings'), 'equity.currentEarnings'));
  rows.push(valueRow('total', totalOf(L('st.equity')), 'equity.total'));
  rows.push(valueRow('grand', L('st.totalLiabilitiesEquity'), 'totalLiabilitiesAndEquity'));
  return rows;
}

export function profitAndLossRows(data: ProfitAndLoss, locale: Locale = 'en'): StatementRow[] {
  const { rows, lineRow, valueRow, L, totalOf } = rowsBuilder(data, locale);
  const section = (key: string, labelKey: MessageKey, always = false) => {
    const s = at(data, key) as Section;
    if (!always && s.accounts.length === 0 && isZeroAmount(s.total)) return;
    rows.push({ kind: 'heading', label: L(labelKey) });
    rows.push(...s.accounts.map(lineRow));
    rows.push(valueRow('subtotal', totalOf(L(labelKey)), `${key}.total`));
  };
  section('revenue', 'st.revenue', true);
  section('costOfSales', 'st.costOfSales', true);
  rows.push(valueRow('total', L('st.grossProfit'), 'grossProfit'));
  section('otherIncome', 'st.otherIncome');
  section('distributionCosts', 'st.distributionCosts');
  section('administrativeExpenses', 'st.administrativeExpenses');
  section('otherExpenses', 'st.otherExpenses');
  section('unclassifiedExpenses', 'st.unclassifiedExpenses');
  rows.push(valueRow('total', L('st.operatingProfit'), 'operatingProfit'));
  section('financeIncome', 'st.financeIncome');
  section('financeCosts', 'st.financeCosts');
  rows.push(valueRow('total', L('st.profitBeforeTax'), 'profitBeforeTax'));
  section('incomeTax', 'st.incomeTax');
  rows.push(valueRow('grand', L('st.netProfitPeriod'), 'netProfit'));
  const oci = data.otherComprehensiveIncome;
  if (oci.notReclassified.accounts.length + oci.mayBeReclassified.accounts.length > 0 || !isZeroAmount(oci.total)) {
    rows.push({ kind: 'section', label: L('st.oci') });
    section('otherComprehensiveIncome.notReclassified', 'st.ociNotReclassified');
    section('otherComprehensiveIncome.mayBeReclassified', 'st.ociMayBeReclassified');
    rows.push(valueRow('total', totalOf(L('st.oci')), 'otherComprehensiveIncome.total'));
  }
  rows.push(valueRow('grand', L('st.totalComprehensive'), 'totalComprehensiveIncome'));
  return rows;
}

export function cashFlowRows(data: CashFlow, locale: Locale = 'en'): StatementRow[] {
  const { rows, lineRow, valueRow, L } = rowsBuilder(data, locale);
  rows.push({ kind: 'section', label: L('st.operating') });
  rows.push(valueRow('line', L('st.netProfit'), 'operating.netProfit'));
  if (data.operating.reclassified.length > 0) {
    rows.push({ kind: 'heading', label: L('st.adjustments') });
    rows.push(...data.operating.reclassified.map(lineRow));
  }
  if (data.operating.changes.length > 0) {
    rows.push({ kind: 'heading', label: L('st.workingCapital') });
    rows.push(...data.operating.changes.map(lineRow));
  }
  rows.push(valueRow('total', L('st.netOperating'), 'operating.total'));
  const section = (key: 'investing' | 'financing' | 'unclassified', title: MessageKey, total: MessageKey) => {
    if (key === 'unclassified' && data.unclassified.accounts.length === 0 && isZeroAmount(data.unclassified.total)) return;
    rows.push({ kind: 'section', label: L(title) });
    rows.push(...data[key].accounts.map(lineRow));
    rows.push(valueRow('total', L(total), `${key}.total`));
  };
  section('investing', 'st.investing', 'st.netInvesting');
  section('financing', 'st.financing', 'st.netFinancing');
  section('unclassified', 'st.notClassified', 'st.netUnclassified');
  rows.push(valueRow('grand', L('st.netChange'), 'netChange'));
  rows.push(valueRow('line', L('st.cashStart'), 'openingCash'));
  rows.push(valueRow('grand', L('st.cashEnd'), 'closingCash'));
  return rows;
}

export function statementRows(kind: 'balance-sheet' | 'profit-and-loss' | 'cash-flow', data: BalanceSheet | ProfitAndLoss | CashFlow, locale: Locale = 'en'): StatementRow[] {
  if (kind === 'balance-sheet') return balanceSheetRows(data as BalanceSheet, locale);
  if (kind === 'profit-and-loss') return profitAndLossRows(data as ProfitAndLoss, locale);
  return cashFlowRows(data as CashFlow, locale);
}

/** A comparison's name in the language. */
export const compareLabel = (compareTo: Exclude<CompareTo, ''>, locale: Locale = 'en') => translate(locale, `cmp.${compareTo}`);
/** A column of the equity statement: an account's name as written, the unclosed earnings in the reader's language. */
export const componentLabel = (c: { accountCode: string | null; name: string }, locale: Locale = 'en') =>
  c.accountCode === null && c.name === 'Unclosed earnings' ? translate(locale, 'eq.unclosed') : c.name;
/** An equity movement's name in the language. */
export const movementLabel = (movement: EquityMovement, locale: Locale = 'en') => translate(locale, `eq.${movement}`);

// ── Formatting and export ───────────────────────────────────────────────

/** An amount as statements show it: two places, negatives in brackets, nothing for no amount. */
export function money(value: string | number | undefined): string {
  if (value === undefined) return '';
  const text = formatAmount(typeof value === 'number' ? Math.abs(value) : value.trim().replace(/^-/, ''));
  return isNegativeAmount(value) && /[1-9]/.test(text) ? `(${text})` : text;
}

export function percent(value: number | null | undefined): string {
  if (value === null || value === undefined) return '—';
  return `${value > 0 ? '+' : ''}${value.toFixed(1)}%`;
}

/** A journal source as people say it, in their language (the journal screens' names). */
export const sourceLabel = (source: string, locale: Locale = 'en'): string => describeSource(source, locale);

/** Comma-separated text with quoting, for a spreadsheet. */
/** A number as text ("-1,250.00", "-5%"): left as it is, so a spreadsheet still reads it as a number. */
const NUMBER_TEXT = /^[-+]?[\d,]*\.?\d+%?$/;

/**
 * Rows as CSV. Text a spreadsheet would run as a formula (starting =, +, -, @,
 * a tab or a return) is written after an apostrophe, so opening an export runs
 * nothing a customer, supplier or account name smuggled in; numbers stay numbers.
 */
export function toCsv(rows: (string | number | null | undefined)[][]): string {
  return rows.map((r) => r.map(csvField).join(',')).join('\r\n');
}

/** One CSV cell: quoted when it must be, formula text defused (see toCsv). */
export function csvField(v: string | number | null | undefined): string {
  const raw = v === null || v === undefined ? '' : String(v);
  const text = typeof v === 'string' && /^[=+\-@\t\r]/.test(raw) && !NUMBER_TEXT.test(raw) ? `'${raw}` : raw;
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

/**
 * The report as CSV. `narrowedTo` (e.g. "Branch: Beirut") heads a report narrowed to
 * a branch or dimension, so the file says it is not the whole company.
 */
export function reportCsv(kind: ReportKind, data: ReportData[ReportKind], locale: Locale = 'en', narrowedTo = ''): string {
  const csv = reportCsvRows(kind, data, locale);
  return narrowedTo ? `${toCsv([[narrowedTo]])}\r\n\r\n${csv}` : csv;
}

function reportCsvRows(kind: ReportKind, data: ReportData[ReportKind], locale: Locale): string {
  const L = (key: MessageKey) => translate(locale, key);
  if (kind === 'trial-balance') {
    const tb = data as TrialBalance;
    return toCsv([
      [L('rep.code'), L('rep.account'), L('csv.type'), L('csv.openingDebit'), L('csv.openingCredit'), L('csv.periodDebit'), L('csv.periodCredit'), L('csv.closingDebit'), L('csv.closingCredit')],
      ...tb.accounts.map((a) => [a.accountCode, locale === 'ar' ? a.accountNameAr || a.accountNameEn : a.accountNameEn, a.accountType, a.openingDebit, a.openingCredit, a.periodDebit, a.periodCredit, a.closingDebit, a.closingCredit]),
      ['', L('rep.total'), '', tb.totals.totalOpeningDebit, tb.totals.totalOpeningCredit, tb.totals.totalPeriodDebit, tb.totals.totalPeriodCredit, tb.totals.totalClosingDebit, tb.totals.totalClosingCredit],
    ]);
  }
  if (kind === 'general-ledger') {
    const gl = data as GeneralLedger;
    const net = (p: DebitCredit) => subtractAmounts(p.debit, p.credit);
    const rows: (string | number | null)[][] = [[L('rep.code'), L('rep.account'), L('rep.date'), L('rep.journal'), L('rep.description'), L('rep.debit'), L('rep.credit'), L('rep.balance')]];
    for (const a of gl.accounts) {
      const name = locale === 'ar' ? a.accountNameAr || a.accountNameEn : a.accountNameEn;
      rows.push([a.accountCode, name, gl.fromDate, '', L('rep.openingBalance'), '', '', net(a.opening)]);
      for (const l of a.lines) rows.push([a.accountCode, name, l.accountingDate, l.journalNumber, l.description ?? l.journalDescription ?? '', l.debit, l.credit, l.runningBalance]);
      rows.push([a.accountCode, name, gl.toDate, '', L('rep.closingBalance'), a.period.debit, a.period.credit, net(a.closing)]);
    }
    rows.push(['', L('rep.total'), '', '', '', gl.totals.period.debit, gl.totals.period.credit, '']);
    return toCsv(rows);
  }
  if (kind === 'kpis') {
    const kr = data as KpiReport;
    return toCsv([
      [L('kpi.ratio'), L('kpi.value'), L('kpi.numerator'), L('kpi.denominator')],
      ...kr.kpis.map((k) => [L(`kpi.${k.code}`), k.value ?? '', k.numerator, k.denominator ?? '']),
    ]);
  }
  if (kind === 'changes-in-equity') {
    const ce = data as ChangesInEquity;
    return toCsv([
      ['', ...ce.components.map((c) => componentLabel(c, locale)), L('rep.total')],
      ...EQUITY_MOVEMENTS.map(([key]) => [movementLabel(key, locale), ...ce.components.map((c) => c[key]), ce.total[key]]),
    ]);
  }
  const rows = statementRows(kind, data as BalanceSheet, locale);
  const compared = rows.some((r) => r.comparative !== undefined);
  return toCsv([
    [L('rep.code'), L('csv.line'), L('rep.amount'), ...(compared ? [L('csv.comparative'), L('csv.variance'), L('csv.variancePct')] : [])],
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
export class ReportError extends ApiError {
  constructor(message: string, override readonly status: number, code?: string, details?: Record<string, string | number>) {
    super(message, code, details);
  }
}

/** Refusals that mean the company has no fiscal period for the report (the screen offers to set up years). */
export const NO_PERIOD_CODES: ReadonlySet<string> = new Set(['no_period_covers', 'comparison_no_period', 'comparison_no_period_before', 'comparison_no_year']);

function headers(token: string): Record<string, string> {
  return token ? { Authorization: `Bearer ${token}` } : {};
}

async function failure(response: Response, fallback: string): Promise<ReportError> {
  const e = await readApiError(response, fallback);
  return new ReportError(e.message, response.status, e.code, e.details);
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
  debit: string; credit: string; runningBalance: string;
};
export type AccountLines = {
  account: { accountId: string; accountCode: string; accountNameEn: string; accountNameAr: string; accountType: string };
  fromDate: string; toDate: string; currency: string;
  opening: { debit: string; credit: string }; period: { debit: string; credit: string }; closing: { debit: string; credit: string };
  lines: AccountLine[];
  pagination: { limit: number; offset: number; total: number; hasMore: boolean };
};

/** The posted lines behind a trial balance row, in the trial balance's window. */
export async function fetchAccountLines(
  token: string, entityId: string, accountId: string, options: Pick<ReportOptions, 'periodId' | 'date'> & Partial<Pick<ReportOptions, 'dimensions'>>,
  offset = 0, fetcher: Fetch = fetch,
): Promise<AccountLines> {
  const q = new globalThis.URLSearchParams();
  if (options.periodId) q.set('periodId', options.periodId);
  if (options.date) q.set('accountingDate', options.date);
  setDimensions(q, 'trial-balance', options.dimensions);
  q.set('limit', '100');
  if (offset) q.set('offset', String(offset));
  const response = await fetcher(`${base(entityId)}/trial-balance/accounts/${encodeURIComponent(accountId)}/lines?${q.toString()}`, { headers: headers(token), cache: 'no-store' });
  if (!response.ok) throw await failure(response, 'Unable to load the account lines');
  return response.json();
}
