/**
 * Prepayments and deferred income released over the months they cover (migration 20261224100000).
 *
 * A schedule names an amount already on a balance sheet account (a prepaid expense, or income
 * received in advance), the profit and loss account it is released to, its first month and how many
 * months. Someone other than its preparer approves it. From then on the system posts one journal a
 * month, dated the month's last day, once that day has come and while its period is open: a prepaid
 * expense DR expense / CR prepaid; deferred income DR deferred income / CR income. Each month is the
 * amount over the months, rounded to the currency; the last month takes what rounding left, so the
 * whole amount is released exactly. A month whose period is missing or not open waits (the schedule
 * keeps why) and is posted with the later ones once it opens. Cancelling stops the months not posted.
 */
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { Money } from '@impact-erp/domain';
import { decimal, decimalText } from '../../utils/decimal.js';
import { RefusalSchema, refusal, type Refusal } from '../../utils/refusal.js';
import { requirePermission } from '../../middleware/auth.js';
import { requireEntityContext } from '../../middleware/tenant-context.js';
import { foreignRecordProblem } from '../../services/company-records.js';
import { SYSTEM_ACTOR_ID } from '../assets-tax-payroll-projects/depreciation.js';
import type { Pg } from './journal-drafts.js';
import { isoDate } from '../../utils/request-validation.js';
import { businessToday } from '../../utils/business-day.js';
import { takeSeriesNumber } from '../ar-ap-cash/document-series.js';

type Client = Pick<Pg, 'query'>;

export const KINDS = ['PREPAID_EXPENSE', 'DEFERRED_INCOME'] as const;
export type Kind = (typeof KINDS)[number];
/** The account types a schedule's two accounts must have. */
const ACCOUNT_TYPES: Record<Kind, { balance: string; pl: string }> = {
  PREPAID_EXPENSE: { balance: 'ASSET', pl: 'EXPENSE' },
  DEFERRED_INCOME: { balance: 'LIABILITY', pl: 'REVENUE' },
};
const POSTABLE = ['OPEN', 'SOFT_CLOSE'];

const lastDay = (y: number, m0: number) => new Date(Date.UTC(y, m0 + 1, 0)).toISOString().slice(0, 10);

/** The first day of the month `date` (YYYY-MM-DD) falls in. */
export const monthOf = (date: string) => `${date.slice(0, 7)}-01`;

export type Instalment = { instalment: number; date: string; amount: string };

/** The months of a schedule: each dated its month's last day, the last taking what rounding left. */
export function instalments(amount: string, months: number, startMonth: string, minorUnits: number): Instalment[] {
  const [y, m] = startMonth.split('-').map(Number) as [number, number];
  const each = Money.round(Money.div(amount, months), minorUnits);
  const plan: Instalment[] = [];
  for (let i = 0; i < months; i++) {
    const share = i === months - 1 ? Money.sub(amount, Money.mul(each, months - 1)) : each;
    plan.push({ instalment: i + 1, date: lastDay(y, m - 1 + i), amount: Money.toString(share) });
  }
  return plan;
}

// ---------- Posting ----------

type ScheduleRow = {
  id: string; tenant_id: string; legal_entity_id: string; code: string; kind: Kind; description: string;
  balance_account_id: string; pl_account_id: string; project_id: string | null; amount: string; months: number;
  start_month: string; status: 'DRAFT' | 'ACTIVE' | 'ENDED' | 'CANCELLED';
};

async function companyCurrency(client: Client, entityId: string): Promise<{ currency: string; minorUnits: number }> {
  const row = (await client.query(
    `SELECT e.base_currency, c.minor_units FROM legal_entity e LEFT JOIN currency c ON c.code = e.base_currency WHERE e.id = $1`, [entityId]
  )).rows[0];
  return { currency: String(row.base_currency).trim(), minorUnits: Number(row.minor_units ?? 2) };
}

