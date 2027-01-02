/**
 * Customer and supplier invoices, receipts and payments (API: /api/v1/entities/:id/
 * ar-invoices, ap-invoices, ar-receipts, ap-payments, cash-accounts).
 *
 * A document in a foreign currency states its exchange rate: typed, or a
 * recorded rate the user chose (its id is sent, so the source is kept). The
 * screens may offer the latest recorded rate, but the user decides; the API
 * never picks one. An invoice's rate can wait until it is posted: the approver
 * gives it then. Amounts are exact (lib/amounts.ts), as the API checks them.
 */

import { ApiError, apiErrorOf } from './api-error';
import { can, type Access } from './access';
import { amountString, convert, parseAmount, parseRate, rateString } from './amounts';
import { translate, type Locale, type MessageKey } from './i18n';
import { priceForItem } from './price-lists';
import { problemIn, type Problem } from './form-problem';

export type Kind = 'ar' | 'ap';

export const KIND_TEXT = {
  ar: {
    party: 'customer', parties: 'customers', Party: 'Customer', invoices: 'Customer invoices', settlement: 'receipt',
    Settlement: 'Receipt', settlements: 'Receipts', partyPath: 'customers', settlementPath: 'ar-receipts', account: 'receivable',
  },
  ap: {
    party: 'supplier', parties: 'suppliers', Party: 'Supplier', invoices: 'Supplier invoices', settlement: 'payment',
    Settlement: 'Payment', settlements: 'Payments', partyPath: 'suppliers', settlementPath: 'ap-payments', account: 'payable',
  },
} as const;

/** payment_term_days: days from invoice to due date; 0 (the default) means none were set. */
export type Party = {
  id: string; code: string; name: string; currency: string | null; account_id: string | null; is_active: boolean; payment_term_days?: number;
  /** Customers: the sales price list they follow, if any. */
  price_list_id?: string | null;
  /** A customer's sales hold, a supplier's payment hold (older APIs leave them out). */
  sales_hold?: boolean; sales_hold_reason?: string | null;
  payment_hold?: boolean; payment_hold_reason?: string | null;
};

/** Why the party is held (a customer's sales hold, a supplier's payment hold), or null when it is not. */
export function heldReason(party: Party | undefined, kind: Kind): string | null {
  if (!party) return null;
  return kind === 'ar'
    ? (party.sales_hold ? party.sales_hold_reason ?? '' : null)
    : (party.payment_hold ? party.payment_hold_reason ?? '' : null);
}

/** The party's payment terms in days, or null when none were set (0). */
export const paymentTerms = (party: Pick<Party, 'payment_term_days'> | undefined): number | null =>
  party?.payment_term_days && party.payment_term_days > 0 ? party.payment_term_days : null;

/** The due date the party's payment terms give an invoice dated `invoiceDate`, or null without terms. */
export function termsDueDate(invoiceDate: string, party: Pick<Party, 'payment_term_days'> | undefined): string | null {
  const days = paymentTerms(party);
  return days === null || !invoiceDate ? null : addDays(invoiceDate, days);
}
export type CashAccount = {
  id: string; code: string; name: string; accountType: string; currency: string; isActive: boolean;
  /** The ledger (asset) account it posts to, and its bank details (older APIs leave them out). */
  glAccountId?: string; bankName?: string | null; iban?: string | null;
};
export type CashAccountForm = { code: string; name: string; accountType: 'CASH' | 'BANK'; currency: string; glAccountId: string; bankName: string; iban: string };

export type Invoice = {
  id: string;
  invoiceNumber: string;
  partyId: string;
  partyName: string;
  supplierReference: string | null;
  invoiceDate: string;
  dueDate: string;
  /** Loaded as an opening balance: the date on the document (invoiceDate is the opening date). */
  originalDate?: string | null;
  currency: string;
  subtotal: string;
  taxAmount: string;
  total: string;
  paid: string;
  open: string;
  status: 'DRAFT' | 'POSTED' | 'PAID';
  exchangeRate: string | null;
  exchangeRateId: string | null;
  totalFunc: string | null;
  journalId: string | null;
  taxAccountId: string | null;
  createdBy: string;
  createdAt: string;
  /** Who last edited the draft (they can't post it either), and when. */
  lastEditedBy?: string | null;
  /** Everyone who edited the draft: none of them can post it. */
  editedByIds?: string[];
  lastEditedAt?: string | null;
  /** A customer invoice posted over the customer's credit limit: who allowed it and the figures then (company currency). */
  creditOverride?: { by: string; at: string; currency: string; limit: string; owed: string; invoice: string; after: string; over: string };
  /** How many files are attached to it (older APIs leave it out). */
  fileCount?: number;
};

export type InvoiceDetail = Invoice & {
  lines: Array<{ taxCodeId?: string; taxCode?: string | null; lineNumber: number; description: string | null; quantity: string; unitPrice: string; discountAmount?: string; taxAmount: string; lineTotal: string; accountId: string;
    /** A supplier invoice line matched to a goods receipt. */
    goodsReceiptId?: string; goodsReceiptNumber?: string | null;
    /** A customer invoice line billing a sales order line. */
    salesOrderLineId?: string; salesOrderNumber?: string | null;
    /** The project the line is income or cost of. */
    projectId?: string;
    /** The item the line sells or buys (a line billing an order line or goods receipt has that one's). */
    itemId?: string; itemCode?: string;
    /** The warehouse its goods leave or enter when the invoice is posted, and the stock movement once it is. */
    warehouseId?: string; warehouseCode?: string; stockMovement?: { id: string; number: string };
    /** The line's income or expense account (older APIs leave it out). */
    account?: { code: string; name: string; nameAr: string | null } | null }>;
  /** `type`: a receipt or payment, or a credit note's credit used here later (older APIs leave it out). */
  /** A customer invoice made from a recurring invoice: which, and for which date. */
  recurringInvoice?: { id: string; code: string; name: string; date: string };
  settlements: Array<{ id: string; number: string; date: string; amount: string; settledFunc: string | null; realizedFx: string; type?: 'RECEIPT' | 'PAYMENT' | 'CREDIT_NOTE'; bouncedOn?: string | null }>;
  /** A customer invoice's latest email to the customer (null: never emailed; older APIs leave it out). */
  email?: InvoiceEmail | null;
  /** A supplier invoice: other invoices from the same supplier for the same total within a week of it (older APIs leave it out). */
  possibleDuplicates?: Array<{ id: string; number: string; supplierReference: string | null; date: string; total: string; status: 'DRAFT' | 'POSTED' | 'PAID' }>;
  /** Its journal and the people, by name (older APIs leave them out). */
  journalNumber?: string | null; createdByName?: string | null; lastEditedByName?: string | null; postedByName?: string | null; postedAt?: string | null;
};

/** An invoice emailed to the customer: to whom, when, by whom, in which language, and how that email stands (PENDING, SENT, FAILED, CANCELLED). */
export type InvoiceEmail = { to: string; at: string; by: { id: string; name: string }; language: 'en' | 'ar'; status: string | null };

