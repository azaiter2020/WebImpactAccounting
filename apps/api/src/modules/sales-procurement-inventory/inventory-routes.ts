import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { decimal } from '../../utils/decimal.js';
import { Money } from '@impact-erp/domain';
import { requirePermission } from '../../middleware/auth.js';
import { requireEntityContext } from '../../middleware/tenant-context.js';
import { parseRequest, isoDate } from '../../utils/request-validation.js';
import { lockIdempotencyKey, withIdempotencyLock } from '../../services/idempotency.js';
import { Refusal, createPostedJournal, type PostingLine } from '../ar-ap-cash/document-posting.js';
import { takeSeriesNumber } from '../ar-ap-cash/document-series.js';
import { QUANTITY_SCALE, movementUnitCost, reconcileInventory, valueMovement, type MovementInput } from './inventory-valuation.js';
import { refusal, type Refusal as Refused } from '../../utils/refusal.js';
import { foreignRecordProblem } from '../../services/company-records.js';
import { InventoryRefused, IssueCustomersOut, ItemAccountsOut, MovementListOut, MovementOut, MovementSavedOut } from './inventory-schemas.js';
import { InventoryAccountsOut, InventoryReconciliationOut, InventoryStockOut } from './inventory-schemas.js';
import { personNameSql } from '../../utils/person-name.js';
import { businessToday } from '../../utils/business-day.js';
import { SEES_COST } from '../../services/field-access.js';

/**
 * Stock movements at moving weighted average cost, the accounts they post to,
 * and the inventory reconciliation to the ledger (migration 20261212120000).
 *
 *   receipt          Dr inventory    Cr goods received not invoiced (GRNI)
 *   issue            Dr cost of sales Cr inventory
 *   customer return  Dr inventory    Cr cost of sales, at what the goods went out at
 *   supplier return  Dr GRNI (the receipt's cost) Cr inventory, any difference to price variance
 *   adjustment/count Dr inventory    Cr stock adjustment (or the reverse)
 *   write-down       Dr cost of sales Cr inventory: stock to its net realisable value (IAS 2), no quantity
 *   write-down reversal  Dr inventory Cr cost of sales: value come back, at most the write-down still standing
 *   transfer         no journal: the value moves between warehouses at the average
 */

const dateSchema = isoDate;

const MovementSchema = z.object({
  /** Empty (POST only): the next number of the stock movement series (an error without one). */
  movementNumber: z.string().trim().max(100).default(''),
  movementDate: dateSchema,
  movementType: z.enum(['RECEIPT', 'ISSUE', 'TRANSFER', 'ADJUSTMENT', 'COUNT', 'RETURN', 'SUPPLIER_RETURN', 'WRITE_DOWN', 'WRITE_DOWN_REVERSAL']),
  warehouseId: z.string().uuid(),
  toWarehouseId: z.string().uuid().optional(),
  itemId: z.string().uuid(),
  /** A count: the quantity counted (zero allowed). Otherwise the quantity moved. */
  quantity: decimal('nonnegative'),
  /**
   * A receipt's cost; for an increase (adjustment or count), optional: the average otherwise.
   * A write-down: the net realisable value of each unit (and quantity is all on hand).
   */
  unitCost: decimal('nonnegative').optional(),
  direction: z.enum(['INCREASE', 'DECREASE']).optional(),
  /**
   * A receipt may name the purchase order line it receives, an issue the sales
   * order line it delivers: that line's received or delivered quantity goes up by it.
   * A return must name the sales order line the goods were delivered on, or the line of the customer invoice that
   * took them out of stock (ar_invoice_line), a supplier return the goods receipt
   * (a RECEIPT movement) they came in on.
   * An issue always says who the goods go to, so a sales hold cannot be passed by leaving the order out: the sales
   * order line, the customer (goods given with no order), or internal_use (no customer, and no id to give).
   */
  referenceType: z.enum(['purchase_order_line', 'sales_order_line', 'ar_invoice_line', 'goods_receipt', 'customer', 'internal_use']).optional(),
  referenceId: z.string().uuid().optional(),
  idempotencyKey: z.string().min(1).max(255),
}).superRefine((m, ctx) => {
  if (Boolean(m.referenceType && m.referenceType !== 'internal_use') !== Boolean(m.referenceId)) {
    ctx.addIssue({ code: 'custom', path: ['referenceId'], message: 'Give both the reference type and its id, or neither' });
  }
  if (m.movementType === 'ISSUE' && !m.referenceType) {
    ctx.addIssue({ code: 'custom', path: ['referenceType'], message: 'An issue names who the goods go to: a sales order line, a customer, or internal use' });
  }
  if ((m.referenceType === 'customer' || m.referenceType === 'internal_use') && m.movementType !== 'ISSUE') {
    ctx.addIssue({ code: 'custom', path: ['referenceType'], message: 'Only an issue can name a customer or internal use' });
  }
  if (m.referenceType === 'purchase_order_line' && m.movementType !== 'RECEIPT') {
    ctx.addIssue({ code: 'custom', path: ['referenceType'], message: 'Only a receipt can name a purchase order line' });
  }
  if (m.referenceType === 'sales_order_line' && m.movementType !== 'ISSUE' && m.movementType !== 'RETURN') {
    ctx.addIssue({ code: 'custom', path: ['referenceType'], message: 'Only an issue or a return can name a sales order line' });
  }
  if ((m.referenceType === 'goods_receipt') !== (m.movementType === 'SUPPLIER_RETURN')) {
    ctx.addIssue({ code: 'custom', path: ['referenceType'], message: 'A supplier return names the goods receipt the goods came in on' });
  }
  if (m.referenceType === 'ar_invoice_line' && m.movementType !== 'RETURN') {
    ctx.addIssue({ code: 'custom', path: ['referenceType'], message: 'Only a return can name a customer invoice line' });
  }
  if (m.movementType === 'RETURN' && m.referenceType !== 'sales_order_line' && m.referenceType !== 'ar_invoice_line') {
    ctx.addIssue({ code: 'custom', path: ['referenceType'], message: 'A return names the sales order or invoice line the goods went out on' });
  }
  if (m.movementType !== 'COUNT' && !Money.isPositive(m.quantity)) ctx.addIssue({ code: 'custom', path: ['quantity'], message: 'The quantity must be more than zero' });
  if ((m.movementType === 'WRITE_DOWN' || m.movementType === 'WRITE_DOWN_REVERSAL') && m.unitCost === undefined) ctx.addIssue({ code: 'custom', path: ['unitCost'], message: 'A write-down needs the net realisable value of each unit' });
  if (m.movementType === 'RECEIPT' && m.unitCost === undefined) ctx.addIssue({ code: 'custom', path: ['unitCost'], message: 'A receipt needs its unit cost' });
  if (m.movementType === 'ADJUSTMENT' && !m.direction) ctx.addIssue({ code: 'custom', path: ['direction'], message: 'Say whether the adjustment is an INCREASE or a DECREASE' });
  if (m.movementType === 'TRANSFER' && (!m.toWarehouseId || m.toWarehouseId === m.warehouseId)) {
    ctx.addIssue({ code: 'custom', path: ['toWarehouseId'], message: 'A transfer needs another warehouse to go to' });
  }
});

const AccountsSchema = z.object({
  grniAccountId: z.string().uuid(),
  adjustmentAccountId: z.string().uuid(),
  /** Purchase price variance: where a matched supplier invoice's price difference goes (an expense account). */
  priceVarianceAccountId: z.string().uuid().nullable().optional(),
});

