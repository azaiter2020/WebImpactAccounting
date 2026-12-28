/**
 * A posted customer invoice as a plain-text email, in English or Arabic, with
 * the same words as the printed invoice where they overlap (web i18n print.*:
 * invoice / tax invoice, subtotal, tax, total, paid, balance due): keep the two
 * in step.
 */
import { Money } from '@impact-erp/domain';
import { amount, type EmailLanguage } from './reminder-email.js';

export type InvoiceEmailLine = { description: string | null; quantity: string; unitPrice: string; discount?: string; taxAmount: string; lineTotal: string };

const TEXT = {
  en: {
    invoice: 'Invoice',
    taxInvoice: 'Tax invoice',
    subject: (title: string, number: string, seller: string) => `${title} ${number} from ${seller}`,
    dear: (name: string) => `Dear ${name},`,
    intro: (number: string, date: string, due: string) => `Please find below our invoice ${number} dated ${date}, due for payment by ${due}.`,
    line: (l: InvoiceEmailLine, currency: string, n: number) =>
      `${n}. ${l.description?.trim() || '-'}: ${quantity(l.quantity)} x ${amount(l.unitPrice)}${isZero(l.discount ?? '0') ? '' : ` - discount ${amount(l.discount!)}`}${isZero(l.taxAmount) ? '' : ` + tax ${amount(l.taxAmount)}`} = ${amount(l.lineTotal)} ${currency}`,
    subtotal: 'Subtotal',
    tax: 'Tax',
    total: 'Total',
    paid: 'Paid',
    balance: 'Balance due',
    sellerTax: (id: string) => `Tax number: ${id}`,
    quote: (number: string) => `Please quote ${number} with your payment.`,
    attached: 'The invoice is attached as a PDF.',
    signOff: 'Yours faithfully,',
  },
  ar: {
    invoice: 'فاتورة',
    taxInvoice: 'فاتورة ضريبية',
    subject: (title: string, number: string, seller: string) => `${title} ${number} من ${seller}`,
    dear: (name: string) => `السادة ${name} المحترمين،`,
    intro: (number: string, date: string, due: string) => `تجدون أدناه فاتورتنا رقم ${number} بتاريخ ${date}، ويستحق سدادها في ${due}.`,
    line: (l: InvoiceEmailLine, currency: string, n: number) =>
      `${n}. ${l.description?.trim() || '-'}: ${quantity(l.quantity)} × ${amount(l.unitPrice)}${isZero(l.discount ?? '0') ? '' : ` - خصم ${amount(l.discount!)}`}${isZero(l.taxAmount) ? '' : ` + ضريبة ${amount(l.taxAmount)}`} = ${amount(l.lineTotal)} ${currency}`,
    subtotal: 'المجموع قبل الضريبة',
    tax: 'الضريبة',
    total: 'المجموع',
    paid: 'المدفوع',
    balance: 'الرصيد المستحق',
    sellerTax: (id: string) => `الرقم الضريبي: ${id}`,
    quote: (number: string) => `نرجو ذكر الرقم ${number} عند السداد.`,
    attached: 'تجدون الفاتورة مرفقة بصيغة PDF.',
    signOff: 'وتفضلوا بقبول فائق الاحترام،',
  },
};

const isZero = (value: string) => Money.isZero(value);

/** '2.500000' -> '2.5', '3.000000' -> '3'. */
export function quantity(value: string): string {
  const [whole = '0', fraction = ''] = String(value).split('.');
  const kept = fraction.replace(/0+$/, '');
  return kept ? `${whole}.${kept}` : whole;
}

export function invoiceEmail(input: {
  language: EmailLanguage; seller: { name: string; taxId: string | null };
  customer: { name: string; nameAr: string | null };
  invoice: { number: string; date: string; dueDate: string; currency: string; subtotal: string; tax: string; total: string; paid: string };
  lines: InvoiceEmailLine[];
  /** The invoice goes with it as a PDF (invoice-pdf.ts). */
  attached?: boolean;
}): { subject: string; text: string } {
  const t = TEXT[input.language];
  const { invoice: inv } = input;
  const title = isZero(inv.tax) ? t.invoice : t.taxInvoice;
  const name = input.language === 'ar' && input.customer.nameAr ? input.customer.nameAr : input.customer.name;
  const money = (value: string) => `${amount(value)} ${inv.currency}`;
  const paid = !isZero(inv.paid);
  return {
    subject: t.subject(title, inv.number, input.seller.name),
    text: [
      `${title} ${inv.number}`,
      '',
      t.dear(name),
      '',
      t.intro(inv.number, inv.date, inv.dueDate),
      '',
      ...input.lines.map((l, i) => t.line(l, inv.currency, i + 1)),
      '',
      `${t.subtotal}: ${money(inv.subtotal)}`,
      `${t.tax}: ${money(inv.tax)}`,
      `${t.total}: ${money(inv.total)}`,
      ...(paid ? [`${t.paid}: ${money(inv.paid)}`, `${t.balance}: ${money(Money.toString(Money.sub(inv.total, inv.paid)))}`] : []),
      '',
      t.quote(inv.number),
      ...(input.attached ? [t.attached] : []),
      '',
      t.signOff,
      input.seller.name,
      ...(input.seller.taxId ? [t.sellerTax(input.seller.taxId)] : []),
    ].join('\n'),
  };
}
