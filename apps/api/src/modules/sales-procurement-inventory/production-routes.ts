import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { Money } from '@impact-erp/domain';
import { decimal } from '../../utils/decimal.js';
import { personNameSql } from '../../utils/person-name.js';
import { requirePermission } from '../../middleware/auth.js';
import { requireEntityContext } from '../../middleware/tenant-context.js';
import { parseRequest, isoDate } from '../../utils/request-validation.js';
import { lockIdempotencyKey, withIdempotencyLock } from '../../services/idempotency.js';
import { Refusal, createPostedJournal, type PostingLine } from '../ar-ap-cash/document-posting.js';
import { refusal } from '../../utils/refusal.js';
import { takeSeriesNumber } from '../ar-ap-cash/document-series.js';
import { QUANTITY_SCALE, movementUnitCost, valueMovement } from './inventory-valuation.js';
import { changeStockOf, lockStock } from './inventory-routes.js';
import {
  BomListOut, BomOut, ManufacturingAccountsOut, ProductionOrderListOut, ProductionOrderOut, ProductionRefused, WipOut,
} from './production-schemas.js';
import { finishedCost, requiredQuantity, returnedValue } from './production.js';
import { businessToday } from '../../utils/business-day.js';
import type { Queryable } from '../../plugins/queryable.js';
import { SEES_COST } from '../../services/field-access.js';

/**
 * Manufacturing (migration 20261220170000): bills of materials, production
 * orders, issuing materials to work in progress, returning what was not used,
 * completing the finished goods at actual cost, and work in progress against
 * the ledger. Stock moves through the same weighted average as every other
 * movement; the journals are source PRODUCTION.
 *
 *   issue     Dr work in progress            Cr material inventory (at its average)
 *   return    Dr material inventory          Cr work in progress (at what it was issued at)
 *   complete  Dr finished goods inventory    Cr work in progress (the materials), Cr conversion cost applied
 */

const dateSchema = isoDate;
const quantity = decimal('positive', 6);

const BomLine = z.object({ itemId: z.string().uuid(), quantity, scrapPercent: decimal('nonnegative').default('0') });
const BomCreate = z.object({
  /** Empty: the next code of the company's series. */
  code: z.string().trim().max(50).default(''),
  name: z.string().trim().min(1).max(200),
  finishedItemId: z.string().uuid(),
  outputQuantity: quantity.default('1'),
  lines: z.array(BomLine).min(1).max(200),
});
const BomChange = z.object({
  name: z.string().trim().min(1).max(200).optional(),
  outputQuantity: quantity.optional(),
  lines: z.array(BomLine).min(1).max(200).optional(),
  isActive: z.boolean().optional(),
}).strict();

const OrderCreate = z.object({
  /** Empty: the next number of the company's production order series. */
  orderNumber: z.string().trim().max(100).default(''),
  bomId: z.string().uuid(),
  quantity,
  plannedDate: dateSchema,
  materialsWarehouseId: z.string().uuid(),
  outputWarehouseId: z.string().uuid(),
  notes: z.string().trim().max(500).optional(),
  idempotencyKey: z.string().min(1).max(255),
});
const MaterialLines = z.array(z.object({ itemId: z.string().uuid(), quantity })).min(1).max(200);
const IssueBody = z.object({ date: dateSchema, lines: MaterialLines.optional(), idempotencyKey: z.string().min(1).max(200) });
const ReturnBody = z.object({ date: dateSchema, lines: MaterialLines, idempotencyKey: z.string().min(1).max(200) });
const CompleteBody = z.object({
  date: dateSchema,
  producedQuantity: quantity,
  /** Labour and overhead applied to the order, credited to the conversion cost account. */
  conversionCost: decimal('nonnegative').default('0'),
  idempotencyKey: z.string().min(1).max(200),
});
const AccountsBody = z.object({ wipAccountId: z.string().uuid(), conversionAccountId: z.string().uuid().nullable().optional() });

type EntityRequest = FastifyRequest<{ Params: { entityId: string } }>;
type IdRequest = FastifyRequest<{ Params: { entityId: string; id: string } }>;

const ORDER_COLUMNS = `o.id, o.order_number, o.bom_id, b.code AS bom_code, o.finished_item_id, i.code AS item_code, i.name AS item_name, i.name_ar AS item_name_ar,
  o.planned_quantity::text AS planned_quantity, o.planned_date::text AS planned_date, o.materials_warehouse_id, mw.code AS materials_warehouse_code,
  o.output_warehouse_id, ow.code AS output_warehouse_code, o.status, o.notes, o.produced_quantity::text AS produced_quantity,
  o.completed_date::text AS completed_date, o.material_cost::text AS material_cost, o.conversion_cost::text AS conversion_cost,
  o.finished_value::text AS finished_value, o.completion_journal_id, cj.journal_number AS completion_journal_number,
  o.created_by, o.released_by, o.completed_by, o.cancelled_reason, o.created_at, o.released_at,
  ${personNameSql('o.created_by')} AS created_by_name, ${personNameSql('o.released_by')} AS released_by_name,
  ${personNameSql('o.completed_by')} AS completed_by_name,
  CASE WHEN o.status = 'COMPLETED' THEN '0.0000'
    ELSE (SELECT COALESCE(SUM(l.issued_value), 0)::text FROM production_order_line l WHERE l.order_id = o.id) END AS wip_value`;
const ORDER_FROM = `production_order o JOIN bom b ON b.id = o.bom_id JOIN item i ON i.id = o.finished_item_id
  JOIN warehouse mw ON mw.id = o.materials_warehouse_id JOIN warehouse ow ON ow.id = o.output_warehouse_id
  LEFT JOIN journal_header cj ON cj.id = o.completion_journal_id`;

