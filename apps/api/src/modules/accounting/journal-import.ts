/**
 * Journals from a CSV file: one row per journal line, rows with the same `journal` value making
 * one journal. Used to bring in opening balances or many entries at once; each journal becomes a
 * DRAFT that goes through the usual submit, approve and post by someone else.
 *
 * Reading the file is here (pure); the route (journal-import-routes.ts) looks up the codes,
 * runs each journal through the journal form's checks and saves them all or none.
 */
import { createHash } from 'node:crypto';
import { parseCsvRecords } from './coa-transfer.js';

/** The CSV columns, in order. Import matches them by name (English or Arabic), in any order. */
export const JOURNAL_CSV_COLUMNS = [
  'journal', 'date', 'description', 'account', 'debit', 'credit', 'line_description', 'currency', 'rate',
  'branch', 'department', 'cost_center', 'profit_center',
] as const;
export type JournalCsvColumn = (typeof JOURNAL_CSV_COLUMNS)[number];
const REQUIRED: JournalCsvColumn[] = ['journal', 'date', 'account', 'debit', 'credit'];

/** Arabic (and a few common English) names for the columns. */
const ALIASES: Record<string, JournalCsvColumn> = {
  'القيد': 'journal', 'رقم_القيد': 'journal', 'reference': 'journal', 'ref': 'journal',
  'التاريخ': 'date', 'accounting_date': 'date',
  'البيان': 'description', 'الوصف': 'description', 'narration': 'description',
  'الحساب': 'account', 'رمز_الحساب': 'account', 'account_code': 'account',
  'مدين': 'debit', 'دائن': 'credit',
  'بيان_السطر': 'line_description', 'memo': 'line_description',
  'العملة': 'currency', 'السعر': 'rate', 'سعر_الصرف': 'rate', 'exchange_rate': 'rate',
  'الفرع': 'branch', 'القسم': 'department', 'مركز_التكلفة': 'cost_center', 'مركز_الربح': 'profit_center',
};

export const MAX_JOURNAL_ROWS = 5000;

/** A row that can't be taken: its line in the file (1 = the header), its journal, and why (code + details, for any language). */
export type ImportProblem = { line: number; journal: string; code: string; message: string; details?: Record<string, string | number> };

export type ImportLine = {
  line: number; account: string; debit: string; credit: string; description: string;
  branch: string; department: string; costCenter: string; profitCenter: string;
};

export type ImportJournal = {
  reference: string; date: string; description: string; currency: string | null; rate: string | null;
  /** The file line of its first row. */
  line: number;
  lines: ImportLine[];
};

const columnOf = (name: string): string => {
  const key = name.trim().toLowerCase().replace(/[\s-]+/g, '_');
  return ALIASES[key] ?? key;
};

/** An amount as written in a spreadsheet: thousands separators and spaces allowed, no sign. Empty is zero. */
export function readAmount(value: string): string | null {
  const plain = value.replace(/[\s,\u066c]/g, '').replace(/\u066b/g, '.');
  if (plain === '') return '0';
  if (!/^\d+(\.\d+)?$/.test(plain)) return null;
  return plain;
}

