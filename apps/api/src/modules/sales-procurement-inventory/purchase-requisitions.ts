import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import { takeSeriesNumber } from '../ar-ap-cash/document-series.js';
import { Money } from '@impact-erp/domain';
import { decimal } from '../../utils/decimal.js';
import { requirePermission } from '../../middleware/auth.js';
import { requireEntityContext } from '../../middleware/tenant-context.js';
import { parseRequest, orEmptyBody, isoDate } from '../../utils/request-validation.js';
import { lockIdempotencyKey } from '../../services/idempotency.js';
import { refusal } from '../../utils/refusal.js';
import { Refusal } from '../ar-ap-cash/document-posting.js';
import { RequisitionDetailOut, RequisitionListOut, RequisitionOrderedOut, RequisitionRefOut, RequisitionRefused } from './order-schemas.js';
import { orderTotals, referenceProblem } from './orders.js';

/**
 * Purchase requisitions: a request to buy items, posting nothing. The
 * requester drafts and submits it; someone else approves or rejects it
 * (never the requester, nor anyone who changed it); purchasing turns an approved one into a draft
 * purchase order, choosing the supplier and prices then (the estimates by
 * default). Draft, submitted or approved requisitions may be cancelled.
 */

const dateSchema = isoDate;
const LineSchema = z.object({
  itemId: z.string().uuid(),
  warehouseId: z.string().uuid().optional(),
  quantity: decimal('positive', 6),
  estimatedPrice: decimal('nonnegative').optional(),
});
const RequisitionSchema = z.object({
  /** Empty: the next number of the requisition series (an error without one); on a change, the number stays. */
  requisitionNumber: z.string().trim().max(100).default(''),
  requestDate: dateSchema,
  neededBy: dateSchema.optional(),
  purpose: z.string().trim().max(2000).optional(),
  suggestedSupplierId: z.string().uuid().optional(),
  currency: z.string().length(3).transform((c) => c.toUpperCase()),
  lines: z.array(LineSchema).min(1).max(500),
  idempotencyKey: z.string().min(1).max(255),
});
const ChangeSchema = RequisitionSchema.omit({ idempotencyKey: true });
const DecisionSchema = z.object({ note: z.string().trim().max(2000).optional() });
const OrderSchema = z.object({
  supplierId: z.string().uuid(),
  /** Empty: the next number of the purchase order series. */
  orderNumber: z.string().trim().max(100).default(''),
  orderDate: dateSchema,
  currency: z.string().length(3).transform((c) => c.toUpperCase()),
  /** Price and tax per requisition line (by line number); a line left out takes its estimate and no tax. */
  prices: z.array(z.object({ line: z.number().int().positive(), unitPrice: decimal('nonnegative'), taxAmount: decimal('nonnegative').default('0') })).max(500).default([]),
  idempotencyKey: z.string().min(1).max(255),
});
const Params = z.object({ entityId: z.string().uuid() });
const RequisitionParams = z.object({ entityId: z.string().uuid(), requisitionId: z.string().uuid() });

type Body = z.infer<typeof ChangeSchema>;
type Outcome = { status: number; body: Record<string, unknown> };
type Header = { id: string; requisition_number: string; status: string; created_by: string; edited_by: string[] };

/** The estimate: each line's quantity x estimated price, rounded, added up (lines with no estimate count nothing). */
export function estimatedTotal(lines: Array<{ quantity: string; estimatedPrice?: string | undefined }>): string {
  return Money.toString(Money.sum(lines.map((l) => (l.estimatedPrice === undefined ? Money.ZERO : Money.round(Money.mul(l.quantity, l.estimatedPrice))))));
}

const NAME = (alias: string) =>
  `COALESCE(NULLIF(trim(concat_ws(' ', ${alias}.profile->>'firstName', ${alias}.profile->>'lastName')), ''), ${alias}.email)`;
