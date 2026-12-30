import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { Money, type MoneyInput } from '@impact-erp/domain';
import { decimal } from '../../utils/decimal.js';
import { requirePermission } from '../../middleware/auth.js';
import { requireEntityContext } from '../../middleware/tenant-context.js';
import { parseRequest, isoDate } from '../../utils/request-validation.js';
import { refusal } from '../../utils/refusal.js';
import { Refusal, createPostedJournal } from './document-posting.js';
import { appliedBySql } from './applications.js';
import { CreditLossRunOut, CreditLossRunsOut, LedgerRefused } from './ledger-schemas.js';
import { AGE_BUCKETS, ageBucket, type AgeBucket } from './party-statement.js';
import type { Queryable } from '../../plugins/queryable.js';

/**
 * Allowance for expected credit losses on customer receivables (IFRS 9.5.5.15,
 * simplified approach with a provision matrix; migration 20261222190000).
 *
 * A run as of a date takes a loss rate per age of receivable (not yet due,
 * 1-30, 31-60, 61-90, over 90 days past due: the ageing's buckets, by due
 * date). The rates are the company's own judgement from its loss history and
 * outlook: there are no defaults. Each customer invoice's amount still open
 * that day (as the ageing counts it) is taken in the company currency at the
 * invoice's rate; the allowance needed is the sum of each age's open amount
 * times its rate. The run posts the difference from the allowance account's
 * balance that day:
 *
 *   more needed  Dr credit loss expense, Cr allowance
 *   less needed  Dr allowance, Cr credit loss expense
 *
 * and is kept, with no journal, when nothing changes. Runs go in date order.
 * The allowance account is an asset account (a contra to receivables) that is
 * not a control account, so the receivables ledger and its reconciliation are
 * untouched. dryRun works the figures out without saving or posting.
 */

const RATE_MESSAGE = 'A loss rate is a percentage from 0 to 100';
const rate = decimal('nonnegative').refine((v) => !Money.gt(v, 100), { message: RATE_MESSAGE });

const RunSchema = z.object({
  asOfDate: isoDate,
  rates: z.object({ current: rate, days1to30: rate, days31to60: rate, days61to90: rate, over90: rate }),
  allowanceAccountId: z.string().uuid(),
  expenseAccountId: z.string().uuid(),
  note: z.string().trim().max(1000).optional(),
  idempotencyKey: z.string().min(1).max(255),
  dryRun: z.boolean().optional(),
});
type RunBody = z.infer<typeof RunSchema>;

const COLUMN: Record<AgeBucket, BucketColumn> = { current: 'current', days1to30: '1_30', days31to60: '31_60', days61to90: '61_90', over90: 'over_90' };

export type Buckets = Record<AgeBucket, string>;

/** Each age's allowance (open amount times its rate, rounded) and the total. */
export function requiredAllowance(open: Record<AgeBucket, MoneyInput>, rates: Record<AgeBucket, MoneyInput>): { byAge: Buckets; total: string } {
  let total = Money.ZERO;
  const byAge = Object.fromEntries(AGE_BUCKETS.map((b) => {
    const amount = Money.round(Money.div(Money.mul(open[b], rates[b]), 100));
    total = Money.add(total, amount);
    return [b, Money.toString(amount)];
  })) as Buckets;
  return { byAge, total: Money.toString(total) };
}

/** Open customer invoices on the day, in the company currency at each invoice's rate, by age past due. */
export function openByAge(invoices: Array<{ dueDate: string; open: MoneyInput; exchangeRate: MoneyInput }>, asOf: string): Buckets {
  const sums = Object.fromEntries(AGE_BUCKETS.map((b) => [b, Money.ZERO])) as Record<AgeBucket, Money>;
  for (const i of invoices) {
    const bucket = ageBucket(i.dueDate, asOf);
    sums[bucket] = Money.add(sums[bucket], Money.round(Money.mul(i.open, i.exchangeRate)));
  }
  return Object.fromEntries(AGE_BUCKETS.map((b) => [b, Money.toString(sums[b])])) as Buckets;
}

const day = (v: unknown) => (v instanceof Date ? v.toISOString().slice(0, 10) : String(v).slice(0, 10));

