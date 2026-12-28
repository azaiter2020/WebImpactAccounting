/**
 * The printable stock valuation, a working paper for the period end: by inventory account, each item's
 * quantity and value at the start, in, out and at the end at weighted average cost, with account and
 * grand totals, and lines for who prepared and who reviewed it. Worked out from GET stock-valuation;
 * the page (app/inventory/valuation) only lays it out.
 */
import { formatAmount } from './amounts';
import { translate, type Locale, type MessageKey } from './i18n';
import { quantityText, type StockValuation } from './inventory';
import type { PrintSeller } from './invoice-print';

type Figures = { opening: string; in: string; out: string; closing: string };
export type ValuationRow = { code: string; name: string; quantity: Figures; value: Figures; average: string };
export type ValuationDocument = {
  from: string; to: string; currency: string;
  company: { name: string; details: string[] };
  accounts: Array<{ key: string; label: string | null; rows: ValuationRow[]; total: Figures }>;
  total: Figures; itemCount: number;
  signatures: [MessageKey, MessageKey];
};

const present = (value: string | null | undefined): value is string => !!value && value.trim() !== '';
const values = (v: { openingValue: string; inValue: string; outValue: string; closingValue: string }): Figures => ({
  opening: formatAmount(v.openingValue), in: formatAmount(v.inValue), out: formatAmount(v.outValue), closing: formatAmount(v.closingValue),
});

export function valuationDocument(v: StockValuation, company: PrintSeller, locale: Locale = 'en'): ValuationDocument {
  const T = (key: MessageKey, params?: Record<string, string>) => translate(locale, key, params);
  const accounts = v.accounts.map((a) => ({
    key: a.accountId ?? 'none',
    // null: items with no inventory account, labelled by the page.
    label: a.code ? `${a.code} ${a.name ?? ''}`.trim() : null,
    rows: a.items.map((i) => ({
      code: i.code, name: locale === 'ar' && present(i.nameAr) ? i.nameAr : i.name,
      quantity: { opening: quantityText(i.openingQuantity), in: quantityText(i.inQuantity), out: quantityText(i.outQuantity), closing: quantityText(i.closingQuantity) },
      value: values(i), average: i.averageCost ? formatAmount(i.averageCost) : '—',
    })),
    total: values(a),
  }));
  return {
    from: v.fromDate, to: v.toDate, currency: v.currency.trim(),
    company: {
      name: company.legalName || company.name,
      details: [present(company.taxId) ? T('print.taxId', { value: company.taxId }) : null,
        present(company.registrationNumber) ? T('print.registration', { value: company.registrationNumber }) : null].filter(present),
    },
    accounts, total: values(v.totals), itemCount: accounts.reduce((n, a) => n + a.rows.length, 0),
    signatures: ['valprint.sign.prepared', 'valprint.sign.reviewed'],
  };
}

export const valuationPrintHref = (from: string, to: string) => `/inventory/valuation?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`;
