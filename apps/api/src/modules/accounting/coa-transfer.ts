/**
 * Charts of accounts as rows: what a template holds, what a CSV import
 * reads and what an export writes. One row per account, its parent by code.
 * Pure: the routes (coa-transfer-routes.ts) read and write the database.
 */
import { cashFlowClassificationFits, CASH_FLOW_CLASSIFICATIONS } from './cash-flow.js';
import {
  EXPENSE_CLASSIFICATIONS, INCOME_CLASSIFICATIONS, OCI_CLASSIFICATIONS, ociClassificationFits, plClassificationFits,
} from './profit-and-loss.js';

export const ACCOUNT_TYPES = ['ASSET', 'LIABILITY', 'EQUITY', 'REVENUE', 'EXPENSE'] as const;
export type AccountType = (typeof ACCOUNT_TYPES)[number];

export type ChartRow = {
  code: string;
  parentCode: string | null;
  accountType: AccountType;
  normalBalance: 'DEBIT' | 'CREDIT';
  nameEn: string;
  nameAr: string;
  isControlAccount: boolean;
  blockedForPosting: boolean;
  reconciliationRequired: boolean;
  currencyRestriction: string | null;
  balanceSheetClassification: 'CURRENT' | 'NON_CURRENT' | null;
  plClassification: string | null;
  cashFlowClassification: string | null;
  ociClassification: string | null;
};

/** A row that can't be taken: its line in the file (1 = the header) or its position, its code, and why. */
export type RowProblem = { line: number; code: string; message: string };

/** The CSV columns, in order. Import matches them by name, in any order; unknown columns are refused. */
export const CSV_COLUMNS = [
  'code', 'parent_code', 'type', 'normal_balance', 'name_en', 'name_ar', 'control', 'blocked', 'reconcile', 'currency',
  'balance_sheet', 'profit_and_loss', 'cash_flow', 'oci',
] as const;
const REQUIRED_COLUMNS = ['code', 'type', 'name_en'];

export const MAX_ROWS = 2000;

export const defaultNormalBalance = (type: AccountType): 'DEBIT' | 'CREDIT' => (type === 'ASSET' || type === 'EXPENSE' ? 'DEBIT' : 'CREDIT');

// ── CSV ─────────────────────────────────────────────────────────────────

/** Splits CSV text into records (RFC 4180: quoted fields may hold commas, quotes as "" and line breaks). */
export function parseCsvRecords(text: string): string[][] {
  const records: string[][] = [];
  let field = '';
  let record: string[] = [];
  let quoted = false;
  // A byte order mark (Excel writes one) is not part of the first column's name.
  const input = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  for (let i = 0; i < input.length; i++) {
    const c = input[i]!;
    if (quoted) {
      if (c === '"' && input[i + 1] === '"') { field += '"'; i++; }
      else if (c === '"') quoted = false;
      else field += c;
    } else if (c === '"' && field === '') {
      quoted = true;
    } else if (c === ',') {
      record.push(field); field = '';
    } else if (c === '\n' || c === '\r') {
      if (c === '\r' && input[i + 1] === '\n') i++;
      record.push(field); field = '';
      records.push(record); record = [];
    } else {
      field += c;
    }
  }
  if (field !== '' || record.length > 0) { record.push(field); records.push(record); }
  // Blank lines carry nothing.
  return records.filter((r) => r.some((f) => f.trim() !== ''));
}

