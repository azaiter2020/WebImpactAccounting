/**
 * Numbering series for every document and record a company numbers (migrations 20261225130000 to
 * 20270101090000): a prefix, which may hold the year and month, the first number, the digits, and
 * whether the count restarts each fiscal year or month. One saved without a number takes the next free
 * one, inside the transaction that saves it: the series row is locked, numbers already used are
 * skipped, and the count moves past the one given. The document's own date decides the year or month.
 * A type nobody has set numbers itself with the usual values (SERIES); a series the company stopped
 * gives none. A draft deleted later leaves its number unused, except for the types numbered without
 * gaps. Numbers typed in still work and do not move the series.
 */
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { SERIES_PREFIX, SERIES_RESETS, prefixShowsPeriod, seriesNumber, seriesPeriod, writtenPrefix, type SeriesReset } from '@impact-erp/domain';
import { requireAnyPermission, requirePermission } from '../../middleware/auth.js';
import { requireEntityContext } from '../../middleware/tenant-context.js';
import { businessToday } from '../../utils/business-day.js';
import { parseRequest } from '../../utils/request-validation.js';
import { LedgerRefused, SeriesListOut, SeriesOut } from './ledger-schemas.js';
import { refusal } from '../../utils/refusal.js';

export { seriesNumber };

type Kind = {
  table: string; column: string;
  /** The prefix a series nobody has set starts with. */
  prefix: string;
  /** A document of the company's business (its usual numbers restart each year), not a lasting record. */
  document?: boolean;
  /** Numbered one after the last one there is, so that a deleted draft leaves no gap. These numbers are never typed in. */
  gapless?: boolean;
  digits?: number;
};
const SERIES = {
  AR_INVOICE: { table: 'ar_invoice', column: 'invoice_number', prefix: 'INV-', document: true },
  AR_CREDIT_NOTE: { table: 'ar_credit_note', column: 'credit_number', prefix: 'CN-', document: true },
  SALES_QUOTATION: { table: 'sales_quotation', column: 'quotation_number', prefix: 'Q-', document: true },
  SALES_ORDER: { table: 'sales_order', column: 'order_number', prefix: 'SO-', document: true },
  PURCHASE_ORDER: { table: 'purchase_order', column: 'order_number', prefix: 'PO-', document: true },
  AR_RECEIPT: { table: 'ar_receipt', column: 'receipt_number', prefix: 'RV-', document: true },
  AP_PAYMENT: { table: 'ap_payment', column: 'payment_number', prefix: 'PV-', document: true },
  STOCK_MOVEMENT: { table: 'inventory_movement', column: 'movement_number', prefix: 'SM-', document: true },
  PURCHASE_REQUISITION: { table: 'purchase_requisition', column: 'requisition_number', prefix: 'PR-', document: true },
  CASH_TRANSFER: { table: 'cash_transaction', column: 'transaction_number', prefix: 'TR-', document: true },
  EMPLOYEE_CASH: { table: 'cash_transaction', column: 'transaction_number', prefix: 'EP-', document: true },
  REFUND: { table: 'cash_transaction', column: 'transaction_number', prefix: 'RF-', document: true },
  PAYMENT_RUN: { table: 'ap_payment_run', column: 'run_number', prefix: 'RUN-', document: true },
  STOCK_COUNT: { table: 'stock_count', column: 'count_number', prefix: 'SC-', document: true },
  LANDED_COST: { table: 'landed_cost', column: 'landed_cost_number', prefix: 'LC-', document: true },
  PRODUCTION_ORDER: { table: 'production_order', column: 'order_number', prefix: 'MO-', document: true },
  PAYROLL_RUN: { table: 'payroll_run', column: 'run_number', prefix: 'PAY-', document: true },
  ASSET_COUNT: { table: 'asset_verification', column: 'verification_number', prefix: 'AV-', document: true },
  AP_INVOICE: { table: 'ap_invoice', column: 'invoice_number', prefix: 'PINV-', document: true },
  AP_CREDIT_NOTE: { table: 'ap_credit_note', column: 'credit_number', prefix: 'SCN-', document: true },
  // Already numbered without a series before there was one for them: they go on as they were until the company sets them.
  JOURNAL: { table: 'journal_header', column: 'journal_number', prefix: 'JE-', document: true, gapless: true },
  EXPENSE_CLAIM: { table: 'expense_claim', column: 'claim_number', prefix: 'EC-', document: true, gapless: true },
  EMPLOYEE_ADVANCE: { table: 'employee_advance', column: 'advance_number', prefix: 'EA-', document: true, gapless: true },
  EMPLOYEE: { table: 'payroll_employee', column: 'employee_number', prefix: 'EMP-' },
  CUSTOMER: { table: 'customer', column: 'code', prefix: 'C' },
  SUPPLIER: { table: 'supplier', column: 'code', prefix: 'S' },
  ITEM: { table: 'item', column: 'code', prefix: 'IT-' },
  FIXED_ASSET: { table: 'fixed_asset', column: 'asset_number', prefix: 'FA-' },
  PROJECT: { table: 'project', column: 'code', prefix: 'PRJ-', digits: 4 },
  RECURRING_JOURNAL: { table: 'recurring_journal', column: 'code', prefix: 'RJ-', digits: 3 },
  RECURRING_INVOICE: { table: 'recurring_invoice', column: 'code', prefix: 'RI-', digits: 3 },
  PREPAYMENT: { table: 'amortization_schedule', column: 'code', prefix: 'PP-', digits: 4 },
  WAREHOUSE: { table: 'warehouse', column: 'code', prefix: 'WH-', digits: 3 },
  ITEM_CATEGORY: { table: 'item_category', column: 'code', prefix: 'IC-', digits: 3 },
  PRICE_LIST: { table: 'price_list', column: 'code', prefix: 'PL-', digits: 3 },
  BOM: { table: 'bom', column: 'code', prefix: 'BOM-', digits: 4 },
  ASSET_CATEGORY: { table: 'asset_category', column: 'code', prefix: 'AC-', digits: 3 },
  CASH_ACCOUNT: { table: 'cash_account', column: 'code', prefix: 'CASH-', digits: 3 },
  LEAD: { table: 'crm_lead', column: 'lead_number', prefix: 'L-' },
  OPPORTUNITY: { table: 'crm_opportunity', column: 'opportunity_number', prefix: 'OP-' },
} satisfies Record<string, Kind>;
export type SeriesType = keyof typeof SERIES;
export const SERIES_TYPES = Object.keys(SERIES) as [SeriesType, ...SeriesType[]];
const kindOf = (type: SeriesType): Kind => SERIES[type];

