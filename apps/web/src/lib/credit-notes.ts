/**
 * Credit notes against posted customer and supplier invoices: reading and writing
 * them through the API, the form on the invoice's detail, and the printable note.
 * A note is written as a draft in the invoice's currency, for no more than the
 * invoice's total less its posted credit notes, and posted by someone else. What
 * goes beyond the invoice's open amount is left on the customer's or supplier's
 * account as a credit.
 */
import { amountInWords } from './amount-words';
import { apiErrorOf } from './api-error';
import { amountString, formatAmount, parseAmount } from './amounts';
import { translate, type Locale, type MessageKey } from './i18n';
import type { InvoiceDetail, Kind } from './ar-ap';
import type { PrintParty, PrintSeller } from './invoice-print';

type Fetch = typeof fetch;

export type CreditNote = {
  id: string;
  creditNumber: string;
  invoiceId: string;
  invoiceNumber: string | null;
  partyId: string;
  partyName: string | null;
  supplierReference: string | null;
  creditDate: string;
  reason: string;
  currency: string;
  exchangeRate: string | null;
  subtotal: string;
  taxAmount: string;
  total: string;
  totalFunc: string | null;
  /** Posted: the part taken off the invoice and the credit left on the account (null for a draft). */
  applied?: string | null;
  leftOnAccount?: string | null;
  /** Of what was left on the account, paid back since (older APIs leave it out). */
  refunded?: string | null;
  status: 'DRAFT' | 'POSTED';
  /** Customer notes: a bad debt written off (older APIs leave it out). */
  writeOff?: boolean;
  journalId: string | null;
  createdBy: string;
  postedBy: string | null;
  postedAt: string | null;
  createdAt: string;
};

export type CreditNoteDetail = CreditNote & {
  lines: Array<{ lineNumber: number; description: string | null; quantity: string; unitPrice: string; taxAmount: string; lineTotal: string; accountId: string; projectId?: string; itemId?: string; itemCode?: string }>;
};

const path = (entityId: string, kind: Kind) => `/api/v1/entities/${encodeURIComponent(entityId)}/${kind}-credit-notes`;
const headers = (token: string, json = false): Record<string, string> =>
  ({ ...(json ? { 'Content-Type': 'application/json' } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}) });

async function failure(response: Response, fallback: string): Promise<Error> {
  try {
    const body = await response.json();
    const message = body?.issues?.[0]?.message ?? body?.error;
    if (typeof message === 'string') return apiErrorOf(body, message);
  } catch {
    // Not JSON: use the fallback.
  }
  return new Error(fallback);
}

export async function listCreditNotes(token: string, entityId: string, kind: Kind, invoiceId: string, fetcher: Fetch = fetch): Promise<CreditNote[]> {
  const response = await fetcher(`${path(entityId, kind)}?invoiceId=${encodeURIComponent(invoiceId)}`, { headers: headers(token), cache: 'no-store' });
  if (!response.ok) throw await failure(response, 'Unable to load the credit notes');
  return (await response.json()).creditNotes;
}

export async function getCreditNote(token: string, entityId: string, kind: Kind, id: string, fetcher: Fetch = fetch): Promise<CreditNoteDetail> {
  const response = await fetcher(`${path(entityId, kind)}/${encodeURIComponent(id)}`, { headers: headers(token), cache: 'no-store' });
  if (!response.ok) throw await failure(response, 'Unable to load the credit note');
  return response.json();
}

export async function createCreditNote(token: string, entityId: string, kind: Kind, body: CreditNoteRequest, fetcher: Fetch = fetch) {
  const response = await fetcher(path(entityId, kind), { method: 'POST', headers: headers(token, true), body: JSON.stringify(body) });
  if (!response.ok) throw await failure(response, 'Unable to save the credit note');
  return response.json() as Promise<{ id: string; creditNumber: string; status: string }>;
}

export async function postCreditNote(token: string, entityId: string, kind: Kind, id: string, fetcher: Fetch = fetch) {
  const response = await fetcher(`${path(entityId, kind)}/${encodeURIComponent(id)}/post`, { method: 'POST', headers: headers(token, true), body: '{}' });
  if (!response.ok) throw await failure(response, 'Unable to post the credit note');
  return response.json() as Promise<{ id: string; status: string; journalId: string }>;
}

export async function deleteCreditNote(token: string, entityId: string, kind: Kind, id: string, fetcher: Fetch = fetch): Promise<void> {
  const response = await fetcher(`${path(entityId, kind)}/${encodeURIComponent(id)}`, { method: 'DELETE', headers: headers(token) });
  if (!response.ok) throw await failure(response, 'Unable to delete the credit note');
}

