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
import { newInvoiceForm, type ItemInvoiceDefaults, type InvoiceEmail, type InvoiceForm, type Kind } from './ar-ap';
import { problemIn, type Problem } from './form-problem';

type Fetch = typeof fetch;

export type Order = {
  id: string;
  order_number: string;
  order_date: string;
  /** When the goods are expected; null when the order names no day. */
  delivery_date?: string | null;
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
  /** The line's id (both kinds); sales orders: what invoices (drafts included) bill of it, and the item's sales account. */
  id?: string;
  invoiced_quantity?: string;
  sales_account_id?: string | null;
  /** Sales orders: how much has been delivered from stock against the line so far. */
  delivered_quantity?: string;
};

/** The order's latest email to the supplier or customer (null: never emailed). */
export type OrderDetail = Order & { lines: OrderLine[]; email?: InvoiceEmail | null };

/** An item an order line can name. */
export type OrderItem = { id: string; code: string; name: string; is_active: boolean; base_uom?: string; sales_account_id?: string | null;
  item_type?: string; production_role?: string | null; inventory_account_id?: string | null } & ItemInvoiceDefaults;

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

/** Email an open order to the other party's address in English or Arabic: a purchase order to the supplier, an order confirmation to the customer. */
export async function emailOrder(token: string | null, entityId: string, kind: Kind, id: string, language: 'en' | 'ar', fetcher: Fetch = fetch): Promise<InvoiceEmail> {
  const response = await fetcher(`${base(entityId)}/${PATH[kind]}/${encodeURIComponent(id)}/email`, { method: 'POST', headers: headers(token, true), body: JSON.stringify({ language }) });
  if (!response.ok) throw await readApiError(response, 'Unable to email the order');
  return response.json();
}

