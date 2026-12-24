/**
 * The printable stock count sheet: the list the counter takes round a warehouse, one row per item with
 * its unit and a space to write the quantity found, plus blank rows for anything found that is not
 * listed. While the count is open the expected quantities are left off unless asked for, so the counter
 * counts what is there rather than confirming the system (a blind count). Once posted (or cancelled) the
 * sheet shows the expected and counted quantities and the difference. No costs: it is for the floor.
 * Worked out from the count and the company; the page (app/inventory/stock-count) only lays it out.
 */
import { translate, type Locale, type MessageKey } from './i18n';
import type { PrintSeller } from './invoice-print';
import { quantityText } from './inventory';
import type { StockCount } from './stock-counts';

export type StockCountDocument = {
  number: string; date: string; status: string; warehouse: string; note: string | null;
  company: { name: string; details: string[] };
  /** Expected quantities are printed (always once the count is no longer open). */
  showExpected: boolean;
  /** The count is still open: the counted column is for writing in, with blank rows at the end. */
  open: boolean;
  lines: Array<{ number: number; code: string; name: string; unit: string; expected: string; counted: string; difference: string }>;
  /** Who did each step, by name, and when (YYYY-MM-DD). */
  steps: Array<{ label: MessageKey; name: string; on: string }>;
  stamp: MessageKey | null;
};

const present = (value: string | null | undefined): value is string => !!value && value.trim() !== '';
const day = (value: string | null | undefined) => (value ? value.slice(0, 10) : '');
const qty = (value: string | null) => (value === null ? '' : quantityText(value));

export function stockCountDocument(count: StockCount, company: PrintSeller, locale: Locale = 'en', withExpected = false): StockCountDocument {
  const T = (key: MessageKey, params?: Record<string, string>) => translate(locale, key, params);
  const named = (x: { name: string; nameAr: string | null }) => (locale === 'ar' && present(x.nameAr) ? x.nameAr : x.name);
  const open = count.status === 'DRAFT';
  const showExpected = !open || withExpected;
  const steps: StockCountDocument['steps'] = [{ label: 'stcprint.madeBy', name: count.createdBy, on: day(count.createdAt) }];
  if (count.countedBy) steps.push({ label: 'stcprint.countedBy', name: count.countedBy, on: day(count.countedAt) });
  if (count.postedBy) steps.push({ label: 'stcprint.postedBy', name: count.postedBy, on: day(count.postedAt) });
  return {
    number: count.countNumber, date: count.countDate, status: T(`stc.status.${count.status}`),
    warehouse: `${count.warehouse.code} ${named(count.warehouse)}`.trim(), note: present(count.note) ? count.note.trim() : null,
    company: {
      name: company.legalName || company.name,
      details: [present(company.taxId) ? T('print.taxId', { value: company.taxId }) : null,
        present(company.registrationNumber) ? T('print.registration', { value: company.registrationNumber }) : null].filter(present),
    },
    showExpected, open,
    lines: count.lines.map((l) => ({
      number: l.lineNumber, code: l.itemCode, name: (locale === 'ar' && present(l.itemNameAr) ? l.itemNameAr : l.itemName).trim(),
      unit: present(l.uom) ? l.uom.trim() : '',
      expected: showExpected ? qty(l.expected) : '', counted: qty(l.counted), difference: open ? '' : qty(l.difference),
    })),
    steps,
    stamp: count.status === 'CANCELLED' ? 'stcprint.stamp.cancelled' : null,
  };
}

export const stockCountPrintHref = (id: string) => `/inventory/stock-count?id=${encodeURIComponent(id)}`;