async function receivablesByAge(db: Queryable, entityId: string, asOf: string): Promise<Buckets> {
  const rows = (await db.query(
    `SELECT i.due_date, i.exchange_rate::text AS exchange_rate, (i.total_amount - ${appliedBySql('ar', 'i', '$2::date')})::text AS open
     FROM ar_invoice i
     WHERE i.legal_entity_id = $1 AND i.status <> 'DRAFT' AND i.invoice_date <= $2::date`,
    [entityId, asOf]
  )).rows.filter((r) => !Money.isZero(r.open));
  return openByAge(rows.map((r) => ({ dueDate: day(r.due_date), open: r.open, exchangeRate: r.exchange_rate ?? '1' })), asOf);
}

/** The allowance account's credit balance on the day, from posted journals. */
async function allowanceBalance(db: Queryable, entityId: string, accountId: string, asOf: string): Promise<string> {
  const row = (await db.query(
    `SELECT COALESCE(SUM(l.credit_func - l.debit_func), 0)::text AS balance
     FROM journal_line l JOIN journal_header h ON h.id = l.journal_id
     WHERE h.legal_entity_id = $1 AND l.account_id = $2 AND h.posted_at IS NOT NULL AND h.accounting_date <= $3::date`,
    [entityId, accountId, asOf]
  )).rows[0] as { balance: string };
  return Money.toString(row.balance);
}

type AccountRow = { id: string; code: string; name_en: string; name_ar: string; account_type: string; is_control_account: boolean };

const RUN_SELECT = `
  SELECT r.id, r.as_of_date::text AS as_of_date, r.note, r.journal_id, r.created_at, j.journal_number,
         r.rate_current::text AS rate_current, r.rate_1_30::text AS rate_1_30, r.rate_31_60::text AS rate_31_60,
         r.rate_61_90::text AS rate_61_90, r.rate_over_90::text AS rate_over_90,
         r.open_current::text AS open_current, r.open_1_30::text AS open_1_30, r.open_31_60::text AS open_31_60,
         r.open_61_90::text AS open_61_90, r.open_over_90::text AS open_over_90,
         r.required_allowance::text AS required_allowance, r.previous_allowance::text AS previous_allowance, r.adjustment::text AS adjustment,
         a.id AS allowance_id, a.code AS allowance_code, a.name_en AS allowance_name, a.name_ar AS allowance_name_ar,
         e.id AS expense_id, e.code AS expense_code, e.name_en AS expense_name, e.name_ar AS expense_name_ar,
         COALESCE(NULLIF(trim(concat_ws(' ', u.profile->>'firstName', u.profile->>'lastName')), ''), u.email) AS created_by_name
  FROM credit_loss_run r
  JOIN account a ON a.id = r.allowance_account_id
  JOIN account e ON e.id = r.expense_account_id
  LEFT JOIN journal_header j ON j.id = r.journal_id
  LEFT JOIN "user" u ON u.id = r.created_by`;

type BucketColumn = 'current' | '1_30' | '31_60' | '61_90' | 'over_90';
type RunAmounts = Record<`rate_${BucketColumn}` | `open_${BucketColumn}`, MoneyInput>;
/** A row of RUN_SELECT, or a run worked out and not saved (no id, journal or author yet). */
type RunRow = RunAmounts & {
  id: string | null; as_of_date: string; note: string | null; journal_id: string | null; journal_number: string | null; created_at: string | null;
  required_allowance: MoneyInput; previous_allowance: MoneyInput; adjustment: MoneyInput;
  allowance_id: string; allowance_code: string; allowance_name: string; allowance_name_ar: string | null;
  expense_id: string; expense_code: string; expense_name: string; expense_name_ar: string | null; created_by_name?: string | null;
};

