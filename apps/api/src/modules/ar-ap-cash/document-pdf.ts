/**
 * What the PDFs of documents sent to customers and suppliers share (invoice-pdf.ts, voucher-pdf.ts, statement-pdf.ts): the
 * page, its base style, the company heading and the words for its numbers, in English or
 * Arabic (right to left). Printed by services/pdf.ts.
 */
import { SafeHtml, html } from '../../services/html-template.js';

export type PdfLanguage = 'en' | 'ar';

export const filled = (value: string | null | undefined): value is string => !!value && value.trim() !== '';

/** A value in its own direction: a Latin name or number inside Arabic text, and the reverse. */
export const bdi = (value: string) => html`<bdi>${value}</bdi>`;

/** "Tax number: 123" with the value isolated, or null when there is no value. */
export const labelled = (label: string, value: string | null | undefined) => (filled(value) ? html`${label}${bdi(value)}` : null);

const COMPANY_WORDS = {
  en: { taxId: 'Tax number: ', registration: 'Registration number: ' },
  ar: { taxId: 'الرقم الضريبي: ', registration: 'رقم السجل: ' },
} as const;

export const taxIdLabel = (language: PdfLanguage) => COMPANY_WORDS[language].taxId;

/** The company that sends the document: its legal name, tax and registration numbers. */
export type PdfSeller = { name: string; taxId: string | null; registrationNumber: string | null };

/** The company's side of the heading. */
export function sellerBlock(seller: PdfSeller, language: PdfLanguage): SafeHtml {
  const w = COMPANY_WORDS[language];
  const details = [labelled(w.taxId, seller.taxId), labelled(w.registration, seller.registrationNumber)].filter((d) => d !== null);
  return html`<div><div class="seller"><bdi>${seller.name}</bdi></div>${details.map((d) => html`<div class="muted">${d}</div>`)}</div>`;
}

/** The style every document starts from (no user data in it, so not escaped). */
const BASE_STYLE = `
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
.words { margin-top: 14px; }
.watermark { position: fixed; inset: 0; display: flex; align-items: center; justify-content: center; pointer-events: none;
  font-size: 96pt; font-weight: 800; color: rgba(180, 83, 9, 0.08); transform: rotate(-24deg); text-transform: uppercase; }
`;

/** A whole document: the page, in the language's direction, with the base style and the document's own. */
export function pdfPage(input: { language: PdfLanguage; title: string; style: string; body: SafeHtml }): string {
  const { language } = input;
  return html`<!doctype html>
<html lang="${language}" dir="${language === 'ar' ? 'rtl' : 'ltr'}">
<head><meta charset="utf-8"><title>${input.title}</title><style>${new SafeHtml(BASE_STYLE + input.style)}</style></head>
<body>
${input.body}
</body>
</html>`.value;
}

/** The file a document's PDF is saved as: its number, with anything unsafe in a file name replaced. */
export const pdfFileName = (number: string) => `${number.replace(/[^\w.-]+/g, '_')}.pdf`;
