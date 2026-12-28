/**
 * A customer's or supplier's statement of account as a PDF, in English or Arabic: the same sheet
 * as the web's printable statement (apps/web components/StatementScreen.tsx) with the same words
 * (web i18n stmt.*, stmt.ap.*): keep the two in step. For downloading, and for the customer
 * statement email.
 */
import type { Buffer } from 'node:buffer';
import { Money } from '@impact-erp/domain';
import { html, type SafeHtml } from '../../services/html-template.js';
import { htmlToPdf } from '../../services/pdf.js';
import { amount } from './reminder-email.js';
import { AGE_BUCKETS, readStatement, type AgeBucket, type Side, type StatementBounds } from './party-statement.js';
import { bdi, filled, labelled, pdfFileName, pdfPage, sellerBlock, taxIdLabel, type PdfLanguage, type PdfSeller } from './document-pdf.js';

const WORDS = {
  en: {
    title: 'Statement of account', customer: 'Customer', code: 'Customer code', period: 'Period', currency: 'Currency',
    balanceDue: 'Balance due', inCredit: 'In credit', date: 'Date', document: 'Document', details: 'Details',
    invoiced: 'Invoiced', paid: 'Paid', balance: 'Balance', opening: 'Balance brought forward', closing: 'Closing balance',
    INVOICE: (n: string) => `Invoice ${n}`, RECEIPT: (n: string) => `Receipt ${n}`, PAYMENT: (n: string) => `Receipt ${n}`,
    CREDIT_NOTE: (n: string) => `Credit note ${n}`, REFUND: (n: string) => `Refund ${n}`, BOUNCED_CHEQUE: (n: string) => `Bounced cheque ${n}`,
    due: (d: string) => `Due ${d}`, nothing: 'No invoices or receipts in this period.',
    ageing: (d: SafeHtml) => html`What is owed, by age, on ${d}`, unapplied: 'Paid, not yet applied',
    age: { current: 'Not yet due', days1to30: '1–30 days late', days31to60: '31–60 days late', days61to90: '61–90 days late', over90: 'Over 90 days late' },
  },
  ar: {
    title: 'كشف حساب', customer: 'العميل', code: 'رمز العميل', period: 'الفترة', currency: 'العملة',
    balanceDue: 'الرصيد المستحق', inCredit: 'رصيد دائن لصالح العميل', date: 'التاريخ', document: 'المستند', details: 'التفاصيل',
    invoiced: 'المفوتر', paid: 'المدفوع', balance: 'الرصيد', opening: 'الرصيد المرحّل', closing: 'الرصيد الختامي',
    INVOICE: (n: string) => `فاتورة ${n}`, RECEIPT: (n: string) => `سند قبض ${n}`, PAYMENT: (n: string) => `سند قبض ${n}`,
    CREDIT_NOTE: (n: string) => `إشعار دائن ${n}`, REFUND: (n: string) => `رد مبلغ ${n}`, BOUNCED_CHEQUE: (n: string) => `شيك مرتجع ${n}`,
    due: (d: string) => `تستحق في ${d}`, nothing: 'لا فواتير ولا مقبوضات في هذه الفترة.',
    ageing: (d: SafeHtml) => html`المستحق حسب العمر في ${d}`, unapplied: 'مدفوع غير مخصص',
    age: { current: 'غير مستحق بعد', days1to30: 'متأخر 1–30 يومًا', days31to60: 'متأخر 31–60 يومًا', days61to90: 'متأخر 61–90 يومًا', over90: 'متأخر أكثر من 90 يومًا' },
  },
} as const;

/** On a supplier's statement: the words that differ from a customer's. */
const SUPPLIER_WORDS = {
  en: { customer: 'Supplier', code: 'Supplier code', settlement: (n: string) => `Payment ${n}`, inCredit: 'Paid in advance' },
  ar: { customer: 'المورد', code: 'رمز المورد', settlement: (n: string) => `سند صرف ${n}`, inCredit: 'مدفوع مقدمًا' },
} as const;

