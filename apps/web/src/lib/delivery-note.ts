/**
 * Delivery notes for a sales order (API: GET /api/v1/entities/:id/sales-orders/:orderId/deliveries):
 * what went out against the order on one day, laid out for the customer to sign on receipt. The page
 * (app/ar/orders/delivery, through DeliveryNoteScreen) prints it or saves it as a PDF. No prices.
 */
import { readApiError } from './api-error';
import { formatAmount } from './amounts';
import { translate, type Locale } from './i18n';
import type { PrintParty, PrintSeller } from './invoice-print';

type Fetch = typeof fetch;

export type DeliveryLine = {
  movementNumbers: string[]; lineNumber: number; itemCode: string; itemName: string; itemNameAr: string | null; unit: string;
  ordered: string; quantity: string; toCome: string; warehouseCode: string | null; warehouseName: string | null;
};
export type Delivery = { date: string; lines: DeliveryLine[] };
export type OrderDeliveries = {
  order: { id: string; orderNumber: string; orderDate: string; status: string; customerId: string };
  deliveries: Delivery[];
};

export async function getDeliveries(token: string | null, entityId: string, orderId: string, fetcher: Fetch = fetch): Promise<OrderDeliveries> {
  const response = await fetcher(`/api/v1/entities/${encodeURIComponent(entityId)}/sales-orders/${encodeURIComponent(orderId)}/deliveries`, {
    headers: token ? { Authorization: `Bearer ${token}` } : {}, cache: 'no-store',
  });
  if (!response.ok) throw await readApiError(response, 'Unable to load the deliveries');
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

export const deliveryNoteHref = (orderId: string, date?: string) =>
  `/ar/orders/delivery?id=${encodeURIComponent(orderId)}${date ? `&date=${encodeURIComponent(date)}` : ''}`;
