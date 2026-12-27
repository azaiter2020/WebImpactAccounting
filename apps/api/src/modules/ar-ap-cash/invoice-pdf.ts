/**
 * A customer invoice as a PDF, in English or Arabic (right to left): the same sheet as the
 * web's printable invoice (apps/web app/ar/invoices/print, lib/invoice-print.ts) with the same
 * words (web i18n print.*): keep the two in step. Printed by services/pdf.ts from the HTML
 * written here, for downloading and for the invoice email.
 *
 * Unlike the web page, which leaves off the company's tax and registration numbers for
 * someone without the company details permission, the PDF always carries them: it is the
 * document the customer receives.
 */
import { Buffer } from 'node:buffer';
import { amountInWords } from '@impact-erp/domain/amount-words';
import { Money } from '@impact-erp/domain';
import { SafeHtml, html } from '../../services/html-template.js';
import { htmlToPdf } from '../../services/pdf.js';
import { amount } from './reminder-email.js';

export type PdfLanguage = 'en' | 'ar';

const WORDS = {
  en: {
    invoice: 'Invoice', taxInvoice: 'Tax invoice', taxId: 'Tax number: ', registration: 'Registration number: ', billTo: 'Bill to',
    number: 'Invoice number', date: 'Invoice date', due: 'Due date', currency: 'Currency', item: 'Item', description: 'Description',
    quantity: 'Qty', unitPrice: 'Unit price', discount: 'Discount', net: 'Amount', tax: 'Tax', lineTotal: 'Total',
    subtotal: 'Subtotal', totalTax: 'Tax', total: 'Total', paid: 'Paid', balance: 'Balance due', inWords: 'Amount in words:',
    baseTotal: (currency: SafeHtml, value: SafeHtml, rate: SafeHtml) => html`Total in ${currency}: ${value} at a rate of ${rate}`,
    draft: 'Draft', draftNote: 'This is a draft. It is not an invoice until it is posted.',
  },
  ar: {
    invoice: 'فاتورة', taxInvoice: 'فاتورة ضريبية', taxId: 'الرقم الضريبي: ', registration: 'رقم السجل: ', billTo: 'إلى',
    number: 'رقم الفاتورة', date: 'تاريخ الفاتورة', due: 'تاريخ الاستحقاق', currency: 'العملة', item: 'الصنف', description: 'الوصف',
    quantity: 'الكمية', unitPrice: 'سعر الوحدة', discount: 'الخصم', net: 'المبلغ', tax: 'الضريبة', lineTotal: 'المجموع',
    subtotal: 'المجموع قبل الضريبة', totalTax: 'الضريبة', total: 'المجموع', paid: 'المدفوع', balance: 'الرصيد المستحق', inWords: 'المبلغ كتابةً:',
    baseTotal: (currency: SafeHtml, value: SafeHtml, rate: SafeHtml) => html`المجموع بـ${currency}: ${value} بسعر صرف ${rate}`,
    draft: 'مسودة', draftNote: 'هذه مسودة، ولا تصبح فاتورة إلا بعد ترحيلها.',
  },
} as const;

/** The invoice as the PDF needs it: amounts as the API stores them (decimal strings). */
export type InvoicePdfData = {
  number: string; date: string; dueDate: string; currency: string; status: string;
  subtotal: string; tax: string; total: string; paid: string;
  /** The rate posted and the total in the company's currency (null on an invoice in it). */
  baseCurrency: string; exchangeRate: string | null; totalFunc: string | null;
  seller: { name: string; taxId: string | null; registrationNumber: string | null };
  customer: { name: string; nameAr: string | null; taxId: string | null; email: string | null; phone: string | null };
  lines: Array<{ number: number; item: string | null; description: string | null; quantity: string; unitPrice: string; discount: string; tax: string; total: string }>;
};

type Queryable = { query: (sql: string, params?: unknown[]) => Promise<{ rows: any[] }> };

const filled = (value: string | null | undefined): value is string => !!value && value.trim() !== '';
const isZero = (value: string) => Money.isZero(Money.round(value));

