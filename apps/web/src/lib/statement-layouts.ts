/**
 * Custom statement layouts (API: /api/v1/entities/:entityId/statement-layouts,
 * …/reports/statement-layouts/:code, …/statement-runs): an entity's own
 * presentation of a statement, edited as lines, run for a period, and saved
 * runs that can be reproduced.
 */
import { readApiError, type ApiError } from './api-error';
import { translate, type Locale } from './i18n';
import type { CompareTo } from './reports';
import { problemIn, type Problem } from './form-problem';

type Fetch = typeof fetch;

export const LAYOUT_STATEMENTS = ['BALANCE_SHEET', 'PROFIT_AND_LOSS', 'CASH_FLOW', 'CHANGES_IN_EQUITY'] as const;
export type LayoutStatement = (typeof LAYOUT_STATEMENTS)[number];
export const STATEMENT_LABELS: Record<LayoutStatement, string> = {
  BALANCE_SHEET: 'Balance sheet', PROFIT_AND_LOSS: 'Profit and loss', CASH_FLOW: 'Cash flow', CHANGES_IN_EQUITY: 'Changes in equity',
};

/** The Arabic names a new layout starts with, whatever language the screen is in (the Arabic text of sl.statement.*). */
export const STATEMENT_NAMES_AR: Record<LayoutStatement, string> = {
  BALANCE_SHEET: 'الميزانية العمومية', PROFIT_AND_LOSS: 'الأرباح والخسائر', CASH_FLOW: 'التدفقات النقدية', CHANGES_IN_EQUITY: 'التغيرات في حقوق الملكية',
};
export type LineKind = 'HEADING' | 'ACCOUNTS' | 'TOTAL' | 'CASH_BALANCE';
export const KIND_LABELS: Record<LineKind, string> = { HEADING: 'Heading', ACCOUNTS: 'Accounts', TOTAL: 'Total', CASH_BALANCE: 'Cash balance' };

/** The line kinds a statement takes (changes in equity: columns of accounts and totals). */
/** A statement's name in the locale. */
export const statementLabel = (statement: LayoutStatement, locale: Locale = 'en') =>
  (locale === 'en' ? STATEMENT_LABELS[statement] : translate(locale, `sl.statement.${statement}`));

/** A line kind's name in the locale. */
export const kindLabel = (kind: LineKind, locale: Locale = 'en') =>
  (locale === 'en' ? KIND_LABELS[kind] : translate(locale, `sl.kind.${kind}`));

/** A layout's or line's text in the locale: the Arabic one when there is one. */
export const localized = (english: string, arabic: string | null | undefined, locale: Locale = 'en') =>
  (locale === 'ar' && arabic?.trim() ? arabic : english);

export function kindsFor(statement: LayoutStatement): LineKind[] {
  if (statement === 'CHANGES_IN_EQUITY') return ['ACCOUNTS', 'TOTAL'];
  if (statement === 'CASH_FLOW') return ['HEADING', 'ACCOUNTS', 'TOTAL', 'CASH_BALANCE'];
  return ['HEADING', 'ACCOUNTS', 'TOTAL'];
}
/** Balance sheet and P&L account lines say which side a positive amount is on. */
export const isSided = (statement: LayoutStatement) => statement === 'BALANCE_SHEET' || statement === 'PROFIT_AND_LOSS';

export type LayoutLine = {
  code: string; label: string; labelAr?: string | null; kind: LineKind; level?: number; balance?: 'DEBIT' | 'CREDIT';
  accountRanges?: { from: string; to: string }[]; accountIds?: string[]; showAccounts?: boolean;
  formula?: { line: string; sign: 1 | -1 }[]; cash?: 'OPENING' | 'CLOSING'; unclosedEarnings?: boolean;
};
export type LayoutSummary = {
  id: string; scope: 'ENTITY' | 'TENANT'; code: string; version: number; statement: LayoutStatement; name: string; nameAr: string | null;
  framework: string | null; effectiveFrom: string | null; effectiveTo: string | null; copiedFromTemplateId: string | null;
  createdBy: string; createdAt: string;
};
export type Layout = LayoutSummary & { lines: LayoutLine[] };

