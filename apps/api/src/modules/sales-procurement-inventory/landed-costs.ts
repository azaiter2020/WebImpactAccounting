import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { Money, type MoneyInput } from '@impact-erp/domain';
import { decimal } from '../../utils/decimal.js';
import { requirePermission } from '../../middleware/auth.js';
import { requireEntityContext } from '../../middleware/tenant-context.js';
import { parseRequest, isoDate } from '../../utils/request-validation.js';
import { refusal } from '../../utils/refusal.js';
import { Refusal, createPostedJournal, type PostingLine } from '../ar-ap-cash/document-posting.js';
import { takeSeriesNumber } from '../ar-ap-cash/document-series.js';
import { QUANTITY_SCALE } from './inventory-valuation.js';
import { InventoryRefused, LandedCostListOut, LandedCostOut, LandedReceiptsOut } from './inventory-schemas.js';
import { changeStockOf, lockStock } from './inventory-routes.js';
import type { Queryable } from '../../plugins/queryable.js';
import { SEES_COST } from '../../services/field-access.js';

/**
 * Landed costs (IAS 2.10-11; migration 20261222210000): freight, import
 * duties, insurance and handling are part of what goods cost. A voucher
 * spreads an amount over chosen goods receipts by their value or their
 * quantity (the last receipt takes the rounding). For each receipt, the share
 * for what is still in its warehouse (no more than the receipt brought) goes
 * into the stock there as a LANDED_COST movement (no quantity, value only:
 * the average cost rises); the share for goods already gone goes to cost of
 * sales. Posted at once:
 *
 *   Dr each item's inventory account (and cost of sales account), Cr clearing
 *
 * where the clearing account is where the charge was booked (the freight or
 * customs supplier's invoice). dryRun works the split out without posting.
 */

const dateSchema = isoDate;

const LandedCostSchema = z.object({
  /** Empty: the next number of the company's landed cost series (a dry run takes none). */
  landedCostNumber: z.string().trim().max(50).default(''),
  landedCostDate: dateSchema,
  description: z.string().trim().min(1, 'A reason is required').max(2000),
  amount: decimal('positive'),
  method: z.enum(['VALUE', 'QUANTITY']),
  clearingAccountId: z.string().uuid(),
  receiptIds: z.array(z.string().uuid()).min(1).max(100),
  idempotencyKey: z.string().min(1).max(255),
  dryRun: z.boolean().optional(),
});

/** Spreads `amount` over the weights, rounded, the last taking what rounding leaves. Null when the weights add up to nothing. */
export function allocate(amount: MoneyInput, weights: MoneyInput[]): string[] | null {
  const total = Money.sum(weights.map((w) => Money.of(w)));
  if (!Money.isPositive(total)) return null;
  let given = Money.ZERO;
  return weights.map((w, i) => {
    const share = i === weights.length - 1 ? Money.sub(amount, given) : Money.round(Money.div(Money.mul(amount, w), total));
    given = Money.add(given, share);
    return Money.toString(share);
  });
}

/**
 * How much of each receipt is still in stock, for receipts of one item into one warehouse: what is on hand is
 * taken to be from the newest receipts (the oldest goods went first), each no more than it brought.
 */
export function keptOf(receipts: Array<{ received: MoneyInput; date: string; number: string }>, onHand: MoneyInput): string[] {
  const order = receipts.map((r, i) => ({ ...r, i })).sort((a, b) => b.date.localeCompare(a.date) || b.number.localeCompare(a.number));
  let left = Money.isPositive(onHand) ? Money.of(onHand) : Money.ZERO;
  const kept: string[] = new Array(receipts.length);
  for (const r of order) {
    const take = Money.gt(left, r.received) ? Money.of(r.received) : left;
    left = Money.sub(left, take);
    kept[r.i] = Money.toString(take, QUANTITY_SCALE);
  }
  return kept;
}

