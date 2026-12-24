/**
 * A price list printed to hand to customers: the prices each item has on the chosen day and
 * any price changes already set for later dates. Worked out from the list as GET price-lists/:id
 * gives it for that day; the page (app/ar/price-lists/print) only lays it out.
 */
import { formatAmount } from './amounts';
import { translate, type Locale } from './i18n';
import type { PrintSeller } from './invoice-print';
import type { PriceListDetail } from './price-lists';

export type PriceListLine = { item: string; name: string; unit: string | null; price: string; from: string };
export type PriceListDocument = {
  code: string; name: string; currency: string; date: string; inactive: boolean;
  company: { name: string; details: string[] };
  current: PriceListLine[]; upcoming: PriceListLine[];
};

const present = (value: string | null | undefined): value is string => !!value && value.trim() !== '';

export function priceListDocument(list: PriceListDetail, company: PrintSeller, locale: Locale = 'en'): PriceListDocument {
  const T = (key: Parameters<typeof translate>[1], params?: Record<string, string>) => translate(locale, key, params);
  const line = (p: PriceListDetail['prices'][number]): PriceListLine => ({
    item: p.item_code, name: locale === 'ar' && present(p.item_name_ar) ? p.item_name_ar : p.item_name,
    unit: present(p.uom) ? p.uom : null, price: formatAmount(p.unit_price), from: p.valid_from,
  });
  const byItem = (a: PriceListLine, b: PriceListLine) => a.item.localeCompare(b.item) || a.from.localeCompare(b.from);
  return {
    code: list.code, name: list.name, currency: list.currency.trim(), date: list.date, inactive: !list.is_active,
    company: {
      name: company.legalName || company.name,
      details: [present(company.taxId) ? T('print.taxId', { value: company.taxId }) : null,
        present(company.registrationNumber) ? T('print.registration', { value: company.registrationNumber }) : null].filter(present),
    },
    current: list.prices.filter((p) => p.current).map(line).sort(byItem),
    upcoming: list.prices.filter((p) => p.valid_from > list.date).map(line).sort(byItem),
  };
}

export const priceListPrintHref = (id: string, date: string) => `/ar/price-lists/print?id=${encodeURIComponent(id)}&date=${encodeURIComponent(date)}`;
