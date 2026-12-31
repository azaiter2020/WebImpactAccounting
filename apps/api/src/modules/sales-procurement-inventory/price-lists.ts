import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import { decimal } from '../../utils/decimal.js';
import { requirePermission } from '../../middleware/auth.js';
import { requireEntityContext } from '../../middleware/tenant-context.js';
import { parseRequest, isoDate } from '../../utils/request-validation.js';
import { refusal } from '../../utils/refusal.js';
import { OrderRefused, PriceListCustomerOut, PriceListDetailOut, PriceListOut, PriceListsOut, PriceLookupOut, PricesSavedOut } from './order-schemas.js';
import { referenceProblem } from './orders.js';
import { businessToday } from '../../utils/business-day.js';
import { takeSeriesNumber } from '../ar-ap-cash/document-series.js';

/**
 * Sales price lists: each item's price in one currency, from a date on. The
 * price on a day is the one with the latest valid_from on or before it. A
 * customer may follow one list; GET /price-lookup gives the prices a
 * quotation or sales order for that customer starts its lines at, when the
 * document is in the list's currency and the list is active. Lists post
 * nothing.
 */

const dateSchema = isoDate;
const ListSchema = z.object({
  /** Empty: the next code of the company's series. */
  code: z.string().trim().max(50).default(''),
  name: z.string().trim().min(1).max(255),
  currency: z.string().length(3).transform((c) => c.toUpperCase()),
});
const ChangeSchema = z.object({ name: z.string().trim().min(1).max(255).optional(), isActive: z.boolean().optional() });
const PricesSchema = z.object({
  prices: z.array(z.object({ itemId: z.string().uuid(), validFrom: dateSchema, unitPrice: decimal('nonnegative') })).min(1).max(1000),
});
const CustomerSchema = z.object({ customerId: z.string().uuid() });
const LookupQuery = z.object({ customerId: z.string().uuid(), date: dateSchema, currency: z.string().length(3).transform((c) => c.toUpperCase()) });
const DateQuery = z.object({ date: dateSchema.optional() });
const Params = z.object({ entityId: z.string().uuid() });
const ListParams = z.object({ entityId: z.string().uuid(), listId: z.string().uuid() });
const PriceParams = ListParams.extend({ priceId: z.string().uuid() });
const CustomerParams = ListParams.extend({ customerId: z.string().uuid() });

const notFound = refusal('price_list_not_found', 'Price list not found');

/** Each item's price on the day from the list (the latest valid_from on or before it). */
const PRICES_ON = `SELECT DISTINCT ON (p.item_id) p.item_id, p.unit_price::text AS unit_price, p.valid_from::text AS valid_from
                     FROM price_list_price p
                    WHERE p.price_list_id = $1 AND p.valid_from <= $2::date
                    ORDER BY p.item_id, p.valid_from DESC`;

