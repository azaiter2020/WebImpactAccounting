/**
 * Employee advances (migration 20261224130000): money given to an employee before they spend it for
 * the company, settled later against their expense claims (expense-claims.ts, pay).
 *
 * An advance is prepared (employee, date, purpose, amount, the advances account: an asset), approved by
 * someone who neither prepared nor changed it, then paid out of a cash or bank account in the
 * company's currency: a cash_transaction of type ADVANCE, DR the advances account (tagged with the
 * employee), CR cash. What claims have used of it is `settled`; what the employee handed back in cash
 * (migration 20261224140000: an ADVANCE_RETURN cash movement, DR cash, CR the advances account) is
 * `returned`; when the two come to the whole amount it is SETTLED. A draft or approved advance not paid
 * yet can be cancelled. Same permissions as claims; recording a return needs ap.claim.pay.
 *
 * An advance may carry an instalment (migration 20261224160000): how much comes out of each pay, agreed
 * while it is a draft and so approved with it, never more than the amount. Payroll runs propose it as
 * the advance's recovery (payroll-advance-recovery.ts); blank means recovered only as typed in.
 * Registered inside arApCashRoutes, so its authentication hook applies.
 */
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { QueryResult } from 'pg';
import { z } from 'zod';
import { Money } from '@impact-erp/domain';
import { decimal } from '../../utils/decimal.js';
import { requireAnyPermission, requirePermission } from '../../middleware/auth.js';
import { requireEntityContext } from '../../middleware/tenant-context.js';
import { lockIdempotencyKey } from '../../services/idempotency.js';
import { foreignRecordProblem } from '../../services/company-records.js';
import { parseRequest, isoDate } from '../../utils/request-validation.js';
import { refusal } from '../../utils/refusal.js';
import { Refusal, createPostedJournal } from './document-posting.js';
import { CLAIM_APPROVE, CLAIM_CREATE, CLAIM_PAY } from './expense-claims.js';
import { takeSeriesNumber } from './document-series.js';
import { AdvanceListOut, AdvanceOut, Refused, iso } from './claim-schemas.js';

const READ = [CLAIM_CREATE, CLAIM_APPROVE, CLAIM_PAY, 'ap.invoice.read'];
const DateText = isoDate;
const AdvanceSchema = z.object({
  employeeId: z.string().uuid(),
  advanceDate: DateText,
  description: z.string().trim().min(1).max(500),
  advanceAccountId: z.string().uuid(),
  amount: decimal('positive'),
  instalment: decimal('positive').nullable().optional(),
});
const VersionSchema = z.object({ expectedVersion: z.number().int().positive() });
const PaySchema = VersionSchema.extend({
  cashAccountId: z.string().uuid(),
  date: DateText,
  /** Empty: the next number of the company's employee cash series. */
  paymentNumber: z.string().trim().max(100).default(''),
  reference: z.string().trim().max(255).optional(),
  idempotencyKey: z.string().min(1).max(255),
});
const ReturnSchema = VersionSchema.extend({
  cashAccountId: z.string().uuid(),
  date: DateText,
  /** Empty: the next number of the company's employee cash series. */
  receiptNumber: z.string().trim().max(100).default(''),
  amount: decimal('positive'),
  reference: z.string().trim().max(255).optional(),
  idempotencyKey: z.string().min(1).max(255),
});
const EntityParams = z.object({ entityId: z.string().uuid() });
const ItemParams = EntityParams.extend({ id: z.string().uuid() });
const ListQuery = z.object({
  employeeId: z.string().uuid().optional(),
  /** Only advances paid and not fully used yet. */
  open: z.enum(['true', 'false']).optional(),
});

type Advance = z.infer<typeof AdvanceSchema>;
type Q = { query: (text: string, params?: unknown[]) => Promise<QueryResult> };