/** The values of a series nobody has set. */
function usual(type: SeriesType): { prefix: string; reset: SeriesReset; digits: number } {
  const { prefix, document, gapless, digits = 6 } = kindOf(type);
  return document && !gapless ? { prefix: `${prefix}{YYYY}-`, reset: 'YEARLY', digits } : { prefix, reset: 'NEVER', digits };
}

/** How many used numbers in a row a series steps over before it goes past the highest one, and before it gives up. */
const NEAR_SKIP = 50;
const MAX_SKIP = 1000;
const LIMIT = 1_000_000_000_000n;

type Row = Partial<Record<'fiscal_year_start' | 'prefix' | 'start_number' | 'next_number' | 'digits' | 'reset_period' | 'active' | 'n', unknown>>;
type Queryable = { query: (text: string, params?: unknown[]) => Promise<{ rows: Row[] }> };
type Series = {
  prefix: string; startNumber: number; digits: number; reset: SeriesReset; active: boolean; saved: boolean;
  /** The count of the date's period, or null when nothing has been counted in it. */
  counted: bigint | null; period: string; startMonth: number;
};

/** The company's series for the type as it stands on the date (its usual values when nobody has set it). */
async function seriesOn(client: Queryable, entityId: string, type: SeriesType, date: string, lock = false): Promise<Series> {
  const entity = (await client.query('SELECT fiscal_year_start FROM legal_entity WHERE id = $1', [entityId])).rows[0];
  const startMonth = Number(entity?.fiscal_year_start ?? 1);
  const row = (await client.query(
    `SELECT prefix, start_number::text AS start_number, next_number::text AS next_number, digits, reset_period, active
     FROM document_series WHERE legal_entity_id = $1 AND document_type = $2${lock ? ' FOR UPDATE' : ''}`, [entityId, type]
  )).rows[0];
  if (!row) return { ...usual(type), startNumber: 1, active: true, saved: false, counted: null, startMonth, period: seriesPeriod(usual(type).reset, date, startMonth) };
  const reset = row.reset_period as SeriesReset;
  const period = seriesPeriod(reset, date, startMonth);
  const counted = period === '' ? row.next_number : (await client.query(
    'SELECT next_number::text AS next_number FROM document_series_period WHERE legal_entity_id = $1 AND document_type = $2 AND period = $3', [entityId, type, period]
  )).rows[0]?.next_number;
  return {
    prefix: String(row.prefix), startNumber: Number(row.start_number), digits: Number(row.digits), reset, active: Boolean(row.active), saved: true,
    counted: counted === undefined ? null : BigInt(String(counted)), period, startMonth,
  };
}