export type Settlement = {
  /** A customer receipt's latest email to the customer (null: never emailed; payments and older APIs leave it out). */
  email?: InvoiceEmail | null;
  /** How many files are attached to it (older APIs leave it out). */
  fileCount?: number;
  id: string;
  number: string;
  partyId: string;
  partyName: string;
  date: string;
  currency: string;
  amount: string;
  unapplied: string;
  paymentMethod: string;
  reference: string | null;
  /** Paid by cheque: its number, bank and the date it is drawn for (older APIs leave it out). */
  cheque?: { number: string; bank: string | null; dueDate: string | null } | null;
  /** The cash or bank account it went through; null for an old one not traceable to a single account (older APIs leave it out). */
  cashAccount?: { id: string; code: string; name: string; bankName: string | null } | null;
  exchangeRate: string | null;
  realizedFx: string;
  journalId: string | null;
  createdAt: string;
  allocations: Array<{ invoiceId: string; invoiceNumber: string; amount: string; realizedFx: string }>;
  /** A customer's cheque that came back unpaid: the day, why, and the cash movement that reversed the receipt. */
  bounce?: { date: string; reason: string | null; id: string; number: string; journalId: string | null } | null;
};

/** files: only invoices with attached files, or only those still without. */
export type InvoiceFilter = {
  status?: string | undefined; partyId?: string | undefined; files?: 'with' | 'without' | undefined;
  /** Booked (posted or paid) invoices dated from/to: what the close checklist counts. */
  booked?: true | undefined; from?: string | undefined; to?: string | undefined;
};

const DAY = /^\d{4}-\d{2}-\d{2}$/;

/** The invoices screen showing a filter, for links from other screens (the close checklist). */
export function invoicesHref(kind: Kind, filter: Pick<InvoiceFilter, 'status' | 'files' | 'booked' | 'from' | 'to'>): string {
  const q = new globalThis.URLSearchParams();
  if (filter.status) q.set('status', filter.status);
  if (filter.files) q.set('files', filter.files);
  if (filter.booked) q.set('booked', 'true');
  if (filter.from) q.set('from', filter.from);
  if (filter.to) q.set('to', filter.to);
  return `/${kind}/invoices${q.size ? `?${q}` : ''}`;
}

/** The filter an invoices address asks for (what invoicesHref wrote); anything not understood is left out. */
export function invoiceFilterFromAddress(search: string): InvoiceFilter {
  const p = new globalThis.URLSearchParams(search);
  const status = p.get('status');
  const files = p.get('files'); const from = p.get('from'); const to = p.get('to');
  return {
    ...(status && ['DRAFT', 'POSTED', 'PAID'].includes(status) ? { status } : {}),
    ...(files === 'with' || files === 'without' ? { files } : {}),
    ...(p.get('booked') === 'true' ? { booked: true as const } : {}),
    ...(from && DAY.test(from) ? { from } : {}),
    ...(to && DAY.test(to) ? { to } : {}),
  };
}

type Fetch = typeof fetch;

function headers(token: string, json = false): Record<string, string> {
  return { ...(json ? { 'Content-Type': 'application/json' } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}) };
}

/** The document needs its exchange rate (422 missingRate). */
export class MissingRateError extends ApiError {}
/** The settlement makes a realized gain or loss and the entity has no accounts for it (422). */
export class MissingRealizedAccountsError extends ApiError {}

async function describedFailure(response: Response, fallback: string): Promise<Error> {
  try {
    const body = await response.json();
    const message = body?.issues?.[0]?.message ?? body?.error;
    if (typeof message === 'string') {
      const known = apiErrorOf(body, message);
      if (body?.missingRate) return new MissingRateError(message, known.code, known.details);
      if (body?.missingRealizedFxAccounts) return new MissingRealizedAccountsError(message, known.code, known.details);
      return apiErrorOf(body, message);
    }
  } catch {
    // Not JSON: use the fallback.
  }
  return new Error(fallback);
}

const base = (entityId: string) => `/api/v1/entities/${encodeURIComponent(entityId)}`;

/** With the reply's status, so a screen can tell a list the user may not see from one that failed (useLoads). */
async function failure(response: Response, fallback: string) {
  const error = await describedFailure(response, fallback);
  if (error instanceof ApiError) error.status = response.status;
  return error;
}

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

// ---------- Reading ----------

export async function listParties(token: string, entityId: string, kind: Kind, fetcher: Fetch = fetch): Promise<Party[]> {
  const path = KIND_TEXT[kind].partyPath;
  const body = await getJson<Record<string, Party[]>>(`${base(entityId)}/${path}`, token, `Unable to load the ${path}`, fetcher);
  return body[path] ?? [];
}

/**
 * The customers and suppliers a manual journal line on their control account must name (journals.ts
 * controlKind). A list the user may not read, or that fails, comes back empty: the API still refuses
 * such a line, and says why.
 */
export async function loadControlParties(token: string, entityId: string, access: Access | null, fetcher: Fetch = fetch): Promise<{ customers: Party[]; suppliers: Party[] }> {
  const read = (kind: Kind, allowed: boolean) => (allowed ? listParties(token, entityId, kind, fetcher).catch(() => []) : Promise.resolve([]));
  const [customers, suppliers] = await Promise.all([read('ar', can(access, 'readCustomers')), read('ap', can(access, 'readSuppliers'))]);
  return { customers, suppliers };
}

/** What is missing from a new cash account, or null. The API checks the rest (asset account, its currency, code once). */
export function cashAccountProblem(form: CashAccountForm): 'name' | 'currency' | 'ledger' | null {
  if (!form.name.trim()) return 'name';
  if (!form.currency) return 'currency';
  if (!form.glAccountId) return 'ledger';
  return null;
}

export function createCashAccount(token: string, entityId: string, form: CashAccountForm, fetcher: Fetch = fetch): Promise<{ id: string; code: string }> {
  return postJson(`${base(entityId)}/cash-accounts`, token, {
    code: form.code.trim(), name: form.name.trim(), accountType: form.accountType, currency: form.currency, glAccountId: form.glAccountId,
    ...(form.bankName.trim() ? { bankName: form.bankName.trim() } : {}), ...(form.iban.trim() ? { iban: form.iban.trim() } : {}),
  }, 'Unable to add the cash account', fetcher);
}

/** Rename a cash account, change its bank details, or retire it or bring it back. */
export async function updateCashAccount(
  token: string, entityId: string, id: string, change: { name?: string; bankName?: string | null; iban?: string | null; isActive?: boolean }, fetcher: Fetch = fetch,
): Promise<unknown> {
  const response = await fetcher(`${base(entityId)}/cash-accounts/${encodeURIComponent(id)}`, { method: 'PATCH', headers: headers(token, true), body: JSON.stringify(change) });
  if (!response.ok) throw await failure(response, 'Unable to change the cash account');
  return response.json();
}

export async function listCashAccounts(token: string, entityId: string, fetcher: Fetch = fetch): Promise<CashAccount[]> {
  return (await getJson<{ cashAccounts: CashAccount[] }>(`${base(entityId)}/cash-accounts`, token, 'Unable to load the cash accounts', fetcher)).cashAccounts;
}

