/**
 * The printable refund voucher: money paid back to a customer out of what was left on their account
 * (a payment voucher), or money a supplier paid back into the company's account (a receipt voucher).
 * The party, the amount in figures and words, the cash or bank account, the receipt, payment or credit
 * note it came from, the rate for a foreign currency, the journal and who recorded it, and lines to sign.
 * Worked out from the refund and the company; the pages (app/ar|ap/refunds/print) only lay it out.
 */
import { amountInWords } from './amount-words';
import { formatAmount } from './amounts';
import type { Kind } from './ar-ap';
import { translate, type Locale, type MessageKey } from './i18n';
import type { PrintSeller } from './invoice-print';
import type { RefundDetail } from './refunds';

export type RefundDocument = {
  kind: Kind; title: MessageKey; partyLabel: MessageKey; sourceLabel: MessageKey;
  number: string; date: string; currency: string; amount: string; inWords: string | null;
  party: string; cashAccount: string; source: string; reference: string | null;
  rate: string | null; journal: string | null;
  company: { name: string; details: string[] };
  recordedBy: string; recordedOn: string;
  signatures: [MessageKey, MessageKey];
};

const present = (value: string | null | undefined): value is string => !!value && value.trim() !== '';

export function refundDocument(refund: RefundDetail, kind: Kind, company: PrintSeller, baseCurrency: string | null, locale: Locale = 'en'): RefundDocument {
  const T = (key: MessageKey, params?: Record<string, string>) => translate(locale, key, params);
  const foreign = !!baseCurrency && refund.currency.trim() !== baseCurrency.trim();
  const party = refund.party;
  return {
    kind, title: `rfprint.title.${kind}`, partyLabel: `rfprint.party.${kind}`,
    sourceLabel: refund.sourceType === 'CREDIT_NOTE' ? 'rfprint.source.credit' : `rfprint.source.${kind}`,
    number: refund.number, date: refund.date, currency: refund.currency.trim(),
    amount: formatAmount(refund.amount), inWords: amountInWords(refund.amount, refund.currency.trim(), locale),
    party: `${party.code} ${locale === 'ar' && present(party.nameAr) ? party.nameAr : party.name}`,
    cashAccount: refund.cashAccount, source: refund.sourceNumber, reference: present(refund.reference) ? refund.reference.trim() : null,
    rate: foreign ? refund.exchangeRate : null, journal: refund.journalNumber,
    company: {
      name: company.legalName || company.name,
      details: [present(company.taxId) ? T('print.taxId', { value: company.taxId }) : null,
        present(company.registrationNumber) ? T('print.registration', { value: company.registrationNumber }) : null].filter(present),
    },
    recordedBy: refund.createdByName ?? '', recordedOn: refund.createdAt.slice(0, 10),
    signatures: kind === 'ar' ? ['rfprint.sign.paidBy', 'rfprint.sign.receivedBy'] : ['rfprint.sign.receivedByUs', 'rfprint.sign.approvedBy'],
  };
}

export const refundPrintHref = (id: string, kind: Kind) => `/${kind}/refunds/print?id=${encodeURIComponent(id)}`;