/** One more than the highest number written with this prefix, or null when there is none. */
async function afterHighest(client: Queryable, entityId: string, type: SeriesType, written: string): Promise<bigint | null> {
  const { table, column } = kindOf(type);
  // journal_header_je_number_idx (migration 20261226370000) answers this one from a single index entry.
  const row = (type === 'JOURNAL' && written === 'JE-'
    ? await client.query(`SELECT MAX(substring(journal_number FROM 4)::bigint)::text AS n FROM journal_header
                          WHERE legal_entity_id = $1 AND journal_number ~ '^JE-[0-9]{1,18}$'`, [entityId])
    : await client.query(`SELECT MAX(substring(${column} FROM $3::int)::bigint)::text AS n FROM ${table}
                          WHERE legal_entity_id = $1 AND ${column} LIKE $2 AND substring(${column} FROM $3::int) ~ '^[0-9]{1,18}$'`,
      [entityId, `${written.replace(/[\\%_]/g, '\\$&')}%`, written.length + 1])).rows[0];
  return row?.n === null || row?.n === undefined ? null : BigInt(String(row.n)) + 1n;
}

const isUsed = async (client: Queryable, entityId: string, type: SeriesType, number: string): Promise<boolean> =>
  (await client.query(`SELECT 1 FROM ${kindOf(type).table} WHERE legal_entity_id = $1 AND ${kindOf(type).column} = $2 LIMIT 1`, [entityId, number])).rows.length > 0;

/** The next free number of the series on the date, or null when it has none to give. */
async function nextFree(client: Queryable, entityId: string, type: SeriesType, s: Series, date: string): Promise<{ n: bigint; number: string } | null> {
  const written = writtenPrefix(s.prefix, s.reset, date, s.startMonth);
  let n = s.counted ?? BigInt(s.startNumber);
  if (kindOf(type).gapless) {
    const after = await afterHighest(client, entityId, type, written);
    if (after !== null && after > n) n = after;
    return n < LIMIT ? { n, number: seriesNumber(written, n, s.digits) } : null;
  }
  for (let i = 0; i < MAX_SKIP && n < LIMIT; i += 1, n += 1n) {
    if (i === NEAR_SKIP) {
      const after = await afterHighest(client, entityId, type, written);
      if (after !== null && after > n && after < LIMIT) n = after;
    }
    const number = seriesNumber(written, n, s.digits);
    if (!(await isUsed(client, entityId, type, number))) return { n, number };
  }
  return null;
}

/**
 * The next free number of the company's series for a document dated `date` (today for a record without
 * one), taken: the series moves on. Null when the company stopped the series. Call it inside the
 * transaction that saves the document.
 */
export async function takeSeriesNumber(client: Queryable, entityId: string, type: SeriesType, date: string = businessToday()): Promise<string | null> {
  const first = usual(type);
  // A series nobody has set is added now, so that there is a row to lock: two saved at once wait for each other.
  await client.query(
    `INSERT INTO document_series (tenant_id, legal_entity_id, document_type, prefix, next_number, digits, reset_period)
     SELECT tenant_id, id, $2, $3, 1, $4, $5 FROM legal_entity WHERE id = $1 ON CONFLICT (legal_entity_id, document_type) DO NOTHING`,
    [entityId, type, first.prefix, first.digits, first.reset]
  );
  const s = await seriesOn(client, entityId, type, date, true);
  if (!s.active) return null;
  const next = await nextFree(client, entityId, type, s, date);
  if (!next) return null;
  if (!kindOf(type).gapless) await setCount(client, entityId, type, s.period, next.n + 1n);
  return next.number;
}