const SELECT = `SELECT r.id, r.requisition_number, r.request_date::text AS request_date, r.needed_by::text AS needed_by, r.purpose, r.currency,
                       r.estimated_total::text AS estimated_total, r.status, r.suggested_supplier_id, s.name AS suggested_supplier_name,
                       r.created_by AS requested_by_id, r.edited_by AS edited_by_ids, ${NAME('ru')} AS requested_by, r.created_at, r.submitted_at,
                       r.decided_by AS decided_by_id, ${NAME('du')} AS decided_by, r.decided_at, r.decision_note,
                       r.purchase_order_id, po.order_number AS purchase_order_number
                  FROM purchase_requisition r
                  JOIN "user" ru ON ru.id = r.created_by
                  LEFT JOIN "user" du ON du.id = r.decided_by
                  LEFT JOIN supplier s ON s.id = r.suggested_supplier_id
                  LEFT JOIN purchase_order po ON po.id = r.purchase_order_id`;

export async function purchaseRequisitionRoutes(fastify: FastifyInstance) {
  async function checkRequisition(request: FastifyRequest, entityId: string, body: Body): Promise<Outcome | null> {
    if (body.neededBy && body.neededBy < body.requestDate) {
      return { status: 400, body: refusal('requisition_needed_before_date', 'The date needed must not be before the request date') };
    }
    const problem = await referenceProblem(fastify.pg, request.tenantContext!.tenantId, entityId, 'purchase', body.suggestedSupplierId ?? null, body.currency, body.lines);
    return problem ? { status: problem.status, body: problem.body } : null;
  }

  async function insertLines(client: PoolClient, requisitionId: string, tenantId: string, entityId: string, lines: Body['lines']) {
    for (const [index, line] of lines.entries()) {
      await client.query(
        `INSERT INTO purchase_requisition_line (tenant_id, legal_entity_id, requisition_id, line_number, item_id, warehouse_id, quantity, estimated_price)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
        [tenantId, entityId, requisitionId, index + 1, line.itemId, line.warehouseId ?? null, line.quantity, line.estimatedPrice ?? null]
      );
    }
  }

  async function lockRequisition(client: PoolClient, entityId: string, id: string): Promise<Header | null> {
    return (await client.query(
      'SELECT id, requisition_number, status, created_by, edited_by FROM purchase_requisition WHERE id = $1 AND legal_entity_id = $2 FOR UPDATE', [id, entityId]
    )).rows[0] ?? null;
  }

  const notFound = { status: 404, body: refusal('requisition_not_found', 'Requisition not found') };
  const wrongStatus = (r: Header) => ({ status: 409, body: refusal('requisition_wrong_status', `Requisition ${r.requisition_number} is ${r.status.toLowerCase()}`,
    { number: r.requisition_number, status: r.status }) });
  const numberTaken = (error: unknown, number: string) => {
    const e = error as { code?: string; constraint?: string };
    return e.code === '23505' && e.constraint === 'purchase_requisition_number_key'
      ? refusal('requisition_number_taken', `Requisition ${number} already exists`, { number }) : null;
  };

  fastify.get('/entities/:entityId/purchase-requisitions', {
    schema: { response: { 200: RequisitionListOut } },
    preHandler: [requireEntityContext, requirePermission('purchase.requisition.read')],
  }, async (request: FastifyRequest) => {
    const { entityId } = parseRequest(Params, request.params, 'params');
    return { requisitions: (await fastify.pg.query(`${SELECT} WHERE r.legal_entity_id = $1 ORDER BY r.request_date DESC, r.created_at DESC LIMIT 500`, [entityId])).rows };
  });

  fastify.get('/entities/:entityId/purchase-requisitions/:requisitionId', {
    schema: { response: { 200: RequisitionDetailOut, ...RequisitionRefused } },
    preHandler: [requireEntityContext, requirePermission('purchase.requisition.read')],
  }, async (request: FastifyRequest, reply: FastifyReply) => {
    const { entityId, requisitionId } = parseRequest(RequisitionParams, request.params, 'params');
    const header = (await fastify.pg.query(`${SELECT} WHERE r.id = $1 AND r.legal_entity_id = $2`, [requisitionId, entityId])).rows[0];
    if (!header) return reply.code(404).send(notFound.body);
    const lines = (await fastify.pg.query(
      `SELECT l.line_number, l.item_id, i.code AS item_code, i.name AS item_name, l.warehouse_id, w.code AS warehouse_code,
              l.quantity::text AS quantity, l.estimated_price::text AS estimated_price
         FROM purchase_requisition_line l JOIN item i ON i.id = l.item_id LEFT JOIN warehouse w ON w.id = l.warehouse_id
        WHERE l.requisition_id = $1 ORDER BY l.line_number`, [requisitionId]
    )).rows;
    return { ...header, lines };
  });

  fastify.post('/entities/:entityId/purchase-requisitions', {
    schema: { body: RequisitionSchema, response: { 200: RequisitionRefOut, 201: RequisitionRefOut, ...RequisitionRefused } },
    preHandler: [requireEntityContext, requirePermission('purchase.requisition.create')],
  }, async (request: FastifyRequest, reply: FastifyReply) => {
    const { entityId } = parseRequest(Params, request.params, 'params');
    const body = (request.body as z.output<typeof RequisitionSchema>);
    const problem = await checkRequisition(request, entityId, body);
    if (problem) return reply.code(problem.status).send(problem.body);
    const { tenantId, userId } = request.tenantContext!;
    try {
      const created = await fastify.pg.transaction(async (client: PoolClient) => {
        await lockIdempotencyKey(client, 'purchase_requisition', entityId, body.idempotencyKey);
        const existing = (await client.query('SELECT id, requisition_number, status FROM purchase_requisition WHERE legal_entity_id = $1 AND idempotency_key = $2',
          [entityId, body.idempotencyKey])).rows[0];
        if (existing) return existing;
        const number = body.requisitionNumber || await takeSeriesNumber(client, entityId, 'PURCHASE_REQUISITION', body.requestDate);
        if (!number) throw new Refusal(400, refusal('requisition_number_needed', 'Give the requisition a number: the company has no numbering series for requisitions'));
        const header = (await client.query(
          `INSERT INTO purchase_requisition (tenant_id, legal_entity_id, requisition_number, request_date, needed_by, purpose, suggested_supplier_id, currency,
             estimated_total, idempotency_key, created_by)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING id, requisition_number, status`,
          [tenantId, entityId, number, body.requestDate, body.neededBy ?? null, body.purpose || null, body.suggestedSupplierId ?? null,
            body.currency, estimatedTotal(body.lines), body.idempotencyKey, userId]
        )).rows[0];
        await insertLines(client, header.id, tenantId, entityId, body.lines);
        return header;
      });
      return reply.code(201).send(created);
    } catch (error) {
      if (error instanceof Refusal) return reply.code(error.status).send(error.body);
      const taken = numberTaken(error, body.requisitionNumber);
      if (taken) return reply.code(409).send(taken);
      throw error;
    }
  });

  // Change a draft: header and lines replaced as a whole.
  fastify.put('/entities/:entityId/purchase-requisitions/:requisitionId', {
    schema: { body: ChangeSchema, response: { 200: RequisitionRefOut, ...RequisitionRefused } },
    preHandler: [requireEntityContext, requirePermission('purchase.requisition.create')],
  }, async (request: FastifyRequest, reply: FastifyReply) => {
    const { entityId, requisitionId } = parseRequest(RequisitionParams, request.params, 'params');
    const body = (request.body as z.output<typeof ChangeSchema>);
    const problem = await checkRequisition(request, entityId, body);
    if (problem) return reply.code(problem.status).send(problem.body);
    const { tenantId, userId } = request.tenantContext!;
    try {
      const outcome: Outcome = await fastify.pg.transaction(async (client: PoolClient) => {
        const r = await lockRequisition(client, entityId, requisitionId);
        if (!r) return notFound;
        if (r.status !== 'DRAFT') return wrongStatus(r);
        await client.query(
          `UPDATE purchase_requisition SET requisition_number = COALESCE(NULLIF($2, ''), requisition_number), request_date = $3, needed_by = $4, purpose = $5, suggested_supplier_id = $6,
             currency = $7, estimated_total = $8, updated_at = now(),
             edited_by = CASE WHEN $9::uuid = ANY(edited_by) THEN edited_by ELSE edited_by || $9::uuid END WHERE id = $1`,
          [requisitionId, body.requisitionNumber, body.requestDate, body.neededBy ?? null, body.purpose || null, body.suggestedSupplierId ?? null,
            body.currency, estimatedTotal(body.lines), userId]
        );
        await client.query('DELETE FROM purchase_requisition_line WHERE requisition_id = $1', [requisitionId]);
        await insertLines(client, requisitionId, tenantId, entityId, body.lines);
        return { status: 200, body: { id: requisitionId, requisition_number: body.requisitionNumber || r.requisition_number, status: 'DRAFT' } };
      });
      return reply.code(outcome.status).send(outcome.body);
    } catch (error) {
      const taken = numberTaken(error, body.requisitionNumber);
      if (taken) return reply.code(409).send(taken);
      throw error;
    }
  });

  // Status changes: submit (draft), cancel (draft, submitted or approved), approve or reject (submitted, by someone other than the requester).
  const MOVES = {
    submit: { from: ['DRAFT'], to: 'SUBMITTED', permission: 'purchase.requisition.create', decides: false },
    cancel: { from: ['DRAFT', 'SUBMITTED', 'APPROVED'], to: 'CANCELLED', permission: 'purchase.requisition.create', decides: false },
    approve: { from: ['SUBMITTED'], to: 'APPROVED', permission: 'purchase.requisition.approve', decides: true },
    reject: { from: ['SUBMITTED'], to: 'REJECTED', permission: 'purchase.requisition.approve', decides: true },
  } as const;
  for (const [action, move] of Object.entries(MOVES)) {
    fastify.post(`/entities/:entityId/purchase-requisitions/:requisitionId/${action}`, {
      schema: { body: orEmptyBody(DecisionSchema), response: { 200: RequisitionRefOut, ...RequisitionRefused } },
      preHandler: [requireEntityContext, requirePermission(move.permission)],
    }, async (request: FastifyRequest, reply: FastifyReply) => {
      const { entityId, requisitionId } = parseRequest(RequisitionParams, request.params, 'params');
      const { note } = (request.body as z.output<typeof DecisionSchema>);
      const { userId } = request.tenantContext!;
      const outcome: Outcome = await fastify.pg.transaction(async (client: PoolClient) => {
        const r = await lockRequisition(client, entityId, requisitionId);
        if (!r) return notFound;
        if (!(move.from as readonly string[]).includes(r.status)) return wrongStatus(r);
        if (move.decides && r.created_by === userId) {
          return { status: 403, body: refusal('sod_own_requisition', 'You made this requisition, so someone else must approve or reject it') };
        }
        if (move.decides && r.edited_by.includes(userId)) {
          return { status: 403, body: refusal('sod_edited_requisition', 'You changed this requisition, so someone else must approve or reject it') };
        }
        if (action === 'reject' && !note) return { status: 400, body: refusal('requisition_reason_needed', 'Say why the requisition is rejected') };
        await client.query(
          `UPDATE purchase_requisition SET status = $2::text, updated_at = now(),
             submitted_at = CASE WHEN $2::text = 'SUBMITTED' THEN now() ELSE submitted_at END,
             decided_by = CASE WHEN $3::boolean THEN $4::uuid ELSE decided_by END,
             decided_at = CASE WHEN $3::boolean THEN now() ELSE decided_at END,
             decision_note = CASE WHEN $3::boolean THEN $5::text ELSE decision_note END
           WHERE id = $1`,
          [requisitionId, move.to, move.decides, userId, note || null]
        );
        return { status: 200, body: { id: requisitionId, requisition_number: r.requisition_number, status: move.to } };
      });
      return reply.code(outcome.status).send(outcome.body);
    });
  }

  // Order an approved requisition: a draft purchase order with its lines at the prices given (the estimates otherwise), in one transaction.
  fastify.post('/entities/:entityId/purchase-requisitions/:requisitionId/order', {
    schema: { body: OrderSchema, response: { 200: RequisitionOrderedOut, ...RequisitionRefused } },
    preHandler: [requireEntityContext, requirePermission('purchase.requisition.read'), requirePermission('purchase.order.create')],
  }, async (request: FastifyRequest, reply: FastifyReply) => {
    const { entityId, requisitionId } = parseRequest(RequisitionParams, request.params, 'params');
    const body = (request.body as z.output<typeof OrderSchema>);
    const { tenantId, userId } = request.tenantContext!;
    try {
      const outcome: Outcome = await fastify.pg.transaction(async (client: PoolClient) => {
        const again = (await client.query(
          `SELECT o.id, o.order_number FROM purchase_order o JOIN purchase_requisition r ON r.purchase_order_id = o.id
            WHERE r.id = $1 AND o.legal_entity_id = $2 AND o.idempotency_key = $3`, [requisitionId, entityId, body.idempotencyKey]
        )).rows[0];
        if (again) return { status: 200, body: { id: requisitionId, status: 'ORDERED', purchaseOrderId: again.id, orderNumber: again.order_number } };
        const r = await lockRequisition(client, entityId, requisitionId);
        if (!r) return notFound;
        if (r.status !== 'APPROVED') return wrongStatus(r);
        const lines = (await client.query(
          `SELECT line_number, item_id, warehouse_id, quantity::text AS quantity, estimated_price::text AS estimated_price
             FROM purchase_requisition_line WHERE requisition_id = $1 ORDER BY line_number`, [requisitionId]
        )).rows as Array<{ line_number: number; item_id: string; warehouse_id: string | null; quantity: string; estimated_price: string | null }>;
        const given = new Map(body.prices.map((p) => [p.line, p]));
        const unknown = body.prices.find((p) => !lines.some((l) => l.line_number === p.line));
        if (unknown) return { status: 400, body: refusal('requisition_line_unknown', `The requisition has no line ${unknown.line}`, { line: unknown.line }) };
        const priced = lines.map((l) => {
          const p = given.get(l.line_number);
          return { ...l, unitPrice: p?.unitPrice ?? l.estimated_price, taxAmount: p?.taxAmount ?? '0' };
        });
        const missing = priced.find((l) => l.unitPrice === null);
        if (missing) {
          return { status: 400, body: refusal('requisition_price_missing', `Line ${missing.line_number} has no estimated price: give its price`, { line: missing.line_number }) };
        }
        const orderLines = priced.map((l) => ({ itemId: l.item_id, quantity: l.quantity, unitPrice: l.unitPrice!, discountAmount: '0', taxAmount: l.taxAmount,
          ...(l.warehouse_id ? { warehouseId: l.warehouse_id } : {}) }));
        const problem = await referenceProblem(fastify.pg, tenantId, entityId, 'purchase', body.supplierId, body.currency, orderLines);
        if (problem) return { status: problem.status, body: problem.body };
        const { lineAmounts, subtotal, taxAmount, total } = orderTotals(orderLines);
        await lockIdempotencyKey(client, 'purchase_order', entityId, body.idempotencyKey);
        const orderNumber = body.orderNumber || await takeSeriesNumber(client, entityId, 'PURCHASE_ORDER', body.orderDate);
        if (!orderNumber) return { status: 400, body: refusal('order_number_needed', 'Give the order a number: the company has no numbering series for it') };
        const order = (await client.query(
          `INSERT INTO purchase_order (tenant_id, legal_entity_id, supplier_id, order_number, order_date, currency, subtotal, tax_amount, total_amount,
             status, idempotency_key, created_by)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,'DRAFT',$10,$11) RETURNING id, order_number`,
          [tenantId, entityId, body.supplierId, orderNumber, body.orderDate, body.currency, Money.toString(subtotal), Money.toString(taxAmount),
            Money.toString(total), body.idempotencyKey, userId]
        )).rows[0];
        for (const [index, line] of orderLines.entries()) {
          await client.query(
            `INSERT INTO purchase_order_line (order_id, line_number, item_id, warehouse_id, quantity, unit_price, tax_amount, line_total)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
            [order.id, index + 1, line.itemId, line.warehouseId ?? null, line.quantity, line.unitPrice,
              Money.toString(lineAmounts[index]!.tax), Money.toString(lineAmounts[index]!.total)]
          );
        }
        await client.query(`UPDATE purchase_requisition SET status = 'ORDERED', purchase_order_id = $2, updated_at = now() WHERE id = $1`, [requisitionId, order.id]);
        return { status: 200, body: { id: requisitionId, status: 'ORDERED', purchaseOrderId: order.id, orderNumber: order.order_number } };
      });
      return reply.code(outcome.status).send(outcome.body);
    } catch (error) {
      const e = error as { code?: string; constraint?: string };
      if (e.code === '23505' && e.constraint === 'purchase_order_legal_entity_id_order_number_key') {
        return reply.code(409).send(refusal('order_number_taken', `Order ${body.orderNumber} already exists`, { number: body.orderNumber }));
      }
      throw error;
    }
  });
}
