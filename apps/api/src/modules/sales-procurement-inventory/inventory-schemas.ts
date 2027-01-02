/**
 * What the inventory routes answer: items, warehouses, stock movements, stock counts, landed costs and reorder
 * levels. The shapes are loose (extra fields pass through), so they document and check the fields the screens
 * rely on without changing the JSON. Timestamps come from the database as ISO text.
 */
import { z } from 'zod';
import { RefusalSchema } from '../../utils/refusal.js';

const id = z.string();
const text = z.string().nullable();
const amount = z.string();

/** The refusals these routes answer with. Posting refusals (422) are left undeclared. */
export const InventoryRefused = { 400: RefusalSchema, 404: RefusalSchema, 409: RefusalSchema } as const;

const item = {
  id, code: z.string(), name: z.string(), name_ar: text, barcode: text, is_active: z.boolean(), production_role: text, category_id: id.nullable(),
};
export const ItemListOut = z.object({
  items: z.array(z.object({
    ...item, item_type: z.string(), valuation_method: text, standard_cost: amount.nullable(), base_uom: z.string(),
    inventory_account_id: id.nullable(), cogs_account_id: id.nullable(), sales_account_id: id.nullable(), has_movements: z.boolean(),
    sales_tax_account_id: id.nullable(), sales_tax_code_id: id.nullable(), purchase_account_id: id.nullable(), purchase_tax_account_id: id.nullable(), purchase_tax_code_id: id.nullable(),
  }).loose()),
});
export const ItemCreatedOut = z.object({
  id, code: z.string(), name: z.string(), item_type: z.string(), valuation_method: text, is_active: z.boolean(), production_role: text,
  category_id: id.nullable(), created_at: z.string(),
}).loose();
export const ItemChangedOut = z.object(item).loose();
export const ItemAccountsOut = z.object({
  id, code: z.string(), inventory_account_id: id.nullable(), cogs_account_id: id.nullable(), sales_account_id: id.nullable(),
  sales_tax_account_id: id.nullable(), sales_tax_code_id: id.nullable(), purchase_account_id: id.nullable(), purchase_tax_account_id: id.nullable(), purchase_tax_code_id: id.nullable(),
}).loose();

const warehouse = { id, code: z.string(), name: z.string(), name_ar: text, branch_id: id.nullable(), allow_negative_stock: z.boolean(), is_active: z.boolean() };
export const WarehouseListOut = z.object({ warehouses: z.array(z.object(warehouse).loose()) });
export const WarehouseOut = z.object(warehouse).loose();

export const MovementListOut = z.object({
  movements: z.array(z.object({
    id, movement_number: z.string(), movement_date: z.string(), movement_type: z.string(), item_code: z.string(), item_name: z.string(),
    from_warehouse: text, to_warehouse: text, quantity: amount, unit_cost: amount.nullable(), quantity_change: amount, value_change: amount.nullable(),
    journal_id: id.nullable(), journal_number: text, created_at: z.string(), order_number: text,
    reference_type: text, customer_name: text, invoice_number: text,
  }).loose()),
});
const place = z.object({ code: z.string(), name: text, nameAr: text }).loose().nullable();
export const MovementOut = z.object({
  id, number: z.string(), date: z.string(), type: z.string(), status: z.string(),
  item: z.object({ id, code: z.string(), name: z.string(), nameAr: text, uom: text }).loose(),
  from: place, to: place, quantity: amount, unitCost: amount.nullable(), quantityChange: amount, valueChange: amount.nullable(),
  journalNumber: text, orderNumber: text, invoiceNumber: text, customerName: text, createdByName: text, createdAt: z.string(),
}).loose();
/** The active customers goods can be issued to; the reason is there while one is on sales hold. */
export const IssueCustomersOut = z.object({
  customers: z.array(z.object({ id, code: z.string(), name: z.string(), name_ar: text, sales_hold_reason: text }).loose()),
});
/** A movement recorded (201), or the one an earlier request with the same key recorded (200). */
export const MovementSavedOut = z.object({ id }).loose();