/** A receipt taken into, a payment made from, or a transfer to or from one cash or bank account. */
export type CashMovement = {
  kind: 'receipt' | 'payment' | 'transfer_in' | 'transfer_out' | 'bank_in' | 'bank_out' | 'refund_in' | 'refund_out' | 'bounce' | 'void_in' | 'claim_out' | 'advance_out' | 'advance_in' | 'payroll_out' | 'remittance_out' | 'asset_out' | 'asset_in'; id: string; number: string; date: string;
  /** The customer or supplier (also for a refund); for a transfer, the other account; for a bank entry, the income or expense account ("CODE name"). */
  partyName: string;
  amount: string; reference: string | null; paymentMethod: string; journalId: string | null;
};

/** What went through one cash or bank account between two dates (either may be open), in its currency. */
export type CashAccountActivity = {
  cashAccount: { id: string; code: string; name: string; currency: string; bankName: string | null };
  from: string | null; to: string | null;
  broughtForward: string; totalIn: string; totalOut: string; closing: string;
  count: number; entries: CashMovement[]; more: boolean;
};

/** Money into the account: receipts, transfers in, bank interest, refunds from suppliers. */
export const movementIn = (kind: CashMovement['kind']) => kind === 'receipt' || kind.endsWith('_in');

/** Who a movement was with, as a line of the account's activity or its bank reconciliation. */
export function movementParty(e: { kind: CashMovement['kind']; partyName: string }, t: (key: MessageKey, vars?: Record<string, string | number>) => string): string {
  if (e.kind === 'transfer_in') return t('cashact.transferFrom', { account: e.partyName });
  if (e.kind === 'transfer_out') return t('cashact.transferTo', { account: e.partyName });
  if (e.kind === 'refund_in') return t('cashact.refundFrom', { party: e.partyName });
  if (e.kind === 'refund_out') return t('cashact.refundTo', { party: e.partyName });
  if (e.kind === 'bounce') return t('cashact.bouncedFrom', { party: e.partyName });
  if (e.kind === 'void_in') return t('cashact.voidedTo', { party: e.partyName });
  if (e.kind === 'claim_out') return t('cashact.claimTo', { party: e.partyName });
  if (e.kind === 'advance_out') return t('cashact.advanceTo', { party: e.partyName });
  if (e.kind === 'advance_in') return t('cashact.advanceFrom', { party: e.partyName });
  if (e.kind === 'payroll_out') return t('cashact.payrollPaid');
  if (e.kind === 'remittance_out') return t(e.partyName === 'DEDUCTIONS' ? 'cashact.deductionsPaid' : 'cashact.contributionsPaid');
  if (e.kind === 'asset_out') return t('cashact.assetBought', { asset: e.partyName });
  if (e.kind === 'asset_in') return t('cashact.assetSold', { asset: e.partyName });
  return e.partyName;
}

export async function cashAccountActivity(
  token: string, entityId: string, id: string, range: { from?: string | undefined; to?: string | undefined } = {}, fetcher: Fetch = fetch,
): Promise<CashAccountActivity> {
  const query = new globalThis.URLSearchParams();
  if (range.from) query.set('from', range.from);
  if (range.to) query.set('to', range.to);
  const suffix = query.toString() ? `?${query}` : '';
  return getJson<CashAccountActivity>(`${base(entityId)}/cash-accounts/${encodeURIComponent(id)}/activity${suffix}`, token, 'Unable to load the account activity', fetcher);
}

export async function listInvoices(
  token: string, entityId: string, kind: Kind, filter: InvoiceFilter = {}, cursor: string | null = null, fetcher: Fetch = fetch,
): Promise<{ invoices: Invoice[]; nextCursor: string | null }> {
  const query = new globalThis.URLSearchParams({ limit: '50' });
  if (filter.status) query.set('status', filter.status);
  if (filter.partyId) query.set('partyId', filter.partyId);
  if (filter.files) query.set('files', filter.files);
  if (filter.booked) query.set('booked', 'true');
  if (filter.from) query.set('from', filter.from);
  if (filter.to) query.set('to', filter.to);
  if (cursor) query.set('cursor', cursor);
  return getJson(`${base(entityId)}/${kind}-invoices?${query}`, token, 'Unable to load the invoices', fetcher);
}

/** A party's posted, unpaid invoices in a currency, oldest due first: what a receipt or payment can settle. */
export async function listOpenInvoices(
  token: string, entityId: string, kind: Kind, partyId: string, currency: string, fetcher: Fetch = fetch,
): Promise<Invoice[]> {
  const query = new globalThis.URLSearchParams({ open: 'true', partyId, currency, limit: '200' });
  const { invoices } = await getJson<{ invoices: Invoice[] }>(`${base(entityId)}/${kind}-invoices?${query}`, token, 'Unable to load the open invoices', fetcher);
  return [...invoices].sort((a, b) => a.dueDate.localeCompare(b.dueDate) || a.invoiceNumber.localeCompare(b.invoiceNumber));
}

export async function getInvoice(token: string, entityId: string, kind: Kind, id: string, fetcher: Fetch = fetch): Promise<InvoiceDetail> {
  return getJson(`${base(entityId)}/${kind}-invoices/${encodeURIComponent(id)}`, token, 'Unable to load the invoice', fetcher);
}

/** Emails a posted customer invoice to the customer's address, in English or Arabic. */
export async function emailInvoice(token: string, entityId: string, id: string, language: 'en' | 'ar', fetcher: Fetch = fetch): Promise<InvoiceEmail> {
  return postJson(`${base(entityId)}/ar-invoices/${encodeURIComponent(id)}/email`, token, { language }, 'Unable to email the invoice', fetcher);
}

/** A customer invoice as the PDF the API prints, in English or Arabic: the same file its email carries. */
export async function downloadInvoicePdf(token: string, entityId: string, id: string, language: 'en' | 'ar', fetcher: Fetch = fetch): Promise<globalThis.Blob> {
  const response = await fetcher(`${base(entityId)}/ar-invoices/${encodeURIComponent(id)}/pdf?language=${language}`, { headers: headers(token), cache: 'no-store' });
  if (!response.ok) throw await failure(response, 'Unable to make the invoice PDF');
  return response.blob();
}

/**
 * Whether a customer invoice can be emailed now: 'draft' (not posted), 'noAddress' (the customer
 * has no email), 'pending' (an email is waiting to go), or 'ready' (also after an earlier one went).
 */
export function invoiceEmailState(invoice: Pick<InvoiceDetail, 'status' | 'email'>, customerEmail: string | null | undefined): 'draft' | 'noAddress' | 'pending' | 'ready' {
  if (invoice.status === 'DRAFT') return 'draft';
  if (invoice.email?.status === 'PENDING') return 'pending';
  return customerEmail?.trim() ? 'ready' : 'noAddress';
}

