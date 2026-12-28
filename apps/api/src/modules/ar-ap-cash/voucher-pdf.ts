/**
 * A receipt voucher (سند قبض, money received from a customer) or a payment voucher (سند صرف, money
 * paid to a supplier) as a PDF, in English or Arabic: the same sheet as the web's printable voucher
 * (apps/web components/VoucherScreen.tsx, lib/receipt-print.ts) with the same words (web i18n
 * rcpt.*, pay.*, chq.*): keep the two in step. For downloading, the receipt email and the
 * payment advice.
 */
import type { Buffer } from 'node:buffer';
import { amountInWords } from '@impact-erp/domain/amount-words';
import { Money } from '@impact-erp/domain';
import { html, type SafeHtml } from '../../services/html-template.js';
import { htmlToPdf } from '../../services/pdf.js';
import { amount } from './reminder-email.js';
import { METHOD } from './payment-advice-email.js';
import { bdi, filled, labelled, pdfFileName, pdfPage, sellerBlock, taxIdLabel, type PdfLanguage, type PdfSeller } from './document-pdf.js';

/** ar: a customer receipt; ap: a supplier payment. */
export type VoucherKind = 'ar' | 'ap';

/** The words both kinds share. */
const COMMON = {
  en: {
    method: 'Paid by', reference: 'Reference', cheque: 'Cheque', for: 'In payment of',
    chequeNo: (n: string) => `No. ${n}`, dated: (d: string) => `dated ${d}`, sep: ', ', invoice: (n: string) => `Invoice ${n}:`,
  },
  ar: {
    method: 'طريقة الدفع', reference: 'المرجع', cheque: 'الشيك', for: 'وذلك عن',
    chequeNo: (n: string) => `رقم ${n}`, dated: (d: string) => `بتاريخ ${d}`, sep: '، ', invoice: (n: string) => `الفاتورة ${n}:`,
  },
} as const;

/** The words that differ between a receipt voucher and a payment voucher. */
const KIND_WORDS = {
  ar: {
    en: {
      title: 'Receipt', amount: 'Amount received', party: 'Received from', account: 'Received into',
      onAccount: 'Kept on account:', nothingApplied: 'Kept on account', sign1: 'Received by', sign2: 'Signature',
      returned: (date: SafeHtml) => html`Cheque bounced on ${date}: this receipt no longer stands`,
    },
    ar: {
      title: 'سند قبض', amount: 'المبلغ المقبوض', party: 'استلمنا من', account: 'قُبض في',
      onAccount: 'رصيد على الحساب:', nothingApplied: 'رصيد على الحساب', sign1: 'المستلم', sign2: 'التوقيع',
      returned: (date: SafeHtml) => html`ارتجع الشيك في ${date}: هذا السند لم يعد قائماً`,
    },
  },
  ap: {
    en: {
      title: 'Payment voucher', amount: 'Amount paid', party: 'Paid to', account: 'Paid from',
      onAccount: 'Paid in advance:', nothingApplied: 'Paid in advance', sign1: 'Approved by', sign2: 'Received by',
      returned: (date: SafeHtml) => html`Cheque cancelled on ${date}: this payment no longer stands`,
    },
    ar: {
      title: 'سند صرف', amount: 'المبلغ المدفوع', party: 'دفعنا إلى', account: 'دُفع من',
      onAccount: 'دفعة مقدمة:', nothingApplied: 'دفعة مقدمة', sign1: 'اعتمده', sign2: 'المستلم',
      returned: (date: SafeHtml) => html`أُلغي الشيك في ${date}: هذا السند لم يعد قائماً`,
    },
  },
} as const;

/** Where each kind is kept. */
const TABLES = {
  ar: { document: 'ar_receipt', number: 'receipt_number', date: 'receipt_date', party: 'customer', partyColumn: 'customer_id', allocation: 'ar_receipt_allocation', allocationColumn: 'receipt_id', invoice: 'ar_invoice' },
  ap: { document: 'ap_payment', number: 'payment_number', date: 'payment_date', party: 'supplier', partyColumn: 'supplier_id', allocation: 'ap_payment_allocation', allocationColumn: 'payment_id', invoice: 'ap_invoice' },
} as const;

/** The voucher as the PDF needs it: amounts as the API stores them (decimal strings). */
export type VoucherPdfData = {
  kind: VoucherKind;
  number: string; date: string; currency: string; amount: string; unapplied: string; method: string; reference: string | null;
  cheque: { number: string; bank: string | null; dueDate: string | null } | null;
  /** The cash or bank account it went into (came out of). */
  account: { name: string; bank: string | null } | null;
  /** Its cheque bounced (a receipt) or was cancelled (a payment): the day and why. */
  returned: { date: string; reason: string | null } | null;
  seller: PdfSeller;
  /** The customer (supplier). */
  party: { name: string; nameAr: string | null; taxId: string | null };
  allocations: Array<{ invoiceNumber: string; amount: string }>;
};

type Queryable = { query: (sql: string, params?: unknown[]) => Promise<{ rows: any[] }> };

