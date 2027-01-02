/**
 * Inventory against the general ledger (GET /entities/:entityId/inventory-reconciliation)
 * and the accounts stock movements post to (GET/PUT /entities/:entityId/inventory-accounts).
 * Stock is valued at moving weighted average; a receipt credits the company's
 * goods-received-not-invoiced account, adjustments and counts its stock
 * adjustment account. A supplier invoice line matched to a receipt clears GRNI at
 * the value received; a price difference goes to the purchase price variance account.
 */
import { formatAmount } from './amounts';
import { readApiError } from './api-error';
import type { ReconciliationEntry } from './reconciliation';
import { csvField } from './reports';
import type { DefaultAccounts } from './default-accounts';

export type InventoryReconciliation = {
  asOfDate: string;
  currency: string;
  onHandQuantity: string;
  stockValue: string;
  ledgerBalance: string;
  difference: string;
  accounts: Array<{ accountId: string; code: string; name: string; stockValue: string; ledger: string; difference: string }>;
  unassignedStockValue: string;
  otherEntries: ReconciliationEntry[];
  otherEntriesTotal: string;
  unexplained: string;
};

/** priceVarianceAccountId: null clears it; left out, the saved one stays. */
export type InventoryAccountsInput = { grniAccountId: string; adjustmentAccountId: string; priceVarianceAccountId?: string | null };
export type InventoryAccounts = InventoryAccountsInput & { updatedBy: string; updatedAt: string };

/** The account types each setting takes (the API checks the same). */
export const GRNI_ACCOUNT_TYPES: readonly string[] = ['LIABILITY'];
export const ADJUSTMENT_ACCOUNT_TYPES: readonly string[] = ['EXPENSE', 'REVENUE'];
export const PRICE_VARIANCE_ACCOUNT_TYPES: readonly string[] = ['EXPENSE'];

/** Receipts not yet invoiced against the GRNI account's balance (GET /entities/:entityId/grni-reconciliation). */
export type GrniReconciliation = {
  asOfDate: string;
  currency: string;
  /** null: no inventory accounts set yet. */
  grniAccount: { id: string; code: string; name: string; nameAr?: string | null } | null;
  openReceipts: Array<{ receiptId: string; movementNumber: string; movementDate: string; itemCode: string; quantity: string; value: string; matchedBy: string | null }>;
  /** Goods sent back after the receipt was invoiced: on GRNI until the supplier's credit note. */
  returnsAwaitingCredit?: Array<{ returnId: string; movementNumber: string; movementDate: string; itemCode: string; quantity: string; value: string; receiptNumber: string; invoiceNumber: string }>;
  register: string;
  ledgerBalance: string;
  difference: string;
  otherEntries: ReconciliationEntry[];
  otherEntriesTotal: string;
  unexplained: string;
};

type Fetch = typeof fetch;
const base = (entityId: string) => `/api/v1/entities/${encodeURIComponent(entityId)}`;
const headers = (token: string | null, json = false): Record<string, string> => ({
  ...(token ? { Authorization: `Bearer ${token}` } : {}),
  ...(json ? { 'Content-Type': 'application/json' } : {}),
});

const failure = (response: Response, fallback: string): Promise<Error> => readApiError(response, fallback);

export async function loadInventoryReconciliation(
  token: string | null, entityId: string, asOfDate: string, fetcher: Fetch = fetch
): Promise<InventoryReconciliation | null> {
  const response = await fetcher(
    `${base(entityId)}/inventory-reconciliation?asOfDate=${encodeURIComponent(asOfDate)}`,
    { headers: headers(token), cache: 'no-store' }
  );
  if (!response.ok) return null;
  return (await response.json()) as InventoryReconciliation;
}

export async function loadGrniReconciliation(
  token: string | null, entityId: string, asOfDate: string, fetcher: Fetch = fetch
): Promise<GrniReconciliation | null> {
  const response = await fetcher(
    `${base(entityId)}/grni-reconciliation?asOfDate=${encodeURIComponent(asOfDate)}`,
    { headers: headers(token), cache: 'no-store' }
  );
  if (response.status === 403) return null;
  if (!response.ok) throw await readApiError(response, 'Unable to load the goods received');
  return (await response.json()) as GrniReconciliation;
}

