/**
 * The printable customer invoice: what goes on the page the customer receives,
 * worked out from the invoice, the company and the customer. The page itself
 * (app/ar/invoices/print) only lays it out; the browser prints it or saves it
 * as a PDF, shaping Arabic text itself.
 */
import { amountInWords } from './amount-words';
import { amountString, formatAmount, parseAmount } from './amounts';
import { translate, type Locale, type MessageKey } from './i18n';
import type { InvoiceDetail, Party } from './ar-ap';
import { getEntity } from './entities';
import { listEntities } from './session';

/** The customer as the API lists it (the list carries more than the pickers use). */
export type PrintParty = Pick<Party, 'id' | 'code' | 'name'> & {
  name_ar?: string | null;
  tax_id?: string | null;
  email?: string | null;
  phone?: string | null;
};

/** The selling company. The tax and registration numbers need the company details permission; without it they are left off. */
export type PrintSeller = { name: string; legalName: string; taxId?: string | null; registrationNumber?: string | null };

/** item: the line's item code ('' for none); discount: the amount off quantity x price ('' for none). */
export type PrintLine = { number: number; item: string; description: string; quantity: string; unitPrice: string; net: string; tax: string; total: string; discount: string };

export type InvoiceDocument = {
  /** "Tax invoice" when any tax is charged, otherwise "Invoice". */
  title: MessageKey;
  /** A draft is not an invoice yet: the page says so across it. */
  draft: boolean;
  number: string;
  date: string;
  dueDate: string;
  currency: string;
  seller: { name: string; details: string[] };
  buyer: { name: string; details: string[] };
  lines: PrintLine[];
  subtotal: string;
  tax: string;
  total: string;
  /** The total spelled out. */
  totalInWords: string | null;
  paid: string | null;
  balance: string;
  /** The total in the company's currency at the rate posted, for an invoice in another currency. */
  inBase: { amount: string; currency: string; rate: string } | null;
};

const nonEmpty = (value: string | null | undefined): value is string => !!value && value.trim() !== '';

function net(lineTotal: string, tax: string): string {
  const total = parseAmount(lineTotal);
  const taxed = parseAmount(tax);
  return total === null || taxed === null ? lineTotal : amountString(total - taxed);
}

const isZero = (value: string) => parseAmount(value) === BigInt(0);

export function invoiceDocument(invoice: InvoiceDetail, seller: PrintSeller, buyer: PrintParty | null, baseCurrency: string, locale: Locale = 'en'): InvoiceDocument {
  const T = (key: MessageKey, params?: Record<string, string>) => translate(locale, key, params);
  const sellerDetails = [
    nonEmpty(seller.taxId) ? T('print.taxId', { value: seller.taxId }) : null,
    nonEmpty(seller.registrationNumber) ? T('print.registration', { value: seller.registrationNumber }) : null,
  ].filter(nonEmpty);
  const buyerName = (locale === 'ar' && nonEmpty(buyer?.name_ar) ? buyer.name_ar : buyer?.name) ?? invoice.partyName;
  const buyerDetails = buyer
    ? [
        nonEmpty(buyer.tax_id) ? T('print.taxId', { value: buyer.tax_id }) : null,
        nonEmpty(buyer.email) ? buyer.email : null,
        nonEmpty(buyer.phone) ? buyer.phone : null,
      ].filter(nonEmpty)
    : [];
  const foreign = invoice.currency !== baseCurrency;
  return {
    title: isZero(invoice.taxAmount) ? 'print.invoice' : 'print.taxInvoice',
    draft: invoice.status === 'DRAFT',
    number: invoice.invoiceNumber,
    date: invoice.originalDate ?? invoice.invoiceDate,
    dueDate: invoice.dueDate,
    currency: invoice.currency,
    seller: { name: seller.legalName || seller.name, details: sellerDetails },
    buyer: { name: buyerName, details: buyerDetails },
    lines: invoice.lines.map((l) => ({
      number: l.lineNumber,
      item: l.itemCode ?? '',
      description: l.description ?? '',
      quantity: formatAmount(l.quantity, 4).replace(/\.?0+$/, ''),
      unitPrice: formatAmount(l.unitPrice),
      discount: Number(l.discountAmount ?? 0) === 0 ? '' : formatAmount(l.discountAmount!),
      net: formatAmount(net(l.lineTotal, l.taxAmount)),
      tax: formatAmount(l.taxAmount),
      total: formatAmount(l.lineTotal),
    })),
    subtotal: formatAmount(invoice.subtotal),
    tax: formatAmount(invoice.taxAmount),
    total: formatAmount(invoice.total),
    totalInWords: amountInWords(invoice.total, invoice.currency, locale),
    paid: isZero(invoice.paid) ? null : formatAmount(invoice.paid),
    balance: formatAmount(invoice.open),
    inBase: foreign && invoice.totalFunc && invoice.exchangeRate
      ? { amount: formatAmount(invoice.totalFunc), currency: baseCurrency, rate: invoice.exchangeRate }
      : null,
  };
}

/** The address of the printable page for one customer invoice. */
export const invoicePrintHref = (invoiceId: string) => `/ar/invoices/print?id=${encodeURIComponent(invoiceId)}`;

/** The company a printed document comes from, and its currency. Its tax and registration numbers need the company details permission: without it they are left off. */
export async function loadSeller(token: string, entityId: string): Promise<{ seller: PrintSeller; baseCurrency: string | null }> {
  const [entities, details] = await Promise.all([listEntities(token), getEntity(token, entityId).catch(() => null)]);
  const entity = entities.find((e) => e.id === entityId);
  return {
    seller: {
      name: entity?.name ?? details?.name ?? '', legalName: details?.legalName ?? entity?.legalName ?? '',
      taxId: details?.taxId ?? null, registrationNumber: details?.registrationNumber ?? null,
    },
    baseCurrency: entity?.baseCurrency ?? details?.baseCurrency ?? null,
  };
}
