/**
 * Opening balance files (CSV): unpaid customer invoices, unpaid supplier invoices, stock and fixed
 * assets. In the invoice files a negative amount (-20 or (20)) is a credit balance: an advance or an
 * overpayment, its number and date in the invoice columns. A header naming the columns (English or Arabic), then one record per row. Reading a file is
 * here (pure); opening-balance-check.ts looks its codes up in the company.
 */
import { Money } from '@impact-erp/domain';
import { plainNumber, readCsvTable, type CsvRow } from '../../utils/csv-table.js';
import { RATE_SCALE, SMALLEST_RATE } from '../../utils/decimal.js';
import { readDate } from './journal-import.js';

export const OPENING_KINDS = ['CUSTOMER_INVOICES', 'SUPPLIER_INVOICES', 'STOCK', 'ASSETS'] as const;
export type OpeningKind = (typeof OPENING_KINDS)[number];

const INVOICE_COLUMNS = ['invoice_number', 'invoice_date', 'due_date', 'currency', 'rate', 'unpaid_amount'] as const;
export const OPENING_COLUMNS: Record<OpeningKind, readonly string[]> = {
  CUSTOMER_INVOICES: ['customer_code', ...INVOICE_COLUMNS],
  SUPPLIER_INVOICES: ['supplier_code', ...INVOICE_COLUMNS],
  STOCK: ['item_code', 'warehouse_code', 'quantity', 'total_value'],
  ASSETS: ['asset_number', 'name', 'category_code', 'acquisition_date', 'in_service_date', 'cost', 'accumulated_depreciation', 'residual_value', 'remaining_units'],
};
const REQUIRED: Record<OpeningKind, readonly string[]> = {
  CUSTOMER_INVOICES: ['customer_code', 'invoice_number', 'invoice_date', 'unpaid_amount'],
  SUPPLIER_INVOICES: ['supplier_code', 'invoice_number', 'invoice_date', 'unpaid_amount'],
  STOCK: ['item_code', 'warehouse_code', 'quantity', 'total_value'],
  ASSETS: ['asset_number', 'name', 'category_code', 'acquisition_date', 'cost', 'accumulated_depreciation'],
};
const ALIASES: Record<string, string> = {
  'رمز_العميل': 'customer_code', 'رمز_المورد': 'supplier_code', 'رقم_الفاتورة': 'invoice_number', 'تاريخ_الفاتورة': 'invoice_date',
  'تاريخ_الاستحقاق': 'due_date', 'العملة': 'currency', 'سعر_الصرف': 'rate', 'المبلغ_غير_المسدد': 'unpaid_amount',
  'رمز_الصنف': 'item_code', 'رمز_المستودع': 'warehouse_code', 'الكمية': 'quantity', 'القيمة_الإجمالية': 'total_value',
  'رقم_الأصل': 'asset_number', 'الاسم': 'name', 'رمز_الفئة': 'category_code', 'تاريخ_الاقتناء': 'acquisition_date', 'تاريخ_التشغيل': 'in_service_date',
  'التكلفة': 'cost', 'الاستهلاك_المتراكم': 'accumulated_depreciation', 'القيمة_المتبقية': 'residual_value', 'الوحدات_المتبقية': 'remaining_units',
};

/** Each file is posted in one go. */
export const MAX_OPENING_ROWS = 2000;

export type OpeningProblem = { line: number; subject: string; code: string; message: string; details?: Record<string, string | number> };
export type OpeningInvoice = { line: number; party: string; number: string; date: string; dueDate: string | null; currency: string | null; rate: string | null; amount: string;
  /** What the customer paid (or was paid to the supplier) beyond its invoices; `amount` is positive all the same. */
  credit: boolean;
};
export type OpeningStock = { line: number; item: string; warehouse: string; quantity: string; value: string };
export type OpeningAsset = {
  line: number; number: string; name: string; category: string; acquired: string; inService: string; cost: string; accumulated: string; residual: string; remainingUnits: string | null;
};
export type OpeningRows = { invoices: OpeningInvoice[]; stock: OpeningStock[]; assets: OpeningAsset[] };

/** The first column that says which record a row is: what a problem names. */
const SUBJECT: Record<OpeningKind, string> = { CUSTOMER_INVOICES: 'invoice_number', SUPPLIER_INVOICES: 'invoice_number', STOCK: 'item_code', ASSETS: 'asset_number' };
const LIMITS: Record<string, number> = { invoice_number: 100, asset_number: 100, name: 255 };

class RowProblem extends Error {
  constructor(readonly code: string, message: string, readonly details: Record<string, string | number> = {}) { super(message); }
}

/** A number of zero or more, at most `decimals` places and below what the database holds. */
function number(get: CsvRow['get'], column: string, decimals = 4, read = get(column)): string | null {
  const text = plainNumber(read);
  if (text === '') return null;
  if (!new RegExp(`^\\d{1,13}(\\.\\d{1,${decimals}})?$`).test(text)) {
    throw new RowProblem('opening_number', `${column} "${get(column)}" is not a number of zero or more with at most ${decimals} decimals`, { column, value: get(column), decimals });
  }
  return text;
}
function date(get: CsvRow['get'], column: string): string | null {
  if (!get(column)) return null;
  const day = readDate(get(column));
  if (!day) throw new RowProblem('opening_date_format', `${column} "${get(column)}" is not a date (YYYY-MM-DD)`, { column, value: get(column) });
  return day;
}
/** A negative amount as a spreadsheet writes it, without its sign: -20, −20 or (20). Null when it is not one. */
const negated = (text: string): string | null => {
  const found = /^(?:[-\u2212](.*)|\((.*)\))$/.exec(text.trim());
  return found ? (found[1] ?? found[2])! : null;
};
const positive = (value: string | null, column: string): string => {
  if (value === null || Money.isZero(value)) throw new RowProblem('opening_not_positive', `${column} must be more than zero`, { column });
  return value;
};