/** The company's inventory accounts, or null when none are set yet. */
export async function getInventoryAccounts(token: string | null, entityId: string, fetcher: Fetch = fetch): Promise<InventoryAccounts | null> {
  const response = await fetcher(`${base(entityId)}/inventory-accounts`, { headers: headers(token), cache: 'no-store' });
  if (response.status === 404) return null;
  if (!response.ok) throw await failure(response, 'Unable to load the inventory accounts');
  return response.json();
}

export async function saveInventoryAccounts(
  token: string | null, entityId: string, input: InventoryAccountsInput, fetcher: Fetch = fetch
): Promise<InventoryAccounts> {
  const response = await fetcher(`${base(entityId)}/inventory-accounts`, {
    method: 'PUT', headers: headers(token, true), body: JSON.stringify(input),
  });
  if (!response.ok) throw await failure(response, 'Unable to save the inventory accounts');
  return response.json();
}

const isZero = (amount: string) => Number(amount) === 0;

/** Agrees with the ledger; differs only by entries no movement made (listed); or differs by more. Also for GRNI. */
export function inventoryState(r: Pick<InventoryReconciliation, 'difference' | 'unexplained'>): 'agrees' | 'explained' | 'unexplained' {
  if (!isZero(r.unexplained)) return 'unexplained';
  return isZero(r.difference) ? 'agrees' : 'explained';
}

// ---------- Items, warehouses, movements and stock ----------

export type Item = {
  id: string;
  code: string;
  name: string;
  name_ar?: string | null;
  barcode?: string | null;
  item_type: string;
  valuation_method: string;
  /** Costs and values are null for a reader who may not see them. */
  standard_cost: string | number | null;
  is_active: boolean;
  base_uom: string;
  inventory_account_id?: string | null;
  cogs_account_id?: string | null;
  sales_account_id?: string | null;
  /** Its own in place of the company's default accounts (null: the company's). */
  sales_tax_account_id?: string | null;
  sales_tax_code_id?: string | null;
  purchase_account_id?: string | null;
  purchase_tax_account_id?: string | null;
  purchase_tax_code_id?: string | null;
  has_movements?: boolean;
  /** Stock only: RAW_MATERIAL or FINISHED_GOOD (a bill of materials makes only finished goods). */
  production_role?: 'RAW_MATERIAL' | 'FINISHED_GOOD' | null;
  category_id?: string | null;
};

/** Whether an item's code, name, Arabic name or barcode holds the typed text (any case, spaces at the ends ignored). */
export function itemMatches(item: Pick<Item, 'code' | 'name' | 'name_ar' | 'barcode'>, typed: string): boolean {
  const needle = typed.trim().toLowerCase();
  return !needle || [item.code, item.name, item.name_ar, item.barcode].some((v) => (v ?? '').toLowerCase().includes(needle));
}

export type ItemAccountsInput = DefaultAccounts;

export type Warehouse = { id: string; code: string; name: string; name_ar?: string | null; is_active: boolean };

export type Movement = {
  id: string;
  movement_number: string;
  movement_date: string;
  movement_type: MovementType;
  item_code: string;
  item_name: string;
  from_warehouse: string | null;
  to_warehouse: string | null;
  quantity: string;
  unit_cost: string | null;
  quantity_change: string;
  value_change: string | null;
  journal_id: string | null;
  journal_number: string | null;
  /** The purchase order a receipt was recorded against, or the sales order an issue or return was. */
  order_number?: string | null;
  /** What an issue said about who the goods went to: the customer named with no order, or internal use. */
  customer_name?: string | null;
  reference_type?: string | null;
  /** The invoice that sold or bought the goods straight from or into stock. */
  invoice_number?: string | null;
};

