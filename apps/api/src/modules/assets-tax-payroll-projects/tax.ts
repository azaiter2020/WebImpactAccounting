import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { decimal } from '../../utils/decimal.js';
import { requirePermission } from '../../middleware/auth.js';
import { requireEntityContext } from '../../middleware/tenant-context.js';
import { parseRequest, isoDate } from '../../utils/request-validation.js';
import { withIdempotencyLock } from '../../services/idempotency.js';
import { TaxRefused, TaxSummaryOut, TaxTransactionOut } from './tax-schemas.js';
import { foreignRecordProblem, taxCodeDateProblem } from '../../services/company-records.js';

/**
 * Tax transactions: what tax a document carried, by tax code, kept for tax
 * returns. The amounts are recorded as given (working out Lebanese rates is
 * for the tax reviewer, PD-007); the tax code must be the company's own and in
 * effect on the transaction's date.
 */

const dateSchema = isoDate;
// Decimal strings kept exact, or JSON numbers as before (gap G-14).
const amount = decimal;

const TaxTransactionSchema = z.object({
  taxCodeId: z.string().uuid(),
  transactionDate: dateSchema,
  documentType: z.enum(['SALE', 'PURCHASE', 'PAYMENT', 'ADJUSTMENT']),
  documentId: z.string().uuid().optional(),
  documentNumber: z.string().trim().max(100).optional(),
  taxableAmount: amount(),
  taxAmount: amount('nonnegative'),
  direction: z.enum(['OUTPUT', 'INPUT', 'WHT']),
  idempotencyKey: z.string().min(1).max(255),
});

const Params = z.object({ entityId: z.string().uuid() });
const Window = z.object({ dateFrom: dateSchema.optional(), dateTo: dateSchema.optional() })
  .refine((w) => !w.dateFrom || !w.dateTo || w.dateFrom <= w.dateTo, 'dateFrom is after dateTo');

export async function taxRoutes(fastify: FastifyInstance) {
  fastify.post('/entities/:entityId/tax-transactions', {
    schema: { body: TaxTransactionSchema, response: { 200: TaxTransactionOut, 201: TaxTransactionOut, ...TaxRefused } },
    preHandler: [requireEntityContext, requirePermission('tax.transaction.create')],
  }, async (request: FastifyRequest, reply: FastifyReply) => {
    const { entityId } = parseRequest(Params, request.params, 'params');
    const body = (request.body as z.output<typeof TaxTransactionSchema>);
    const foreign = await foreignRecordProblem(fastify.pg, entityId, [['taxCode', body.taxCodeId]]);
    if (foreign) return reply.code(400).send(foreign);
    const dated = await taxCodeDateProblem(fastify.pg, entityId, [body.taxCodeId], body.transactionDate);
    if (dated) return reply.code(400).send(dated);
    // The same request arriving twice at once: the second waits, then finds the first's record.
    return withIdempotencyLock(fastify.pg, 'tax_transaction', entityId, body.idempotencyKey, async () => {
      const existing = await fastify.pg.query(
        'SELECT id FROM tax_transaction WHERE legal_entity_id = $1 AND idempotency_key = $2', [entityId, body.idempotencyKey]
      );
      if (existing.rows.length > 0) return reply.code(200).send(existing.rows[0]);
      const result = await fastify.pg.query(
        `INSERT INTO tax_transaction (tenant_id, legal_entity_id, tax_code_id, transaction_date, document_type,
           document_id, document_number, taxable_amount, tax_amount, direction, status, idempotency_key, created_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'RECORDED',$11,$12)
         RETURNING id, document_type, taxable_amount, tax_amount, direction, status`,
        [request.tenantContext!.tenantId, entityId, body.taxCodeId, body.transactionDate, body.documentType,
          body.documentId ?? null, body.documentNumber || null, body.taxableAmount, body.taxAmount,
          body.direction, body.idempotencyKey, request.tenantContext!.userId]
      );
      return reply.code(201).send(result.rows[0]);
    });
  });

  // Totals by direction, and by tax code within each direction, over the dates given.
  fastify.get('/entities/:entityId/tax-summary', {
    schema: { querystring: Window, response: { 200: TaxSummaryOut } },
    preHandler: [requireEntityContext, requirePermission('tax.report.read')],
  }, async (request: FastifyRequest) => {
    const { entityId } = parseRequest(Params, request.params, 'params');
    const { dateFrom, dateTo } = parseRequest(Window, request.query ?? {}, 'query');
    const byCode = await fastify.pg.query(
      `SELECT t.direction, c.id AS tax_code_id, c.code AS tax_code, c.name_en, c.name_ar, c.rate, c.reporting_box,
              SUM(t.taxable_amount) AS taxable_amount, SUM(t.tax_amount) AS tax_amount, COUNT(*)::int AS transactions
         FROM tax_transaction t JOIN tax_code c ON c.id = t.tax_code_id
        WHERE t.legal_entity_id = $1
          AND ($2::date IS NULL OR t.transaction_date >= $2::date)
          AND ($3::date IS NULL OR t.transaction_date <= $3::date)
        GROUP BY t.direction, c.id
        ORDER BY t.direction, c.code`,
      [entityId, dateFrom ?? null, dateTo ?? null]
    );
    const summary = await fastify.pg.query(
      `SELECT direction, COALESCE(SUM(taxable_amount), 0) AS taxable_amount, COALESCE(SUM(tax_amount), 0) AS tax_amount
         FROM tax_transaction
        WHERE legal_entity_id = $1
          AND ($2::date IS NULL OR transaction_date >= $2::date)
          AND ($3::date IS NULL OR transaction_date <= $3::date)
        GROUP BY direction
        ORDER BY direction`,
      [entityId, dateFrom ?? null, dateTo ?? null]
    );
    return { summary: summary.rows, byCode: byCode.rows };
  });

}