/** Why an account cannot take this month's posting (the ledger's trigger would refuse it), or null. */
async function accountProblem(client: Client, accountId: string, date: string): Promise<Refusal | null> {
  const a = (await client.query(
    `SELECT code, is_active, blocked_for_posting, active_from::text AS active_from, active_to::text AS active_to FROM account WHERE id = $1`, [accountId]
  )).rows[0];
  if (!a || !a.is_active || a.blocked_for_posting || date < a.active_from || (a.active_to && date > a.active_to)) {
    return refusal('amortization_account_closed', `Account ${a?.code ?? accountId} does not take postings on ${date}`, { account: a?.code ?? accountId, date });
  }
  return null;
}

export type PostOutcome = { posted: number; ended: boolean; problem: Refusal | null };

/**
 * Posts every month of an ACTIVE schedule due by `today` and not posted yet, in order, stopping at
 * the first one that cannot be posted (kept on the schedule as `last_problem`). Locks the schedule.
 */
export async function postDueMonths(pg: Pg, scheduleId: string, today: string): Promise<PostOutcome> {
  return pg.transaction(async (client) => {
    const s = (await client.query(
      `SELECT *, start_month::text AS start_month FROM amortization_schedule WHERE id = $1 FOR UPDATE`, [scheduleId]
    )).rows[0] as ScheduleRow | undefined;
    if (!s || s.status !== 'ACTIVE') return { posted: 0, ended: false, problem: null };
    const { currency, minorUnits } = await companyCurrency(client, s.legal_entity_id);
    const done = new Set((await client.query('SELECT instalment FROM amortization_posting WHERE schedule_id = $1', [s.id])).rows
      .map((r: { instalment: number }) => r.instalment));
    const plan = instalments(decimalText(s.amount), s.months, s.start_month, minorUnits);
    let posted = 0;
    let problem: Refusal | null = null;
    for (const month of plan) {
      if (done.has(month.instalment)) continue;
      if (month.date > today) break;
      const period = (await client.query(
        `SELECT p.id, p.state FROM period p JOIN fiscal_calendar fc ON fc.id = p.fiscal_calendar_id
         WHERE fc.legal_entity_id = $1 AND $2::date BETWEEN p.start_date AND p.end_date`, [s.legal_entity_id, month.date]
      )).rows[0];
      if (!period) {
        problem = refusal('amortization_period_missing', `No fiscal period covers ${month.date}, when month ${month.instalment} is to be posted`,
          { date: month.date, instalment: month.instalment });
        break;
      }
      if (!POSTABLE.includes(period.state)) {
        problem = refusal('amortization_period_not_open', `The period of ${month.date}, when month ${month.instalment} is to be posted, is ${period.state}`,
          { date: month.date, instalment: month.instalment, state: period.state });
        break;
      }
      problem = (await accountProblem(client, s.balance_account_id, month.date)) ?? (await accountProblem(client, s.pl_account_id, month.date));
      if (problem) break;

      const description = `${s.description} (${month.instalment}/${s.months})`;
      const journal = (await client.query(
        `INSERT INTO journal_header (tenant_id, legal_entity_id, journal_number, source, document_reference, accounting_date, document_date,
           period_id, transaction_currency, exchange_rate, functional_currency, description, status, idempotency_key, created_by, posted_by, posted_at)
         VALUES ($1, $2, $3, 'AMORTIZATION', $4, $5, $5, $6, $7, 1.00000000, $7, $8, 'POSTED', $9, $10, $10, NOW())
         RETURNING id`,
        [
          s.tenant_id, s.legal_entity_id, `AMZ-${s.code}-${month.instalment}`,
          JSON.stringify({ type: 'AMORTIZATION_SCHEDULE', scheduleId: s.id, code: s.code, instalment: month.instalment }),
          month.date, period.id, currency, description, `amortization:${s.id}:${month.instalment}`, SYSTEM_ACTOR_ID,
        ]
      )).rows[0];
      // Prepaid expense: the expense grows and the prepayment shrinks; deferred income: the reverse.
      const debit = s.kind === 'PREPAID_EXPENSE' ? s.pl_account_id : s.balance_account_id;
      const credit = s.kind === 'PREPAID_EXPENSE' ? s.balance_account_id : s.pl_account_id;
      for (const [index, [accountId, side]] of ([[debit, 'debit'], [credit, 'credit']] as const).entries()) {
        await client.query(
          `INSERT INTO journal_line (journal_id, line_number, account_id, debit_txn, credit_txn, debit_func, credit_func, currency, exchange_rate, project_id, description)
           VALUES ($1, $2, $3, $4, $5, $4, $5, $6, 1.00000000, $7, $8)`,
          [journal.id, index + 1, accountId, side === 'debit' ? month.amount : '0', side === 'credit' ? month.amount : '0', currency,
            accountId === s.pl_account_id ? s.project_id : null, description]
        );
      }
      await client.query(
        `INSERT INTO amortization_posting (tenant_id, schedule_id, instalment, posting_date, amount, journal_id) VALUES ($1, $2, $3, $4, $5, $6)`,
        [s.tenant_id, s.id, month.instalment, month.date, month.amount, journal.id]
      );
      done.add(month.instalment);
      posted += 1;
    }
    const ended = done.size === s.months;
    await client.query(
      `UPDATE amortization_schedule SET last_problem = $2, status = CASE WHEN $3 THEN 'ENDED' ELSE status END,
         version = version + CASE WHEN $3 OR $4 THEN 1 ELSE 0 END
       WHERE id = $1`,
      [s.id, problem ? JSON.stringify(problem) : null, ended, posted > 0]
    );
    return { posted, ended, problem };
  });
}