/** A date as YYYY-MM-DD, also taken as D/M/YYYY (the day first, as written in Lebanon), that is a real day. */
export function readDate(value: string): string | null {
  const v = value.trim();
  let y: number; let m: number; let d: number;
  const iso = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(v);
  const dmy = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(v);
  if (iso) { y = Number(iso[1]); m = Number(iso[2]); d = Number(iso[3]); }
  else if (dmy) { d = Number(dmy[1]); m = Number(dmy[2]); y = Number(dmy[3]); }
  else return null;
  const date = new Date(Date.UTC(y, m - 1, d));
  if (date.getUTCFullYear() !== y || date.getUTCMonth() !== m - 1 || date.getUTCDate() !== d) return null;
  return `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

const isZero = (amount: string) => /^0*(\.0*)?$/.test(amount);

/**
 * Reads journals from CSV text. Returns the journals it could read, in file order, and the
 * problems of the rows it could not (nothing is saved unless there are none).
 */
export function journalsFromCsv(text: string): { journals: ImportJournal[]; problems: ImportProblem[] } {
  const records = parseCsvRecords(text);
  const problems: ImportProblem[] = [];
  const fail = (line: number, journal: string, code: string, message: string, details?: Record<string, string | number>) => {
    problems.push({ line, journal, code, message, ...(details ? { details } : {}) });
  };
  if (records.length < 2) {
    fail(1, '', 'journal_import_empty', 'The file has no journal lines');
    return { journals: [], problems };
  }
  const header = records[0]!.map(columnOf);
  const unknown = header.filter((h) => !(JOURNAL_CSV_COLUMNS as readonly string[]).includes(h));
  const missing = REQUIRED.filter((c) => !header.includes(c));
  const repeated = header.filter((h, i) => header.indexOf(h) !== i);
  if (unknown.length > 0 || missing.length > 0 || repeated.length > 0) {
    fail(1, '', 'journal_import_header',
      `The header has${unknown.length ? ` unknown columns ${unknown.join(', ')}` : ''}${missing.length ? ` missing columns ${missing.join(', ')}` : ''}${repeated.length ? ` repeated columns ${repeated.join(', ')}` : ''}. Columns: ${JOURNAL_CSV_COLUMNS.join(', ')}`,
      { unknown: unknown.join(', ') || '—', missing: missing.join(', ') || '—', columns: JOURNAL_CSV_COLUMNS.join(', ') });
    return { journals: [], problems };
  }
  if (records.length - 1 > MAX_JOURNAL_ROWS) {
    fail(1, '', 'journal_import_too_many', `At most ${MAX_JOURNAL_ROWS} lines per file; this one has ${records.length - 1}`,
      { max: MAX_JOURNAL_ROWS, count: records.length - 1 });
    return { journals: [], problems };
  }

  const byReference = new Map<string, ImportJournal>();
  records.slice(1).forEach((record, index) => {
    const line = index + 2;
    const get = (column: JournalCsvColumn) => (header.includes(column) ? (record[header.indexOf(column)] ?? '').trim() : '');
    const reference = get('journal');
    if (record.length > header.length) {
      return fail(line, reference, 'journal_import_fields', `${record.length} fields, but the header has ${header.length}`,
        { count: record.length, expected: header.length });
    }
    for (const column of ['journal', 'date', 'account'] as const) {
      if (!get(column)) return fail(line, reference, 'journal_import_required', `${column} is empty`, { column });
    }
    const date = readDate(get('date'));
    if (!date) return fail(line, reference, 'journal_import_date', `"${get('date')}" is not a date (YYYY-MM-DD)`, { value: get('date') });
    const debit = readAmount(get('debit'));
    const credit = readAmount(get('credit'));
    if (debit === null) return fail(line, reference, 'journal_import_amount', `debit "${get('debit')}" is not an amount`, { column: 'debit', value: get('debit') });
    if (credit === null) return fail(line, reference, 'journal_import_amount', `credit "${get('credit')}" is not an amount`, { column: 'credit', value: get('credit') });
    if (!isZero(debit) && !isZero(credit)) return fail(line, reference, 'journal_import_both_sides', 'A line is a debit or a credit, not both');
    if (isZero(debit) && isZero(credit)) return fail(line, reference, 'journal_import_no_amount', 'The line has no amount');
    const currency = get('currency').toUpperCase() || null;
    if (currency && !/^[A-Z]{3}$/.test(currency)) return fail(line, reference, 'journal_import_currency', `"${get('currency')}" is not a currency code`, { value: get('currency') });
    let rate: string | null = null;
    if (get('rate')) {
      rate = readAmount(get('rate'));
      if (rate === null || isZero(rate)) return fail(line, reference, 'journal_import_rate', `rate "${get('rate')}" is not a positive number`, { value: get('rate') });
    }
    const description = get('description');

    let journal = byReference.get(reference);
    if (!journal) {
      journal = { reference, date, description, currency, rate, line, lines: [] };
      byReference.set(reference, journal);
    } else {
      // A journal has one date, currency and rate; its description is given once (on any of its rows).
      const differs = (column: string, was: string | null, now: string | null) =>
        fail(line, reference, 'journal_import_differs', `${column} differs from the journal's first line (${was ?? '—'} and ${now ?? '—'})`,
          { column, was: was ?? '—', now: now ?? '—' });
      if (journal.date !== date) return differs('date', journal.date, date);
      if (journal.currency !== currency) return differs('currency', journal.currency, currency);
      if (journal.rate !== rate) return differs('rate', journal.rate, rate);
      if (description && journal.description && journal.description !== description) return differs('description', journal.description, description);
      if (!journal.description) journal.description = description;
    }
    journal.lines.push({
      line, account: get('account'), debit, credit, description: get('line_description'),
      branch: get('branch'), department: get('department'), costCenter: get('cost_center'), profitCenter: get('profit_center'),
    });
  });

  const journals = [...byReference.values()];
  for (const j of journals) {
    if (!j.description) fail(j.line, j.reference, 'journal_import_no_description', 'The journal has no description', {});
    if (j.lines.length < 2 && !problems.some((p) => p.journal === j.reference)) {
      fail(j.line, j.reference, 'journal_import_one_line', 'A journal needs at least two lines');
    }
  }
  problems.sort((a, b) => a.line - b.line);
  return { journals, problems };
}

/** A UUID made from text, the same every time: a journal's idempotency key within an import. */
export function derivedKey(text: string): string {
  const hex = createHash('sha256').update(text).digest('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-5${hex.slice(13, 16)}-${(8 | (parseInt(hex[16]!, 16) & 3)).toString(16)}${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

/** A sample file: the columns, and one balanced journal in the company's currency. */
export function sampleCsv(): string {
  return [
    JOURNAL_CSV_COLUMNS.join(','),
    'OB-1,2026-01-01,Opening balances,1010,1000.00,,Cash,,,,,,',
    'OB-1,2026-01-01,,3010,,1000.00,Capital,,,,,,',
  ].join('\r\n') + '\r\n';
}
