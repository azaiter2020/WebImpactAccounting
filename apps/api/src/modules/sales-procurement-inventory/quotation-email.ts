/**
 * A sales quotation as a plain-text email, in English or Arabic, with the same
 * words as the printed quotation where they overlap (web i18n qprint.* and
 * print.*: quotation, valid until, subtotal, tax, total): keep them in step.
 */
import { Money } from '@impact-erp/domain';
import { amount, type EmailLanguage } from '../ar-ap-cash/reminder-email.js';
import { quantity } from '../ar-ap-cash/invoice-email.js';

export type QuotationEmailLine = { item: string; quantity: string; unitPrice: string; discount: string; taxAmount: string; lineTotal: string };

const TEXT = {
  en: {
    title: 'Quotation',
    subject: (number: string, seller: string) => `Quotation ${number} from ${seller}`,
    dear: (name: string) => `Dear ${name},`,
    intro: (number: string, date: string, until: string) => `Thank you for your enquiry. Please find below our quotation ${number} dated ${date}, valid until ${until}.`,
    line: (l: QuotationEmailLine, currency: string, n: number) =>
      `${n}. ${l.item}: ${quantity(l.quantity)} x ${amount(l.unitPrice)}${Money.isZero(l.discount) ? '' : ` - discount ${amount(l.discount)}`}${Money.isZero(l.taxAmount) ? '' : ` + tax ${amount(l.taxAmount)}`} = ${amount(l.lineTotal)} ${currency}`,
    subtotal: 'Subtotal',
    tax: 'Tax',
    total: 'Total',
    note: 'Note',
    accept: (number: string) => `To accept, reply quoting ${number} and we will confirm your order.`,
    attached: 'The quotation is attached as a PDF.',
    sellerTax: (id: string) => `Tax number: ${id}`,
    signOff: 'Yours faithfully,',
  },
  ar: {
    title: 'عرض سعر',
    subject: (number: string, seller: string) => `عرض السعر ${number} من ${seller}`,
    dear: (name: string) => `السادة ${name} المحترمين،`,
    intro: (number: string, date: string, until: string) => `نشكركم على استفساركم. تجدون أدناه عرض السعر رقم ${number} بتاريخ ${date}، وهو صالح حتى ${until}.`,
    line: (l: QuotationEmailLine, currency: string, n: number) =>
      `${n}. ${l.item}: ${quantity(l.quantity)} × ${amount(l.unitPrice)}${Money.isZero(l.discount) ? '' : ` - خصم ${amount(l.discount)}`}${Money.isZero(l.taxAmount) ? '' : ` + ضريبة ${amount(l.taxAmount)}`} = ${amount(l.lineTotal)} ${currency}`,
    subtotal: 'المجموع قبل الضريبة',
    tax: 'الضريبة',
    total: 'المجموع',
    note: 'ملاحظة',
    accept: (number: string) => `للقبول، يرجى الرد مع ذكر الرقم ${number} وسنؤكد طلبكم.`,
    attached: 'تجدون عرض السعر مرفقاً بصيغة PDF.',
    sellerTax: (id: string) => `الرقم الضريبي: ${id}`,
    signOff: 'وتفضلوا بقبول فائق الاحترام،',
  },
};

export function quotationEmail(input: {
  language: EmailLanguage; seller: { name: string; taxId: string | null };
  customer: { name: string; nameAr: string | null };
  quotation: { number: string; date: string; validUntil: string; currency: string; subtotal: string; tax: string; total: string; note: string | null };
  lines: QuotationEmailLine[];
  /** The quotation goes with it as a PDF (order-pdf.ts). */
  attached?: boolean;
}): { subject: string; text: string } {
  const t = TEXT[input.language];
  const q = input.quotation;
  const name = input.language === 'ar' && input.customer.nameAr ? input.customer.nameAr : input.customer.name;
  const money = (value: string) => `${amount(value)} ${q.currency}`;
  return {
    subject: t.subject(q.number, input.seller.name),
    text: [
      `${t.title} ${q.number}`,
      '',
      t.dear(name),
      '',
      t.intro(q.number, q.date, q.validUntil),
      '',
      ...input.lines.map((l, i) => t.line(l, q.currency, i + 1)),
      '',
      `${t.subtotal}: ${money(q.subtotal)}`,
      `${t.tax}: ${money(q.tax)}`,
      `${t.total}: ${money(q.total)}`,
      ...(q.note?.trim() ? ['', `${t.note}: ${q.note.trim()}`] : []),
      '',
      t.accept(q.number),
      ...(input.attached ? [t.attached] : []),
      '',
      t.signOff,
      input.seller.name,
      ...(input.seller.taxId ? [t.sellerTax(input.seller.taxId)] : []),
    ].join('\n'),
  };
}