export type DueAmortization = { scheduleId: string; tenantId: string; posted: number; ended?: boolean; problem?: string; error?: string };

/** Each night: the months due of every active schedule in active tenants and companies. */
export async function runDueAmortization(fastify: FastifyInstance, options: { today: string; tenantId?: string }): Promise<DueAmortization[]> {
  const due = (await fastify.pg.system.query(
    `SELECT s.id, s.tenant_id, s.legal_entity_id
     FROM amortization_schedule s
     JOIN tenant t ON t.id = s.tenant_id AND t.status = 'ACTIVE'
     JOIN legal_entity e ON e.id = s.legal_entity_id AND e.status = 'ACTIVE'
     WHERE s.status = 'ACTIVE' AND (s.start_month + interval '1 month' - interval '1 day')::date <= $1::date
       AND ($2::uuid IS NULL OR s.tenant_id = $2::uuid)
     ORDER BY s.start_month, s.id`,
    [options.today, options.tenantId ?? null]
  )).rows as Array<{ id: string; tenant_id: string; legal_entity_id: string }>;
  const results: DueAmortization[] = [];
  for (const d of due) {
    try {
      const outcome = await fastify.pg.asTenant(
        { tenantId: d.tenant_id, entityId: d.legal_entity_id, userId: SYSTEM_ACTOR_ID, correlationId: `amortization:${d.id}:${options.today}` },
        () => postDueMonths(fastify.pg as unknown as Pg, d.id, options.today)
      );
      results.push({ scheduleId: d.id, tenantId: d.tenant_id, posted: outcome.posted, ended: outcome.ended, ...(outcome.problem ? { problem: outcome.problem.code ?? outcome.problem.error } : {}) });
    } catch (err) {
      fastify.log.error({ err, scheduleId: d.id }, 'Amortization failed');
      results.push({ scheduleId: d.id, tenantId: d.tenant_id, posted: 0, error: err instanceof Error ? err.message : String(err) });
    }
  }
  return results;
}

// ---------- Routes ----------

const READ = 'accounting.journal.read';
const MANAGE = 'accounting.amortization.manage';
const APPROVE = 'accounting.amortization.approve';
const day = isoDate;
const EntityParams = z.object({ entityId: z.guid() });
const ItemParams = EntityParams.extend({ id: z.guid() });

const DraftSchema = z.object({
  /** Empty: the next code of the company's series. */
  code: z.string().trim().max(50).default(''),
  kind: z.enum(KINDS),
  description: z.string().trim().min(1).max(500),
  balanceAccountId: z.guid(),
  plAccountId: z.guid(),
  projectId: z.guid().optional(),
  amount: decimal('positive'),
  months: z.number().int().min(1).max(360),
  /** Any day of the first month. */
  startMonth: day,
});
const VersionSchema = z.object({ expectedVersion: z.number().int().positive() });