function runOf(r: RunRow) {
  const rates = Object.fromEntries(AGE_BUCKETS.map((b) => [b, Money.toString(r[`rate_${COLUMN[b]}`])])) as Buckets;
  const open = Object.fromEntries(AGE_BUCKETS.map((b) => [b, Money.toString(r[`open_${COLUMN[b]}`])])) as Buckets;
  return {
    id: r.id as string | null,
    asOfDate: r.as_of_date as string,
    allowanceAccount: { id: r.allowance_id as string, code: r.allowance_code as string, name: r.allowance_name as string, nameAr: r.allowance_name_ar as string | null },
    expenseAccount: { id: r.expense_id as string, code: r.expense_code as string, name: r.expense_name as string, nameAr: r.expense_name_ar as string | null },
    rates,
    open,
    allowance: requiredAllowance(open, rates).byAge,
    requiredAllowance: Money.toString(r.required_allowance),
    previousAllowance: Money.toString(r.previous_allowance),
    adjustment: Money.toString(r.adjustment),
    note: (r.note as string | null) ?? null,
    journalId: (r.journal_id as string | null) ?? null,
    journalNumber: (r.journal_number as string | null) ?? null,
    createdAt: r.created_at ? new Date(r.created_at).toISOString() : null,
    createdBy: (r.created_by_name as string | undefined) || null,
  };
}

