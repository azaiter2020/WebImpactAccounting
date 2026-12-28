/**
 * Purchase orders, sales order confirmations and sales quotations as PDFs, in English or Arabic:
 * the same sheets as the web's printable orders and quotations (apps/web
 * components/OrderPrintScreen.tsx, lib/order-print.ts, lib/quotation-print.ts) with the same words
 * (web i18n oprint.*, qprint.*, print.*): keep them in step. For downloading and for the emails
 * that send them (order-email.ts, sales-quotations.ts).
 */
import type { Buffer } from 'node:buffer';
import { amountInWords } from '@impact-erp/domain/amount-words';
import { Money } from '@impact-erp/domain';
import { html } from '../../services/html-template.js';
import { htmlToPdf } from '../../services/pdf.js';
import { amount } from '../ar-ap-cash/reminder-email.js';
import { bdi, filled, labelled, pdfFileName, pdfPage, sellerBlock, taxIdLabel, type PdfLanguage, type PdfSeller } from '../ar-ap-cash/document-pdf.js';
import { BUSINESS_TODAY_SQL } from '../../utils/business-day.js';

/** purchase: a purchase order to a supplier; sales: an order confirmation to a customer; quotation: an offer to a customer. */
export type TradeKind = 'purchase' | 'sales' | 'quotation';

const COMMON = {
  en: {
    currency: 'Currency', description: 'Description', quantity: 'Qty', unitPrice: 'Unit price', discount: 'Discount', tax: 'Tax',
    lineTotal: 'Total', subtotal: 'Subtotal', totalTax: 'Tax', total: 'Total', inWords: 'Amount in words:',
  },
  ar: {
    currency: 'العملة', description: 'الوصف', quantity: 'الكمية', unitPrice: 'سعر الوحدة', discount: 'الخصم', tax: 'الضريبة',
    lineTotal: 'المجموع', subtotal: 'المجموع قبل الضريبة', totalTax: 'الضريبة', total: 'المجموع', inWords: 'المبلغ كتابةً:',
  },
} as const;

const KIND_WORDS = {
  purchase: {
    en: {
      title: 'Purchase order', to: 'Supplier', number: 'Order number', date: 'Order date', place: 'Deliver to',
      close: 'Please quote the order number on your delivery note and invoice, and tell us at once if you cannot supply any line in full.',
    },
    ar: {
      title: 'أمر شراء', to: 'المورد', number: 'رقم الأمر', date: 'تاريخ الأمر', place: 'التسليم إلى',
      close: 'يرجى ذكر رقم الأمر على إشعار التسليم والفاتورة، وإبلاغنا فورًا إن تعذّر توريد أي بند كاملًا.',
    },
  },
  sales: {
    en: {
      title: 'Order confirmation', to: 'Customer', number: 'Order number', date: 'Order date', place: 'From',
      close: 'Please quote the order number in any message about this order, and tell us at once if anything above is not as you ordered.',
    },
    ar: {
      title: 'تأكيد طلبية', to: 'العميل', number: 'رقم الأمر', date: 'تاريخ الأمر', place: 'من',
      close: 'يرجى ذكر رقم الطلبية في أي مراسلة بشأنها، وإبلاغنا فورًا إن كان أي مما سبق يخالف طلبكم.',
    },
  },
  quotation: {
    en: {
      title: 'Quotation', to: 'Prepared for', number: 'Quotation number', date: 'Quotation date', place: '',
      close: 'To accept this offer, reply quoting its number and we will confirm your order.',
    },
    ar: {
      title: 'عرض سعر', to: 'مقدّم إلى', number: 'رقم العرض', date: 'تاريخ العرض', place: '',
      close: 'لقبول هذا العرض، يرجى الرد مع ذكر رقمه وسنؤكد طلبكم.',
    },
  },
} as const;

const QUOTATION_WORDS = { en: { validUntil: 'Valid until', note: 'Note' }, ar: { validUntil: 'صالح حتى', note: 'ملاحظة' } } as const;

/** Across the page when the document no longer stands. */
const STAMPS = {
  en: { cancelled: 'Cancelled', closed: 'Closed', declined: 'Declined', expired: 'Expired' },
  ar: { cancelled: 'ملغى', closed: 'مُقفل', declined: 'مرفوض', expired: 'منتهي الصلاحية' },
} as const;
type Stamp = keyof (typeof STAMPS)['en'];

/** Where each kind is kept. */
const TABLES = {
  purchase: { table: 'purchase_order', lines: 'purchase_order_line', lineKey: 'order_id', number: 'order_number', date: 'order_date', party: 'supplier', partyColumn: 'supplier_id', discount: '0::numeric' },
  sales: { table: 'sales_order', lines: 'sales_order_line', lineKey: 'order_id', number: 'order_number', date: 'order_date', party: 'customer', partyColumn: 'customer_id', discount: 'l.discount_amount' },
  quotation: { table: 'sales_quotation', lines: 'sales_quotation_line', lineKey: 'quotation_id', number: 'quotation_number', date: 'quotation_date', party: 'customer', partyColumn: 'customer_id', discount: 'l.discount_amount' },
} as const;