export async function productionRoutes(fastify: FastifyInstance) {
  const pg = fastify.pg as unknown as Queryable;
  const read = [requireEntityContext, requirePermission('manufacturing.read')];

  const refused = (reply: FastifyReply, error: unknown) => {
    if (error instanceof Refusal) return reply.code(error.status).send(error.body);
    throw error;
  };

  async function readAccounts(entityId: string) {
    const row = (await pg.query('SELECT * FROM manufacturing_accounts WHERE legal_entity_id = $1', [entityId])).rows[0];
    if (!row) return null;
    return { wipAccountId: row.wip_account_id as string, conversionAccountId: (row.conversion_account_id ?? null) as string | null, updatedBy: row.updated_by, updatedAt: new Date(row.updated_at).toISOString() };
  }

  async function needAccounts(entityId: string) {
    const accounts = await readAccounts(entityId);
    if (!accounts) throw new Refusal(422, { ...refusal('manufacturing_accounts_missing', 'Set the work in progress account before production'), missingManufacturingAccounts: true });
    return accounts;
  }

  /** The stock item, active, that the company can make or use. */
  async function stockItem(entityId: string, itemId: string) {
    const item = (await pg.query(
      `SELECT id, code, name, item_type, valuation_method, is_active, production_role, inventory_account_id FROM item WHERE id = $1 AND legal_entity_id = $2`,
      [itemId, entityId]
    )).rows[0];
    if (!item) throw new Refusal(404, refusal('item_not_found', 'Item not found'));
    if (!item.is_active) throw new Refusal(400, refusal('item_inactive', `Item ${item.code} is not active`, { item: item.code }));
    if (item.item_type !== 'STOCK') throw new Refusal(400, refusal('item_not_stock', `Item ${item.code} is not a stock item: only stock is made or used in production`, { item: item.code }));
    if (item.valuation_method !== 'WEIGHTED_AVERAGE') {
      throw new Refusal(400, refusal('valuation_method_unsupported', `Item ${item.code} is costed ${item.valuation_method}: only weighted average is supported`, { item: item.code, method: item.valuation_method }));
    }
    return item as { id: string; code: string; name: string; production_role: string | null; inventory_account_id: string | null };
  }

  async function activeWarehouse(entityId: string, id: string) {
    const warehouse = (await pg.query('SELECT id, code, is_active FROM warehouse WHERE id = $1 AND legal_entity_id = $2', [id, entityId])).rows[0];
    if (!warehouse) throw new Refusal(404, refusal('warehouse_not_found', 'Warehouse not found'));
    if (!warehouse.is_active) throw new Refusal(400, refusal('warehouse_inactive', `Warehouse ${warehouse.code} is not active`, { warehouse: warehouse.code }));
    return warehouse;
  }

  async function checkBomLines(entityId: string, finishedItemId: string, lines: z.infer<typeof BomLine>[]) {
    const seen = new Set<string>();
    for (const line of lines) {
      if (line.itemId === finishedItemId) throw new Refusal(400, refusal('bom_component_is_output', 'A bill cannot use the item it makes'));
      if (seen.has(line.itemId)) throw new Refusal(400, refusal('bom_component_twice', 'A material is on the bill more than once'));
      seen.add(line.itemId);
      if (!Money.lt(line.scrapPercent, 100)) throw new Refusal(400, refusal('bom_scrap_percent', 'Scrap is a percentage below 100'));
      await stockItem(entityId, line.itemId);
    }
  }

  async function readBom(entityId: string, id: string) {
    const bom = (await pg.query(
      `SELECT b.id, b.code, b.name, b.finished_item_id, i.code AS item_code, i.name AS item_name, i.name_ar AS item_name_ar,
              b.output_quantity::text AS output_quantity, b.is_active, b.created_at,
              EXISTS (SELECT 1 FROM production_order o WHERE o.bom_id = b.id) AS used
       FROM bom b JOIN item i ON i.id = b.finished_item_id WHERE b.id = $1 AND b.legal_entity_id = $2`, [id, entityId]
    )).rows[0];
    if (!bom) return null;
    const lines = (await pg.query(
      `SELECT l.line_number, l.item_id, i.code AS item_code, i.name AS item_name, i.name_ar AS item_name_ar, u.code AS uom,
              l.quantity::text AS quantity, l.scrap_percent::text AS scrap_percent
       FROM bom_line l JOIN item i ON i.id = l.item_id JOIN uom u ON u.id = i.base_uom_id WHERE l.bom_id = $1 ORDER BY l.line_number`, [id]
    )).rows;
    return { ...bom, lines };
  }

  async function writeBomLines(tenantId: string, bomId: string, lines: z.infer<typeof BomLine>[]) {
    await pg.query('DELETE FROM bom_line WHERE bom_id = $1', [bomId]);
    for (const [index, line] of lines.entries()) {
      await pg.query(
        'INSERT INTO bom_line (bom_id, tenant_id, line_number, item_id, quantity, scrap_percent) VALUES ($1,$2,$3,$4,$5,$6)',
        [bomId, tenantId, index + 1, line.itemId, Money.toString(line.quantity, QUANTITY_SCALE), Money.toString(line.scrapPercent)]
      );
    }
  }

  async function readOrder(entityId: string, id: string) {
    const order = (await pg.query(`SELECT ${ORDER_COLUMNS} FROM ${ORDER_FROM} WHERE o.id = $1 AND o.legal_entity_id = $2`, [id, entityId])).rows[0];
    if (!order) return null;
    const lines = (await pg.query(
      `SELECT l.line_number, l.item_id, i.code AS item_code, i.name AS item_name, i.name_ar AS item_name_ar, u.code AS uom,
              l.required_quantity::text AS required_quantity, l.issued_quantity::text AS issued_quantity, l.issued_value::text AS issued_value,
              COALESCE(s.on_hand_quantity, 0)::text AS on_hand, COALESCE(s.weighted_average_cost, 0)::text AS average_cost
       FROM production_order_line l JOIN item i ON i.id = l.item_id JOIN uom u ON u.id = i.base_uom_id
       LEFT JOIN inventory_stock s ON s.item_id = l.item_id AND s.warehouse_id = $2 AND s.location_id IS NULL
       WHERE l.order_id = $1 ORDER BY l.line_number`, [id, order.materials_warehouse_id]
    )).rows;
    const movements = (await pg.query(
      `SELECT m.id, m.movement_number, m.movement_date::text AS movement_date, m.movement_type, i.code AS item_code,
              m.quantity::text AS quantity, m.value_change::text AS value_change, j.journal_number
       FROM inventory_movement m JOIN item i ON i.id = m.item_id LEFT JOIN journal_header j ON j.id = m.journal_id
       WHERE m.reference_type = 'production_order' AND m.reference_id = $1 ORDER BY m.created_at, m.movement_number`, [id]
    )).rows;
    return { ...order, lines, movements };
  }

  async function lockOrder(entityId: string, id: string, states: string[]) {
    const order = (await pg.query(
      `SELECT id, order_number, status, finished_item_id, materials_warehouse_id, output_warehouse_id, planned_quantity::text AS planned_quantity
       FROM production_order WHERE id = $1 AND legal_entity_id = $2 FOR UPDATE`, [id, entityId]
    )).rows[0];
    if (!order) throw new Refusal(404, refusal('production_order_not_found', 'Production order not found'));
    if (!states.includes(order.status)) {
      throw new Refusal(409, refusal('production_order_status', `Production order ${order.order_number} is ${order.status}`, { order: order.order_number, status: order.status }));
    }
    return order as { id: string; order_number: string; status: string; finished_item_id: string; materials_warehouse_id: string; output_warehouse_id: string; planned_quantity: string };
  }

  async function openPeriod(entityId: string, day: string) {
    const period = (await pg.query(
      `SELECT p.state FROM period p JOIN fiscal_calendar f ON f.id = p.fiscal_calendar_id
       WHERE f.legal_entity_id = $1 AND p.start_date <= $2::date AND p.end_date >= $2::date ORDER BY p.start_date DESC LIMIT 1`, [entityId, day]
    )).rows[0];
    if (!period) throw new Refusal(422, refusal('period_missing_on', `No fiscal period covers ${day}`, { day }));
    if (!['OPEN', 'SOFT_CLOSE'].includes(period.state)) {
      throw new Refusal(409, refusal('period_not_open_on', `The period covering ${day} is ${period.state}: nothing can be posted to it`, { day, state: period.state }));
    }
  }

  /** The weighted average is a running one: movements of an item in a warehouse go in date order. */
  async function inDateOrder(itemId: string, warehouseId: string, day: string) {
    const latest = (await pg.query(
      `SELECT MAX(movement_date)::text AS day FROM inventory_movement
       WHERE item_id = $1 AND status = 'POSTED' AND (from_warehouse_id = $2 OR to_warehouse_id = $2)`, [itemId, warehouseId]
    )).rows[0]?.day as string | null;
    if (latest && latest > day) {
      throw new Refusal(409, refusal('movement_out_of_order', `This item already has a movement dated ${latest} here: record movements in date order`, { day: latest }));
    }
  }

  /** Records one production movement of an item into or out of a warehouse; the journal is posted by the caller. */
  async function move(request: IdRequest, order: { id: string; order_number: string }, kind: 'PRODUCTION_ISSUE' | 'PRODUCTION_RETURN' | 'PRODUCTION_RECEIPT',
    itemId: string, warehouseId: string, amount: string, day: string, key: string, value?: string) {
    const { entityId } = request.params;
    const { tenantId, userId } = request.tenantContext!;
    await inDateOrder(itemId, warehouseId, day);
    const stock = await lockStock(pg, warehouseId, itemId);
    const valuation = kind === 'PRODUCTION_ISSUE'
      ? valueMovement(stock, { kind: 'ISSUE', quantity: amount })
      : valueMovement(stock, { kind: 'RETURN', quantity: amount, value: value! });
    if ('refusal' in valuation) throw new Refusal(valuation.status, refusal(valuation.code, valuation.refusal, valuation.details));
    await changeStockOf(pg, { tenantId, entityId }, stock, warehouseId, itemId, valuation.quantityChange, valuation.valueChange);
    const count = (await pg.query(`SELECT count(*)::int AS n FROM inventory_movement WHERE reference_type = 'production_order' AND reference_id = $1`, [order.id])).rows[0].n as number;
    const leaving = kind === 'PRODUCTION_ISSUE';
    const movement = (await pg.query(
      `INSERT INTO inventory_movement (tenant_id, legal_entity_id, movement_number, movement_date, movement_type, from_warehouse_id, to_warehouse_id,
         item_id, quantity, unit_cost, quantity_change, value_change, reference_type, reference_id, status, idempotency_key, created_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,'production_order',$13,'POSTED',$14,$15)
       RETURNING id, value_change::text AS value_change`,
      [tenantId, entityId, `${order.order_number}/${count + 1}`, day, kind, leaving ? warehouseId : null, leaving ? null : warehouseId,
        itemId, Money.toString(amount, QUANTITY_SCALE), movementUnitCost(valuation), valuation.quantityChange, valuation.valueChange, order.id, key, userId]
    )).rows[0] as { id: string; value_change: string };
    return movement;
  }

  async function post(request: IdRequest, day: string, description: string, key: string, reference: Record<string, unknown>, lines: PostingLine[]) {
    const { entityId } = request.params;
    const nonZero = lines.filter((l) => !Money.isZero(l.func ?? '0'));
    if (nonZero.length === 0) return null;
    const currency = String((await pg.query('SELECT base_currency FROM legal_entity WHERE id = $1', [entityId])).rows[0].base_currency).trim();
    return createPostedJournal(fastify, request, {
      entityId, accountingDate: day, transactionCurrency: currency, exchangeRate: '1', description,
      idempotencyKey: key, source: 'PRODUCTION', documentReference: reference, lines: nonZero,
    });
  }

  /** Lines of one account on each side added up, so a journal names each account once. */
  function grouped(entries: Array<{ accountId: string; side: 'debit' | 'credit'; amount: string }>): PostingLine[] {
    const byKey = new Map<string, { accountId: string; side: 'debit' | 'credit'; amount: ReturnType<typeof Money.of> }>();
    for (const e of entries) {
      const k = `${e.side}:${e.accountId}`;
      const was = byKey.get(k);
      byKey.set(k, { accountId: e.accountId, side: e.side, amount: was ? Money.add(was.amount, e.amount) : Money.of(e.amount) });
    }
    return [...byKey.values()].map((e) => ({ accountId: e.accountId, side: e.side, txn: Money.toString(e.amount), func: Money.toString(e.amount) }));
  }

  /** The order's lines, with the items' inventory accounts. */
  async function orderLines(orderId: string) {
    return (await pg.query(
      `SELECT l.id, l.item_id, i.code, i.inventory_account_id, l.required_quantity::text AS required, l.issued_quantity::text AS issued,
              l.issued_value::text AS value
       FROM production_order_line l JOIN item i ON i.id = l.item_id WHERE l.order_id = $1 ORDER BY l.line_number`, [orderId]
    )).rows as Array<{ id: string; item_id: string; code: string; inventory_account_id: string | null; required: string; issued: string; value: string }>;
  }

  const needInventoryAccount = (line: { code: string; inventory_account_id: string | null }) => {
    if (!line.inventory_account_id) {
      throw new Refusal(422, { ...refusal('item_no_inventory_account', `Item ${line.code} has no inventory account`, { item: line.code }), missingItemAccount: 'inventory' });
    }
    return line.inventory_account_id;
  };

  /** Runs an order change once per key, in one transaction, and answers with the order. */
  async function once(request: IdRequest, reply: FastifyReply, scope: string, key: string, work: () => Promise<void>) {
    const { entityId, id } = request.params;
    return withIdempotencyLock(fastify.pg, scope, entityId, `${id}:${key}`, async () => {
      // The movements an earlier try made: one with this key, or one per material on the order.
      const done = (await pg.query(
        `SELECT 1 FROM inventory_movement WHERE legal_entity_id = $1 AND idempotency_key = ANY(
           ARRAY(SELECT $2::text || ':' || item_id FROM production_order_line WHERE order_id = $3) || $2::text) LIMIT 1`,
        [entityId, `${scope}:${id}:${key}`, id])).rows.length > 0;
      if (!done) {
        try {
          await fastify.pg.transaction(work);
        } catch (error) {
          return refused(reply, error);
        }
      }
      return reply.code(done ? 200 : 201).send(await readOrder(entityId, id));
    });
  }

  // ---- Accounts ----

  fastify.get<{ Params: { entityId: string } }>('/entities/:entityId/manufacturing-accounts', { schema: { response: { 200: ManufacturingAccountsOut, ...ProductionRefused } }, preHandler: read }, async (request: EntityRequest, reply) => {
    const accounts = await readAccounts(request.params.entityId);
    if (!accounts) return reply.code(404).send(refusal('manufacturing_accounts_missing', 'Set the work in progress account before production'));
    return accounts;
  });

  fastify.put<{ Params: { entityId: string } }>('/entities/:entityId/manufacturing-accounts',
    { schema: { body: AccountsBody, response: { 200: ManufacturingAccountsOut, ...ProductionRefused } }, preHandler: [requireEntityContext, requirePermission('manufacturing.accounts.manage')] },
    async (request: EntityRequest, reply) => {
      const { entityId } = request.params;
      const body = (request.body as z.output<typeof AccountsBody>);
      const ids = [body.wipAccountId, ...(body.conversionAccountId ? [body.conversionAccountId] : [])];
      const rows = (await pg.query(
        `SELECT a.id, a.code, a.account_type, a.is_active FROM account a JOIN chart_of_accounts c ON c.id = a.chart_of_accounts_id
         WHERE c.legal_entity_id = $1 AND a.id = ANY($2::uuid[])`, [entityId, ids]
      )).rows as Array<{ id: string; code: string; account_type: string; is_active: boolean }>;
      const checks = [
        { key: 'wip', label: 'work in progress', id: body.wipAccountId, type: 'ASSET', kind: 'an asset account', needed: 'asset' },
        ...(body.conversionAccountId ? [{ key: 'conversion', label: 'conversion cost', id: body.conversionAccountId, type: 'EXPENSE', kind: 'an expense account', needed: 'expense' }] : []),
      ];
      for (const check of checks) {
        const account = rows.find((r) => r.id === check.id);
        if (!account) return reply.code(400).send(refusal('setup_account_other', `The ${check.label} account is not an account of this entity`, { setupAccount: check.key }));
        if (!account.is_active) return reply.code(400).send(refusal('setup_account_inactive', `The ${check.label} account ${account.code} is not active`, { setupAccount: check.key, account: account.code }));
        if (account.account_type !== check.type) {
          return reply.code(400).send(refusal('setup_account_type', `The ${check.label} account ${account.code} must be ${check.kind}`, { setupAccount: check.key, account: account.code, needed: check.needed }));
        }
      }
      // Work in progress is not stock: an item's inventory account would count it twice in the inventory reconciliation.
      const stockAccount = (await pg.query('SELECT code FROM item WHERE legal_entity_id = $1 AND inventory_account_id = $2 LIMIT 1', [entityId, body.wipAccountId])).rows[0];
      if (stockAccount) return reply.code(400).send(refusal('wip_account_is_inventory', `The work in progress account is item ${stockAccount.code}'s inventory account: give it an account of its own`, { item: stockAccount.code }));
      // Orders in progress hold materials on the account set now, and complete against whichever is set then.
      const set = await readAccounts(entityId);
      if (set && set.wipAccountId !== body.wipAccountId) {
        const { orders } = await reconcileWip(pg, entityId, 'infinity');
        if (orders[0]) {
          return reply.code(409).send(refusal('wip_account_in_use', `Production order ${orders[0].orderNumber} still holds materials in work in progress: complete it or return them before changing the account`,
            { order: orders[0].orderNumber, count: orders.length }));
        }
      }
      const { tenantId, userId } = request.tenantContext!;
      await pg.query(
        `INSERT INTO manufacturing_accounts (legal_entity_id, tenant_id, wip_account_id, conversion_account_id, updated_by)
         VALUES ($1,$2,$3,$4,$5)
         ON CONFLICT (legal_entity_id) DO UPDATE SET wip_account_id = EXCLUDED.wip_account_id,
           conversion_account_id = CASE WHEN $6::boolean THEN EXCLUDED.conversion_account_id ELSE manufacturing_accounts.conversion_account_id END,
           updated_by = EXCLUDED.updated_by, updated_at = now()`,
        [entityId, tenantId, body.wipAccountId, body.conversionAccountId ?? null, userId, body.conversionAccountId !== undefined]
      );
      return readAccounts(entityId);
    });

  // ---- Bills of materials ----

  fastify.get<{ Params: { entityId: string } }>('/entities/:entityId/boms', { schema: { response: { 200: BomListOut } }, preHandler: read }, async (request: EntityRequest) => {
    const rows = (await pg.query(
      `SELECT b.id, b.code, b.name, b.finished_item_id, i.code AS item_code, i.name AS item_name, i.name_ar AS item_name_ar,
              b.output_quantity::text AS output_quantity, b.is_active, (SELECT count(*)::int FROM bom_line l WHERE l.bom_id = b.id) AS line_count
       FROM bom b JOIN item i ON i.id = b.finished_item_id WHERE b.legal_entity_id = $1 ORDER BY b.code`, [request.params.entityId]
    )).rows;
    return { boms: rows };
  });

  fastify.get<{ Params: { entityId: string; id: string } }>('/entities/:entityId/boms/:id', { schema: { response: { 200: BomOut, ...ProductionRefused } }, preHandler: read }, async (request: IdRequest, reply) => {
    const bom = await readBom(request.params.entityId, request.params.id);
    if (!bom) return reply.code(404).send(refusal('bom_not_found', 'Bill of materials not found'));
    return bom;
  });

  fastify.post<{ Params: { entityId: string } }>('/entities/:entityId/boms',
    { schema: { body: BomCreate, response: { 201: BomOut, ...ProductionRefused } }, preHandler: [requireEntityContext, requirePermission('manufacturing.bom.manage')] },
    async (request: EntityRequest, reply) => {
      const { entityId } = request.params;
      const body = (request.body as z.output<typeof BomCreate>);
      let id: string;
      try {
        id = await fastify.pg.transaction(async () => {
          const finished = await stockItem(entityId, body.finishedItemId);
          if (finished.production_role !== 'FINISHED_GOOD') {
            throw new Refusal(400, refusal('bom_item_not_finished_good', `Item ${finished.code} is not marked as a finished good`, { item: finished.code }));
          }
          await checkBomLines(entityId, body.finishedItemId, body.lines);
          const code = body.code || await takeSeriesNumber(fastify.pg as never, entityId, 'BOM');
          if (!code) throw new Refusal(400, refusal('bom_code_needed', 'Give the bill of materials a code: its numbering series is stopped'));
          await lockIdempotencyKey(fastify.pg, 'bom-code', entityId, code.toUpperCase());
          if ((await pg.query('SELECT 1 FROM bom WHERE legal_entity_id = $1 AND upper(code) = upper($2)', [entityId, code])).rows.length) {
            throw new Refusal(409, refusal('bom_code_used', `Bill of materials ${code} already exists`, { code }));
          }
          const { tenantId, userId } = request.tenantContext!;
          const bom = (await pg.query(
            `INSERT INTO bom (tenant_id, legal_entity_id, code, name, finished_item_id, output_quantity, created_by)
             VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`,
            [tenantId, entityId, code, body.name, body.finishedItemId, Money.toString(body.outputQuantity, QUANTITY_SCALE), userId]
          )).rows[0];
          await writeBomLines(tenantId, bom.id, body.lines);
          return bom.id as string;
        });
      } catch (error) {
        return refused(reply, error);
      }
      return reply.code(201).send(await readBom(entityId, id));
    });

  // Changing a bill changes orders made from it later; orders already made keep the materials they were given.
  fastify.patch<{ Params: { entityId: string; id: string } }>('/entities/:entityId/boms/:id',
    { schema: { body: BomChange, response: { 200: BomOut, ...ProductionRefused } }, preHandler: [requireEntityContext, requirePermission('manufacturing.bom.manage')] },
    async (request: IdRequest, reply) => {
      const { entityId, id } = request.params;
      const body = (request.body as z.output<typeof BomChange>);
      try {
        await fastify.pg.transaction(async () => {
          const bom = (await pg.query('SELECT id, finished_item_id FROM bom WHERE id = $1 AND legal_entity_id = $2 FOR UPDATE', [id, entityId])).rows[0];
          if (!bom) throw new Refusal(404, refusal('bom_not_found', 'Bill of materials not found'));
          if (body.lines) {
            await checkBomLines(entityId, bom.finished_item_id, body.lines);
            await writeBomLines(request.tenantContext!.tenantId, id, body.lines);
          }
          await pg.query(
            `UPDATE bom SET name = COALESCE($3, name), output_quantity = COALESCE($4, output_quantity), is_active = COALESCE($5, is_active), updated_at = now()
             WHERE id = $1 AND legal_entity_id = $2`,
            [id, entityId, body.name ?? null, body.outputQuantity ? Money.toString(body.outputQuantity, QUANTITY_SCALE) : null, body.isActive ?? null]
          );
        });
      } catch (error) {
        return refused(reply, error);
      }
      return readBom(entityId, id);
    });

  // ---- Production orders ----

  fastify.get<{ Params: { entityId: string } }>('/entities/:entityId/production-orders', { schema: { response: { 200: ProductionOrderListOut } }, preHandler: read }, async (request: EntityRequest) => {
    const rows = (await pg.query(`SELECT ${ORDER_COLUMNS} FROM ${ORDER_FROM} WHERE o.legal_entity_id = $1 ORDER BY o.planned_date DESC, o.order_number DESC`,
      [request.params.entityId])).rows;
    return { orders: rows };
  });

  fastify.get<{ Params: { entityId: string; id: string } }>('/entities/:entityId/production-orders/:id', { schema: { response: { 200: ProductionOrderOut, ...ProductionRefused } }, preHandler: read }, async (request: IdRequest, reply) => {
    const order = await readOrder(request.params.entityId, request.params.id);
    if (!order) return reply.code(404).send(refusal('production_order_not_found', 'Production order not found'));
    return order;
  });

  fastify.post<{ Params: { entityId: string } }>('/entities/:entityId/production-orders',
    { schema: { body: OrderCreate, response: { 200: ProductionOrderOut, 201: ProductionOrderOut, ...ProductionRefused } }, preHandler: [requireEntityContext, requirePermission('manufacturing.order.create')] },
    async (request: EntityRequest, reply) => {
      const { entityId } = request.params;
      const body = (request.body as z.output<typeof OrderCreate>);
      return withIdempotencyLock(fastify.pg, 'production_order', entityId, body.idempotencyKey, async () => {
        const existing = (await pg.query('SELECT id FROM production_order WHERE legal_entity_id = $1 AND idempotency_key = $2', [entityId, body.idempotencyKey])).rows[0];
        if (existing) return reply.code(200).send(await readOrder(entityId, existing.id));
        let id: string;
        try {
          id = await fastify.pg.transaction(async () => {
            const bom = await readBom(entityId, body.bomId);
            if (!bom) throw new Refusal(404, refusal('bom_not_found', 'Bill of materials not found'));
            if (!bom.is_active) throw new Refusal(400, refusal('bom_inactive', `Bill of materials ${bom.code} is not in use`, { code: bom.code }));
            await stockItem(entityId, bom.finished_item_id);
            await activeWarehouse(entityId, body.materialsWarehouseId);
            await activeWarehouse(entityId, body.outputWarehouseId);
            const number = body.orderNumber || await takeSeriesNumber(fastify.pg as never, entityId, 'PRODUCTION_ORDER', body.plannedDate) || '';
            if (!number) throw new Refusal(400, refusal('production_order_number_needed', 'Give the production order a number: the company has no numbering series for production orders'));
            await lockIdempotencyKey(fastify.pg, 'production-order-number', entityId, number);
            if ((await pg.query('SELECT 1 FROM production_order WHERE legal_entity_id = $1 AND order_number = $2', [entityId, number])).rows.length) {
              throw new Refusal(409, refusal('production_order_number_used', `Production order ${number} already exists`, { order: number }));
            }
            const { tenantId, userId } = request.tenantContext!;
            const order = (await pg.query(
              `INSERT INTO production_order (tenant_id, legal_entity_id, order_number, bom_id, finished_item_id, planned_quantity, planned_date,
                 materials_warehouse_id, output_warehouse_id, notes, idempotency_key, created_by)
               VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING id`,
              [tenantId, entityId, number, bom.id, bom.finished_item_id, Money.toString(body.quantity, QUANTITY_SCALE), body.plannedDate,
                body.materialsWarehouseId, body.outputWarehouseId, body.notes ?? null, body.idempotencyKey, userId]
            )).rows[0];
            for (const line of bom.lines as Array<{ line_number: number; item_id: string; quantity: string; scrap_percent: string }>) {
              await pg.query(
                'INSERT INTO production_order_line (order_id, tenant_id, line_number, item_id, required_quantity) VALUES ($1,$2,$3,$4,$5)',
                [order.id, tenantId, line.line_number, line.item_id, requiredQuantity({ quantity: line.quantity, scrapPercent: line.scrap_percent }, bom.output_quantity, body.quantity)]
              );
            }
            return order.id as string;
          });
        } catch (error) {
          return refused(reply, error);
        }
        return reply.code(201).send(await readOrder(entityId, id));
      });
    });

  const statusChange = async (request: IdRequest, reply: FastifyReply, work: () => Promise<void>) => {
    try {
      await fastify.pg.transaction(work);
    } catch (error) {
      return refused(reply, error);
    }
    return readOrder(request.params.entityId, request.params.id);
  };

  fastify.post<{ Params: { entityId: string; id: string } }>('/entities/:entityId/production-orders/:id/release',
    { schema: { response: { 200: ProductionOrderOut, ...ProductionRefused } }, preHandler: [requireEntityContext, requirePermission('manufacturing.order.create')] },
    async (request: IdRequest, reply) => statusChange(request, reply, async () => {
      const order = await lockOrder(request.params.entityId, request.params.id, ['DRAFT']);
      await pg.query(`UPDATE production_order SET status = 'RELEASED', released_by = $2, released_at = now(), updated_at = now() WHERE id = $1`,
        [order.id, request.tenantContext!.userId]);
    }));

  // Cancelling: only while the order holds nothing (materials issued are returned first).
  const cancelBody = z.object({ reason: z.string().trim().min(1).max(500) });
  fastify.post<{ Params: { entityId: string; id: string } }>('/entities/:entityId/production-orders/:id/cancel',
    { schema: { body: cancelBody, response: { 200: ProductionOrderOut, ...ProductionRefused } }, preHandler: [requireEntityContext, requirePermission('manufacturing.order.create')] },
    async (request: IdRequest, reply) => {
      const body = (request.body as z.output<typeof cancelBody>);
      return statusChange(request, reply, async () => {
        const order = await lockOrder(request.params.entityId, request.params.id, ['DRAFT', 'RELEASED']);
        const held = (await pg.query('SELECT 1 FROM production_order_line WHERE order_id = $1 AND (issued_quantity <> 0 OR issued_value <> 0) LIMIT 1', [order.id])).rows.length;
        if (held) throw new Refusal(409, refusal('production_order_has_wip', `Production order ${order.order_number} still holds materials: return them first`, { order: order.order_number }));
        await pg.query(`UPDATE production_order SET status = 'CANCELLED', cancelled_reason = $2, updated_at = now() WHERE id = $1`, [order.id, body.reason]);
      });
    });

  // Issuing materials to the order (by default, what is still needed of each).
  fastify.post<{ Params: { entityId: string; id: string } }>('/entities/:entityId/production-orders/:id/issue',
    { schema: { body: IssueBody, response: { 200: ProductionOrderOut, 201: ProductionOrderOut, ...ProductionRefused } }, preHandler: [requireEntityContext, requirePermission('manufacturing.order.execute')] },
    async (request: IdRequest, reply) => {
      const { entityId, id } = request.params;
      const body = (request.body as z.output<typeof IssueBody>);
      return once(request, reply, 'production-issue', body.idempotencyKey, async () => {
        const order = await lockOrder(entityId, id, ['RELEASED']);
        const accounts = await needAccounts(entityId);
        await openPeriod(entityId, body.date);
        const lines = await orderLines(order.id);
        const wanted = body.lines
          ? body.lines.map((l) => {
            const line = lines.find((x) => x.item_id === l.itemId);
            if (!line) throw new Refusal(400, refusal('production_item_not_on_order', 'A material given is not on the order'));
            return { line, quantity: Money.toString(l.quantity, QUANTITY_SCALE) };
          })
          : lines.filter((l) => Money.gt(l.required, l.issued)).map((l) => ({ line: l, quantity: Money.toString(Money.sub(l.required, l.issued), QUANTITY_SCALE) }));
        if (wanted.length === 0) throw new Refusal(400, refusal('production_nothing_to_issue', `Everything production order ${order.order_number} needs has been issued`, { order: order.order_number }));
        const entries: Array<{ accountId: string; side: 'debit' | 'credit'; amount: string }> = [];
        const ids: string[] = [];
        for (const { line, quantity: amount } of [...wanted].sort((a, b) => a.line.item_id.localeCompare(b.line.item_id))) {
          await lockIdempotencyKey(fastify.pg, 'inventory-item', entityId, line.item_id);
          const inventoryAccount = needInventoryAccount(line);
          const movement = await move(request, order, 'PRODUCTION_ISSUE', line.item_id, order.materials_warehouse_id, amount, body.date,
            `production-issue:${id}:${body.idempotencyKey}:${line.item_id}`);
          const value = Money.toString(Money.neg(movement.value_change));
          await pg.query('UPDATE production_order_line SET issued_quantity = issued_quantity + $2, issued_value = issued_value + $3 WHERE id = $1', [line.id, amount, value]);
          entries.push({ accountId: accounts.wipAccountId, side: 'debit', amount: value }, { accountId: inventoryAccount, side: 'credit', amount: value });
          ids.push(movement.id);
        }
        const journal = await post(request, body.date, `Materials issued to production order ${order.order_number}`, `production-issue-post:${id}:${body.idempotencyKey}`,
          { productionOrderId: order.id, orderNumber: order.order_number }, grouped(entries));
        if (journal) await pg.query('UPDATE inventory_movement SET journal_id = $1 WHERE id = ANY($2::uuid[])', [journal.id, ids]);
      });
    });

  // Returning unused materials from the order, at what they were issued at.
  fastify.post<{ Params: { entityId: string; id: string } }>('/entities/:entityId/production-orders/:id/return',
    { schema: { body: ReturnBody, response: { 200: ProductionOrderOut, 201: ProductionOrderOut, ...ProductionRefused } }, preHandler: [requireEntityContext, requirePermission('manufacturing.order.execute')] },
    async (request: IdRequest, reply) => {
      const { entityId, id } = request.params;
      const body = (request.body as z.output<typeof ReturnBody>);
      return once(request, reply, 'production-return', body.idempotencyKey, async () => {
        const order = await lockOrder(entityId, id, ['RELEASED']);
        const accounts = await needAccounts(entityId);
        await openPeriod(entityId, body.date);
        const lines = await orderLines(order.id);
        const entries: Array<{ accountId: string; side: 'debit' | 'credit'; amount: string }> = [];
        const ids: string[] = [];
        for (const wanted of [...body.lines].sort((a, b) => a.itemId.localeCompare(b.itemId))) {
          const line = lines.find((x) => x.item_id === wanted.itemId);
          if (!line) throw new Refusal(400, refusal('production_item_not_on_order', 'A material given is not on the order'));
          const amount = Money.toString(wanted.quantity, QUANTITY_SCALE);
          const back = returnedValue(line.issued, line.value, amount);
          if ('problem' in back) throw new Refusal(400, refusal(back.code, `Item ${line.code}: ${back.problem}`, { item: line.code }));
          await lockIdempotencyKey(fastify.pg, 'inventory-item', entityId, line.item_id);
          const inventoryAccount = needInventoryAccount(line);
          const movement = await move(request, order, 'PRODUCTION_RETURN', line.item_id, order.materials_warehouse_id, amount, body.date,
            `production-return:${id}:${body.idempotencyKey}:${line.item_id}`, back.value);
          await pg.query('UPDATE production_order_line SET issued_quantity = issued_quantity - $2, issued_value = issued_value - $3 WHERE id = $1', [line.id, amount, back.value]);
          entries.push({ accountId: inventoryAccount, side: 'debit', amount: back.value }, { accountId: accounts.wipAccountId, side: 'credit', amount: back.value });
          ids.push(movement.id);
        }
        const journal = await post(request, body.date, `Materials returned from production order ${order.order_number}`, `production-return-post:${id}:${body.idempotencyKey}`,
          { productionOrderId: order.id, orderNumber: order.order_number }, grouped(entries));
        if (journal) await pg.query('UPDATE inventory_movement SET journal_id = $1 WHERE id = ANY($2::uuid[])', [journal.id, ids]);
      });
    });

  // Completing: the finished goods come in at the order's actual cost and the order leaves nothing in work in progress.
  fastify.post<{ Params: { entityId: string; id: string } }>('/entities/:entityId/production-orders/:id/complete',
    { schema: { body: CompleteBody, response: { 200: ProductionOrderOut, 201: ProductionOrderOut, ...ProductionRefused } }, preHandler: [requireEntityContext, requirePermission('manufacturing.order.execute')] },
    async (request: IdRequest, reply) => {
      const { entityId, id } = request.params;
      const body = (request.body as z.output<typeof CompleteBody>);
      return once(request, reply, 'production-receipt', body.idempotencyKey, async () => {
        const order = await lockOrder(entityId, id, ['RELEASED']);
        const accounts = await needAccounts(entityId);
        await openPeriod(entityId, body.date);
        const lines = await orderLines(order.id);
        if (!lines.some((l) => Money.isPositive(l.issued))) {
          throw new Refusal(409, refusal('production_nothing_issued', `No materials have been issued to production order ${order.order_number}`, { order: order.order_number }));
        }
        const last = (await pg.query(`SELECT MAX(movement_date)::text AS day FROM inventory_movement WHERE reference_type = 'production_order' AND reference_id = $1`, [order.id])).rows[0]?.day as string | null;
        if (last && last > body.date) throw new Refusal(409, refusal('production_complete_before_issue', `Materials were moved for this order on ${last}: complete it on or after that day`, { day: last }));
        const cost = finishedCost(lines.map((l) => ({ issuedValue: l.value })), Money.round(body.conversionCost), body.producedQuantity);
        if (Money.isPositive(cost.conversion) && !accounts.conversionAccountId) {
          throw new Refusal(422, { ...refusal('conversion_account_missing', 'Set the conversion cost account before applying labour and overhead'), missingManufacturingAccounts: true });
        }
        const finished = await stockItem(entityId, order.finished_item_id);
        const finishedAccount = needInventoryAccount(finished);
        await lockIdempotencyKey(fastify.pg, 'inventory-item', entityId, finished.id);
        const produced = Money.toString(body.producedQuantity, QUANTITY_SCALE);
        const movement = await move(request, order, 'PRODUCTION_RECEIPT', finished.id, order.output_warehouse_id, produced, body.date,
          `production-receipt:${id}:${body.idempotencyKey}`, cost.value);
        const journal = await post(request, body.date, `Production order ${order.order_number} completed`, `production-receipt-post:${id}:${body.idempotencyKey}`,
          { productionOrderId: order.id, orderNumber: order.order_number }, [
            { accountId: finishedAccount, side: 'debit', txn: cost.value, func: cost.value },
            { accountId: accounts.wipAccountId, side: 'credit', txn: cost.material, func: cost.material },
            ...(Money.isPositive(cost.conversion) ? [{ accountId: accounts.conversionAccountId!, side: 'credit' as const, txn: cost.conversion, func: cost.conversion }] : []),
          ]);
        if (journal) await pg.query('UPDATE inventory_movement SET journal_id = $1 WHERE id = $2', [journal.id, movement.id]);
        await pg.query(
          `UPDATE production_order SET status = 'COMPLETED', produced_quantity = $2, completed_date = $3, material_cost = $4, conversion_cost = $5,
             finished_value = $6, completion_journal_id = $7, completed_by = $8, updated_at = now() WHERE id = $1`,
          [order.id, produced, body.date, cost.material, cost.conversion, cost.value, journal?.id ?? null, request.tenantContext!.userId]
        );
      });
    });

  // Work in progress against the ledger, as of a date: materials held by orders not completed by then.
  const wipQuery = z.object({ asOfDate: dateSchema.optional() });
  fastify.get<{ Params: { entityId: string } }>('/entities/:entityId/manufacturing/wip', { schema: { querystring: wipQuery, response: { 200: WipOut } }, preHandler: [...read, requirePermission(SEES_COST)] }, async (request: EntityRequest) => {
    const { entityId } = request.params;
    const query = parseRequest(wipQuery, request.query ?? {}, 'query');
    const asOf = query.asOfDate ?? businessToday();
    return reconcileWip(pg, entityId, asOf);
  });
}