export type StockRow = {
  warehouse_id: string; warehouse_code: string; warehouse_name: string;
  item_id: string; item_code: string; item_name: string;
  quantity: string; value: string | null; average_cost: string | null;
};

export const MOVEMENT_TYPES = ['RECEIPT', 'ISSUE', 'TRANSFER', 'ADJUSTMENT', 'COUNT', 'RETURN', 'SUPPLIER_RETURN', 'WRITE_DOWN', 'WRITE_DOWN_REVERSAL'] as const;
/** Movements that value all the stock in a warehouse at a net realisable value per unit. */
export const revaluesStock = (type: string) => type === 'WRITE_DOWN' || type === 'WRITE_DOWN_REVERSAL';
/** Movements production orders make (recorded on /manufacturing, listed here). */
export const PRODUCTION_MOVEMENTS = ['PRODUCTION_ISSUE', 'PRODUCTION_RETURN', 'PRODUCTION_RECEIPT'] as const;
/** Movements other screens or panels make (a landed cost adds value, no quantity; opening balances), listed with the rest. */
export const OTHER_MOVEMENTS = ['LANDED_COST', 'OPENING'] as const;
export type MovementType = (typeof MOVEMENT_TYPES)[number];

async function send<T>(fetcher: Fetch, url: string, method: string, token: string | null, body: unknown, fallback: string): Promise<T> {
  const response = await fetcher(url, { method, headers: headers(token, true), body: JSON.stringify(body) });
  if (!response.ok) throw await failure(response, fallback);
  return response.json();
}

/** One stock movement as GET inventory-movements/:id gives it, for its printed voucher. */
export type MovementDetail = {
  id: string; number: string; date: string; type: string; status: string;
  item: { id: string; code: string; name: string; nameAr: string | null; uom: string | null };
  from: { code: string; name: string; nameAr: string | null } | null;
  to: { code: string; name: string; nameAr: string | null } | null;
  quantity: string; unitCost: string | null; quantityChange: string; valueChange: string | null;
  journalNumber: string | null; orderNumber: string | null; invoiceNumber?: string | null; customerName: string | null; createdByName: string | null; createdAt: string;
};

export const getMovement = (token: string | null, entityId: string, id: string, fetcher: Fetch = fetch) =>
  read<MovementDetail>(fetcher, `${base(entityId)}/inventory-movements/${encodeURIComponent(id)}`, token, 'Unable to load the stock movement');

async function read<T>(fetcher: Fetch, url: string, token: string | null, fallback: string): Promise<T> {
  const response = await fetcher(url, { headers: headers(token), cache: 'no-store' });
  if (!response.ok) throw await failure(response, fallback);
  return response.json();
}

export async function listWarehouses(token: string | null, entityId: string, fetcher: Fetch = fetch): Promise<Warehouse[]> {
  return (await read<{ warehouses: Warehouse[] }>(fetcher, `${base(entityId)}/warehouses`, token, 'Unable to load the warehouses')).warehouses;
}

export async function createWarehouse(token: string | null, entityId: string, input: { code: string; name: string }, fetcher: Fetch = fetch): Promise<Warehouse> {
  return send(fetcher, `${base(entityId)}/warehouses`, 'POST', token, input, 'Unable to add the warehouse');
}

/** Rename an item or retire it (the API refuses while it is in stock or on an open order) or bring it back. */
export async function updateItem(
  token: string | null, entityId: string, id: string, change: { name?: string; nameAr?: string | null; isActive?: boolean; productionRole?: 'RAW_MATERIAL' | 'FINISHED_GOOD' | null; categoryId?: string | null }, fetcher: Fetch = fetch,
): Promise<Item> {
  return send(fetcher, `${base(entityId)}/items/${encodeURIComponent(id)}`, 'PATCH', token, change, 'Unable to change the item');
}

/** Rename a warehouse or retire it (the API refuses to retire one holding stock) or bring it back. */
export async function updateWarehouse(
  token: string | null, entityId: string, id: string, change: { name?: string; nameAr?: string | null; isActive?: boolean }, fetcher: Fetch = fetch,
): Promise<Warehouse> {
  return send(fetcher, `${base(entityId)}/warehouses/${encodeURIComponent(id)}`, 'PATCH', token, change, 'Unable to change the warehouse');
}

