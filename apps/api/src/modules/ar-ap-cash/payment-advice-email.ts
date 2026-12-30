/**
 * A supplier payment advice as a plain-text email, in English or Arabic: what
 * was paid, when, how, to which account (its last four characters only), and
 * for which invoices.
 */
import { amount } from './reminder-email.js';
import type { EmailLanguage } from './reminder-email.js';

export type AdviceInvoice = { invoiceNumber: string; invoiceDate: string; amount: string };

/** Payment methods in words (also used by receipt emails). */
export const METHOD = {
  en: { BANK_TRANSFER: 'bank transfer', CHEQUE: 'cheque', CASH: 'cash', CARD: 'card', OPENING_BALANCE: 'opening balance' } as Record<string, string>,
  ar: { BANK_TRANSFER: 'تحويل مصرفي', CHEQUE: 'شيك', CASH: 'نقداً', CARD: 'بطاقة', OPENING_BALANCE: 'رصيد افتتاحي' } as Record<string, string>,
};

const TEXT = {
  en: {
    title: 'Payment advice',
    subject: (number: string, seller: string) => `Payment advice ${number} from ${seller}`,
    dear: (name: string) => `Dear ${name},`,
    paid: (total: string, date: string, method: string, ending: string | null) =>
      `We have paid you ${total} on ${date} by ${method}${ending ? `, to your account ending ${ending}` : ''}. It settles the invoices below:`,
    line: (i: AdviceInvoice, currency: string) => `- ${i.invoiceNumber}, dated ${i.invoiceDate}: ${amount(i.amount)} ${currency}`,
    total: 'Total paid',
    reference: 'Our reference',
    question: 'If anything here does not match your records, please let us know.',
    attached: 'The payment voucher is attached as a PDF.',
    signOff: 'Yours faithfully,',
  },
  ar: {
    title: 'إشعار دفع',
    subject: (number: string, seller: string) => `إشعار دفع ${number} من ${seller}`,
    dear: (name: string) => `السادة ${name} المحترمين،`,
    paid: (total: string, date: string, method: string, ending: string | null) =>
      `دفعنا لكم ${total} بتاريخ ${date} عبر ${method}${ending ? `، إلى حسابكم المنتهي بـ ${ending}` : ''}. وهي تسدّد الفواتير أدناه:`,
    line: (i: AdviceInvoice, currency: string) => `- ${i.invoiceNumber}، بتاريخ ${i.invoiceDate}: ${amount(i.amount)} ${currency}`,
    total: 'إجمالي المدفوع',
    reference: 'مرجعنا',
    question: 'إن لم يطابق أي شيء هنا سجلاتكم، نرجو إعلامنا.',
    attached: 'تجدون سند الصرف مرفقاً بصيغة PDF.',
    signOff: 'وتفضلوا بقبول فائق الاحترام،',
  },
};

/** The last four characters of the IBAN, else of the account number, else null. */
export function accountEnding(bank: { iban: string | null; accountNumber: string | null } | null): string | null {
  const account = (bank?.iban || bank?.accountNumber || '').replace(/\s+/g, '');
  return account.length >= 4 ? account.slice(-4) : null;
}

export function paymentAdviceEmail(input: {
  language: EmailLanguage; seller: string; paymentNumber: string; date: string; method: string; currency: string; total: string;
  supplier: { name: string; nameAr: string | null }; bank: { iban: string | null; accountNumber: string | null } | null;
  invoices: AdviceInvoice[]; reference: string;
  /** The payment voucher goes with it as a PDF (voucher-pdf.ts). */
  attached?: boolean;
}): { subject: string; text: string } {
  const t = TEXT[input.language];
  const name = input.language === 'ar' && input.supplier.nameAr ? input.supplier.nameAr : input.supplier.name;
  const method = METHOD[input.language][input.method] ?? input.method;
  const total = `${amount(input.total)} ${input.currency}`;
  return {
    subject: t.subject(input.paymentNumber, input.seller),
    text: [
      t.title,
      `${input.paymentNumber}, ${input.date}`,
      '',
      t.dear(name),
      '',
      t.paid(total, input.date, method, input.method === 'BANK_TRANSFER' ? accountEnding(input.bank) : null),
      '',
      ...input.invoices.map((i) => t.line(i, input.currency)),
      '',
      `${t.total}: ${total}`,
      `${t.reference}: ${input.reference}`,
      '',
      t.question,
      ...(input.attached ? [t.attached] : []),
      '',
      t.signOff,
      input.seller,
    ].join('\n'),
  };
}