export async function listSettlements(
  token: string, entityId: string, kind: Kind, cursor: string | null = null, fetcher: Fetch = fetch,
  /** files: only those with attached files, or only those still without. */
  filter: { files?: 'with' | 'without' | undefined } = {},
): Promise<{ settlements: Settlement[]; nextCursor: string | null }> {
  const query = new globalThis.URLSearchParams({ limit: '50' });
  if (filter.files) query.set('files', filter.files);
  if (cursor) query.set('cursor', cursor);
  const body = await getJson<Record<string, unknown>>(
    `${base(entityId)}/${KIND_TEXT[kind].settlementPath}?${query}`, token, `Unable to load the ${KIND_TEXT[kind].settlement}s`, fetcher,
  );
  return { settlements: (body[kind === 'ar' ? 'receipts' : 'payments'] as Settlement[]) ?? [], nextCursor: (body['nextCursor'] as string | null) ?? null };
}

// ---------- Writing ----------

/** Rates and amounts go to the API as decimal strings, exact (gap G-14). */
export type StatedRate = { exchangeRate?: string; exchangeRateId?: string };

/** A goods receipt a supplier invoice line can still be matched to. */
export type UnmatchedReceipt = {
  id: string; movement_number: string; movement_date: string; item_code: string; item_name: string;
  quantity: string; unit_cost: string | null; value: string | null;
  /** The purchase order it was received against, and that order's supplier (null: received without an order). */
  order_number?: string | null; order_supplier_id?: string | null;
};

/**
 * The receipts a line of this supplier's invoice can name: those received on
 * the supplier's own orders, and those received without an order. The API
 * refuses a receipt made against another supplier's order.
 */
export function receiptsForSupplier(receipts: UnmatchedReceipt[], supplierId: string): UnmatchedReceipt[] {
  return receipts.filter((r) => !r.order_supplier_id || !supplierId || r.order_supplier_id === supplierId);
}

/**
 * Receipts not yet on any invoice line (plus those on the draft being edited), and the
 * goods-received-not-invoiced account a matched line is coded to (null: none set).
 */
export async function listUnmatchedReceipts(
  token: string, entityId: string, invoiceId: string | null = null, fetcher: Fetch = fetch,
): Promise<{ receipts: UnmatchedReceipt[]; grniAccountId: string | null }> {
  const query = invoiceId ? `?invoiceId=${encodeURIComponent(invoiceId)}` : '';
  return getJson(`${base(entityId)}/goods-receipts/unmatched${query}`, token, 'Unable to load the goods receipts', fetcher);
}

export async function createInvoice(token: string, entityId: string, kind: Kind, body: unknown, fetcher: Fetch = fetch) {
  return postJson<{ id: string; invoice_number: string; status: string; exchangeRate: string | null }>(
    `${base(entityId)}/${kind}-invoices`, token, body, 'Unable to save the invoice', fetcher,
  );
}

/** Replaces a draft invoice (the body of create, without the idempotency key). */
export async function updateInvoice(token: string, entityId: string, kind: Kind, id: string, body: unknown, fetcher: Fetch = fetch) {
  const response = await fetcher(`${base(entityId)}/${kind}-invoices/${encodeURIComponent(id)}`, {
    method: 'PUT', headers: headers(token, true), body: JSON.stringify(body),
  });
  if (!response.ok) throw await failure(response, 'Unable to save the invoice');
  return response.json() as Promise<{ id: string; invoice_number: string; status: string; exchangeRate: string | null }>;
}

/** Deletes a draft invoice. */
export async function deleteInvoice(token: string, entityId: string, kind: Kind, id: string, fetcher: Fetch = fetch): Promise<void> {
  const response = await fetcher(`${base(entityId)}/${kind}-invoices/${encodeURIComponent(id)}`, { method: 'DELETE', headers: headers(token) });
  if (!response.ok) throw await failure(response, 'Unable to delete the invoice');
}

/** Posts (approves) an invoice; `rate` when the invoice has none yet. */
/** Posts a draft invoice; `overrideCreditLimit` posts a customer invoice over the customer's credit limit (ar.credit.override). */
export async function postInvoice(
  token: string, entityId: string, kind: Kind, id: string, rate: StatedRate = {}, fetcher: Fetch = fetch, options: { overrideCreditLimit?: boolean } = {},
) {
  return postJson<{ id: string; status: string; journalId: string; exchangeRate: string }>(
    `${base(entityId)}/${kind}-invoices/${encodeURIComponent(id)}/post`, token,
    { ...rate, ...(options.overrideCreditLimit ? { overrideCreditLimit: true } : {}) }, 'Unable to post the invoice', fetcher,
  );
}

/** What a customer owes on posted documents against their credit limit, in the company's currency (limit null: none). */
export type CreditPosition = { currency: string; limit: string | null; owed: string; available: string | null };

export async function getCustomerCredit(token: string, entityId: string, customerId: string, fetcher: Fetch = fetch): Promise<CreditPosition> {
  return getJson(`${base(entityId)}/customers/${encodeURIComponent(customerId)}/credit`, token, 'Unable to load the customer’s credit', fetcher);
}

export async function createSettlement(token: string, entityId: string, kind: Kind, body: unknown, fetcher: Fetch = fetch) {
  return postJson<{ id: string; number: string; status: string; journalId: string; exchangeRate: string; realizedFx: string }>(
    `${base(entityId)}/${KIND_TEXT[kind].settlementPath}`, token, body, `Unable to record the ${KIND_TEXT[kind].settlement}`, fetcher,
  );
}

// ---------- Rates ----------

/** The rate a form states: a typed rate and, when it is a recorded rate left as offered, that rate's id. */
export type RateField = { rate: string; rateId: string | null; recordedRate: string | null };

export const noRate = (): RateField => ({ rate: '', rateId: null, recordedRate: null });

/** What to send for the rate field (nothing for the entity's currency or a blank rate). */
export function statedRate(field: RateField, currency: string, baseCurrency: string): StatedRate {
  if (!currency || currency === baseCurrency || !field.rate.trim()) return {};
  const rate = parseRate(field.rate);
  if (rate === null) return {};
  const asOffered = field.rateId !== null && field.recordedRate !== null && parseRate(field.recordedRate) === rate;
  return { exchangeRate: rateString(rate), ...(asOffered ? { exchangeRateId: field.rateId! } : {}) };
}

export function rateProblem(field: RateField, currency: string, baseCurrency: string, required: boolean, locale: Locale = 'en'): Problem | null {
  if (!currency || currency === baseCurrency) return null;
  if (!field.rate.trim()) return required ? problemIn('rate', translate(locale, 'arap.rateNeeded', { currency, base: baseCurrency })) : null;
  return parseRate(field.rate) === null ? problemIn('rate', translate(locale, 'arap.rateFormat')) : null;
}

// ---------- Invoice form ----------

/**
 * goodsReceiptId: '' for a line not matched to a goods receipt (supplier invoices only).
 * salesOrderLineId: the sales order line a customer invoice line bills, if any.
 */
