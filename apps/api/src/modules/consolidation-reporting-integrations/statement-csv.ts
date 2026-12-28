/**
 * A saved statement run's output as a CSV file, for a scheduled report's email
 * (report-schedules.ts). Works on any statement the app produces (balance sheet,
 * profit and loss, cash flow, changes in equity, and custom layouts) by walking the
 * output: account lines, layout lines, equity components and totals become rows
 * under their section, in the order the statement lists them.
 *
 * Amounts are written exactly, as plain decimals a spreadsheet reads as numbers
 * (gap G-14: no rounding through JSON numbers). Other text that a spreadsheet would
 * read as a formula (= + - @ at the start) is quoted with a leading apostrophe.
 */
import { Money } from '@impact-erp/domain';
import { numberToDecimal } from '../../utils/decimal.js';
import { CSV_WORDS, STATEMENT_WORDS_AR, type ReportLanguage } from './report-words.js';


type Cell = string | number | null | undefined;
type Node = Record<string, unknown>;

export interface StatementCsvHeading {
  report: string;
  company: string;
  currency: string;
}

/** Keys that are not figures to list (dates and flags go in the heading or nowhere). */
const SKIP = new Set([
  'fromDate', 'toDate', 'reportDate', 'currency', 'comparative', 'variance', 'variancePercent', 'method',
  'balanced', 'complete', 'favourable', 'varianceFavourable', 'comparativeAmount', 'dimensions', 'narrowedTo',
]);

/** A component's names, not movements (an account code can look like a number). */
const COMPONENT_LABELS = new Set(['accountId', 'accountCode', 'name']);

const isNode = (v: unknown): v is Node => typeof v === 'object' && v !== null && !Array.isArray(v);
/** A plain decimal ("-1250.5"): a number to a spreadsheet, never a formula. */
const DECIMAL_TEXT = /^-?\d+(\.\d+)?$/;

/**
 * An amount in a saved output as an exact decimal string, or null. Outputs carry
 * amounts as decimal strings; runs saved before gap G-14 carry JSON numbers.
 */
const num = (v: unknown): string | null =>
  typeof v === 'number' ? numberToDecimal(v) : typeof v === 'string' && DECIMAL_TEXT.test(v) ? v : null;

/** "costOfSales" -> "Cost of sales". */
export function words(key: string): string {
  return englishWords(key);
}

function englishWords(key: string): string {
  const spaced = key.replace(/([a-z0-9])([A-Z])/g, '$1 $2').toLowerCase();
  return spaced.charAt(0).toUpperCase() + spaced.slice(1);
}

/** Comma-separated text with quoting; formula-looking text is defused. */
export function toCsv(rows: Cell[][]): string {
  const cell = (v: Cell) => {
    if (v === null || v === undefined) return '';
    if (typeof v === 'number') return String(v);
    const text = /^[=+\-@\t\r]/.test(v) && !DECIMAL_TEXT.test(v) ? `'${v}` : v;
    return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
  };
  return rows.map((r) => r.map(cell).join(',')).join('\r\n');
}

/** Rows of the table: section, code, line, amount, and the comparison when the run has one. Arabic names the statement's own sections and totals. */
export function statementRows(output: Node, language: ReportLanguage = 'en'): { compared: boolean; rows: Cell[][] } {
  const words = (key: string) => (language === 'ar' ? STATEMENT_WORDS_AR[key] : undefined) ?? englishWords(key);
  const compared = isNode(output['comparative']);
  const rows: Cell[][] = [];
  const add = (section: string[], code: Cell, line: string, amount: string | null, comparative: string | null) => {
    rows.push([section.join(' › '), code ?? '', line, amount,
      ...(compared ? [comparative, amount !== null && comparative !== null ? Money.toString(Money.sub(amount, comparative)) : null] : [])]);
  };

  const walk = (node: Node, path: string[], comp: Node | undefined) => {
    for (const [key, value] of Object.entries(node)) {
      if (SKIP.has(key)) continue;
      const compValue = comp?.[key];
      const amount = num(value);
      if (amount !== null) {
        add(path, '', words(key), amount, num(compValue));
      } else if (Array.isArray(value)) {
        const section = key === 'accounts' || key === 'lines' ? path : [...path, words(key)];
        for (const item of value) if (isNode(item)) listItem(item, section);
      } else if (isNode(value)) {
        walk(value, [...path, words(key)], isNode(compValue) ? compValue : undefined);
      }
    }
  };

  const listItem = (item: Node, section: string[]) => {
    const comparative = num(item['comparativeAmount']);
    if (typeof item['label'] === 'string') {
      // A custom layout's line: headings have no amount; account lines may list their accounts.
      const indent = '  '.repeat(Math.max(0, Number(item['level'] ?? 0)));
      add(section, item['code'] as string, `${indent}${item['label']}`, num(item['amount']), comparative);
      const accounts = Array.isArray(item['accounts']) ? item['accounts'] : [];
      for (const a of accounts) {
        if (isNode(a)) add(section, a['accountCode'] as string, `${indent}  ${String(a['accountName'] ?? '')}`, num(a['amount']), num(a['comparativeAmount']));
      }
    } else if ('amount' in item || 'balance' in item) {
      add(section, item['accountCode'] as string, String(item['accountName'] ?? ''), num(item['amount'] ?? item['balance']), comparative);
    } else if (typeof item['name'] === 'string') {
      // A changes-in-equity component (or layout column): one row per movement.
      const comp = isNode(item['comparative']) ? item['comparative'] : undefined;
      for (const [field, v] of Object.entries(item)) {
        const amount = COMPONENT_LABELS.has(field) ? null : num(v);
        if (amount !== null) add([...section, item['name'] as string], item['accountCode'] as string, words(field), amount, num(comp?.[field]));
      }
    }
  };

  walk(output, [], compared ? (output['comparative'] as Node) : undefined);
  return { compared, rows };
}

/** The whole file: a heading (report, company, dates, currency), then the table, in English or Arabic. Starts with a BOM so spreadsheets read UTF-8 (Arabic names). */
export function statementCsv(output: Node, heading: StatementCsvHeading, language: ReportLanguage = 'en'): string {
  const w = CSV_WORDS[language];
  const { compared, rows } = statementRows(output, language);
  const from = output['fromDate'];
  const to = output['toDate'];
  const asOf = output['reportDate'];
  const comparative = isNode(output['comparative']) ? output['comparative'] : null;
  const window = (n: Node | null) => (n ? (n['reportDate'] ? String(n['reportDate']) : `${String(n['fromDate'] ?? '')} ${w.to} ${String(n['toDate'] ?? '')}`) : '');
  return '﻿' + toCsv([
    [w.report, heading.report],
    [w.company, heading.company],
    asOf ? [w.asOf, String(asOf)] : [w.period, `${String(from ?? '')} ${w.to} ${String(to ?? '')}`],
    ...(comparative ? [[w.comparedWith, window(comparative)]] : []),
    [w.currency, heading.currency],
    [],
    [w.section, w.code, w.line, w.amount, ...(compared ? [w.comparative, w.variance] : [])],
    ...rows,
  ]) + '\r\n';
}

/** "Balance sheet 2026-12-31.csv": safe in a file name, dated by the run. */
export function statementCsvName(report: string, output: Node): string {
  const date = String(output['reportDate'] ?? output['toDate'] ?? '').slice(0, 10);
  const base = report.replace(/[\\/:*?"<>|\r\n]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80) || 'Report';
  return `${base}${date ? ` ${date}` : ''}.csv`;
}
