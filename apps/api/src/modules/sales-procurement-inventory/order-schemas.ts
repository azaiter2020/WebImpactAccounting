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

const requisitionHeader = {
  id, requisition_number: z.string(), request_date: z.string(), needed_by: text, purpose: text, currency: z.string(), estimated_total: money,
  status: z.string(), suggested_supplier_id: id.nullable(), suggested_supplier_name: text, requested_by_id: id, requested_by: z.string(),
  /** Everyone who changed it after it was made: like the requester, they may not approve it. */
  edited_by_ids: z.array(id),
  created_at: z.string(), submitted_at: text, decided_by_id: id.nullable(), decided_by: text, decided_at: text, decision_note: text,
  purchase_order_id: id.nullable(), purchase_order_number: text,
};
export const RequisitionListOut = z.object({ requisitions: z.array(z.object(requisitionHeader).loose()) });
export const RequisitionDetailOut = z.object({
  ...requisitionHeader,
  lines: z.array(z.object({
    line_number: z.number().int(), item_id: id, item_code: z.string(), item_name: z.string(), warehouse_id: id.nullable(), warehouse_code: text,
    quantity: money, estimated_price: money.nullable(),
  }).loose()),
}).loose();
export const RequisitionRefOut = z.object({ id, requisition_number: z.string(), status: z.string() }).loose();
export const RequisitionOrderedOut = z.object({ id, status: z.string(), purchaseOrderId: id, orderNumber: z.string() }).loose();
/** With the refusal to approve one's own requisition. */
export const RequisitionRefused = { ...OrderRefused, 403: RefusalSchema } as const;

const priceList = { id, code: z.string(), name: z.string(), currency: z.string(), is_active: z.boolean() };
export const PriceListOut = z.object(priceList).loose();
export const PriceListsOut = z.object({
  priceLists: z.array(z.object({ ...priceList, item_count: z.number().int(), customer_count: z.number().int() }).loose()),
});
export const PriceListDetailOut = z.object({
  ...priceList, date: z.string(),
  prices: z.array(z.object({
    id, item_id: id, item_code: z.string(), item_name: z.string(), item_name_ar: text, uom: text, valid_from: z.string(), unit_price: money, current: z.boolean(),
  }).loose()),
  customers: z.array(z.object({ id, code: z.string(), name: z.string(), currency: text }).loose()),
}).loose();
export const PricesSavedOut = z.object({ saved: z.number().int() });
export const PriceListCustomerOut = z.object({ id, code: z.string(), name: z.string() }).loose();
/** A customer's prices on a day: applies says why none apply (none, inactive, currency) or yes. */
export const PriceLookupOut = z.object({
  priceList: z.object({ id, code: z.string(), name: z.string(), currency: z.string() }).loose().nullable(),
  applies: z.string(),
  prices: z.array(z.object({ itemId: id, unitPrice: money, validFrom: z.string() }).loose()),
}).loose();

const lineOf = { id, order_id: id, order_number: z.string(), order_date: z.string(), line_number: z.number().int(), item_id: id, item_code: z.string(), item_name: z.string(), warehouse_id: id.nullable() };
/** Order lines a delivery, a customer return or a goods receipt is recorded against (database rows as they are). */
export const ToDeliverOut = z.object({
  lines: z.array(z.object({ ...lineOf, customer_name: z.string(), quantity: money, delivered_quantity: money, remaining: money }).loose()),
});
export const ToReturnOut = z.object({
  lines: z.array(z.object({ ...lineOf, customer_name: z.string(), delivered_quantity: money, returned_quantity: money, returnable: money, reference_type: z.string() }).loose()),
});
export const ToReceiveOut = z.object({
  lines: z.array(z.object({
    ...lineOf, currency: z.string(), supplier_name: z.string(), quantity: money, received_quantity: money, remaining: money, unit_price: money,
  }).loose()),
});
