/**
 * Numbering series for customer invoices, credit notes, sales quotations, sales orders, purchase orders,
 * customer receipts, supplier payments, stock movements, purchase requisitions and cash transfers
 * (migrations 20261225130000 to 20261225210000): a prefix, the
 * next number and its digits. A document saved without a number takes the next free one of its series,
 * inside the transaction that saves it: the series row is locked, numbers already used are skipped, and
 * the series moves past the one given. A draft deleted later leaves its number unused. Numbers typed in
 * still work and do not move the series.
 */
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { requireAnyPermission, requirePermission } from '../../middleware/auth.js';
import { requireEntityContext } from '../../middleware/tenant-context.js';
import { parseRequest } from '../../utils/request-validation.js';
import { LedgerRefused, SeriesListOut, SeriesOut } from './ledger-schemas.js';
import { refusal } from '../../utils/refusal.js';

export const SERIES_TYPES = ['AR_INVOICE', 'AR_CREDIT_NOTE', 'SALES_QUOTATION', 'SALES_ORDER', 'PURCHASE_ORDER', 'AR_RECEIPT', 'AP_PAYMENT', 'STOCK_MOVEMENT', 'PURCHASE_REQUISITION', 'CASH_TRANSFER', 'EMPLOYEE_CASH', 'REFUND', 'PAYMENT_RUN', 'STOCK_COUNT', 'LANDED_COST', 'PRODUCTION_ORDER', 'PAYROLL_RUN', 'ASSET_COUNT', 'EMPLOYEE', 'CUSTOMER', 'SUPPLIER', 'ITEM', 'FIXED_ASSET', 'PROJECT'] as const;
export type SeriesType = (typeof SERIES_TYPES)[number];
const USED: Record<SeriesType, { table: string; column: string }> = {
  AR_INVOICE: { table: 'ar_invoice', column: 'invoice_number' },
  AR_CREDIT_NOTE: { table: 'ar_credit_note', column: 'credit_number' },
  SALES_QUOTATION: { table: 'sales_quotation', column: 'quotation_number' },
  SALES_ORDER: { table: 'sales_order', column: 'order_number' },
  PURCHASE_ORDER: { table: 'purchase_order', column: 'order_number' },
  AR_RECEIPT: { table: 'ar_receipt', column: 'receipt_number' },
  AP_PAYMENT: { table: 'ap_payment', column: 'payment_number' },
  STOCK_MOVEMENT: { table: 'inventory_movement', column: 'movement_number' },
  PURCHASE_REQUISITION: { table: 'purchase_requisition', column: 'requisition_number' },
  CASH_TRANSFER: { table: 'cash_transaction', column: 'transaction_number' },
  EMPLOYEE_CASH: { table: 'cash_transaction', column: 'transaction_number' },
  REFUND: { table: 'cash_transaction', column: 'transaction_number' },
  PAYMENT_RUN: { table: 'ap_payment_run', column: 'run_number' },
  STOCK_COUNT: { table: 'stock_count', column: 'count_number' },
  LANDED_COST: { table: 'landed_cost', column: 'landed_cost_number' },
  PRODUCTION_ORDER: { table: 'production_order', column: 'order_number' },
  PAYROLL_RUN: { table: 'payroll_run', column: 'run_number' },
  ASSET_COUNT: { table: 'asset_verification', column: 'verification_number' },
  EMPLOYEE: { table: 'payroll_employee', column: 'employee_number' },
  CUSTOMER: { table: 'customer', column: 'code' },
  SUPPLIER: { table: 'supplier', column: 'code' },
  ITEM: { table: 'item', column: 'code' },
  FIXED_ASSET: { table: 'fixed_asset', column: 'asset_number' },
  PROJECT: { table: 'project', column: 'code' },
};
/** How far past numbers already used a series looks before giving up. */
const MAX_SKIP = 1000;

type Row = Partial<Record<'document_type' | 'prefix' | 'next_number' | 'digits' | 'updated_at' | 'n', unknown>>;
type Queryable = { query: (text: string, params?: unknown[]) => Promise<{ rows: Row[] }> };

/** A number as the series writes it: the prefix, then the number padded to its digits. */
export const seriesNumber = (prefix: string, n: number | bigint, digits: number) => `${prefix}${String(n).padStart(digits, '0')}`;

/**
 * The next free number of the company's series for the document, taken (the series moves on), or null
 * when the company has no series for it. Call inside the transaction that saves the document.
 */