/** "1,250.5" for 1250.5000: up to four places, no trailing zeros. */
function quantity(value: string): string {
  const [whole = '0', fraction = ''] = Money.toString(Money.round(value)).replace('-', '').split('.');
  const places = fraction.replace(/0+$/, '');
  return `${value.trim().startsWith('-') ? '-' : ''}${whole.replace(/\B(?=(\d{3})+(?!\d))/g, ',')}${places ? `.${places}` : ''}`;
}

/** A rate as stored, without trailing zeros. */
const rate = (value: string) => (value.includes('.') ? value.replace(/0+$/, '').replace(/\.$/, '') : value);

/** The customer invoice $2 of company $1, or null when it is not the company's. */
export async function loadInvoicePdfData(pg: Queryable, entityId: string, invoiceId: string): Promise<InvoicePdfData | null> {
  const row = (await pg.query(
    `SELECT i.invoice_number, i.invoice_date::text AS invoice_date, i.due_date::text AS due_date, i.currency, i.status,
            i.subtotal::text AS subtotal, i.tax_amount::text AS tax_amount, i.total_amount::text AS total_amount, i.paid_amount::text AS paid_amount,
            i.exchange_rate::text AS exchange_rate, i.total_func::text AS total_func,
            e.base_currency, COALESCE(NULLIF(e.legal_name, ''), e.name) AS seller_name, e.tax_id AS seller_tax_id, e.registration_number,
            c.name, c.name_ar, c.tax_id, c.email, c.phone
     FROM ar_invoice i
     JOIN legal_entity e ON e.id = i.legal_entity_id
     JOIN customer c ON c.id = i.customer_id
     WHERE i.id = $1 AND i.legal_entity_id = $2`,
    [invoiceId, entityId]
  )).rows[0];
  if (!row) return null;
  const lines = (await pg.query(
    `SELECT l.line_number, it.code AS item_code, l.description, l.quantity::text AS quantity, l.unit_price::text AS unit_price,
            COALESCE(l.discount_amount, 0)::text AS discount, l.tax_amount::text AS tax_amount, l.line_total::text AS line_total
     FROM ar_invoice_line l LEFT JOIN item it ON it.id = l.item_id
     WHERE l.invoice_id = $1 ORDER BY l.line_number`,
    [invoiceId]
  )).rows;
  return {
    number: row.invoice_number, date: row.invoice_date, dueDate: row.due_date, currency: String(row.currency).trim(), status: row.status,
    subtotal: row.subtotal, tax: row.tax_amount, total: row.total_amount, paid: row.paid_amount,
    baseCurrency: String(row.base_currency).trim(), exchangeRate: row.exchange_rate, totalFunc: row.total_func,
    seller: { name: row.seller_name, taxId: row.seller_tax_id, registrationNumber: row.registration_number },
    customer: { name: row.name, nameAr: row.name_ar, taxId: row.tax_id, email: row.email, phone: row.phone },
    lines: lines.map((l) => ({
      number: Number(l.line_number), item: l.item_code, description: l.description, quantity: l.quantity, unitPrice: l.unit_price,
      discount: l.discount, tax: l.tax_amount, total: l.line_total,
    })),
  };
}