export async function creditLossRoutes(fastify: FastifyInstance) {
  const pg = fastify.pg as unknown as Queryable & { transaction: <T>(fn: () => Promise<T>) => Promise<T> };

  const readRun = async (id: string) => runOf((await pg.query(`${RUN_SELECT} WHERE r.id = $1`, [id])).rows[0]);

  const account = async (entityId: string, id: string): Promise<AccountRow | undefined> => (await pg.query(
    `SELECT a.id, a.code, a.name_en, a.name_ar, a.account_type, a.is_control_account
     FROM account a JOIN chart_of_accounts c ON c.id = a.chart_of_accounts_id
     WHERE a.id = $1 AND c.legal_entity_id = $2`,
    [id, entityId]
  )).rows[0] as AccountRow | undefined;

  fastify.get<{ Params: { entityId: string } }>(
    '/entities/:entityId/credit-loss-runs',
    { schema: { response: { 200: CreditLossRunsOut } }, preHandler: [requireEntityContext, requirePermission('ar.invoice.read')] },
    async (request) => {
      const { entityId } = parseRequest(z.object({ entityId: z.string().uuid() }), request.params);
      const rows = (await pg.query(`${RUN_SELECT} WHERE r.legal_entity_id = $1 ORDER BY r.as_of_date DESC, r.created_at DESC LIMIT 50`, [entityId])).rows;
      return { runs: rows.map(runOf) };
    }
  );

  fastify.post<{ Params: { entityId: string } }>(
    '/entities/:entityId/credit-loss-runs',
    { schema: { body: RunSchema, response: { 200: CreditLossRunOut, 201: CreditLossRunOut, ...LedgerRefused } }, preHandler: [requireEntityContext, requirePermission('ar.allowance.manage')] },
    async (request, reply) => {
      const { entityId } = parseRequest(z.object({ entityId: z.string().uuid() }), request.params);
      const body: RunBody = (request.body as z.output<typeof RunSchema>);
      const { tenantId, userId } = request.tenantContext!;
      try {
        const outcome = await pg.transaction(async () => {
          // One run at a time per company: each starts from the allowance the last one left.
          await pg.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [`credit-loss:${entityId}`]);
          if (!body.dryRun) {
            const again = (await pg.query('SELECT id FROM credit_loss_run WHERE legal_entity_id = $1 AND idempotency_key = $2', [entityId, body.idempotencyKey])).rows[0];
            if (again) return { status: 200, id: again.id as string };
          }

          if (body.allowanceAccountId === body.expenseAccountId) {
            throw new Refusal(400, refusal('credit_loss_same_account', 'The allowance and the credit loss expense must be different accounts'));
          }
          const allowance = await account(entityId, body.allowanceAccountId);
          if (!allowance || allowance.account_type !== 'ASSET' || allowance.is_control_account) {
            throw new Refusal(400, refusal('credit_loss_allowance_account', 'The allowance goes to an asset account that is not a control account (a contra to receivables)',
              { account: allowance?.code ?? '' }));
          }
          const expense = await account(entityId, body.expenseAccountId);
          if (!expense || expense.account_type !== 'EXPENSE') {
            throw new Refusal(400, refusal('credit_loss_expense_account', 'Credit losses go to an expense account', { account: expense?.code ?? '' }));
          }
          const latest = (await pg.query('SELECT max(as_of_date)::text AS day FROM credit_loss_run WHERE legal_entity_id = $1', [entityId])).rows[0] as { day: string | null };
          if (latest.day && latest.day > body.asOfDate) {
            throw new Refusal(409, refusal('credit_loss_run_out_of_order', `The allowance was last set as of ${latest.day}: date this run on or after that`, { day: latest.day }));
          }
          const period = (await pg.query(
            `SELECT p.id FROM period p JOIN fiscal_calendar f ON f.id = p.fiscal_calendar_id
             WHERE f.legal_entity_id = $1 AND p.start_date <= $2::date AND p.end_date >= $2::date
             ORDER BY f.is_active DESC LIMIT 1`,
            [entityId, body.asOfDate]
          )).rows[0] as { id: string } | undefined;
          if (!period) throw new Refusal(422, refusal('period_missing_on', `No fiscal period covers ${body.asOfDate}`, { day: body.asOfDate }));

          const open = await receivablesByAge(pg, entityId, body.asOfDate);
          const required = requiredAllowance(open, body.rates);
          const previous = await allowanceBalance(pg, entityId, allowance.id, body.asOfDate);
          const adjustment = Money.sub(required.total, previous);
          const row = {
            id: null, as_of_date: body.asOfDate, note: body.note || null, journal_id: null, journal_number: null, created_at: null, created_by_name: null,
            ...Object.fromEntries(AGE_BUCKETS.flatMap((b) => [[`rate_${COLUMN[b]}`, body.rates[b]], [`open_${COLUMN[b]}`, open[b]]])) as RunAmounts,
            required_allowance: required.total, previous_allowance: previous, adjustment: Money.toString(adjustment),
            allowance_id: allowance.id, allowance_code: allowance.code, allowance_name: allowance.name_en, allowance_name_ar: allowance.name_ar,
            expense_id: expense.id, expense_code: expense.code, expense_name: expense.name_en, expense_name_ar: expense.name_ar,
          };
          if (body.dryRun) return { status: 200, preview: runOf(row) };

          const run = (await pg.query(
            `INSERT INTO credit_loss_run (tenant_id, legal_entity_id, as_of_date, period_id, allowance_account_id, expense_account_id,
               rate_current, rate_1_30, rate_31_60, rate_61_90, rate_over_90, open_current, open_1_30, open_31_60, open_61_90, open_over_90,
               required_allowance, previous_allowance, adjustment, note, idempotency_key, created_by)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22) RETURNING id`,
            [tenantId, entityId, body.asOfDate, period.id, allowance.id, expense.id,
              ...AGE_BUCKETS.map((b) => body.rates[b]), ...AGE_BUCKETS.map((b) => open[b]),
              required.total, previous, Money.toString(adjustment), body.note || null, body.idempotencyKey, userId]
          )).rows[0] as { id: string };
          if (!Money.isZero(adjustment)) {
            const amount = Money.toString(Money.abs(adjustment));
            const more = Money.isPositive(adjustment);
            const currency = String((await pg.query('SELECT base_currency FROM legal_entity WHERE id = $1', [entityId])).rows[0].base_currency).trim();
            const journal = await createPostedJournal(fastify, request, {
              entityId,
              accountingDate: body.asOfDate,
              transactionCurrency: currency,
              exchangeRate: '1',
              description: `Allowance for expected credit losses as of ${body.asOfDate}`,
              idempotencyKey: `credit-loss-run:${run.id}`,
              source: 'CREDIT_LOSS_ALLOWANCE',
              documentReference: { creditLossRunId: run.id },
              lines: [
                { accountId: more ? expense.id : allowance.id, side: 'debit', txn: amount, func: amount },
                { accountId: more ? allowance.id : expense.id, side: 'credit', txn: amount, func: amount },
              ],
            });
            await pg.query('UPDATE credit_loss_run SET journal_id = $1 WHERE id = $2', [journal.id, run.id]);
          }
          return { status: 201, id: run.id };
        });
        if ('preview' in outcome) return reply.code(200).send(outcome.preview);
        return reply.code(outcome.status as 200).send(await readRun(outcome.id));
      } catch (error) {
        // A posting refusal (422) is not declared and goes out as it is.
        if (error instanceof Refusal) return reply.code(error.status as 400).send(error.body);
        throw error;
      }
    }
  );
}