/** The goods sent back waiting for credit on an invoice, and the GRNI account their lines are coded to. */
export type ReturnsToCredit = {
  returns: GoodsReturnToCredit[]; grniAccountId: string | null;
  grniAccount?: { id: string; code: string; nameEn: string; nameAr: string | null } | null;
};

/** Goods sent back after the invoice, not yet on a credit note (supplier invoices). */
export type GoodsReturnToCredit = {
  id: string; movement_number: string; movement_date: string; item_code: string; item_name: string;
  quantity: string; value: string; receipt_number: string; invoice_unit_price: string | null;
};

export async function listReturnsToCredit(token: string, entityId: string, invoiceId: string, fetcher: Fetch = fetch): Promise<ReturnsToCredit> {
  const response = await fetcher(`/api/v1/entities/${entityId}/goods-returns/to-credit?invoiceId=${encodeURIComponent(invoiceId)}`, { headers: headers(token), cache: 'no-store' });
  if (!response.ok) throw await failure(response, 'Unable to load the goods sent back');
  return response.json();
}

/** A stored decimal without trailing zeros ("2.000000" -> "2"), every digit kept. */
const plainNumber = (value: string) => (value.includes('.') ? value.replace(/0+$/, '').replace(/\.$/, '') : value);

/**
 * The credit line for goods sent back: coded to goods received not invoiced, for all that went back, at the
 * invoice's price for them (or their cost, when the invoice line is not found).
 */
export function returnCreditLine(r: GoodsReturnToCredit, grniAccountId: string): CreditLineForm {
  const quantity = parseAmount(plainNumber(r.quantity));
  const value = parseAmount(plainNumber(r.value));
  // Their cost a unit, to the ten-thousandth (half up), when the invoice line is not found.
  const price = r.invoice_unit_price ?? (quantity && value !== null ? amountString((value * BigInt(10000) + quantity / BigInt(2)) / quantity) : '0');
  return {
    description: `${r.movement_number} ${r.item_code}`, quantity: plainNumber(r.quantity), unitPrice: plainNumber(price), taxAmount: '0',
    accountId: grniAccountId, goodsReturnId: r.id, goodsReturnNumber: r.movement_number,
  };
}

/** Who wrote a draft cannot post it. */
export const canPostCreditNote = (note: CreditNote, userId: string | null) => note.status === 'DRAFT' && !!userId && note.createdBy !== userId;

// ---------- The form ----------

export type CreditLineForm = {
  description: string; quantity: string; unitPrice: string; taxAmount: string; accountId: string;
  /** Supplier notes: the goods sent back this line credits (its account and quantity then fixed). */
  goodsReturnId?: string; goodsReturnNumber?: string;
  /** The project whose income or cost the line takes back ('' or absent: none). */
  projectId?: string;
  /** The item the line takes back, one of the invoice's ('' or absent: none; goods sent back: theirs). */
  itemId?: string;
};
export type CreditNoteForm = { creditNumber: string; creditDate: string; reason: string; supplierReference: string; lines: CreditLineForm[] };
export type CreditNoteRequest = {
  invoiceId: string; creditNumber: string; creditDate: string; reason: string; supplierReference?: string; idempotencyKey: string;
  /** Decimal strings, exact (gap G-14). */
  lines: Array<{ description?: string; quantity: string; unitPrice: string; taxAmount: string; accountId: string; goodsReturnId?: string; projectId?: string; itemId?: string }>;
};

/** A new note for the invoice: dated today (or the invoice's date if later), one line on the invoice's first line's account and project. */
export function newCreditNoteForm(invoice: InvoiceDetail, today: string): CreditNoteForm {
  return {
    creditNumber: '', creditDate: today < invoice.invoiceDate ? invoice.invoiceDate : today, reason: '', supplierReference: '',
    lines: [emptyCreditLine(invoice.lines[0]?.accountId ?? '', invoice.lines[0]?.projectId ?? '', invoice.lines[0]?.itemId ?? '')],
  };
}

export const emptyCreditLine = (accountId = '', projectId = '', itemId = ''): CreditLineForm =>
  ({ description: '', quantity: '1', unitPrice: '', taxAmount: '0', accountId, ...(projectId ? { projectId } : {}), ...(itemId ? { itemId } : {}) });

/** The items the invoice's lines name, once each, in line order: what a credit note line can take back. */
export function invoiceItems(invoice: InvoiceDetail): Array<{ id: string; code: string }> {
  const seen = new Map<string, string>();
  for (const l of invoice.lines) if (l.itemId && !seen.has(l.itemId)) seen.set(l.itemId, l.itemCode ?? l.itemId);
  return [...seen].map(([id, code]) => ({ id, code }));
}