type Compared = { comparativeAmount?: string; variance?: string; variancePercent?: number | null };
export type ReportLine = {
  code: string; label: string; labelAr: string | null; kind: LineKind; level: number; amount: string | null;
  accounts?: ({ accountId: string; accountCode: string; accountName: string; amount: string } & Compared)[];
} & Compared;
export type Movements = Record<'opening' | 'profit' | 'otherComprehensiveIncome' | 'comprehensiveIncome' | 'contributions' | 'distributions' | 'transfers' | 'closing', string>;
export type LayoutReport = {
  layout: Omit<LayoutSummary, 'createdBy' | 'createdAt'>; currency: string;
  reportDate?: string; fromDate?: string; toDate?: string;
  lines?: ReportLine[];
  unmappedAccounts?: { accountId: string; accountCode: string; accountName: string; balance: string }[];
  complete: boolean;
  cash?: { opening: string; netChange: string; closing: string; difference: string; balanced: boolean };
  columns?: ({ code: string; label: string; labelAr: string | null; kind: 'ACCOUNTS' | 'TOTAL'; level: number } & Movements)[];
  unmappedComponents?: ({ name: string } & Movements)[];
  comparative?: unknown;
};
export type RunSummary = {
  id: string; statement: LayoutStatement; layoutId: string | null; layoutCode: string | null; layoutVersion: number | null;
  parameters: { requested: Record<string, unknown>; window: { fromDate?: string; toDate: string }; comparison: { fromDate?: string; toDate: string } | null };
  currency: string; outputHash: string; createdBy: string; createdAt: string;
};
export type Reproduction = { run: RunSummary; matches: boolean; outputHash: string; differences: string[] };

export type RunOptions = { periodId: string; date: string; yearToDate: boolean; compareTo: CompareTo };

// ── API ─────────────────────────────────────────────────────────────────

const base = (entityId: string) => `/api/v1/entities/${encodeURIComponent(entityId)}`;
const headers = (token: string, json = false): Record<string, string> => ({
  ...(json ? { 'Content-Type': 'application/json' } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}),
});
const failure = (response: Response, fallback: string): Promise<ApiError> => readApiError(response, fallback);
async function getJson<T>(url: string, token: string, fallback: string, fetcher: Fetch): Promise<T> {
  const response = await fetcher(url, { headers: headers(token), cache: 'no-store' });
  if (!response.ok) throw await failure(response, fallback);
  return response.json();
}
async function postJson<T>(url: string, token: string, body: unknown, fallback: string, fetcher: Fetch): Promise<T> {
  const response = await fetcher(url, { method: 'POST', headers: headers(token, true), body: JSON.stringify(body) });
  if (!response.ok) throw await failure(response, fallback);
  return response.json();
}

/** The latest version of each layout code the entity can run: its own, else the company template. */
export async function listLayouts(token: string, entityId: string, fetcher: Fetch = fetch): Promise<LayoutSummary[]> {
  return (await getJson<{ layouts: LayoutSummary[] }>(`${base(entityId)}/statement-layouts`, token, 'Unable to load the layouts', fetcher)).layouts;
}
export async function getLayout(token: string, entityId: string, id: string, fetcher: Fetch = fetch): Promise<Layout> {
  return getJson<Layout>(`${base(entityId)}/statement-layouts/${encodeURIComponent(id)}`, token, 'Unable to load the layout', fetcher);
}
/** Saves the layout: a new code, or the next version of an existing one. */
export async function saveLayout(token: string, entityId: string, body: Record<string, unknown>, fetcher: Fetch = fetch): Promise<Layout> {
  return postJson<Layout>(`${base(entityId)}/statement-layouts`, token, body, 'Unable to save the layout', fetcher);
}