const countHeader = {
  id, countNumber: z.string(), countDate: z.string(), status: z.string(), note: text,
  warehouse: z.object({ id, code: z.string(), name: z.string(), nameAr: text }).loose(),
  createdBy: z.string(), createdAt: z.string(), countedBy: text, countedAt: text, postedBy: text, postedAt: text,
};
export const StockCountListOut = z.object({
  counts: z.array(z.object({ ...countHeader, lines: z.number().int(), countedLines: z.number().int() }).loose()),
});
export const StockCountOut = z.object({
  ...countHeader,
  lines: z.array(z.object({
    lineNumber: z.number().int(), itemId: id, itemCode: z.string(), itemName: z.string(), itemNameAr: text, uom: text,
    expected: amount, onHand: amount, counted: amount.nullable(), unitCost: amount.nullable(), difference: amount.nullable(),
    differenceValue: amount.nullable(), movementNumber: text,
  }).loose()),
}).loose();

const voucher = z.object({
  id: id.nullable(), landedCostNumber: z.string(), landedCostDate: z.string(), method: z.string(), amount, toStock: amount, toCostOfSales: amount,
  description: z.string(), clearingAccount: z.object({ id, code: z.string(), name: z.string(), nameAr: text }).loose(),
  journalId: id.nullable(), journalNumber: text,
  receipts: z.array(z.object({
    receiptId: id, movementNumber: z.string(), movementDate: z.string(), itemCode: z.string(), itemName: text, itemNameAr: text,
    warehouseCode: z.string(), allocated: amount, toStock: amount, toCostOfSales: amount,
  }).loose()),
}).loose();
export const LandedCostOut = voucher;
export const LandedCostListOut = z.object({ landedCosts: z.array(voucher) });
export const LandedReceiptsOut = z.object({
  receipts: z.array(z.object({
    id, movementNumber: z.string(), movementDate: z.string(), itemCode: z.string(), itemName: z.string(), itemNameAr: text,
    warehouseCode: z.string(), quantity: amount, value: amount, landed: amount,
  }).loose()),
});

export const ReorderLevelOut = z.object({
  id, itemId: id, itemCode: z.string(), itemName: z.string(), itemNameAr: text, warehouseId: id, warehouseCode: z.string(), warehouseName: z.string(),
  warehouseNameAr: text, reorderPoint: amount, reorderQuantity: amount,
  supplier: z.object({ id, code: z.string(), name: z.string(), nameAr: text, currency: text }).loose().nullable(),
  updatedAt: z.string(),
}).loose();
export const ReorderLevelListOut = z.object({ levels: z.array(ReorderLevelOut) });

export const InventoryAccountsOut = z.object({
  grniAccountId: id, adjustmentAccountId: id, priceVarianceAccountId: id.nullable(), updatedBy: id.nullable(), updatedAt: z.string(),
}).loose();

export const InventoryStockOut = z.object({
  stock: z.array(z.object({
    warehouse_id: id, warehouse_code: z.string(), warehouse_name: z.string(), item_id: id, item_code: z.string(), item_name: z.string(),
    quantity: amount, value: amount.nullable(), average_cost: amount.nullable(),
  }).loose()),
});

export const InventoryReconciliationOut = z.object({
  asOfDate: z.string(), currency: z.string(), onHandQuantity: amount, stockValue: amount, ledgerBalance: amount, difference: amount,
  accounts: z.array(z.object({ accountId: id, code: z.string(), name: z.string(), stockValue: amount, ledger: amount, difference: amount }).loose()),
  unassignedStockValue: amount,
  otherEntries: z.array(z.object({
    journalId: id, journalNumber: text, accountingDate: z.string(), source: z.string(), description: text, accountCode: z.string(), amount,
  }).loose()),
  otherEntriesTotal: amount, unexplained: amount,
}).loose();

export const StockToReorderOut = z.object({
  lines: z.array(ReorderLevelOut.extend({
    onHand: amount, onOrder: amount, committed: amount, expected: amount, suggested: amount,
    lastPrice: z.object({ unitPrice: amount, currency: z.string(), orderDate: z.string(), orderNumber: z.string() }).loose().nullable(),
  }).loose()),
});
