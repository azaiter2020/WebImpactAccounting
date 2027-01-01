import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import { Money } from '@impact-erp/domain';
import { requirePermission } from '../../middleware/auth.js';
import { requireEntityContext } from '../../middleware/tenant-context.js';
import { parseRequest, orEmptyBody, isoDate } from '../../utils/request-validation.js';
import { lockIdempotencyKey } from '../../services/idempotency.js';
import { RefusalSchema, refusal } from '../../utils/refusal.js';
import { Refusal } from '../ar-ap-cash/document-posting.js';
import { opportunityProblem } from '../crm/routes.js';
import { takeSeriesNumber } from '../ar-ap-cash/document-series.js';
import { OrderLineSchema, orderTotals, referenceProblem } from './orders.js';
import { AcceptedOut, EmailStateOut, OrderRefused, QuotationDetailOut, QuotationListOut, QuotationRefOut } from './order-schemas.js';
import { quotationEmail } from './quotation-email.js';
import { attachment, makePdf } from '../ar-ap-cash/pdf-reply.js';
import { tradePdf } from './order-pdf.js';
import { BUSINESS_TODAY_SQL } from '../../utils/business-day.js';

/**
 * Sales quotations: an offer to a customer of items at prices, valid until a
 * date. It posts nothing. Drafted, then sent; accepted (making a sales order
 * with the same lines in the same transaction), declined or cancelled. An
 * open quotation (draft or sent) can change; one past its valid-until date is
 * expired and can't be accepted until the date is moved on.
 */

const dateSchema = isoDate;
const QuotationSchema = z.object({
  customerId: z.string().uuid(),
  /** Empty: the next number of the company's series (an error without one); on a change, the number stays. */
  quotationNumber: z.string().trim().max(100).default(''),
  quotationDate: dateSchema,
  validUntil: dateSchema,
  currency: z.string().length(3).transform((c) => c.toUpperCase()),
  note: z.string().trim().max(2000).optional(),
  lines: z.array(OrderLineSchema).min(1).max(500),
  idempotencyKey: z.string().min(1).max(255),
  /** The customer's opportunity it is made for (crm/routes.ts). */
  opportunityId: z.string().uuid().optional(),
});
const ChangeSchema = QuotationSchema.omit({ idempotencyKey: true, opportunityId: true });
const AcceptSchema = z.object({
  /** Empty: the next number of the sales order series. */
  orderNumber: z.string().trim().max(100).default(''),
  orderDate: dateSchema,
  idempotencyKey: z.string().min(1).max(255),
});
const EmailBody = z.object({ language: z.enum(['en', 'ar']).default('en') });
const Params = z.object({ entityId: z.string().uuid() });
const QuotationParams = z.object({ entityId: z.string().uuid(), quotationId: z.string().uuid() });

type Body = z.infer<typeof ChangeSchema>;
type Outcome = { status: number; body: Record<string, unknown> };
const OPEN = ['DRAFT', 'SENT'];

/** Open (draft or sent) and past its valid-until date on `day`. */
export function quotationExpired(q: { status: string; valid_until: string }, day: string): boolean {
  return OPEN.includes(q.status) && q.valid_until < day;
}

const SELECT = `SELECT q.id, q.quotation_number, q.quotation_date::text AS quotation_date, q.valid_until::text AS valid_until, q.currency,
                       q.subtotal::text AS subtotal, q.tax_amount::text AS tax_amount, q.total_amount::text AS total_amount, q.note, q.status,
                       q.customer_id AS party_id, c.name AS party_name, c.code AS party_code, q.sales_order_id, so.order_number AS sales_order_number,
                       q.sent_at, q.decided_at, q.created_at,
                       (q.status IN ('DRAFT', 'SENT') AND q.valid_until < ${BUSINESS_TODAY_SQL}) AS expired
                  FROM sales_quotation q
                  JOIN customer c ON c.id = q.customer_id
                  LEFT JOIN sales_order so ON so.id = q.sales_order_id`;

