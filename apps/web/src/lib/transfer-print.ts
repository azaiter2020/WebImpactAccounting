/**
 * The printable cash transfer voucher: money moved between two of the company's own cash or bank
 * accounts, as it goes into the file, signed by who handed it over and who received it. Worked out
 * from the transfer and the company; the page (app/cash/transfers/print) only lays it out. A cheque
 * deposit prints as the deposit slip: the same, with the customers' cheques paid in listed.
 */
import { amountInWords } from './amount-words';
import { formatAmount } from './amounts';
import type { CashTransfer } from './cash-transfers';
import { translate, type Locale, type MessageKey } from './i18n';
import type { PrintSeller } from './invoice-print';

export type TransferDocument = {
  number: string; date: string; currency: string; amount: string;
  /** The amount spelled out, as vouchers carry it. */
  inWords: string | null;
  /** The rate stated for a transfer in a foreign currency; null in the company's own. */
  rate: string | null;
  from: string; to: string;
  reference: string | null; description: string | null;
  company: { name: string; details: string[] };
  /** Who recorded it ('' when not known) and the day. */
  recordedBy: string; recordedOn: string;
  title: MessageKey;
  /** The cheques paid in, for a cheque deposit; empty otherwise. */
  cheques: Array<{ receipt: string; cheque: string; bank: string; dueDate: string; customer: string; amount: string; bouncedOn: string | null }>;
};

const present = (value: string | null | undefined): value is string => !!value && value.trim() !== '';

export function transferDocument(transfer: CashTransfer, company: PrintSeller, baseCurrency: string | null, locale: Locale = 'en'): TransferDocument {
  const T = (key: 'print.taxId' | 'print.registration', value: string) => translate(locale, key, { value });
  const foreign = !!baseCurrency && transfer.currency.trim() !== baseCurrency.trim();
  return {
    number: transfer.number, date: transfer.date, currency: transfer.currency.trim(),
    amount: formatAmount(transfer.amount), inWords: amountInWords(transfer.amount, transfer.currency.trim(), locale),
    rate: foreign ? transfer.exchangeRate : null,
    from: `${transfer.from.code} ${transfer.from.name}`, to: `${transfer.to.code} ${transfer.to.name}`,
    reference: present(transfer.reference) ? transfer.reference.trim() : null,
    description: present(transfer.description) ? transfer.description.trim() : null,
    company: {
      name: company.legalName || company.name,
      details: [present(company.taxId) ? T('print.taxId', company.taxId) : null,
        present(company.registrationNumber) ? T('print.registration', company.registrationNumber) : null].filter(present),
    },
    recordedBy: transfer.createdByName ?? '', recordedOn: transfer.createdAt.slice(0, 10),
    title: transfer.cheques?.length ? 'xprint.depositTitle' : 'xprint.title',
    cheques: (transfer.cheques ?? []).map((c) => ({
      receipt: c.receiptNumber, cheque: c.chequeNumber, bank: present(c.bank) ? c.bank.trim() : '', dueDate: c.dueDate,
      customer: `${c.customer.code} ${locale === 'ar' && present(c.customer.nameAr) ? c.customer.nameAr : c.customer.name}`,
      amount: formatAmount(c.amount), bouncedOn: c.bouncedOn,
    })),
  };
}

export const transferPrintHref = (id: string) => `/cash/transfers/print?id=${encodeURIComponent(id)}`;
