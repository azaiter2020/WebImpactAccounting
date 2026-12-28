/**
 * The printable buying list made from the stock to reorder: the lines grouped by supplier (lines with
 * no supplier last), each with the stock expected against its reorder point, the quantity suggested,
 * the last price paid and an empty column for the quantity actually ordered, then lines for who
 * prepared and who approved it. Nothing is ordered from the sheet: drafting purchase orders stays on
 * the screen. Worked out from GET stock-to-reorder; the page (app/inventory/reorder) only lays it out.
 */
import { formatAmount } from './amounts';
import { translate, type Locale, type MessageKey } from './i18n';
import { quantityText } from './inventory';
import type { PrintSeller } from './invoice-print';
import type { ReorderLine } from './reorder';

export type ReorderPrintRow = {
  key: string; item: string; warehouse: string; onHand: string; onOrder: string; committed: string; expected: string;
  point: string; lot: string; suggested: string; lastPrice: string; lastOrder: string;
};
export type ReorderGroup = { key: string; supplier: string | null; rows: ReorderPrintRow[] };
export type ReorderDocument = {
  date: string; all: boolean; company: { name: string; details: string[] };
  groups: ReorderGroup[]; count: number;
  signatures: [MessageKey, MessageKey];
};

const present = (value: string | null | undefined): value is string => !!value && value.trim() !== '';

export function reorderDocument(lines: ReorderLine[], company: PrintSeller, date: string, all: boolean, locale: Locale = 'en'): ReorderDocument {
  const T = (key: MessageKey, params?: Record<string, string>) => translate(locale, key, params);
  const local = (name: string, nameAr: string | null) => (locale === 'ar' && present(nameAr) ? nameAr : name);
  const groups = new Map<string, ReorderGroup>();
  for (const l of lines) {
    const key = l.supplier?.id ?? '';
    let group = groups.get(key);
    if (!group) {
      group = { key: key || 'none', supplier: l.supplier ? `${l.supplier.code} ${local(l.supplier.name, l.supplier.nameAr)}` : null, rows: [] };
      groups.set(key, group);
    }
    group.rows.push({
      key: l.id, item: `${l.itemCode} ${local(l.itemName, l.itemNameAr)}`, warehouse: `${l.warehouseCode} ${local(l.warehouseName, l.warehouseNameAr)}`,
      onHand: quantityText(l.onHand), onOrder: quantityText(l.onOrder), committed: quantityText(l.committed), expected: quantityText(l.expected),
      point: quantityText(l.reorderPoint), lot: quantityText(l.reorderQuantity),
      suggested: Number(l.suggested) > 0 ? quantityText(l.suggested) : '—',
      lastPrice: l.lastPrice ? `${formatAmount(l.lastPrice.unitPrice)} ${l.lastPrice.currency}` : '—',
      lastOrder: l.lastPrice ? `${l.lastPrice.orderNumber} · ${l.lastPrice.orderDate}` : '',
    });
  }
  const sorted = [...groups.values()].sort((a, b) => (a.supplier === null ? 1 : b.supplier === null ? -1 : a.supplier.localeCompare(b.supplier)));
  return {
    date, all,
    company: {
      name: company.legalName || company.name,
      details: [present(company.taxId) ? T('print.taxId', { value: company.taxId }) : null,
        present(company.registrationNumber) ? T('print.registration', { value: company.registrationNumber }) : null].filter(present),
    },
    groups: sorted, count: lines.length,
    signatures: ['valprint.sign.prepared', 'rordprint.approved'],
  };
}

export const reorderPrintHref = (all: boolean) => `/inventory/reorder${all ? '?all=1' : ''}`;