async function setCount(client: Queryable, entityId: string, type: SeriesType, period: string, next: bigint): Promise<void> {
  if (period === '') {
    await client.query('UPDATE document_series SET next_number = $3 WHERE legal_entity_id = $1 AND document_type = $2', [entityId, type, String(next)]);
    return;
  }
  await client.query(
    `INSERT INTO document_series_period (tenant_id, legal_entity_id, document_type, period, next_number)
     SELECT tenant_id, id, $2, $3, $4 FROM legal_entity WHERE id = $1
     ON CONFLICT (legal_entity_id, document_type, period) DO UPDATE SET next_number = $4`,
    [entityId, type, period, String(next)]
  );
}

const EntityParams = z.object({ entityId: z.string().uuid() });
const TypeParams = EntityParams.extend({ type: z.enum(SERIES_TYPES) });
/** One type only, and the day the next number is asked for (a document's date). */
const ListQuery = z.object({ type: z.enum(SERIES_TYPES).optional(), date: z.iso.date().optional() });
const Count = z.number().int().min(1).max(999_999_999_999);
const SeriesSchema = z.object({
  prefix: z.string().trim().max(30).regex(SERIES_PREFIX, 'No spaces, commas or quotes; braces only around YYYY, YY or MM'),
  /** The first number, also of each new year or month. */
  startNumber: Count.default(1),
  /** The next number of the current period. Left out: the count goes on, or starts at the first number. */
  nextNumber: Count.optional(),
  digits: z.number().int().min(1).max(12),
  reset: z.enum(SERIES_RESETS).default('NEVER'),
});

const READERS = ['ar.series.manage', 'ar.invoice.create', 'ar.invoice.read',
  'sales.quotation.create', 'sales.quotation.read', 'sales.order.create', 'sales.order.read', 'purchase.order.create', 'purchase.order.read',
  'ar.receipt.create', 'ap.payment.create', 'inventory.movement.create',
  'purchase.requisition.create', 'cash.transfer.create', 'ap.claim.pay',
  'inventory.count.manage', 'inventory.landed_cost.create', 'manufacturing.order.create', 'payroll.run.create', 'assets.verification.manage', 'payroll.employee.manage', 'ar.customer.create', 'ap.supplier.create', 'inventory.item.create', 'assets.asset.create', 'projects.project.manage',
  'ap.invoice.create', 'inventory.warehouse.manage', 'sales.price.manage', 'manufacturing.bom.manage', 'assets.category.manage', 'cash.account.manage',
  'accounting.amortization.manage', 'accounting.recurring.manage', 'ar.recurring.manage', 'ap.recurring.manage', 'crm.pipeline.manage'];

