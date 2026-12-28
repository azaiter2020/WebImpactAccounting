/**
 * The printable order: a purchase order the supplier receives, or an order
 * confirmation the customer receives, worked out from the order, the company
 * (issuing it) and the other party. The page (app/ap|ar/orders/print, through
 * OrderPrintScreen) only lays it out; the browser prints it or saves it as a PDF.
 */
import { amountInWords } from './amount-words';
import { formatAmount, parseAmount } from './amounts';
import type { Kind } from './ar-ap';
import { translate, type Locale, type MessageKey } from './i18n';
import type { PrintParty, PrintSeller } from './invoice-print';
import type { OrderDetail } from './orders';

export type OrderPrintLine = {
  number: number; description: string; place: string; quantity: string; unitPrice: string; discount: string; tax: string; total: string;
};

export type OrderDocument = {
  number: string; date: string; currency: string;
  company: { name: string; details: string[] };
  party: { name: string; details: string[] };
  lines: OrderPrintLine[];
  /** Whether any line names a warehouse (to deliver to, or to ship from); the column is left off otherwise. */
  places: boolean;
  /** Whether any line has a discount (sales orders only); the column is left off otherwise. */
  discounts: boolean;
  subtotal: string; tax: string; total: string; totalInWords: string | null;
  /** Across the page when the order no longer stands: cancelled or closed. */
  stamp: MessageKey | null;
};

const nonEmpty = (value: string | null | undefined): value is string => !!value && value.trim() !== '';
/** A stored amount cut to the 4 decimals parseAmount reads. */
const trim4 = (value: string) => { const [w, f = ''] = String(value).split('.'); return f ? `${w}.${f.slice(0, 4)}` : String(w); };
const isZero = (value: string | null | undefined) => (parseAmount(trim4(value ?? '0')) ?? BigInt(0)) === BigInt(0);

export function orderDocument(order: OrderDetail, company: PrintSeller, party: PrintParty | null,
  warehouses: Array<{ id: string; code: string; name: string }>, locale: Locale = 'en'): OrderDocument {
  const T = (key: MessageKey, params?: Record<string, string>) => translate(locale, key, params);
  const companyDetails = [
    nonEmpty(company.taxId) ? T('print.taxId', { value: company.taxId }) : null,
    nonEmpty(company.registrationNumber) ? T('print.registration', { value: company.registrationNumber }) : null,
  ].filter(nonEmpty);
  const partyName = (locale === 'ar' && nonEmpty(party?.name_ar) ? party.name_ar : party?.name) ?? order.party_name;
  const partyDetails = party
    ? [nonEmpty(party.tax_id) ? T('print.taxId', { value: party.tax_id }) : null, nonEmpty(party.email) ? party.email : null,
      nonEmpty(party.phone) ? party.phone : null].filter(nonEmpty)
    : [];
  const place = (id: string | null) => {
    const w = id ? warehouses.find((x) => x.id === id) : undefined;
    return w ? `${w.code} ${w.name}` : '';
  };
  const currency = order.currency.trim();
  return {
    number: order.order_number, date: order.order_date, currency,
    company: { name: company.legalName || company.name, details: companyDetails },
    party: { name: partyName, details: partyDetails },
    lines: order.lines.map((l) => ({
      number: l.line_number,
      description: `${l.item_code} ${l.item_name}`,
      place: place(l.warehouse_id),
      quantity: formatAmount(l.quantity, 4).replace(/\.?0+$/, ''),
      unitPrice: formatAmount(l.unit_price),
      discount: isZero(l.discount_amount) ? '' : formatAmount(l.discount_amount),
      tax: formatAmount(l.tax_amount),
      total: formatAmount(l.line_total),
    })),
    places: order.lines.some((l) => !!l.warehouse_id),
    discounts: order.lines.some((l) => !isZero(l.discount_amount)),
    subtotal: formatAmount(order.subtotal), tax: formatAmount(order.tax_amount), total: formatAmount(order.total_amount),
    totalInWords: amountInWords(order.total_amount, currency, locale),
    stamp: order.status === 'CANCELLED' ? 'oprint.stamp.cancelled' : order.status === 'CLOSED' ? 'oprint.stamp.closed' : null,
  };
}

/** Whether the order can be emailed now: only an open (draft) one, to the party's address, one email at a time. */
export function orderMailState(order: Pick<OrderDetail, 'status' | 'email'>, partyEmail: string | null | undefined): 'draft' | 'noAddress' | 'pending' | 'ready' {
  if (order.status !== 'DRAFT') return 'draft';
  if (order.email?.status === 'PENDING') return 'pending';
  return partyEmail?.trim() ? 'ready' : 'noAddress';
}

export const orderPrintHref = (kind: Kind, id: string) => `/${kind}/orders/print?id=${encodeURIComponent(id)}`;
