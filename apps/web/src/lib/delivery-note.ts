/**
 * What moved against an order on one day, laid out to sign: a delivery note for a sales order ('ar',
 * API GET .../sales-orders/:orderId/deliveries, goods out to the customer) or a goods received note
 * for a purchase order ('ap', API GET .../purchase-orders/:orderId/receipts, goods in from the
 * supplier). The pages (app/ar/orders/delivery, app/ap/orders/receipt, through DeliveryNoteScreen)
 * print it or save it as a PDF. No prices.
 */
import { readApiError } from './api-error';
import { formatAmount } from './amounts';
import type { Kind } from './ar-ap';
import { translate, type Locale } from './i18n';
import type { PrintParty, PrintSeller } from './invoice-print';

type Fetch = typeof fetch;

export type DeliveryLine = {
  movementNumbers: string[]; lineNumber: number; itemCode: string; itemName: string; itemNameAr: string | null; unit: string;
  ordered: string; quantity: string; toCome: string; warehouseCode: string | null; warehouseName: string | null;
};
export type Delivery = { date: string; lines: DeliveryLine[] };
export type OrderDeliveries = {
  order: { id: string; orderNumber: string; orderDate: string; status: string; partyId: string };
  deliveries: Delivery[];
};

const ROUTES: Record<Kind, string> = { ar: 'sales-orders/:id/deliveries', ap: 'purchase-orders/:id/receipts' };

export async function getDeliveries(token: string | null, entityId: string, kind: Kind, orderId: string, fetcher: Fetch = fetch): Promise<OrderDeliveries> {
  const route = ROUTES[kind].replace(':id', encodeURIComponent(orderId));
  const response = await fetcher(`/api/v1/entities/${encodeURIComponent(entityId)}/${route}`, {
    headers: token ? { Authorization: `Bearer ${token}` } : {}, cache: 'no-store',
  });
  if (!response.ok) throw await readApiError(response, kind === 'ar' ? 'Unable to load the deliveries' : 'Unable to load the receipts');
  return response.json();
}

/** The day's delivery: the one asked for, else the latest; null when nothing went out (or not on that day). */
export function chooseDelivery(deliveries: Delivery[], date: string | null): Delivery | null {
  if (date) return deliveries.find((d) => d.date === date) ?? null;
  return deliveries[deliveries.length - 1] ?? null;
}

export type DeliveryNoteLine = { number: number; description: string; from: string; unit: string; ordered: string; quantity: string; toCome: string };
export type DeliveryNote = {
  /** The order number and the day: one note per order and day. */
  number: string; date: string; orderNumber: string; orderDate: string;
  company: { name: string; details: string[] };
  party: { name: string; details: string[] };
  lines: DeliveryNoteLine[];
};

const nonEmpty = (value: string | null | undefined): value is string => !!value && value.trim() !== '';
const quantity = (value: string) => formatAmount(value, 4).replace(/\.?0+$/, '');

export function deliveryNote(data: OrderDeliveries, delivery: Delivery, company: PrintSeller, party: PrintParty | null, partyName: string, locale: Locale = 'en'): DeliveryNote {
  const T = (key: 'print.taxId' | 'print.registration', value: string) => translate(locale, key, { value });
  const lines = delivery.lines.map((l, index) => ({
    number: index + 1,
    description: `${l.itemCode} ${locale === 'ar' && nonEmpty(l.itemNameAr) ? l.itemNameAr : l.itemName}`,
    from: l.warehouseCode ? `${l.warehouseCode} ${l.warehouseName ?? ''}`.trim() : '',
    unit: l.unit, ordered: quantity(l.ordered), quantity: quantity(l.quantity), toCome: quantity(l.toCome),
  }));
  return {
    number: `${data.order.orderNumber}-${delivery.date}`, date: delivery.date, orderNumber: data.order.orderNumber, orderDate: data.order.orderDate,
    company: {
      name: company.legalName || company.name,
      details: [nonEmpty(company.taxId) ? T('print.taxId', company.taxId) : null, nonEmpty(company.registrationNumber) ? T('print.registration', company.registrationNumber) : null].filter(nonEmpty),
    },
    party: {
      name: (locale === 'ar' && nonEmpty(party?.name_ar) ? party.name_ar : party?.name) ?? partyName,
      details: party ? [nonEmpty(party.tax_id) ? T('print.taxId', party.tax_id) : null, nonEmpty(party.phone) ? party.phone : null].filter(nonEmpty) : [],
    },
    lines,
  };
}

export const deliveryNoteHref = (kind: Kind, orderId: string, date?: string) =>
  `/${kind}/orders/${kind === 'ar' ? 'delivery' : 'receipt'}?id=${encodeURIComponent(orderId)}${date ? `&date=${encodeURIComponent(date)}` : ''}`;
