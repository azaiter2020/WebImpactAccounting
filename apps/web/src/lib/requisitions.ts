/**
 * Purchase requisitions (API: /api/v1/entities/:id/purchase-requisitions): a
 * request to buy items, posting nothing. The requester drafts and submits it;
 * someone else approves or rejects it (never the requester); purchasing then
 * orders an approved one as a draft purchase order, choosing the supplier and
 * the prices (the estimates by default).
 */

import { readApiError } from './api-error';
import { amountString, parseAmount } from './amounts';
import { translate, type Locale, type MessageKey } from './i18n';
import { problemIn, type Problem } from './form-problem';

type Fetch = typeof fetch;

export type RequisitionStatus = 'DRAFT' | 'SUBMITTED' | 'APPROVED' | 'REJECTED' | 'ORDERED' | 'CANCELLED';
export type Requisition = {
  id: string; requisition_number: string; request_date: string; needed_by: string | null; purpose: string | null; currency: string;
  estimated_total: string; status: RequisitionStatus; suggested_supplier_id: string | null; suggested_supplier_name: string | null;
  requested_by_id: string; requested_by: string; edited_by_ids?: string[]; created_at: string; submitted_at: string | null;
  decided_by_id: string | null; decided_by: string | null; decided_at: string | null; decision_note: string | null;
  purchase_order_id: string | null; purchase_order_number: string | null;
};
export type RequisitionLine = {
  line_number: number; item_id: string; item_code: string; item_name: string; warehouse_id: string | null; warehouse_code: string | null;
  quantity: string; estimated_price: string | null;
};
export type RequisitionDetail = Requisition & { lines: RequisitionLine[] };

export type RequisitionLineForm = { itemId: string; warehouseId: string; quantity: string; estimatedPrice: string };
export type RequisitionForm = {
  requisitionNumber: string; requestDate: string; neededBy: string; purpose: string; suggestedSupplierId: string; currency: string;
  lines: RequisitionLineForm[];
};

const base = (entityId: string) => `/api/v1/entities/${encodeURIComponent(entityId)}/purchase-requisitions`;
const one = (entityId: string, id: string) => `${base(entityId)}/${encodeURIComponent(id)}`;