const Person = z.object({ id: z.guid(), name: z.string() }).nullable();
const AccountRef = z.object({ id: z.guid(), code: z.string(), name: z.string() });
const ScheduleSchema = z.object({
  id: z.guid(), code: z.string(), kind: z.enum(KINDS), description: z.string(),
  balanceAccount: AccountRef, plAccount: AccountRef, projectId: z.guid().nullable(),
  amount: z.string(), months: z.number().int(), startMonth: z.string(), endMonth: z.string(),
  status: z.enum(['DRAFT', 'ACTIVE', 'ENDED', 'CANCELLED']),
  released: z.string(), remaining: z.string(), monthsPosted: z.number().int(), nextDate: z.string().nullable(),
  lastProblem: RefusalSchema.nullable(),
  createdBy: Person, createdAt: z.string(), lastEditedBy: Person, editedByIds: z.array(z.guid()), approvedBy: Person, approvedAt: z.string().nullable(),
  cancelledBy: Person, cancelledAt: z.string().nullable(), cancelReason: z.string().nullable(), version: z.number().int(),
});
const DetailSchema = ScheduleSchema.extend({
  plan: z.array(z.object({
    instalment: z.number().int(), date: z.string(), amount: z.string(),
    journal: z.object({ id: z.guid(), number: z.string() }).nullable(),
  })),
});

const name = (alias: string) => `COALESCE(NULLIF(trim(concat_ws(' ', ${alias}.profile->>'firstName', ${alias}.profile->>'lastName')), ''), ${alias}.email)`;
const SELECT = `
  SELECT s.*, s.start_month::text AS start_month,
         ba.code AS balance_code, ba.name_en AS balance_name, pa.code AS pl_code, pa.name_en AS pl_name,
         ${name('cu')} AS created_name, ${name('eu')} AS edited_name, ${name('au')} AS approved_name, ${name('xu')} AS cancelled_name,
         COALESCE(p.released, 0)::text AS released, COALESCE(p.n, 0)::int AS months_posted, cur.minor_units
  FROM amortization_schedule s
  JOIN account ba ON ba.id = s.balance_account_id
  JOIN account pa ON pa.id = s.pl_account_id
  JOIN legal_entity le ON le.id = s.legal_entity_id
  LEFT JOIN currency cur ON cur.code = le.base_currency
  JOIN "user" cu ON cu.id = s.created_by
  LEFT JOIN "user" eu ON eu.id = s.last_edited_by
  LEFT JOIN "user" au ON au.id = s.approved_by
  LEFT JOIN "user" xu ON xu.id = s.cancelled_by
  LEFT JOIN LATERAL (SELECT sum(amount) AS released, count(*) AS n FROM amortization_posting WHERE schedule_id = s.id) p ON true`;

/** A row of SELECT above. */
type ListRow = ScheduleRow & {
  balance_code: string; balance_name: string; pl_code: string; pl_name: string; released: string; months_posted: number; minor_units: number | null;
  last_problem: Refusal | null; created_by: string; created_name: string | null; created_at: string; last_edited_by: string | null; edited_by_all: string[]; edited_name: string | null;
  approved_by: string | null; approved_name: string | null; approved_at: string | null; cancelled_by: string | null; cancelled_name: string | null;
  cancelled_at: string | null; cancel_reason: string | null; version: number;
};

