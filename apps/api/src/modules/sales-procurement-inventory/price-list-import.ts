/**
 * Prices for a price list from a CSV file: a header naming the columns (English or Arabic), then
 * one price per row: the item (by code), the date it applies from and the price in the list's
 * currency. Reading the file is here (pure); the route (price-list-import-routes.ts) checks the
 * items against the company and sets the prices all or none. item_name is written on export so
 * the file is readable, and ignored on import.
 */
import { plainNumber, readCsvTable } from '../../utils/csv-table.js';

export const PRICE_CSV_COLUMNS = ['item_code', 'item_name', 'valid_from', 'unit_price'] as const;

const ALIASES: Record<string, string> = {
  'رمز_الصنف': 'item_code', 'item': 'item_code', 'code': 'item_code', 'اسم_الصنف': 'item_name', 'name': 'item_name',
  'اعتبارا_من': 'valid_from', 'اعتباراً_من': 'valid_from', 'from': 'valid_from', 'date': 'valid_from',
  'السعر': 'unit_price', 'price': 'unit_price', 'سعر_الوحدة': 'unit_price',
};

export const MAX_PRICE_ROWS = 5000;

export type PriceRow = { line: number; itemCode: string; validFrom: string; unitPrice: string };
export type PriceProblem = { line: number; item: string; code: string; message: string; details?: Record<string, string | number> };

/** NUMERIC(19,4): up to 15 digits before the point and 4 after, not negative. */
const PRICE = /^\d{1,15}(\.\d{1,4})?$/;

/** A real calendar day written YYYY-MM-DD. */
export function isDay(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const d = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === value;
}

export function pricesFromCsv(text: string): { rows: PriceRow[]; problems: PriceProblem[] } {
  const table = readCsvTable(text, {
    prefix: 'price_import', columns: PRICE_CSV_COLUMNS, required: ['item_code', 'valid_from', 'unit_price'], aliases: ALIASES, maxRows: MAX_PRICE_ROWS,
  });
  const problems: PriceProblem[] = table.problems.map((p) => ({ ...p, item: '' }));
  const fail = (line: number, item: string, code: string, message: string, details?: Record<string, string | number>) => {
    problems.push({ line, item, code, message, ...(details ? { details } : {}) });
  };
  const rows: PriceRow[] = [];
  const seen = new Map<string, number>();
  table.rows.forEach(({ line, get }) => {
    const itemCode = get('item_code');
    for (const column of ['item_code', 'valid_from', 'unit_price']) {
      if (!get(column)) return fail(line, itemCode, 'price_import_required', `${column} is empty`, { column });
    }
    const validFrom = get('valid_from');
    if (!isDay(validFrom)) return fail(line, itemCode, 'price_import_date', `"${validFrom}" is not a date written YYYY-MM-DD`, { value: validFrom });
    const unitPrice = plainNumber(get('unit_price'));
    if (!PRICE.test(unitPrice)) {
      return fail(line, itemCode, 'price_import_price', `"${get('unit_price')}" is not a price (not negative, at most 4 decimals)`, { value: get('unit_price') });
    }
    const key = `${itemCode.toLowerCase()}|${validFrom}`;
    const earlier = seen.get(key);
    if (earlier) return fail(line, itemCode, 'price_import_repeated', `Item ${itemCode} from ${validFrom} is also on line ${earlier}`, { other: earlier });
    seen.set(key, line);
    rows.push({ line, itemCode, validFrom, unitPrice });
  });
  problems.sort((a, b) => a.line - b.line);
  return { rows, problems };
}

/** A sample file: the columns and three rows (one item priced from two dates). */
export function samplePriceCsv(): string {
  return [
    PRICE_CSV_COLUMNS.join(','),
    'FG-BREAD,Bread loaf,2027-01-01,1.2500',
    'FG-BREAD,Bread loaf,2027-07-01,1.4000',
    'SV-DELIVERY,Delivery,2027-01-01,5',
  ].join('\r\n') + '\r\n';
}