/** The part of a receipt's share for what is still in stock: kept over received. */
export function stockPart(share: MoneyInput, received: MoneyInput, kept: MoneyInput): string {
  return Money.toString(Money.eq(kept, received) ? Money.of(share) : Money.round(Money.div(Money.mul(share, kept), received)));
}

type ReceiptRow = {
  id: string; movement_number: string; movement_date: string; item_id: string; item_code: string; warehouse_id: string; warehouse_code: string;
  quantity: string; value_change: string; inventory_account_id: string | null; cogs_account_id: string | null;
};

export async function landedCostRoutes(fastify: FastifyInstance) {
  const pg = fastify.pg as unknown as Queryable & { transaction: <T>(fn: (client: Queryable) => Promise<T>) => Promise<T> };

  const readVoucher = async (entityId: string, where: string, params: unknown[]) => {
    const vouchers = (await pg.query(
      `SELECT l.id, l.landed_cost_number, l.landed_cost_date::text AS landed_cost_date, l.method, l.amount::text AS amount,
              l.to_stock::text AS to_stock, l.to_cost_of_sales::text AS to_cost_of_sales, l.description, l.journal_id, j.journal_number,
              a.id AS account_id, a.code AS account_code, a.name_en AS account_name, a.name_ar AS account_name_ar, l.created_at
       FROM landed_cost l JOIN account a ON a.id = l.clearing_account_id LEFT JOIN journal_header j ON j.id = l.journal_id
       WHERE l.legal_entity_id = $1 ${where} ORDER BY l.landed_cost_date DESC, l.created_at DESC LIMIT 50`,
      [entityId, ...params]
    )).rows;
    const lines = vouchers.length === 0 ? [] : (await pg.query(
      `SELECT r.landed_cost_id, m.id AS receipt_id, m.movement_number, m.movement_date::text AS movement_date, i.code AS item_code, i.name AS item_name,
              i.name_ar AS item_name_ar, w.code AS warehouse_code, r.allocated::text AS allocated, r.to_stock::text AS to_stock,
              r.to_cost_of_sales::text AS to_cost_of_sales
       FROM landed_cost_receipt r JOIN inventory_movement m ON m.id = r.receipt_id JOIN item i ON i.id = m.item_id
       JOIN warehouse w ON w.id = m.to_warehouse_id
       WHERE r.landed_cost_id = ANY($1::uuid[]) ORDER BY m.movement_date, m.movement_number`,
      [vouchers.map((v) => v.id)]
    )).rows;
    return vouchers.map((v) => voucherOut(v, lines.filter((l) => l.landed_cost_id === v.id)));
  };

  // Goods receipts landed costs can go on, newest first.
  const receiptsQuery = z.object({ fromDate: dateSchema.optional(), toDate: dateSchema.optional() });
  fastify.get<{ Params: { entityId: string }; Querystring: Record<string, string> }>(
    '/entities/:entityId/landed-costs/receipts',
    { schema: { querystring: receiptsQuery, response: { 200: LandedReceiptsOut } }, preHandler: [requireEntityContext, requirePermission('inventory.item.read'), requirePermission(SEES_COST)] },
    async (request) => {
      const { entityId } = parseRequest(z.object({ entityId: z.string().uuid() }), request.params);
      const query = parseRequest(receiptsQuery, request.query ?? {});
      const rows = (await pg.query(
        `SELECT m.id, m.movement_number, m.movement_date::text AS movement_date, i.code AS item_code, i.name AS item_name, i.name_ar AS item_name_ar,
                w.code AS warehouse_code, m.quantity::text AS quantity, m.value_change::text AS value,
                COALESCE((SELECT SUM(r.allocated) FROM landed_cost_receipt r WHERE r.receipt_id = m.id), 0)::text AS landed
         FROM inventory_movement m JOIN item i ON i.id = m.item_id JOIN warehouse w ON w.id = m.to_warehouse_id
         WHERE m.legal_entity_id = $1 AND m.movement_type = 'RECEIPT' AND m.status = 'POSTED'
           AND ($2::date IS NULL OR m.movement_date >= $2::date) AND ($3::date IS NULL OR m.movement_date <= $3::date)
         ORDER BY m.movement_date DESC, m.movement_number DESC LIMIT 200`,
        [entityId, query.fromDate ?? null, query.toDate ?? null]
      )).rows;
      return {
        receipts: rows.map((r) => ({
          id: r.id, movementNumber: r.movement_number, movementDate: r.movement_date, itemCode: r.item_code, itemName: r.item_name,
          itemNameAr: r.item_name_ar, warehouseCode: r.warehouse_code, quantity: Money.toString(r.quantity, QUANTITY_SCALE),
          value: Money.toString(r.value), landed: Money.toString(r.landed),
        })),
      };
    }
  );

  fastify.get<{ Params: { entityId: string } }>(
    '/entities/:entityId/landed-costs',
    { schema: { response: { 200: LandedCostListOut } }, preHandler: [requireEntityContext, requirePermission('inventory.item.read'), requirePermission(SEES_COST)] },
    async (request) => {
      const { entityId } = parseRequest(z.object({ entityId: z.string().uuid() }), request.params);
      return { landedCosts: await readVoucher(entityId, '', []) };
    }
  );

  fastify.post<{ Params: { entityId: string } }>(
    '/entities/:entityId/landed-costs',
    { schema: { body: LandedCostSchema, response: { 200: LandedCostOut, 201: LandedCostOut, ...InventoryRefused } }, preHandler: [requireEntityContext, requirePermission('inventory.landed_cost.create'), requirePermission(SEES_COST)] },
    async (request, reply) => {
      const { entityId } = parseRequest(z.object({ entityId: z.string().uuid() }), request.params);
      const body = (request.body as z.output<typeof LandedCostSchema>);
      const { tenantId, userId } = request.tenantContext!;
      const receiptIds = [...new Set(body.receiptIds)];
      let number = body.landedCostNumber;
      try {
        const outcome = await pg.transaction(async () => {
          await pg.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [`landed-cost:${entityId}:${body.idempotencyKey}`]);
          if (!body.dryRun) {
            const again = (await pg.query('SELECT id FROM landed_cost WHERE legal_entity_id = $1 AND idempotency_key = $2', [entityId, body.idempotencyKey])).rows[0];
            if (again) return { status: 200, id: again.id as string };
            number = body.landedCostNumber || await takeSeriesNumber(pg as never, entityId, 'LANDED_COST', body.landedCostDate) || '';
            if (!number) throw new Refusal(400, refusal('landed_cost_number_needed', 'Give the landed cost a number: the company has no numbering series for landed costs'));
            const taken = (await pg.query('SELECT 1 FROM landed_cost WHERE legal_entity_id = $1 AND landed_cost_number = $2', [entityId, number])).rows[0];
            if (taken) throw new Refusal(409, refusal('landed_cost_number_taken', `Landed cost ${number} already exists`, { number }));
          }
          const clearing = (await pg.query(
            `SELECT a.id, a.code, a.name_en, a.name_ar, a.is_control_account FROM account a JOIN chart_of_accounts c ON c.id = a.chart_of_accounts_id
             WHERE a.id = $1 AND c.legal_entity_id = $2`,
            [body.clearingAccountId, entityId]
          )).rows[0];
          if (!clearing || clearing.is_control_account) {
            throw new Refusal(400, refusal('landed_cost_clearing_account', 'The charge comes off an account of the company that is not a control account (where the freight or duty invoice was booked)',
              { account: clearing?.code ?? '' }));
          }
          const receipts = (await pg.query(
            `SELECT m.id, m.movement_number, m.movement_date::text AS movement_date, m.item_id, i.code AS item_code, m.to_warehouse_id AS warehouse_id,
                    w.code AS warehouse_code, m.quantity::text AS quantity, m.value_change::text AS value_change, i.inventory_account_id, i.cogs_account_id
             FROM inventory_movement m JOIN item i ON i.id = m.item_id JOIN warehouse w ON w.id = m.to_warehouse_id
             WHERE m.id = ANY($1::uuid[]) AND m.legal_entity_id = $2 AND m.movement_type = 'RECEIPT' AND m.status = 'POSTED'
             ORDER BY m.movement_date, m.movement_number`,
            [receiptIds, entityId]
          )).rows as ReceiptRow[];
          if (receipts.length !== receiptIds.length) throw new Refusal(404, refusal('landed_cost_receipt_not_found', 'A goods receipt was not found'));
          const late = receipts.find((r) => r.movement_date > body.landedCostDate);
          if (late) {
            throw new Refusal(400, refusal('landed_cost_before_receipt', `Goods receipt ${late.movement_number} is dated ${late.movement_date}: date the landed cost on or after it`,
              { receipt: late.movement_number, day: late.movement_date }));
          }
          const shares = allocate(body.amount, receipts.map((r) => (body.method === 'VALUE' ? r.value_change : r.quantity)));
          if (!shares) throw new Refusal(400, refusal('landed_cost_no_basis', 'The receipts chosen have no value to spread the cost over: spread it by quantity'));
          const period = (await pg.query(
            `SELECT p.id FROM period p JOIN fiscal_calendar f ON f.id = p.fiscal_calendar_id
             WHERE f.legal_entity_id = $1 AND p.start_date <= $2::date AND p.end_date >= $2::date ORDER BY f.is_active DESC LIMIT 1`,
            [entityId, body.landedCostDate]
          )).rows[0];
          if (!period) throw new Refusal(422, refusal('period_missing_on', `No fiscal period covers ${body.landedCostDate}`, { day: body.landedCostDate }));

          // Each receipt's share: what is still in its warehouse takes its part, the rest is cost of sales.
          const keptBy = new Map<string, string>();
          const places = new Map<string, ReceiptRow[]>();
          for (const r of receipts) places.set(`${r.item_id}|${r.warehouse_id}`, [...(places.get(`${r.item_id}|${r.warehouse_id}`) ?? []), r]);
          for (const group of places.values()) {
            const stock = await lockStock(pg, group[0]!.warehouse_id, group[0]!.item_id);
            // Every way goods came in here counts, chosen or not: the newest of them hold what is on hand.
            const layers = (await pg.query(
              `SELECT id, movement_date::text AS movement_date,
                      (CASE WHEN movement_type = 'TRANSFER' THEN quantity ELSE quantity_change END)::text AS received,
                      lpad(row_number() OVER (ORDER BY movement_date, created_at, movement_number)::text, 10, '0') AS seq
               FROM inventory_movement
               WHERE item_id = $1 AND to_warehouse_id = $2 AND status = 'POSTED' AND (quantity_change > 0 OR movement_type = 'TRANSFER')`,
              [group[0]!.item_id, group[0]!.warehouse_id]
            )).rows as Array<{ id: string; movement_date: string; received: string; seq: string }>;
            const kept = keptOf(layers.map((l) => ({ received: l.received, date: l.movement_date, number: l.seq })), stock.quantity);
            layers.forEach((l, i) => { if (group.some((r) => r.id === l.id)) keptBy.set(l.id, kept[i]!); });
          }
          const split: Array<{ receipt: ReceiptRow; share: string; toStock: string; toCogs: string; kept: string }> = [];
          for (const [index, r] of receipts.entries()) {
            const later = (await pg.query(
              `SELECT max(movement_date)::text AS day FROM inventory_movement WHERE item_id = $1 AND status = 'POSTED'
                 AND (from_warehouse_id = $2 OR to_warehouse_id = $2) AND movement_date > $3::date`,
              [r.item_id, r.warehouse_id, body.landedCostDate]
            )).rows[0] as { day: string | null };
            if (later.day) {
              throw new Refusal(409, refusal('movement_out_of_order', `This item already has a movement dated ${later.day} here: record movements in date order`, { day: later.day }));
            }
            const share = shares[index]!;
            const kept = keptBy.get(r.id)!;
            const toStock = stockPart(share, r.quantity, kept);
            const toCogs = Money.toString(Money.sub(share, toStock));
            if (Money.isPositive(toStock) && !r.inventory_account_id) {
              throw new Refusal(422, { ...refusal('item_no_inventory_account', `Item ${r.item_code} has no inventory account`, { item: r.item_code }), missingItemAccount: 'inventory' });
            }
            if (!Money.isZero(toCogs) && !r.cogs_account_id) {
              throw new Refusal(422, { ...refusal('item_no_cogs_account', `Item ${r.item_code} has no cost of sales account`, { item: r.item_code }), missingItemAccount: 'cogs' });
            }
            split.push({ receipt: r, share, toStock, toCogs, kept });
          }
          const toStock = Money.toString(Money.sum(split.map((s) => Money.of(s.toStock))));
          const toCogs = Money.toString(Money.sum(split.map((s) => Money.of(s.toCogs))));

          if (body.dryRun) {
            return {
              status: 200,
              preview: voucherOut({
                id: null, landed_cost_number: number, landed_cost_date: body.landedCostDate, method: body.method,
                amount: Money.toString(body.amount), to_stock: toStock, to_cost_of_sales: toCogs, description: body.description,
                journal_id: null, journal_number: null, account_id: clearing.id, account_code: clearing.code, account_name: clearing.name_en,
                account_name_ar: clearing.name_ar, created_at: null,
              }, split.map((s) => ({
                receipt_id: s.receipt.id, movement_number: s.receipt.movement_number, movement_date: s.receipt.movement_date, item_code: s.receipt.item_code,
                item_name: null, item_name_ar: null, warehouse_code: s.receipt.warehouse_code, allocated: s.share, to_stock: s.toStock, to_cost_of_sales: s.toCogs,
              }))),
            };
          }

          const voucher = (await pg.query(
            `INSERT INTO landed_cost (tenant_id, legal_entity_id, landed_cost_number, landed_cost_date, period_id, clearing_account_id, method,
               amount, to_stock, to_cost_of_sales, description, idempotency_key, created_by)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) RETURNING id`,
            [tenantId, entityId, number, body.landedCostDate, period.id, clearing.id, body.method, Money.toString(body.amount),
              toStock, toCogs, body.description, body.idempotencyKey, userId]
          )).rows[0] as { id: string };
          const debits = new Map<string, Money>();
          const debit = (accountId: string, amount: MoneyInput) => debits.set(accountId, Money.add(debits.get(accountId) ?? Money.ZERO, amount));
          for (const [index, s] of split.entries()) {
            let movementId: string | null = null;
            if (Money.isPositive(s.toStock)) {
              const stock = await lockStock(pg, s.receipt.warehouse_id, s.receipt.item_id);
              await changeStockOf(pg, { tenantId, entityId }, stock, s.receipt.warehouse_id, s.receipt.item_id, '0', s.toStock);
              movementId = ((await pg.query(
                `INSERT INTO inventory_movement (tenant_id, legal_entity_id, movement_number, movement_date, movement_type, to_warehouse_id, item_id,
                   quantity, unit_cost, quantity_change, value_change, reference_type, reference_id, status, idempotency_key, created_by)
                 VALUES ($1,$2,$3,$4,'LANDED_COST',$5,$6,$7,$8,0,$9,'landed_cost',$10,'POSTED',$11,$12) RETURNING id`,
                [tenantId, entityId, `${number}-${index + 1}`, body.landedCostDate, s.receipt.warehouse_id, s.receipt.item_id, s.kept,
                  Money.toString(Money.round(Money.div(s.toStock, s.kept))), s.toStock, voucher.id, `landed-cost:${voucher.id}:${index + 1}`, userId]
              )).rows[0] as { id: string }).id;
              debit(s.receipt.inventory_account_id!, s.toStock);
            }
            if (!Money.isZero(s.toCogs)) debit(s.receipt.cogs_account_id!, s.toCogs);
            await pg.query(
              `INSERT INTO landed_cost_receipt (tenant_id, legal_entity_id, landed_cost_id, receipt_id, allocated, to_stock, to_cost_of_sales, movement_id)
               VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
              [tenantId, entityId, voucher.id, s.receipt.id, s.share, s.toStock, s.toCogs, movementId]
            );
          }
          const currency = String((await pg.query('SELECT base_currency FROM legal_entity WHERE id = $1', [entityId])).rows[0].base_currency).trim();
          const total = Money.toString(body.amount);
          const lines: PostingLine[] = [...debits.entries()].map(([accountId, amount]) => ({ accountId, side: 'debit', txn: Money.toString(amount), func: Money.toString(amount) }));
          lines.push({ accountId: clearing.id, side: 'credit', txn: total, func: total });
          const journal = await createPostedJournal(fastify, request, {
            entityId,
            accountingDate: body.landedCostDate,
            transactionCurrency: currency,
            exchangeRate: '1',
            description: `Landed cost ${number}: ${body.description}`,
            idempotencyKey: `landed-cost:${voucher.id}`,
            source: 'INVENTORY',
            documentReference: { landedCostId: voucher.id, landedCostNumber: number },
            lines,
          });
          await pg.query('UPDATE landed_cost SET journal_id = $1 WHERE id = $2', [journal.id, voucher.id]);
          await pg.query(`UPDATE inventory_movement SET journal_id = $1 WHERE reference_type = 'landed_cost' AND reference_id = $2`, [journal.id, voucher.id]);
          return { status: 201, id: voucher.id };
        });
        if ('preview' in outcome) return reply.code(200).send(outcome.preview);
        const [voucher] = await readVoucher(entityId, 'AND l.id = $2', [outcome.id]);
        return reply.code(outcome.status).send(voucher);
      } catch (error) {
        if (error instanceof Refusal) return reply.code(error.status).send(error.body);
        throw error;
      }
    }
  );
}

/** A landed cost as listed, or one worked out and not saved (no id or journal yet). */
type VoucherRow = {
  id: string | null; landed_cost_number: string; landed_cost_date: string; method: 'VALUE' | 'QUANTITY';
  amount: MoneyInput; to_stock: MoneyInput; to_cost_of_sales: MoneyInput; description: string;
  account_id: string; account_code: string; account_name: string; account_name_ar: string | null;
  journal_id: string | null; journal_number: string | null; created_at: string | null;
};
/** A receipt's share of a landed cost. */
type ShareRow = {
  receipt_id: string; movement_number: string; movement_date: string; item_code: string; item_name: string | null; item_name_ar: string | null;
  warehouse_code: string; allocated: MoneyInput; to_stock: MoneyInput; to_cost_of_sales: MoneyInput;
};

function voucherOut(v: VoucherRow, lines: ShareRow[]) {
  return {
    id: v.id as string | null,
    landedCostNumber: v.landed_cost_number as string,
    landedCostDate: v.landed_cost_date as string,
    method: v.method as 'VALUE' | 'QUANTITY',
    amount: Money.toString(v.amount),
    toStock: Money.toString(v.to_stock),
    toCostOfSales: Money.toString(v.to_cost_of_sales),
    description: v.description as string,
    clearingAccount: { id: v.account_id as string, code: v.account_code as string, name: v.account_name as string, nameAr: (v.account_name_ar as string | null) ?? null },
    journalId: (v.journal_id as string | null) ?? null,
    journalNumber: (v.journal_number as string | null) ?? null,
    receipts: lines.map((l) => ({
      receiptId: l.receipt_id as string, movementNumber: l.movement_number as string, movementDate: l.movement_date as string,
      itemCode: l.item_code as string, itemName: (l.item_name as string | null) ?? null, itemNameAr: (l.item_name_ar as string | null) ?? null,
      warehouseCode: l.warehouse_code as string,
      allocated: Money.toString(l.allocated), toStock: Money.toString(l.to_stock), toCostOfSales: Money.toString(l.to_cost_of_sales),
    })),
  };
}