export function openingFromCsv(kind: OpeningKind, text: string): { rows: OpeningRows; problems: OpeningProblem[] } {
  const table = readCsvTable(text, { prefix: 'opening', columns: OPENING_COLUMNS[kind], required: REQUIRED[kind], aliases: ALIASES, maxRows: MAX_OPENING_ROWS });
  const problems: OpeningProblem[] = table.problems.map((p) => ({ ...p, subject: '' }));
  const rows: OpeningRows = { invoices: [], stock: [], assets: [] };
  const seen = new Map<string, number>();
  for (const { line, get } of table.rows) {
    const subject = get(SUBJECT[kind]);
    try {
      for (const column of REQUIRED[kind]) if (!get(column)) throw new RowProblem('opening_required', `${column} is empty`, { column });
      for (const [column, max] of Object.entries(LIMITS)) {
        if (get(column).length > max) throw new RowProblem('opening_too_long', `${column} is longer than ${max} characters`, { column, max });
      }
      // Customer invoice numbers are the company's own; a supplier's are only unique to the supplier; stock is per warehouse.
      const key = (kind === 'SUPPLIER_INVOICES' ? [get('supplier_code'), subject] : kind === 'STOCK' ? [subject, get('warehouse_code')] : [subject]).join('\u0000').toLowerCase();
      const earlier = seen.get(key);
      if (earlier) throw new RowProblem('opening_repeated', `${subject} is also on line ${earlier}`, { value: subject, other: earlier });
      seen.set(key, line);

      if (kind === 'STOCK') {
        rows.stock.push({ line, item: subject, warehouse: get('warehouse_code'), quantity: positive(number(get, 'quantity', 6), 'quantity'), value: number(get, 'total_value')! });
      } else if (kind === 'ASSETS') {
        const acquired = date(get, 'acquisition_date')!;
        const inService = date(get, 'in_service_date') ?? acquired;
        if (inService < acquired) throw new RowProblem('opening_asset_dates', 'An asset cannot be in service before it is acquired');
        const cost = positive(number(get, 'cost'), 'cost');
        const accumulated = number(get, 'accumulated_depreciation')!;
        const residual = number(get, 'residual_value') ?? '0';
        if (Money.gt(Money.add(accumulated, residual), cost)) {
          throw new RowProblem('opening_asset_over_cost', 'The accumulated depreciation and residual value are together more than the cost');
        }
        rows.assets.push({ line, number: subject, name: get('name'), category: get('category_code'), acquired, inService, cost, accumulated, residual, remainingUnits: number(get, 'remaining_units') });
      } else {
        const credit = negated(get('unpaid_amount'));
        const currency = get('currency').toUpperCase() || null;
        if (currency && !/^[A-Z]{3}$/.test(currency)) throw new RowProblem('opening_currency', `"${get('currency')}" is not a currency code`, { value: get('currency') });
        const invoiced = date(get, 'invoice_date')!;
        // A credit is not due: what an export puts there is not read.
        const dueDate = credit === null ? date(get, 'due_date') : null;
        if (dueDate && dueDate < invoiced) throw new RowProblem('opening_due_before', 'The due date is before the invoice date');
        const rate = number(get, 'rate', RATE_SCALE);
        rows.invoices.push({
          line, party: get(kind === 'CUSTOMER_INVOICES' ? 'customer_code' : 'supplier_code'), number: subject, date: invoiced, dueDate, currency,
          rate: rate === null ? null : positive(Number(rate) < SMALLEST_RATE ? '0' : rate, 'rate'),
          amount: positive(number(get, 'unpaid_amount', 4, credit ?? get('unpaid_amount')), 'unpaid_amount'), credit: credit !== null,
        });
      }
    } catch (error) {
      if (!(error instanceof RowProblem)) throw error;
      problems.push({ line, subject, code: error.code, message: error.message, details: error.details });
    }
  }
  return { rows, problems };
}

const SAMPLES: Record<OpeningKind, string[]> = {
  CUSTOMER_INVOICES: ['C-001,INV-1042,2026-10-15,2026-11-14,USD,89500,1250.00', 'C-002,INV-1057,2026-11-20,,,,45000000', 'C-003,ADV-12,2026-11-25,,USD,89500,-300.00'],
  SUPPLIER_INVOICES: ['S-001,F-2231,2026-11-02,2026-12-02,USD,89500,800.00', 'S-002,778,2026-12-01,,,,12000000', 'S-003,ADV-7,2026-11-28,,USD,89500,-150.00'],
  STOCK: ['RM-FLOUR,MAIN,250,312.50', 'FG-BREAD,MAIN,40,60.00'],
  ASSETS: ['FA-001,Delivery van,VEHICLES,2024-01-10,2024-02-01,24000.00,14000.00,0,', 'FA-002,Office desks,FURNITURE,2025-06-01,,3000.00,475.00,0,'],
};
/** A sample file: the columns and a few rows. */
export const openingSample = (kind: OpeningKind): string => [OPENING_COLUMNS[kind].join(','), ...SAMPLES[kind]].join('\r\n') + '\r\n';