type Read = Awaited<ReturnType<typeof readStatement>>;
/** A statement as readStatement gives it (GET …/customers/:partyId/statement). */
export type Statement = Extract<Read, { statement: unknown }>['statement'];

type Queryable = Parameters<typeof readStatement>[0];

const isZero = (value: string) => Money.isZero(Money.round(value));
const negative = (value: string) => Money.isNegative(Money.round(value));

/** The statement's own style, on top of the documents' base style (no user data in it). */
const STYLE = `
.buyer { font-size: 11.5pt; font-weight: 600; }
.parties { display: flex; justify-content: space-between; gap: 24px; margin: 16px 0; }
.facts { display: grid; grid-template-columns: auto auto; gap: 2px 16px; margin: 0; align-self: flex-start; }
.facts dt { color: #6b7280; }
.facts dd { margin: 0; font-weight: 600; text-align: end; font-variant-numeric: tabular-nums; }
table { width: 100%; border-collapse: collapse; margin-top: 8px; }
th { padding: 6px 5px; border-bottom: 1px solid #111827; font-size: 8.5pt; font-weight: 600; color: #374151; text-align: start; vertical-align: bottom; }
td { padding: 6px 5px; border-bottom: 1px solid #e5e7eb; vertical-align: top; }
.number { text-align: end; white-space: nowrap; font-variant-numeric: tabular-nums; }
thead { display: table-header-group; }
tr { break-inside: avoid; }
.carried td, .closing td { font-weight: 600; background: #f9fafb; }
.closing td { border-top: 1px solid #111827; border-bottom: 0; }
.subhead { margin: 24px 0 4px; font-size: 10pt; font-weight: 600; color: #374151; break-after: avoid; }
.ageing th, .ageing td { width: 1%; }
`;