export async function documentSeriesRoutes(fastify: FastifyInstance): Promise<void> {
  const pg = fastify.pg as unknown as Queryable;

  async function shown(client: Queryable, entityId: string, type: SeriesType, date: string) {
    const s = await seriesOn(client, entityId, type, date);
    const next = await nextFree(client, entityId, type, s, date);
    return {
      type, document: kindOf(type).document === true, alwaysOn: kindOf(type).gapless === true, saved: s.saved, active: s.active,
      prefix: s.prefix, startNumber: s.startNumber, digits: s.digits, reset: s.reset, period: s.period,
      nextNumber: Number(next?.n ?? s.counted ?? s.startNumber),
      next: next?.number ?? seriesNumber(writtenPrefix(s.prefix, s.reset, date, s.startMonth), s.counted ?? s.startNumber, s.digits),
    };
  }

  fastify.get('/entities/:entityId/document-series',
    { preHandler: [requireEntityContext, requireAnyPermission(...READERS)], schema: { querystring: ListQuery, response: { 200: SeriesListOut } } },
    async (request: FastifyRequest) => {
      const { entityId } = parseRequest(EntityParams, request.params, 'params');
      const { type, date = businessToday() } = request.query as z.output<typeof ListQuery>;
      const entity = (await pg.query('SELECT fiscal_year_start FROM legal_entity WHERE id = $1', [entityId])).rows[0];
      const series: Array<Awaited<ReturnType<typeof shown>>> = [];
      for (const one of type ? [type] : SERIES_TYPES) series.push(await shown(pg, entityId, one, date));
      return { series, date, fiscalYearStart: Number(entity?.fiscal_year_start ?? 1) };
    });

  fastify.put('/entities/:entityId/document-series/:type', { schema: { body: SeriesSchema, response: { 200: SeriesOut, ...LedgerRefused } }, preHandler: [requireEntityContext, requirePermission('ar.series.manage')] },
    async (request: FastifyRequest, reply: FastifyReply) => {
      const { entityId, type } = parseRequest(TypeParams, request.params, 'params');
      const body = (request.body as z.output<typeof SeriesSchema>);
      const { tenantId, userId } = request.tenantContext!;
      if (!prefixShowsPeriod(body.prefix, body.reset)) {
        return reply.code(400).send(refusal('series_prefix_period', body.reset === 'MONTHLY'
          ? 'A series that restarts each month needs the year and the month in its prefix: {YYYY} and {MM}'
          : 'A series that restarts each year needs the year in its prefix: {YYYY}'));
      }
      const date = businessToday();
      const outcome = await fastify.pg.transaction(async (transaction) => {
        const client = transaction as unknown as Queryable;
        const before = await seriesOn(client, entityId, type, date, true);
        const period = seriesPeriod(body.reset, date, before.startMonth);
        if (body.nextNumber !== undefined) {
          // The next number must be free: the series would otherwise skip it, and a lower one may already be used.
          const written = writtenPrefix(body.prefix, body.reset, date, before.startMonth);
          const number = seriesNumber(written, body.nextNumber, body.digits);
          const after = kindOf(type).gapless ? await afterHighest(client, entityId, type, written) : null;
          if ((after !== null && after > BigInt(body.nextNumber)) || await isUsed(client, entityId, type, number)) return { used: number };
        }
        // A series that never restarts keeps its count on its own row; one that does, on its period's.
        const goesOn = before.saved && before.reset === body.reset && before.counted !== null ? before.counted : null;
        const next = BigInt(body.nextNumber ?? goesOn ?? body.startNumber);
        await client.query(
          `INSERT INTO document_series (tenant_id, legal_entity_id, document_type, prefix, start_number, next_number, digits, reset_period, active, updated_by)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, true, $9)
           ON CONFLICT (legal_entity_id, document_type) DO UPDATE
             SET prefix = $4, start_number = $5, next_number = $6, digits = $7, reset_period = $8, active = true, updated_by = $9, updated_at = now()`,
          [tenantId, entityId, type, body.prefix, body.startNumber, String(next), body.digits, body.reset, userId]
        );
        if (period !== '') await setCount(client, entityId, type, period, next);
        return { series: await shown(client, entityId, type, date) };
      });
      if ('used' in outcome) return reply.code(409).send(refusal('series_number_used', `${outcome.used} is already used: start after it`, { number: outcome.used }));
      return outcome.series;
    });

  /** Stops the series: its numbers are typed in until it is saved again. Types never typed in cannot stop. */
  fastify.delete('/entities/:entityId/document-series/:type', { preHandler: [requireEntityContext, requirePermission('ar.series.manage')] },
    async (request: FastifyRequest, reply: FastifyReply) => {
      const { entityId, type } = parseRequest(TypeParams, request.params, 'params');
      if (kindOf(type).gapless) return reply.code(400).send(refusal('series_always_on', 'These are always numbered automatically'));
      const first = usual(type);
      await pg.query(
        `INSERT INTO document_series (tenant_id, legal_entity_id, document_type, prefix, next_number, digits, reset_period, active, updated_by)
         VALUES ($1, $2, $3, $4, 1, $5, $6, false, $7)
         ON CONFLICT (legal_entity_id, document_type) DO UPDATE SET active = false, updated_by = $7, updated_at = now()`,
        [request.tenantContext!.tenantId, entityId, type, first.prefix, first.digits, first.reset, request.tenantContext!.userId]
      );
      return reply.code(204).send();
    });
}