export type InvoiceLineForm = {
  description: string; quantity: string; unitPrice: string; taxAmount: string; accountId: string; goodsReceiptId: string; salesOrderLineId?: string;
  /** Customer invoices only: an amount off quantity x price, before tax ('' or left out for none). */
  discount?: string;
  /** Its tax code ('' or left out for none): lib/invoice-tax.ts works out the tax from it. */
  taxCodeId?: string;
  /** The project the line is income or cost of ('' or left out for none). */
  projectId?: string;
  /** The item the line sells or buys ('' or left out for none). A line matched to a goods receipt or order line takes that one's. */
  itemId?: string;
  /** For a stock item: the warehouse it leaves or enters on posting, STOCK_SEPARATE, or STOCK_UNSAID while not chosen. Left out: nothing to ask. */
  warehouseId?: string;
};
/** The goods of the line are delivered or received apart from the invoice. */
export const STOCK_SEPARATE = 'separate';
export const STOCK_UNSAID = 'unsaid';
export type InvoiceForm = {
  partyId: string;
  invoiceNumber: string;
  supplierReference: string;
  invoiceDate: string;
  dueDate: string;
  currency: string;
  rate: RateField;
  taxAccountId: string;
  lines: InvoiceLineForm[];
};

export const emptyInvoiceLine = (): InvoiceLineForm => ({ description: '', quantity: '1', unitPrice: '', taxAmount: '', accountId: '', goodsReceiptId: '' });

/**
 * The line matched to a receipt: coded to GRNI and invoicing the whole quantity received.
 * The price stays as typed (the supplier's), or starts at the receipt's unit cost; any
 * difference posts to the price variance account. No receipt ('') unmatches the line.
 */
export function matchLineToReceipt(line: InvoiceLineForm, receipt: UnmatchedReceipt | null, grniAccountId: string): InvoiceLineForm {
  if (!receipt) return { ...line, goodsReceiptId: '', accountId: line.goodsReceiptId ? '' : line.accountId };
  const { itemId: _taken, warehouseId: _moved, ...rest } = line; // the receipt's item is the line's
  return {
    ...rest,
    goodsReceiptId: receipt.id,
    accountId: grniAccountId,
    quantity: plainDecimal(receipt.quantity),
    unitPrice: line.unitPrice.trim() ? line.unitPrice : plainDecimal(receipt.unit_cost),
    description: line.description.trim() ? line.description : `${receipt.movement_number} ${receipt.item_name}`,
  };
}

/** What an invoice line needs of an item to fill itself in. */
export type LineItem = { id: string; name: string; sales_account_id?: string | null; item_type?: string; inventory_account_id?: string | null } & ItemInvoiceDefaults;
/** An item's own tax and purchase accounts and tax codes, in place of the company's (lib/default-accounts.ts; older APIs leave them out). */
export type ItemInvoiceDefaults = {
  sales_tax_account_id?: string | null; sales_tax_code_id?: string | null;
  purchase_account_id?: string | null; purchase_tax_account_id?: string | null; purchase_tax_code_id?: string | null;
};

/** The warehouse a stock item just chosen starts at: the company's only one, else not said yet (nothing to ask without one). */
export function startingWarehouse(item: LineItem | undefined, warehouses: Array<{ id: string; is_active: boolean }>): string | undefined {
  const active = warehouses.filter((w) => w.is_active);
  if (item?.item_type !== 'STOCK' || active.length === 0) return undefined;
  if (!item.inventory_account_id) return STOCK_SEPARATE; // it has no stock account to post to
  return active.length === 1 ? active[0]!.id : STOCK_UNSAID;
}

/** Whether the line's goods move with the invoice. */
export const movesStock = (line: Pick<InvoiceLineForm, 'warehouseId'>) => !!line.warehouseId && line.warehouseId !== STOCK_SEPARATE && line.warehouseId !== STOCK_UNSAID;

/** A line with its warehouse chosen. Goods bought into one are coded to the item's inventory account; taken off, the account is asked for again. */
export function lineWithWarehouse(line: InvoiceLineForm, warehouseId: string | undefined, item: LineItem | undefined, kind: Kind): InvoiceLineForm {
  const { warehouseId: _before, ...rest } = line;
  const next: InvoiceLineForm = { ...rest, ...(warehouseId ? { warehouseId } : {}) };
  if (kind === 'ar') return next;
  if (movesStock(next)) return { ...next, accountId: item?.inventory_account_id ?? '' };
  return movesStock(line) ? { ...next, accountId: '' } : next;
}

/** Items to choose from, by what they are: finished goods, raw materials, the other stock items, services, the rest. */
export const ITEM_GROUPS = ['finished', 'raw', 'stock', 'service', 'other'] as const;
export type ItemGroup = (typeof ITEM_GROUPS)[number];
export function itemGroups<T extends { item_type?: string; production_role?: string | null }>(items: T[]): Array<{ group: ItemGroup; items: T[] }> {
  const groupOf = (i: T): ItemGroup => (i.item_type === 'SERVICE' ? 'service' : i.item_type !== 'STOCK' ? 'other'
    : i.production_role === 'FINISHED_GOOD' ? 'finished' : i.production_role === 'RAW_MATERIAL' ? 'raw' : 'stock');
  return ITEM_GROUPS.map((group) => ({ group, items: items.filter((i) => groupOf(i) === group) })).filter((g) => g.items.length > 0);
}

/**
 * A line once its item is chosen ('' for none). The description takes the item's name when it was
 * empty or still the previous item's name. On a customer invoice the account takes the item's sales
 * account and the price the customer's list price (`prices`, by item) the same way: only when empty
 * or still what the previous item filled in, never over something typed. On a supplier invoice the
 * price likewise from `prices` (the last price paid to the supplier); the account is left alone.
 */
export function lineWithItem(line: InvoiceLineForm, itemId: string, items: LineItem[], kind: Kind, prices: Record<string, string> = {}): InvoiceLineForm {
  const before = items.find((i) => i.id === line.itemId);
  const item = items.find((i) => i.id === itemId);
  const filled = (value: string, previous: string | null | undefined) => !value.trim() || (!!previous && value === previous);
  const next: InvoiceLineForm = { ...line, itemId };
  if (filled(line.description, before?.name)) next.description = item?.name ?? '';
  if (kind === 'ar') {
    if (filled(line.accountId, before?.sales_account_id) && item?.sales_account_id) next.accountId = item.sales_account_id;
    else if (!item && before?.sales_account_id && line.accountId === before.sales_account_id) next.accountId = '';
  }
  if (!line.goodsReceiptId) next.unitPrice = priceForItem({ itemId: line.itemId ?? '', unitPrice: line.unitPrice }, itemId, prices);
  return next;
}

/** Lines with an item and no price yet take the list's price (when the prices arrive after the lines). */
export function fillInvoicePrices(lines: InvoiceLineForm[], prices: Record<string, string>): InvoiceLineForm[] {
  return lines.map((l) => (l.itemId && !l.unitPrice.trim() && prices[l.itemId] !== undefined ? { ...l, unitPrice: prices[l.itemId]! } : l));
}

export function newInvoiceForm(today: string, currency: string): InvoiceForm {
  return {
    partyId: '', invoiceNumber: '', supplierReference: '', invoiceDate: today, dueDate: addDays(today, 30), currency,
    rate: noRate(), taxAccountId: '', lines: [emptyInvoiceLine()],
  };
}

