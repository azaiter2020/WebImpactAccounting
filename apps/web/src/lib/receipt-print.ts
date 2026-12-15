/**
 * The printable receipt voucher: what goes on the page given to a customer for
 * money received, worked out from the receipt, the company and the customer.
 * The page (app/ar/receipts/print) lays it out; the browser prints it or saves
 * it as a PDF.
 */
import { formatAmount, parseAmount } from './amounts';
import { paymentMethodLabel, type Settlement } from './ar-ap';
import { translate, type Locale } from './i18n';
import type { PrintParty, PrintSeller } from './invoice-print';

type Fetch = typeof fetch;

export type ReceiptDocument = {
  number: string;
  date: string;
  currency: string;
  amount: string;
  method: string;
  reference: string | null;
  seller: { name: string; details: string[] };
  payer: { name: string; details: string[] };
  /** The invoices it paid, and how much of each. */
  settles: Array<{ invoice: string; amount: string }>;
  /** Kept on the customer's account, to pay later invoices; null when all of it was applied. */
  onAccount: string | null;
};

const present = (value: string | null | undefined): value is string => !!value && value.trim() !== '';

export function receiptDocument(receipt: Settlement, seller: PrintSeller, payer: PrintParty | null, locale: Locale = 'en'): ReceiptDocument {
  const T = (key: 'print.taxId' | 'print.registration', value: string) => translate(locale, key, { value });
  const unapplied = parseAmount(receipt.unapplied);
  return {
    number: receipt.number,
    date: receipt.date,
    currency: receipt.currency,
    amount: formatAmount(receipt.amount),
    method: paymentMethodLabel(receipt.paymentMethod, locale),
    reference: present(receipt.reference) ? receipt.reference : null,
    seller: {
      name: seller.legalName || seller.name,
      details: [
        present(seller.taxId) ? T('print.taxId', seller.taxId) : null,
        present(seller.registrationNumber) ? T('print.registration', seller.registrationNumber) : null,
      ].filter(present),
    },
    payer: {
      name: (locale === 'ar' && present(payer?.name_ar) ? payer.name_ar : payer?.name) ?? receipt.partyName,
      details: payer ? [present(payer.tax_id) ? T('print.taxId', payer.tax_id) : null].filter(present) : [],
    },
    settles: receipt.allocations.map((a) => ({ invoice: a.invoiceNumber, amount: formatAmount(a.amount) })),
    onAccount: unapplied !== null && unapplied > BigInt(0) ? formatAmount(receipt.unapplied) : null,
  };
}

export async function getReceipt(token: string, entityId: string, id: string, fetcher: Fetch = fetch): Promise<Settlement> {
  const response = await fetcher(`/api/v1/entities/${encodeURIComponent(entityId)}/ar-receipts/${encodeURIComponent(id)}`, {
    headers: { Authorization: `Bearer ${token}` }, cache: 'no-store',
  });
  if (!response.ok) {
    const body = await response.json().catch(() => null) as { error?: string } | null;
    throw new Error(body?.error ?? 'Unable to load the receipt');
  }
  return response.json();
}

/** The address of the printable voucher for one receipt. */
export const receiptPrintHref = (receiptId: string) => `/ar/receipts/print?id=${encodeURIComponent(receiptId)}`;
