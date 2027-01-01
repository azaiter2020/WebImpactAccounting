/**
 * Sales quotations (API: /api/v1/entities/:id/sales-quotations): an offer to a
 * customer of items at prices, valid until a date. It posts nothing. Drafted,
 * sent, then accepted (which makes a sales order with the same lines),
 * declined or cancelled. The lines are entered as an order's are.
 */

import { readApiError } from './api-error';
import type { InvoiceEmail } from './ar-ap';
import { translate, type Locale, type MessageKey } from './i18n';
import { emptyOrderLine, orderEditForm, orderFormProblem, orderRequest, type OrderDetail, type OrderForm, type OrderLine } from './orders';
import { problemIn, type Problem } from './form-problem';

type Fetch = typeof fetch;

export type QuotationStatus = 'DRAFT' | 'SENT' | 'ACCEPTED' | 'DECLINED' | 'CANCELLED';
export type Quotation = {
  id: string; quotation_number: string; quotation_date: string; valid_until: string; currency: string;
  subtotal: string; tax_amount: string; total_amount: string; note: string | null; status: QuotationStatus;
  party_id: string; party_name: string; party_code: string; sales_order_id: string | null; sales_order_number: string | null;
  sent_at: string | null; decided_at: string | null; created_at: string; expired: boolean;
};
/** The detail also carries the latest email to the customer (null: never emailed). */
export type QuotationDetail = Quotation & { lines: OrderLine[]; email: InvoiceEmail | null };

/** The form: an order's (number and date are the quotation's) plus its validity and a note to the customer. */
export type QuotationForm = OrderForm & { validUntil: string; note: string;
  /** A new one made for a customer's opportunity (lib/crm.ts). */
  opportunity?: { id: string; number: string; title: string; customerId: string } };

const base = (entityId: string) => `/api/v1/entities/${encodeURIComponent(entityId)}/sales-quotations`;
const headers = (token: string | null, json = false): Record<string, string> =>
  ({ ...(json ? { 'Content-Type': 'application/json' } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}) });

async function call<T>(fetcher: Fetch, url: string, token: string | null, method: string, body: unknown, fallback: string): Promise<T> {
  const response = await fetcher(url, {
    method, headers: headers(token, body !== undefined), ...(body !== undefined ? { body: JSON.stringify(body) } : {}), cache: 'no-store',
  });
  if (!response.ok) throw await readApiError(response, fallback);
  return response.json();
}

export async function listQuotations(token: string | null, entityId: string, fetcher: Fetch = fetch): Promise<Quotation[]> {
  return (await call<{ quotations: Quotation[] }>(fetcher, base(entityId), token, 'GET', undefined, 'Unable to load the quotations')).quotations;
}

export function getQuotation(token: string | null, entityId: string, id: string, fetcher: Fetch = fetch): Promise<QuotationDetail> {
  return call(fetcher, `${base(entityId)}/${encodeURIComponent(id)}`, token, 'GET', undefined, 'Unable to load the quotation');
}

/** Draft a new quotation (key given) or change an open one (id given, no key). */
export function saveQuotation(token: string | null, entityId: string, body: unknown, id: string | null, fetcher: Fetch = fetch): Promise<{ id: string; quotation_number: string }> {
  return id
    ? call(fetcher, `${base(entityId)}/${encodeURIComponent(id)}`, token, 'PUT', body, 'Unable to save the quotation')
    : call(fetcher, base(entityId), token, 'POST', body, 'Unable to save the quotation');
}

export type QuotationAction = 'send' | 'decline' | 'cancel';
export function decideQuotation(token: string | null, entityId: string, id: string, action: QuotationAction, fetcher: Fetch = fetch): Promise<{ status: QuotationStatus }> {
  return call(fetcher, `${base(entityId)}/${encodeURIComponent(id)}/${action}`, token, 'POST', {}, 'Unable to change the quotation');
}