/** Saves the layout as the company template every legal entity can run (a new code, or the template's next version). */
export async function saveTemplate(token: string, body: Record<string, unknown>, fetcher: Fetch = fetch): Promise<Layout> {
  return postJson<Layout>('/api/v1/statement-layout-templates', token, body, 'Unable to save the template', fetcher);
}
/** Copies a company template into the entity's own layouts, as it is, recording which template version it came from. */
export async function adoptTemplate(token: string, entityId: string, templateId: string, fetcher: Fetch = fetch): Promise<Layout> {
  return postJson<Layout>(`${base(entityId)}/statement-layouts/from-template`, token, { templateId }, 'Unable to copy the template', fetcher);
}
/** Lines that pick accounts one by one: a template runs on every entity's chart, so it can pick by code range only. */
export function templateBlockers(form: LayoutForm): string[] {
  return form.lines.filter((l) => l.kind === 'ACCOUNTS' && form.keptIds[l.code.trim()]?.length).map((l) => l.code.trim());
}

/** The query (or run body) for a layout statement's options. */
export function runParameters(statement: LayoutStatement, o: RunOptions): Record<string, string | boolean> {
  const p: Record<string, string | boolean> = {};
  if (statement === 'BALANCE_SHEET') {
    if (o.date) p['accountingDate'] = o.date; else if (o.periodId) p['periodId'] = o.periodId;
  } else {
    if (o.periodId) p['periodId'] = o.periodId;
    if (o.yearToDate) p['yearToDate'] = true;
  }
  if (o.compareTo) p['compareTo'] = o.compareTo;
  return p;
}

export async function runLayout(token: string, entityId: string, layout: Pick<LayoutSummary, 'code' | 'statement'>, o: RunOptions, fetcher: Fetch = fetch): Promise<LayoutReport> {
  const query = new globalThis.URLSearchParams(Object.entries(runParameters(layout.statement, o)).map(([k, v]) => [k, String(v)]));
  return getJson<LayoutReport>(`${base(entityId)}/reports/statement-layouts/${encodeURIComponent(layout.code)}?${query}`, token, 'Unable to run the layout', fetcher);
}
export async function saveRun(token: string, entityId: string, layout: Pick<LayoutSummary, 'code' | 'statement'>, o: RunOptions, fetcher: Fetch = fetch): Promise<{ run: RunSummary; report: LayoutReport }> {
  return postJson(`${base(entityId)}/reports/statement-layouts/${encodeURIComponent(layout.code)}/runs`, token, runParameters(layout.statement, o), 'Unable to save the run', fetcher);
}
export async function listRuns(token: string, entityId: string, fetcher: Fetch = fetch): Promise<RunSummary[]> {
  return (await getJson<{ runs: RunSummary[] }>(`${base(entityId)}/statement-runs`, token, 'Unable to load the saved runs', fetcher)).runs;
}
export async function reproduceRun(token: string, entityId: string, runId: string, fetcher: Fetch = fetch): Promise<Reproduction> {
  return postJson(`${base(entityId)}/statement-runs/${encodeURIComponent(runId)}/reproduce`, token, {}, 'Unable to reproduce the run', fetcher);
}

// ── Editing ─────────────────────────────────────────────────────────────

/** A line as the editor holds it: ranges and formula as text. */
export type LineForm = {
  key: string; code: string; label: string; labelAr: string; kind: LineKind; level: number; balance: '' | 'DEBIT' | 'CREDIT';
  ranges: string; formula: string; showAccounts: boolean; cash: '' | 'OPENING' | 'CLOSING'; unclosedEarnings: boolean;
};
export type LayoutForm = {
  code: string; name: string; nameAr: string; statement: LayoutStatement; framework: '' | 'IFRS' | 'IFRS_SMES' | 'LOCAL_GAAP';
  effectiveFrom: string; lines: LineForm[];
  /** Account ids a saved line picks (kept as they were; the editor works by code range). */
  keptIds: Record<string, string[]>;
};

let counter = 0;
export const newKey = () => `line-${Date.now().toString(36)}-${(counter++).toString(36)}`;

/** "1100-1199, 1500" → ranges; a single code is a range of one. Null when a part can't be read. */
export function parseRanges(text: string): { from: string; to: string }[] | null {
  // "2100 – 2499" is one range: join the dash to its codes before splitting on spaces.
  const parts = text.replace(/\s*[-–]\s*/g, '-').split(/[,;\s]+/).map((p) => p.trim()).filter(Boolean);
  const out: { from: string; to: string }[] = [];
  for (const part of parts) {
    const m = /^([^-–]+)(?:\s*[-–]\s*([^-–]+))?$/.exec(part);
    if (!m) return null;
    out.push({ from: m[1]!.trim(), to: (m[2] ?? m[1]!).trim() });
  }
  return out;
}
export const formatRanges = (ranges: { from: string; to: string }[] | undefined) =>
  (ranges ?? []).map((r) => (r.from === r.to ? r.from : `${r.from}-${r.to}`)).join(', ');