export async function listMovements(token: string | null, entityId: string, fetcher: Fetch = fetch): Promise<Movement[]> {
  return (await read<{ movements: Movement[] }>(fetcher, `${base(entityId)}/inventory-movements?limit=50`, token, 'Unable to load the movements')).movements;
}

export async function listStock(token: string | null, entityId: string, fetcher: Fetch = fetch): Promise<StockRow[]> {
  return (await read<{ stock: StockRow[] }>(fetcher, `${base(entityId)}/inventory-stock`, token, 'Unable to load the stock')).stock;
}

export async function updateItemAccounts(
  token: string | null, entityId: string, itemId: string, input: Partial<ItemAccountsInput>, fetcher: Fetch = fetch
): Promise<unknown> {
  return send(fetcher, `${base(entityId)}/items/${encodeURIComponent(itemId)}/accounts`, 'PATCH', token, input, 'Unable to save the item accounts');
}

export type MovementForm = {
  movementType: MovementType;
  movementNumber: string;
  movementDate: string;
  itemId: string;
  warehouseId: string;
  toWarehouseId: string;
  direction: 'INCREASE' | 'DECREASE';
  quantity: string;
  unitCost: string;
  /** What the movement is against, or blank: a purchase/sales order line, or (a supplier return) the goods receipt. */
  orderLineId: string;
  /** A customer return against an invoice line that sold from stock, not an order line. */
  soldOnInvoice?: boolean;
  /** Who an issue with no order goes to: a customer's id, INTERNAL_USE, or blank while not said. */
  issueTo: string;
};

export const INTERNAL_USE = 'internal_use';

/** A customer goods can be issued to with no order; the reason is there while they are on sales hold. */
export type IssueCustomer = { id: string; code: string; name: string; name_ar: string | null; sales_hold_reason: string | null };

export async function listIssueCustomers(token: string | null, entityId: string, fetcher: Fetch = fetch): Promise<IssueCustomer[]> {
  return (await read<{ customers: IssueCustomer[] }>(fetcher, `${base(entityId)}/goods-issues/customers`, token, 'Unable to load the customers')).customers;
}

/** Whether the form asks for a unit cost, and whether it must be given. */
export function unitCostField(form: Pick<MovementForm, 'movementType' | 'direction'>): 'required' | 'optional' | 'none' {
  if (form.movementType === 'RECEIPT' || revaluesStock(form.movementType)) return 'required';
  if (form.movementType === 'COUNT' || (form.movementType === 'ADJUSTMENT' && form.direction === 'INCREASE')) return 'optional';
  return 'none';
}

export type MovementProblem = 'number' | 'date' | 'item' | 'warehouse' | 'toWarehouse' | 'quantity' | 'unitCost' | 'realisableValue' | 'returnLine' | 'receipt' | 'issueTo';

const decimal = (value: string) => /^\d+(\.\d+)?$/.test(value.trim());

/**
 * The movement to send, or the first field that is missing or wrong. A count
 * takes the quantity counted (zero allowed); anything else a quantity above zero.
 */