export type Movement = z.infer<typeof MovementSchema>;
/** What the application records itself: also the stock an invoice being posted moves (ar-ap-cash/invoice-stock.ts), a receipt then at an exact `value`. */
export type RecordedMovement = Omit<Movement, 'referenceType'> & { referenceType?: Movement['referenceType'] | 'ap_invoice_line'; value?: string };
export type EntityRequest = FastifyRequest<{ Params: { entityId: string } }>;
type Queryable = { query: (text: string, params?: unknown[]) => Promise<{ rows: unknown[] }> };

async function readInventoryAccounts(pg: Queryable, entityId: string) {
  const row = (await pg.query('SELECT * FROM inventory_accounts WHERE legal_entity_id = $1', [entityId])).rows[0] as
    { grni_account_id: string; adjustment_account_id: string; price_variance_account_id: string | null; updated_by: string; updated_at: string } | undefined;
  if (!row) return null;
  return {
    grniAccountId: row.grni_account_id,
    adjustmentAccountId: row.adjustment_account_id,
    priceVarianceAccountId: row.price_variance_account_id,
    updatedBy: row.updated_by,
    updatedAt: new Date(row.updated_at).toISOString(),
  };
}

function valuationInput(body: RecordedMovement, returnValue: string | null): MovementInput {
  switch (body.movementType) {
    case 'SUPPLIER_RETURN': return { kind: 'SUPPLIER_RETURN', quantity: body.quantity, value: returnValue! };
    case 'RETURN': return { kind: 'RETURN', quantity: body.quantity, value: returnValue! };
    case 'RECEIPT': return body.value !== undefined ? { kind: 'RECEIPT_VALUE', quantity: body.quantity, value: body.value } : { kind: 'RECEIPT', quantity: body.quantity, unitCost: body.unitCost! };
    case 'ISSUE': return { kind: 'ISSUE', quantity: body.quantity };
    case 'TRANSFER': return { kind: 'TRANSFER', quantity: body.quantity };
    case 'ADJUSTMENT': return { kind: 'ADJUSTMENT', direction: body.direction!, quantity: body.quantity, unitCost: body.unitCost };
    case 'COUNT': return { kind: 'COUNT', counted: body.quantity, unitCost: body.unitCost };
    case 'WRITE_DOWN':
    case 'WRITE_DOWN_REVERSAL': return { kind: body.movementType, quantity: body.quantity, unitValue: body.unitCost! };
  }
}

/** Each account an item names, the account type it must be. */
const ITEM_ACCOUNTS = [
  { field: 'inventoryAccountId', key: 'inventory', label: 'inventory', types: ['ASSET'], kind: 'an asset account', needed: 'asset' },
  { field: 'cogsAccountId', key: 'cogs', label: 'cost of sales', types: ['EXPENSE'], kind: 'an expense account', needed: 'expense' },
  { field: 'salesAccountId', key: 'sales', label: 'sales', types: ['REVENUE'], kind: 'a revenue account', needed: 'revenue' },
  { field: 'salesTaxAccountId', key: 'sales_tax', label: 'sales tax', types: ['LIABILITY', 'ASSET'], kind: 'a liability or asset account', needed: 'liability_or_asset' },
  { field: 'purchaseAccountId', key: 'purchase', label: 'purchases', types: ['EXPENSE', 'ASSET'], kind: 'an expense or asset account', needed: 'expense_or_asset' },
  { field: 'purchaseTaxAccountId', key: 'purchase_tax', label: 'purchase tax', types: ['LIABILITY', 'ASSET'], kind: 'a liability or asset account', needed: 'liability_or_asset' },
] as const;
/** The tax codes it names: ones an invoice line can take. */
const ITEM_TAX_CODES = ['salesTaxCodeId', 'purchaseTaxCodeId'] as const;

export type ItemAccounts = Partial<Record<(typeof ITEM_ACCOUNTS)[number]['field'] | (typeof ITEM_TAX_CODES)[number], string | null | undefined>>;

async function itemTaxCodesProblem(pg: Queryable, entityId: string, accounts: ItemAccounts): Promise<Refused | null> {
  const ids = ITEM_TAX_CODES.map((field) => accounts[field]).filter((id): id is string => Boolean(id));
  if (ids.length === 0) return null;
  const foreign = await foreignRecordProblem(pg, entityId, ids.map((id) => ['taxCode', id]));
  if (foreign) return foreign;
  const rows = (await pg.query('SELECT code, type, is_active FROM tax_code WHERE id = ANY($1::uuid[])', [ids])).rows as Array<{ code: string; type: string; is_active: boolean }>;
  for (const row of rows) {
    if (!row.is_active) return refusal('tax_code_inactive', `Tax code ${row.code} is inactive`, { code: row.code });
    if (row.type !== 'VAT' && row.type !== 'CUSTOM') {
      return refusal('tax_code_not_for_invoices', `Tax code ${row.code} is not added to invoices: choose a VAT or custom code`, { code: row.code });
    }
  }
  return null;
}

/**
 * The problem with the first account an item (or the company's default accounts) names that is not
 * an active account of the company, of the right type, or with a tax code it names; null when there is none.
 */
export async function itemAccountsProblem(pg: Queryable, entityId: string, accounts: ItemAccounts): Promise<Refused | null> {
  const ids = ITEM_ACCOUNTS.map((a) => accounts[a.field]).filter((id): id is string => Boolean(id));
  if (ids.length === 0) return itemTaxCodesProblem(pg, entityId, accounts);
  const rows = (await pg.query(
    `SELECT a.id, a.code, a.account_type, a.is_active FROM account a JOIN chart_of_accounts c ON c.id = a.chart_of_accounts_id
     WHERE c.legal_entity_id = $1 AND a.id = ANY($2::uuid[])`,
    [entityId, ids]
  )).rows as Array<{ id: string; code: string; account_type: string; is_active: boolean }>;
  for (const check of ITEM_ACCOUNTS) {
    const id = accounts[check.field];
    if (!id) continue;
    const account = rows.find((r) => r.id === id);
    if (!account) return refusal('setup_account_other', `The ${check.label} account is not an account of this company`, { setupAccount: check.key });
    if (!account.is_active) {
      return refusal('setup_account_inactive', `The ${check.label} account ${account.code} is not active`, { setupAccount: check.key, account: account.code });
    }
    if (!(check.types as readonly string[]).includes(account.account_type)) {
      return refusal('setup_account_type', `The ${check.label} account ${account.code} must be ${check.kind}`,
        { setupAccount: check.key, account: account.code, needed: check.needed });
    }
  }
  return itemTaxCodesProblem(pg, entityId, accounts);
}

const ItemAccountsSchema = z.object({
  inventoryAccountId: z.string().uuid().nullable().optional(),
  cogsAccountId: z.string().uuid().nullable().optional(),
  salesAccountId: z.string().uuid().nullable().optional(),
  /** Its own in place of the company's (default-accounts.ts); null: the company's. */
  salesTaxAccountId: z.string().uuid().nullable().optional(),
  salesTaxCodeId: z.string().uuid().nullable().optional(),
  purchaseAccountId: z.string().uuid().nullable().optional(),
  purchaseTaxAccountId: z.string().uuid().nullable().optional(),
  purchaseTaxCodeId: z.string().uuid().nullable().optional(),
});

const MovementListQuery = z.object({
  itemId: z.string().uuid().optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});

