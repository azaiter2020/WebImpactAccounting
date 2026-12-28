/**
 * Items from a CSV file: a header naming the columns (English or Arabic), then one item per row.
 * Reading the file is here (pure); the route (item-import-routes.ts) checks codes and accounts
 * against the company and adds them all or none. Stock on hand is not imported: it comes in by
 * receipts or counts, which post to the ledger.
 */
import { readCsvTable } from '../../utils/csv-table.js';

export const ITEM_CSV_COLUMNS = [
  'code', 'name', 'name_ar', 'barcode', 'type', 'unit', 'production_role', 'inventory_account', 'cogs_account', 'sales_account', 'category',
] as const;

const ALIASES: Record<string, string> = {
  'الرمز': 'code', 'الاسم': 'name', 'name_en': 'name', 'الاسم_بالعربية': 'name_ar', 'arabic_name': 'name_ar', 'الباركود': 'barcode',
  'النوع': 'type', 'item_type': 'type', 'الوحدة': 'unit', 'uom': 'unit', 'unit_of_measure': 'unit', 'دور_الإنتاج': 'production_role',
  'حساب_المخزون': 'inventory_account', 'حساب_تكلفة_المبيعات': 'cogs_account', 'cost_of_sales_account': 'cogs_account', 'حساب_المبيعات': 'sales_account',
  'الفئة': 'category', 'category_code': 'category', 'item_category': 'category',
};

const TYPES: Record<string, ItemType> = {
  stock: 'STOCK', 'مخزني': 'STOCK', service: 'SERVICE', 'خدمة': 'SERVICE', non_stock: 'NON_STOCK', nonstock: 'NON_STOCK', 'غير_مخزني': 'NON_STOCK',
};
const ROLES: Record<string, ProductionRole> = {
  raw_material: 'RAW_MATERIAL', raw: 'RAW_MATERIAL', 'مادة_أولية': 'RAW_MATERIAL', 'مادة_خام': 'RAW_MATERIAL',
  finished_good: 'FINISHED_GOOD', finished: 'FINISHED_GOOD', 'منتج_تام': 'FINISHED_GOOD',
};

export const MAX_ITEM_ROWS = 5000;

export type ItemType = 'STOCK' | 'SERVICE' | 'NON_STOCK';
export type ProductionRole = 'RAW_MATERIAL' | 'FINISHED_GOOD';
export type ItemRow = {
  line: number; code: string; name: string; nameAr: string | null; barcode: string | null; itemType: ItemType; unit: string;
  productionRole: ProductionRole | null; inventoryAccount: string | null; cogsAccount: string | null; salesAccount: string | null;
  /** A category's code (item_category), or null. */
  category: string | null;
};
export type ItemProblem = { line: number; item: string; code: string; message: string; details?: Record<string, string | number> };

const LIMITS: Record<string, number> = { code: 50, name: 255, name_ar: 255, barcode: 100, unit: 20 };
const key = (value: string) => value.trim().toLowerCase().replace(/[\s-]+/g, '_');

export function itemsFromCsv(text: string): { rows: ItemRow[]; problems: ItemProblem[] } {
  const table = readCsvTable(text, { prefix: 'item_import', columns: ITEM_CSV_COLUMNS, required: ['code', 'name', 'unit'], aliases: ALIASES, maxRows: MAX_ITEM_ROWS });
  const problems: ItemProblem[] = table.problems.map((p) => ({ ...p, item: '' }));
  const fail = (line: number, item: string, code: string, message: string, details?: Record<string, string | number>) => {
    problems.push({ line, item, code, message, ...(details ? { details } : {}) });
  };
  const rows: ItemRow[] = [];
  const seen = new Map<string, number>();
  table.rows.forEach(({ line, get }) => {
    const code = get('code');
    for (const column of ['code', 'name', 'unit']) {
      if (!get(column)) return fail(line, code, 'item_import_required', `${column} is empty`, { column });
    }
    for (const [column, max] of Object.entries(LIMITS)) {
      if (get(column).length > max) return fail(line, code, 'item_import_too_long', `${column} is longer than ${max} characters`, { column, max });
    }
    const earlier = seen.get(code.toLowerCase());
    if (earlier) return fail(line, code, 'item_import_repeated', `Code ${code} is also on line ${earlier}`, { other: earlier });
    seen.set(code.toLowerCase(), line);
    const itemType = get('type') ? TYPES[key(get('type'))] : 'STOCK';
    if (!itemType) return fail(line, code, 'item_import_type', `Type "${get('type')}" is not stock, service or non_stock`, { value: get('type') });
    const role = get('production_role') ? ROLES[key(get('production_role'))] : null;
    if (role === undefined) return fail(line, code, 'item_import_role', `Production role "${get('production_role')}" is not raw_material or finished_good`, { value: get('production_role') });
    if (role && itemType !== 'STOCK') return fail(line, code, 'item_import_role_stock', 'Only stock items are raw materials or finished goods');
    rows.push({
      line, code, name: get('name'), nameAr: get('name_ar') || null, barcode: get('barcode') || null, itemType, unit: get('unit'),
      productionRole: role, inventoryAccount: get('inventory_account') || null, cogsAccount: get('cogs_account') || null, salesAccount: get('sales_account') || null,
      category: get('category') || null,
    });
  });
  problems.sort((a, b) => a.line - b.line);
  return { rows, problems };
}

/** A sample file: the columns and three rows (a raw material, a finished good, a service). */
export function sampleItemCsv(): string {
  return [
    ITEM_CSV_COLUMNS.join(','),
    'RM-FLOUR,Flour,طحين,,stock,KG,raw_material,,,,',
    'FG-BREAD,Bread loaf,رغيف خبز,6221234567890,stock,PCS,finished_good,,,,',
    'SV-DELIVERY,Delivery,توصيل,,service,EA,,,,,',
  ].join('\r\n') + '\r\n';
}