/** "+GP -OPEX" or "GP - OPEX" → terms (a term without a sign adds). Null when it can't be read. */
export function parseFormula(text: string): { line: string; sign: 1 | -1 }[] | null {
  const tokens = text.replace(/([+-])/g, ' $1 ').split(/\s+/).filter(Boolean);
  const out: { line: string; sign: 1 | -1 }[] = [];
  let sign: 1 | -1 = 1;
  let pendingSign = false;
  for (const t of tokens) {
    if (t === '+' || t === '-') {
      if (pendingSign) return null;
      sign = t === '-' ? -1 : 1;
      pendingSign = true;
      continue;
    }
    if (!/^[A-Za-z0-9_.-]+$/.test(t)) return null;
    out.push({ line: t, sign });
    sign = 1;
    pendingSign = false;
  }
  return pendingSign ? null : out;
}
export const formatFormula = (terms: { line: string; sign: 1 | -1 }[] | undefined) =>
  (terms ?? []).map((t, i) => `${t.sign === -1 ? '- ' : i === 0 ? '' : '+ '}${t.line}`).join(' ');

export function lineForm(line: LayoutLine): LineForm {
  return {
    key: newKey(), code: line.code, label: line.label, labelAr: line.labelAr ?? '', kind: line.kind, level: line.level ?? 0,
    balance: line.balance ?? '', ranges: formatRanges(line.accountRanges), formula: formatFormula(line.formula),
    showAccounts: line.showAccounts ?? true, cash: line.cash ?? '', unclosedEarnings: line.unclosedEarnings ?? false,
  };
}
export function emptyLine(kind: LineKind = 'ACCOUNTS'): LineForm {
  return { key: newKey(), code: '', label: '', labelAr: '', kind, level: 0, balance: '', ranges: '', formula: '', showAccounts: true, cash: '', unclosedEarnings: false };
}

export function layoutForm(layout: Layout): LayoutForm {
  return {
    code: layout.code, name: layout.name, nameAr: layout.nameAr ?? '', statement: layout.statement,
    framework: (layout.framework ?? '') as LayoutForm['framework'], effectiveFrom: layout.effectiveFrom ?? '',
    lines: layout.lines.map(lineForm),
    keptIds: Object.fromEntries(layout.lines.filter((l) => l.accountIds?.length).map((l) => [l.code, l.accountIds!])),
  };
}

/** What stops the form from being saved, as the editor can tell; the API checks the rest. */
export function layoutFormProblem(form: LayoutForm, locale: Locale = 'en'): Problem | null {
  if (!/^[A-Za-z0-9_.-]+$/.test(form.code.trim())) return problemIn('code', translate(locale, 'sl.pv.code'));
  if (!form.name.trim()) return problemIn('name', translate(locale, 'sl.pv.name'));
  if (form.lines.length === 0) return { text: translate(locale, 'sl.pv.noLines') };
  const codes = new Set<string>();
  for (const [i, l] of form.lines.entries()) {
    const at = l.code ? translate(locale, 'sl.pv.atCode', { n: i + 1, code: l.code }) : translate(locale, 'sl.pv.at', { n: i + 1 });
    if (!/^[A-Za-z0-9_.-]+$/.test(l.code.trim())) return problemIn(`line-${i + 1}-code`, translate(locale, 'sl.pv.lineCode', { at }));
    if (codes.has(l.code.trim())) return problemIn(`line-${i + 1}-code`, translate(locale, 'sl.pv.twice', { at, code: l.code.trim() }));
    codes.add(l.code.trim());
    if (!l.label.trim()) return problemIn(`line-${i + 1}-label`, translate(locale, 'sl.pv.label', { at }));
    if (l.kind === 'ACCOUNTS' && parseRanges(l.ranges) === null) return problemIn(`line-${i + 1}-ranges`, translate(locale, 'sl.pv.ranges', { at }));
    if (l.kind === 'TOTAL' && (parseFormula(l.formula) === null || parseFormula(l.formula)!.length === 0)) return problemIn(`line-${i + 1}-formula`, translate(locale, 'sl.pv.formula', { at }));
  }
  return null;
}

