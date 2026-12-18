/**
 * Sales and purchase orders (API: /api/v1/entities/:id/sales-orders and
 * purchase-orders). An order records what was ordered, from or for whom and at
 * what price; it posts nothing. A sales order line may carry a discount; a
 * purchase order line takes the net price (the API refuses a discount there).
 * Amounts are exact (lib/amounts.ts) and rounded per line as the API does.
 */

import { readApiError } from './api-error';
import { amountString, parseAmount } from './amounts';
import { translate, type Locale, type MessageKey } from './i18n';
import type { Kind } from './ar-ap';

type Fetch = typeof fetch;

export type Order = {
  id: string;
  order_number: string;
  order_date: string;
  currency: string;
  subtotal: string;
  tax_amount: string;
  total_amount: string;
  status: string;
  party_id: string;
  party_name: string;
};

export type OrderLine = {
  line_number: number;
  item_id: string;
  item_code: string;
  item_name: string;
  warehouse_id: string | null;
  quantity: string;
  unit_price: string;
  discount_amount: string;
  tax_amount: string;
  line_total: string;
  /** Purchase orders: how much has been received against the line so far. */
  received_quantity?: string;
};

export type OrderDetail = Order & { lines: OrderLine[] };

/** An item an order line can name. */
export type OrderItem = { id: string; code: string; name: string; is_active: boolean; base_uom?: string };

const PATH: Record<Kind, string> = { ar: 'sales-orders', ap: 'purchase-orders' };
const base = (entityId: string) => `/api/v1/entities/${encodeURIComponent(entityId)}`;

function headers(token: string | null, json = false): Record<string, string> {
  return { ...(json ? { 'Content-Type': 'application/json' } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}) };
}

async function read<T>(url: string, token: string | null, fallback: string, fetcher: Fetch): Promise<T> {
  const response = await fetcher(url, { headers: headers(token), cache: 'no-store' });
  if (!response.ok) throw await readApiError(response, fallback);
  return response.json();
}

export async function listOrders(token: string | null, entityId: string, kind: Kind, fetcher: Fetch = fetch): Promise<Order[]> {
  return (await read<{ orders: Order[] }>(`${base(entityId)}/${PATH[kind]}`, token, 'Unable to load the orders', fetcher)).orders;
}

export function getOrder(token: string | null, entityId: string, kind: Kind, id: string, fetcher: Fetch = fetch): Promise<OrderDetail> {
  return read<OrderDetail>(`${base(entityId)}/${PATH[kind]}/${encodeURIComponent(id)}`, token, 'Unable to load the order', fetcher);
}

export async function createOrder(token: string | null, entityId: string, kind: Kind, body: unknown, fetcher: Fetch = fetch): Promise<{ id: string; order_number: string }> {
  const response = await fetcher(`${base(entityId)}/${PATH[kind]}`, { method: 'POST', headers: headers(token, true), body: JSON.stringify(body) });
  if (!response.ok) throw await readApiError(response, 'Unable to save the order');
  return response.json();
}

/** Replace an open order's header and lines (PUT): the body of orderRequest without its key. */
export async function updateOrder(token: string | null, entityId: string, kind: Kind, id: string, body: unknown, fetcher: Fetch = fetch): Promise<{ id: string; order_number: string }> {
  const response = await fetcher(`${base(entityId)}/${PATH[kind]}/${encodeURIComponent(id)}`, { method: 'PUT', headers: headers(token, true), body: JSON.stringify(body) });
  if (!response.ok) throw await readApiError(response, 'Unable to save the order');
  return response.json();
}

/** A stored decimal as typed text, blank for zero: '5.000000' -> '5', '0.0000' -> ''. */
function typed(value: string | null | undefined, blankZero: boolean): string {
  const text = String(value ?? '');
  const plain = text.includes('.') ? text.replace(/0+$/, '').replace(/\.$/, '') : text;
  return blankZero && Number(plain) === 0 ? '' : plain;
}

/** The form for changing an open order, filled from it. */
export function orderEditForm(order: OrderDetail): OrderForm {
  return {
    partyId: order.party_id,
    orderNumber: order.order_number,
    orderDate: order.order_date,
    currency: order.currency.trim(),
    lines: order.lines.map((l) => ({
      itemId: l.item_id,
      warehouseId: l.warehouse_id ?? '',
      quantity: typed(l.quantity, false),
      unitPrice: typed(l.unit_price, false),
      discountAmount: typed(l.discount_amount, true),
      taxAmount: typed(l.tax_amount, true),
    })),
  };
}

/** Stop a standing order: 'cancel' (nothing received) or, for a purchase order partly received, 'close'. */
export async function endOrder(token: string | null, entityId: string, kind: Kind, id: string, action: 'cancel' | 'close', fetcher: Fetch = fetch): Promise<{ status: string }> {
  const response = await fetcher(`${base(entityId)}/${PATH[kind]}/${encodeURIComponent(id)}/${action}`, { method: 'POST', headers: headers(token, true), body: '{}' });
  if (!response.ok) throw await readApiError(response, action === 'cancel' ? 'Unable to cancel the order' : 'Unable to close the order');
  return response.json();
}