function toSchedule(r: ListRow) {
  const plan = instalments(decimalText(r.amount), r.months, r.start_month, Number(r.minor_units ?? 2));
  const next = r.status === 'ACTIVE' ? plan[r.months_posted]?.date ?? null : null;
  const person = (id: string | null, who: string | null) => (id ? { id, name: who ?? '' } : null);
  return {
    id: r.id, code: r.code, kind: r.kind, description: r.description,
    balanceAccount: { id: r.balance_account_id, code: r.balance_code, name: r.balance_name },
    plAccount: { id: r.pl_account_id, code: r.pl_code, name: r.pl_name },
    projectId: r.project_id, amount: decimalText(r.amount), months: r.months, startMonth: r.start_month,
    endMonth: monthOf(plan[plan.length - 1]!.date), status: r.status,
    released: decimalText(r.released), remaining: Money.toString(Money.sub(r.amount, r.released)),
    monthsPosted: r.months_posted, nextDate: next, lastProblem: r.last_problem ?? null,
    createdBy: person(r.created_by, r.created_name), createdAt: r.created_at, lastEditedBy: person(r.last_edited_by, r.edited_name), editedByIds: r.edited_by_all,
    approvedBy: person(r.approved_by, r.approved_name), approvedAt: r.approved_at,
    cancelledBy: person(r.cancelled_by, r.cancelled_name), cancelledAt: r.cancelled_at, cancelReason: r.cancel_reason, version: r.version,
  };
}

/** What is wrong with a schedule as given (accounts of the right kind in this company, a project of its own), or null. */
async function draftProblem(pg: Client, entityId: string, body: z.infer<typeof DraftSchema>): Promise<Refusal | null> {
  const expected = ACCOUNT_TYPES[body.kind];
  for (const [accountId, type] of [[body.balanceAccountId, expected.balance], [body.plAccountId, expected.pl]] as const) {
    const a = (await pg.query(
      `SELECT a.code, a.account_type, a.is_active, a.blocked_for_posting FROM account a JOIN chart_of_accounts c ON c.id = a.chart_of_accounts_id
       WHERE a.id = $1 AND c.legal_entity_id = $2`, [accountId, entityId]
    )).rows[0];
    if (!a) return refusal('account_not_found', `Account ${accountId} not found`, { account: accountId });
    if (!a.is_active) return refusal('account_inactive', `Account ${a.code} is inactive`, { account: a.code });
    if (a.blocked_for_posting) return refusal('account_blocked', `Account ${a.code} is blocked for posting`, { account: a.code });
    if (a.account_type !== type) {
      return refusal('amortization_account_type', `Account ${a.code} is ${a.account_type}; this schedule needs a ${type} account there`,
        { account: a.code, type: a.account_type, expected: type });
    }
  }
  if (body.balanceAccountId === body.plAccountId) return refusal('amortization_same_account', 'The two accounts must differ');
  const foreign = await foreignRecordProblem(pg as never, entityId, [['project', body.projectId]]);
  if (foreign) return foreign;
  const { minorUnits } = await companyCurrency(pg, entityId);
  const each = Money.round(Money.div(body.amount, body.months), minorUnits);
  if (!Money.isPositive(each)) {
    return refusal('amortization_amount_too_small', `${body.amount} spread over ${body.months} months is nothing a month`, { amount: body.amount, months: body.months });
  }
  return null;
}

