/**
 * The printable sales quotation: what goes on the page the customer receives,
 * worked out from the quotation, the company and the customer. The page
 * (app/ar/quotations/print) only lays it out; the browser prints it or saves
 * it as a PDF.
 */
import { amountInWords } from './amount-words';
import { formatAmount, parseAmount } from './amounts';
import { translate, type Locale, type MessageKey } from './i18n';
import type { PrintParty, PrintSeller } from './invoice-print';
import type { QuotationDetail } from './quotations';

export type QuotationPrintLine = { number: number; description: string; quantity: string; unitPrice: string; discount: string; tax: string; total: string };

export type QuotationDocument = {
  number: string; date: string; validUntil: string; currency: string;
  seller: { name: string; details: string[] };
  buyer: { name: string; details: string[] };
  lines: QuotationPrintLine[];
  /** Whether any line has a discount (the column is left off otherwise). */
  discounts: boolean;
  subtotal: string; tax: string; total: string; totalInWords: string | null;
  note: string | null;
  /** Across the page when the offer no longer stands: declined, cancelled or expired. */
  stamp: MessageKey | null;
};

const nonEmpty = (value: string | null | undefined): value is string => !!value && value.trim() !== '';
const isZero = (value: string) => parseAmount(value) === BigInt(0);
/** A stored amount cut to the 4 decimals parseAmount reads. */
const trim4 = (value: string) => { const [w, f = ''] = String(value).split('.'); return f ? `${w}.${f.slice(0, 4)}` : String(w); };

export function quotationDocument(q: QuotationDetail, seller: PrintSeller, buyer: PrintParty | null, locale: Locale = 'en'): QuotationDocument {
  const T = (key: MessageKey, params?: Record<string, string>) => translate(locale, key, params);
  const sellerDetails = [
    nonEmpty(seller.taxId) ? T('print.taxId', { value: seller.taxId }) : null,
    nonEmpty(seller.registrationNumber) ? T('print.registration', { value: seller.registrationNumber }) : null,
  ].filter(nonEmpty);
  const buyerName = (locale === 'ar' && nonEmpty(buyer?.name_ar) ? buyer.name_ar : buyer?.name) ?? q.party_name;
  const buyerDetails = buyer
    ? [nonEmpty(buyer.tax_id) ? T('print.taxId', { value: buyer.tax_id }) : null, nonEmpty(buyer.email) ? buyer.email : null, nonEmpty(buyer.phone) ? buyer.phone : null].filter(nonEmpty)
    : [];
  const currency = q.currency.trim();
  return {
    number: q.quotation_number, date: q.quotation_date, validUntil: q.valid_until, currency,
    seller: { name: seller.legalName || seller.name, details: sellerDetails },
    buyer: { name: buyerName, details: buyerDetails },
    lines: q.lines.map((l) => ({
      number: l.line_number,
      description: `${l.item_code} ${l.item_name}`,
      quantity: formatAmount(l.quantity, 4).replace(/\.?0+$/, ''),
      unitPrice: formatAmount(l.unit_price),
      discount: isZero(trim4(l.discount_amount)) ? '' : formatAmount(l.discount_amount),
      tax: formatAmount(l.tax_amount),
      total: formatAmount(l.line_total),
    })),
    discounts: q.lines.some((l) => !isZero(trim4(l.discount_amount))),
    subtotal: formatAmount(q.subtotal), tax: formatAmount(q.tax_amount), total: formatAmount(q.total_amount),
    totalInWords: amountInWords(q.total_amount, currency, locale),
    note: nonEmpty(q.note) ? q.note.trim() : null,
    stamp: q.status === 'DECLINED' ? 'qprint.stamp.declined' : q.status === 'CANCELLED' ? 'qprint.stamp.cancelled' : q.expired ? 'qprint.stamp.expired' : null,
  };
}

/** Whether the quotation can be emailed now: only an open one, to the customer's address, one email at a time. */
export function quotationMailState(q: Pick<QuotationDetail, 'status' | 'email'>, customerEmail: string | null | undefined): 'draft' | 'noAddress' | 'pending' | 'ready' {
  if (q.status !== 'DRAFT' && q.status !== 'SENT') return 'draft';
  if (q.email?.status === 'PENDING') return 'pending';
  return customerEmail?.trim() ? 'ready' : 'noAddress';
}

export const quotationPrintHref = (id: string) => `/ar/quotations/print?id=${encodeURIComponent(id)}`;