/** The document as the PDF needs it: amounts as the API stores them (decimal strings). */
export type TradePdfData = {
  kind: TradeKind;
  number: string; date: string; currency: string;
  /** Quotations only. */
  validUntil: string | null; note: string | null;
  subtotal: string; tax: string; total: string;
  stamp: Stamp | null;
  seller: PdfSeller;
  party: { name: string; nameAr: string | null; taxId: string | null; email: string | null; phone: string | null };
  lines: Array<{ number: number; description: string; place: string | null; quantity: string; unitPrice: string; discount: string; tax: string; total: string }>;
};

type Queryable = { query: (sql: string, params?: unknown[]) => Promise<{ rows: any[] }> };

/** The order (quotation) $2 of company $1, or null when it is not the company's. */
export async function loadTradePdfData(pg: Queryable, kind: TradeKind, entityId: string, id: string): Promise<TradePdfData | null> {
  const t = TABLES[kind];
  const quotation = kind === 'quotation';
  const row = (await pg.query(
    `SELECT d.${t.number} AS number, d.${t.date}::text AS date, d.currency, d.status,
            d.subtotal::text AS subtotal, d.tax_amount::text AS tax_amount, d.total_amount::text AS total_amount,
            ${quotation ? `d.valid_until::text AS valid_until, d.note, (d.status IN ('DRAFT', 'SENT') AND d.valid_until < ${BUSINESS_TODAY_SQL}) AS expired`
              : 'NULL AS valid_until, NULL AS note, false AS expired'},
            COALESCE(NULLIF(e.legal_name, ''), e.name) AS seller_name, e.tax_id AS seller_tax_id, e.registration_number,
            p.name, p.name_ar, p.tax_id, p.email, p.phone
     FROM ${t.table} d
     JOIN legal_entity e ON e.id = d.legal_entity_id
     JOIN ${t.party} p ON p.id = d.${t.partyColumn}
     WHERE d.id = $1 AND d.legal_entity_id = $2`,
    [id, entityId]
  )).rows[0];
  if (!row) return null;
  const lines = (await pg.query(
    `SELECT l.line_number, i.code, i.name AS item_name, w.code AS warehouse_code, w.name AS warehouse_name,
            l.quantity::text AS quantity, l.unit_price::text AS unit_price, ${t.discount}::text AS discount_amount,
            l.tax_amount::text AS tax_amount, l.line_total::text AS line_total
     FROM ${t.lines} l JOIN item i ON i.id = l.item_id LEFT JOIN warehouse w ON w.id = l.warehouse_id
     WHERE l.${t.lineKey} = $1 ORDER BY l.line_number`,
    [id]
  )).rows;
  const status = String(row.status);
  const stamp: Stamp | null = status === 'CANCELLED' ? 'cancelled' : status === 'CLOSED' ? 'closed' : status === 'DECLINED' ? 'declined' : row.expired ? 'expired' : null;
  return {
    kind, number: row.number, date: row.date, currency: String(row.currency).trim(),
    validUntil: row.valid_until ?? null, note: row.note ?? null,
    subtotal: row.subtotal, tax: row.tax_amount, total: row.total_amount, stamp,
    seller: { name: row.seller_name, taxId: row.seller_tax_id, registrationNumber: row.registration_number },
    party: { name: row.name, nameAr: row.name_ar, taxId: row.tax_id, email: row.email, phone: row.phone },
    lines: lines.map((l) => ({
      number: Number(l.line_number), description: `${l.code} ${l.item_name}`,
      // Quotations name no place (as their printed page does not).
      place: !quotation && l.warehouse_code ? `${l.warehouse_code} ${l.warehouse_name}` : null,
      quantity: l.quantity, unitPrice: l.unit_price, discount: l.discount_amount ?? '0', tax: l.tax_amount, total: l.line_total,
    })),
  };
}

const isZero = (value: string) => Money.isZero(Money.round(value));

/** "1,250.5" for 1250.5000: up to four places, no trailing zeros. */
function quantity(value: string): string {
  const [whole = '0', fraction = ''] = Money.toString(Money.round(value)).replace('-', '').split('.');
  const places = fraction.replace(/0+$/, '');
  return `${value.trim().startsWith('-') ? '-' : ''}${whole.replace(/\B(?=(\d{3})+(?!\d))/g, ',')}${places ? `.${places}` : ''}`;
}