export async function takeSeriesNumber(client: Queryable, entityId: string, type: SeriesType): Promise<string | null> {
  const series = (await client.query(
    'SELECT prefix, next_number::text AS next_number, digits FROM document_series WHERE legal_entity_id = $1 AND document_type = $2 FOR UPDATE',
    [entityId, type]
  )).rows[0];
  if (!series) return null;
  const used = USED[type];
  let n = BigInt(String(series.next_number));
  for (let i = 0; i < MAX_SKIP; i += 1, n += 1n) {
    const candidate = seriesNumber(String(series.prefix), n, Number(series.digits));
    const taken = (await client.query(`SELECT 1 FROM ${used.table} WHERE legal_entity_id = $1 AND ${used.column} = $2 LIMIT 1`, [entityId, candidate])).rows[0];
    if (taken) continue;
    await client.query('UPDATE document_series SET next_number = $3 WHERE legal_entity_id = $1 AND document_type = $2', [entityId, type, String(n + 1n)]);
    return candidate;
  }
  return null;
}

const EntityParams = z.object({ entityId: z.string().uuid() });
const TypeParams = EntityParams.extend({ type: z.enum(SERIES_TYPES) });
const SeriesSchema = z.object({
  prefix: z.string().trim().max(30).regex(/^[^\s,;"']*$/, 'No spaces or quotes'),
  nextNumber: z.number().int().min(1).max(999_999_999_999),
  digits: z.number().int().min(1).max(12),
});

export async function documentSeriesRoutes(fastify: FastifyInstance): Promise<void> {
  const pg = fastify.pg as unknown as Queryable;
  const shape = (r: Row) => {
    const next = Number(r.next_number);
    return { type: r.document_type as SeriesType, prefix: String(r.prefix), nextNumber: next, digits: Number(r.digits), next: seriesNumber(String(r.prefix), next, Number(r.digits)) };
  };

  fastify.get('/entities/:entityId/document-series',
    { preHandler: [requireEntityContext, requireAnyPermission('ar.series.manage', 'ar.invoice.create', 'ar.invoice.read',
      'sales.quotation.create', 'sales.quotation.read', 'sales.order.create', 'sales.order.read', 'purchase.order.create', 'purchase.order.read',
      'ar.receipt.create', 'ap.payment.create', 'inventory.movement.create',
      'purchase.requisition.create', 'cash.transfer.create', 'ap.claim.pay',
      'inventory.count.manage', 'inventory.landed_cost.create', 'manufacturing.order.create', 'payroll.run.create', 'assets.verification.manage', 'payroll.employee.manage', 'ar.customer.create', 'ap.supplier.create', 'inventory.item.create', 'assets.asset.create', 'projects.project.manage')], schema: { response: { 200: SeriesListOut } } },
    async (request: FastifyRequest) => {
      const { entityId } = parseRequest(EntityParams, request.params, 'params');
      const rows = (await pg.query(
        'SELECT document_type, prefix, next_number::text AS next_number, digits FROM document_series WHERE legal_entity_id = $1 ORDER BY document_type', [entityId]
      )).rows;
      return { series: rows.map(shape) };
    });

  fastify.put('/entities/:entityId/document-series/:type', { schema: { body: SeriesSchema, response: { 200: SeriesOut, ...LedgerRefused } }, preHandler: [requireEntityContext, requirePermission('ar.series.manage')] },
    async (request: FastifyRequest, reply: FastifyReply) => {
      const { entityId, type } = parseRequest(TypeParams, request.params, 'params');
      const body = (request.body as z.output<typeof SeriesSchema>);
      const { tenantId, userId } = request.tenantContext!;
      // The next number must be free: the series would otherwise skip it, and a lower one may already be used.
      const used = USED[type];
      const clash = (await pg.query(`SELECT 1 FROM ${used.table} WHERE legal_entity_id = $1 AND ${used.column} = $2 LIMIT 1`,
        [entityId, seriesNumber(body.prefix, body.nextNumber, body.digits)])).rows[0];
      if (clash) {
        return reply.code(409).send(refusal('series_number_used', `${seriesNumber(body.prefix, body.nextNumber, body.digits)} is already used: start after it`,
          { number: seriesNumber(body.prefix, body.nextNumber, body.digits) }));
      }
      const row = (await pg.query(
        `INSERT INTO document_series (tenant_id, legal_entity_id, document_type, prefix, next_number, digits, updated_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7)
         ON CONFLICT (legal_entity_id, document_type) DO UPDATE SET prefix = $4, next_number = $5, digits = $6, updated_by = $7, updated_at = now()
         RETURNING document_type, prefix, next_number::text AS next_number, digits`,
        [tenantId, entityId, type, body.prefix, body.nextNumber, body.digits, userId]
      )).rows[0]!;
      return shape(row);
    });

  fastify.delete('/entities/:entityId/document-series/:type', { preHandler: [requireEntityContext, requirePermission('ar.series.manage')] },
    async (request: FastifyRequest, reply: FastifyReply) => {
      const { entityId, type } = parseRequest(TypeParams, request.params, 'params');
      await pg.query('DELETE FROM document_series WHERE legal_entity_id = $1 AND document_type = $2', [entityId, type]);
      return reply.code(204).send();
    });
}