const notFound = refusal('employee_advance_not_found', 'Advance not found');
const changed = refusal('employee_advance_changed', 'Someone changed this advance meanwhile; reload it and try again');
const userName = (alias: string) => `COALESCE(NULLIF(trim(concat_ws(' ', ${alias}.profile->>'firstName', ${alias}.profile->>'lastName')), ''), ${alias}.email)`;
const person = (id: string | null, name: string | null) => (id ? { id, name: name ?? null } : null);
const openOf = (r: { amount: string; settled: string; returned: string }) => Money.toString(Money.sub(Money.sub(r.amount, r.settled), r.returned));

/** The cash or bank account money moves through: active and in the company's currency. */
async function companyCashAccount(client: Q, entityId: string, cashAccountId: string) {
  const base = (await client.query('SELECT trim(base_currency) AS c FROM legal_entity WHERE id = $1', [entityId])).rows[0].c as string;
  const cash = (await client.query(
    'SELECT id, code, gl_account_id, trim(currency) AS currency, is_active FROM cash_account WHERE id = $1 AND legal_entity_id = $2 FOR SHARE',
    [cashAccountId, entityId]
  )).rows[0];
  if (!cash) throw new Refusal(404, refusal('cash_account_not_found', 'Cash account not found'));
  if (!cash.is_active) throw new Refusal(400, refusal('cash_account_inactive', `Cash account ${cash.code} is retired`, { account: cash.code }));
  if (cash.currency !== base) {
    throw new Refusal(400, refusal('cash_account_currency', `Cash account ${cash.code} is in ${cash.currency}, not ${base}`,
      { account: cash.code, accountCurrency: cash.currency, currency: base }));
  }
  return { base, cash: cash as { id: string; code: string; gl_account_id: string } };
}

const numberUsed = (error: unknown, number: string) => {
  const failure = error as { code?: string; constraint?: string };
  return failure.code === '23505' && failure.constraint === 'cash_transaction_legal_entity_id_transaction_number_key'
    ? refusal('claim_payment_number_used', `Number ${number} is already used by another cash movement`, { number })
    : null;
};

async function advanceProblem(db: Q, entityId: string, body: Advance) {
  const foreign = await foreignRecordProblem(db, entityId, [['employee', body.employeeId]]);
  if (foreign) return foreign;
  const employee = (await db.query('SELECT first_name, last_name, employment_status FROM payroll_employee WHERE id = $1', [body.employeeId])).rows[0];
  if (employee.employment_status !== 'ACTIVE') {
    const name = `${employee.first_name} ${employee.last_name}`;
    return refusal('expense_claim_employee_inactive', `${name} no longer works here`, { name });
  }
  const a = (await db.query(
    `SELECT a.code, a.account_type, a.is_active, a.blocked_for_posting FROM account a JOIN chart_of_accounts c ON c.id = a.chart_of_accounts_id
     WHERE a.id = $1 AND c.legal_entity_id = $2`, [body.advanceAccountId, entityId]
  )).rows[0];
  if (!a) return refusal('account_not_found', `Account ${body.advanceAccountId} not found`, { account: body.advanceAccountId });
  if (!a.is_active) return refusal('account_inactive', `Account ${a.code} is inactive`, { account: a.code });
  if (a.blocked_for_posting) return refusal('account_blocked', `Account ${a.code} is blocked for posting`, { account: a.code });
  if (body.instalment && Money.gt(body.instalment, body.amount)) {
    return refusal('employee_advance_instalment_exceeds', `An instalment of ${body.instalment} is more than the advance of ${body.amount}`,
      { instalment: body.instalment, amount: body.amount });
  }
  if (a.account_type !== 'ASSET') {
    return refusal('employee_advance_account_type', `Account ${a.code} is ${a.account_type}; advances are kept on an ASSET account`, { account: a.code, type: a.account_type });
  }
  return null;
}

