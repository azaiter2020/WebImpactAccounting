/**
 * A customer receipt voucher (سند قبض) as a PDF, in English or Arabic: the same sheet as the web's
 * printable voucher (apps/web components/VoucherScreen.tsx, lib/receipt-print.ts) with the same
 * words (web i18n rcpt.*, chq.*): keep the two in step. For downloading and for the receipt email.
 */
import type { Buffer } from 'node:buffer';
import { amountInWords } from '@impact-erp/domain/amount-words';
import { Money } from '@impact-erp/domain';
import { html, type SafeHtml } from '../../services/html-template.js';
import { htmlToPdf } from '../../services/pdf.js';
import { amount } from './reminder-email.js';
import { METHOD } from './payment-advice-email.js';
import { bdi, filled, labelled, pdfFileName, pdfPage, sellerBlock, taxIdLabel, type PdfLanguage, type PdfSeller } from './document-pdf.js';

const WORDS = {
  en: {
    title: 'Receipt', amount: 'Amount received', from: 'Received from', method: 'Paid by', reference: 'Reference', cheque: 'Cheque',
    chequeNo: (n: string) => `No. ${n}`, dated: (d: string) => `dated ${d}`, sep: ', ', into: 'Received into', for: 'In payment of',
    invoice: (n: string) => `Invoice ${n}:`, onAccount: 'Kept on account:', nothingApplied: 'Kept on account',
    receivedBy: 'Received by', signature: 'Signature',
    bounced: (date: SafeHtml) => html`Cheque bounced on ${date}: this receipt no longer stands`,
  },
  ar: {
    title: 'سند قبض', amount: 'المبلغ المقبوض', from: 'استلمنا من', method: 'طريقة الدفع', reference: 'المرجع', cheque: 'الشيك',
    chequeNo: (n: string) => `رقم ${n}`, dated: (d: string) => `بتاريخ ${d}`, sep: '، ', into: 'قُبض في', for: 'وذلك عن',
    invoice: (n: string) => `الفاتورة ${n}:`, onAccount: 'رصيد على الحساب:', nothingApplied: 'رصيد على الحساب',
    receivedBy: 'المستلم', signature: 'التوقيع',
    bounced: (date: SafeHtml) => html`ارتجع الشيك في ${date}: هذا السند لم يعد قائماً`,
  },
} as const;

/** The receipt as the PDF needs it: amounts as the API stores them (decimal strings). */
export type ReceiptPdfData = {
  number: string; date: string; currency: string; amount: string; unapplied: string; method: string; reference: string | null;
  cheque: { number: string; bank: string | null; dueDate: string | null } | null;
  /** The cash or bank account it went into. */
  account: { name: string; bank: string | null } | null;
  /** Its cheque bounced: the day and why. */
  bounced: { date: string; reason: string | null } | null;
  seller: PdfSeller;
  customer: { name: string; nameAr: string | null; taxId: string | null };
  allocations: Array<{ invoiceNumber: string; amount: string }>;
};

type Queryable = { query: (sql: string, params?: unknown[]) => Promise<{ rows: any[] }> };

/** The customer receipt $2 of company $1, or null when it is not the company's. */
export async function loadReceiptPdfData(pg: Queryable, entityId: string, receiptId: string): Promise<ReceiptPdfData | null> {
  const row = (await pg.query(
    `SELECT r.receipt_number, r.receipt_date::text AS receipt_date, r.currency, r.amount::text AS amount, r.unapplied_amount::text AS unapplied,
            r.payment_method, r.reference, r.cheque_number, r.cheque_bank, r.cheque_due_date::text AS cheque_due_date,
            r.bounced_on::text AS bounced_on, r.bounce_reason, ca.name AS account_name, ca.bank_name,
            COALESCE(NULLIF(e.legal_name, ''), e.name) AS seller_name, e.tax_id AS seller_tax_id, e.registration_number,
            c.name, c.name_ar, c.tax_id
     FROM ar_receipt r
     JOIN legal_entity e ON e.id = r.legal_entity_id
     JOIN customer c ON c.id = r.customer_id
     LEFT JOIN cash_account ca ON ca.id = r.cash_account_id
     WHERE r.id = $1 AND r.legal_entity_id = $2`,
    [receiptId, entityId]
  )).rows[0];
  if (!row) return null;
  const allocations = (await pg.query(
    `SELECT i.invoice_number, a.amount::text AS amount FROM ar_receipt_allocation a JOIN ar_invoice i ON i.id = a.invoice_id
     WHERE a.receipt_id = $1 ORDER BY i.invoice_number`,
    [receiptId]
  )).rows;
  return {
    number: row.receipt_number, date: row.receipt_date, currency: String(row.currency).trim(), amount: row.amount, unapplied: row.unapplied ?? '0',
    method: row.payment_method, reference: row.reference ?? null,
    cheque: row.cheque_number ? { number: row.cheque_number, bank: row.cheque_bank ?? null, dueDate: row.cheque_due_date ?? null } : null,
    account: row.account_name ? { name: row.account_name, bank: row.bank_name ?? null } : null,
    bounced: row.bounced_on ? { date: row.bounced_on, reason: row.bounce_reason ?? null } : null,
    seller: { name: row.seller_name, taxId: row.seller_tax_id, registrationNumber: row.registration_number },
    customer: { name: row.name, nameAr: row.name_ar, taxId: row.tax_id },
    allocations: allocations.map((a) => ({ invoiceNumber: a.invoice_number, amount: a.amount })),
  };
}