/** A warehouse's stock of an item, locked to the end of the transaction (none yet: zero). */
export async function lockStock(pg: Queryable, warehouseId: string, itemId: string) {
    const row = (await pg.query(
      `SELECT id, on_hand_quantity::text AS quantity, stock_value::text AS value, written_down::text AS written_down FROM inventory_stock
       WHERE warehouse_id = $1 AND item_id = $2 AND location_id IS NULL FOR UPDATE`,
      [warehouseId, itemId]
    )).rows[0] as { id: string; quantity: string; value: string; written_down: string } | undefined;
    return row
      ? { id: row.id, quantity: row.quantity, value: row.value, writtenDown: row.written_down }
      : { id: null as string | null, quantity: '0', value: '0', writtenDown: '0' };
}

/**
 * Applies a change to a warehouse's stock of an item (locked with lockStock), keeping its average, and returns
 * what it did to the write-down standing: `writtenDownChange` when given (a write-down, its reversal, a transfer
 * arriving with its share); otherwise stock going out takes its share of it (all when nothing is left).
 */
export async function changeStockOf(
    pg: { query: (text: string, params?: unknown[]) => Promise<unknown> }, place: { tenantId: string; entityId: string },
    stock: { id: string | null; quantity: string; value: string; writtenDown?: string }, warehouseId: string, itemId: string,
    quantityChange: string, valueChange: string, writtenDownChange?: string
  ): Promise<string> {
    const quantity = Money.toString(Money.add(stock.quantity, quantityChange), QUANTITY_SCALE);
    const value = Money.toString(Money.add(stock.value, valueChange));
    const average = Money.isPositive(quantity) ? Money.toString(Money.div(value, quantity)) : '0';
    const standing = Money.of(stock.writtenDown ?? '0');
    let change = writtenDownChange !== undefined ? Money.of(writtenDownChange) : Money.of(0);
    if (writtenDownChange === undefined && Money.isNegative(quantityChange) && Money.isPositive(standing)) {
      change = Money.isPositive(quantity) ? Money.neg(Money.round(Money.div(Money.mul(standing, Money.neg(quantityChange)), stock.quantity))) : Money.neg(standing);
    }
    const writtenDown = Money.toString(Money.add(standing, change));
    if (stock.id) {
      await pg.query(
        `UPDATE inventory_stock SET on_hand_quantity = $1, stock_value = $2, weighted_average_cost = $3, written_down = $4, updated_at = NOW() WHERE id = $5`,
        [quantity, value, average, writtenDown, stock.id]
      );
    } else {
      await pg.query(
        `INSERT INTO inventory_stock (tenant_id, legal_entity_id, warehouse_id, item_id, on_hand_quantity, stock_value, weighted_average_cost, written_down)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
        [place.tenantId, place.entityId, warehouseId, itemId, quantity, value, average, writtenDown]
      );
    }
    return Money.toString(change);
}

function refuseWhenHeld(customer: { name: string; sales_hold: boolean; sales_hold_reason: string | null }) {
  if (!customer.sales_hold) return;
  throw new Refusal(409, refusal('customer_sales_hold', `${customer.name} is on sales hold: ${customer.sales_hold_reason}`,
    { name: customer.name, reason: customer.sales_hold_reason ?? '' }));
}

/**
 * The value of goods coming back from an invoice line that took them out of stock: no more than went out on it
 * and is not yet back, pro rata to what they went out at (the last unit back takes what is left).
 */
async function invoiceReturnValue(pg: FastifyInstance['pg'], entityId: string, body: RecordedMovement): Promise<string> {
  await pg.query('SELECT l.id FROM ar_invoice_line l JOIN ar_invoice i ON i.id = l.invoice_id WHERE l.id = $1 AND i.legal_entity_id = $2 FOR UPDATE OF l', [body.referenceId, entityId]);
  const line = (await pg.query(
    `SELECT l.line_number, l.item_id, i.invoice_number, COALESCE(SUM(-m.quantity_change), 0) AS out_quantity, COALESCE(SUM(-m.value_change), 0) AS out_value
       FROM ar_invoice_line l JOIN ar_invoice i ON i.id = l.invoice_id
       LEFT JOIN inventory_movement m ON m.reference_type = 'ar_invoice_line' AND m.reference_id = l.id AND m.status = 'POSTED'
      WHERE l.id = $1 AND i.legal_entity_id = $2
      GROUP BY l.id, i.id`,
    [body.referenceId, entityId]
  )).rows[0];
  if (!line) throw new Refusal(404, refusal('invoice_line_not_found', 'Invoice line not found'));
  const where = { invoice: line.invoice_number, line: line.line_number };
  if (line.item_id !== body.itemId) {
    throw new Refusal(400, refusal('return_invoice_other_item', `Invoice ${line.invoice_number} line ${line.line_number} is for another item`, where));
  }
  if (Money.gt(body.quantity, line.out_quantity)) {
    const left = Money.toString(line.out_quantity, QUANTITY_SCALE).replace(/\.?0+$/, '');
    throw new Refusal(409, refusal('return_exceeds_invoiced', `Invoice ${line.invoice_number} line ${line.line_number} has ${left} sold from stock and not returned`, { ...where, remaining: left }));
  }
  return Money.eq(body.quantity, line.out_quantity)
    ? Money.toString(line.out_value)
    : Money.toString(Money.round(Money.div(Money.mul(line.out_value, body.quantity), line.out_quantity)));
}

/**
 * Records one movement: checks, stock, the movement row and its journal. Call it inside a
 * transaction (fastify.pg.transaction): it writes several rows that stand or fall together.
 */
export async function recordMovementIn(fastify: FastifyInstance, request: EntityRequest, body: RecordedMovement) {
  const lockStockHere = (warehouseId: string, itemId: string) => lockStock(fastify.pg, warehouseId, itemId);
  const changeStock = (request: EntityRequest, stock: { id: string | null; quantity: string; value: string; writtenDown?: string }, warehouseId: string, itemId: string,
    quantityChange: string, valueChange: string, writtenDownChange?: string) =>
    changeStockOf(fastify.pg, { tenantId: request.tenantContext!.tenantId, entityId: request.params.entityId }, stock, warehouseId, itemId,
      quantityChange, valueChange, writtenDownChange);

  const entityId = request.params.entityId;
  const { tenantId, userId } = request.tenantContext!;
  // One movement of an item at a time: the average depends on the order.
  await lockIdempotencyKey(fastify.pg, 'inventory-item', entityId, body.itemId);

  const item = (await fastify.pg.query(
    `SELECT id, code, item_type, valuation_method, is_active, inventory_account_id, cogs_account_id
     FROM item WHERE id = $1 AND legal_entity_id = $2`,
    [body.itemId, entityId]
  )).rows[0];
  if (!item) throw new Refusal(404, refusal('item_not_found', 'Item not found'));
  if (!item.is_active) throw new Refusal(400, refusal('item_inactive', `Item ${item.code} is not active`, { item: item.code }));
  if (item.item_type !== 'STOCK') throw new Refusal(400, refusal('item_not_stock', `Item ${item.code} is not a stock item: it has no stock to move`, { item: item.code }));
  if (item.valuation_method !== 'WEIGHTED_AVERAGE') {
    throw new Refusal(422, {
      ...refusal('item_valuation_unsupported', `Item ${item.code} is costed by ${item.valuation_method}: only weighted average costing is available so far`,
        { item: item.code, method: item.valuation_method }),
      unsupportedValuationMethod: item.valuation_method,
    });
  }

  const warehouseIds = [body.warehouseId, ...(body.movementType === 'TRANSFER' ? [body.toWarehouseId!] : [])];
  const warehouses = (await fastify.pg.query(
    'SELECT id, code, is_active FROM warehouse WHERE legal_entity_id = $1 AND id = ANY($2::uuid[])',
    [entityId, warehouseIds]
  )).rows as Array<{ id: string; code: string; is_active: boolean }>;
  for (const id of warehouseIds) {
    const warehouse = warehouses.find((w) => w.id === id);
    if (!warehouse) throw new Refusal(404, refusal('warehouse_not_found', 'Warehouse not found'));
    if (!warehouse.is_active) throw new Refusal(400, refusal('warehouse_inactive', `Warehouse ${warehouse.code} is not active`, { warehouse: warehouse.code }));
  }

  // A receipt against a purchase order line: the company's line, for this item, with that much still to come.
  if (body.referenceType === 'purchase_order_line') {
    const line = (await fastify.pg.query(
      `SELECT l.line_number, l.item_id, l.quantity::text AS quantity, l.received_quantity::text AS received, o.order_number, o.status
         FROM purchase_order_line l JOIN purchase_order o ON o.id = l.order_id
        WHERE l.id = $1 AND o.legal_entity_id = $2
        FOR UPDATE OF l, o`,
      [body.referenceId, entityId]
    )).rows[0];
    if (!line) throw new Refusal(404, refusal('order_line_not_found', 'Purchase order line not found'));
    const where = { order: line.order_number, line: line.line_number };
    if (line.status !== 'DRAFT') {
      throw new Refusal(409, refusal('order_not_open', `Order ${line.order_number} is ${String(line.status).toLowerCase()}: nothing more is received on it`,
        { number: line.order_number, status: line.status }));
    }
    if (line.item_id !== body.itemId) {
      throw new Refusal(400, refusal('order_line_other_item', `Order ${line.order_number} line ${line.line_number} is for another item`, where));
    }
    const remaining = Money.sub(line.quantity, line.received);
    if (Money.gt(body.quantity, remaining)) {
      const left = Money.toString(remaining, QUANTITY_SCALE).replace(/\.?0+$/, '');
      throw new Refusal(409, refusal('order_line_over_received',
        `Order ${line.order_number} line ${line.line_number} has ${left} left to receive`, { ...where, remaining: left }));
    }
  }

  // A return: the company's line, for this item, no more than delivered on it and not yet back, valued as
  // it went out: the line's deliveries less its returns, pro rata (the last unit back takes what is left).
  let returnValue: string | null = null;
  if (body.movementType === 'RETURN' && body.referenceType === 'ar_invoice_line') {
    returnValue = await invoiceReturnValue(fastify.pg, entityId, body);
  } else if (body.movementType === 'RETURN') {
    await fastify.pg.query(
      'SELECT l.id FROM sales_order_line l JOIN sales_order o ON o.id = l.order_id WHERE l.id = $1 AND o.legal_entity_id = $2 FOR UPDATE OF l',
      [body.referenceId, entityId]
    );
    const line = (await fastify.pg.query(
      `SELECT l.line_number, l.item_id, o.order_number,
              COALESCE(SUM(m.quantity) FILTER (WHERE m.movement_type = 'ISSUE'), 0)
                - COALESCE(SUM(m.quantity) FILTER (WHERE m.movement_type = 'RETURN'), 0) AS out_quantity,
              COALESCE(SUM(-m.value_change) FILTER (WHERE m.movement_type = 'ISSUE'), 0)
                - COALESCE(SUM(m.value_change) FILTER (WHERE m.movement_type = 'RETURN'), 0) AS out_value
         FROM sales_order_line l JOIN sales_order o ON o.id = l.order_id
         LEFT JOIN inventory_movement m ON m.reference_type = 'sales_order_line' AND m.reference_id = l.id AND m.status = 'POSTED'
        WHERE l.id = $1 AND o.legal_entity_id = $2
        GROUP BY l.id, o.id`,
      [body.referenceId, entityId]
    )).rows[0];
    if (!line) throw new Refusal(404, refusal('order_line_not_found', 'Sales order line not found'));
    const where = { order: line.order_number, line: line.line_number };
    if (line.item_id !== body.itemId) {
      throw new Refusal(400, refusal('order_line_other_item', `Order ${line.order_number} line ${line.line_number} is for another item`, where));
    }
    if (Money.gt(body.quantity, line.out_quantity)) {
      const left = Money.toString(line.out_quantity, QUANTITY_SCALE).replace(/\.?0+$/, '');
      throw new Refusal(409, refusal('return_exceeds_delivered',
        `Order ${line.order_number} line ${line.line_number} has ${left} delivered and not returned`, { ...where, remaining: left }));
    }
    returnValue = Money.eq(body.quantity, line.out_quantity)
      ? Money.toString(line.out_value)
      : Money.toString(Money.round(Money.div(Money.mul(line.out_value, body.quantity), line.out_quantity)));
  }

  // A supplier return: one of the company's goods receipts, for this item, no more than received on it and not yet
  // sent back, at its cost (the last of it takes what is left of its value). While a draft invoice holds the receipt
  // nothing goes back on it; once a posted invoice matched it, the return waits on GRNI for the supplier's credit.
  let afterInvoiceId: string | null = null;
  if (body.movementType === 'SUPPLIER_RETURN') {
    await lockIdempotencyKey(fastify.pg, 'goods-receipt-match', entityId, body.referenceId!);
    const receipt = (await fastify.pg.query(
      `SELECT m.id, m.movement_number, m.movement_type, m.item_id, m.movement_date::text AS movement_date,
              m.quantity - COALESCE(SUM(r.quantity), 0) AS left_quantity, m.value_change - COALESCE(SUM(r.receipt_value), 0) AS left_value
         FROM inventory_movement m
         LEFT JOIN inventory_movement r ON r.reference_type = 'goods_receipt' AND r.reference_id = m.id AND r.movement_type = 'SUPPLIER_RETURN'
        WHERE m.id = $1 AND m.legal_entity_id = $2
        GROUP BY m.id`,
      [body.referenceId, entityId]
    )).rows[0];
    if (!receipt || receipt.movement_type !== 'RECEIPT') throw new Refusal(404, refusal('goods_receipt_not_found', 'Goods receipt not found'));
    if (receipt.item_id !== body.itemId) {
      throw new Refusal(400, refusal('goods_receipt_other_item', `Goods receipt ${receipt.movement_number} is for another item`, { movement: receipt.movement_number }));
    }
    if (body.movementDate < receipt.movement_date) {
      throw new Refusal(400, refusal('return_before_receipt', `Goods receipt ${receipt.movement_number} is dated ${receipt.movement_date}`,
        { movement: receipt.movement_number, date: receipt.movement_date }));
    }
    if (Money.gt(body.quantity, receipt.left_quantity)) {
      const left = Money.toString(receipt.left_quantity, QUANTITY_SCALE).replace(/\.?0+$/, '');
      throw new Refusal(409, refusal('return_exceeds_received', `Goods receipt ${receipt.movement_number} has ${left} not yet sent back`,
        { movement: receipt.movement_number, remaining: left }));
    }
    const invoice = (await fastify.pg.query(
      `SELECT i.id, i.invoice_number, i.status FROM ap_invoice_line l JOIN ap_invoice i ON i.id = l.invoice_id WHERE l.goods_receipt_id = $1 LIMIT 1`,
      [body.referenceId]
    )).rows[0];
    if (invoice && !['POSTED', 'PAID'].includes(invoice.status)) {
      throw new Refusal(409, refusal('goods_receipt_on_draft_invoice',
        `Goods receipt ${receipt.movement_number} is on invoice ${invoice.invoice_number}, not yet posted: post or change that invoice first`,
        { movement: receipt.movement_number, invoice: invoice.invoice_number }));
    }
    afterInvoiceId = invoice?.id ?? null;
    returnValue = Money.eq(body.quantity, receipt.left_quantity)
      ? Money.toString(receipt.left_value)
      : Money.toString(Money.round(Money.div(Money.mul(receipt.left_value, body.quantity), receipt.left_quantity)));
  }

  // An issue delivering a sales order line: the company's line, for this item, with that much still to deliver.
  if (body.referenceType === 'sales_order_line' && body.movementType === 'ISSUE') {
    const line = (await fastify.pg.query(
      `SELECT l.line_number, l.item_id, l.quantity::text AS quantity, l.delivered_quantity::text AS delivered, o.order_number, o.status, o.customer_id
         FROM sales_order_line l JOIN sales_order o ON o.id = l.order_id
        WHERE l.id = $1 AND o.legal_entity_id = $2
        FOR UPDATE OF l, o`,
      [body.referenceId, entityId]
    )).rows[0];
    if (!line) throw new Refusal(404, refusal('order_line_not_found', 'Sales order line not found'));
    const where = { order: line.order_number, line: line.line_number };
    if (line.status !== 'DRAFT') {
      throw new Refusal(409, refusal('order_not_open', `Order ${line.order_number} is ${String(line.status).toLowerCase()}: nothing more is delivered on it`,
        { number: line.order_number, status: line.status }));
    }
    // Nothing leaves for a customer on sales hold: it could not be invoiced either. What they send back is still taken.
    refuseWhenHeld((await fastify.pg.query('SELECT name, sales_hold, sales_hold_reason FROM customer WHERE id = $1 FOR UPDATE', [line.customer_id])).rows[0]);
    if (line.item_id !== body.itemId) {
      throw new Refusal(400, refusal('order_line_other_item', `Order ${line.order_number} line ${line.line_number} is for another item`, where));
    }
    const remaining = Money.sub(line.quantity, line.delivered);
    if (Money.gt(body.quantity, remaining)) {
      const left = Money.toString(remaining, QUANTITY_SCALE).replace(/\.?0+$/, '');
      throw new Refusal(409, refusal('order_line_over_delivered',
        `Order ${line.order_number} line ${line.line_number} has ${left} left to deliver`, { ...where, remaining: left }));
    }
  }

  // An issue to a customer with no order: the company's customer, active, and not on sales hold either.
  if (body.referenceType === 'customer') {
    const customer = (await fastify.pg.query(
      'SELECT name, is_active, sales_hold, sales_hold_reason FROM customer WHERE id = $1 AND legal_entity_id = $2 FOR UPDATE',
      [body.referenceId, entityId]
    )).rows[0];
    if (!customer) throw new Refusal(404, refusal('customer_not_found', 'Customer not found'));
    if (!customer.is_active) throw new Refusal(400, refusal('party_inactive', `${customer.name} is inactive`, { name: customer.name }));
    refuseWhenHeld(customer);
  }

  // A transfer posts no journal, so the period is checked here for every movement alike.
  const period = (await fastify.pg.query(
    `SELECT p.state FROM period p JOIN fiscal_calendar f ON f.id = p.fiscal_calendar_id
     WHERE f.legal_entity_id = $1 AND p.start_date <= $2::date AND p.end_date >= $2::date
     ORDER BY p.start_date DESC LIMIT 1`,
    [entityId, body.movementDate]
  )).rows[0];
  if (!period) throw new Refusal(422, refusal('period_missing_on', `No fiscal period covers ${body.movementDate}`, { day: body.movementDate }));
  if (!['OPEN', 'SOFT_CLOSE'].includes(period.state)) {
    throw new Refusal(409, refusal('period_not_open_on', `The period covering ${body.movementDate} is ${period.state}: nothing can be posted to it`,
      { day: body.movementDate, state: period.state }));
  }

  // The average is a running one: a movement dated before a later one would change what that one cost.
  const latest = (await fastify.pg.query(
    `SELECT MAX(movement_date)::text AS day FROM inventory_movement
     WHERE item_id = $1 AND status = 'POSTED' AND (from_warehouse_id = ANY($2::uuid[]) OR to_warehouse_id = ANY($2::uuid[]))`,
    [body.itemId, warehouseIds]
  )).rows[0]?.day as string | null;
  if (latest && latest > body.movementDate) {
    throw new Refusal(409, refusal('movement_out_of_order', `This item already has a movement dated ${latest} here: record movements in date order`, { day: latest }));
  }

  const source = await lockStockHere(body.warehouseId, body.itemId);
  const valuation = valueMovement(source, valuationInput(body, returnValue));
  if ('refusal' in valuation) throw new Refusal(valuation.status, refusal(valuation.code, valuation.refusal, valuation.details));

  // The accounts the journal needs, all checked before anything is written.
  const value = Money.fromString(valuation.valueChange);
  const lines: PostingLine[] = [];
  if (body.movementType === 'SUPPLIER_RETURN') {
    // Dr GRNI at the receipt's cost, Cr inventory at what the stock gave up, the difference to price variance.
    const setup = await readInventoryAccounts(fastify.pg, entityId);
    if (!setup) {
      throw new Refusal(422, { ...refusal('inventory_accounts_missing', 'Set the company\'s goods received not invoiced and stock adjustment accounts first'), missingInventoryAccounts: true });
    }
    if (!item.inventory_account_id) {
      throw new Refusal(422, { ...refusal('item_no_inventory_account', `Item ${item.code} has no inventory account`, { item: item.code }), missingItemAccount: 'inventory' });
    }
    const fromReceipt = Money.round(returnValue!);
    const stockOut = Money.abs(value);
    const variance = Money.sub(fromReceipt, stockOut);
    if (!Money.isZero(variance) && !setup.priceVarianceAccountId) {
      throw new Refusal(422, { ...refusal('price_variance_account_missing', 'The stock gives up another value than the receipt\'s cost: set the purchase price variance account first'),
        missingInventoryAccount: 'priceVariance' });
    }
    const amount = (m: ReturnType<typeof Money.round>) => Money.toString(Money.abs(m));
    if (!Money.isZero(fromReceipt)) lines.push({ accountId: setup.grniAccountId, side: Money.isPositive(fromReceipt) ? 'debit' : 'credit', txn: amount(fromReceipt), func: amount(fromReceipt) });
    if (!Money.isZero(stockOut)) lines.push({ accountId: item.inventory_account_id, side: 'credit', txn: amount(stockOut), func: amount(stockOut) });
    if (!Money.isZero(variance)) {
      lines.push({ accountId: setup.priceVarianceAccountId!, side: Money.isPositive(variance) ? 'credit' : 'debit', txn: amount(variance), func: amount(variance) });
    }
  } else if (body.movementType !== 'TRANSFER' && !Money.isZero(value)) {
    const setup = await readInventoryAccounts(fastify.pg, entityId);
    if (!item.inventory_account_id) {
      throw new Refusal(422, { ...refusal('item_no_inventory_account', `Item ${item.code} has no inventory account`, { item: item.code }), missingItemAccount: 'inventory' });
    }
    let offset: string | null;
    if (body.movementType === 'ISSUE' || body.movementType === 'RETURN' || body.movementType === 'WRITE_DOWN' || body.movementType === 'WRITE_DOWN_REVERSAL') {
      offset = item.cogs_account_id;
      if (!offset) throw new Refusal(422, { ...refusal('item_no_cogs_account', `Item ${item.code} has no cost of sales account`, { item: item.code }), missingItemAccount: 'cogs' });
    } else {
      offset = body.movementType === 'RECEIPT' ? setup?.grniAccountId ?? null : setup?.adjustmentAccountId ?? null;
      if (!offset) {
        throw new Refusal(422, {
          ...refusal('inventory_accounts_missing', 'Set the company\'s goods received not invoiced and stock adjustment accounts first'),
          missingInventoryAccounts: true,
        });
      }
    }
    const amount = Money.toString(Money.abs(value));
    const increase = Money.isPositive(value);
    lines.push(
      { accountId: increase ? item.inventory_account_id : offset, side: 'debit', txn: amount, func: amount },
      { accountId: increase ? offset : item.inventory_account_id, side: 'credit', txn: amount, func: amount },
    );
  }

  const sharedOut = await changeStock(request, source, body.warehouseId, body.itemId, valuation.quantityChange, valuation.valueChange, valuation.writtenDownChange);
  if (body.movementType === 'TRANSFER') {
    // The write-down share goes with the goods.
    const target = await lockStockHere(body.toWarehouseId!, body.itemId);
    await changeStock(request, target, body.toWarehouseId!, body.itemId,
      Money.toString(Money.neg(valuation.quantityChange), QUANTITY_SCALE), Money.toString(Money.neg(valuation.valueChange)), Money.toString(Money.neg(sharedOut)));
  }

  // Stock leaving a warehouse is recorded from it; stock arriving (or a count that found it right), to it.
  const leaving = body.movementType === 'TRANSFER' || Money.isNegative(valuation.quantityChange);
  const fromWarehouse = leaving ? body.warehouseId : null;
  const toWarehouse = body.movementType === 'TRANSFER' ? body.toWarehouseId! : leaving ? null : body.warehouseId;
  // The company's stock: a transfer changes neither its quantity nor its value.
  const companyChange = body.movementType === 'TRANSFER' ? { q: '0', v: '0' } : { q: valuation.quantityChange, v: valuation.valueChange };
  const movement = (await fastify.pg.query(
    `INSERT INTO inventory_movement (
      tenant_id, legal_entity_id, movement_number, movement_date, movement_type,
      from_warehouse_id, to_warehouse_id, item_id, quantity, unit_cost, quantity_change, value_change,
      reference_type, reference_id, status, idempotency_key, created_by, receipt_value, returned_after_invoice_id
    ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,'POSTED',$15,$16,$17,$18)
    RETURNING id, movement_number, status, journal_id, quantity::text AS quantity, unit_cost::text AS unit_cost, receipt_value::text AS receipt_value,
              quantity_change::text AS quantity_change, value_change::text AS value_change`,
    [
      tenantId, entityId, body.movementNumber, body.movementDate, body.movementType,
      fromWarehouse, toWarehouse, body.itemId, Money.toString(body.quantity, QUANTITY_SCALE),
      body.movementType === 'WRITE_DOWN' || body.movementType === 'WRITE_DOWN_REVERSAL' ? Money.toString(body.unitCost!) : movementUnitCost(valuation),
      companyChange.q, companyChange.v, body.referenceType || null, body.referenceId || null,
      body.idempotencyKey, userId, body.movementType === 'SUPPLIER_RETURN' ? returnValue : null, afterInvoiceId,
    ]
  )).rows[0];
  if (body.referenceType === 'purchase_order_line') {
    await fastify.pg.query('UPDATE purchase_order_line SET received_quantity = received_quantity + $1 WHERE id = $2',
      [Money.toString(body.quantity, QUANTITY_SCALE), body.referenceId]);
  }
  if (body.referenceType === 'sales_order_line') {
    await fastify.pg.query(`UPDATE sales_order_line SET ${body.movementType === 'RETURN' ? 'returned_quantity = returned_quantity' : 'delivered_quantity = delivered_quantity'} + $1 WHERE id = $2`,
      [Money.toString(body.quantity, QUANTITY_SCALE), body.referenceId]);
  }

  if (lines.length > 0) {
    const currency = String((await fastify.pg.query('SELECT base_currency FROM legal_entity WHERE id = $1', [entityId])).rows[0].base_currency).trim();
    const journal = await createPostedJournal(fastify, request, {
      entityId,
      accountingDate: body.movementDate,
      transactionCurrency: currency,
      exchangeRate: '1',
      description: `Inventory ${body.movementType.toLowerCase()} ${body.movementNumber}`,
      idempotencyKey: `inventory-movement-post:${movement.id}`,
      source: 'INVENTORY',
      documentReference: { movementId: movement.id, movementNumber: body.movementNumber },
      lines,
    });
    await fastify.pg.query('UPDATE inventory_movement SET journal_id = $1 WHERE id = $2', [journal.id, movement.id]);
    movement.journal_id = journal.id;
  }
  return movement;
}

export async function inventoryRoutes(fastify: FastifyInstance) {
  const recordMovement = (request: EntityRequest, body: Movement) => recordMovementIn(fastify, request, body);

  fastify.post<{ Params: { entityId: string } }>(
    '/entities/:entityId/inventory-movements',
    { schema: { body: MovementSchema, response: { 200: MovementSavedOut, 201: MovementSavedOut, ...InventoryRefused } }, preHandler: [requireEntityContext, requirePermission('inventory.movement.create')] },
    async (request: EntityRequest, reply: FastifyReply) => {
      const body = (request.body as z.output<typeof MovementSchema>);
      // The same request arriving twice at once: the second waits, then finds the first's record.
      return withIdempotencyLock(fastify.pg, 'inventory_movement', request.params.entityId, body.idempotencyKey, async () => {
        const existing = await fastify.pg.query(
          `SELECT id, movement_number, status, journal_id, quantity::text AS quantity, unit_cost::text AS unit_cost,
                  quantity_change::text AS quantity_change, value_change::text AS value_change
           FROM inventory_movement WHERE legal_entity_id = $1 AND idempotency_key = $2`,
          [request.params.entityId, body.idempotencyKey]
        );
        if (existing.rows.length > 0) return reply.code(200).send(existing.rows[0]);
        try {
          // Stock, movement and journal together, or none of them.
          const movement = await fastify.pg.transaction(async () => {
            const movementNumber = body.movementNumber || await takeSeriesNumber(fastify.pg as never, request.params.entityId, 'STOCK_MOVEMENT', body.movementDate);
            if (!movementNumber) throw new Refusal(400, refusal('movement_number_needed', 'Give the movement a number: the company has no numbering series for stock movements'));
            return recordMovement(request, { ...body, movementNumber });
          });
          return reply.code(201).send(movement);
        } catch (error) {
          if (error instanceof Refusal) return reply.code(error.status).send(error.body);
          const failed = error as { code?: string; constraint?: string };
          if (failed.code === '23505' && String(failed.constraint ?? '').includes('movement_number')) {
            return reply.code(409).send(refusal('movement_number_used', 'That movement number is already used'));
          }
          throw error;
        }
      });
    }
  );

  const inventoryReconciliationQuery = z.object({ asOfDate: dateSchema.optional() });
  fastify.get<{ Params: { entityId: string } }>(
    '/entities/:entityId/inventory-reconciliation',
    { schema: { querystring: inventoryReconciliationQuery, response: { 200: InventoryReconciliationOut } }, preHandler: [requireEntityContext, requirePermission('inventory.reconcile'), requirePermission(SEES_COST)] },
    async (request: EntityRequest) => {
      const query = parseRequest(inventoryReconciliationQuery, request.query ?? {}, 'query');
      const asOf = query.asOfDate ?? businessToday();
      return reconcileInventory(fastify.pg, request.params.entityId, asOf);
    }
  );

  // The accounts a receipt and an adjustment post against. Arithmetic, not a policy choice.
  fastify.get<{ Params: { entityId: string } }>(
    '/entities/:entityId/inventory-accounts',
    { schema: { response: { 200: InventoryAccountsOut, ...InventoryRefused } }, preHandler: [requireEntityContext, requirePermission('inventory.item.read')] },
    async (request: EntityRequest, reply: FastifyReply) => {
      const accounts = await readInventoryAccounts(fastify.pg, request.params.entityId);
      if (!accounts) return reply.code(404).send(refusal('inventory_accounts_missing', 'This entity has no inventory accounts yet'));
      return accounts;
    }
  );

  fastify.put<{ Params: { entityId: string } }>(
    '/entities/:entityId/inventory-accounts',
    { schema: { body: AccountsSchema, response: { 200: InventoryAccountsOut, ...InventoryRefused } }, preHandler: [requireEntityContext, requirePermission('inventory.accounts.manage')] },
    async (request: EntityRequest, reply: FastifyReply) => {
      const { entityId } = request.params;
      const body = (request.body as z.output<typeof AccountsSchema>);
      const { tenantId, userId } = request.tenantContext!;
      const found = await fastify.pg.query(
        `SELECT a.id, a.code, a.account_type, a.is_active FROM account a JOIN chart_of_accounts c ON c.id = a.chart_of_accounts_id
         WHERE c.legal_entity_id = $1 AND a.id = ANY($2::uuid[])`,
        [entityId, [body.grniAccountId, body.adjustmentAccountId, ...(body.priceVarianceAccountId ? [body.priceVarianceAccountId] : [])]]
      );
      const rows = found.rows as Array<{ id: string; code: string; account_type: string; is_active: boolean }>;
      const accounts = new Map(rows.map((a) => [a.id, a]));
      const checks = [
        { field: 'goods received not invoiced', key: 'grni', id: body.grniAccountId, types: ['LIABILITY'], kind: 'a liability account', needed: 'liability' },
        { field: 'stock adjustment', key: 'adjustment', id: body.adjustmentAccountId, types: ['EXPENSE', 'REVENUE'], kind: 'an expense or revenue account', needed: 'expense_or_revenue' },
        ...(body.priceVarianceAccountId ? [{ field: 'purchase price variance', key: 'price_variance', id: body.priceVarianceAccountId, types: ['EXPENSE'], kind: 'an expense account', needed: 'expense' }] : []),
      ];
      for (const check of checks) {
        const account = accounts.get(check.id);
        if (!account) return reply.code(400).send(refusal('setup_account_other', `The ${check.field} account is not an account of this entity`, { setupAccount: check.key }));
        if (!account.is_active) return reply.code(400).send(refusal('setup_account_inactive', `The ${check.field} account ${account.code} is not active`, { setupAccount: check.key, account: account.code }));
        if (!check.types.includes(account.account_type)) {
          return reply.code(400).send(refusal('setup_account_type', `The ${check.field} account ${account.code} must be ${check.kind}`,
            { setupAccount: check.key, account: account.code, needed: check.needed }));
        }
      }
      await fastify.pg.query(
        `INSERT INTO inventory_accounts (legal_entity_id, tenant_id, grni_account_id, adjustment_account_id, price_variance_account_id, updated_by)
         VALUES ($1, $2, $3, $4, $6, $5)
         ON CONFLICT (legal_entity_id) DO UPDATE SET grni_account_id = EXCLUDED.grni_account_id,
           adjustment_account_id = EXCLUDED.adjustment_account_id,
           price_variance_account_id = CASE WHEN $7::boolean THEN EXCLUDED.price_variance_account_id ELSE inventory_accounts.price_variance_account_id END,
           updated_by = EXCLUDED.updated_by, updated_at = now()`,
        [entityId, tenantId, body.grniAccountId, body.adjustmentAccountId, userId, body.priceVarianceAccountId ?? null, body.priceVarianceAccountId !== undefined]
      );
      return readInventoryAccounts(fastify.pg, entityId);
    }
  );

  // An item's accounts. Its inventory account is fixed once it has moved: the
  // value already posted sits on that account, and the reconciliation reads the
  // item's stock against the account it names now.
  fastify.patch<{ Params: { entityId: string; itemId: string } }>(
    '/entities/:entityId/items/:itemId/accounts',
    { schema: { body: ItemAccountsSchema, response: { 200: ItemAccountsOut, ...InventoryRefused } }, preHandler: [requireEntityContext, requirePermission('inventory.item.create')] },
    async (request, reply) => {
      const { entityId, itemId } = request.params;
      const body = (request.body as z.output<typeof ItemAccountsSchema>);
      // The answer is sent after the transaction ends: a reply sent inside it releases the connection before COMMIT.
      const outcome = await fastify.pg.transaction(async () => {
        await lockIdempotencyKey(fastify.pg, 'inventory-item', entityId, itemId);
        const item = (await fastify.pg.query(
          `SELECT id, code, inventory_account_id,
                  EXISTS (SELECT 1 FROM inventory_movement m WHERE m.item_id = item.id) AS has_movements
           FROM item WHERE id = $1 AND legal_entity_id = $2`,
          [itemId, entityId]
        )).rows[0] as { id: string; code: string; inventory_account_id: string | null; has_movements: boolean } | undefined;
        if (!item) return { status: 404, body: refusal('item_not_found', 'Item not found') };
        if (body.inventoryAccountId !== undefined && body.inventoryAccountId !== item.inventory_account_id && item.has_movements) {
          return { status: 409, body: refusal('item_account_locked', `Item ${item.code} has stock movements: its inventory account can no longer change`, { item: item.code }) };
        }
        const problem = await itemAccountsProblem(fastify.pg, entityId, body);
        if (problem) return { status: 400, body: problem };
        const columns = {
          inventoryAccountId: 'inventory_account_id', cogsAccountId: 'cogs_account_id', salesAccountId: 'sales_account_id',
          salesTaxAccountId: 'sales_tax_account_id', salesTaxCodeId: 'sales_tax_code_id', purchaseAccountId: 'purchase_account_id',
          purchaseTaxAccountId: 'purchase_tax_account_id', purchaseTaxCodeId: 'purchase_tax_code_id',
        } as const;
        const sets: string[] = [];
        const values: unknown[] = [];
        for (const [field, column] of Object.entries(columns) as Array<[keyof typeof columns, string]>) {
          if (body[field] === undefined) continue;
          values.push(body[field]);
          sets.push(`${column} = $${values.length}`);
        }
        if (sets.length > 0) {
          values.push(itemId);
          await fastify.pg.query(`UPDATE item SET ${sets.join(', ')}, updated_at = NOW() WHERE id = $${values.length}`, values);
        }
        return { status: 200, body: (await fastify.pg.query(
          `SELECT id, code, inventory_account_id, cogs_account_id, sales_account_id, sales_tax_account_id, sales_tax_code_id,
                  purchase_account_id, purchase_tax_account_id, purchase_tax_code_id FROM item WHERE id = $1`, [itemId]
        )).rows[0] };
      });
      return reply.code(outcome.status).send(outcome.body);
    }
  );

  fastify.get<{ Params: { entityId: string } }>(
    '/entities/:entityId/inventory-movements',
    { schema: { querystring: MovementListQuery, response: { 200: MovementListOut } }, preHandler: [requireEntityContext, requirePermission('inventory.item.read')] },
    async (request) => {
      const query = parseRequest(MovementListQuery, request.query ?? {}, 'query');
      const rows = (await fastify.pg.query(
        `SELECT m.id, m.movement_number, m.movement_date::text AS movement_date, m.movement_type,
                i.code AS item_code, i.name AS item_name, fw.code AS from_warehouse, tw.code AS to_warehouse,
                m.quantity::text AS quantity, m.unit_cost::text AS unit_cost,
                m.quantity_change::text AS quantity_change, m.value_change::text AS value_change,
                m.journal_id, j.journal_number, m.created_at, COALESCE(po.order_number, so.order_number) AS order_number,
                m.reference_type, c.name AS customer_name, COALESCE(inv.invoice_number, bill.invoice_number) AS invoice_number
         FROM inventory_movement m
         JOIN item i ON i.id = m.item_id
         LEFT JOIN purchase_order_line pl ON m.reference_type = 'purchase_order_line' AND pl.id = m.reference_id
         LEFT JOIN purchase_order po ON po.id = pl.order_id
         LEFT JOIN sales_order_line sl ON m.reference_type = 'sales_order_line' AND sl.id = m.reference_id
         LEFT JOIN sales_order so ON so.id = sl.order_id
         LEFT JOIN ar_invoice_line il ON m.reference_type = 'ar_invoice_line' AND il.id = m.reference_id
         LEFT JOIN ar_invoice inv ON inv.id = il.invoice_id
         LEFT JOIN ap_invoice_line bl ON m.reference_type = 'ap_invoice_line' AND bl.id = m.reference_id
         LEFT JOIN ap_invoice bill ON bill.id = bl.invoice_id
         LEFT JOIN customer c ON c.id = CASE WHEN m.reference_type = 'customer' THEN m.reference_id ELSE inv.customer_id END
         LEFT JOIN warehouse fw ON fw.id = m.from_warehouse_id
         LEFT JOIN warehouse tw ON tw.id = m.to_warehouse_id
         LEFT JOIN journal_header j ON j.id = m.journal_id
         WHERE m.legal_entity_id = $1 AND ($2::uuid IS NULL OR m.item_id = $2)
         ORDER BY m.movement_date DESC, m.created_at DESC
         LIMIT $3`,
        [request.params.entityId, query.itemId ?? null, query.limit]
      )).rows;
      return { movements: rows };
    }
  );

  // Who goods can be issued to with no order. Only names, codes and holds: whoever records stock may not read the customers themselves.
  fastify.get<{ Params: { entityId: string } }>(
    '/entities/:entityId/goods-issues/customers',
    { schema: { response: { 200: IssueCustomersOut } }, preHandler: [requireEntityContext, requirePermission('inventory.movement.create')] },
    async (request) => ({
      customers: (await fastify.pg.query(
        `SELECT id, code, name, name_ar, CASE WHEN sales_hold THEN COALESCE(sales_hold_reason, '') END AS sales_hold_reason
         FROM customer WHERE legal_entity_id = $1 AND is_active ORDER BY name, code`,
        [request.params.entityId]
      )).rows,
    })
  );

  // One movement, for its printed voucher (goods issue, receipt, transfer note): item, warehouses and who recorded it.
  fastify.get<{ Params: { entityId: string; id: string } }>(
    '/entities/:entityId/inventory-movements/:id',
    { schema: { response: { 200: MovementOut, ...InventoryRefused } }, preHandler: [requireEntityContext, requirePermission('inventory.item.read')] },
    async (request, reply) => {
      const { id } = parseRequest(z.object({ id: z.guid() }), { id: request.params.id }, 'params');
      const m = (await fastify.pg.query(
        `SELECT m.id, m.movement_number, m.movement_date::text AS movement_date, m.movement_type, m.status,
                i.id AS item_id, i.code AS item_code, i.name AS item_name, i.name_ar AS item_name_ar, u.code AS uom,
                fw.code AS from_code, fw.name AS from_name, fw.name_ar AS from_name_ar, tw.code AS to_code, tw.name AS to_name, tw.name_ar AS to_name_ar,
                m.quantity::text AS quantity, m.unit_cost::text AS unit_cost, m.quantity_change::text AS quantity_change, m.value_change::text AS value_change,
                j.journal_number, COALESCE(po.order_number, so.order_number) AS order_number, c.name AS customer_name,
                COALESCE(inv.invoice_number, bill.invoice_number) AS invoice_number, m.created_at, ${personNameSql('m.created_by')} AS created_by_name
         FROM inventory_movement m
         JOIN item i ON i.id = m.item_id
         LEFT JOIN uom u ON u.id = i.base_uom_id
         LEFT JOIN purchase_order_line pl ON m.reference_type = 'purchase_order_line' AND pl.id = m.reference_id
         LEFT JOIN purchase_order po ON po.id = pl.order_id
         LEFT JOIN sales_order_line sl ON m.reference_type = 'sales_order_line' AND sl.id = m.reference_id
         LEFT JOIN sales_order so ON so.id = sl.order_id
         LEFT JOIN ar_invoice_line il ON m.reference_type = 'ar_invoice_line' AND il.id = m.reference_id
         LEFT JOIN ar_invoice inv ON inv.id = il.invoice_id
         LEFT JOIN ap_invoice_line bl ON m.reference_type = 'ap_invoice_line' AND bl.id = m.reference_id
         LEFT JOIN ap_invoice bill ON bill.id = bl.invoice_id
         LEFT JOIN customer c ON c.id = CASE WHEN m.reference_type = 'customer' THEN m.reference_id ELSE inv.customer_id END
         LEFT JOIN warehouse fw ON fw.id = m.from_warehouse_id
         LEFT JOIN warehouse tw ON tw.id = m.to_warehouse_id
         LEFT JOIN journal_header j ON j.id = m.journal_id
         WHERE m.legal_entity_id = $1 AND m.id = $2`,
        [request.params.entityId, id]
      )).rows[0];
      if (!m) return reply.code(404).send(refusal('inventory_movement_not_found', 'Stock movement not found'));
      const place = (code: string | null, name: string | null, nameAr: string | null) => (code ? { code, name, nameAr: nameAr ?? null } : null);
      return {
        id: m.id, number: m.movement_number, date: m.movement_date, type: m.movement_type, status: m.status,
        item: { id: m.item_id, code: m.item_code, name: m.item_name, nameAr: m.item_name_ar ?? null, uom: m.uom ?? null },
        from: place(m.from_code, m.from_name, m.from_name_ar), to: place(m.to_code, m.to_name, m.to_name_ar),
        quantity: m.quantity, unitCost: m.unit_cost, quantityChange: m.quantity_change, valueChange: m.value_change,
        journalNumber: m.journal_number ?? null, orderNumber: m.order_number ?? null, invoiceNumber: m.invoice_number ?? null, customerName: m.customer_name ?? null,
        createdByName: m.created_by_name ?? null, createdAt: new Date(m.created_at).toISOString(),
      };
    }
  );

  fastify.get<{ Params: { entityId: string } }>(
    '/entities/:entityId/inventory-stock',
    { schema: { response: { 200: InventoryStockOut } }, preHandler: [requireEntityContext, requirePermission('inventory.item.read')] },
    async (request) => {
      const rows = (await fastify.pg.query(
        `SELECT s.warehouse_id, w.code AS warehouse_code, w.name AS warehouse_name, s.item_id, i.code AS item_code, i.name AS item_name,
                s.on_hand_quantity::text AS quantity, s.stock_value::text AS value, s.weighted_average_cost::text AS average_cost
         FROM inventory_stock s JOIN warehouse w ON w.id = s.warehouse_id JOIN item i ON i.id = s.item_id
         WHERE s.legal_entity_id = $1 AND (s.on_hand_quantity <> 0 OR s.stock_value <> 0)
         ORDER BY i.code, w.code`,
        [request.params.entityId]
      )).rows;
      return { stock: rows };
    }
  );
}