export function movementRequest(form: MovementForm, idempotencyKey: string, /** The company numbers movements left empty. */ numbered = false):
  { body: Record<string, unknown> } | { problem: MovementProblem } {
  if (!form.movementNumber.trim() && !numbered) return { problem: 'number' };
  if (!/^\d{4}-\d{2}-\d{2}$/.test(form.movementDate)) return { problem: 'date' };
  if (form.movementType === 'RETURN' && !form.orderLineId) return { problem: 'returnLine' };
  if (form.movementType === 'SUPPLIER_RETURN' && !form.orderLineId) return { problem: 'receipt' };
  if (form.movementType === 'ISSUE' && !form.orderLineId && !form.issueTo) return { problem: 'issueTo' };
  if (!form.itemId) return { problem: 'item' };
  if (!form.warehouseId) return { problem: 'warehouse' };
  const transfer = form.movementType === 'TRANSFER';
  if (transfer && (!form.toWarehouseId || form.toWarehouseId === form.warehouseId)) return { problem: 'toWarehouse' };
  if (!decimal(form.quantity) || (form.movementType !== 'COUNT' && Number(form.quantity) <= 0)) return { problem: 'quantity' };
  const cost = unitCostField(form);
  const costGiven = form.unitCost.trim() !== '';
  if ((cost === 'required' && !costGiven) || (costGiven && cost !== 'none' && !decimal(form.unitCost))) {
    return { problem: revaluesStock(form.movementType) ? 'realisableValue' : 'unitCost' };
  }
  return {
    body: {
      movementType: form.movementType,
      movementNumber: form.movementNumber.trim(),
      movementDate: form.movementDate,
      itemId: form.itemId,
      warehouseId: form.warehouseId,
      ...(transfer ? { toWarehouseId: form.toWarehouseId } : {}),
      ...(form.movementType === 'ADJUSTMENT' ? { direction: form.direction } : {}),
      // Decimal strings, exact (gap G-14); the form checked their shape.
      quantity: form.quantity.trim(),
      ...(cost !== 'none' && costGiven ? { unitCost: form.unitCost.trim() } : {}),
      ...(form.movementType === 'RECEIPT' && form.orderLineId ? { referenceType: 'purchase_order_line', referenceId: form.orderLineId } : {}),
      ...((form.movementType === 'ISSUE' || form.movementType === 'RETURN') && form.orderLineId ? { referenceType: form.movementType === 'RETURN' && form.soldOnInvoice ? 'ar_invoice_line' : 'sales_order_line', referenceId: form.orderLineId } : {}),
      ...(form.movementType === 'ISSUE' && !form.orderLineId
        ? (form.issueTo === INTERNAL_USE ? { referenceType: INTERNAL_USE } : { referenceType: 'customer', referenceId: form.issueTo }) : {}),
      ...(form.movementType === 'SUPPLIER_RETURN' ? { referenceType: 'goods_receipt', referenceId: form.orderLineId } : {}),
      idempotencyKey,
    },
  };
}

/** A purchase order line with goods still to come. */
export type OrderLineToReceive = {
  id: string; order_id: string; order_number: string; order_date: string; currency: string; supplier_name: string;
  line_number: number; item_id: string; item_code: string; item_name: string; warehouse_id: string | null;
  quantity: string; received_quantity: string; remaining: string; unit_price: string;
};

/** A sales order line with goods still to deliver. */
export type OrderLineToDeliver = {
  id: string; order_id: string; order_number: string; order_date: string; customer_name: string;
  line_number: number; item_id: string; item_code: string; item_name: string; warehouse_id: string | null;
  quantity: string; delivered_quantity: string; remaining: string;
};

/** A sales order line with goods delivered and not yet returned: what a customer return is recorded against. */
export type OrderLineToReturn = {
  id: string; order_id: string; order_number: string; order_date: string; customer_name: string;
  line_number: number; item_id: string; item_code: string; item_name: string; warehouse_id: string | null;
  delivered_quantity: string; returned_quantity: string; returnable: string;
  /** What the line is of: a sales order, or a customer invoice that sold from stock (its number and date are then the invoice's). */
  reference_type?: string;
};

export async function listLinesToReturn(token: string | null, entityId: string, fetcher: Fetch = fetch): Promise<OrderLineToReturn[]> {
  return (await read<{ lines: OrderLineToReturn[] }>(fetcher, `${base(entityId)}/sales-order-lines/to-return`, token, 'Unable to load the sales orders')).lines;
}

/** The return form filled from a delivered line: its item, its warehouse (if it names one) and all that can come back. */
export function returnOrderLine(form: MovementForm, line: OrderLineToReturn | null): MovementForm {
  if (!line) return { ...form, orderLineId: '' };
  return { ...form, orderLineId: line.id, soldOnInvoice: line.reference_type === 'ar_invoice_line', itemId: line.item_id, warehouseId: line.warehouse_id ?? form.warehouseId, quantity: plain(line.returnable) };
}