/** The save request for the form (assumes no layoutFormProblem). */
export function layoutRequest(form: LayoutForm): Record<string, unknown> {
  const sided = isSided(form.statement);
  return {
    code: form.code.trim(), statement: form.statement, name: form.name.trim(), nameAr: form.nameAr.trim() || null,
    framework: form.framework || null, effectiveFrom: form.effectiveFrom || null,
    lines: form.lines.map((l) => {
      const line: Record<string, unknown> = { code: l.code.trim(), label: l.label.trim(), labelAr: l.labelAr.trim() || null, kind: l.kind, level: l.level };
      if (l.kind === 'ACCOUNTS') {
        const ranges = parseRanges(l.ranges) ?? [];
        if (ranges.length) line['accountRanges'] = ranges;
        const kept = form.keptIds[l.code.trim()];
        if (kept?.length) line['accountIds'] = kept;
        if (sided) line['balance'] = l.balance || 'DEBIT';
        line['showAccounts'] = l.showAccounts;
        if (form.statement === 'CHANGES_IN_EQUITY' && l.unclosedEarnings) line['unclosedEarnings'] = true;
      }
      if (l.kind === 'TOTAL') line['formula'] = parseFormula(l.formula) ?? [];
      if (l.kind === 'CASH_BALANCE') line['cash'] = l.cash || 'OPENING';
      return line;
    }),
  };
}

const L = (code: string, label: string, kind: LineKind, o: Partial<LayoutLine> = {}): LayoutLine => ({ code, label, labelAr: EXAMPLE_AR[code] ?? null, kind, ...o });

/** Arabic labels of the starter layouts' lines, by line code. */
const EXAMPLE_AR: Record<string, string> = {
  ASSETS: 'الأصول', CA: 'الأصول المتداولة', NCA: 'الأصول غير المتداولة', TA: 'مجموع الأصول',
  LE: 'المطلوبات وحقوق الملكية', CL: 'المطلوبات المتداولة', NCL: 'المطلوبات غير المتداولة', EQ: 'حقوق الملكية',
  PY: 'ربح السنة غير المقفل بعد', TLE: 'مجموع المطلوبات وحقوق الملكية',
  REV: 'الإيرادات', COS: 'تكلفة المبيعات', GP: 'مجمل الربح', OI: 'إيرادات أخرى', OPEX: 'المصروفات التشغيلية',
  OP: 'الربح التشغيلي', FI: 'إيرادات التمويل', FC: 'تكاليف التمويل', PBT: 'الربح قبل الضريبة', TAX: 'ضريبة الدخل', NP: 'ربح الفترة',
  OPEN: 'النقد في بداية الفترة', OPS: 'النقد من الأنشطة التشغيلية', INV: 'النقد من الأنشطة الاستثمارية',
  FIN: 'النقد من الأنشطة التمويلية', NET: 'صافي التغير في النقد', CLOSE: 'النقد في نهاية الفترة',
  CAP: 'رأس المال', RE: 'الأرباح المحتجزة', TOTAL: 'مجموع حقوق الملكية',
};
const R = (...pairs: string[]) => pairs.map((p) => { const [from, to] = p.split('-'); return { from: from!, to: to ?? from! }; });
const F = (text: string) => parseFormula(text)!;