export function addDays(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  if (Number.isNaN(d.getTime())) return date;
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

const FACTOR = BigInt(10000);
/** quantity x price, both in ten-thousandths, rounded half-up to ten-thousandths (as the API does). */
function times(quantity: bigint, price: bigint): bigint {
  return (quantity * price + FACTOR / BigInt(2)) / FACTOR;
}

export type InvoiceTotals = { lines: Array<{ gross: bigint; discount: bigint; net: bigint; tax: bigint } | null>; subtotal: bigint; tax: bigint; total: bigint; valid: boolean };

export function invoiceTotals(form: InvoiceForm): InvoiceTotals {
  const lines = form.lines.map((l) => {
    const quantity = parseAmount(l.quantity);
    const price = parseAmount(l.unitPrice);
    const tax = parseAmount(l.taxAmount);
    const discount = (l.discount ?? '').trim() ? parseAmount(l.discount!) : BigInt(0);
    if (quantity === null || price === null || tax === null || discount === null) return null;
    const gross = times(quantity, price);
    return { gross, discount, net: gross - discount, tax };
  });
  const valid = lines.every((l) => l !== null);
  const subtotal = lines.reduce((sum, l) => sum + (l?.net ?? BigInt(0)), BigInt(0));
  const tax = lines.reduce((sum, l) => sum + (l?.tax ?? BigInt(0)), BigInt(0));
  return { lines, subtotal, tax, total: subtotal + tax, valid };
}

/** The invoice total in the entity's currency at the stated rate, or null without one. */
export function functionalTotal(total: bigint, form: { currency: string; rate: RateField }, baseCurrency: string): bigint | null {
  if (form.currency === baseCurrency) return total;
  const rate = parseRate(form.rate.rate);
  return rate === null ? null : convert(total, rate);
}

/** `numbered`: the company numbers these invoices from a series, so the number may be left empty. */
export function invoiceFormProblem(form: InvoiceForm, kind: Kind, parties: Party[], baseCurrency: string, locale: Locale = 'en', numbered = false): Problem | null {
  const T = (key: MessageKey, vars: Record<string, string | number> = {}) => translate(locale, key, vars);
  const party = parties.find((p) => p.id === form.partyId);
  if (!party) return problemIn('party', T(`arap.${kind}.chooseParty`));
  if (!party.account_id) return problemIn('party', T(`arap.${kind}.noAccount`, { name: party.name }));
  if (!form.invoiceNumber.trim() && !numbered) return problemIn('number', T('arap.invoiceNumber'));
  if (!form.invoiceDate) return problemIn('date', T('arap.invoiceDate'));
  if (!form.dueDate || form.dueDate < form.invoiceDate) return problemIn('due', T('arap.dueDate'));
  if (!form.currency) return problemIn('currency', T('arap.currency'));
  if (form.lines.length === 0) return { text: T('arap.addLine') };
  for (const [index, line] of form.lines.entries()) {
    const n = index + 1;
    if (!line.accountId && line.warehouseId !== STOCK_UNSAID) return problemIn(`line-${n}-account`, T(`arap.${kind}.lineAccount`, { n }));
    if (line.warehouseId === STOCK_UNSAID) return problemIn(`line-${n}-warehouse`, T(`arap.${kind}.lineWarehouse`, { n }));
    const quantity = parseAmount(line.quantity);
    if (quantity === null || quantity <= BigInt(0)) return problemIn(`line-${n}-quantity`, T('arap.lineQuantity', { n }));
    if (parseAmount(line.unitPrice) === null) return problemIn(`line-${n}-price`, T('arap.linePrice', { n }));
    if (parseAmount(line.taxAmount) === null) return problemIn(`line-${n}-tax`, T('arap.lineTax', { n }));
    if ((line.discount ?? '').trim()) {
      const discount = parseAmount(line.discount!);
      const price = parseAmount(line.unitPrice)!;
      if (kind !== 'ar' || discount === null || discount < BigInt(0) || discount > times(quantity, price)) return problemIn(`line-${n}-discount`, T('arap.lineDiscount', { n }));
    }
    if (line.goodsReceiptId && form.lines.findIndex((l) => l.goodsReceiptId === line.goodsReceiptId) !== index) return problemIn(`line-${n}-receipt`, T('arap.receiptTwice', { n }));
  }
  const totals = invoiceTotals(form);
  if (totals.total <= BigInt(0)) return { text: T('arap.totalPositive') };
  if (totals.tax > BigInt(0) && !form.taxAccountId) return problemIn('tax', T('arap.taxAccount'));
  return rateProblem(form.rate, form.currency, baseCurrency, false, locale);
}

/** A stored decimal as typed text: '2.500000' -> '2.5', '100.0000' -> '100'. */
function plainDecimal(value: string | null): string {
  if (!value) return '';
  return value.includes('.') ? value.replace(/0+$/, '').replace(/\.$/, '') : value;
}

/** The form for editing a draft, filled from the invoice. Its stated rate stays (with its recorded-rate id, if any). */
export function invoiceEditForm(invoice: InvoiceDetail): InvoiceForm {
  const rate = plainDecimal(invoice.exchangeRate);
  return {
    partyId: invoice.partyId,
    invoiceNumber: invoice.invoiceNumber,
    supplierReference: invoice.supplierReference ?? '',
    invoiceDate: invoice.invoiceDate,
    dueDate: invoice.dueDate,
    currency: invoice.currency,
    rate: { rate, rateId: invoice.exchangeRateId, recordedRate: invoice.exchangeRateId ? rate : null },
    taxAccountId: invoice.taxAccountId ?? '',
    lines: invoice.lines.map((l) => ({
      description: l.description ?? '',
      quantity: plainDecimal(l.quantity),
      unitPrice: plainDecimal(l.unitPrice),
      ...(l.discountAmount && Number(l.discountAmount) !== 0 ? { discount: plainDecimal(l.discountAmount) } : {}),
      taxAmount: Number(l.taxAmount) === 0 ? '' : plainDecimal(l.taxAmount),
      accountId: l.accountId,
      goodsReceiptId: l.goodsReceiptId ?? '',
      ...(l.salesOrderLineId ? { salesOrderLineId: l.salesOrderLineId } : {}),
      ...(l.taxCodeId ? { taxCodeId: l.taxCodeId } : {}),
      ...(l.projectId ? { projectId: l.projectId } : {}),
      ...(l.itemId && !l.goodsReceiptId && !l.salesOrderLineId ? { itemId: l.itemId } : {}),
      ...(l.warehouseId ? { warehouseId: l.warehouseId } : {}),
    })),
  };
}

/** Whether the invoice can still be edited or deleted: a draft with no journal. */
export function isEditableInvoice(invoice: Invoice): boolean {
  return invoice.status === 'DRAFT' && invoice.journalId === null;
}

/** The body of POST /{ar|ap}-invoices (with the idempotency key) or PUT /{ar|ap}-invoices/:id (null). */
export function invoiceRequest(form: InvoiceForm, kind: Kind, parties: Party[], baseCurrency: string, idempotencyKey: string | null) {
  const party = parties.find((p) => p.id === form.partyId)!;
  const totals = invoiceTotals(form);
  return {
    ...(kind === 'ar' ? { customerId: party.id, arAccountId: party.account_id } : { supplierId: party.id, apAccountId: party.account_id }),
    invoiceNumber: form.invoiceNumber.trim(),
    ...(kind === 'ap' && form.supplierReference.trim() ? { supplierReference: form.supplierReference.trim() } : {}),
    invoiceDate: form.invoiceDate,
    dueDate: form.dueDate,
    currency: form.currency,
    ...(totals.tax > BigInt(0) ? { taxAccountId: form.taxAccountId } : {}),
    ...(idempotencyKey !== null ? { idempotencyKey } : {}),
    lines: form.lines.map((l) => ({
      ...(l.description.trim() ? { description: l.description.trim() } : {}),
      quantity: amountString(parseAmount(l.quantity)!),
      unitPrice: amountString(parseAmount(l.unitPrice)!),
      ...(kind === 'ar' && (l.discount ?? '').trim() && parseAmount(l.discount!)! > BigInt(0) ? { discountAmount: amountString(parseAmount(l.discount!)!) } : {}),
      taxAmount: amountString(parseAmount(l.taxAmount)!),
      ...(l.taxCodeId ? { taxCodeId: l.taxCodeId } : {}),
      accountId: l.accountId,
      ...(kind === 'ap' && l.goodsReceiptId ? { goodsReceiptId: l.goodsReceiptId } : {}),
      ...(kind === 'ar' && l.salesOrderLineId ? { salesOrderLineId: l.salesOrderLineId } : {}),
      ...(l.projectId ? { projectId: l.projectId } : {}),
      ...(l.itemId && !(kind === 'ap' && l.goodsReceiptId) && !(kind === 'ar' && l.salesOrderLineId) ? { itemId: l.itemId } : {}),
      ...(movesStock(l) ? { warehouseId: l.warehouseId } : {}),
    })),
    ...statedRate(form.rate, form.currency, baseCurrency),
  };
}

/** Whether this user may post the invoice: a draft they neither entered nor edited (segregation of duties). */
export function canPostInvoice(invoice: Invoice, userId: string | null): boolean {
  return invoice.status === 'DRAFT' && (userId === null || (invoice.createdBy !== userId && invoice.lastEditedBy !== userId
    && !invoice.editedByIds?.includes(userId)));
}

// ---------- Receipt / payment form ----------

export type SettlementForm = {
  partyId: string;
  number: string;
  date: string;
  cashAccountId: string;
  amount: string;
  rate: RateField;
  paymentMethod: string;
  reference: string;
  /** By cheque: its number (needed), bank and the date it is drawn for ('' for none). */
  chequeNumber?: string; chequeBank?: string; chequeDueDate?: string;
  /** Allocated amount per open invoice id (blank: none). */
  allocations: Record<string, string>;
};

/** What a credit balance brought in with the opening balances has for a method: no cash moved, so there is no voucher to print. */
export const OPENING_METHOD = 'OPENING_BALANCE';
export const PAYMENT_METHODS = ['BANK_TRANSFER', 'CHEQUE', 'CASH', 'CARD'] as const;
export const PAYMENT_METHOD_TEXT: Record<string, string> = { BANK_TRANSFER: 'Bank transfer', CHEQUE: 'Cheque', CASH: 'Cash', CARD: 'Card', OPENING_BALANCE: 'Opening balance' };
/** A payment method in words, in the language. */
export const paymentMethodLabel = (method: string, locale: Locale = 'en') =>
  (Object.hasOwn(PAYMENT_METHOD_TEXT, method) ? translate(locale, `arap.method.${method}` as MessageKey) : method);

export function newSettlementForm(today: string): SettlementForm {
  return { partyId: '', number: '', date: today, cashAccountId: '', amount: '', rate: noRate(), paymentMethod: 'BANK_TRANSFER', reference: '', allocations: {} };
}

/**
 * Where a bank statement line that the books do not hold yet is recorded: money
 * in as a customer receipt, money out as a supplier payment, the form filled in
 * from the line (the party is left to choose).
 */
export function settlementHref(cashAccountId: string, line: { id?: string; lineNumber: number; date: string; reference: string | null; amount: string; description?: string | null }, statementId?: string): string {
  const negative = line.amount.trim().startsWith('-');
  const amount = line.amount.trim().replace(/^[-+]/, '').replace(/(\.\d*?)0+$/, '$1').replace(/\.$/, '');
  const query = new globalThis.URLSearchParams({ new: '1', cashAccountId, amount, date: line.date, line: String(line.lineNumber) });
  if (line.reference) query.set('reference', line.reference.slice(0, 255));
  if (statementId) query.set('statement', statementId);
  if (line.description) query.set('text', line.description.slice(0, 200));
  if (line.id) query.set('lineId', line.id);
  return `${negative ? '/ap/payments' : '/ar/receipts'}?${query}`;
}

/** The receipt or payment form an address asks to begin (see settlementHref), or null. */
export function settlementFromAddress(search: string, today: string): { form: SettlementForm; line: number | null; back: string | null; text: string; lineId: string | null } | null {
  const query = new globalThis.URLSearchParams(search);
  if (query.get('new') !== '1') return null;
  const form = newSettlementForm(today);
  const cash = query.get('cashAccountId') ?? '';
  if (/^[0-9a-f-]{36}$/i.test(cash)) form.cashAccountId = cash;
  const amount = query.get('amount') ?? '';
  if (/^\d+(\.\d+)?$/.test(amount)) form.amount = amount;
  const date = query.get('date') ?? '';
  if (/^\d{4}-\d{2}-\d{2}$/.test(date)) form.date = date;
  form.reference = (query.get('reference') ?? '').slice(0, 255);
  const line = Number(query.get('line'));
  // The bank statement the line is on, to go back to once it is recorded.
  const statement = query.get('statement') ?? '';
  const back = form.cashAccountId && /^[0-9a-f-]{36}$/i.test(statement)
    ? `/cash/bank?account=${encodeURIComponent(form.cashAccountId)}&statement=${encodeURIComponent(statement)}` : null;
  return { form, line: Number.isInteger(line) && line > 0 ? line : null, back, text: (query.get('text') ?? '').slice(0, 200),
    lineId: /^[0-9a-f-]{36}$/i.test(query.get('lineId') ?? '') ? query.get('lineId') : null };
}

/**
 * The one active customer or supplier whose name a bank line's description
 * holds as whole words ("Ali Zaiter transfer" -> Ali Zaiter), or null when none
 * or more than one does. Names under four letters are not guessed from.
 */
export function partyNamedIn(parties: readonly Party[], text: string): Party | null {
  const words = (v: string) => v.toLocaleLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean).join(' ');
  const haystack = ` ${words(text)} `;
  if (haystack.trim() === '') return null;
  const found = parties.filter((p) => {
    if (!p.is_active) return false;
    const name = words(p.name);
    return name.replace(/ /g, '').length >= 4 && haystack.includes(` ${name} `);
  });
  return found.length === 1 ? found[0]! : null;
}