export type WipReconciliation = {
  asOfDate: string;
  accountId: string | null;
  orders: Array<{ orderId: string; orderNumber: string; status: string; value: string }>;
  register: string;
  ledger: string;
  difference: string;
  otherEntries: Array<{ journalId: string; journalNumber: string; accountingDate: string; source: string; description: string | null; amount: string }>;
  otherEntriesTotal: string;
  unexplained: string;
};

/** Work in progress: materials issued less returned to orders not completed by the date, against the WIP account. */
export async function reconcileWip(pg: Queryable, entityId: string, asOf: string): Promise<WipReconciliation> {
  const account = (await pg.query('SELECT wip_account_id FROM manufacturing_accounts WHERE legal_entity_id = $1', [entityId])).rows[0]?.wip_account_id as string | undefined;
  const orders = (await pg.query(
    `SELECT o.id, o.order_number, o.status, COALESCE(SUM(-m.value_change), 0)::text AS value
     FROM production_order o JOIN inventory_movement m ON m.reference_type = 'production_order' AND m.reference_id = o.id
       AND m.movement_type IN ('PRODUCTION_ISSUE', 'PRODUCTION_RETURN') AND m.movement_date <= $2::date
     WHERE o.legal_entity_id = $1 AND (o.completed_date IS NULL OR o.completed_date > $2::date)
     GROUP BY o.id HAVING SUM(-m.value_change) <> 0 ORDER BY o.order_number`, [entityId, asOf]
  )).rows as Array<{ id: string; order_number: string; status: string; value: string }>;
  const register = Money.sum(orders.map((o) => o.value));
  let ledger = Money.of(0);
  let others: Array<{ id: string; journal_number: string; accounting_date: string; source: string; description: string | null; amount: string }> = [];
  if (account) {
    ledger = Money.orZero((await pg.query(
      `SELECT SUM(l.debit_func - l.credit_func)::text AS amount FROM journal_line l JOIN journal_header h ON h.id = l.journal_id
       WHERE h.legal_entity_id = $1 AND h.posted_at IS NOT NULL AND h.accounting_date <= $2::date AND l.account_id = $3`, [entityId, asOf, account]
    )).rows[0]?.amount);
    others = (await pg.query(
      `SELECT h.id, h.journal_number, h.accounting_date::text AS accounting_date, h.source, h.description, SUM(l.debit_func - l.credit_func)::text AS amount
       FROM journal_line l JOIN journal_header h ON h.id = l.journal_id
       WHERE h.legal_entity_id = $1 AND h.posted_at IS NOT NULL AND h.accounting_date <= $2::date AND l.account_id = $3 AND h.source <> 'PRODUCTION'
       GROUP BY h.id ORDER BY h.accounting_date, h.journal_number`, [entityId, asOf, account]
    )).rows;
  }
  const otherTotal = Money.sum(others.map((o) => o.amount));
  const difference = Money.sub(ledger, register);
  return {
    asOfDate: asOf,
    accountId: account ?? null,
    orders: orders.map((o) => ({ orderId: o.id, orderNumber: o.order_number, status: o.status, value: Money.toString(o.value) })),
    register: Money.toString(register),
    ledger: Money.toString(ledger),
    difference: Money.toString(difference),
    otherEntries: others.map((o) => ({ journalId: o.id, journalNumber: o.journal_number, accountingDate: o.accounting_date, source: o.source, description: o.description, amount: Money.toString(o.amount) })),
    otherEntriesTotal: Money.toString(otherTotal),
    unexplained: Money.toString(Money.sub(difference, otherTotal)),
  };
}