export async function amortizationRoutes(app: FastifyInstance) {
  const fastify = app.withTypeProvider<ZodTypeProvider>();
  const pg = () => fastify.pg as unknown as Pg;
  const who = (request: FastifyRequest) => request.tenantContext as { tenantId: string; userId: string };
  const readOne = async (entityId: string, id: string) =>
    (await pg().query(`${SELECT} WHERE s.legal_entity_id = $1 AND s.id = $2`, [entityId, id])).rows[0] as ListRow | undefined;
  const detail = async (row: ListRow | undefined) => {
    if (!row) throw new Error('Schedule vanished');
    const s = toSchedule(row);
    const journals = new Map((await pg().query(
      `SELECT p.instalment, j.id, j.journal_number FROM amortization_posting p JOIN journal_header j ON j.id = p.journal_id WHERE p.schedule_id = $1`, [s.id]
    )).rows.map((r: { instalment: number; id: string; journal_number: string }) => [r.instalment, { id: r.id, number: r.journal_number }]));
    const plan = instalments(s.amount, s.months, s.startMonth, Number(row.minor_units ?? 2))
      .map((m) => ({ ...m, journal: journals.get(m.instalment) ?? null }));
    return { ...s, plan };
  };
  const notFound = refusal('amortization_not_found', 'Schedule not found');
  const changed = refusal('amortization_changed', 'The schedule has changed since you loaded it: reload it and try again');
  const meta = { tags: ['Journals'], security: [{ bearerAuth: [] }] };

  fastify.get('/entities/:entityId/amortization-schedules', {
    schema: { params: EntityParams, response: { 200: z.object({ schedules: z.array(ScheduleSchema) }) }, ...meta },
    preHandler: [requireEntityContext, requirePermission(READ)],
  }, async (request) => {
    const rows = await pg().query(`${SELECT} WHERE s.legal_entity_id = $1 ORDER BY s.start_month DESC, s.code`, [request.params.entityId]);
    return { schedules: rows.rows.map((r: ListRow) => toSchedule(r)) };
  });

  fastify.get('/entities/:entityId/amortization-schedules/:id', {
    schema: { params: ItemParams, response: { 200: DetailSchema, 404: RefusalSchema }, ...meta },
    preHandler: [requireEntityContext, requirePermission(READ)],
  }, async (request, reply) => {
    const row = await readOne(request.params.entityId, request.params.id);
    if (!row) return reply.code(404).send(notFound);
    return detail(row);
  });

  fastify.post('/entities/:entityId/amortization-schedules', {
    schema: { params: EntityParams, body: DraftSchema, response: { 201: DetailSchema, 400: RefusalSchema, 409: RefusalSchema }, ...meta },
    preHandler: [requireEntityContext, requirePermission(MANAGE)],
  }, async (request, reply) => {
    const { entityId } = request.params;
    const body = request.body;
    const problem = await draftProblem(pg(), entityId, body);
    if (problem) return reply.code(400).send(problem);
    const taken = await pg().query('SELECT 1 FROM amortization_schedule WHERE legal_entity_id = $1 AND upper(code) = upper($2)', [entityId, body.code]);
    if (taken.rows.length > 0) return reply.code(409).send(refusal('amortization_code_taken', `A schedule ${body.code} already exists`, { code: body.code }));
    const { tenantId, userId } = who(request);
    const created = await pg().transaction(async (client) => {
      const code = body.code || await takeSeriesNumber(client, entityId, 'PREPAYMENT', monthOf(body.startMonth));
      return code ? client.query(
      `INSERT INTO amortization_schedule (tenant_id, legal_entity_id, code, kind, description, balance_account_id, pl_account_id, project_id, amount, months, start_month, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12) RETURNING id`,
      [tenantId, entityId, code, body.kind, body.description, body.balanceAccountId, body.plAccountId, body.projectId ?? null,
        body.amount, body.months, monthOf(body.startMonth), userId]
      ) : null;
    });
    if (!created) return reply.code(400).send(refusal('amortization_code_needed', 'Give the schedule a code: its numbering series is stopped'));
    reply.code(201);
    return detail(await readOne(entityId, created.rows[0].id));
  });

  /** Changes a schedule still waiting for approval; whoever changes it can no longer approve it. */
  fastify.put('/entities/:entityId/amortization-schedules/:id', {
    schema: {
      params: ItemParams, body: DraftSchema.extend(VersionSchema.shape),
      response: { 200: DetailSchema, 400: RefusalSchema, 404: RefusalSchema, 409: RefusalSchema }, ...meta,
    },
    preHandler: [requireEntityContext, requirePermission(MANAGE)],
  }, async (request, reply) => {
    const { entityId, id } = request.params;
    const body = request.body;
    const row = await readOne(entityId, id);
    if (!row) return reply.code(404).send(notFound);
    if (row.status !== 'DRAFT') return reply.code(409).send(refusal('amortization_not_draft', 'Only a schedule waiting for approval can be changed', { status: row.status }));
    const problem = await draftProblem(pg(), entityId, body);
    if (problem) return reply.code(400).send(problem);
    const taken = await pg().query('SELECT 1 FROM amortization_schedule WHERE legal_entity_id = $1 AND upper(code) = upper($2) AND id <> $3', [entityId, body.code, id]);
    if (taken.rows.length > 0) return reply.code(409).send(refusal('amortization_code_taken', `A schedule ${body.code} already exists`, { code: body.code }));
    const saved = await pg().query(
      `UPDATE amortization_schedule SET code = $3, kind = $4, description = $5, balance_account_id = $6, pl_account_id = $7, project_id = $8,
         amount = $9, months = $10, start_month = $11, last_edited_by = $12, version = version + 1
       WHERE id = $1 AND version = $2 AND status = 'DRAFT' RETURNING id`,
      [id, body.expectedVersion, body.code, body.kind, body.description, body.balanceAccountId, body.plAccountId, body.projectId ?? null,
        body.amount, body.months, monthOf(body.startMonth), who(request).userId]
    );
    if (saved.rows.length === 0) return reply.code(409).send(changed);
    return detail(await readOne(entityId, id));
  });

  /** Approves a schedule only others prepared and changed; the months already due are posted at once. */
  fastify.post('/entities/:entityId/amortization-schedules/:id/approve', {
    schema: { params: ItemParams, body: VersionSchema, response: { 200: DetailSchema, 403: RefusalSchema, 404: RefusalSchema, 409: RefusalSchema }, ...meta },
    preHandler: [requireEntityContext, requirePermission(APPROVE)],
  }, async (request, reply) => {
    const { entityId, id } = request.params;
    const { userId } = who(request);
    const row = await readOne(entityId, id);
    if (!row) return reply.code(404).send(notFound);
    if (row.status !== 'DRAFT') return reply.code(409).send(refusal('amortization_not_draft', 'Only a schedule waiting for approval can be approved', { status: row.status }));
    if (row.created_by === userId || row.last_edited_by === userId || row.edited_by_all.includes(userId)) {
      return reply.code(403).send(refusal('sod_own_amortization', 'You prepared or changed this schedule, so someone else must approve it'));
    }
    const saved = await pg().query(
      `UPDATE amortization_schedule SET status = 'ACTIVE', approved_by = $3, approved_at = now(), version = version + 1
       WHERE id = $1 AND version = $2 AND status = 'DRAFT' RETURNING id`,
      [id, request.body.expectedVersion, userId]
    );
    if (saved.rows.length === 0) return reply.code(409).send(changed);
    await postDueMonths(pg(), id, businessToday()).catch((err: unknown) => {
      request.log.error({ err, scheduleId: id }, 'Posting the months due on approval failed; the nightly job tries again');
    });
    return detail(await readOne(entityId, id));
  });

  /** Stops a schedule: the months not posted yet never will be (what is left stays on the balance sheet account). */
  fastify.post('/entities/:entityId/amortization-schedules/:id/cancel', {
    schema: {
      params: ItemParams, body: VersionSchema.extend({ reason: z.string().trim().min(1).max(500) }),
      response: { 200: DetailSchema, 404: RefusalSchema, 409: RefusalSchema }, ...meta,
    },
    preHandler: [requireEntityContext, requirePermission(MANAGE)],
  }, async (request, reply) => {
    const { entityId, id } = request.params;
    const row = await readOne(entityId, id);
    if (!row) return reply.code(404).send(notFound);
    if (!['DRAFT', 'ACTIVE'].includes(row.status)) {
      return reply.code(409).send(refusal('amortization_not_running', 'Only a schedule waiting for approval or running can be cancelled', { status: row.status }));
    }
    const saved = await pg().query(
      `UPDATE amortization_schedule SET status = 'CANCELLED', cancelled_by = $3, cancelled_at = now(), cancel_reason = $4, last_problem = NULL, version = version + 1
       WHERE id = $1 AND version = $2 AND status IN ('DRAFT', 'ACTIVE') RETURNING id`,
      [id, request.body.expectedVersion, who(request).userId, request.body.reason]
    );
    if (saved.rows.length === 0) return reply.code(409).send(changed);
    return detail(await readOne(entityId, id));
  });
}