/** The fixed style sheet (no user data in it, so not escaped). */
const STYLE = `
@page { size: A4; margin: 14mm; }
* { box-sizing: border-box; }
html { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
body { margin: 0; color: #111827; font-size: 10pt; line-height: 1.5;
  font-family: "Noto Sans", "Noto Naskh Arabic", "Noto Sans Arabic", "Segoe UI", Tahoma, Arial, sans-serif; }
[dir="rtl"] body, body[dir="rtl"] { font-family: "Noto Naskh Arabic", "Noto Sans Arabic", "Segoe UI", Tahoma, Arial, sans-serif; }
.head { display: flex; justify-content: space-between; align-items: flex-start; gap: 24px; padding-bottom: 12px; border-bottom: 2px solid #111827; }
.seller { font-size: 14pt; font-weight: 700; }
.title { margin: 0; font-size: 20pt; font-weight: 700; text-align: end; }
.muted { color: #4b5563; font-size: 9pt; }
.label { color: #6b7280; font-size: 8.5pt; font-weight: 600; text-transform: uppercase; letter-spacing: 0.04em; margin-bottom: 2px; }
[dir="rtl"] .label { text-transform: none; letter-spacing: 0; font-size: 9pt; }
.buyer { font-size: 11.5pt; font-weight: 600; }
.parties { display: flex; justify-content: space-between; gap: 24px; margin: 16px 0; }
.facts { display: grid; grid-template-columns: auto auto; gap: 2px 16px; margin: 0; align-self: flex-start; }
.facts dt { color: #6b7280; }
.facts dd { margin: 0; font-weight: 600; text-align: end; font-variant-numeric: tabular-nums; }
table { width: 100%; border-collapse: collapse; margin-top: 8px; }
th { padding: 6px 5px; border-bottom: 1px solid #111827; font-size: 8.5pt; font-weight: 600; color: #374151; text-align: start; }
td { padding: 6px 5px; border-bottom: 1px solid #e5e7eb; vertical-align: top; }
.number { text-align: end; white-space: nowrap; font-variant-numeric: tabular-nums; }
.nowrap { white-space: nowrap; }
thead { display: table-header-group; }
tr { break-inside: avoid; }
.totals { display: grid; grid-template-columns: auto minmax(110px, auto); gap: 3px 0; width: max-content; margin: 14px 0 0 auto; break-inside: avoid; }
[dir="rtl"] .totals { margin: 14px auto 0 0; }
.totals dt { color: #4b5563; }
.totals dd { margin: 0; padding-inline-start: 28px; text-align: end; font-variant-numeric: tabular-nums; }
.totals .grand { padding-top: 5px; border-top: 1px solid #111827; color: #111827; font-size: 11.5pt; font-weight: 700; }
.words { margin-top: 14px; }
.base { margin-top: 12px; text-align: end; }
.draft-note { margin: 10px 0 0; padding: 6px 10px; border: 1px dashed #b45309; border-radius: 4px; color: #92400e; background: #fffbeb; }
.watermark { position: fixed; inset: 0; display: flex; align-items: center; justify-content: center; pointer-events: none;
  font-size: 96pt; font-weight: 800; color: rgba(180, 83, 9, 0.08); transform: rotate(-24deg); text-transform: uppercase; }
`;