/** The statement as an HTML document, ready to print. */
export function statementPdfHtml(st: Statement, seller: PdfSeller, language: PdfLanguage, side: Side = 'customer'): string {
  const sw = SUPPLIER_WORDS[language];
  const w = side === 'customer' ? WORDS[language] : { ...WORDS[language], customer: sw.customer, code: sw.code, inCredit: sw.inCredit, RECEIPT: sw.settlement, PAYMENT: sw.settlement };
  const p = st.party;
  const name = language === 'ar' && filled(p.nameAr) ? p.nameAr : p.name;
  const details = [labelled(taxIdLabel(language), p.taxId), labelled('', p.email), labelled('', p.phone)].filter((d) => d !== null);
  const money = (value: string) => html`<bdi dir="ltr">${amount(value)}</bdi>`;
  const inCredit = negative(st.closingBalance) && !isZero(st.closingBalance);
  const balanceWord = inCredit ? w.inCredit : w.balanceDue;
  const t = st.totals;
  const added = Money.toString(Money.sum([t.invoiced, t.refunded, t.bounced]));
  const takenOff = Money.toString(Money.sum([t.paid, t.credited]));
  // What was paid but not yet set against an invoice is shown taken off.
  const unapplied = isZero(st.ageing.unapplied) ? null : amount(Money.toString(Money.neg(Money.round(st.ageing.unapplied))));

  const body = html`<header class="head">
  ${sellerBlock(seller, language)}
  <h1 class="title">${w.title}</h1>
</header>
<section class="parties">
  <div><div class="label">${w.customer}</div><div class="buyer">${bdi(name)}</div>${details.map((d) => html`<div class="muted">${d}</div>`)}</div>
  <dl class="facts">
    <dt>${w.code}</dt><dd>${bdi(p.code)}</dd>
    <dt>${w.period}</dt><dd>${bdi(st.from)} – ${bdi(st.to)}</dd>
    <dt>${w.currency}</dt><dd>${st.currency}</dd>
    <dt>${balanceWord}</dt><dd><bdi dir="ltr">${amount(st.closingBalance)} ${st.currency}</bdi></dd>
  </dl>
</section>
<table>
  <thead><tr>
    <th>${w.date}</th><th>${w.document}</th><th>${w.details}</th>
    <th class="number">${w.invoiced}</th><th class="number">${w.paid}</th><th class="number">${w.balance}</th>
  </tr></thead>
  <tbody>
    <tr class="carried"><td>${bdi(st.from)}</td><td colspan="4">${w.opening}</td><td class="number">${money(st.openingBalance)}</td></tr>
    ${st.entries.map((e) => html`<tr>
      <td>${bdi(e.date)}</td>
      <td>${w[e.type](e.number)}</td>
      <td class="muted">${e.type === 'INVOICE' ? w.due(e.dueDate ?? '') : bdi(e.reference ?? '')}</td>
      <td class="number">${isZero(e.invoiced) ? '' : money(e.invoiced)}</td>
      <td class="number">${isZero(e.paid) ? '' : money(e.paid)}</td>
      <td class="number">${money(e.balance)}</td>
    </tr>`)}
    ${st.entries.length === 0 ? html`<tr><td colspan="6" class="muted">${w.nothing}</td></tr>` : null}
    <tr class="closing"><td>${bdi(st.to)}</td><td colspan="2">${w.closing}</td>
      <td class="number">${money(added)}</td><td class="number">${money(takenOff)}</td><td class="number">${money(st.closingBalance)}</td></tr>
  </tbody>
</table>
<h2 class="subhead">${w.ageing(bdi(st.to))}</h2>
<table class="ageing">
  <thead><tr>
    ${AGE_BUCKETS.map((b: AgeBucket) => html`<th class="number">${w.age[b]}</th>`)}
    ${unapplied ? html`<th class="number">${w.unapplied}</th>` : null}
    <th class="number">${balanceWord}</th>
  </tr></thead>
  <tbody><tr>
    ${AGE_BUCKETS.map((b: AgeBucket) => html`<td class="number">${money(st.ageing[b])}</td>`)}
    ${unapplied ? html`<td class="number"><bdi dir="ltr">${unapplied}</bdi></td>` : null}
    <td class="number"><strong>${money(st.ageing.total)}</strong></td>
  </tr></tbody>
</table>`;
  return pdfPage({ language, title: `${w.title} ${name} ${st.to}`, style: STYLE, body });
}

/** The company sending the statement. */
async function loadSeller(pg: Queryable, entityId: string): Promise<PdfSeller> {
  const row = (await pg.query(
    "SELECT COALESCE(NULLIF(legal_name, ''), name) AS name, tax_id, registration_number FROM legal_entity WHERE id = $1", [entityId]
  )).rows[0];
  return { name: row?.name ?? '', taxId: row?.tax_id ?? null, registrationNumber: row?.registration_number ?? null };
}

/** The file name, in Latin letters whatever the language: "Statement-C001-2026-12-31.pdf". */
export const statementFileName = (st: Statement) => pdfFileName(`Statement-${st.party.code}-${st.to}`);

/** The statement as a PDF for a statement already read (the email has it). */
export async function statementPdfFor(pg: Queryable, entityId: string, st: Statement, language: PdfLanguage, side: Side = 'customer'): Promise<{ filename: string; pdf: Buffer }> {
  return { filename: statementFileName(st), pdf: await htmlToPdf(statementPdfHtml(st, await loadSeller(pg, entityId), language, side)) };
}

/** A customer's (supplier's) statement as a PDF for the bounds, or why it cannot be read (as GET …/statement refuses). */
export async function statementPdf(pg: Queryable, side: Side, entityId: string, partyId: string, bounds: StatementBounds, language: PdfLanguage) {
  const result = await readStatement(pg, side, entityId, partyId, bounds);
  if ('refused' in result) return result;
  return { made: await statementPdfFor(pg, entityId, result.statement, language, side) };
}