const SCALE = BigInt(10000);
const HALF = BigInt(5000);
/** Quantity times price at four decimals, rounded half away from zero, as the API rounds a line. */
function times(quantity: bigint, price: bigint): bigint {
  const product = quantity * price;
  const negative = product < BigInt(0);
  const magnitude = negative ? -product : product;
  const rounded = (magnitude + HALF) / SCALE;
  return negative ? -rounded : rounded;
}

/** The note's total in its currency at four decimals, or null while a figure is not a number. */
export function creditNoteTotal(form: CreditNoteForm): bigint | null {
  let total = BigInt(0);
  for (const l of form.lines) {
    const quantity = parseAmount(l.quantity);
    const price = parseAmount(l.unitPrice);
    const tax = parseAmount(l.taxAmount);
    if (quantity === null || price === null || tax === null) return null;
    total += times(quantity, price) + tax;
  }
  return total;
}

/** What the invoice can still be credited: its total less its posted credit notes. */
export function creditableAmount(invoice: Pick<InvoiceDetail, 'total'>, notes: Array<Pick<CreditNote, 'status' | 'total'>>): string {
  const total = parseAmount(invoice.total) ?? BigInt(0);
  const credited = notes.filter((n) => n.status === 'POSTED').reduce((sum, n) => sum + (parseAmount(n.total) ?? BigInt(0)), BigInt(0));
  const left = total - credited;
  return amountString(left > BigInt(0) ? left : BigInt(0));
}

/** How a note of `total` would split if posted now: taken off the invoice (up to what is open) and left on the account. */
export function creditSplit(total: bigint, open: string): { applied: bigint; leftOnAccount: bigint } {
  const openAmount = parseAmount(open) ?? BigInt(0);
  const applied = total < openAmount ? total : (openAmount > BigInt(0) ? openAmount : BigInt(0));
  return { applied, leftOnAccount: total - applied };
}

/** What stops the form being sent, checked before the API sees it; `creditable` is what the invoice can still be credited. */
export function creditNoteProblem(
  form: CreditNoteForm, invoice: Pick<InvoiceDetail, 'invoiceDate'> & { creditable: string }, numbered = false,
): { key: MessageKey; params?: Record<string, string>; /** The field it is about, when it is about one. */ field?: string } | null {
  // `numbered`: the company numbers these credit notes from a series, so the number may be left empty.
  if (!form.creditNumber.trim() && !numbered) return { key: 'cn.needNumber', field: 'number' };
  if (!/^\d{4}-\d{2}-\d{2}$/.test(form.creditDate)) return { key: 'cn.needDate', field: 'date' };
  if (form.creditDate < invoice.invoiceDate) return { key: 'err.credit_before_invoice', params: { date: invoice.invoiceDate }, field: 'date' };
  if (!form.reason.trim()) return { key: 'cn.needReason', field: 'reason' };
  const noAccount = form.lines.findIndex((l) => !l.accountId);
  if (noAccount >= 0) return { key: 'cn.needAccount', field: `line-${noAccount + 1}-account` };
  for (const [i, l] of form.lines.entries()) {
    const quantity = parseAmount(l.quantity);
    const price = parseAmount(l.unitPrice);
    const tax = parseAmount(l.taxAmount);
    const wrong = quantity === null || quantity <= BigInt(0) ? 'quantity' : price === null || price < BigInt(0) ? 'price' : tax === null || tax < BigInt(0) ? 'tax' : null;
    if (wrong) return { key: 'cn.badLine', field: `line-${i + 1}-${wrong}` };
  }
  const total = creditNoteTotal(form);
  if (total === null || total <= BigInt(0)) return { key: 'err.credit_note_empty' };
  const creditable = parseAmount(invoice.creditable);
  if (creditable !== null && total > creditable) return { key: 'cn.overCreditable', params: { creditable: formatAmount(invoice.creditable) } };
  return null;
}

export function creditNoteRequest(form: CreditNoteForm, invoiceId: string, kind: Kind, idempotencyKey: string): CreditNoteRequest {
  return {
    invoiceId, creditNumber: form.creditNumber.trim(), creditDate: form.creditDate, reason: form.reason.trim(), idempotencyKey,
    ...(kind === 'ap' && form.supplierReference.trim() ? { supplierReference: form.supplierReference.trim() } : {}),
    lines: form.lines.map((l) => ({
      ...(l.description.trim() ? { description: l.description.trim() } : {}),
      quantity: amountString(parseAmount(l.quantity) ?? BigInt(0)), unitPrice: amountString(parseAmount(l.unitPrice) ?? BigInt(0)), taxAmount: amountString(parseAmount(l.taxAmount) ?? BigInt(0)), accountId: l.accountId,
      ...(kind === 'ap' && l.goodsReturnId ? { goodsReturnId: l.goodsReturnId } : {}),
      ...(l.projectId ? { projectId: l.projectId } : {}),
      ...(l.itemId && !l.goodsReturnId ? { itemId: l.itemId } : {}),
    })),
  };
}

