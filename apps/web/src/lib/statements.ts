/**
 * A customer's or supplier's statement of account (API: GET /entities/:id/customers|suppliers/:id/statement):
 * the balance brought forward, invoices and receipts with the running balance,
 * the closing balance, and how old the open amounts are. StatementScreen
 * (app/ar/statement, app/ap/statement) lays it out for printing or saving as a PDF.
 */
import { readApiError } from './api-error';
import { amountString, parseAmount } from './amounts';
import type { MessageKey } from './i18n';

type Fetch = typeof fetch;

/** The invoiced column's total: invoices, and refunds of credit left on the account. */
export function addedTotal(totals: { invoiced: string; refunded?: string }): string {
  const invoiced = parseAmount(totals.invoiced);
  const refunded = totals.refunded ? parseAmount(totals.refunded) : BigInt(0);
  return invoiced === null || refunded === null ? totals.invoiced : amountString(invoiced + refunded);
}

/** The paid column's total: receipts or payments, and credit notes. */
export function takenOffTotal(totals: { paid: string; credited?: string }): string {
  const paid = parseAmount(totals.paid);
  const credited = totals.credited ? parseAmount(totals.credited) : BigInt(0);
  return paid === null || credited === null ? totals.paid : amountString(paid + credited);
}

export type StatementEntry = {
  type: 'INVOICE' | 'RECEIPT' | 'PAYMENT' | 'CREDIT_NOTE' | 'REFUND';
  id: string;
  number: string;
  date: string;
  dueDate?: string;
  reference?: string | null;
  invoiced: string;
  paid: string;
  balance: string;
};

export const AGE_BUCKETS = ['current', 'days1to30', 'days31to60', 'days61to90', 'over90'] as const;
export type AgeBucket = (typeof AGE_BUCKETS)[number];

export type PartyStatement = {
  party: { id: string; code: string; name: string; nameAr: string | null; taxId: string | null; email: string | null; phone: string | null };
  currency: string;
  from: string;
  to: string;
  openingBalance: string;
  entries: StatementEntry[];
  /** `credited`: posted credit notes in the range (older APIs leave it out); they sit in the paid column. */
  totals: { invoiced: string; paid: string; credited?: string; refunded?: string };
  closingBalance: string;
  ageing: Record<AgeBucket, string> & { unapplied: string; total: string };
};

export type StatementRange = { from: string; to: string; currency?: string | undefined };

/** The month so far: from its first day to today. */
export const defaultRange = (today: string): StatementRange => ({ from: `${today.slice(0, 8)}01`, to: today });

export const AGE_LABEL: Record<AgeBucket, MessageKey> = {
  current: 'stmt.age.current', days1to30: 'stmt.age.1to30', days31to60: 'stmt.age.31to60', days61to90: 'stmt.age.61to90', over90: 'stmt.age.over90',
};

/** A problem with the dates typed, or null. */
export function rangeProblem(range: StatementRange): MessageKey | null {
  const valid = (d: string) => /^\d{4}-\d{2}-\d{2}$/.test(d) && !Number.isNaN(Date.parse(d));
  if (!valid(range.from) || !valid(range.to)) return 'stmt.badDates';
  if (range.from > range.to) return 'stmt.backwards';
  return null;
}

/** Whether an amount string is zero, whatever its decimals. */
export const isZeroAmount = (value: string) => /^-?0*(\.0*)?$/.test(value.trim());

/** Customers (ar) or suppliers (ap). */
export type StatementSide = 'ar' | 'ap';

export function statementHref(side: StatementSide, partyId: string, range?: StatementRange): string {
  const query = new globalThis.URLSearchParams({ party: partyId });
  if (range) { query.set('from', range.from); query.set('to', range.to); }
  if (range?.currency) query.set('currency', range.currency);
  return `/${side}/statement?${query.toString()}`;
}

/** Reads the page address back: the customer or supplier and, when given, the range. */
export function readStatementQuery(search: string, today: string): { partyId: string | null; range: StatementRange } {
  const query = new globalThis.URLSearchParams(search);
  const fallback = defaultRange(today);
  return {
    partyId: query.get('party'),
    range: { from: query.get('from') ?? fallback.from, to: query.get('to') ?? fallback.to, currency: query.get('currency') ?? undefined },
  };
}

export async function getPartyStatement(token: string, entityId: string, side: StatementSide, partyId: string, range: StatementRange, fetcher: Fetch = fetch): Promise<PartyStatement> {
  const query = new globalThis.URLSearchParams({ from: range.from, to: range.to });
  if (range.currency) query.set('currency', range.currency);
  const response = await fetcher(
    `/api/v1/entities/${encodeURIComponent(entityId)}/${side === 'ar' ? 'customers' : 'suppliers'}/${encodeURIComponent(partyId)}/statement?${query.toString()}`,
    { headers: { Authorization: `Bearer ${token}` }, cache: 'no-store' },
  );
  if (!response.ok) throw await readApiError(response, 'Unable to load the statement');
  return response.json();
}