/** A goods receipt with goods that can still go back to the supplier, and the invoice (if any) holding it. */
export type ReturnableReceipt = {
  id: string; movement_number: string; movement_date: string; item_id: string; item_code: string; item_name: string;
  warehouse_id: string | null; unit_cost: string | null; returnable: string;
  supplier_name: string | null; invoice_number: string | null; invoice_status: string | null;
};

export async function listReturnableReceipts(token: string | null, entityId: string, fetcher: Fetch = fetch): Promise<ReturnableReceipt[]> {
  return (await read<{ receipts: ReturnableReceipt[] }>(fetcher, `${base(entityId)}/goods-receipts/returnable`, token, 'Unable to load the goods receipts')).receipts;
}

/** The supplier return form filled from a goods receipt: its item, the warehouse it came into and all that can still go back. */
export function returnToSupplier(form: MovementForm, receipt: ReturnableReceipt | null): MovementForm {
  if (!receipt) return { ...form, orderLineId: '' };
  return { ...form, orderLineId: receipt.id, itemId: receipt.item_id, warehouseId: receipt.warehouse_id ?? form.warehouseId, quantity: plain(receipt.returnable) };
}

export async function listLinesToDeliver(token: string | null, entityId: string, fetcher: Fetch = fetch): Promise<OrderLineToDeliver[]> {
  return (await read<{ lines: OrderLineToDeliver[] }>(fetcher, `${base(entityId)}/sales-order-lines/to-deliver`, token, 'Unable to load the sales orders')).lines;
}

/** The issue form filled from a sales order line: its item, its warehouse (if it names one) and what is still to deliver. */
export function deliverOrderLine(form: MovementForm, line: OrderLineToDeliver | null): MovementForm {
  if (!line) return { ...form, orderLineId: '' };
  return { ...form, orderLineId: line.id, itemId: line.item_id, warehouseId: line.warehouse_id ?? form.warehouseId, quantity: plain(line.remaining) };
}

export async function listLinesToReceive(token: string | null, entityId: string, fetcher: Fetch = fetch): Promise<OrderLineToReceive[]> {
  return (await read<{ lines: OrderLineToReceive[] }>(fetcher, `${base(entityId)}/purchase-order-lines/to-receive`, token, 'Unable to load the purchase orders')).lines;
}

/** A stored decimal as typed text: '5.000000' -> '5', '2.5000' -> '2.5'. */
const plain = (value: string) => (value.includes('.') ? value.replace(/0+$/, '').replace(/\.$/, '') : value);

/**
 * The receipt form filled from an order line: its item, its warehouse (if it
 * names one), what is still to come and, when the order is in the company's
 * currency, its price as the cost. An order in another currency leaves the cost
 * for the user to give in the company's currency: no rate is chosen for them.
 */
export function receiveOrderLine(form: MovementForm, line: OrderLineToReceive | null, baseCurrency: string): MovementForm {
  if (!line) return { ...form, orderLineId: '' };
  return {
    ...form,
    orderLineId: line.id,
    itemId: line.item_id,
    warehouseId: line.warehouse_id ?? form.warehouseId,
    quantity: plain(line.remaining),
    unitCost: line.currency === baseCurrency ? plain(line.unit_price) : '',
  };
}

export async function recordMovement(token: string | null, entityId: string, body: Record<string, unknown>, fetcher: Fetch = fetch): Promise<Movement> {
  return send(fetcher, `${base(entityId)}/inventory-movements`, 'POST', token, body, 'Unable to record the movement');
}

/** Items stock can move for: active stock items costed by weighted average. */
export function movableItems(items: Item[]): Item[] {
  return items.filter((i) => i.is_active && i.item_type === 'STOCK' && i.valuation_method === 'WEIGHTED_AVERAGE');
}

// ---------- Stock valuation (GET /entities/:entityId/stock-valuation) ----------

