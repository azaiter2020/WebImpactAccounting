import type { FastifyInstance, FastifyReply } from 'fastify';
import { z } from 'zod';
import { Money } from '@impact-erp/domain';
import { decimal } from '../../utils/decimal.js';
import { requirePermission } from '../../middleware/auth.js';
import { requireEntityContext } from '../../middleware/tenant-context.js';
import { parseRequest, isoDate } from '../../utils/request-validation.js';
import { refusal } from '../../utils/refusal.js';
import { Refusal } from '../ar-ap-cash/document-posting.js';
import { takeSeriesNumber } from '../ar-ap-cash/document-series.js';
import { QUANTITY_SCALE } from './inventory-valuation.js';
import { InventoryRefused, StockCountListOut, StockCountOut } from './inventory-schemas.js';
import { recordMovementIn, type EntityRequest } from './inventory-routes.js';
import type { Queryable } from '../../plugins/queryable.js';
import { SEES_COST } from '../../services/field-access.js';

/**
 * Stock counts (migration 20261222230000): a sheet for one warehouse on a day,
 * listing the items expected there with the quantity on hand when it was made.
 * The counter fills in what was found (and may add items found that were not
 * listed); someone else posts it. Posting records a COUNT movement for every
 * line, all or none, through the same checks as any movement: a difference
 * adjusts the stock at the average cost (or the cost given for stock found
 * where there is none to average) and posts to the stock adjustment account;
 * a line found right moves nothing but shows the item was counted.
 */

const dateSchema = isoDate;
const CountSchema = z.object({
  /** Empty: the next number of the company's stock count series. */
  countNumber: z.string().trim().max(50).default(''),
  warehouseId: z.string().uuid(),
  countDate: dateSchema,
  note: z.string().trim().max(1000).optional(),
  /** List every active stock item, not only those with stock here. */
  includeZero: z.boolean().optional(),
  idempotencyKey: z.string().min(1).max(255),
});
const LinesSchema = z.object({
  lines: z.array(z.object({
    itemId: z.string().uuid(),
    countedQuantity: decimal('nonnegative').nullable(),
    unitCost: decimal('nonnegative').nullable().optional(),
  })).min(1).max(2000),
});
const CountParams = z.object({ entityId: z.string().uuid(), countId: z.string().uuid() });

const userName = (alias: string) =>
  `COALESCE(NULLIF(trim(concat_ws(' ', ${alias}.profile->>'firstName', ${alias}.profile->>'lastName')), ''), ${alias}.email)`;

const qty = (value: unknown) => Money.toString(value as string, QUANTITY_SCALE);

/** A stock count's header columns, as read alone and in the list. */
type CountRow = {
  id: string; count_number: string; count_date: string; status: string; note: string | null;
  warehouse_id: string; warehouse_code: string; warehouse_name: string; warehouse_name_ar: string | null;
  created_by_name: string; created_at: string; counted_by_name: string | null; counted_at: string | null; posted_by_name: string | null; posted_at: string | null;
};