/** Spreads the amount over the open invoices, oldest due first. */
/**
 * The open invoices a bank line points to, and the amount set against each:
 * those whose number (or, for a supplier's, their own reference) the line's
 * words hold, oldest due first; failing that, the only open invoice of exactly
 * the amount. Null when neither, or when the amount is not a number.
 */
export function invoicesNamedIn(open: readonly Invoice[], text: string, amountText: string):
  { allocations: Record<string, string>; invoices: Invoice[]; why: 'named' | 'amount' } | null {
  const amount = parseAmount(amountText);
  if (amount === null || amount <= BigInt(0)) return null;
  const token = (v: string) => v.toLocaleUpperCase().replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '');
  // Whole words, and their parts either side of a slash ("INV-1/INV-2"), so "SUP/88" still reads as one.
  const words = new Set(text.split(/[\s,;|]+/).flatMap((w) => [w, ...w.split('/')]).map(token).filter((w) => w.length >= 3));
  const named = open.filter((i) => words.has(token(i.invoiceNumber)) || (i.supplierReference && words.has(token(i.supplierReference))));
  if (named.length > 0) {
    const allocations = autoAllocate(amountString(amount), [...named]);
    return { allocations, invoices: named.filter((i) => allocations[i.id]), why: 'named' };
  }
  const exact = open.filter((i) => parseAmount(i.open) === amount);
  return exact.length === 1 ? { allocations: { [exact[0]!.id]: amountString(amount) }, invoices: [exact[0]!], why: 'amount' } : null;
}