/** The receipt (payment) $2 of company $1, or null when it is not the company's. */
export async function loadVoucherPdfData(pg: Queryable, kind: VoucherKind, entityId: string, id: string): Promise<VoucherPdfData | null> {
  const t = TABLES[kind];
  const row = (await pg.query(
    `SELECT d.${t.number} AS number, d.${t.date}::text AS date, d.currency, d.amount::text AS amount, d.unapplied_amount::text AS unapplied,
            d.payment_method, d.reference, d.cheque_number, d.cheque_bank, d.cheque_due_date::text AS cheque_due_date,
            d.bounced_on::text AS bounced_on, d.bounce_reason, ca.name AS account_name, ca.bank_name,
            COALESCE(NULLIF(e.legal_name, ''), e.name) AS seller_name, e.tax_id AS seller_tax_id, e.registration_number,
            p.name, p.name_ar, p.tax_id
     FROM ${t.document} d
     JOIN legal_entity e ON e.id = d.legal_entity_id
     JOIN ${t.party} p ON p.id = d.${t.partyColumn}
     LEFT JOIN cash_account ca ON ca.id = d.cash_account_id
     WHERE d.id = $1 AND d.legal_entity_id = $2`,
    [id, entityId]
  )).rows[0];
  if (!row) return null;
  const allocations = (await pg.query(
    `SELECT i.invoice_number, a.amount::text AS amount FROM ${t.allocation} a JOIN ${t.invoice} i ON i.id = a.invoice_id
     WHERE a.${t.allocationColumn} = $1 ORDER BY i.invoice_number`,
    [id]
  )).rows;
  return {
    kind,
    number: row.number, date: row.date, currency: String(row.currency).trim(), amount: row.amount, unapplied: row.unapplied ?? '0',
    method: row.payment_method, reference: row.reference ?? null,
    cheque: row.cheque_number ? { number: row.cheque_number, bank: row.cheque_bank ?? null, dueDate: row.cheque_due_date ?? null } : null,
    account: row.account_name ? { name: row.account_name, bank: row.bank_name ?? null } : null,
    returned: row.bounced_on ? { date: row.bounced_on, reason: row.bounce_reason ?? null } : null,
    seller: { name: row.seller_name, taxId: row.seller_tax_id, registrationNumber: row.registration_number },
    party: { name: row.name, nameAr: row.name_ar, taxId: row.tax_id },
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

/** The voucher as an HTML document, ready to print. */
export function voucherPdfHtml(data: VoucherPdfData, language: PdfLanguage): string {
  const c = COMMON[language];
  const w = KIND_WORDS[data.kind][language];
  const p = data.party;
  const partyName = language === 'ar' && filled(p.nameAr) ? p.nameAr : p.name;
  const partyTax = labelled(taxIdLabel(language), p.taxId);
  const known = METHOD[language][data.method];
  const method = known ? (language === 'en' ? known.charAt(0).toUpperCase() + known.slice(1) : known) : data.method;
  const cheque = data.cheque
    ? [c.chequeNo(data.cheque.number), data.cheque.bank, data.cheque.dueDate ? c.dated(data.cheque.dueDate) : null].filter(filled).join(c.sep)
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
${data.returned ? html`<p class="returned"><strong>${w.returned(bdi(data.returned.date))}</strong>${filled(data.returned.reason) ? html` · ${data.returned.reason}` : null}</p>` : null}
<div class="amount-box">
  <div class="label">${w.amount}</div>
  <div class="amount-value">${money(data.amount)}</div>
  ${words ? html`<div class="in-words">${words}</div>` : null}
</div>
<dl class="facts">
  <dt>${w.party}</dt><dd><strong>${bdi(partyName)}</strong>${partyTax ? html`<div class="muted">${partyTax}</div>` : null}</dd>
  <dt>${c.method}</dt><dd>${method}</dd>
  ${filled(data.reference) ? html`<dt>${c.reference}</dt><dd>${bdi(data.reference)}</dd>` : null}
  ${cheque ? html`<dt>${c.cheque}</dt><dd>${bdi(cheque)}</dd>` : null}
  ${account ? html`<dt>${w.account}</dt><dd>${bdi(account)}</dd>` : null}
  <dt>${c.for}</dt>
  <dd>
    ${data.allocations.length === 0 && !onAccount ? w.nothingApplied : null}
    ${data.allocations.length > 0 ? html`<ul class="settles">${data.allocations.map((a) => html`<li>${c.invoice(a.invoiceNumber)} ${money(a.amount)}</li>`)}</ul>` : null}
    ${onAccount ? html`<div>${w.onAccount} ${money(onAccount)}</div>` : null}
  </dd>
</dl>
<div class="signatures"><div>${w.sign1}</div><div>${w.sign2}</div></div>`;
  return pdfPage({ language, title: `${w.title} ${data.number}`, style: STYLE, body });
}

/** The voucher's PDF and the file name to give it, or null when the document is not the company's. */
export async function voucherPdf(pg: Queryable, kind: VoucherKind, entityId: string, id: string, language: PdfLanguage): Promise<{ number: string; filename: string; pdf: Buffer } | null> {
  const data = await loadVoucherPdfData(pg, kind, entityId, id);
  if (!data) return null;
  return { number: data.number, filename: pdfFileName(data.number), pdf: await htmlToPdf(voucherPdfHtml(data, language)) };
}

/** A customer receipt's voucher as a PDF. */
export const receiptPdf = (pg: Queryable, entityId: string, id: string, language: PdfLanguage) => voucherPdf(pg, 'ar', entityId, id, language);
/** A supplier payment's voucher as a PDF. */
export const paymentPdf = (pg: Queryable, entityId: string, id: string, language: PdfLanguage) => voucherPdf(pg, 'ap', entityId, id, language);
