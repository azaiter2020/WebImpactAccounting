import { createHash } from 'node:crypto';
import { Money, type MoneyInput } from '@impact-erp/domain';
import { z } from 'zod';
import { balanceSheetOf, profitAndLossOf, type Query } from '../accounting/statements.js';
import { reconcileReceivablesAndPayables } from '../ar-ap-cash/ar-ap-reconciliation.js';
import { reconcileInventory } from '../sales-procurement-inventory/inventory-valuation.js';
import { toCsv } from './statement-csv.js';
import { CSV_WORDS, type ReportLanguage } from './report-words.js';

/**
 * Key ratios of a company for a window (a KPI report). Balance sheet ratios
 * are taken at the window's end, P&L ratios over the window, both built the
 * same way as the statements. Working days use the window's calendar days.
 * A ratio whose denominator is zero has no value (null), never infinity.
 * Current / non-current ratios count only classified accounts: those not
 * classified yet are listed so the reader knows what is left out.
 */

export const KPI_CODES = [
  'current_ratio', 'quick_ratio', 'working_capital', 'gross_margin', 'operating_margin', 'net_margin',
  'debt_to_equity', 'receivable_days', 'payable_days',
] as const;
export type KpiCode = (typeof KPI_CODES)[number];
export type KpiUnit = 'ratio' | 'percent' | 'amount' | 'days';

/** The figures the ratios are made of (functional currency, Money strings). */
export interface KpiInputs {
  currentAssets: string;
  currentLiabilities: string;
  inventory: string;
  totalLiabilities: string;
  equity: string;
  revenue: string;
  costOfSales: string;
  grossProfit: string;
  operatingProfit: string;
  netProfit: string;
  receivables: string;
  payables: string;
  /** Calendar days in the window. */
  days: number;
}

export interface Kpi {
  code: KpiCode;
  unit: KpiUnit;
  /** Null when the denominator is zero. Percentages are out of 100. */
  value: string | null;
  numerator: string;
  /** Null for an amount (working capital), which has none. */
  denominator: string | null;
}

const UNITS: Record<KpiCode, KpiUnit> = {
  current_ratio: 'ratio', quick_ratio: 'ratio', working_capital: 'amount', gross_margin: 'percent', operating_margin: 'percent',
  net_margin: 'percent', debt_to_equity: 'ratio', receivable_days: 'days', payable_days: 'days',
};

/** The ratios asked for, in the order of KPI_CODES (pure). */
export function computeKpis(i: KpiInputs, codes: readonly KpiCode[] = KPI_CODES): Kpi[] {
  const s = (m: MoneyInput) => Money.toString(m);
  const ratio = (code: KpiCode, numerator: MoneyInput, denominator: MoneyInput, scale: MoneyInput = 1): Kpi => ({
    code, unit: UNITS[code], numerator: s(numerator), denominator: s(denominator),
    value: Money.isZero(denominator) ? null : s(Money.div(Money.mul(numerator, scale), denominator)),
  });
  const quickAssets = Money.sub(i.currentAssets, i.inventory);
  const all: Record<KpiCode, () => Kpi> = {
    current_ratio: () => ratio('current_ratio', i.currentAssets, i.currentLiabilities),
    quick_ratio: () => ratio('quick_ratio', quickAssets, i.currentLiabilities),
    working_capital: () => ({ code: 'working_capital', unit: 'amount', value: s(Money.sub(i.currentAssets, i.currentLiabilities)), numerator: s(Money.sub(i.currentAssets, i.currentLiabilities)), denominator: null }),
    gross_margin: () => ratio('gross_margin', i.grossProfit, i.revenue, 100),
    operating_margin: () => ratio('operating_margin', i.operatingProfit, i.revenue, 100),
    net_margin: () => ratio('net_margin', i.netProfit, i.revenue, 100),
    debt_to_equity: () => ratio('debt_to_equity', i.totalLiabilities, i.equity),
    receivable_days: () => ratio('receivable_days', i.receivables, i.revenue, i.days),
    payable_days: () => ratio('payable_days', i.payables, i.costOfSales, i.days),
  };
  return KPI_CODES.filter((c) => codes.includes(c)).map((c) => all[c]());
}

/** Calendar days from one date to another, both counted. */
export function daysInWindow(fromDate: string, toDate: string): number {
  return Math.round((Date.parse(`${toDate}T00:00:00Z`) - Date.parse(`${fromDate}T00:00:00Z`)) / 86_400_000) + 1;
}

export interface KpiReport {
  legalEntityId: string;
  fromDate: string;
  toDate: string;
  currency: string;
  kpis: Kpi[];
  inputs: KpiInputs;
  /** Asset and liability accounts with a balance but no current / non-current classification: left out of the current ratios. */
  unclassified: string[];
}