export async function employeeAdvanceRoutes(fastify: FastifyInstance): Promise<void> {
  const db: Q = fastify.pg;
  const who = (request: FastifyRequest) => ({ tenantId: request.tenantContext!.tenantId, userId: request.tenantContext!.userId });

  async function readOne(entityId: string, id: string) {
    return (await db.query(
      `SELECT d.id, d.advance_number, d.employee_id, e.employee_number, e.first_name, e.last_name, d.advance_date::text AS advance_date, d.description,
              d.advance_account_id, ac.code AS account_code, ac.name_en AS account_name, d.amount::text AS amount, d.settled_amount::text AS settled,
              d.returned_amount::text AS returned, d.instalment::text AS instalment, d.status, d.payment_transaction_id, t.transaction_number AS payment_number, t.transaction_date::text AS payment_date, t.journal_id AS payment_journal_id,
              ca.code AS cash_code, ca.name AS cash_name,
              d.created_by, ${userName('cu')} AS created_name, d.created_at, d.last_edited_by, d.edited_by_all, ${userName('lu')} AS edited_name,
              d.approved_by, ${userName('au')} AS approved_name, d.approved_at, d.cancelled_by, ${userName('xu')} AS cancelled_name, d.cancelled_at, d.version,
              (SELECT COALESCE(json_agg(json_build_object('id', c.id, 'number', c.claim_number, 'amount', x.amount::text) ORDER BY c.claim_number), '[]')
               FROM expense_claim_advance x JOIN expense_claim c ON c.id = x.claim_id WHERE x.advance_id = d.id) AS claims,
              (SELECT COALESCE(json_agg(json_build_object('id', x.id, 'number', COALESCE(rt.transaction_number, pr.run_number),
                        'date', COALESCE(rt.transaction_date, pr.payroll_date)::text, 'amount', x.amount::text,
                        'journalId', COALESCE(rt.journal_id, pr.journal_id), 'cashAccount', rc.code || ' ' || rc.name, 'payrollRunId', pr.id)
                        ORDER BY COALESCE(rt.transaction_date, pr.payroll_date), x.created_at), '[]')
               FROM employee_advance_return x
               LEFT JOIN cash_transaction rt ON rt.id = x.cash_transaction_id LEFT JOIN cash_account rc ON rc.id = rt.cash_account_id
               LEFT JOIN payroll_run pr ON pr.id = x.payroll_run_id
               WHERE x.advance_id = d.id) AS returns
       FROM employee_advance d
       JOIN payroll_employee e ON e.id = d.employee_id
       JOIN account ac ON ac.id = d.advance_account_id
       LEFT JOIN cash_transaction t ON t.id = d.payment_transaction_id
       LEFT JOIN cash_account ca ON ca.id = t.cash_account_id
       LEFT JOIN "user" cu ON cu.id = d.created_by LEFT JOIN "user" lu ON lu.id = d.last_edited_by
       LEFT JOIN "user" au ON au.id = d.approved_by LEFT JOIN "user" xu ON xu.id = d.cancelled_by
       WHERE d.legal_entity_id = $1 AND d.id = $2`,
      [entityId, id]
    )).rows[0] ?? null;
  }

  function detail(r: NonNullable<Awaited<ReturnType<typeof readOne>>>) {
    return {
      id: r.id, number: r.advance_number, employeeId: r.employee_id, employeeNumber: r.employee_number, employeeName: `${r.first_name} ${r.last_name}`,
      advanceDate: r.advance_date, description: r.description, advanceAccountId: r.advance_account_id, advanceAccount: `${r.account_code} ${r.account_name}`,
      amount: r.amount, settled: r.settled, returned: r.returned, open: openOf(r), instalment: (r.instalment as string | null) ?? null, status: r.status,
      payment: r.payment_transaction_id
        ? { id: r.payment_transaction_id, number: r.payment_number, date: r.payment_date, journalId: r.payment_journal_id, cashAccount: `${r.cash_code} ${r.cash_name}` }
        : null,
      claims: r.claims as Array<{ id: string; number: string; amount: string }>,
      /** Cash handed back (cashAccount) or taken from pay (payrollRunId). */
      returns: r.returns as Array<{ id: string; number: string; date: string; amount: string; journalId: string | null; cashAccount: string | null; payrollRunId: string | null }>,
      createdBy: person(r.created_by, r.created_name), createdAt: iso(r.created_at), lastEditedBy: person(r.last_edited_by, r.edited_name), editedByIds: r.edited_by_all,
      approvedBy: person(r.approved_by, r.approved_name), approvedAt: iso(r.approved_at),
      cancelledBy: person(r.cancelled_by, r.cancelled_name), cancelledAt: iso(r.cancelled_at), version: r.version,
    };
  }

  async function answer(reply: FastifyReply, entityId: string, id: string, status = 200) {
    const found = await readOne(entityId, id);
    if (!found) return reply.code(404).send(notFound);
    return reply.code(status).send(detail(found));
  }

  fastify.get('/entities/:entityId/employee-advances', { schema: { querystring: ListQuery, response: { 200: AdvanceListOut, ...Refused } }, preHandler: [requireEntityContext, requireAnyPermission(...READ)] }, async (request: FastifyRequest) => {
    const { entityId } = parseRequest(EntityParams, request.params, 'params');
    const query = parseRequest(ListQuery, request.query ?? {}, 'query');
    const where = ['d.legal_entity_id = $1'];
    const params: unknown[] = [entityId];
    if (query.employeeId) { params.push(query.employeeId); where.push(`d.employee_id = $${params.length}`); }
    if (query.open === 'true') where.push(`d.status = 'PAID'`);
    const rows = (await db.query(
      `SELECT d.id, d.advance_number, d.employee_id, e.first_name, e.last_name, d.advance_date::text AS advance_date, d.description,
              d.amount::text AS amount, d.settled_amount::text AS settled, d.returned_amount::text AS returned, d.instalment::text AS instalment, d.status, d.created_by, d.last_edited_by, d.edited_by_all
       FROM employee_advance d JOIN payroll_employee e ON e.id = d.employee_id
       WHERE ${where.join(' AND ')}
       ORDER BY d.advance_date DESC, d.advance_number DESC LIMIT 500`,
      params
    )).rows;
    return {
      advances: rows.map((r) => ({
        id: r.id, number: r.advance_number, employeeId: r.employee_id, employeeName: `${r.first_name} ${r.last_name}`, advanceDate: r.advance_date,
        description: r.description, amount: r.amount, settled: r.settled, returned: r.returned, open: openOf(r), instalment: r.instalment ?? null, status: r.status,
        createdBy: r.created_by, lastEditedBy: r.last_edited_by ?? null, editedByIds: r.edited_by_all,
      })),
    };
  });

  fastify.get('/entities/:entityId/employee-advances/:id', { schema: { response: { 200: AdvanceOut, ...Refused } }, preHandler: [requireEntityContext, requireAnyPermission(...READ)] }, async (request, reply) => {
    const { entityId, id } = parseRequest(ItemParams, request.params, 'params');
    return answer(reply, entityId, id);
  });

  const employeeAdvancesBody = AdvanceSchema.extend({ idempotencyKey: z.string().min(1).max(255) });
  fastify.post('/entities/:entityId/employee-advances', { schema: { body: employeeAdvancesBody, response: { 200: AdvanceOut, 201: AdvanceOut, ...Refused } }, preHandler: [requireEntityContext, requirePermission(CLAIM_CREATE)] }, async (request, reply) => {
    const { entityId } = parseRequest(EntityParams, request.params, 'params');
    const body = (request.body as z.output<typeof employeeAdvancesBody>);
    const problem = await advanceProblem(db, entityId, body);
    if (problem) return reply.code(400).send(problem);
    const { tenantId, userId } = who(request);
    const result = await fastify.pg.transaction(async (client) => {
      await lockIdempotencyKey(client, 'employee_advance', entityId, body.idempotencyKey);
      const done = (await client.query('SELECT id FROM employee_advance WHERE legal_entity_id = $1 AND idempotency_key = $2', [entityId, body.idempotencyKey])).rows[0];
      if (done) return { id: done.id as string, status: 200 };
      await lockIdempotencyKey(client, 'employee_advance_number', entityId, 'next');
      const last = (await client.query(
        `SELECT max(substring(advance_number FROM '^EA-([0-9]+)$')::int) AS n FROM employee_advance WHERE legal_entity_id = $1`, [entityId]
      )).rows[0]?.n;
      const created = (await client.query(
        `INSERT INTO employee_advance (tenant_id, legal_entity_id, advance_number, employee_id, advance_date, description, advance_account_id, amount, idempotency_key, created_by, instalment)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) RETURNING id`,
        [tenantId, entityId, `EA-${String(Number(last ?? 0) + 1).padStart(6, '0')}`, body.employeeId, body.advanceDate, body.description,
          body.advanceAccountId, Money.toString(Money.round(body.amount)), body.idempotencyKey, userId, body.instalment ? Money.toString(Money.round(body.instalment)) : null]
      )).rows[0];
      return { id: created.id as string, status: 201 };
    });
    return answer(reply, entityId, result.id, result.status);
  });

  /** Changes a draft; whoever changes it can no longer approve it. */
  const employeeAdvancesBody2 = AdvanceSchema.extend(VersionSchema.shape);
  fastify.put('/entities/:entityId/employee-advances/:id', { schema: { body: employeeAdvancesBody2, response: { 200: AdvanceOut, ...Refused } }, preHandler: [requireEntityContext, requirePermission(CLAIM_CREATE)] }, async (request, reply) => {
    const { entityId, id } = parseRequest(ItemParams, request.params, 'params');
    const body = (request.body as z.output<typeof employeeAdvancesBody2>);
    const found = await readOne(entityId, id);
    if (!found) return reply.code(404).send(notFound);
    if (found.status !== 'DRAFT') return reply.code(409).send(refusal('employee_advance_not_draft', 'Only an advance waiting for approval can be changed', { status: found.status }));
    const problem = await advanceProblem(db, entityId, body);
    if (problem) return reply.code(400).send(problem);
    const saved = await db.query(
      `UPDATE employee_advance SET employee_id = $3, advance_date = $4, description = $5, advance_account_id = $6, amount = $7,
         last_edited_by = $8, instalment = $9, version = version + 1
       WHERE id = $1 AND version = $2 AND status = 'DRAFT' RETURNING id`,
      [id, body.expectedVersion, body.employeeId, body.advanceDate, body.description, body.advanceAccountId, Money.toString(Money.round(body.amount)), who(request).userId,
        body.instalment ? Money.toString(Money.round(body.instalment)) : null]
    );
    if (saved.rows.length === 0) return reply.code(409).send(changed);
    return answer(reply, entityId, id);
  });

  fastify.post('/entities/:entityId/employee-advances/:id/approve', { schema: { body: VersionSchema, response: { 200: AdvanceOut, ...Refused } }, preHandler: [requireEntityContext, requirePermission(CLAIM_APPROVE)] }, async (request, reply) => {
    const { entityId, id } = parseRequest(ItemParams, request.params, 'params');
    const body = (request.body as z.output<typeof VersionSchema>);
    const { userId } = who(request);
    const found = await readOne(entityId, id);
    if (!found) return reply.code(404).send(notFound);
    if (found.status !== 'DRAFT') return reply.code(409).send(refusal('employee_advance_not_draft', 'Only an advance waiting for approval can be approved', { status: found.status }));
    if (found.created_by === userId || found.last_edited_by === userId || found.edited_by_all.includes(userId)) {
      return reply.code(403).send(refusal('sod_own_employee_advance', 'You prepared or changed this advance, so someone else must approve it'));
    }
    const saved = await db.query(
      `UPDATE employee_advance SET status = 'APPROVED', approved_by = $3, approved_at = now(), version = version + 1
       WHERE id = $1 AND version = $2 AND status = 'DRAFT' RETURNING id`, [id, body.expectedVersion, userId]
    );
    if (saved.rows.length === 0) return reply.code(409).send(changed);
    return answer(reply, entityId, id);
  });

  fastify.post('/entities/:entityId/employee-advances/:id/cancel', { schema: { body: VersionSchema, response: { 200: AdvanceOut, ...Refused } }, preHandler: [requireEntityContext, requirePermission(CLAIM_CREATE)] }, async (request, reply) => {
    const { entityId, id } = parseRequest(ItemParams, request.params, 'params');
    const body = (request.body as z.output<typeof VersionSchema>);
    const found = await readOne(entityId, id);
    if (!found) return reply.code(404).send(notFound);
    if (!['DRAFT', 'APPROVED'].includes(found.status)) {
      return reply.code(409).send(refusal('employee_advance_not_cancellable', 'Only an advance not paid yet can be cancelled', { status: found.status }));
    }
    const saved = await db.query(
      `UPDATE employee_advance SET status = 'CANCELLED', approved_by = NULL, approved_at = NULL, cancelled_by = $3, cancelled_at = now(), version = version + 1
       WHERE id = $1 AND version = $2 AND status IN ('DRAFT', 'APPROVED') RETURNING id`, [id, body.expectedVersion, who(request).userId]
    );
    if (saved.rows.length === 0) return reply.code(409).send(changed);
    return answer(reply, entityId, id);
  });

  /** Pays an approved advance to the employee from a cash or bank account in the company's currency. */
  fastify.post('/entities/:entityId/employee-advances/:id/pay', { schema: { body: PaySchema, response: { 200: AdvanceOut, 201: AdvanceOut, ...Refused } }, preHandler: [requireEntityContext, requirePermission(CLAIM_PAY)] }, async (request, reply) => {
    const { entityId, id } = parseRequest(ItemParams, request.params, 'params');
    const body = (request.body as z.output<typeof PaySchema>);
    const { tenantId, userId } = who(request);
    let number = body.paymentNumber;
    try {
      const status = await fastify.pg.transaction(async (client) => {
        await lockIdempotencyKey(client, 'cash_transaction', entityId, body.idempotencyKey);
        const done = (await client.query(
          `SELECT d.id FROM cash_transaction t JOIN employee_advance d ON d.payment_transaction_id = t.id
           WHERE t.legal_entity_id = $1 AND t.idempotency_key = $2 AND d.id = $3`, [entityId, body.idempotencyKey, id]
        )).rows[0];
        if (done) return 200;
        const advance = (await client.query(
          `SELECT d.advance_number, d.advance_date::text AS advance_date, d.amount::text AS amount, d.status, d.version, d.advance_account_id, d.employee_id,
                  e.first_name, e.last_name
           FROM employee_advance d JOIN payroll_employee e ON e.id = d.employee_id
           WHERE d.legal_entity_id = $1 AND d.id = $2 FOR UPDATE OF d`, [entityId, id]
        )).rows[0];
        if (!advance) throw new Refusal(404, notFound);
        if (advance.status !== 'APPROVED') {
          throw new Refusal(409, refusal('employee_advance_not_approved', 'Only an approved advance not yet paid can be paid', { status: advance.status }));
        }
        if (advance.version !== body.expectedVersion) throw new Refusal(409, changed);
        if (body.date < advance.advance_date) {
          throw new Refusal(400, refusal('employee_advance_paid_early', `${advance.advance_number} is dated ${advance.advance_date}: it can be paid from then on`,
            { number: advance.advance_number, date: advance.advance_date }));
        }
        const { base, cash } = await companyCashAccount(client, entityId, body.cashAccountId);
        number = body.paymentNumber || await takeSeriesNumber(client, entityId, 'EMPLOYEE_CASH') || '';
        if (!number) throw new Refusal(400, refusal('payment_number_needed', 'Give the payment a number: the company has no numbering series for employee cash'));
        const name = `${advance.first_name} ${advance.last_name}`;
        const created = (await client.query(
          `INSERT INTO cash_transaction (
             tenant_id, legal_entity_id, cash_account_id, transaction_number, transaction_date, transaction_type, direction, offset_account_id,
             amount, currency, exchange_rate, description, reference, status, idempotency_key, created_by
           ) VALUES ($1,$2,$3,$4,$5,'ADVANCE','OUT',$6,$7,$8,1,$9,$10,'POSTED',$11,$12) RETURNING id`,
          [tenantId, entityId, cash.id, number, body.date, advance.advance_account_id, advance.amount, base,
            `Advance ${advance.advance_number}: ${name}`, body.reference || null, body.idempotencyKey, userId]
        )).rows[0];
        const journal = await createPostedJournal(fastify, request, {
          entityId, accountingDate: body.date, transactionCurrency: base, exchangeRate: '1',
          description: `Advance ${advance.advance_number} paid to ${name}`,
          idempotencyKey: `employee-advance-pay:${created.id}`, source: 'EMPLOYEE_ADVANCE',
          documentReference: { employeeAdvanceId: id, advanceNumber: advance.advance_number, paymentId: created.id, paymentNumber: number },
          lines: [
            { accountId: advance.advance_account_id, side: 'debit', txn: advance.amount, func: advance.amount, employeeId: advance.employee_id },
            { accountId: cash.gl_account_id, side: 'credit', txn: advance.amount, func: advance.amount },
          ],
        });
        await client.query('UPDATE cash_transaction SET journal_id = $1 WHERE id = $2', [journal.id, created.id]);
        await client.query(`UPDATE employee_advance SET status = 'PAID', payment_transaction_id = $2, version = version + 1 WHERE id = $1`, [id, created.id]);
        return 201;
      });
      return answer(reply, entityId, id, status);
    } catch (error) {
      // Posting refusals may be 422, which is not declared and goes out as plain JSON.
      if (error instanceof Refusal) return reply.code(error.status as 400).send(error.body);
      const used = numberUsed(error, number);
      if (used) return reply.code(409).send(used);
      throw error;
    }
  });

  /**
   * Records cash the employee handed back from a paid advance, up to what is still open: DR cash, CR the
   * advances account (tagged with the employee). Fully accounted for, the advance is SETTLED.
   */
  fastify.post('/entities/:entityId/employee-advances/:id/return', { schema: { body: ReturnSchema, response: { 200: AdvanceOut, 201: AdvanceOut, ...Refused } }, preHandler: [requireEntityContext, requirePermission(CLAIM_PAY)] }, async (request, reply) => {
    const { entityId, id } = parseRequest(ItemParams, request.params, 'params');
    const body = (request.body as z.output<typeof ReturnSchema>);
    const { tenantId, userId } = who(request);
    let number = body.receiptNumber;
    try {
      const status = await fastify.pg.transaction(async (client) => {
        await lockIdempotencyKey(client, 'cash_transaction', entityId, body.idempotencyKey);
        const done = (await client.query(
          `SELECT x.id FROM cash_transaction t JOIN employee_advance_return x ON x.cash_transaction_id = t.id
           WHERE t.legal_entity_id = $1 AND t.idempotency_key = $2 AND x.advance_id = $3`, [entityId, body.idempotencyKey, id]
        )).rows[0];
        if (done) return 200;
        const advance = (await client.query(
          `SELECT d.advance_number, d.amount::text AS amount, d.settled_amount::text AS settled, d.returned_amount::text AS returned, d.status, d.version,
                  d.advance_account_id, d.employee_id, e.first_name, e.last_name, t.transaction_date::text AS paid_on
           FROM employee_advance d JOIN payroll_employee e ON e.id = d.employee_id LEFT JOIN cash_transaction t ON t.id = d.payment_transaction_id
           WHERE d.legal_entity_id = $1 AND d.id = $2 FOR UPDATE OF d`, [entityId, id]
        )).rows[0];
        if (!advance) throw new Refusal(404, notFound);
        if (advance.status !== 'PAID') {
          throw new Refusal(409, refusal('employee_advance_not_open', 'Only an advance paid out and not fully used can take money back', { status: advance.status }));
        }
        if (advance.version !== body.expectedVersion) throw new Refusal(409, changed);
        if (body.date < advance.paid_on) {
          throw new Refusal(400, refusal('employee_advance_returned_early', `${advance.advance_number} was paid on ${advance.paid_on}: money can come back from then on`,
            { number: advance.advance_number, date: advance.paid_on }));
        }
        const amount = Money.round(body.amount);
        const open = openOf(advance);
        if (Money.gt(amount, open)) {
          throw new Refusal(400, refusal('employee_advance_return_exceeds', `${advance.advance_number} has ${open} open`, { number: advance.advance_number, open }));
        }
        const { base, cash } = await companyCashAccount(client, entityId, body.cashAccountId);
        number = body.receiptNumber || await takeSeriesNumber(client, entityId, 'EMPLOYEE_CASH') || '';
        if (!number) throw new Refusal(400, refusal('receipt_number_needed', 'Give the receipt a number: the company has no numbering series for employee cash'));
        const name = `${advance.first_name} ${advance.last_name}`;
        const text = Money.toString(amount);
        const created = (await client.query(
          `INSERT INTO cash_transaction (
             tenant_id, legal_entity_id, cash_account_id, transaction_number, transaction_date, transaction_type, direction, offset_account_id,
             amount, currency, exchange_rate, description, reference, status, idempotency_key, created_by
           ) VALUES ($1,$2,$3,$4,$5,'ADVANCE_RETURN','IN',$6,$7,$8,1,$9,$10,'POSTED',$11,$12) RETURNING id`,
          [tenantId, entityId, cash.id, number, body.date, advance.advance_account_id, text, base,
            `Advance ${advance.advance_number} handed back: ${name}`, body.reference || null, body.idempotencyKey, userId]
        )).rows[0];
        const journal = await createPostedJournal(fastify, request, {
          entityId, accountingDate: body.date, transactionCurrency: base, exchangeRate: '1',
          description: `Advance ${advance.advance_number} handed back by ${name}`,
          idempotencyKey: `employee-advance-return:${created.id}`, source: 'EMPLOYEE_ADVANCE_RETURN',
          documentReference: { employeeAdvanceId: id, advanceNumber: advance.advance_number, receiptId: created.id, receiptNumber: number },
          lines: [
            { accountId: cash.gl_account_id, side: 'debit', txn: text, func: text },
            { accountId: advance.advance_account_id, side: 'credit', txn: text, func: text, employeeId: advance.employee_id },
          ],
        });
        await client.query('UPDATE cash_transaction SET journal_id = $1 WHERE id = $2', [journal.id, created.id]);
        await client.query(
          'INSERT INTO employee_advance_return (tenant_id, advance_id, cash_transaction_id, amount, created_by) VALUES ($1, $2, $3, $4, $5)',
          [tenantId, id, created.id, text, userId]
        );
        await client.query(
          `UPDATE employee_advance SET returned_amount = returned_amount + $2,
             status = CASE WHEN settled_amount + returned_amount + $2 = amount THEN 'SETTLED' ELSE status END, version = version + 1 WHERE id = $1`,
          [id, text]
        );
        return 201;
      });
      return answer(reply, entityId, id, status);
    } catch (error) {
      // Posting refusals may be 422, which is not declared and goes out as plain JSON.
      if (error instanceof Refusal) return reply.code(error.status as 400).send(error.body);
      const used = numberUsed(error, number);
      if (used) return reply.code(409).send(used);
      throw error;
    }
  });
}
