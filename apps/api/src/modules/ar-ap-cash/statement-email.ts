/**
 * A customer's statement of account as a plain-text email, in English or
 * Arabic, with the same words as the printed statement (web i18n stmt.*:
 * title, balance brought forward, invoice / receipt / credit note / refund,
 * due, closing balance, balance due / in credit, ageing labels, paid not yet
 * applied): keep the two in step.
 */
import { Money } from '@impact-erp/domain';
import { amount, type EmailLanguage } from './reminder-email.js';
import { AGE_BUCKETS, type AgeBucket, type Ageing, type StatementEntry } from './party-statement.js';

const TEXT = {
  en: {
    title: 'Statement of account',
    subject: (from: string, to: string, seller: string) => `Statement of account ${from} to ${to} from ${seller}`,
    account: (code: string, currency: string, from: string, to: string) => `Account ${code}, ${currency}, ${from} to ${to}`,
    dear: (name: string) => `Dear ${name},`,
    intro: (from: string, to: string, currency: string) => `Below is your statement of account for ${from} to ${to}, in ${currency}.`,
    opening: 'Balance brought forward',
    doc: { INVOICE: 'Invoice', RECEIPT: 'Receipt', PAYMENT: 'Payment', CREDIT_NOTE: 'Credit note', REFUND: 'Refund', BOUNCED_CHEQUE: 'Bounced cheque' } as Record<StatementEntry['type'], string>,
    due: (date: string) => `due ${date}`,
    balance: 'balance',
    nothing: 'No invoices or receipts in this period.',
    closing: (date: string) => `Closing balance on ${date}`,
    balanceDue: 'Balance due',
    inCredit: 'In credit',
    ageing: (date: string) => `What is owed, by age, on ${date}:`,
    age: { current: 'Not yet due', days1to30: '1–30 days late', days31to60: '31–60 days late', days61to90: '61–90 days late', over90: 'Over 90 days late' } as Record<AgeBucket, string>,
    unapplied: 'Paid, not yet applied',
    question: 'If anything here does not match your records, please let us know.',
    attached: 'The statement is attached as a PDF.',
    signOff: 'Yours faithfully,',
  },
  ar: {
    title: 'كشف حساب',
    subject: (from: string, to: string, seller: string) => `كشف حساب من ${from} إلى ${to} من ${seller}`,
    account: (code: string, currency: string, from: string, to: string) => `الحساب ${code}، ${currency}، من ${from} إلى ${to}`,
    dear: (name: string) => `السادة ${name} المحترمين،`,
    intro: (from: string, to: string, currency: string) => `تجدون أدناه كشف حسابكم من ${from} إلى ${to} بعملة ${currency}.`,
    opening: 'الرصيد المرحّل',
    doc: { INVOICE: 'فاتورة', RECEIPT: 'سند قبض', PAYMENT: 'سند صرف', CREDIT_NOTE: 'إشعار دائن', REFUND: 'رد مبلغ', BOUNCED_CHEQUE: 'شيك مرتجع' } as Record<StatementEntry['type'], string>,
    due: (date: string) => `تستحق في ${date}`,
    balance: 'الرصيد',
    nothing: 'لا فواتير ولا مقبوضات في هذه الفترة.',
    closing: (date: string) => `الرصيد الختامي في ${date}`,
    balanceDue: 'الرصيد المستحق',
    inCredit: 'رصيد دائن لصالح العميل',
    ageing: (date: string) => `المستحق حسب العمر في ${date}:`,
    age: { current: 'غير مستحق بعد', days1to30: 'متأخر 1–30 يومًا', days31to60: 'متأخر 31–60 يومًا', days61to90: 'متأخر 61–90 يومًا', over90: 'متأخر أكثر من 90 يومًا' } as Record<AgeBucket, string>,
    unapplied: 'مدفوع غير مخصص',
    question: 'إن كان في هذا الكشف ما لا يطابق سجلاتكم، فنرجو إعلامنا.',
    attached: 'تجدون كشف الحساب مرفقاً بصيغة PDF.',
    signOff: 'وتفضلوا بقبول فائق الاحترام،',
  },
};

export type StatementForEmail = {
  party: { code: string; name: string; nameAr: string | null };
  currency: string; from: string; to: string;
  openingBalance: string; entries: StatementEntry[]; closingBalance: string; ageing: Ageing;
};

export function statementEmail(input: {
  language: EmailLanguage; seller: string; statement: StatementForEmail;
  /** The statement goes with it as a PDF (statement-pdf.ts). */
  attached?: boolean;
}): { subject: string; text: string } {
  const t = TEXT[input.language];
  const st = input.statement;
  const name = input.language === 'ar' && st.party.nameAr ? st.party.nameAr : st.party.name;
  const money = (value: string) => `${amount(value)} ${st.currency}`;
  const inCredit = Money.isNegative(st.closingBalance);
  const entry = (e: StatementEntry) => {
    const moved = Money.isZero(e.invoiced) ? `-${amount(e.paid)}` : `+${amount(e.invoiced)}`;
    const detail = e.type === 'INVOICE' && e.dueDate ? ` (${t.due(e.dueDate)})` : e.reference ? ` (${e.reference})` : '';
    return `- ${e.date} ${t.doc[e.type]} ${e.number}${detail}: ${moved}, ${t.balance} ${amount(e.balance)}`;
  };
  const ages = AGE_BUCKETS.filter((b) => !Money.isZero(st.ageing[b])).map((b) => `- ${t.age[b]}: ${money(st.ageing[b])}`);
  if (!Money.isZero(st.ageing.unapplied)) ages.push(`- ${t.unapplied}: -${money(st.ageing.unapplied)}`);
  return {
    subject: t.subject(st.from, st.to, input.seller),
    text: [
      t.title,
      t.account(st.party.code, st.currency, st.from, st.to),
      '',
      t.dear(name),
      '',
      t.intro(st.from, st.to, st.currency),
      '',
      `${t.opening}: ${money(st.openingBalance)}`,
      ...(st.entries.length ? st.entries.map(entry) : [t.nothing]),
      `${t.closing(st.to)}: ${money(st.closingBalance)}`,
      `${inCredit ? t.inCredit : t.balanceDue}: ${money(st.closingBalance)}`,
      ...(ages.length ? ['', t.ageing(st.to), ...ages] : []),
      '',
      t.question,
      ...(input.attached ? [t.attached] : []),
      '',
      t.signOff,
      input.seller,
    ].join('\n'),
  };
}
