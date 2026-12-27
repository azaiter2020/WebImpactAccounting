/**
 * What the sales-quotation and order routes answer. The shapes are loose (extra fields pass through), so they
 * document and check the fields the screens rely on without changing the JSON. Timestamps come from the database as ISO text.
 */
import { z } from 'zod';
import { RefusalSchema } from '../../utils/refusal.js';

const id = z.string();
const text = z.string().nullable();
const money = z.string();

/** The refusals these routes answer with. */
export const OrderRefused = { 400: RefusalSchema, 404: RefusalSchema, 409: RefusalSchema } as const;

/** A document's latest email (null: never emailed). */
export const EmailStateOut = z.object({
  to: z.string(), at: z.string(), by: z.object({ id, name: z.string() }).loose(), language: z.string(), status: text,
}).loose().nullable();

const orderHeader = {
  id, order_number: z.string(), order_date: z.string(), delivery_date: text, currency: z.string(), subtotal: money, tax_amount: money,
  total_amount: money, status: z.string(), party_id: id, party_name: z.string(),
};
export const OrderListOut = z.object({ orders: z.array(z.object(orderHeader).loose()) });
export const OrderDetailOut = z.object({
  ...orderHeader,
  email: EmailStateOut,
  lines: z.array(z.object({
    id, line_number: z.number().int(), item_id: id, item_code: z.string(), item_name: z.string(), warehouse_id: id.nullable(),
    quantity: money, unit_price: money, discount_amount: money, tax_amount: money, line_total: money,
  }).loose()),
}).loose();
/** An order made, changed, cancelled or closed: its id, number and status. */
export const OrderRefOut = z.object({ id, order_number: z.string(), status: z.string() }).loose();
export const DeliveryDateOut = z.object({ id, delivery_date: text }).loose();

const quotationHeader = {
  id, quotation_number: z.string(), quotation_date: z.string(), valid_until: z.string(), currency: z.string(), subtotal: money,
  tax_amount: money, total_amount: money, note: text, status: z.string(), party_id: id, party_name: z.string(), party_code: z.string(),
  sales_order_id: id.nullable(), sales_order_number: text, sent_at: text, decided_at: text, created_at: z.string(), expired: z.boolean(),
};
export const QuotationListOut = z.object({ quotations: z.array(z.object(quotationHeader).loose()) });
export const QuotationDetailOut = z.object({
  ...quotationHeader,
  email: EmailStateOut,
  lines: z.array(z.object({
    line_number: z.number().int(), item_id: id, item_code: z.string(), item_name: z.string(), warehouse_id: id.nullable(),
    quantity: money, unit_price: money, discount_amount: money, tax_amount: money, line_total: money,
  }).loose()),
}).loose();
export const QuotationRefOut = z.object({ id, quotation_number: z.string(), status: z.string() }).loose();
export const AcceptedOut = z.object({ id, status: z.string(), salesOrderId: id, orderNumber: z.string() }).loose();