async function call<T>(fetcher: Fetch, url: string, token: string | null, method: string, body: unknown, fallback: string): Promise<T> {
  const response = await fetcher(url, {
    method,
    headers: { ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    cache: 'no-store',
  });
  if (!response.ok) throw await readApiError(response, fallback);
  return response.json();
}

export async function listRequisitions(token: string | null, entityId: string, fetcher: Fetch = fetch): Promise<Requisition[]> {
  return (await call<{ requisitions: Requisition[] }>(fetcher, base(entityId), token, 'GET', undefined, 'Unable to load the requisitions')).requisitions;
}

export function getRequisition(token: string | null, entityId: string, id: string, fetcher: Fetch = fetch): Promise<RequisitionDetail> {
  return call(fetcher, one(entityId, id), token, 'GET', undefined, 'Unable to load the requisition');
}

/** Draft a new requisition (key given) or change a draft (id given, no key). */
export function saveRequisition(token: string | null, entityId: string, body: unknown, id: string | null, fetcher: Fetch = fetch,
): Promise<{ id: string; requisition_number: string }> {
  return id
    ? call(fetcher, one(entityId, id), token, 'PUT', body, 'Unable to save the requisition')
    : call(fetcher, base(entityId), token, 'POST', body, 'Unable to save the requisition');
}

export type RequisitionMove = 'submit' | 'cancel' | 'approve' | 'reject';
export function moveRequisition(token: string | null, entityId: string, id: string, move: RequisitionMove, note = '', fetcher: Fetch = fetch,
): Promise<{ status: RequisitionStatus }> {
  return call(fetcher, `${one(entityId, id)}/${move}`, token, 'POST', note.trim() ? { note: note.trim() } : {}, 'Unable to change the requisition');
}

export type OrderPlanBody = {
  supplierId: string; orderNumber: string; orderDate: string; currency: string;
  prices: Array<{ line: number; unitPrice: string; taxAmount: string }>; idempotencyKey: string;
};
export function orderRequisition(token: string | null, entityId: string, id: string, body: OrderPlanBody, fetcher: Fetch = fetch,
): Promise<{ purchaseOrderId: string; orderNumber: string }> {
  return call(fetcher, `${one(entityId, id)}/order`, token, 'POST', body, 'Unable to order the requisition');
}

// ---------- The form ----------

export const emptyRequisitionLine = (): RequisitionLineForm => ({ itemId: '', warehouseId: '', quantity: '1', estimatedPrice: '' });

export function newRequisitionForm(today: string, currency: string): RequisitionForm {
  return { requisitionNumber: '', requestDate: today, neededBy: '', purpose: '', suggestedSupplierId: '', currency, lines: [emptyRequisitionLine()] };
}

export function requisitionEditForm(r: RequisitionDetail): RequisitionForm {
  return {
    requisitionNumber: r.requisition_number, requestDate: r.request_date, neededBy: r.needed_by ?? '', purpose: r.purpose ?? '',
    suggestedSupplierId: r.suggested_supplier_id ?? '', currency: r.currency.trim(),
    lines: r.lines.map((l) => ({
      itemId: l.item_id, warehouseId: l.warehouse_id ?? '', quantity: amountString(parseAmount(trim4(l.quantity)) ?? BigInt(0)),
      estimatedPrice: l.estimated_price === null ? '' : amountString(parseAmount(trim4(l.estimated_price)) ?? BigInt(0)),
    })),
  };
}

/** A stored decimal cut to the 4 decimals parseAmount reads (quantities are kept to 6). */
function trim4(value: string): string {
  const [whole, fraction = ''] = value.split('.');
  return fraction ? `${whole}.${fraction.slice(0, 4)}` : value;
}

const FACTOR = BigInt(10000);
const times = (quantity: bigint, price: bigint) => (quantity * price + FACTOR / BigInt(2)) / FACTOR;

/** The estimate in ten-thousandths: quantity x estimated price per line, rounded; lines with no estimate (or unreadable) count nothing. */
export function requisitionEstimate(lines: RequisitionLineForm[]): bigint {
  return lines.reduce((sum, l) => {
    const quantity = parseAmount(l.quantity);
    const price = l.estimatedPrice.trim() ? parseAmount(l.estimatedPrice) : null;
    return quantity === null || price === null ? sum : sum + times(quantity, price);
  }, BigInt(0));
}

/** What stops the requisition being saved, in the locale, or null. */
export function requisitionFormProblem(form: RequisitionForm, locale: Locale = 'en', /** A new requisition the series numbers when left empty. */ numbered = false): Problem | null {
  const T = (key: MessageKey, vars: Record<string, string | number> = {}) => translate(locale, key, vars);
  if (!form.requisitionNumber.trim() && !numbered) return problemIn('number', T('preq.problem.number'));
  if (!form.requestDate) return problemIn('date', T('preq.problem.date'));
  if (form.neededBy && form.neededBy < form.requestDate) return problemIn('needed', T('err.requisition_needed_before_date'));
  if (!form.currency) return problemIn('currency', T('arap.currency'));
  if (form.lines.length === 0) return { text: T('arap.addLine') };
  for (const [index, line] of form.lines.entries()) {
    const n = index + 1;
    if (!line.itemId) return problemIn(`line-${n}-item`, T('ord.problem.item', { n }));
    const quantity = parseAmount(line.quantity);
    if (quantity === null || quantity <= BigInt(0)) return problemIn(`line-${n}-quantity`, T('arap.lineQuantity', { n }));
    if (line.estimatedPrice.trim() && parseAmount(line.estimatedPrice) === null) return problemIn(`line-${n}-price`, T('arap.linePrice', { n }));
  }
  return null;
}

/** The body of POST (with its key) or PUT (key null): exact decimal strings, empty fields left out. */
export function requisitionRequest(form: RequisitionForm, idempotencyKey: string | null) {
  const number = (text: string) => amountString(parseAmount(text)!);
  return {
    requisitionNumber: form.requisitionNumber.trim(),
    requestDate: form.requestDate,
    ...(form.neededBy ? { neededBy: form.neededBy } : {}),
    ...(form.purpose.trim() ? { purpose: form.purpose.trim() } : {}),
    ...(form.suggestedSupplierId ? { suggestedSupplierId: form.suggestedSupplierId } : {}),
    currency: form.currency,
    ...(idempotencyKey !== null ? { idempotencyKey } : {}),
    lines: form.lines.map((l) => ({
      itemId: l.itemId,
      ...(l.warehouseId ? { warehouseId: l.warehouseId } : {}),
      quantity: number(l.quantity),
      ...(l.estimatedPrice.trim() ? { estimatedPrice: number(l.estimatedPrice) } : {}),
    })),
  };
}

/**
 * What the user may do with it now. The requester (or anyone who may create) changes and
 * submits a draft and cancels it until ordered; someone who may approve and neither made
 * nor changed it approves or rejects a submitted one; a buyer orders an approved one.
 */
export function requisitionActions(r: Pick<Requisition, 'status' | 'requested_by_id' | 'edited_by_ids'>, userId: string | null,
  may: { create: boolean; approve: boolean; order: boolean }) {
  const own = !!userId && (r.requested_by_id === userId || (r.edited_by_ids ?? []).includes(userId));
  return {
    edit: may.create && r.status === 'DRAFT',
    submit: may.create && r.status === 'DRAFT',
    cancel: may.create && (r.status === 'DRAFT' || r.status === 'SUBMITTED' || r.status === 'APPROVED'),
    decide: may.approve && r.status === 'SUBMITTED' && !own,
    ownToDecide: may.approve && r.status === 'SUBMITTED' && own,
    order: may.order && r.status === 'APPROVED',
  };
}

// ---------- Ordering an approved requisition ----------

export type OrderPlan = {
  supplierId: string; orderNumber: string; orderDate: string; currency: string;
  lines: Array<{ line: number; unitPrice: string; taxAmount: string }>;
};

/** The order number offered: the requisition's own, as PO-<number>. */
export const suggestedPurchaseOrderNumber = (requisitionNumber: string) => `PO-${requisitionNumber.replace(/^(PR|REQ|PREQ)-/i, '')}`;

/**
 * The plan offered: the suggested supplier, the requisition's currency, each line at its estimate and no tax.
 * With a purchase order series the number starts empty (the series gives it); otherwise PO-<requisition>.
 */
export function orderPlan(r: RequisitionDetail, today: string, numbered = false): OrderPlan {
  return {
    supplierId: r.suggested_supplier_id ?? '', orderNumber: numbered ? '' : suggestedPurchaseOrderNumber(r.requisition_number), orderDate: today, currency: r.currency.trim(),
    lines: r.lines.map((l) => ({
      line: l.line_number,
      unitPrice: l.estimated_price === null ? '' : amountString(parseAmount(trim4(l.estimated_price)) ?? BigInt(0)),
      taxAmount: '',
    })),
  };
}

/** What stops the order being made, in the locale, or null. */
export function orderPlanProblem(plan: OrderPlan, locale: Locale = 'en', numbered = false): Problem | null {
  const T = (key: MessageKey, vars: Record<string, string | number> = {}) => translate(locale, key, vars);
  if (!plan.supplierId) return problemIn('supplier', T('arap.ap.chooseParty'));
  if (!plan.orderNumber.trim() && !numbered) return problemIn('number', T('ord.problem.number'));
  if (!plan.orderDate) return problemIn('date', T('ord.problem.date'));
  for (const l of plan.lines) {
    if (!l.unitPrice.trim()) return problemIn(`line-${l.line}-price`, T('err.requisition_price_missing', { line: l.line }));
    if (parseAmount(l.unitPrice) === null) return problemIn(`line-${l.line}-price`, T('arap.linePrice', { n: l.line }));
    if (l.taxAmount.trim() && parseAmount(l.taxAmount) === null) return problemIn(`line-${l.line}-tax`, T('arap.lineTax', { n: l.line }));
  }
  return null;
}

/** The order's total in ten-thousandths, from the requisition quantities and the plan prices and taxes. */
export function orderPlanTotal(r: Pick<RequisitionDetail, 'lines'>, plan: OrderPlan): bigint {
  return plan.lines.reduce((sum, p) => {
    const line = r.lines.find((l) => l.line_number === p.line);
    const quantity = line ? parseAmount(trim4(line.quantity)) : null;
    const price = parseAmount(p.unitPrice);
    const tax = p.taxAmount.trim() ? parseAmount(p.taxAmount) : BigInt(0);
    return quantity === null || price === null || tax === null ? sum : sum + times(quantity, price) + tax;
  }, BigInt(0));
}

export function orderPlanRequest(plan: OrderPlan, idempotencyKey: string): OrderPlanBody {
  const number = (text: string) => amountString(parseAmount(text)!);
  return {
    supplierId: plan.supplierId, orderNumber: plan.orderNumber.trim(), orderDate: plan.orderDate, currency: plan.currency,
    prices: plan.lines.map((l) => ({ line: l.line, unitPrice: number(l.unitPrice), taxAmount: l.taxAmount.trim() ? number(l.taxAmount) : '0' })),
    idempotencyKey,
  };
}
