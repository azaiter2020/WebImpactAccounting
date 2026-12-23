/**
 * The printable purchase order: what goes on the page the supplier receives,
 * worked out from the order, the company (the buyer, issuing it) and the
 * supplier. The page (app/ap/orders/print) only lays it out; the browser
 * prints it or saves it as a PDF.
 */
import { amountInWords } from './amount-words';
import { formatAmount } from './amounts';
import { translate, type Locale, type MessageKey } from './i18n';
import type { PrintParty, PrintSeller } from './invoice-print';
import type { OrderDetail } from './orders';

export type PurchaseOrderPrintLine = { number: number; description: string; deliverTo: string; quantity: string; unitPrice: string; tax: string; total: string };

export type PurchaseOrderDocument = {
  number: string; date: string; currency: string;
  buyer: { name: string; details: string[] };
  supplier: { name: string; details: string[] };
  lines: PurchaseOrderPrintLine[];
  /** Whether any line names a warehouse to deliver to (the column is left off otherwise). */
  deliveries: boolean;
  subtotal: string; tax: string; total: string; totalInWords: string | null;
  /** Across the page when the order no longer stands: cancelled or closed. */
  stamp: MessageKey | null;
};

const nonEmpty = (value: string | null | undefined): value is string => !!value && value.trim() !== '';

export function purchaseOrderDocument(order: OrderDetail, company: PrintSeller, supplier: PrintParty | null,
  warehouses: Array<{ id: string; code: string; name: string }>, locale: Locale = 'en'): PurchaseOrderDocument {
  const T = (key: MessageKey, params?: Record<string, string>) => translate(locale, key, params);
  const buyerDetails = [
    nonEmpty(company.taxId) ? T('print.taxId', { value: company.taxId }) : null,
    nonEmpty(company.registrationNumber) ? T('print.registration', { value: company.registrationNumber }) : null,
  ].filter(nonEmpty);
  const supplierName = (locale === 'ar' && nonEmpty(supplier?.name_ar) ? supplier.name_ar : supplier?.name) ?? order.party_name;
  const supplierDetails = supplier
    ? [nonEmpty(supplier.tax_id) ? T('print.taxId', { value: supplier.tax_id }) : null, nonEmpty(supplier.email) ? supplier.email : null,
      nonEmpty(supplier.phone) ? supplier.phone : null].filter(nonEmpty)
    : [];
  const place = (id: string | null) => {
    const w = id ? warehouses.find((x) => x.id === id) : undefined;
    return w ? `${w.code} ${w.name}` : '';
  };
  const currency = order.currency.trim();
  return {
    number: order.order_number, date: order.order_date, currency,
    buyer: { name: company.legalName || company.name, details: buyerDetails },
    supplier: { name: supplierName, details: supplierDetails },
    lines: order.lines.map((l) => ({
      number: l.line_number,
      description: `${l.item_code} ${l.item_name}`,
      deliverTo: place(l.warehouse_id),
      quantity: formatAmount(l.quantity, 4).replace(/\.?0+$/, ''),
      unitPrice: formatAmount(l.unit_price),
      tax: formatAmount(l.tax_amount),
      total: formatAmount(l.line_total),
    })),
    deliveries: order.lines.some((l) => !!l.warehouse_id),
    subtotal: formatAmount(order.subtotal), tax: formatAmount(order.tax_amount), total: formatAmount(order.total_amount),
    totalInWords: amountInWords(order.total_amount, currency, locale),
    stamp: order.status === 'CANCELLED' ? 'poprint.stamp.cancelled' : order.status === 'CLOSED' ? 'poprint.stamp.closed' : null,
  };
}

/** Whether the order can be emailed now: only an open (draft) one, to the supplier's address, one email at a time. */
export function purchaseOrderMailState(order: Pick<OrderDetail, 'status' | 'email'>, supplierEmail: string | null | undefined): 'draft' | 'noAddress' | 'pending' | 'ready' {
  if (order.status !== 'DRAFT') return 'draft';
  if (order.email?.status === 'PENDING') return 'pending';
  return supplierEmail?.trim() ? 'ready' : 'noAddress';
}

export const purchaseOrderPrintHref = (id: string) => `/ap/orders/print?id=${encodeURIComponent(id)}`;