/** A starting layout for the statement, on the IFRS template's code ranges (1xxx assets … 7xxx finance costs and tax). */
export function exampleLayout(statement: LayoutStatement): LayoutForm {
  const lines: Record<LayoutStatement, LayoutLine[]> = {
    BALANCE_SHEET: [
      L('ASSETS', 'Assets', 'HEADING'),
      L('CA', 'Current assets', 'ACCOUNTS', { level: 1, balance: 'DEBIT', accountRanges: R('1100-1499') }),
      L('NCA', 'Non-current assets', 'ACCOUNTS', { level: 1, balance: 'DEBIT', accountRanges: R('1500-1999') }),
      L('TA', 'Total assets', 'TOTAL', { formula: F('CA + NCA') }),
      L('LE', 'Liabilities and equity', 'HEADING'),
      L('CL', 'Current liabilities', 'ACCOUNTS', { level: 1, balance: 'CREDIT', accountRanges: R('2100-2499') }),
      L('NCL', 'Non-current liabilities', 'ACCOUNTS', { level: 1, balance: 'CREDIT', accountRanges: R('2500-2999') }),
      L('EQ', 'Equity', 'ACCOUNTS', { level: 1, balance: 'CREDIT', accountRanges: R('3000-3999') }),
      L('PY', 'Profit for the year, not yet closed', 'ACCOUNTS', { level: 1, balance: 'CREDIT', accountRanges: R('4000-7999'), showAccounts: false }),
      L('TLE', 'Total liabilities and equity', 'TOTAL', { formula: F('CL + NCL + EQ + PY') }),
    ],
    PROFIT_AND_LOSS: [
      L('REV', 'Revenue', 'ACCOUNTS', { balance: 'CREDIT', accountRanges: R('4000-4799') }),
      L('COS', 'Cost of sales', 'ACCOUNTS', { balance: 'DEBIT', accountRanges: R('5000-5999') }),
      L('GP', 'Gross profit', 'TOTAL', { formula: F('REV - COS') }),
      L('OI', 'Other income', 'ACCOUNTS', { balance: 'CREDIT', accountRanges: R('4800-4899') }),
      L('OPEX', 'Operating expenses', 'ACCOUNTS', { balance: 'DEBIT', accountRanges: R('6000-6999') }),
      L('OP', 'Operating profit', 'TOTAL', { formula: F('GP + OI - OPEX') }),
      L('FI', 'Finance income', 'ACCOUNTS', { balance: 'CREDIT', accountRanges: R('4900-4999') }),
      L('FC', 'Finance costs', 'ACCOUNTS', { balance: 'DEBIT', accountRanges: R('7000-7899') }),
      L('PBT', 'Profit before tax', 'TOTAL', { formula: F('OP + FI - FC') }),
      L('TAX', 'Income tax', 'ACCOUNTS', { balance: 'DEBIT', accountRanges: R('7900-7999') }),
      L('NP', 'Profit for the period', 'TOTAL', { formula: F('PBT - TAX') }),
    ],
    CASH_FLOW: [
      L('OPEN', 'Cash at the start of the period', 'CASH_BALANCE', { cash: 'OPENING' }),
      L('OPS', 'Cash from operations', 'ACCOUNTS', { level: 1, accountRanges: R('1200-1499', '2100-2499', '4000-7999') }),
      L('INV', 'Cash from investing', 'ACCOUNTS', { level: 1, accountRanges: R('1500-1999') }),
      L('FIN', 'Cash from financing', 'ACCOUNTS', { level: 1, accountRanges: R('2500-2999', '3000-3999') }),
      L('NET', 'Net change in cash', 'TOTAL', { formula: F('OPS + INV + FIN') }),
      L('CLOSE', 'Cash at the end of the period', 'CASH_BALANCE', { cash: 'CLOSING' }),
    ],
    CHANGES_IN_EQUITY: [
      L('CAP', 'Share capital', 'ACCOUNTS', { accountRanges: R('3100-3199') }),
      L('RE', 'Retained earnings', 'ACCOUNTS', { accountRanges: R('3200-3999'), unclosedEarnings: true }),
      L('TOTAL', 'Total equity', 'TOTAL', { formula: F('CAP + RE') }),
    ],
  };
  const codes: Record<LayoutStatement, string> = { BALANCE_SHEET: 'BS', PROFIT_AND_LOSS: 'PL', CASH_FLOW: 'CF', CHANGES_IN_EQUITY: 'SOCE' };
  return {
    code: codes[statement], name: STATEMENT_LABELS[statement], nameAr: STATEMENT_NAMES_AR[statement], statement, framework: 'IFRS', effectiveFrom: '',
    lines: lines[statement].map(lineForm), keptIds: {},
  };
}