/** How a standing order can be stopped: a purchase order with goods received is closed, any other is cancelled. Null once stopped. */
export function endAction(order: OrderDetail, kind: Kind): 'cancel' | 'close' | null {
  if (order.status !== 'DRAFT') return null;
  return kind === 'ap' && order.lines.some((l) => Number(l.received_quantity ?? 0) > 0) ? 'close' : 'cancel';
}

/** The company's items, active first by code (inactive ones stay for reading old orders). */
export async function listOrderItems(token: string | null, entityId: string, fetcher: Fetch = fetch): Promise<OrderItem[]> {
  const items = (await read<{ items: OrderItem[] }>(`${base(entityId)}/items`, token, 'Unable to load the items', fetcher)).items ?? [];
  return [...items].sort((a, b) => a.code.localeCompare(b.code));
}

// ---------- The form ----------

export type OrderLineForm = { itemId: string; warehouseId: string; quantity: string; unitPrice: string; discountAmount: string; taxAmount: string };
export type OrderForm = { partyId: string; orderNumber: string; orderDate: string; currency: string; lines: OrderLineForm[] };

export const emptyOrderLine = (): OrderLineForm => ({ itemId: '', warehouseId: '', quantity: '1', unitPrice: '', discountAmount: '', taxAmount: '' });

export function newOrderForm(today: string, currency: string): OrderForm {
  return { partyId: '', orderNumber: '', orderDate: today, currency, lines: [emptyOrderLine()] };
}

const FACTOR = BigInt(10000);
/** quantity x price, both in ten-thousandths, rounded half-up to ten-thousandths (as the API does). */
const times = (quantity: bigint, price: bigint) => (quantity * price + FACTOR / BigInt(2)) / FACTOR;

export type OrderTotals = { lines: Array<{ net: bigint; tax: bigint } | null>; subtotal: bigint; tax: bigint; total: bigint };

/** Each line's net (quantity x price - discount) and tax, and the order's totals, in ten-thousandths. Unreadable lines are null. */
export function orderFormTotals(form: OrderForm): OrderTotals {
  const lines = form.lines.map((l) => {
    const quantity = parseAmount(l.quantity);
    const price = parseAmount(l.unitPrice);
    const discount = parseAmount(l.discountAmount);
    const tax = parseAmount(l.taxAmount);
    if (quantity === null || price === null || discount === null || tax === null) return null;
    return { net: times(quantity, price) - discount, tax };
  });
  const subtotal = lines.reduce((sum, l) => sum + (l?.net ?? BigInt(0)), BigInt(0));
  const tax = lines.reduce((sum, l) => sum + (l?.tax ?? BigInt(0)), BigInt(0));
  return { lines, subtotal, tax, total: subtotal + tax };
}

/** What stops the order being saved, in the locale, or null. */
export function orderFormProblem(form: OrderForm, kind: Kind, locale: Locale = 'en'): string | null {
  const T = (key: MessageKey, vars: Record<string, string | number> = {}) => translate(locale, key, vars);
  if (!form.partyId) return T(`arap.${kind}.chooseParty`);
  if (!form.orderNumber.trim()) return T('ord.problem.number');
  if (!form.orderDate) return T('ord.problem.date');
  if (!form.currency) return T('arap.currency');
  if (form.lines.length === 0) return T('arap.addLine');
  const totals = orderFormTotals(form);
  for (const [index, line] of form.lines.entries()) {
    const n = index + 1;
    if (!line.itemId) return T('ord.problem.item', { n });
    const quantity = parseAmount(line.quantity);
    if (quantity === null || quantity <= BigInt(0)) return T('arap.lineQuantity', { n });
    if (parseAmount(line.unitPrice) === null) return T('arap.linePrice', { n });
    const discount = parseAmount(line.discountAmount);
    if (discount === null) return T('ord.problem.discount', { n });
    if (kind === 'ap' && discount > BigInt(0)) return T('err.purchase_order_discount', { line: n });
    if (parseAmount(line.taxAmount) === null) return T('arap.lineTax', { n });
    if ((totals.lines[index]?.net ?? BigInt(0)) < BigInt(0)) return T('err.order_discount_exceeds_line', { line: n });
  }
  return null;
}

/** The body of POST /sales-orders or /purchase-orders (with its key), or of PUT to change one (key null). */
export function orderRequest(form: OrderForm, kind: Kind, idempotencyKey: string | null) {
  const number = (text: string) => Number(amountString(parseAmount(text)!));
  return {
    ...(kind === 'ar' ? { customerId: form.partyId } : { supplierId: form.partyId }),
    orderNumber: form.orderNumber.trim(),
    orderDate: form.orderDate,
    currency: form.currency,
    ...(idempotencyKey !== null ? { idempotencyKey } : {}),
    lines: form.lines.map((l) => ({
      itemId: l.itemId,
      ...(l.warehouseId ? { warehouseId: l.warehouseId } : {}),
      quantity: number(l.quantity),
      unitPrice: number(l.unitPrice),
      taxAmount: number(l.taxAmount),
      ...(kind === 'ar' ? { discountAmount: number(l.discountAmount) } : {}),
    })),
  };
}