/** The document's own style, on top of the documents' base style (no user data in it). */
const STYLE = `
.buyer { font-size: 11.5pt; font-weight: 600; }
.parties { display: flex; justify-content: space-between; gap: 24px; margin: 16px 0; }
.facts { display: grid; grid-template-columns: auto auto; gap: 2px 16px; margin: 0; align-self: flex-start; }
.facts dt { color: #6b7280; }
.facts dd { margin: 0; font-weight: 600; text-align: end; font-variant-numeric: tabular-nums; }
table { width: 100%; border-collapse: collapse; margin-top: 8px; }
th { padding: 6px 5px; border-bottom: 1px solid #111827; font-size: 8.5pt; font-weight: 600; color: #374151; text-align: start; }
td { padding: 6px 5px; border-bottom: 1px solid #e5e7eb; vertical-align: top; }
.number { text-align: end; white-space: nowrap; font-variant-numeric: tabular-nums; }
thead { display: table-header-group; }
tr { break-inside: avoid; }
.totals { display: grid; grid-template-columns: auto minmax(110px, auto); gap: 3px 0; width: max-content; margin: 14px 0 0 auto; break-inside: avoid; }
[dir="rtl"] .totals { margin: 14px auto 0 0; }
.totals dt { color: #4b5563; }
.totals dd { margin: 0; padding-inline-start: 28px; text-align: end; font-variant-numeric: tabular-nums; }
.totals .grand { padding-top: 5px; border-top: 1px solid #111827; color: #111827; font-size: 11.5pt; font-weight: 700; }
.note { margin-top: 14px; }
.close { margin-top: 12px; text-align: end; }
`;

/** The order (quotation) as an HTML document, ready to print. */
export function tradePdfHtml(data: TradePdfData, language: PdfLanguage): string {
  const c = COMMON[language];
  const w = KIND_WORDS[data.kind][language];
  const q = QUOTATION_WORDS[language];
  const p = data.party;
  const partyName = language === 'ar' && filled(p.nameAr) ? p.nameAr : p.name;
  const details = [labelled(taxIdLabel(language), p.taxId), labelled('', p.email), labelled('', p.phone)].filter((d) => d !== null);
  const places = data.lines.some((l) => filled(l.place));
  const discounts = data.lines.some((l) => !isZero(l.discount));
  const words = amountInWords(data.total, data.currency, language);

  const body = html`${data.stamp ? html`<div class="watermark" aria-hidden="true">${STAMPS[language][data.stamp]}</div>` : null}
<header class="head">
  ${sellerBlock(data.seller, language)}
  <h1 class="title">${w.title}</h1>
</header>
<section class="parties">
  <div><div class="label">${w.to}</div><div class="buyer">${bdi(partyName)}</div>${details.map((d) => html`<div class="muted">${d}</div>`)}</div>
  <dl class="facts">
    <dt>${w.number}</dt><dd>${bdi(data.number)}</dd>
    <dt>${w.date}</dt><dd>${bdi(data.date)}</dd>
    ${data.validUntil ? html`<dt>${q.validUntil}</dt><dd>${bdi(data.validUntil)}</dd>` : null}
    <dt>${c.currency}</dt><dd>${data.currency}</dd>
  </dl>
</section>
<table>
  <thead><tr>
    <th>#</th><th>${c.description}</th>${places ? html`<th>${w.place}</th>` : null}
    <th class="number">${c.quantity}</th><th class="number">${c.unitPrice}</th>${discounts ? html`<th class="number">${c.discount}</th>` : null}
    <th class="number">${c.tax}</th><th class="number">${c.lineTotal}</th>
  </tr></thead>
  <tbody>${data.lines.map((l) => html`<tr>
    <td>${l.number}</td><td>${bdi(l.description)}</td>${places ? html`<td>${bdi(l.place ?? '')}</td>` : null}
    <td class="number">${quantity(l.quantity)}</td><td class="number">${amount(l.unitPrice)}</td>${discounts ? html`<td class="number">${isZero(l.discount) ? '' : amount(l.discount)}</td>` : null}
    <td class="number">${amount(l.tax)}</td><td class="number">${amount(l.total)}</td>
  </tr>`)}</tbody>
</table>
<dl class="totals">
  <dt>${c.subtotal}</dt><dd>${amount(data.subtotal)}</dd>
  <dt>${c.totalTax}</dt><dd>${amount(data.tax)}</dd>
  <dt class="grand">${c.total}</dt><dd class="grand"><bdi>${amount(data.total)} ${data.currency}</bdi></dd>
</dl>
${words ? html`<p class="words"><span class="label">${c.inWords}</span> ${words}</p>` : null}
${filled(data.note) ? html`<p class="note"><span class="label">${q.note}</span> ${bdi(data.note)}</p>` : null}
<p class="muted close">${w.close}</p>`;
  return pdfPage({ language, title: `${w.title} ${data.number}`, style: STYLE, body });
}

/** The order's (quotation's) PDF and the file name to give it, or null when it is not the company's. */
export async function tradePdf(pg: Queryable, kind: TradeKind, entityId: string, id: string, language: PdfLanguage): Promise<{ number: string; filename: string; pdf: Buffer } | null> {
  const data = await loadTradePdfData(pg, kind, entityId, id);
  if (!data) return null;
  return { number: data.number, filename: pdfFileName(data.number), pdf: await htmlToPdf(tradePdfHtml(data, language)) };
}
