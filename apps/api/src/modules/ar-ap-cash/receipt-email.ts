/**
 * A posted customer receipt as a plain-text email, in English or Arabic, with
 * the same words as the printed receipt voucher where they overlap (web i18n
 * rcpt.*: receipt, received from, paid by, reference, in payment of, invoice,
 * kept on account): keep the two in step.
 */
import { Money } from '@impact-erp/domain';
import { amount, type EmailLanguage } from './reminder-email.js';
import { METHOD } from './payment-advice-email.js';

export type ReceiptAllocation = { invoiceNumber: string; amount: string };

const TEXT = {
  en: {
    title: 'Receipt',
    subject: (number: string, seller: string) => `Receipt ${number} from ${seller}`,
    dear: (name: string) => `Dear ${name},`,
    received: (total: string, date: string, method: string) => `Thank you: we have received ${total} from you on ${date}, paid by ${method}.`,
    reference: 'Reference',
    for: 'In payment of:',
    invoice: (number: string) => `Invoice ${number}`,
    onAccount: 'Kept on account',
    nothingApplied: 'It is kept on your account, to be set against your next invoices.',
    attached: 'The receipt is attached as a PDF.',
    signOff: 'Yours faithfully,',
  },
  ar: {
    title: 'سند قبض',
    subject: (number: string, seller: string) => `سند قبض ${number} من ${seller}`,
    dear: (name: string) => `السادة ${name} المحترمين،`,
    received: (total: string, date: string, method: string) => `شكراً لكم: استلمنا منكم ${total} بتاريخ ${date}، طريقة الدفع: ${method}.`,
    reference: 'المرجع',
    for: 'وذلك عن:',
    invoice: (number: string) => `الفاتورة ${number}`,
    onAccount: 'رصيد على الحساب',
    nothingApplied: 'وقد أُبقي المبلغ رصيداً على حسابكم يُخصم من فواتيركم القادمة.',
    attached: 'تجدون سند القبض مرفقاً بصيغة PDF.',
    signOff: 'وتفضلوا بقبول فائق الاحترام،',
  },
};

export function receiptEmail(input: {
  language: EmailLanguage; seller: string; customer: { name: string; nameAr: string | null };
  receipt: { number: string; date: string; currency: string; amount: string; unapplied: string; method: string; reference: string | null };
  allocations: ReceiptAllocation[];
  /** The voucher goes with it as a PDF (receipt-pdf.ts). */
  attached?: boolean;
}): { subject: string; text: string } {
  const t = TEXT[input.language];
  const r = input.receipt;
  const name = input.language === 'ar' && input.customer.nameAr ? input.customer.nameAr : input.customer.name;
  const money = (value: string) => `${amount(value)} ${r.currency}`;
  const method = METHOD[input.language][r.method] ?? r.method;
  return {
    subject: t.subject(r.number, input.seller),
    text: [
      `${t.title} ${r.number}, ${r.date}`,
      '',
      t.dear(name),
      '',
      t.received(money(r.amount), r.date, method),
      ...(r.reference ? [`${t.reference}: ${r.reference}`] : []),
      '',
      ...(input.allocations.length
        ? [
          t.for,
          ...input.allocations.map((a) => `- ${t.invoice(a.invoiceNumber)}: ${money(a.amount)}`),
          ...(Money.isZero(r.unapplied) ? [] : [`- ${t.onAccount}: ${money(r.unapplied)}`]),
        ]
        : [t.nothingApplied]),
      ...(input.attached ? ['', t.attached] : []),
      '',
      t.signOff,
      input.seller,
    ].join('\n'),
  };
}
