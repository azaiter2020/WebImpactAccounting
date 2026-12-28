/**
 * The printable slow-moving stock list, a working paper for deciding write-downs: each item and
 * warehouse whose stock has not gone out for the chosen number of days, its quantity, average cost,
 * value and what has already been written down, when it last went out, and an empty column for the
 * reviewer's decision. Nothing is proposed: whether to write stock down is the reviewer's judgement.
 * Worked out from GET slow-moving-stock; the page (app/inventory/slow-stock) only lays it out.
 */
import { formatAmount, isZeroAmount } from './amounts';
import { translate, type Locale, type MessageKey } from './i18n';
import { quantityText, type SlowStock } from './inventory';
import type { PrintSeller } from './invoice-print';

export type SlowStockRow = {
  key: string; item: string; warehouse: string; quantity: string; average: string; value: string; writtenDown: string;
  /** The day it last went out, or (never out) the day it first came in. */
  lastOut: { date: string; never: boolean } | null; idleDays: string;
};
export type SlowStockDocument = {
  asOf: string; days: string; currency: string;
  company: { name: string; details: string[] };
  rows: SlowStockRow[]; totalValue: string; totalWrittenDown: string;
  signatures: [MessageKey, MessageKey];
};

const present = (value: string | null | undefined): value is string => !!value && value.trim() !== '';

export function slowStockDocument(s: SlowStock, company: PrintSeller, locale: Locale = 'en'): SlowStockDocument {
  const T = (key: MessageKey, params?: Record<string, string>) => translate(locale, key, params);
  const local = (name: string, nameAr: string | null) => (locale === 'ar' && present(nameAr) ? nameAr : name);
  return {
    asOf: s.asOfDate, days: String(s.days), currency: s.currency.trim(),
    company: {
      name: company.legalName || company.name,
      details: [present(company.taxId) ? T('print.taxId', { value: company.taxId }) : null,
        present(company.registrationNumber) ? T('print.registration', { value: company.registrationNumber }) : null].filter(present),
    },
    rows: s.lines.map((l) => ({
      key: `${l.warehouseId}:${l.itemId}`, item: `${l.code} ${local(l.name, l.nameAr)}`, warehouse: `${l.warehouseCode} ${local(l.warehouseName, l.warehouseNameAr)}`,
      quantity: quantityText(l.quantity), average: formatAmount(l.averageCost), value: formatAmount(l.value),
      writtenDown: isZeroAmount(l.writtenDown) ? '—' : formatAmount(l.writtenDown),
      lastOut: l.lastOut ? { date: l.lastOut, never: false } : l.firstIn ? { date: l.firstIn, never: true } : null,
      idleDays: String(l.idleDays),
    })),
    totalValue: formatAmount(s.totalValue), totalWrittenDown: formatAmount(s.totalWrittenDown),
    signatures: ['valprint.sign.prepared', 'valprint.sign.reviewed'],
  };
}

export const slowStockPrintHref = (asOf: string, days: number) => `/inventory/slow-stock?asOf=${encodeURIComponent(asOf)}&days=${days}`;
