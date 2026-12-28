/**
 * A payment reminder as a plain-text email, in English or Arabic, with the same
 * words as the printed letter (web i18n rem.level.*, rem.letter.*, rem.dear,
 * rem.totalDue, rem.alreadyPaid, rem.signOff): keep the two in step.
 */
import { Money } from '@impact-erp/domain';

export type EmailLanguage = 'en' | 'ar';

const TEXT = {
  en: {
    level: { 1: 'Payment reminder', 2: 'Second payment reminder', 3: 'Final notice' } as Record<number, string>,
    letter: {
      1: 'According to our records, the invoices below are past their due date. We would be grateful if you would pay the amount due at your earliest convenience.',
      2: 'We have already reminded you about the invoices below, which are still unpaid. Please pay the amount due within seven days, or contact us if there is a question about any of them.',
      3: 'Despite our earlier reminders, the invoices below remain unpaid. Please pay the amount due within seven days of this notice, or contact us without delay.',
    } as Record<number, string>,
    dear: (name: string) => `Dear ${name},`,
    from: (seller: string) => `from ${seller}`,
    line: (i: ReminderInvoice) => `- ${i.invoiceNumber}, dated ${i.invoiceDate}, due ${i.dueDate} (${i.daysOverdue} days late): ${amount(i.open)} ${i.currency}`,
    accountLine: (code: string, date: string) => `Account ${code}, ${date}`,
    totalDue: 'Total due',
    alreadyPaid: 'If you have paid in the meantime, please disregard this letter, and thank you.',
    signOff: 'Yours faithfully,',
  },
  ar: {
    level: { 1: 'تذكير بالدفع', 2: 'تذكير ثانٍ بالدفع', 3: 'إنذار نهائي' } as Record<number, string>,
    letter: {
      1: 'تشير سجلاتنا إلى أن الفواتير أدناه تجاوزت تاريخ استحقاقها. نرجو التكرم بسداد المبلغ المستحق في أقرب وقت ممكن.',
      2: 'سبق أن ذكّرناكم بالفواتير أدناه، وما زالت غير مسددة. نرجو سداد المبلغ المستحق خلال سبعة أيام، أو التواصل معنا إن كان لديكم استفسار بشأن أي منها.',
      3: 'رغم تذكيراتنا السابقة، ما زالت الفواتير أدناه غير مسددة. نرجو سداد المبلغ المستحق خلال سبعة أيام من تاريخ هذا الإنذار، أو التواصل معنا دون تأخير.',
    } as Record<number, string>,
    dear: (name: string) => `السادة ${name} المحترمين،`,
    from: (seller: string) => `من ${seller}`,
    line: (i: ReminderInvoice) => `- ${i.invoiceNumber}، بتاريخ ${i.invoiceDate}، مستحقة في ${i.dueDate} (متأخرة ${i.daysOverdue} يوماً): ${amount(i.open)} ${i.currency}`,
    accountLine: (code: string, date: string) => `الحساب ${code}، ${date}`,
    totalDue: 'إجمالي المستحق',
    alreadyPaid: 'إن كنتم قد سددتم في هذه الأثناء، فنرجو إهمال هذه الرسالة، مع الشكر.',
    signOff: 'وتفضلوا بقبول فائق الاحترام،',
  },
};

export type ReminderInvoice = { invoiceNumber: string; invoiceDate: string; dueDate: string; currency: string; open: string; daysOverdue: number };

/** 1234.5 -> '1,234.50' (two decimals, as the screens show amounts). */
export function amount(value: string): string {
  const fixed = Money.toString(Money.round(value)).replace(/(\.\d{2})\d*$/, '$1');
  const [whole = '0', cents = '00'] = fixed.replace('-', '').split('.');
  return `${fixed.startsWith('-') ? '-' : ''}${whole.replace(/\B(?=(\d{3})+(?!\d))/g, ',')}.${cents.padEnd(2, '0')}`;
}

export function reminderEmail(input: {
  language: EmailLanguage; level: number; date: string; seller: string;
  customer: { code: string; name: string; nameAr: string | null };
  invoices: ReminderInvoice[]; totals: Array<{ currency: string; amount: string }>;
}): { subject: string; text: string } {
  const t = TEXT[input.language];
  const level = Math.min(Math.max(input.level, 1), 3);
  const name = input.language === 'ar' && input.customer.nameAr ? input.customer.nameAr : input.customer.name;
  const totals = input.totals.map((x) => `${amount(x.amount)} ${x.currency}`).join(' + ');
  return {
    subject: `${t.level[level]} ${t.from(input.seller)}`,
    text: [
      t.level[level],
      t.accountLine(input.customer.code, input.date),
      '',
      t.dear(name),
      '',
      t.letter[level],
      '',
      ...input.invoices.map(t.line),
      '',
      `${t.totalDue}: ${totals}`,
      '',
      t.alreadyPaid,
      '',
      t.signOff,
      input.seller,
    ].join('\n'),
  };
}
