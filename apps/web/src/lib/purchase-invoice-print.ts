/**
 * The printable supplier invoice voucher: the company's own record of a bill it received, for the file
 * and for whoever approves and pays it. The supplier and their reference, each line with the account it
 * is charged to (and the goods receipt it was matched to), the totals and the total in words, the
 * journal, who entered and who posted it, and lines to sign. A draft is stamped as not posted yet.
 * Worked out from the invoice and the company; the page (app/ap/invoices/print) only lays it out.
 */
import { amountInWords } from './amount-words';
import { formatAmount, parseAmount } from './amounts';
import { invoiceStatusLabel, type InvoiceDetail } from './ar-ap';
import { translate, type Locale, type MessageKey } from './i18n';
import type { PrintSeller } from './invoice-print';

export type PurchaseVoucher = {
  number: string; supplierReference: string | null; date: string; dueDate: string; currency: string; status: string;
  supplier: string;
  company: { name: string; details: string[] };
  lines: Array<{ number: number; item: string; description: string; account: string; receipt: string; quantity: string; unitPrice: string; tax: string; total: string }>;
  subtotal: string; tax: string; total: string; inWords: string | null;
  paid: string | null; balance: string;
  inBase: { amount: string; currency: string; rate: string } | null;
  journal: string | null;
  steps: Array<{ label: MessageKey; name: string; on: string }>;
  stamp: MessageKey | null;
};

const present = (value: string | null | undefined): value is string => !!value && value.trim() !== '';
const isZero = (value: string) => parseAmount(value) === BigInt(0);

export function purchaseVoucher(invoice: InvoiceDetail, company: PrintSeller, baseCurrency: string | null, locale: Locale = 'en'): PurchaseVoucher {
  const T = (key: MessageKey, params?: Record<string, string>) => translate(locale, key, params);
  const steps: PurchaseVoucher['steps'] = [];
  if (present(invoice.createdByName)) steps.push({ label: 'apvprint.enteredBy', name: invoice.createdByName, on: invoice.createdAt.slice(0, 10) });
  if (present(invoice.lastEditedByName) && invoice.lastEditedByName !== invoice.createdByName) {
    steps.push({ label: 'apvprint.editedBy', name: invoice.lastEditedByName, on: (invoice.lastEditedAt ?? '').slice(0, 10) });
  }
  if (present(invoice.postedByName)) steps.push({ label: 'apvprint.postedBy', name: invoice.postedByName, on: (invoice.postedAt ?? '').slice(0, 10) });
  const foreign = !!baseCurrency && invoice.currency.trim() !== baseCurrency.trim();
  return {
    number: invoice.invoiceNumber, supplierReference: present(invoice.supplierReference) ? invoice.supplierReference.trim() : null,
    date: invoice.originalDate ?? invoice.invoiceDate, dueDate: invoice.dueDate, currency: invoice.currency.trim(), status: invoiceStatusLabel(invoice.status, locale),
    supplier: invoice.partyName,
    company: {
      name: company.legalName || company.name,
      details: [present(company.taxId) ? T('print.taxId', { value: company.taxId }) : null,
        present(company.registrationNumber) ? T('print.registration', { value: company.registrationNumber }) : null].filter(present),
    },
    lines: invoice.lines.map((l) => ({
      number: l.lineNumber, item: l.itemCode ?? '', description: l.description ?? '',
      account: l.account ? `${l.account.code} ${locale === 'ar' && present(l.account.nameAr) ? l.account.nameAr : l.account.name}` : '',
      receipt: l.goodsReceiptNumber ?? '',
      quantity: formatAmount(l.quantity, 4).replace(/\.?0+$/, ''), unitPrice: formatAmount(l.unitPrice), tax: formatAmount(l.taxAmount), total: formatAmount(l.lineTotal),
    })),
    subtotal: formatAmount(invoice.subtotal), tax: formatAmount(invoice.taxAmount), total: formatAmount(invoice.total),
    inWords: amountInWords(invoice.total, invoice.currency.trim(), locale),
    paid: isZero(invoice.paid) ? null : formatAmount(invoice.paid), balance: formatAmount(invoice.open),
    inBase: foreign && invoice.totalFunc && invoice.exchangeRate ? { amount: formatAmount(invoice.totalFunc), currency: baseCurrency!.trim(), rate: invoice.exchangeRate } : null,
    journal: invoice.journalNumber ?? null,
    steps,
    stamp: invoice.status === 'DRAFT' ? 'apvprint.stamp.draft' : null,
  };
}

export const purchaseVoucherHref = (invoiceId: string) => `/ap/invoices/print?id=${encodeURIComponent(invoiceId)}`;