export async function priceListRoutes(fastify: FastifyInstance) {
  const listOf = async (entityId: string, listId: string) =>
    (await fastify.pg.query('SELECT id, code, name, currency, is_active FROM price_list WHERE id = $1 AND legal_entity_id = $2', [listId, entityId])).rows[0] as
      { id: string; code: string; name: string; currency: string; is_active: boolean } | undefined;

  fastify.get('/entities/:entityId/price-lists', {
    schema: { response: { 200: PriceListsOut } },
    preHandler: [requireEntityContext, requirePermission('sales.price.read')],
  }, async (request: FastifyRequest) => {
    const { entityId } = parseRequest(Params, request.params, 'params');
    const lists = (await fastify.pg.query(
      `SELECT l.id, l.code, l.name, trim(l.currency) AS currency, l.is_active,
              (SELECT count(DISTINCT p.item_id) FROM price_list_price p WHERE p.price_list_id = l.id)::int AS item_count,
              (SELECT count(*) FROM customer c WHERE c.price_list_id = l.id)::int AS customer_count
         FROM price_list l WHERE l.legal_entity_id = $1 ORDER BY l.is_active DESC, l.code`, [entityId]
    )).rows;
    return { priceLists: lists };
  });

  fastify.post('/entities/:entityId/price-lists', {
    schema: { body: ListSchema, response: { 201: PriceListOut, ...OrderRefused } },
    preHandler: [requireEntityContext, requirePermission('sales.price.manage')],
  }, async (request: FastifyRequest, reply: FastifyReply) => {
    const { entityId } = parseRequest(Params, request.params, 'params');
    const body = (request.body as z.output<typeof ListSchema>);
    const { tenantId, userId } = request.tenantContext!;
    const problem = await referenceProblem(fastify.pg, tenantId, entityId, 'sales', null, body.currency, []);
    if (problem) return reply.code(problem.status).send(problem.body);
    try {
      const row = await fastify.pg.transaction(async (client) => {
        const code = body.code || await takeSeriesNumber(client, entityId, 'PRICE_LIST');
        return code ? (await client.query(
          `INSERT INTO price_list (tenant_id, legal_entity_id, code, name, currency, created_by) VALUES ($1,$2,$3,$4,$5,$6)
           RETURNING id, code, name, trim(currency) AS currency, is_active`,
          [tenantId, entityId, code, body.name, body.currency, userId]
        )).rows[0] : null;
      });
      if (!row) return reply.code(400).send(refusal('price_list_code_needed', 'Give the price list a code: its numbering series is stopped'));
      return reply.code(201).send(row);
    } catch (error) {
      const e = error as { code?: string; constraint?: string };
      if (e.code === '23505' && e.constraint === 'price_list_code_key') {
        return reply.code(409).send(refusal('price_list_code_taken', `Price list ${body.code} already exists`, { code: body.code }));
      }
      throw error;
    }
  });

  // Rename it, or stop or restart using it (a list no longer used gives no prices; its customers stay on it).
  fastify.patch('/entities/:entityId/price-lists/:listId', {
    schema: { body: ChangeSchema, response: { 200: PriceListOut, ...OrderRefused } },
    preHandler: [requireEntityContext, requirePermission('sales.price.manage')],
  }, async (request: FastifyRequest, reply: FastifyReply) => {
    const { entityId, listId } = parseRequest(ListParams, request.params, 'params');
    const body = (request.body as z.output<typeof ChangeSchema>);
    const row = (await fastify.pg.query(
      `UPDATE price_list SET name = COALESCE($3, name), is_active = COALESCE($4, is_active), updated_at = now()
        WHERE id = $1 AND legal_entity_id = $2 RETURNING id, code, name, trim(currency) AS currency, is_active`,
      [listId, entityId, body.name ?? null, body.isActive ?? null]
    )).rows[0];
    if (!row) return reply.code(404).send(notFound);
    return row;
  });

  // One list: every price it has held (newest first per item), the price each item has on the day, and its customers.
  fastify.get('/entities/:entityId/price-lists/:listId', {
    schema: { querystring: DateQuery, response: { 200: PriceListDetailOut, ...OrderRefused } },
    preHandler: [requireEntityContext, requirePermission('sales.price.read')],
  }, async (request: FastifyRequest, reply: FastifyReply) => {
    const { entityId, listId } = parseRequest(ListParams, request.params, 'params');
    const { date } = parseRequest(DateQuery, request.query ?? {}, 'query');
    const list = await listOf(entityId, listId);
    if (!list) return reply.code(404).send(notFound);
    const day = date ?? businessToday();
    const prices = (await fastify.pg.query(
      `SELECT p.id, p.item_id, i.code AS item_code, i.name AS item_name, i.name_ar AS item_name_ar, u.code AS uom, p.valid_from::text AS valid_from, p.unit_price::text AS unit_price,
              p.valid_from = (SELECT max(q.valid_from) FROM price_list_price q WHERE q.price_list_id = p.price_list_id AND q.item_id = p.item_id AND q.valid_from <= $2::date)
                AS current
         FROM price_list_price p JOIN item i ON i.id = p.item_id LEFT JOIN uom u ON u.id = i.base_uom_id
        WHERE p.price_list_id = $1 ORDER BY i.code, p.valid_from DESC`, [listId, day]
    )).rows;
    const customers = (await fastify.pg.query(
      'SELECT id, code, name, trim(currency) AS currency FROM customer WHERE price_list_id = $1 ORDER BY code', [listId]
    )).rows;
    return { ...list, currency: list.currency.trim(), date: day, prices: prices.map((p) => ({ ...p, current: p.current === true })), customers };
  });

  // Set prices from a date on, all or none; a price already set for the item on that date is replaced.
  fastify.post('/entities/:entityId/price-lists/:listId/prices', {
    schema: { body: PricesSchema, response: { 200: PricesSavedOut, ...OrderRefused } },
    preHandler: [requireEntityContext, requirePermission('sales.price.manage')],
  }, async (request: FastifyRequest, reply: FastifyReply) => {
    const { entityId, listId } = parseRequest(ListParams, request.params, 'params');
    const { prices } = (request.body as z.output<typeof PricesSchema>);
    const { tenantId, userId } = request.tenantContext!;
    const list = await listOf(entityId, listId);
    if (!list) return reply.code(404).send(notFound);
    const twice = prices.findIndex((p, i) => prices.findIndex((q) => q.itemId === p.itemId && q.validFrom === p.validFrom) !== i);
    if (twice >= 0) {
      return reply.code(400).send(refusal('price_given_twice', `Row ${twice + 1} prices the same item from the same date as an earlier row`, { row: twice + 1 }));
    }
    const problem = await referenceProblem(fastify.pg, tenantId, entityId, 'sales', null, list.currency.trim(), prices.map((p) => ({ itemId: p.itemId })));
    if (problem) return reply.code(problem.status).send(problem.body);
    await fastify.pg.transaction(async (client: PoolClient) => {
      for (const p of prices) {
        await client.query(
          `INSERT INTO price_list_price (tenant_id, legal_entity_id, price_list_id, item_id, valid_from, unit_price, created_by)
           VALUES ($1,$2,$3,$4,$5,$6,$7)
           ON CONFLICT (price_list_id, item_id, valid_from) DO UPDATE SET unit_price = EXCLUDED.unit_price`,
          [tenantId, entityId, listId, p.itemId, p.validFrom, p.unitPrice, userId]
        );
      }
      await client.query('UPDATE price_list SET updated_at = now() WHERE id = $1', [listId]);
    });
    return { saved: prices.length };
  });

  fastify.delete('/entities/:entityId/price-lists/:listId/prices/:priceId', {
    preHandler: [requireEntityContext, requirePermission('sales.price.manage')],
  }, async (request: FastifyRequest, reply: FastifyReply) => {
    const { entityId, listId, priceId } = parseRequest(PriceParams, request.params, 'params');
    const gone = (await fastify.pg.query(
      'DELETE FROM price_list_price WHERE id = $1 AND price_list_id = $2 AND legal_entity_id = $3 RETURNING id', [priceId, listId, entityId]
    )).rows[0];
    if (!gone) return reply.code(404).send(refusal('price_not_found', 'Price not found'));
    return reply.code(204).send();
  });

  // Put a customer on the list (off any other it was on), or take one off.
  fastify.post('/entities/:entityId/price-lists/:listId/customers', {
    schema: { body: CustomerSchema, response: { 200: PriceListCustomerOut, ...OrderRefused } },
    preHandler: [requireEntityContext, requirePermission('sales.price.manage')],
  }, async (request: FastifyRequest, reply: FastifyReply) => {
    const { entityId, listId } = parseRequest(ListParams, request.params, 'params');
    const { customerId } = (request.body as z.output<typeof CustomerSchema>);
    if (!(await listOf(entityId, listId))) return reply.code(404).send(notFound);
    const row = (await fastify.pg.query(
      'UPDATE customer SET price_list_id = $1, updated_at = now() WHERE id = $2 AND legal_entity_id = $3 RETURNING id, code, name',
      [listId, customerId, entityId]
    )).rows[0];
    if (!row) return reply.code(404).send(refusal('customer_not_found', 'Customer not found'));
    return row;
  });

  fastify.delete('/entities/:entityId/price-lists/:listId/customers/:customerId', {
    preHandler: [requireEntityContext, requirePermission('sales.price.manage')],
  }, async (request: FastifyRequest, reply: FastifyReply) => {
    const { entityId, listId, customerId } = parseRequest(CustomerParams, request.params, 'params');
    const row = (await fastify.pg.query(
      'UPDATE customer SET price_list_id = NULL, updated_at = now() WHERE id = $1 AND legal_entity_id = $2 AND price_list_id = $3 RETURNING id',
      [customerId, entityId, listId]
    )).rows[0];
    if (!row) return reply.code(404).send(refusal('customer_not_on_price_list', 'The customer is not on this price list'));
    return reply.code(204).send();
  });

  /**
   * The prices a document for the customer on the day starts its lines at: the customer's list
   * when it is active and in the document's currency; otherwise none, and why (no list, not used, other currency).
   */
  fastify.get('/entities/:entityId/price-lookup', {
    schema: { querystring: LookupQuery, response: { 200: PriceLookupOut, ...OrderRefused } },
    preHandler: [requireEntityContext, requirePermission('sales.price.read')],
  }, async (request: FastifyRequest, reply: FastifyReply) => {
    const { entityId } = parseRequest(Params, request.params, 'params');
    const { customerId, date, currency } = parseRequest(LookupQuery, request.query ?? {}, 'query');
    const customer = (await fastify.pg.query(
      `SELECT c.id, l.id AS list_id, l.code, l.name, trim(l.currency) AS currency, l.is_active
         FROM customer c LEFT JOIN price_list l ON l.id = c.price_list_id WHERE c.id = $1 AND c.legal_entity_id = $2`, [customerId, entityId]
    )).rows[0];
    if (!customer) return reply.code(404).send(refusal('customer_not_found', 'Customer not found'));
    if (!customer.list_id) return { priceList: null, applies: 'none', prices: [] };
    const priceList = { id: customer.list_id, code: customer.code, name: customer.name, currency: customer.currency };
    if (!customer.is_active) return { priceList, applies: 'inactive', prices: [] };
    if (customer.currency !== currency) return { priceList, applies: 'currency', prices: [] };
    const prices = (await fastify.pg.query(PRICES_ON, [customer.list_id, date])).rows
      .map((p) => ({ itemId: p.item_id, unitPrice: p.unit_price, validFrom: p.valid_from }));
    return { priceList, applies: 'yes', prices };
  });
}