/** The voucher's own style, on top of the documents' base style (no user data in it). */
const STYLE = `
.voucher-title { text-align: end; }
.returned { margin: 10px 0 0; padding: 6px 10px; border: 2px solid #b91c1c; border-radius: 6px; color: #b91c1c; text-align: center; }
.amount-box { margin: 18px 0; padding: 12px 16px; border: 2px solid #111827; border-radius: 6px; display: flex; flex-wrap: wrap; justify-content: space-between; align-items: center; gap: 12px; }
.amount-box .label { margin: 0; }
.amount-value { font-size: 18pt; font-weight: 700; font-variant-numeric: tabular-nums; }
.amount-box .in-words { flex-basis: 100%; padding-top: 6px; border-top: 1px dotted #9ca3af; }
.facts { display: grid; grid-template-columns: max-content 1fr; gap: 8px 24px; margin: 0; }
.facts dt { color: #6b7280; }
.facts dd { margin: 0; padding-bottom: 8px; border-bottom: 1px dotted #d1d5db; }
.settles { margin: 0; padding: 0; list-style: none; }
.settles bdi.money, .facts bdi.money { font-variant-numeric: tabular-nums; font-weight: 600; }
.signatures { display: grid; grid-template-columns: 1fr 1fr; gap: 48px; margin-top: 56px; break-inside: avoid; }
.signatures div { padding-top: 6px; border-top: 1px solid #111827; color: #4b5563; font-size: 9pt; }
`;

/** The receipt voucher as an HTML document, ready to print. */
export function receiptPdfHtml(data: ReceiptPdfData, language: PdfLanguage): string {
  const w = WORDS[language];
  const c = data.customer;
  const customerName = language === 'ar' && filled(c.nameAr) ? c.nameAr : c.name;
  const customerTax = labelled(taxIdLabel(language), c.taxId);
  const known = METHOD[language][data.method];
  const method = known ? (language === 'en' ? known.charAt(0).toUpperCase() + known.slice(1) : known) : data.method;
  const cheque = data.cheque
    ? [w.chequeNo(data.cheque.number), data.cheque.bank, data.cheque.dueDate ? w.dated(data.cheque.dueDate) : null].filter(filled).join(w.sep)
    : null;
  const account = data.account
    ? (filled(data.account.bank) && data.account.bank !== data.account.name ? `${data.account.name} (${data.account.bank})` : data.account.name)
    : null;
  const money = (value: string) => html`<bdi class="money" dir="ltr">${amount(value)} ${data.currency}</bdi>`;
  const onAccount = Money.isPositive(Money.round(data.unapplied)) ? data.unapplied : null;
  const words = amountInWords(data.amount, data.currency, language);

  const body = html`<header class="head">
  ${sellerBlock(data.seller, language)}
  <div class="voucher-title"><h1 class="title">${w.title}</h1><div class="muted">${bdi(data.number)} · ${bdi(data.date)}</div></div>
</header>
${data.bounced ? html`<p class="returned"><strong>${w.bounced(bdi(data.bounced.date))}</strong>${filled(data.bounced.reason) ? html` · ${data.bounced.reason}` : null}</p>` : null}
<div class="amount-box">
  <div class="label">${w.amount}</div>
  <div class="amount-value">${money(data.amount)}</div>
  ${words ? html`<div class="in-words">${words}</div>` : null}
</div>
<dl class="facts">
  <dt>${w.from}</dt><dd><strong>${bdi(customerName)}</strong>${customerTax ? html`<div class="muted">${customerTax}</div>` : null}</dd>
  <dt>${w.method}</dt><dd>${method}</dd>
  ${filled(data.reference) ? html`<dt>${w.reference}</dt><dd>${bdi(data.reference)}</dd>` : null}
  ${cheque ? html`<dt>${w.cheque}</dt><dd>${bdi(cheque)}</dd>` : null}
  ${account ? html`<dt>${w.into}</dt><dd>${bdi(account)}</dd>` : null}
  <dt>${w.for}</dt>
  <dd>
    ${data.allocations.length === 0 && !onAccount ? w.nothingApplied : null}
    ${data.allocations.length > 0 ? html`<ul class="settles">${data.allocations.map((a) => html`<li>${w.invoice(a.invoiceNumber)} ${money(a.amount)}</li>`)}</ul>` : null}
    ${onAccount ? html`<div>${w.onAccount} ${money(onAccount)}</div>` : null}
  </dd>
</dl>
<div class="signatures"><div>${w.receivedBy}</div><div>${w.signature}</div></div>`;
  return pdfPage({ language, title: `${w.title} ${data.number}`, style: STYLE, body });
}

/** The receipt's PDF and the file name to give it, or null when the receipt is not the company's. */
export async function receiptPdf(pg: Queryable, entityId: string, receiptId: string, language: PdfLanguage): Promise<{ number: string; filename: string; pdf: Buffer } | null> {
  const data = await loadReceiptPdfData(pg, entityId, receiptId);
  if (!data) return null;
  return { number: data.number, filename: pdfFileName(data.number), pdf: await htmlToPdf(receiptPdfHtml(data, language)) };
}