type ValueFigures = { openingValue: string; inValue: string; outValue: string; closingValue: string };
export type StockValuationItem = ValueFigures & {
  itemId: string; code: string; name: string; nameAr: string | null; averageCost: string | null;
  openingQuantity: string; inQuantity: string; outQuantity: string; closingQuantity: string;
};
export type StockValuationAccount = ValueFigures & { accountId: string | null; code: string | null; name: string | null; items: StockValuationItem[] };
export type StockValuation = { fromDate: string; toDate: string; currency: string; accounts: StockValuationAccount[]; totals: ValueFigures };

/** A quantity with thousands separators and only the decimals it has (up to six): 1,250 or 2.5. */
export function quantityText(quantity: string): string {
  const fraction = /\.(\d*?)0*$/.exec(quantity.trim())?.[1] ?? '';
  return formatAmount(quantity, Math.min(fraction.length, 6));
}

export async function loadStockValuation(token: string | null, entityId: string, fromDate: string, toDate: string, fetcher: Fetch = fetch): Promise<StockValuation> {
  const q = new globalThis.URLSearchParams({ fromDate, toDate });
  return read<StockValuation>(fetcher, `${base(entityId)}/stock-valuation?${q.toString()}`, token, 'Unable to load the stock valuation');
}

// ---------- Slow-moving stock (GET /entities/:entityId/slow-moving-stock) ----------

export type SlowStockLine = {
  warehouseId: string; warehouseCode: string; warehouseName: string; warehouseNameAr: string | null;
  itemId: string; code: string; name: string; nameAr: string | null;
  quantity: string; value: string; averageCost: string; writtenDown: string;
  lastOut: string | null; firstIn: string | null; idleDays: number;
};
export type SlowStock = { asOfDate: string; days: number; currency: string; lines: SlowStockLine[]; totalValue: string; totalWrittenDown: string };

/** Stock on hand that has not gone out of its warehouse for at least `days` days before `asOfDate`. */
export async function loadSlowStock(token: string | null, entityId: string, asOfDate: string, days: number, fetcher: Fetch = fetch): Promise<SlowStock> {
  const q = new globalThis.URLSearchParams({ asOfDate, days: String(days) });
  return read<SlowStock>(fetcher, `${base(entityId)}/slow-moving-stock?${q.toString()}`, token, 'Unable to load the slow-moving stock');
}

/** Slow-moving stock as a spreadsheet: a row per item and warehouse, then a total row. `head` gives the column names. */
export function slowStockCsv(s: SlowStock, head: string[], itemName: (l: SlowStockLine) => string, totalLabel: string): string {
  const cell = csvField;
  const rows: string[][] = [head];
  for (const l of s.lines) {
    rows.push([l.warehouseCode, l.code, itemName(l), l.quantity, l.averageCost, l.value, l.writtenDown, l.lastOut ?? '', l.firstIn ?? '', String(l.idleDays)]);
  }
  rows.push(['', '', totalLabel, '', '', s.totalValue, s.totalWrittenDown, '', '', '']);
  return rows.map((r) => r.map(cell).join(',')).join('\r\n');
}

/** The valuation as a spreadsheet: a row per item, its account first, then a total row. `head` gives the column names. */
export function stockValuationCsv(v: StockValuation, head: string[], itemName: (i: StockValuationItem) => string, totalLabel: string): string {
  const cell = csvField;
  const rows: string[][] = [head];
  for (const a of v.accounts) {
    for (const i of a.items) {
      rows.push([a.code ?? '', i.code, itemName(i), i.openingQuantity, i.openingValue, i.inQuantity, i.inValue, i.outQuantity, i.outValue, i.closingQuantity, i.closingValue, i.averageCost ?? '']);
    }
  }
  rows.push(['', '', totalLabel, '', v.totals.openingValue, '', v.totals.inValue, '', v.totals.outValue, '', v.totals.closingValue, '']);
  return rows.map((r) => r.map(cell).join(',')).join('\r\n');
}