export async function stockCountRoutes(fastify: FastifyInstance) {
  const pg = fastify.pg as unknown as Queryable & { transaction: <T>(fn: (client: Queryable) => Promise<T>) => Promise<T> };

  const header = async (entityId: string, countId: string) => (await pg.query(
    `SELECT c.id, c.count_number, c.count_date::text AS count_date, c.status, c.note, c.warehouse_id, w.code AS warehouse_code,
            w.name AS warehouse_name, w.name_ar AS warehouse_name_ar, c.created_by, c.counted_by, c.created_at, c.counted_at, c.posted_at,
            ${userName('cu')} AS created_by_name, ${userName('ku')} AS counted_by_name, ${userName('pu')} AS posted_by_name
     FROM stock_count c JOIN warehouse w ON w.id = c.warehouse_id
     JOIN "user" cu ON cu.id = c.created_by LEFT JOIN "user" ku ON ku.id = c.counted_by LEFT JOIN "user" pu ON pu.id = c.posted_by
     WHERE c.id = $1 AND c.legal_entity_id = $2`,
    [countId, entityId]
  )).rows[0];

  const headerOut = (h: CountRow) => ({
    id: h.id as string, countNumber: h.count_number as string, countDate: h.count_date as string, status: h.status as string, note: (h.note as string | null) ?? null,
    warehouse: { id: h.warehouse_id as string, code: h.warehouse_code as string, name: h.warehouse_name as string, nameAr: (h.warehouse_name_ar as string | null) ?? null },
    createdBy: h.created_by_name as string, createdAt: h.created_at as string,
    countedBy: (h.counted_by_name as string | null) ?? null, countedAt: (h.counted_at as string | null) ?? null,
    postedBy: (h.posted_by_name as string | null) ?? null, postedAt: (h.posted_at as string | null) ?? null,
  });

  async function readCount(entityId: string, countId: string) {
    const h = await header(entityId, countId);
    if (!h) return null;
    const lines = (await pg.query(
      `SELECT l.line_number, l.item_id, i.code, i.name, i.name_ar, u.code AS uom, l.expected_quantity::text AS expected,
              l.counted_quantity::text AS counted, l.unit_cost::text AS unit_cost,
              COALESCE(s.on_hand_quantity, 0)::text AS on_hand, COALESCE(s.stock_value, 0)::text AS stock_value,
              m.movement_number, m.value_change::text AS value_change
       FROM stock_count_line l JOIN item i ON i.id = l.item_id LEFT JOIN uom u ON u.id = i.base_uom_id
       LEFT JOIN inventory_stock s ON s.item_id = l.item_id AND s.warehouse_id = $2 AND s.location_id IS NULL
       LEFT JOIN inventory_movement m ON m.id = l.movement_id
       WHERE l.count_id = $1 ORDER BY l.line_number`,
      [countId, h.warehouse_id]
    )).rows;
    const out = lines.map((l) => {
      const posted = h.status === 'POSTED';
      // Before posting: what the count would change, against the stock now, at the average (or the cost given for stock found).
      const against = posted ? l.expected : l.on_hand;
      const difference = l.counted === null ? null : Money.sub(l.counted, against);
      let value: string | null = null;
      if (posted) value = l.value_change === null ? null : Money.toString(l.value_change);
      else if (difference !== null) {
        const average = Money.isPositive(l.on_hand) ? Money.div(l.stock_value, l.on_hand) : null;
        const cost = Money.isPositive(difference) && l.unit_cost !== null ? Money.of(l.unit_cost) : average;
        value = cost === null ? null : Money.toString(Money.round(Money.mul(difference, cost)));
      }
      return {
        lineNumber: l.line_number as number, itemId: l.item_id as string, itemCode: l.code as string, itemName: l.name as string,
        itemNameAr: (l.name_ar as string | null) ?? null, uom: (l.uom as string | null) ?? null,
        expected: qty(l.expected), onHand: qty(l.on_hand),
        counted: l.counted === null ? null : qty(l.counted), unitCost: l.unit_cost === null ? null : Money.toString(l.unit_cost),
        difference: difference === null ? null : Money.toString(difference, QUANTITY_SCALE), differenceValue: value,
        movementNumber: (l.movement_number as string | null) ?? null,
      };
    });
    return { ...headerOut(h), lines: out };
  }

  const refuse = (reply: FastifyReply, error: unknown) => {
    if (error instanceof Refusal) return reply.code(error.status).send(error.body);
    throw error;
  };

  fastify.get<{ Params: { entityId: string } }>(
    '/entities/:entityId/stock-counts',
    { schema: { response: { 200: StockCountListOut } }, preHandler: [requireEntityContext, requirePermission('inventory.item.read')] },
    async (request) => {
      const { entityId } = parseRequest(z.object({ entityId: z.string().uuid() }), request.params);
      const rows = (await pg.query(
        `SELECT c.id, c.count_number, c.count_date::text AS count_date, c.status, c.note, c.warehouse_id, w.code AS warehouse_code,
                w.name AS warehouse_name, w.name_ar AS warehouse_name_ar, c.created_at, c.counted_at, c.posted_at,
                ${userName('cu')} AS created_by_name, ${userName('ku')} AS counted_by_name, ${userName('pu')} AS posted_by_name,
                (SELECT count(*) FROM stock_count_line l WHERE l.count_id = c.id)::int AS lines,
                (SELECT count(*) FROM stock_count_line l WHERE l.count_id = c.id AND l.counted_quantity IS NOT NULL)::int AS counted_lines
         FROM stock_count c JOIN warehouse w ON w.id = c.warehouse_id
         JOIN "user" cu ON cu.id = c.created_by LEFT JOIN "user" ku ON ku.id = c.counted_by LEFT JOIN "user" pu ON pu.id = c.posted_by
         WHERE c.legal_entity_id = $1 ORDER BY c.count_date DESC, c.created_at DESC LIMIT 100`,
        [entityId]
      )).rows;
      return { counts: rows.map((r) => ({ ...headerOut(r), lines: r.lines as number, countedLines: r.counted_lines as number })) };
    }
  );

  fastify.get<{ Params: { entityId: string; countId: string } }>(
    '/entities/:entityId/stock-counts/:countId',
    { schema: { response: { 200: StockCountOut, ...InventoryRefused } }, preHandler: [requireEntityContext, requirePermission('inventory.item.read')] },
    async (request, reply) => {
      const { entityId, countId } = parseRequest(CountParams, request.params);
      const count = await readCount(entityId, countId);
      if (!count) return reply.code(404).send(refusal('stock_count_not_found', 'Stock count not found'));
      return count;
    }
  );

  // A new sheet: the items in the warehouse (or every active stock item) with what is on hand now.
  fastify.post<{ Params: { entityId: string } }>(
    '/entities/:entityId/stock-counts',
    { schema: { body: CountSchema, response: { 200: StockCountOut, 201: StockCountOut, ...InventoryRefused } }, preHandler: [requireEntityContext, requirePermission('inventory.count.manage')] },
    async (request, reply) => {
      const { entityId } = parseRequest(z.object({ entityId: z.string().uuid() }), request.params);
      const body = (request.body as z.output<typeof CountSchema>);
      const { tenantId, userId } = request.tenantContext!;
      try {
        const outcome = await pg.transaction(async () => {
          await pg.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [`stock-count:${entityId}:${body.idempotencyKey}`]);
          const again = (await pg.query('SELECT id FROM stock_count WHERE legal_entity_id = $1 AND idempotency_key = $2', [entityId, body.idempotencyKey])).rows[0];
          if (again) return { status: 200, id: again.id as string };
          const number = body.countNumber || await takeSeriesNumber(pg as never, entityId, 'STOCK_COUNT', body.countDate) || '';
          if (!number) throw new Refusal(400, refusal('stock_count_number_needed', 'Give the stock count a number: the company has no numbering series for stock counts'));
          if ((await pg.query('SELECT 1 FROM stock_count WHERE legal_entity_id = $1 AND count_number = $2', [entityId, number])).rows[0]) {
            throw new Refusal(409, refusal('stock_count_number_taken', `Stock count ${number} already exists`, { number }));
          }
          const warehouse = (await pg.query('SELECT code, is_active FROM warehouse WHERE id = $1 AND legal_entity_id = $2', [body.warehouseId, entityId])).rows[0];
          if (!warehouse) throw new Refusal(404, refusal('warehouse_not_found', 'Warehouse not found'));
          if (!warehouse.is_active) throw new Refusal(400, refusal('warehouse_inactive', `Warehouse ${warehouse.code} is not active`, { warehouse: warehouse.code }));
          const items = (await pg.query(
            `SELECT i.id, COALESCE(s.on_hand_quantity, 0)::text AS on_hand
             FROM item i LEFT JOIN inventory_stock s ON s.item_id = i.id AND s.warehouse_id = $2 AND s.location_id IS NULL
             WHERE i.legal_entity_id = $1 AND i.item_type = 'STOCK' AND i.is_active
               AND ($3::boolean OR COALESCE(s.on_hand_quantity, 0) <> 0)
             ORDER BY i.code`,
            [entityId, body.warehouseId, body.includeZero ?? false]
          )).rows;
          if (items.length === 0) {
            throw new Refusal(422, refusal('stock_count_nothing', `Warehouse ${warehouse.code} holds no stock to count: list every stock item instead`, { warehouse: warehouse.code }));
          }
          const made = (await pg.query(
            `INSERT INTO stock_count (tenant_id, legal_entity_id, count_number, warehouse_id, count_date, note, idempotency_key, created_by)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`,
            [tenantId, entityId, number, body.warehouseId, body.countDate, body.note || null, body.idempotencyKey, userId]
          )).rows[0] as { id: string };
          await pg.query(
            `INSERT INTO stock_count_line (tenant_id, legal_entity_id, count_id, line_number, item_id, expected_quantity)
             SELECT $1, $2, $3, n, item_id, expected FROM unnest($4::uuid[], $5::numeric[]) WITH ORDINALITY AS t(item_id, expected, n)`,
            [tenantId, entityId, made.id, items.map((i) => i.id), items.map((i) => i.on_hand)]
          );
          return { status: 201, id: made.id };
        });
        return reply.code(outcome.status).send(await readCount(entityId, outcome.id));
      } catch (error) {
        return refuse(reply, error);
      }
    }
  );

  const openCount = async (entityId: string, countId: string) => {
    const count = (await pg.query('SELECT id, status, count_number, warehouse_id, count_date::text AS count_date, created_by, counted_by, counted_by_all FROM stock_count WHERE id = $1 AND legal_entity_id = $2 FOR UPDATE',
      [countId, entityId])).rows[0];
    if (!count) throw new Refusal(404, refusal('stock_count_not_found', 'Stock count not found'));
    if (count.status !== 'DRAFT') {
      throw new Refusal(409, refusal('stock_count_not_draft', `Stock count ${count.count_number} is ${String(count.status).toLowerCase()}: it cannot change`,
        { number: count.count_number, status: count.status }));
    }
    return count;
  };

  // What was found: counts entered (or cleared) line by line; an item not on the sheet is added to it.
  fastify.put<{ Params: { entityId: string; countId: string } }>(
    '/entities/:entityId/stock-counts/:countId/lines',
    { schema: { body: LinesSchema, response: { 200: StockCountOut, ...InventoryRefused } }, preHandler: [requireEntityContext, requirePermission('inventory.count.manage')] },
    async (request, reply) => {
      const { entityId, countId } = parseRequest(CountParams, request.params);
      const body = (request.body as z.output<typeof LinesSchema>);
      const { tenantId, userId } = request.tenantContext!;
      // Someone who may not see costs enters quantities only: a cost already on the sheet stays.
      const seesCost = request.user!.permissions.includes(SEES_COST);
      try {
        await pg.transaction(async () => {
          const count = await openCount(entityId, countId);
          const itemIds = [...new Set(body.lines.map((l) => l.itemId))];
          const items = new Map((await pg.query('SELECT id, code, item_type, is_active FROM item WHERE id = ANY($1::uuid[]) AND legal_entity_id = $2', [itemIds, entityId]))
            .rows.map((r) => [r.id as string, r]));
          for (const line of body.lines) {
            const item = items.get(line.itemId);
            if (!item) throw new Refusal(404, refusal('item_not_found', 'Item not found'));
            const onSheet = (await pg.query('SELECT id FROM stock_count_line WHERE count_id = $1 AND item_id = $2', [countId, line.itemId])).rows[0];
            if (onSheet) {
              await pg.query('UPDATE stock_count_line SET counted_quantity = $1, unit_cost = CASE WHEN $4 THEN $2 ELSE unit_cost END WHERE id = $3',
                [line.countedQuantity, line.unitCost ?? null, onSheet.id, seesCost]);
              continue;
            }
            if (!item.is_active) throw new Refusal(400, refusal('item_inactive', `Item ${item.code} is not active`, { item: item.code }));
            if (item.item_type !== 'STOCK') throw new Refusal(400, refusal('item_not_stock', `Item ${item.code} is not a stock item: it has no stock to count`, { item: item.code }));
            const onHand = (await pg.query('SELECT on_hand_quantity::text AS q FROM inventory_stock WHERE item_id = $1 AND warehouse_id = $2 AND location_id IS NULL',
              [line.itemId, count.warehouse_id])).rows[0]?.q ?? '0';
            await pg.query(
              `INSERT INTO stock_count_line (tenant_id, legal_entity_id, count_id, line_number, item_id, expected_quantity, counted_quantity, unit_cost)
               VALUES ($1,$2,$3,(SELECT COALESCE(MAX(line_number), 0) + 1 FROM stock_count_line WHERE count_id = $3),$4,$5,$6,$7)`,
              [tenantId, entityId, countId, line.itemId, onHand, line.countedQuantity, line.unitCost ?? null]
            );
          }
          await pg.query(`UPDATE stock_count SET counted_by = $1, counted_at = now(),
             counted_by_all = CASE WHEN $1 = ANY(counted_by_all) THEN counted_by_all ELSE counted_by_all || $1::uuid END WHERE id = $2`, [userId, countId]);
        });
        return reply.send(await readCount(entityId, countId));
      } catch (error) {
        return refuse(reply, error);
      }
    }
  );

  fastify.post<{ Params: { entityId: string; countId: string } }>(
    '/entities/:entityId/stock-counts/:countId/cancel',
    { schema: { response: { 200: StockCountOut, ...InventoryRefused } }, preHandler: [requireEntityContext, requirePermission('inventory.count.manage')] },
    async (request, reply) => {
      const { entityId, countId } = parseRequest(CountParams, request.params);
      try {
        await pg.transaction(async () => {
          await openCount(entityId, countId);
          await pg.query(`UPDATE stock_count SET status = 'CANCELLED' WHERE id = $1`, [countId]);
        });
        return reply.send(await readCount(entityId, countId));
      } catch (error) {
        return refuse(reply, error);
      }
    }
  );

  // Post the sheet: a COUNT movement for every line, all or none, by someone who neither made nor counted it.
  fastify.post<{ Params: { entityId: string; countId: string } }>(
    '/entities/:entityId/stock-counts/:countId/post',
    { schema: { response: { 200: StockCountOut, ...InventoryRefused } }, preHandler: [requireEntityContext, requirePermission('inventory.count.post')] },
    async (request, reply) => {
      const { entityId, countId } = parseRequest(CountParams, request.params);
      const { userId } = request.tenantContext!;
      try {
        await pg.transaction(async () => {
          const count = await openCount(entityId, countId);
          if (count.created_by === userId || count.counted_by === userId || count.counted_by_all.includes(userId)) {
            throw new Refusal(403, refusal('sod_own_stock_count', 'You made or counted this stock count, so someone else must post it'));
          }
          const lines = (await pg.query(
            `SELECT l.id, l.line_number, l.item_id, i.code, l.counted_quantity::text AS counted, l.unit_cost::text AS unit_cost
             FROM stock_count_line l JOIN item i ON i.id = l.item_id WHERE l.count_id = $1 ORDER BY l.line_number`,
            [countId]
          )).rows;
          const uncounted = lines.filter((l) => l.counted === null);
          if (uncounted.length > 0) {
            throw new Refusal(409, refusal('stock_count_uncounted', `${uncounted.length} line(s) have no count yet (first: ${uncounted[0].code}): enter a count for every line, zero if none was found`,
              { count: uncounted.length, item: uncounted[0].code }));
          }
          for (const line of lines) {
            try {
              const movement = await recordMovementIn(fastify, request as unknown as EntityRequest, {
                movementNumber: `${count.count_number}-${line.line_number}`, movementDate: count.count_date, movementType: 'COUNT',
                warehouseId: count.warehouse_id, itemId: line.item_id, quantity: line.counted,
                ...(line.unit_cost !== null ? { unitCost: line.unit_cost } : {}),
                idempotencyKey: `stock-count:${countId}:${line.line_number}`,
              });
              await pg.query('UPDATE stock_count_line SET movement_id = $1 WHERE id = $2', [movement.id, line.id]);
            } catch (error) {
              // Which line could not be posted, with the reason the movement gave.
              if (error instanceof Refusal) {
                throw new Refusal(error.status, { ...(error.body as object), countLine: { line: line.line_number, item: line.code } });
              }
              throw error;
            }
          }
          await pg.query(`UPDATE stock_count SET status = 'POSTED', posted_by = $1, posted_at = now() WHERE id = $2`, [userId, countId]);
        });
        return reply.send(await readCount(entityId, countId));
      } catch (error) {
        const failed = error as { code?: string; constraint?: string };
        if (failed.code === '23505' && String(failed.constraint ?? '').includes('movement_number')) {
          return reply.code(409).send(refusal('movement_number_used', 'That movement number is already used'));
        }
        return refuse(reply, error);
      }
    }
  );
}