export function autoAllocate(amountText: string, open: Invoice[]): Record<string, string> {
  let left = parseAmount(amountText) ?? BigInt(0);
  const allocations: Record<string, string> = {};
  for (const invoice of open) {
    if (left <= BigInt(0)) break;
    const due = parseAmount(invoice.open) ?? BigInt(0);
    const take = due < left ? due : left;
    if (take > BigInt(0)) allocations[invoice.id] = amountString(take);
    left -= take;
  }
  return allocations;
}

export type SettlementPreview = {
  amount: bigint;
  allocated: bigint;
  unapplied: bigint;
  /** In the entity's currency, at the document's rate (null without a rate). */
  amountFunc: bigint | null;
  /** Realized gain (positive) or loss per invoice and in all, before the last-cent rounding the server applies. */
  realized: Array<{ invoiceId: string; realized: bigint }> | null;
  realizedTotal: bigint | null;
};

export function settlementPreview(kind: Kind, form: SettlementForm, open: Invoice[], currency: string, baseCurrency: string): SettlementPreview {
  const amount = parseAmount(form.amount) ?? BigInt(0);
  const entries = open
    .map((invoice) => ({ invoice, allocated: parseAmount(form.allocations[invoice.id] ?? '') ?? BigInt(0) }))
    .filter((e) => e.allocated > BigInt(0));
  const allocated = entries.reduce((sum, e) => sum + e.allocated, BigInt(0));
  const rate = currency === baseCurrency ? parseRate('1') : parseRate(form.rate.rate);
  if (rate === null) return { amount, allocated, unapplied: amount - allocated, amountFunc: null, realized: null, realizedTotal: null };
  const realized = entries.map(({ invoice, allocated: a }) => {
    const atInvoice = convert(a, parseRate(invoice.exchangeRate ?? '1') ?? rate);
    const atDocument = convert(a, rate);
    return { invoiceId: invoice.id, realized: kind === 'ar' ? atDocument - atInvoice : atInvoice - atDocument };
  });
  return {
    amount, allocated, unapplied: amount - allocated, amountFunc: convert(amount, rate),
    realized, realizedTotal: realized.reduce((sum, r) => sum + r.realized, BigInt(0)),
  };
}

export function settlementFormProblem(
  kind: Kind, form: SettlementForm, open: Invoice[], cashAccount: CashAccount | undefined, baseCurrency: string, locale: Locale = 'en',
  /** The company numbers these when the number is left empty. */ numbered = false,
): Problem | null {
  const T = (key: MessageKey, vars: Record<string, string | number> = {}) => translate(locale, key, vars);
  if (!form.partyId) return problemIn('party', T(`arap.${kind}.chooseParty`));
  if (!form.number.trim() && !numbered) return problemIn('number', T(`arap.${kind}.settlementNumber`));
  if (!form.date) return problemIn('date', T('arap.date'));
  if (!cashAccount) return problemIn('cash', T('arap.cashAccount'));
  const amount = parseAmount(form.amount);
  if (amount === null || amount <= BigInt(0)) return problemIn('amount', T('arap.amount'));
  for (const invoice of open) {
    const text = form.allocations[invoice.id] ?? '';
    const allocated = parseAmount(text);
    if (allocated === null) return problemIn(`allocate-${invoice.id}`, T('arap.allocationFormat', { number: invoice.invoiceNumber }));
    if (allocated > (parseAmount(invoice.open) ?? BigInt(0))) return problemIn(`allocate-${invoice.id}`, T('arap.allocationOver', { number: invoice.invoiceNumber, open: invoice.open }));
  }
  const preview = settlementPreview(kind, form, open, cashAccount.currency, baseCurrency);
  if (preview.allocated > amount) return problemIn('amount', T(`arap.${kind}.overAllocated`));
  if (!form.paymentMethod.trim()) return problemIn('method', T('arap.method'));
  if (form.paymentMethod === 'CHEQUE' && !(form.chequeNumber ?? '').trim()) return problemIn('cheque-number', T('arap.chequeNumber'));
  return rateProblem(form.rate, cashAccount.currency, baseCurrency, true, locale);
}

/** The body of POST /ar-receipts or /ap-payments. */
export function settlementRequest(kind: Kind, form: SettlementForm, cashAccount: CashAccount, baseCurrency: string, idempotencyKey: string) {
  const allocations = Object.entries(form.allocations)
    .map(([invoiceId, text]) => ({ invoiceId, amount: parseAmount(text) ?? BigInt(0) }))
    .filter((a) => a.amount > BigInt(0))
    .map((a) => ({ invoiceId: a.invoiceId, amount: amountString(a.amount) }));
  return {
    ...(kind === 'ar'
      ? { customerId: form.partyId, receiptNumber: form.number.trim(), receiptDate: form.date }
      : { supplierId: form.partyId, paymentNumber: form.number.trim(), paymentDate: form.date }),
    currency: cashAccount.currency,
    amount: amountString(parseAmount(form.amount)!),
    paymentMethod: form.paymentMethod,
    ...(form.reference.trim() ? { reference: form.reference.trim() } : {}),
    ...(form.paymentMethod === 'CHEQUE' && (form.chequeNumber ?? '').trim() ? {
      cheque: {
        number: form.chequeNumber!.trim(),
        ...((form.chequeBank ?? '').trim() ? { bank: form.chequeBank!.trim() } : {}),
        ...(form.chequeDueDate ? { dueDate: form.chequeDueDate } : {}),
      },
    } : {}),
    cashAccountId: cashAccount.id,
    allocations,
    idempotencyKey,
    ...statedRate(form.rate, cashAccount.currency, baseCurrency),
  };
}

export const STATUS_TEXT: Record<string, string> = { DRAFT: 'Draft', POSTED: 'Posted', PAID: 'Paid' };
/** An invoice status in words, in the language. */
export const invoiceStatusLabel = (status: string, locale: Locale = 'en') =>
  (Object.hasOwn(STATUS_TEXT, status) ? translate(locale, `arap.status.${status}` as MessageKey) : status);