// ---------- The printable note ----------

export type CreditNoteDocument = {
  title: MessageKey;
  /** Who the other side is: the customer billed, or the supplier the note came from. */
  partyLabel: MessageKey;
  /** A supplier's credit note: their own number for it. */
  supplierReference: string | null;
  /** A supplier's credit note is the company's record of it: signed by who entered and who approved it. */
  signatures: boolean;
  draft: boolean;
  number: string;
  date: string;
  invoiceNumber: string;
  reason: string;
  currency: string;
  seller: { name: string; details: string[] };
  buyer: { name: string; details: string[] };
  lines: Array<{ number: number; item: string; description: string; quantity: string; unitPrice: string; net: string; tax: string; total: string }>;
  subtotal: string;
  tax: string;
  total: string;
  totalInWords: string | null;
  inBase: { amount: string; currency: string; rate: string } | null;
};

const nonEmpty = (value: string | null | undefined): value is string => !!value && value.trim() !== '';
const isZero = (value: string) => parseAmount(value) === BigInt(0);
function net(lineTotal: string, tax: string): string {
  const total = parseAmount(lineTotal);
  const taxed = parseAmount(tax);
  return total === null || taxed === null ? lineTotal : amountString(total - taxed);
}

/**
 * A customer credit note laid out for the customer, or (ap) a supplier's credit note as the company files
 * it, in either language.
 */
export function creditNoteDocument(note: CreditNoteDetail, seller: PrintSeller, buyer: PrintParty | null, baseCurrency: string, locale: Locale = 'en', kind: Kind = 'ar'): CreditNoteDocument {
  const T = (key: MessageKey, params?: Record<string, string>) => translate(locale, key, params);
  const buyerName = (locale === 'ar' && nonEmpty(buyer?.name_ar) ? buyer.name_ar : buyer?.name) ?? note.partyName ?? '';
  return {
    title: kind === 'ap' ? 'cn.print.apTitle' : isZero(note.taxAmount) ? 'cn.print.title' : 'cn.print.taxTitle',
    partyLabel: kind === 'ap' ? 'apvprint.supplier' : 'print.billTo',
    supplierReference: kind === 'ap' && nonEmpty(note.supplierReference) ? note.supplierReference.trim() : null,
    signatures: kind === 'ap',
    draft: note.status === 'DRAFT',
    number: note.creditNumber,
    date: note.creditDate,
    invoiceNumber: note.invoiceNumber ?? '',
    reason: note.reason,
    currency: note.currency,
    seller: {
      name: seller.legalName || seller.name,
      details: [
        nonEmpty(seller.taxId) ? T('print.taxId', { value: seller.taxId }) : null,
        nonEmpty(seller.registrationNumber) ? T('print.registration', { value: seller.registrationNumber }) : null,
      ].filter(nonEmpty),
    },
    buyer: {
      name: buyerName,
      details: buyer ? [nonEmpty(buyer.tax_id) ? T('print.taxId', { value: buyer.tax_id }) : null, buyer.email ?? null, buyer.phone ?? null].filter(nonEmpty) : [],
    },
    lines: note.lines.map((l) => ({
      number: l.lineNumber,
      item: l.itemCode ?? '',
      description: l.description ?? '',
      quantity: formatAmount(l.quantity, 4).replace(/\.?0+$/, ''),
      unitPrice: formatAmount(l.unitPrice),
      net: formatAmount(net(l.lineTotal, l.taxAmount)),
      tax: formatAmount(l.taxAmount),
      total: formatAmount(l.lineTotal),
    })),
    subtotal: formatAmount(note.subtotal),
    tax: formatAmount(note.taxAmount),
    total: formatAmount(note.total),
    totalInWords: amountInWords(note.total, note.currency, locale),
    inBase: note.currency !== baseCurrency && note.totalFunc && note.exchangeRate
      ? { amount: formatAmount(note.totalFunc), currency: baseCurrency, rate: note.exchangeRate }
      : null,
  };
}

/** The printable page for a customer credit note, or (ap) a supplier's. */
export const creditNotePrintHref = (id: string, kind: Kind = 'ar') => `/${kind}/credit-notes/print?id=${encodeURIComponent(id)}`;
