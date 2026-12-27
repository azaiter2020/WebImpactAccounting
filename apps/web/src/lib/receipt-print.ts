/**
 * The printable voucher for money received from a customer (receipt) or paid
 * to a supplier (payment), worked out from the document, the company and the
 * other party. VoucherScreen (app/ar/receipts/print, app/ap/payments/print)
 * lays it out; the browser prints it or saves it as a PDF.
 */
import { amountInWords } from './amount-words';
import { chequeText } from './cheques';
import { readApiError } from './api-error';
import { formatAmount, parseAmount } from './amounts';
import { paymentMethodLabel, type InvoiceEmail, type Settlement } from './ar-ap';
import { translate, type Locale } from './i18n';
import type { PrintParty, PrintSeller } from './invoice-print';

type Fetch = typeof fetch;

export type ReceiptDocument = {
  number: string;
  date: string;
  currency: string;
  amount: string;
  /** The amount spelled out, as vouchers carry it. */
  inWords: string | null;
  method: string;
  reference: string | null;
  /** Paid by cheque: "No. 100234, Bank Audi, dated 2027-01-15"; null otherwise. */
  cheque: string | null;
  /** The cash or bank account the money went into or came out of, as "name (bank)"; null when not known. */
  account: string | null;
  seller: { name: string; details: string[] };
  party: { name: string; details: string[] };
  /** The invoices it paid, and how much of each. */
  settles: Array<{ invoice: string; amount: string }>;
  /** Kept on the customer's or supplier's account, against later invoices; null when all of it was applied. */
  onAccount: string | null;
  /** Its cheque bounced (a receipt) or was cancelled (a payment): the day and why; null otherwise. */
  returned: { date: string; reason: string | null } | null;
};

const present = (value: string | null | undefined): value is string => !!value && value.trim() !== '';

export function receiptDocument(receipt: Settlement, seller: PrintSeller, party: PrintParty | null, locale: Locale = 'en'): ReceiptDocument {
  const T = (key: 'print.taxId' | 'print.registration', value: string) => translate(locale, key, { value });
  const unapplied = parseAmount(receipt.unapplied);
  return {
    number: receipt.number,
    date: receipt.date,
    currency: receipt.currency,
    amount: formatAmount(receipt.amount),
    inWords: amountInWords(receipt.amount, receipt.currency, locale),
    method: paymentMethodLabel(receipt.paymentMethod, locale),
    reference: present(receipt.reference) ? receipt.reference : null,
    returned: receipt.bounce ? { date: receipt.bounce.date, reason: present(receipt.bounce.reason) ? receipt.bounce.reason : null } : null,
    cheque: receipt.cheque ? chequeText(receipt.cheque, (key, vars) => translate(locale, key, vars)) : null,
    account: receipt.cashAccount
      ? (present(receipt.cashAccount.bankName) && receipt.cashAccount.bankName !== receipt.cashAccount.name
        ? `${receipt.cashAccount.name} (${receipt.cashAccount.bankName})` : receipt.cashAccount.name)
      : null,
    seller: {
      name: seller.legalName || seller.name,
      details: [
        present(seller.taxId) ? T('print.taxId', seller.taxId) : null,
        present(seller.registrationNumber) ? T('print.registration', seller.registrationNumber) : null,
      ].filter(present),
    },
    party: {
      name: (locale === 'ar' && present(party?.name_ar) ? party.name_ar : party?.name) ?? receipt.partyName,
      details: party ? [present(party.tax_id) ? T('print.taxId', party.tax_id) : null].filter(present) : [],
    },
    settles: receipt.allocations.map((a) => ({ invoice: a.invoiceNumber, amount: formatAmount(a.amount) })),
    onAccount: unapplied !== null && unapplied > BigInt(0) ? formatAmount(receipt.unapplied) : null,
  };
}

/** A customer receipt (ar) or a supplier payment (ap). */
export async function getReceipt(token: string, entityId: string, id: string, fetcher: Fetch = fetch, kind: 'ar' | 'ap' = 'ar'): Promise<Settlement> {
  const response = await fetcher(`/api/v1/entities/${encodeURIComponent(entityId)}/${kind === 'ar' ? 'ar-receipts' : 'ap-payments'}/${encodeURIComponent(id)}`, {
    headers: { Authorization: `Bearer ${token}` }, cache: 'no-store',
  });
  if (!response.ok) {
    const body = await response.json().catch(() => null) as { error?: string } | null;
    throw new Error(body?.error ?? (kind === 'ar' ? 'Unable to load the receipt' : 'Unable to load the payment'));
  }
  return response.json();
}

/** Emails a customer receipt to the customer's address, in English or Arabic. */
export async function emailReceipt(token: string, entityId: string, id: string, language: 'en' | 'ar', fetcher: Fetch = fetch): Promise<InvoiceEmail> {
  const response = await fetcher(`/api/v1/entities/${encodeURIComponent(entityId)}/ar-receipts/${encodeURIComponent(id)}/email`, {
    method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ language }),
  });
  if (!response.ok) throw await readApiError(response, 'Unable to email the receipt');
  return response.json();
}

/**
 * A customer receipt (ar) or supplier payment (ap) voucher as the PDF the API prints, in English or
 * Arabic: the same file the receipt email (payment advice) carries.
 */
export async function downloadReceiptPdf(
  token: string, entityId: string, id: string, language: 'en' | 'ar', fetcher: Fetch = fetch, kind: 'ar' | 'ap' = 'ar',
): Promise<globalThis.Blob> {
  const response = await fetcher(`/api/v1/entities/${encodeURIComponent(entityId)}/${kind === 'ar' ? 'ar-receipts' : 'ap-payments'}/${encodeURIComponent(id)}/pdf?language=${language}`, {
    headers: { Authorization: `Bearer ${token}` }, cache: 'no-store',
  });
  if (!response.ok) throw await readApiError(response, kind === 'ar' ? 'Unable to make the receipt PDF' : 'Unable to make the payment PDF');
  return response.blob();
}

/** Whether a customer receipt can be emailed now: 'noAddress', 'pending' (an email is waiting to go) or 'ready'. */
export function receiptEmailState(receipt: Pick<Settlement, 'email'>, customerEmail: string | null | undefined): 'noAddress' | 'pending' | 'ready' {
  if (receipt.email?.status === 'PENDING') return 'pending';
  return customerEmail?.trim() ? 'ready' : 'noAddress';
}

/** The address of the printable voucher for one customer receipt (ar) or supplier payment (ap). */
export const receiptPrintHref = (receiptId: string, kind: 'ar' | 'ap' = 'ar') =>
  `/${kind === 'ar' ? 'ar/receipts' : 'ap/payments'}/print?id=${encodeURIComponent(receiptId)}`;