export async function salesQuotationRoutes(fastify: FastifyInstance) {
  /** The quotation's totals, or why it can't be taken: what create and change both check before writing. */
  async function checkQuotation(request: FastifyRequest, entityId: string, body: Body) {
    if (body.validUntil < body.quotationDate) {
      return { refused: { status: 400, body: refusal('quotation_valid_before_date', 'The quotation must be valid at least until its own date') } };
    }
    const { lineAmounts, subtotal, taxAmount, total } = orderTotals(body.lines);
    for (const [index, line] of lineAmounts.entries()) {
      if (Money.lt(line.net, 0)) {
        return { refused: { status: 400, body: refusal('order_discount_exceeds_line', `Line ${index + 1}: the discount is more than the line's amount`, { line: index + 1 }) } };
      }
    }
    const problem = await referenceProblem(fastify.pg, request.tenantContext!.tenantId, entityId, 'sales', body.customerId, body.currency, body.lines);
    if (problem) return { refused: { status: problem.status, body: problem.body } };
    return { lineAmounts, subtotal, taxAmount, total };
  }

  async function insertLines(client: PoolClient, table: 'sales_quotation_line' | 'sales_order_line', parentId: string,
    tenantId: string, entityId: string, lines: Array<{ itemId: string; warehouseId: string | null; quantity: string; unitPrice: string; discountAmount: string; taxAmount: string; lineTotal: string }>) {
    for (const [index, line] of lines.entries()) {
      const values = [parentId, index + 1, line.itemId, line.warehouseId, line.quantity, line.unitPrice, line.taxAmount, line.lineTotal, line.discountAmount];
      await client.query(table === 'sales_quotation_line'
        ? `INSERT INTO sales_quotation_line (quotation_id, line_number, item_id, warehouse_id, quantity, unit_price, tax_amount, line_total, discount_amount, tenant_id, legal_entity_id)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`
        : `INSERT INTO sales_order_line (order_id, line_number, item_id, warehouse_id, quantity, unit_price, tax_amount, line_total, discount_amount)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
      table === 'sales_quotation_line' ? [...values, tenantId, entityId] : values);
    }
  }

  const linesOf = (body: Body, amounts: ReturnType<typeof orderTotals>['lineAmounts']) => body.lines.map((l, i) => ({
    itemId: l.itemId, warehouseId: l.warehouseId ?? null, quantity: Money.toString(l.quantity, 6), unitPrice: Money.toString(l.unitPrice),
    discountAmount: Money.toString(l.discountAmount), taxAmount: Money.toString(amounts[i]!.tax), lineTotal: Money.toString(amounts[i]!.total),
  }));

  const numberTaken = (error: unknown, constraint: string, code: string, number: string, words: string) => {
    const e = error as { code?: string; constraint?: string };
    return e.code === '23505' && e.constraint === constraint ? refusal(code, words, { number }) : null;
  };
  const quotationNumberTaken = (error: unknown, number: string) =>
    numberTaken(error, 'sales_quotation_number_key', 'quotation_number_taken', number, `Quotation ${number} already exists`);

  /** Lock an open quotation of the company, or the refusal to send. */
  async function lockOpen(client: PoolClient, entityId: string, quotationId: string): Promise<{ q: { id: string; quotation_number: string; status: string; valid_until: string } } | { refused: Outcome }> {
    const q = (await client.query(
      `SELECT id, quotation_number, status, valid_until::text AS valid_until FROM sales_quotation WHERE id = $1 AND legal_entity_id = $2 FOR UPDATE`,
      [quotationId, entityId]
    )).rows[0] as { id: string; quotation_number: string; status: string; valid_until: string } | undefined;
    if (!q) return { refused: { status: 404, body: refusal('quotation_not_found', 'Quotation not found') } };
    if (!OPEN.includes(q.status)) {
      return { refused: { status: 409, body: refusal('quotation_not_open', `Quotation ${q.quotation_number} is ${q.status.toLowerCase()} already`,
        { number: q.quotation_number, status: q.status }) } };
    }
    return { q };
  }

  async function readQuotation(entityId: string, quotationId: string) {
    const header = (await fastify.pg.query(`${SELECT} WHERE q.id = $1 AND q.legal_entity_id = $2`, [quotationId, entityId])).rows[0];
    if (!header) return null;
    const lines = (await fastify.pg.query(
      `SELECT l.line_number, l.item_id, i.code AS item_code, i.name AS item_name, l.warehouse_id, l.quantity::text AS quantity, l.unit_price::text AS unit_price,
              l.discount_amount::text AS discount_amount, l.tax_amount::text AS tax_amount, l.line_total::text AS line_total
         FROM sales_quotation_line l JOIN item i ON i.id = l.item_id
        WHERE l.quotation_id = $1 ORDER BY l.line_number`, [quotationId]
    )).rows;
    return { ...header, email: await quotationEmailState(quotationId), lines };
  }

  /** The quotation's latest email (to, at, by, language, outbox status), or null when never emailed. */
  async function quotationEmailState(quotationId: string) {
    const row = (await fastify.pg.query(
      `SELECT q.emailed_to, q.emailed_at, q.emailed_by, q.email_language, m.status,
              COALESCE(NULLIF(trim(concat_ws(' ', u.profile->>'firstName', u.profile->>'lastName')), ''), u.email) AS by_name
       FROM sales_quotation q LEFT JOIN "user" u ON u.id = q.emailed_by LEFT JOIN email_message m ON m.id = q.email_message_id
       WHERE q.id = $1 AND q.emailed_to IS NOT NULL`, [quotationId]
    )).rows[0];
    if (!row) return null;
    return { to: row.emailed_to as string, at: new Date(row.emailed_at).toISOString(), by: { id: row.emailed_by as string, name: (row.by_name ?? '') as string },
      language: (row.email_language ?? 'en') as 'en' | 'ar', status: (row.status ?? null) as string | null };
  }

  fastify.get('/entities/:entityId/sales-quotations', {
    schema: { response: { 200: QuotationListOut } },
    preHandler: [requireEntityContext, requirePermission('sales.quotation.read')],
  }, async (request: FastifyRequest) => {
    const { entityId } = parseRequest(Params, request.params, 'params');
    const rows = (await fastify.pg.query(`${SELECT} WHERE q.legal_entity_id = $1 ORDER BY q.quotation_date DESC, q.created_at DESC LIMIT 500`, [entityId])).rows;
    return { quotations: rows };
  });

  fastify.get('/entities/:entityId/sales-quotations/:quotationId', {
    schema: { response: { 200: QuotationDetailOut, ...OrderRefused } },
    preHandler: [requireEntityContext, requirePermission('sales.quotation.read')],
  }, async (request: FastifyRequest, reply: FastifyReply) => {
    const { entityId, quotationId } = parseRequest(QuotationParams, request.params, 'params');
    const quotation = await readQuotation(entityId, quotationId);
    if (!quotation) return reply.code(404).send(refusal('quotation_not_found', 'Quotation not found'));
    return quotation;
  });

  fastify.post('/entities/:entityId/sales-quotations', {
    schema: { body: QuotationSchema, response: { 200: QuotationRefOut, 201: QuotationRefOut, ...OrderRefused } },
    preHandler: [requireEntityContext, requirePermission('sales.quotation.create')],
  }, async (request: FastifyRequest, reply: FastifyReply) => {
    const { entityId } = parseRequest(Params, request.params, 'params');
    const body = (request.body as z.output<typeof QuotationSchema>);
    const checked = await checkQuotation(request, entityId, body);
    if ('refused' in checked) return reply.code(checked.refused.status).send(checked.refused.body);
    const { tenantId, userId } = request.tenantContext!;
    try {
      const created = await fastify.pg.transaction(async (client: PoolClient) => {
        await lockIdempotencyKey(client, 'sales_quotation', entityId, body.idempotencyKey);
        const existing = (await client.query('SELECT id, quotation_number, status FROM sales_quotation WHERE legal_entity_id = $1 AND idempotency_key = $2',
          [entityId, body.idempotencyKey])).rows[0];
        if (existing) return existing;
        const mismatch = body.opportunityId ? await opportunityProblem(client, entityId, body.opportunityId, body.customerId) : null;
        if (mismatch) throw mismatch;
        const number = body.quotationNumber || await takeSeriesNumber(client, entityId, 'SALES_QUOTATION', body.quotationDate);
        if (!number) throw new Refusal(400, refusal('quotation_number_needed', 'Give the quotation a number: the company has no numbering series for quotations'));
        const header = (await client.query(
          `INSERT INTO sales_quotation (tenant_id, legal_entity_id, customer_id, quotation_number, quotation_date, valid_until, currency,
             subtotal, tax_amount, total_amount, note, idempotency_key, created_by, opportunity_id)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14) RETURNING id, quotation_number, status`,
          [tenantId, entityId, body.customerId, number, body.quotationDate, body.validUntil, body.currency,
            Money.toString(checked.subtotal), Money.toString(checked.taxAmount), Money.toString(checked.total), body.note || null, body.idempotencyKey, userId, body.opportunityId ?? null]
        )).rows[0];
        await insertLines(client, 'sales_quotation_line', header.id, tenantId, entityId, linesOf(body, checked.lineAmounts));
        return header;
      });
      return reply.code(201).send(created);
    } catch (error) {
      if (error instanceof Refusal) return reply.code(error.status).send(error.body);
      const taken = quotationNumberTaken(error, body.quotationNumber);
      if (taken) return reply.code(409).send(taken);
      throw error;
    }
  });

  // Change an open quotation (draft or sent): header and lines replaced as a whole; a sent one stays sent.
  fastify.put('/entities/:entityId/sales-quotations/:quotationId', {
    schema: { body: ChangeSchema, response: { 200: QuotationRefOut, ...OrderRefused } },
    preHandler: [requireEntityContext, requirePermission('sales.quotation.create')],
  }, async (request: FastifyRequest, reply: FastifyReply) => {
    const { entityId, quotationId } = parseRequest(QuotationParams, request.params, 'params');
    const body = (request.body as z.output<typeof ChangeSchema>);
    const checked = await checkQuotation(request, entityId, body);
    if ('refused' in checked) return reply.code(checked.refused.status).send(checked.refused.body);
    const { tenantId } = request.tenantContext!;
    try {
      const outcome: Outcome = await fastify.pg.transaction(async (client: PoolClient) => {
        const open = await lockOpen(client, entityId, quotationId);
        if ('refused' in open) return open.refused;
        await client.query(
          `UPDATE sales_quotation SET customer_id = $2, quotation_number = COALESCE(NULLIF($3, ''), quotation_number), quotation_date = $4, valid_until = $5, currency = $6,
             subtotal = $7, tax_amount = $8, total_amount = $9, note = $10,
             -- An opportunity is one customer's: a quotation moved to another leaves it.
             opportunity_id = CASE WHEN customer_id = $2 THEN opportunity_id END, updated_at = now() WHERE id = $1`,
          [quotationId, body.customerId, body.quotationNumber, body.quotationDate, body.validUntil, body.currency,
            Money.toString(checked.subtotal), Money.toString(checked.taxAmount), Money.toString(checked.total), body.note || null]
        );
        await client.query('DELETE FROM sales_quotation_line WHERE quotation_id = $1', [quotationId]);
        await insertLines(client, 'sales_quotation_line', quotationId, tenantId, entityId, linesOf(body, checked.lineAmounts));
        return { status: 200, body: { id: quotationId, quotation_number: body.quotationNumber || open.q.quotation_number, status: open.q.status } };
      });
      return reply.code(outcome.status).send(outcome.body);
    } catch (error) {
      const taken = quotationNumberTaken(error, body.quotationNumber);
      if (taken) return reply.code(409).send(taken);
      throw error;
    }
  });

  // Mark sent (a draft only), declined or cancelled (draft or sent).
  for (const [action, to] of [['send', 'SENT'], ['decline', 'DECLINED'], ['cancel', 'CANCELLED']] as const) {
    fastify.post(`/entities/:entityId/sales-quotations/:quotationId/${action}`, {
      schema: { response: { 200: QuotationRefOut, ...OrderRefused } },
      preHandler: [requireEntityContext, requirePermission('sales.quotation.create')],
    }, async (request: FastifyRequest, reply: FastifyReply) => {
      const { entityId, quotationId } = parseRequest(QuotationParams, request.params, 'params');
      const outcome: Outcome = await fastify.pg.transaction(async (client: PoolClient) => {
        const open = await lockOpen(client, entityId, quotationId);
        if ('refused' in open) return open.refused;
        if (action === 'send' && open.q.status !== 'DRAFT') {
          return { status: 409, body: refusal('quotation_not_open', `Quotation ${open.q.quotation_number} is sent already`,
            { number: open.q.quotation_number, status: open.q.status }) };
        }
        await client.query(
          `UPDATE sales_quotation SET status = $2, ${action === 'send' ? 'sent_at' : 'decided_at'} = now(), updated_at = now() WHERE id = $1`,
          [quotationId, to]
        );
        return { status: 200, body: { id: quotationId, quotation_number: open.q.quotation_number, status: to } };
      });
      return reply.code(outcome.status).send(outcome.body);
    });
  }

  // Accept: a sales order with the quotation's lines, made in the same transaction; the quotation then names it.
  fastify.post('/entities/:entityId/sales-quotations/:quotationId/accept', {
    schema: { body: AcceptSchema, response: { 200: AcceptedOut, ...OrderRefused } },
    preHandler: [requireEntityContext, requirePermission('sales.quotation.create'), requirePermission('sales.order.create')],
  }, async (request: FastifyRequest, reply: FastifyReply) => {
    const { entityId, quotationId } = parseRequest(QuotationParams, request.params, 'params');
    const body = (request.body as z.output<typeof AcceptSchema>);
    const { tenantId, userId } = request.tenantContext!;
    try {
      const outcome: Outcome = await fastify.pg.transaction(async (client: PoolClient) => {
        // Asked again with the same key: the order already made.
        const again = (await client.query(
          `SELECT o.id, o.order_number FROM sales_order o JOIN sales_quotation q ON q.sales_order_id = o.id
            WHERE q.id = $1 AND o.legal_entity_id = $2 AND o.idempotency_key = $3`, [quotationId, entityId, body.idempotencyKey]
        )).rows[0];
        if (again) return { status: 200, body: { id: quotationId, status: 'ACCEPTED', salesOrderId: again.id, orderNumber: again.order_number } };
        const open = await lockOpen(client, entityId, quotationId);
        if ('refused' in open) return open.refused;
        const number = open.q.quotation_number;
        if (body.orderDate > open.q.valid_until) {
          return { status: 409, body: refusal('quotation_expired', `Quotation ${number} was valid until ${open.q.valid_until}: change its date to accept it`,
            { number, validUntil: open.q.valid_until }) };
        }
        const q = (await client.query('SELECT customer_id, currency, subtotal, tax_amount, total_amount FROM sales_quotation WHERE id = $1', [quotationId])).rows[0];
        const lines = (await client.query(
          `SELECT item_id, warehouse_id, quantity::text AS quantity, unit_price::text AS unit_price, discount_amount::text AS discount_amount,
                  tax_amount::text AS tax_amount, line_total::text AS line_total
             FROM sales_quotation_line WHERE quotation_id = $1 ORDER BY line_number`, [quotationId]
        )).rows as Array<{ item_id: string; warehouse_id: string | null; quantity: string; unit_price: string; discount_amount: string; tax_amount: string; line_total: string }>;
        // The customer, items and currency must still be usable.
        const problem: Refusal | null = await referenceProblem(fastify.pg, tenantId, entityId, 'sales', q.customer_id, String(q.currency).trim(),
          lines.map((l) => (l.warehouse_id ? { itemId: l.item_id, warehouseId: l.warehouse_id } : { itemId: l.item_id })));
        if (problem) return { status: problem.status, body: problem.body };
        await lockIdempotencyKey(client, 'sales_order', entityId, body.idempotencyKey);
        const orderNumber = body.orderNumber || await takeSeriesNumber(client, entityId, 'SALES_ORDER', body.orderDate);
        if (!orderNumber) return { status: 400, body: refusal('order_number_needed', 'Give the order a number: the company has no numbering series for it') };
        const order = (await client.query(
          `INSERT INTO sales_order (tenant_id, legal_entity_id, customer_id, order_number, order_date, currency, subtotal, tax_amount, total_amount,
             status, idempotency_key, created_by)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,'DRAFT',$10,$11) RETURNING id, order_number`,
          [tenantId, entityId, q.customer_id, orderNumber, body.orderDate, q.currency, q.subtotal, q.tax_amount, q.total_amount, body.idempotencyKey, userId]
        )).rows[0];
        await insertLines(client, 'sales_order_line', order.id, tenantId, entityId, lines.map((l) => ({
          itemId: l.item_id, warehouseId: l.warehouse_id, quantity: l.quantity, unitPrice: l.unit_price, discountAmount: l.discount_amount,
          taxAmount: l.tax_amount, lineTotal: l.line_total,
        })));
        await client.query(`UPDATE sales_quotation SET status = 'ACCEPTED', sales_order_id = $2, decided_at = now(), updated_at = now() WHERE id = $1`,
          [quotationId, order.id]);
        return { status: 200, body: { id: quotationId, status: 'ACCEPTED', salesOrderId: order.id, orderNumber: order.order_number } };
      });
      return reply.code(outcome.status).send(outcome.body);
    } catch (error) {
      const taken = numberTaken(error, 'sales_order_legal_entity_id_order_number_key', 'order_number_taken', body.orderNumber, `Order ${body.orderNumber} already exists`);
      if (taken) return reply.code(409).send(taken);
      throw error;
    }
  });

  // Email an open quotation to the customer's address (no other), in English or Arabic, with the quotation
  // as a PDF in that language (order-pdf.ts); a draft becomes sent.
  fastify.post('/entities/:entityId/sales-quotations/:quotationId/email', {
    schema: { body: orEmptyBody(EmailBody), response: { 200: EmailStateOut, ...OrderRefused, 503: RefusalSchema } },
    preHandler: [requireEntityContext, requirePermission('sales.quotation.create')],
  }, async (request: FastifyRequest, reply: FastifyReply) => {
    const { entityId, quotationId } = parseRequest(QuotationParams, request.params, 'params');
    const { language } = (request.body as z.output<typeof EmailBody>);
    const { tenantId, userId } = request.tenantContext!;
    const outcome: Outcome | null = await fastify.pg.transaction(async (client: PoolClient) => {
      const open = await lockOpen(client, entityId, quotationId);
      if ('refused' in open) return open.refused;
      const q = (await client.query(
        `SELECT q.quotation_number, q.quotation_date::text AS quotation_date, q.valid_until::text AS valid_until, q.currency, q.note,
                q.subtotal::text AS subtotal, q.tax_amount::text AS tax_amount, q.total_amount::text AS total_amount, c.name, c.name_ar, c.email
           FROM sales_quotation q JOIN customer c ON c.id = q.customer_id WHERE q.id = $1`, [quotationId]
      )).rows[0];
      const last = await quotationEmailState(quotationId);
      if (last?.status === 'PENDING') {
        return { status: 409, body: refusal('quotation_email_pending', `Quotation ${q.quotation_number} is already on its way to ${last.to}`,
          { number: q.quotation_number, email: last.to }) };
      }
      const to = String(q.email ?? '').trim();
      if (!to) return { status: 400, body: refusal('customer_no_email', `${q.name} has no email address: add one on the customer first`, { name: q.name }) };
      const seller = (await client.query(
        "SELECT COALESCE(NULLIF(legal_name, ''), name) AS name, NULLIF(tax_id, '') AS tax_id FROM legal_entity WHERE id = $1", [entityId]
      )).rows[0] as { name: string; tax_id: string | null };
      const lines = (await client.query(
        `SELECT i.code, i.name, l.quantity::text AS quantity, l.unit_price::text AS unit_price, l.discount_amount::text AS discount_amount,
                l.tax_amount::text AS tax_amount, l.line_total::text AS line_total
           FROM sales_quotation_line l JOIN item i ON i.id = l.item_id WHERE l.quotation_id = $1 ORDER BY l.line_number`, [quotationId]
      )).rows;
      const email = quotationEmail({
        language, seller: { name: seller.name, taxId: seller.tax_id }, customer: { name: q.name, nameAr: q.name_ar },
        quotation: { number: q.quotation_number, date: q.quotation_date, validUntil: q.valid_until, currency: String(q.currency).trim(),
          subtotal: q.subtotal, tax: q.tax_amount, total: q.total_amount, note: q.note },
        lines: lines.map((l) => ({ item: `${l.code} ${l.name}`, quantity: l.quantity, unitPrice: l.unit_price, discount: l.discount_amount, taxAmount: l.tax_amount, lineTotal: l.line_total })),
        attached: true,
      });
      // The quotation itself, as a PDF in the email's language.
      const pdf = await makePdf(request, () => tradePdf(client, 'quotation', entityId, quotationId, language));
      if ('refused' in pdf) return { status: 503, body: pdf.refused };
      const message = (await client.query(
        `INSERT INTO email_message (tenant_id, user_id, kind, to_address, subject, body_text, attachments)
         VALUES ($1, $2, 'customer_quotation', $3, $4, $5, $6) RETURNING id`,
        [tenantId, userId, to, email.subject, email.text, attachment(pdf.made)]
      )).rows[0];
      await client.query(
        `UPDATE sales_quotation SET email_message_id = $2, emailed_to = $3, emailed_at = now(), emailed_by = $4, email_language = $5,
           status = 'SENT', sent_at = COALESCE(sent_at, now()), updated_at = now() WHERE id = $1`,
        [quotationId, message.id, to, userId, language]
      );
      return null;
    });
    if (outcome) return reply.code(outcome.status).send(outcome.body);
    return quotationEmailState(quotationId);
  });
}