const csvField = (value: string) => (/[",\r\n]/.test(value) || /^\s|\s$/.test(value) ? `"${value.replace(/"/g, '""')}"` : value);
const flag = (value: boolean) => (value ? 'yes' : '');

/** The rows as CSV, CSV_COLUMNS first, parents before their sub-accounts as given. */
export function chartToCsv(rows: ChartRow[]): string {
  const lines = [CSV_COLUMNS.join(',')];
  for (const r of rows) {
    lines.push([
      r.code, r.parentCode ?? '', r.accountType, r.normalBalance, r.nameEn, r.nameAr, flag(r.isControlAccount), flag(r.blockedForPosting),
      flag(r.reconciliationRequired), r.currencyRestriction ?? '', r.balanceSheetClassification ?? '', r.plClassification ?? '',
      r.cashFlowClassification ?? '', r.ociClassification ?? '',
    ].map(csvField).join(','));
  }
  return `${lines.join('\r\n')}\r\n`;
}

const TRUE = ['yes', 'y', 'true', '1', 'x'];
const FALSE = ['', 'no', 'n', 'false', '0'];

/**
 * Reads a chart from CSV: a header row naming the columns, then one account per row.
 * Returns the rows it could read and the problems of those it could not.
 */
export function chartFromCsv(text: string): { rows: ChartRow[]; lines: number[]; problems: RowProblem[] } {
  const records = parseCsvRecords(text);
  const problems: RowProblem[] = [];
  if (records.length === 0) return { rows: [], lines: [], problems: [{ line: 1, code: '', message: 'The file is empty' }] };
  const header = records[0]!.map((h) => h.trim().toLowerCase().replace(/[\s-]+/g, '_'));
  const unknown = header.filter((h) => !(CSV_COLUMNS as readonly string[]).includes(h));
  const missing = REQUIRED_COLUMNS.filter((c) => !header.includes(c));
  if (unknown.length > 0 || missing.length > 0) {
    const parts = [
      unknown.length > 0 ? `unknown column${unknown.length > 1 ? 's' : ''} ${unknown.join(', ')}` : '',
      missing.length > 0 ? `missing column${missing.length > 1 ? 's' : ''} ${missing.join(', ')}` : '',
    ].filter(Boolean);
    return { rows: [], lines: [], problems: [{ line: 1, code: '', message: `The header has ${parts.join(' and ')}. Columns: ${CSV_COLUMNS.join(', ')}` }] };
  }
  if (records.length - 1 > MAX_ROWS) {
    return { rows: [], lines: [], problems: [{ line: 1, code: '', message: `At most ${MAX_ROWS} accounts per file; this one has ${records.length - 1}` }] };
  }

  const rows: ChartRow[] = [];
  const lines: number[] = [];
  records.slice(1).forEach((record, index) => {
    const line = index + 2;
    const get = (column: string) => (record[header.indexOf(column)] ?? '').trim();
    const code = get('code');
    const fail = (message: string) => problems.push({ line, code, message });
    if (record.length > header.length) return fail(`${record.length} fields, but the header has ${header.length}`);
    const type = get('type').toUpperCase();
    if (!(ACCOUNT_TYPES as readonly string[]).includes(type)) return fail(`Type "${get('type')}" is not one of ${ACCOUNT_TYPES.join(', ')}`);
    const accountType = type as AccountType;
    const normal = get('normal_balance').toUpperCase();
    if (normal && normal !== 'DEBIT' && normal !== 'CREDIT') return fail(`Normal balance "${get('normal_balance')}" is not DEBIT or CREDIT`);
    const bool = (column: string): boolean | null => {
      const value = get(column).toLowerCase();
      if (TRUE.includes(value)) return true;
      if (FALSE.includes(value)) return false;
      fail(`${column} "${get(column)}" is not yes or no`);
      return null;
    };
    const control = bool('control'); const blocked = bool('blocked'); const reconcile = bool('reconcile');
    if (control === null || blocked === null || reconcile === null) return;
    const bs = get('balance_sheet').toUpperCase().replace(/[\s-]+/g, '_');
    if (bs && bs !== 'CURRENT' && bs !== 'NON_CURRENT') return fail(`balance_sheet "${get('balance_sheet')}" is not CURRENT or NON_CURRENT`);
    const upper = (column: string) => get(column).toUpperCase().replace(/[\s-]+/g, '_') || null;
    lines.push(line);
    rows.push({
      code,
      parentCode: get('parent_code') || null,
      accountType,
      normalBalance: (normal || defaultNormalBalance(accountType)) as 'DEBIT' | 'CREDIT',
      nameEn: get('name_en'),
      // An account without an Arabic name keeps the English one, as on the chart of accounts screen.
      nameAr: get('name_ar') || get('name_en'),
      isControlAccount: control,
      blockedForPosting: blocked,
      reconciliationRequired: reconcile,
      currencyRestriction: get('currency').toUpperCase() || null,
      balanceSheetClassification: (bs || null) as ChartRow['balanceSheetClassification'],
      plClassification: upper('profit_and_loss'),
      cashFlowClassification: upper('cash_flow'),
      ociClassification: upper('oci'),
    });
  });
  return { rows, lines, problems };
}

// ── Checks ──────────────────────────────────────────────────────────────

const PL = [...INCOME_CLASSIFICATIONS, ...EXPENSE_CLASSIFICATIONS] as readonly string[];

/** An account already in the chart, as the checks need it. */
export type ExistingAccount = { code: string; accountType: string };

/**
 * What stops the rows from being added to a chart that already has `existing`:
 * codes missing, repeated or already used; names missing or too long; parents
 * missing, of another type, or in a loop; classifications that don't fit the
 * type. `lineOf(i)` gives the line to report for row i.
 */
export function chartProblems(rows: ChartRow[], existing: ExistingAccount[], lineOf: (index: number) => number = (i) => i + 1): RowProblem[] {
  const problems: RowProblem[] = [];
  const existingByCode = new Map(existing.map((a) => [a.code, a]));
  const rowByCode = new Map<string, ChartRow>();
  const seen = new Set<string>();
  rows.forEach((r, i) => {
    const fail = (message: string) => problems.push({ line: lineOf(i), code: r.code, message });
    if (!r.code) return fail('The code is missing');
    if (r.code.length > 50) fail('The code is longer than 50 characters');
    if (seen.has(r.code)) fail(`Code ${r.code} appears more than once`);
    seen.add(r.code);
    if (existingByCode.has(r.code)) fail(`Account ${r.code} already exists`);
    rowByCode.set(r.code, r);
    if (!r.nameEn) fail('The English name is missing');
    if (r.nameEn.length > 255 || r.nameAr.length > 255) fail('A name is longer than 255 characters');
    if (r.currencyRestriction && !/^[A-Z]{3}$/.test(r.currencyRestriction)) fail(`Currency "${r.currencyRestriction}" is not a 3-letter code`);
    if (r.balanceSheetClassification && r.accountType !== 'ASSET' && r.accountType !== 'LIABILITY') fail('Only asset and liability accounts are current or non-current');
    if (r.plClassification && !PL.includes(r.plClassification)) fail(`P&L classification ${r.plClassification} is not one of ${PL.join(', ')}`);
    else if (!plClassificationFits(r.accountType, r.plClassification)) fail(`P&L classification ${r.plClassification} does not fit a ${r.accountType.toLowerCase()} account`);
    if (r.cashFlowClassification && !(CASH_FLOW_CLASSIFICATIONS as readonly string[]).includes(r.cashFlowClassification)) fail(`Cash flow classification ${r.cashFlowClassification} is not one of ${CASH_FLOW_CLASSIFICATIONS.join(', ')}`);
    else if (!cashFlowClassificationFits(r.accountType, r.cashFlowClassification)) fail('Only asset accounts are CASH');
    if (r.ociClassification && !(OCI_CLASSIFICATIONS as readonly string[]).includes(r.ociClassification)) fail(`OCI classification ${r.ociClassification} is not one of ${OCI_CLASSIFICATIONS.join(', ')}`);
    else if (!ociClassificationFits(r.accountType, r.ociClassification)) fail('Only equity accounts take an OCI classification');
  });

  rows.forEach((r, i) => {
    if (!r.parentCode) return;
    const fail = (message: string) => problems.push({ line: lineOf(i), code: r.code, message });
    if (r.parentCode === r.code) return fail('An account is not its own parent');
    const parent = rowByCode.get(r.parentCode) ?? existingByCode.get(r.parentCode);
    if (!parent) return fail(`Parent ${r.parentCode} is neither in the file nor in the chart`);
    if (parent.accountType !== r.accountType) return fail(`Parent ${r.parentCode} is ${parent.accountType.toLowerCase()}, not ${r.accountType.toLowerCase()}: an account sits under an account of the same type`);
    // A loop can only run through rows of the file (existing accounts already have their parents).
    const path = new Set([r.code]);
    let next: ChartRow | undefined = rowByCode.get(r.parentCode);
    while (next) {
      if (path.has(next.code)) return fail(`Parents loop back to ${r.code}`);
      path.add(next.code);
      next = next.parentCode ? rowByCode.get(next.parentCode) : undefined;
    }
  });
  return problems.sort((a, b) => a.line - b.line);
}

/** The rows with every parent before its sub-accounts (the rows must have no loop), otherwise in their order. */
export function parentsFirst(rows: ChartRow[]): ChartRow[] {
  const byCode = new Map(rows.map((r) => [r.code, r]));
  const placed = new Set<string>();
  const out: ChartRow[] = [];
  const place = (r: ChartRow) => {
    if (placed.has(r.code)) return;
    const parent = r.parentCode ? byCode.get(r.parentCode) : undefined;
    if (parent) place(parent);
    placed.add(r.code);
    out.push(r);
  };
  rows.forEach(place);
  return out;
}