/** The invoice as an HTML document, ready to print. */
export function invoicePdfHtml(data: InvoicePdfData, language: PdfLanguage): string {
  const w = WORDS[language];
  const title = isZero(data.tax) ? w.invoice : w.taxInvoice;
  const draft = data.status === 'DRAFT';
  // Each value in its own direction (a Latin name or number inside Arabic text, and the reverse).
  const bdi = (value: string) => html`<bdi>${value}</bdi>`;
  const labelled = (label: string, value: string | null) => (filled(value) ? html`${label}${bdi(value)}` : null);
  const sellerDetails = [labelled(w.taxId, data.seller.taxId), labelled(w.registration, data.seller.registrationNumber)].filter((d) => d !== null);
  const c = data.customer;
  const buyerName = language === 'ar' && filled(c.nameAr) ? c.nameAr : c.name;
  const buyerDetails = [labelled(w.taxId, c.taxId), labelled('', c.email), labelled('', c.phone)].filter((d) => d !== null);
  const withItems = data.lines.some((l) => filled(l.item));
  const withDiscount = data.lines.some((l) => !isZero(l.discount));
  const paid = !isZero(data.paid);
  const balance = Money.toString(Money.sub(Money.round(data.total), Money.round(data.paid)));
  const words = amountInWords(data.total, data.currency, language);
  const inBase = data.currency !== data.baseCurrency && data.totalFunc && data.exchangeRate
    ? w.baseTotal(bdi(data.baseCurrency), bdi(amount(data.totalFunc)), bdi(rate(data.exchangeRate))) : null;
  const money = (value: string) => amount(value);
  const net = (total: string, tax: string) => amount(Money.toString(Money.sub(Money.round(total), Money.round(tax))));

  const rows: SafeHtml[] = data.lines.map((l) => html`<tr>
    <td>${l.number}</td>${withItems ? html`<td class="nowrap"><bdi>${l.item ?? ''}</bdi></td>` : null}<td><bdi>${l.description ?? ''}</bdi></td>
    <td class="number">${quantity(l.quantity)}</td><td class="number">${money(l.unitPrice)}</td>${withDiscount ? html`<td class="number">${isZero(l.discount) ? '' : money(l.discount)}</td>` : null}
    <td class="number">${net(l.total, l.tax)}</td><td class="number">${money(l.tax)}</td><td class="number">${money(l.total)}</td>
  </tr>`);

  return html`<!doctype html>
<html lang="${language}" dir="${language === 'ar' ? 'rtl' : 'ltr'}">
<head><meta charset="utf-8"><title>${title} ${data.number}</title><style>${new SafeHtml(STYLE)}</style></head>
<body>
${draft ? html`<div class="watermark" aria-hidden="true">${w.draft}</div>` : null}
<header class="head">
  <div><div class="seller"><bdi>${data.seller.name}</bdi></div>${sellerDetails.map((d) => html`<div class="muted">${d}</div>`)}</div>
  <h1 class="title">${title}</h1>
</header>
${draft ? html`<p class="draft-note">${w.draftNote}</p>` : null}
<section class="parties">
  <div><div class="label">${w.billTo}</div><div class="buyer"><bdi>${buyerName}</bdi></div>${buyerDetails.map((d) => html`<div class="muted">${d}</div>`)}</div>
  <dl class="facts">
    <dt>${w.number}</dt><dd><bdi>${data.number}</bdi></dd>
    <dt>${w.date}</dt><dd><bdi>${data.date}</bdi></dd>
    <dt>${w.due}</dt><dd><bdi>${data.dueDate}</bdi></dd>
    <dt>${w.currency}</dt><dd>${data.currency}</dd>
  </dl>
</section>
<table>
  <thead><tr>
    <th>#</th>${withItems ? html`<th>${w.item}</th>` : null}<th>${w.description}</th><th class="number">${w.quantity}</th><th class="number">${w.unitPrice}</th>${withDiscount ? html`<th class="number">${w.discount}</th>` : null}
    <th class="number">${w.net}</th><th class="number">${w.tax}</th><th class="number">${w.lineTotal}</th>
  </tr></thead>
  <tbody>${rows}</tbody>
</table>
<dl class="totals">
  <dt>${w.subtotal}</dt><dd>${money(data.subtotal)}</dd>
  <dt>${w.totalTax}</dt><dd>${money(data.tax)}</dd>
  <dt class="grand">${w.total}</dt><dd class="grand"><bdi>${money(data.total)} ${data.currency}</bdi></dd>
  ${paid ? html`<dt>${w.paid}</dt><dd>${money(data.paid)}</dd><dt class="grand">${w.balance}</dt><dd class="grand"><bdi>${money(balance)} ${data.currency}</bdi></dd>` : null}
</dl>
${words ? html`<p class="words"><span class="label">${w.inWords}</span> ${words}</p>` : null}
${inBase ? html`<p class="muted base">${inBase}</p>` : null}
</body>
</html>`.value;
}

/** The invoice's PDF and the file name to give it, or null when the invoice is not the company's. */
export async function invoicePdf(pg: Queryable, entityId: string, invoiceId: string, language: PdfLanguage): Promise<{ number: string; filename: string; pdf: Buffer } | null> {
  const data = await loadInvoicePdfData(pg, entityId, invoiceId);
  if (!data) return null;
  const pdf = await htmlToPdf(invoicePdfHtml(data, language));
  return { number: data.number, filename: `${data.number.replace(/[^\w.-]+/g, '_')}.pdf`, pdf };
}