/** A company's KPI report for a window, from its posted ledger. */
export async function kpiReport(
  q: Query, entityId: string, fromDate: string, toDate: string, codes: readonly KpiCode[] = KPI_CODES
): Promise<KpiReport> {
  const db = { query: (text: string, params?: unknown[]) => q(text, params ?? []) };
  const [entity, sheet, pl, arAp, inventory] = await Promise.all([
    q('SELECT base_currency FROM legal_entity WHERE id = $1', [entityId]),
    balanceSheetOf(q, entityId, toDate),
    profitAndLossOf(q, entityId, fromDate, toDate),
    reconcileReceivablesAndPayables(db, entityId, toDate),
    reconcileInventory(db, entityId, toDate),
  ]);
  const s = (m: MoneyInput) => Money.toString(m);
  const inputs: KpiInputs = {
    currentAssets: s(sheet.assets.current.total),
    currentLiabilities: s(sheet.liabilities.current.total),
    inventory: s(inventory.ledgerBalance),
    totalLiabilities: s(sheet.liabilities.total),
    equity: s(sheet.equity.total),
    revenue: s(pl.revenue.total),
    costOfSales: s(pl.costOfSales.total),
    grossProfit: s(pl.grossProfit),
    operatingProfit: s(pl.operatingProfit),
    netProfit: s(pl.netProfit),
    receivables: arAp.ar.ledgerBalance,
    payables: arAp.ap.ledgerBalance,
    days: daysInWindow(fromDate, toDate),
  };
  return {
    legalEntityId: entityId, fromDate, toDate, currency: String(entity.rows[0]?.base_currency ?? '').trim(),
    kpis: computeKpis(inputs, codes), inputs,
    unclassified: [...sheet.assets.unclassified.accounts, ...sheet.liabilities.unclassified.accounts].map((a) => a.accountCode).sort(),
  };
}

/** The layout of a KPI report definition: which ratios it shows (all when left out). */
export const KpiReportLayoutSchema = z.object({ kpis: z.array(z.enum(KPI_CODES)).min(1).optional() }).strict();

/** The parameters of a KPI report run: the window, as for a flow statement, and the entity when the definition names none. */
export const KpiRunParametersSchema = z.object({
  legalEntityId: z.string().uuid().optional(),
  periodId: z.string().uuid().optional(),
  accountingDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  yearToDate: z.boolean().optional(),
  fromDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  toDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
}).strict();

/** The SHA-256 of a saved output, so a run can be checked against a later reproduction. */
export function outputHash(output: unknown): string {
  return createHash('sha256').update(JSON.stringify(output)).digest('hex');
}

/** Ratio names for the CSV a scheduled KPI run is emailed with, in English. */
export const KPI_NAMES: Record<KpiCode, string> = {
  current_ratio: 'Current ratio', quick_ratio: 'Quick ratio', working_capital: 'Working capital', gross_margin: 'Gross margin',
  operating_margin: 'Operating margin', net_margin: 'Net margin', debt_to_equity: 'Debt to equity',
  receivable_days: 'Receivable days', payable_days: 'Payable days',
};

/** The same in Arabic (the web catalogue's kpi.* words). */
export const KPI_NAMES_AR: Record<KpiCode, string> = {
  current_ratio: 'نسبة التداول', quick_ratio: 'نسبة السيولة السريعة', working_capital: 'رأس المال العامل', gross_margin: 'هامش الربح الإجمالي',
  operating_margin: 'هامش الربح التشغيلي', net_margin: 'هامش صافي الربح', debt_to_equity: 'نسبة الديون إلى حقوق الملكية',
  receivable_days: 'أيام تحصيل الذمم المدينة', payable_days: 'أيام سداد الذمم الدائنة',
};

const UNIT_WORDS: Record<ReportLanguage, Record<KpiUnit, string>> = {
  en: { ratio: 'ratio', percent: '%', amount: 'amount', days: 'days' },
  ar: { ratio: 'نسبة', percent: '%', amount: 'مبلغ', days: 'أيام' },
};

/** A saved KPI run's output as a CSV file: heading, then ratio, value, unit, numerator, denominator. BOM for spreadsheets. */
export function kpiCsv(output: Record<string, unknown>, heading: { report: string; company: string }, language: ReportLanguage = 'en'): string {
  const w = CSV_WORDS[language];
  const names = language === 'ar' ? KPI_NAMES_AR : KPI_NAMES;
  const kpis = Array.isArray(output['kpis']) ? (output['kpis'] as Kpi[]) : [];
  const n = (v: string | null) => v ?? null;
  const unclassified = Array.isArray(output['unclassified']) ? (output['unclassified'] as unknown[]).map(String) : [];
  return '\uFEFF' + toCsv([
    [w.report, heading.report],
    [w.company, heading.company],
    [w.period, `${String(output['fromDate'] ?? '')} ${w.to} ${String(output['toDate'] ?? '')}`],
    [w.currency, String(output['currency'] ?? '')],
    [],
    [w.ratio, w.value, w.unit, w.numerator, w.denominator],
    ...kpis.map((k) => [names[k.code] ?? k.code, n(k.value), UNIT_WORDS[language][k.unit] ?? k.unit, n(k.numerator), n(k.denominator)]),
    ...(unclassified.length ? [[], [w.unclassified, unclassified.join(' ')]] : []),
  ]) + '\r\n';
}