/** Email an open quotation to the customer's address in English or Arabic; a draft becomes sent. */
/** A quotation as the PDF the API prints: the same file its email carries. */
export async function downloadQuotationPdf(token: string | null, entityId: string, id: string, language: 'en' | 'ar', fetcher: Fetch = fetch): Promise<globalThis.Blob> {
  const response = await fetcher(`${base(entityId)}/${encodeURIComponent(id)}/pdf?language=${language}`, { headers: headers(token), cache: 'no-store' });
  if (!response.ok) throw await readApiError(response, 'Unable to make the quotation PDF');
  return response.blob();
}

export function emailQuotation(token: string | null, entityId: string, id: string, language: 'en' | 'ar', fetcher: Fetch = fetch): Promise<InvoiceEmail> {
  return call(fetcher, `${base(entityId)}/${encodeURIComponent(id)}/email`, token, 'POST', { language }, 'Unable to email the quotation');
}

export function acceptQuotation(token: string | null, entityId: string, id: string, body: { orderNumber: string; orderDate: string; idempotencyKey: string }, fetcher: Fetch = fetch,
): Promise<{ salesOrderId: string; orderNumber: string }> {
  return call(fetcher, `${base(entityId)}/${encodeURIComponent(id)}/accept`, token, 'POST', body, 'Unable to accept the quotation');
}

/** A month after the date, the usual validity of an offer: 2026-12-10 -> 2027-01-09. */
export function defaultValidUntil(date: string): string {
  const d = new Date(`${date}T00:00:00Z`);
  if (Number.isNaN(d.getTime())) return '';
  d.setUTCDate(d.getUTCDate() + 30);
  return d.toISOString().slice(0, 10);
}

export function newQuotationForm(today: string, currency: string): QuotationForm {
  return { partyId: '', orderNumber: '', orderDate: today, currency, lines: [emptyOrderLine()], validUntil: defaultValidUntil(today), note: '' };
}

export function quotationEditForm(q: QuotationDetail): QuotationForm {
  const order: OrderForm = orderEditForm({ ...q, order_number: q.quotation_number, order_date: q.quotation_date } as unknown as OrderDetail);
  // A quotation has no delivery date of its own.
  delete order.deliveryDate;
  return { ...order, validUntil: q.valid_until, note: q.note ?? '' };
}

/** What stops the quotation being saved, in the locale, or null. */
export function quotationFormProblem(form: QuotationForm, locale: Locale = 'en', /** A new quotation the series numbers when left empty. */ numbered = false): Problem | null {
  const T = (key: MessageKey) => translate(locale, key);
  if (!form.orderNumber.trim() && !numbered) return problemIn('number', T('quo.problem.number'));
  if (!form.orderDate) return problemIn('date', T('quo.problem.date'));
  if (!form.validUntil) return problemIn('valid', T('quo.problem.validUntil'));
  if (form.validUntil < form.orderDate) return problemIn('valid', T('err.quotation_valid_before_date'));
  return orderFormProblem(form, 'ar', locale, numbered);
}

/** The body of POST (with its key) or PUT (key null). */
export function quotationRequest(form: QuotationForm, idempotencyKey: string | null) {
  const { orderNumber, orderDate, ...order } = orderRequest(form, 'ar', idempotencyKey);
  return {
    ...order, quotationNumber: orderNumber, quotationDate: orderDate, validUntil: form.validUntil,
    ...(form.note.trim() ? { note: form.note.trim() } : {}),
    // Another customer chosen since: it is no longer for the opportunity.
    ...(idempotencyKey && form.opportunity?.customerId === form.partyId ? { opportunityId: form.opportunity.id } : {}),
  };
}

/** What can still be done with it: open ones change, are sent (drafts), accepted, declined or cancelled. */
export function quotationActions(q: Pick<Quotation, 'status' | 'expired'>) {
  const open = q.status === 'DRAFT' || q.status === 'SENT';
  return { edit: open, send: q.status === 'DRAFT', accept: open && !q.expired, decline: open, cancel: open };
}

/** The order number offered on acceptance: the quotation's own, as SO-<number>. */
export const suggestedOrderNumber = (quotationNumber: string) => `SO-${quotationNumber.replace(/^(Q|QT|QUO)-/i, '')}`;
