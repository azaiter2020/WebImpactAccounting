/**
 * What the manufacturing routes answer. The shapes are loose (extra fields pass through), so they document and
 * check the fields the screens rely on without changing the JSON. Timestamps come from the database as ISO text.
 */
import { z } from 'zod';
import { RefusalSchema } from '../../utils/refusal.js';

const id = z.string();
const text = z.string().nullable();
const amount = z.string();

/** The refusals these routes answer with. Posting refusals (422) are left undeclared: they go out as plain JSON. */
export const ProductionRefused = { 400: RefusalSchema, 404: RefusalSchema, 409: RefusalSchema } as const;

export const ManufacturingAccountsOut = z.object({ wipAccountId: id, conversionAccountId: id.nullable(), updatedBy: id, updatedAt: z.string() }).loose();

const bom = {
  id, code: z.string(), name: z.string(), finished_item_id: id, item_code: z.string(), item_name: z.string(), item_name_ar: text,
  output_quantity: amount, is_active: z.boolean(),
};
export const BomListOut = z.object({ boms: z.array(z.object({ ...bom, line_count: z.number().int() }).loose()) });
export const BomOut = z.object({
  ...bom, created_at: z.string(), used: z.boolean(),
  lines: z.array(z.object({
    line_number: z.number().int(), item_id: id, item_code: z.string(), item_name: z.string(), item_name_ar: text, uom: z.string(),
    quantity: amount, scrap_percent: amount,
  }).loose()),
}).loose();

const order = {
  id, order_number: z.string(), bom_id: id, bom_code: z.string(), finished_item_id: id, item_code: z.string(), item_name: z.string(), item_name_ar: text,
  planned_quantity: amount, planned_date: z.string(), materials_warehouse_id: id, materials_warehouse_code: z.string(),
  output_warehouse_id: id, output_warehouse_code: z.string(), status: z.string(), notes: text, produced_quantity: amount.nullable(),
  completed_date: text, material_cost: amount.nullable(), conversion_cost: amount.nullable(), finished_value: amount.nullable(),
  completion_journal_id: id.nullable(), completion_journal_number: text, created_by: id, released_by: id.nullable(), completed_by: id.nullable(),
  cancelled_reason: text, created_at: z.string(), released_at: text, created_by_name: text, released_by_name: text, completed_by_name: text,
  wip_value: amount.nullable(),
};
export const ProductionOrderListOut = z.object({ orders: z.array(z.object(order).loose()) });
export const ProductionOrderOut = z.object({
  ...order,
  lines: z.array(z.object({
    line_number: z.number().int(), item_id: id, item_code: z.string(), item_name: z.string(), item_name_ar: text, uom: z.string(),
    required_quantity: amount, issued_quantity: amount, issued_value: amount.nullable(), on_hand: amount, average_cost: amount.nullable(),
  }).loose()),
  movements: z.array(z.object({
    id, movement_number: z.string(), movement_date: z.string(), movement_type: z.string(), item_code: z.string(),
    quantity: amount, value_change: amount.nullable(), journal_number: text,
  }).loose()),
}).loose();

/** Work in progress against the ledger, as of a date (WipReconciliation). */
export const WipOut = z.object({
  asOfDate: z.string(), accountId: id.nullable(),
  orders: z.array(z.object({ orderId: id, orderNumber: z.string(), status: z.string(), value: amount }).loose()),
  register: amount, ledger: amount, difference: amount,
  otherEntries: z.array(z.object({
    journalId: id, journalNumber: z.string(), accountingDate: z.string(), source: z.string(), description: text, amount,
  }).loose()),
  otherEntriesTotal: amount, unexplained: amount,
}).loose();