/** A purchase order (ap) or sales order confirmation (ar) as the PDF the API prints: the same file its email carries. */
export async function downloadOrderPdf(token: string | null, entityId: string, kind: Kind, id: string, language: 'en' | 'ar', fetcher: Fetch = fetch): Promise<globalThis.Blob> {
  const response = await fetcher(`${base(entityId)}/${PATH[kind]}/${encodeURIComponent(id)}/pdf?language=${language}`, { headers: headers(token), cache: 'no-store' });
  if (!response.ok) throw await readApiError(response, 'Unable to make the order PDF');
  return response.blob();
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
    deliveryDate: order.delivery_date ?? '',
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

const Q = BigInt(1_000_000);
/** A stored quantity (up to 6 decimals) in millionths; anything else is null. */
function millionths(text: string | null | undefined): bigint | null {
  const match = /^(\d+)(?:\.(\d{0,6}))?$/.exec(String(text ?? '0').trim());
  return match ? BigInt(match[1]!) * Q + BigInt((match[2] ?? '').padEnd(6, '0') || '0') : null;
}
const quantityText = (m: bigint) => {
  const fraction = (m % Q).toString().padStart(6, '0').replace(/0+$/, '');
  return `${m / Q}${fraction ? `.${fraction}` : ''}`;
};

/** What of a sales order line is still to invoice, in millionths. */
export function leftToInvoice(line: OrderLine): bigint {
  const left = (millionths(line.quantity) ?? BigInt(0)) - (millionths(line.invoiced_quantity) ?? BigInt(0));
  return left > BigInt(0) ? left : BigInt(0);
}

/**
 * A customer invoice form billing what is left of a sales order: each line's
 * remaining quantity at the order's unit price, with its share of the line's
 * discount and tax, coded to the item's sales account. Billing a whole line
 * takes all of its discount and tax, so the invoice matches the order exactly.
 * inexact: billing part of a line, a share that does not divide to 4 decimals
 * was rounded, so the invoices can differ from the order by a fraction.
 */
export function invoiceFromOrder(order: OrderDetail, today: string): { form: InvoiceForm; inexact: boolean } {
  let inexact = false;
  const lines = order.lines.flatMap((l) => {
    const left = leftToInvoice(l);
    const ordered = millionths(l.quantity);
    const price = parseAmount(trim4(l.unit_price));
    const discount = parseAmount(trim4(l.discount_amount ?? '0'));
    const tax = parseAmount(trim4(l.tax_amount));
    if (left === BigInt(0) || !ordered || price === null || discount === null || tax === null || !l.id) return [];
    // Amounts are ten-thousandths, quantities millionths: a share is amount x left / ordered.
    const half = ordered / BigInt(2);
    const share = (amount: bigint) => {
      if ((amount * left) % ordered !== BigInt(0)) inexact = true;
      return (amount * left + half) / ordered;
    };
    const discountShare = share(discount);
    const taxShare = share(tax);
    return [{
      description: `${l.item_code} ${l.item_name}`,
      quantity: quantityText(left),
      unitPrice: amountString(price),
      ...(discountShare > BigInt(0) ? { discount: amountString(discountShare) } : {}),
      taxAmount: taxShare === BigInt(0) ? '' : amountString(taxShare),
      accountId: l.sales_account_id ?? '',
      goodsReceiptId: '',
      salesOrderLineId: l.id,
    }];
  });
  return { form: { ...newInvoiceForm(today, order.currency.trim()), partyId: order.party_id, lines }, inexact };
}

/** A stored amount cut to the 4 decimals parseAmount reads ('12.3400' stays; NUMERIC(19,4) never has more). */
function trim4(value: string): string {
  const [whole, fraction = ''] = String(value).split('.');
  return fraction ? `${whole}.${fraction.slice(0, 4)}` : String(whole);
}

/** Stop a standing order: 'cancel' (nothing received) or, for a purchase order partly received, 'close'. */
export async function endOrder(token: string | null, entityId: string, kind: Kind, id: string, action: 'cancel' | 'close', fetcher: Fetch = fetch): Promise<{ status: string }> {
  const response = await fetcher(`${base(entityId)}/${PATH[kind]}/${encodeURIComponent(id)}/${action}`, { method: 'POST', headers: headers(token, true), body: '{}' });
  if (!response.ok) throw await readApiError(response, action === 'cancel' ? 'Unable to cancel the order' : 'Unable to close the order');
  return response.json();
}

/** How a standing order can be stopped: one with goods received, delivered or invoiced is closed, any other is cancelled. Null once stopped. */
export function endAction(order: OrderDetail, kind: Kind): 'cancel' | 'close' | null {
  if (order.status !== 'DRAFT') return null;
  const started = kind === 'ap'
    ? order.lines.some((l) => Number(l.received_quantity ?? 0) > 0)
    : order.lines.some((l) => Number(l.invoiced_quantity ?? 0) > 0 || Number(l.delivered_quantity ?? 0) > 0);
  return started ? 'close' : 'cancel';
}

/** The company's items, active first by code (inactive ones stay for reading old orders). */
export async function listOrderItems(token: string | null, entityId: string, fetcher: Fetch = fetch): Promise<OrderItem[]> {
  const items = (await read<{ items: OrderItem[] }>(`${base(entityId)}/items`, token, 'Unable to load the items', fetcher)).items ?? [];
  return [...items].sort((a, b) => a.code.localeCompare(b.code));
}

// ---------- The form ----------

export type OrderLineForm = { itemId: string; warehouseId: string; quantity: string; unitPrice: string; discountAmount: string; taxAmount: string };
export type OrderForm = { partyId: string; orderNumber: string; orderDate: string; /** Orders only (quotations have none). */ deliveryDate?: string; currency: string; lines: OrderLineForm[] };

export const emptyOrderLine = (): OrderLineForm => ({ itemId: '', warehouseId: '', quantity: '1', unitPrice: '', discountAmount: '', taxAmount: '' });

export function newOrderForm(today: string, currency: string): OrderForm {
  return { partyId: '', orderNumber: '', orderDate: today, deliveryDate: '', currency, lines: [emptyOrderLine()] };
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
export function orderFormProblem(form: OrderForm, kind: Kind, locale: Locale = 'en', /** A new order the series numbers when left empty. */ numbered = false): Problem | null {
  const T = (key: MessageKey, vars: Record<string, string | number> = {}) => translate(locale, key, vars);
  if (!form.partyId) return problemIn('party', T(`arap.${kind}.chooseParty`));
  if (!form.orderNumber.trim() && !numbered) return problemIn('number', T('ord.problem.number'));
  if (!form.orderDate) return problemIn('date', T('ord.problem.date'));
  if (form.deliveryDate && form.deliveryDate < form.orderDate) return problemIn('delivery', T('err.order_delivery_before_order', { date: form.deliveryDate, orderDate: form.orderDate }));
  if (!form.currency) return problemIn('currency', T('arap.currency'));
  if (form.lines.length === 0) return { text: T('arap.addLine') };
  const totals = orderFormTotals(form);
  for (const [index, line] of form.lines.entries()) {
    const n = index + 1;
    if (!line.itemId) return problemIn(`line-${n}-item`, T('ord.problem.item', { n }));
    const quantity = parseAmount(line.quantity);
    if (quantity === null || quantity <= BigInt(0)) return problemIn(`line-${n}-quantity`, T('arap.lineQuantity', { n }));
    if (parseAmount(line.unitPrice) === null) return problemIn(`line-${n}-price`, T('arap.linePrice', { n }));
    const discount = parseAmount(line.discountAmount);
    if (discount === null) return problemIn(`line-${n}-discount`, T('ord.problem.discount', { n }));
    if (kind === 'ap' && discount > BigInt(0)) return problemIn(`line-${n}-discount`, T('err.purchase_order_discount', { line: n }));
    if (parseAmount(line.taxAmount) === null) return problemIn(`line-${n}-tax`, T('arap.lineTax', { n }));
    if ((totals.lines[index]?.net ?? BigInt(0)) < BigInt(0)) return problemIn(`line-${n}-discount`, T('err.order_discount_exceeds_line', { line: n }));
  }
  return null;
}

/** The body of POST /sales-orders or /purchase-orders (with its key), or of PUT to change one (key null). */
export function orderRequest(form: OrderForm, kind: Kind, idempotencyKey: string | null) {
  // Decimal strings, exact (gap G-14).
  const number = (text: string) => amountString(parseAmount(text)!);
  return {
    ...(kind === 'ar' ? { customerId: form.partyId } : { supplierId: form.partyId }),
    orderNumber: form.orderNumber.trim(),
    orderDate: form.orderDate,
    ...(form.deliveryDate !== undefined ? { deliveryDate: form.deliveryDate || null } : {}),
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

/** Change when the goods are expected on an open order (null: no date). */
export async function setDeliveryDate(token: string | null, entityId: string, kind: Kind, id: string, deliveryDate: string | null, fetcher: Fetch = fetch): Promise<{ id: string; delivery_date: string | null }> {
  const response = await fetcher(`${base(entityId)}/${PATH[kind]}/${encodeURIComponent(id)}/delivery-date`, {
    method: 'POST', headers: headers(token, true), body: JSON.stringify({ deliveryDate }),
  });
  if (!response.ok) throw await readApiError(response, 'Unable to change the delivery date');
  return response.json();
}

/** An open order line with goods still to deliver ('ar') or receive ('ap'). available/covered: sales only. */
export type OpenOrderLine = {
  orderId: string; orderNumber: string; orderDate: string; deliveryDate: string | null; partyName: string;
  lineNumber: number; itemCode: string; itemName: string; warehouseCode: string | null;
  ordered: string; moved: string; remaining: string; currency: string; remainingValue: string;
  daysLate: number | null; available: string | null; covered: boolean | null;
};

/** The order book on a day: open lines still to move, the soonest expected first. */
export function listOpenLines(token: string | null, entityId: string, kind: Kind, asOf: string, fetcher: Fetch = fetch): Promise<{ asOf: string; lines: OpenOrderLine[]; truncated: boolean }> {
  return read(`${base(entityId)}/${PATH[kind]}/open-lines?asOf=${encodeURIComponent(asOf)}`, token, 'Unable to load the open order lines', fetcher);
}
