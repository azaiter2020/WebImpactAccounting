/**
 * Employee expense claims (migration 20261224110000): what an employee spent for the company,
 * paid back to them.
 *
 * A claim lists the expenses (date, expense account, description, amount, optionally a project) in
 * the company's currency, and the claims payable account the company owes them on. It is prepared,
 * submitted, then approved by someone who neither prepared, changed nor submitted it. Approving
 * posts it, dated the claim's date: DR each expense (with its project), CR claims payable, tagged with
 * the employee. Sent back with a reason, it can be changed and submitted again; a draft or sent-back
 * claim can be cancelled.
 *
 * Paying an approved claim may first set the employee's open advances against it (employee-advances.ts):
 * DR claims payable, CR the advances account; what is left is a cash_transaction of type CLAIM_PAYMENT out of a cash or bank
 * account in the company's currency: DR claims payable (the employee), CR cash. The account's
 * activity and its bank reconciliation see it like any other movement.
 *
 * A claim sent back tells whoever prepared and submitted it (kind expense_claim_sent_back); the
 * notice goes once the claim is submitted again or cancelled. Receipts are attached to the claim
 * (attachments, owner type expense_claim), removable while it is a draft or sent back; `files` counts them.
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
import { notify, withdraw } from '../notifications/notify.js';
import { Refusal, createPostedJournal, type PostingLine } from './document-posting.js';
import { ClaimChoicesOut, ClaimListOut, ClaimOut, Refused, iso } from './claim-schemas.js';
import { takeSeriesNumber } from './document-series.js';

export const CLAIM_CREATE = 'ap.claim.create';
export const CLAIM_APPROVE = 'ap.claim.approve';
export const CLAIM_PAY = 'ap.claim.pay';
/** Any of these opens an expense claim (and the files on it). */
export const READ = [CLAIM_CREATE, CLAIM_APPROVE, CLAIM_PAY, 'ap.invoice.read'];

const DateText = isoDate;
const LineSchema = z.object({
  expenseDate: DateText,
  accountId: z.string().uuid(),
  description: z.string().trim().min(1).max(500),
  amount: decimal('positive'),
  projectId: z.string().uuid().nullish(),
});
const ClaimSchema = z.object({
  employeeId: z.string().uuid(),
  claimDate: DateText,
  description: z.string().trim().min(1).max(500),
  payableAccountId: z.string().uuid(),
  lines: z.array(LineSchema).min(1).max(100),
});
const CreateSchema = ClaimSchema.extend({ idempotencyKey: z.string().min(1).max(255) });
const VersionSchema = z.object({ expectedVersion: z.number().int().positive() });
const EditSchema = ClaimSchema.extend(VersionSchema.shape);
const RejectSchema = VersionSchema.extend({ reason: z.string().trim().min(1).max(500) });
const PaySchema = VersionSchema.extend({
  /** Needed for what the advances set against the claim leave to pay in cash. */
  cashAccountId: z.string().uuid().optional(),
  date: DateText,
  paymentNumber: z.string().trim().min(1).max(100).optional(),
  /** The employee's paid advances to set against the claim, and how much of each. */
  advances: z.array(z.object({ advanceId: z.string().uuid(), amount: decimal('positive') })).max(50).default([]),
  reference: z.string().trim().max(255).optional(),
  idempotencyKey: z.string().min(1).max(255),
});
const EntityParams = z.object({ entityId: z.string().uuid() });
const ItemParams = EntityParams.extend({ id: z.string().uuid() });
const ListQuery = z.object({
  status: z.enum(['DRAFT', 'SUBMITTED', 'REJECTED', 'APPROVED', 'PAID', 'CANCELLED']).optional(),
  employeeId: z.string().uuid().optional(),
  /** Booked claims only (approved or paid: posted), claim dates from/to, with or without files: what the close checklist counts. */
  booked: z.enum(['true']).optional(),
  from: isoDate.optional(),
  to: isoDate.optional(),
  files: z.enum(['with', 'without']).optional(),
});

type Claim = z.infer<typeof ClaimSchema>;
type Q = { query: (text: string, params?: unknown[]) => Promise<QueryResult> };

const notFound = refusal('expense_claim_not_found', 'Expense claim not found');
const changed = refusal('expense_claim_changed', 'Someone changed this claim meanwhile; reload it and try again');

/** The claim's total: the sum of its lines, each rounded to storage precision. */
export function claimTotal(lines: Array<{ amount: string }>): string {
  return Money.toString(Money.sum(lines.map((l) => Money.round(l.amount))));
}

/** The next claim number, EC-000001 onwards (the caller holds the entity's numbering lock). */
async function nextNumber(db: Q, entityId: string): Promise<string> {
  const last = (await db.query(
    `SELECT max(substring(claim_number FROM '^EC-([0-9]+)$')::int) AS n FROM expense_claim WHERE legal_entity_id = $1`, [entityId]
  )).rows[0]?.n;
  return `EC-${String(Number(last ?? 0) + 1).padStart(6, '0')}`;
}

/** What is wrong with a claim as given (an active employee, accounts of the right kind, the company's own records), or null. */
async function claimProblem(db: Q, entityId: string, body: Claim) {
  const foreign = await foreignRecordProblem(db, entityId, [
    ['employee', body.employeeId], ...body.lines.map((l) => ['project', l.projectId] as ['project', string | null | undefined]),
  ]);
  if (foreign) return foreign;
  const employee = (await db.query('SELECT first_name, last_name, employment_status FROM payroll_employee WHERE id = $1', [body.employeeId])).rows[0];
  if (employee.employment_status !== 'ACTIVE') {
    const name = `${employee.first_name} ${employee.last_name}`;
    return refusal('expense_claim_employee_inactive', `${name} no longer works here`, { name });
  }
  const wanted: Array<[string, string]> = [[body.payableAccountId, 'LIABILITY'], ...body.lines.map((l) => [l.accountId, 'EXPENSE'] as [string, string])];
  for (const [accountId, type] of wanted) {
    const a = (await db.query(
      `SELECT a.code, a.account_type, a.is_active, a.blocked_for_posting FROM account a JOIN chart_of_accounts c ON c.id = a.chart_of_accounts_id
       WHERE a.id = $1 AND c.legal_entity_id = $2`, [accountId, entityId]
    )).rows[0];
    if (!a) return refusal('account_not_found', `Account ${accountId} not found`, { account: accountId });
    if (!a.is_active) return refusal('account_inactive', `Account ${a.code} is inactive`, { account: a.code });
    if (a.blocked_for_posting) return refusal('account_blocked', `Account ${a.code} is blocked for posting`, { account: a.code });
    if (a.account_type !== type) {
      return refusal('expense_claim_account_type', `Account ${a.code} is ${a.account_type}; a claim needs a ${type} account there`,
        { account: a.code, type: a.account_type, expected: type });
    }
  }
  const late = body.lines.find((l) => l.expenseDate > body.claimDate);
  if (late) {
    return refusal('expense_claim_line_after', `An expense dated ${late.expenseDate} is after the claim's date ${body.claimDate}`,
      { day: late.expenseDate, claimDate: body.claimDate });
  }
  return null;
}

async function writeLines(db: Q, tenantId: string, claimId: string, lines: Claim['lines']) {
  await db.query('DELETE FROM expense_claim_line WHERE claim_id = $1', [claimId]);
  for (const [index, l] of lines.entries()) {
    await db.query(
      `INSERT INTO expense_claim_line (tenant_id, claim_id, line_number, expense_date, account_id, description, amount, project_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [tenantId, claimId, index + 1, l.expenseDate, l.accountId, l.description, Money.toString(Money.round(l.amount)), l.projectId ?? null]
    );
  }
}

/** A user's name for display: their profile name, else their email. */
const userName = (alias: string) => `COALESCE(NULLIF(trim(concat_ws(' ', ${alias}.profile->>'firstName', ${alias}.profile->>'lastName')), ''), ${alias}.email)`;
const person = (id: string | null, name: string | null) => (id ? { id, name: name ?? null } : null);

export async function expenseClaimRoutes(fastify: FastifyInstance): Promise<void> {
  const db: Q = fastify.pg;
  const who = (request: FastifyRequest) => ({ tenantId: request.tenantContext!.tenantId, userId: request.tenantContext!.userId });

  async function readOne(entityId: string, id: string) {
    const row = (await db.query(
      `SELECT c.id, c.claim_number, c.employee_id, e.employee_number, e.first_name, e.last_name, c.claim_date::text AS claim_date, c.description,
              c.payable_account_id, pa.code AS payable_code, pa.name_en AS payable_name, c.total::text AS total, c.status, c.journal_id, j.journal_number,
              c.payment_transaction_id, t.transaction_number AS payment_number, t.transaction_date::text AS payment_date, t.journal_id AS payment_journal_id,
              ca.code AS cash_code, ca.name AS cash_name, c.paid_date::text AS paid_date, c.settlement_journal_id, c.advance_applied::text AS advance_applied,
              c.created_by, ${userName('cu')} AS created_name, c.created_at, c.last_edited_by, c.edited_by_all, ${userName('lu')} AS edited_name,
              c.submitted_by, ${userName('su')} AS submitted_name, c.submitted_at, c.approved_by, ${userName('au')} AS approved_name, c.approved_at,
              c.rejected_by, ${userName('ru')} AS rejected_name, c.rejected_at, c.rejection_reason,
              c.cancelled_by, ${userName('xu')} AS cancelled_name, c.cancelled_at, c.version,
              (SELECT count(*)::int FROM attachment f WHERE f.owner_type = 'expense_claim' AND f.owner_id = c.id) AS files
       FROM expense_claim c
       JOIN payroll_employee e ON e.id = c.employee_id
       JOIN account pa ON pa.id = c.payable_account_id
       LEFT JOIN journal_header j ON j.id = c.journal_id
       LEFT JOIN cash_transaction t ON t.id = c.payment_transaction_id
       LEFT JOIN cash_account ca ON ca.id = t.cash_account_id
       LEFT JOIN "user" cu ON cu.id = c.created_by LEFT JOIN "user" lu ON lu.id = c.last_edited_by
       LEFT JOIN "user" su ON su.id = c.submitted_by LEFT JOIN "user" au ON au.id = c.approved_by
       LEFT JOIN "user" ru ON ru.id = c.rejected_by LEFT JOIN "user" xu ON xu.id = c.cancelled_by
       WHERE c.legal_entity_id = $1 AND c.id = $2`,
      [entityId, id]
    )).rows[0];
    if (!row) return null;
    const lines = (await db.query(
      `SELECT l.id, l.line_number, l.expense_date::text AS expense_date, l.account_id, a.code AS account_code, a.name_en AS account_name,
              l.description, l.amount::text AS amount, l.project_id, p.code AS project_code, p.name AS project_name
       FROM expense_claim_line l JOIN account a ON a.id = l.account_id LEFT JOIN project p ON p.id = l.project_id
       WHERE l.claim_id = $1 ORDER BY l.line_number`, [id]
    )).rows;
    const advances = (await db.query(
      `SELECT a.id, a.advance_number, x.amount::text AS amount FROM expense_claim_advance x JOIN employee_advance a ON a.id = x.advance_id
       WHERE x.claim_id = $1 ORDER BY a.advance_number`, [id]
    )).rows;
    return { row, lines, advances };
  }

  function detail({ row: r, lines, advances }: NonNullable<Awaited<ReturnType<typeof readOne>>>) {
    return {
      id: r.id, number: r.claim_number, employeeId: r.employee_id, employeeNumber: r.employee_number,
      employeeName: `${r.first_name} ${r.last_name}`, claimDate: r.claim_date, description: r.description,
      payableAccountId: r.payable_account_id, payableAccount: `${r.payable_code} ${r.payable_name}`, total: r.total, status: r.status,
      journalId: r.journal_id, journalNumber: r.journal_number ?? null,
      payment: r.payment_transaction_id
        ? { id: r.payment_transaction_id, number: r.payment_number, date: r.payment_date, journalId: r.payment_journal_id, cashAccount: `${r.cash_code} ${r.cash_name}` }
        : null,
      paidDate: r.paid_date ?? null, settlementJournalId: r.settlement_journal_id ?? null, advanceApplied: r.advance_applied,
      advances: advances.map((a) => ({ id: a.id, number: a.advance_number, amount: a.amount })),
      createdBy: person(r.created_by, r.created_name), createdAt: iso(r.created_at), lastEditedBy: person(r.last_edited_by, r.edited_name), editedByIds: r.edited_by_all,
      submittedBy: person(r.submitted_by, r.submitted_name), submittedAt: iso(r.submitted_at),
      approvedBy: person(r.approved_by, r.approved_name), approvedAt: iso(r.approved_at),
      rejectedBy: person(r.rejected_by, r.rejected_name), rejectedAt: iso(r.rejected_at), rejectionReason: r.rejection_reason ?? null,
      cancelledBy: person(r.cancelled_by, r.cancelled_name), cancelledAt: iso(r.cancelled_at), version: r.version, files: r.files,
      lines: lines.map((l) => ({
        id: l.id, lineNumber: l.line_number, expenseDate: l.expense_date, accountId: l.account_id, account: `${l.account_code} ${l.account_name}`,
        description: l.description, amount: l.amount, projectId: l.project_id ?? null,
        project: l.project_id ? `${l.project_code} ${l.project_name}` : null,
      })),
    };
  }

  /** Sends the claim back as it now is, or a refusal. */
  async function answer(reply: FastifyReply, entityId: string, id: string, status = 200) {
    const found = await readOne(entityId, id);
    if (!found) return reply.code(404).send(notFound);
    return reply.code(status).send(detail(found));
  }

  fastify.get('/entities/:entityId/expense-claims', { schema: { querystring: ListQuery, response: { 200: ClaimListOut, ...Refused } }, preHandler: [requireEntityContext, requireAnyPermission(...READ)] }, async (request: FastifyRequest) => {
    const { entityId } = parseRequest(EntityParams, request.params, 'params');
    const query = parseRequest(ListQuery, request.query ?? {}, 'query');
    const where = ['c.legal_entity_id = $1'];
    const params: unknown[] = [entityId];
    if (query.status) { params.push(query.status); where.push(`c.status = $${params.length}`); }
    if (query.employeeId) { params.push(query.employeeId); where.push(`c.employee_id = $${params.length}`); }
    if (query.booked) where.push(`c.status IN ('APPROVED', 'PAID')`);
    if (query.from) { params.push(query.from); where.push(`c.claim_date >= $${params.length}::date`); }
    if (query.to) { params.push(query.to); where.push(`c.claim_date <= $${params.length}::date`); }
    if (query.files) {
      where.push(`${query.files === 'with' ? '' : 'NOT '}EXISTS (SELECT 1 FROM attachment f WHERE f.owner_type = 'expense_claim' AND f.owner_id = c.id)`);
    }
    const rows = (await db.query(
      `SELECT c.id, c.claim_number, c.employee_id, e.first_name, e.last_name, c.claim_date::text AS claim_date, c.description,
              c.total::text AS total, c.status, c.created_by, c.last_edited_by, c.edited_by_all, c.submitted_by,
              (SELECT count(*)::int FROM attachment f WHERE f.owner_type = 'expense_claim' AND f.owner_id = c.id) AS files
       FROM expense_claim c JOIN payroll_employee e ON e.id = c.employee_id
       WHERE ${where.join(' AND ')}
       ORDER BY c.claim_date DESC, c.claim_number DESC LIMIT 500`,
      params
    )).rows;
    return {
      claims: rows.map((r) => ({
        id: r.id, number: r.claim_number, employeeId: r.employee_id, employeeName: `${r.first_name} ${r.last_name}`,
        claimDate: r.claim_date, description: r.description, total: r.total, status: r.status,
        createdBy: r.created_by, lastEditedBy: r.last_edited_by ?? null, editedByIds: r.edited_by_all, submittedBy: r.submitted_by ?? null, files: r.files,
      })),
    };
  });

  /**
   * What a claim form chooses from: active employees (number and name only, no pay details), projects,
   * expense, liability and (for advances) asset accounts open for posting, and the cash accounts in the company's currency.
   */
  fastify.get('/entities/:entityId/expense-claims/choices', { schema: { response: { 200: ClaimChoicesOut, ...Refused } }, preHandler: [requireEntityContext, requireAnyPermission(...READ)] }, async (request: FastifyRequest) => {
    const { entityId } = parseRequest(EntityParams, request.params, 'params');
    const base = (await db.query('SELECT trim(base_currency) AS c FROM legal_entity WHERE id = $1', [entityId])).rows[0]?.c ?? null;
    const employees = (await db.query(
      `SELECT id, employee_number, first_name, last_name, name_ar FROM payroll_employee
       WHERE legal_entity_id = $1 AND employment_status = 'ACTIVE' ORDER BY first_name, last_name`, [entityId]
    )).rows;
    const projects = (await db.query('SELECT id, code, name FROM project WHERE legal_entity_id = $1 ORDER BY code, name', [entityId])).rows;
    const accounts = (await db.query(
      `SELECT a.id, a.code, a.name_en, a.name_ar, a.account_type FROM account a JOIN chart_of_accounts c ON c.id = a.chart_of_accounts_id
       WHERE c.legal_entity_id = $1 AND a.is_active AND NOT a.blocked_for_posting AND a.account_type IN ('EXPENSE', 'LIABILITY', 'ASSET')
       ORDER BY a.code`, [entityId]
    )).rows;
    const cash = (await db.query(
      `SELECT id, code, name FROM cash_account WHERE legal_entity_id = $1 AND is_active AND trim(currency) = $2 ORDER BY code`, [entityId, base]
    )).rows;
    const account = (a: { id: string; code: string; name_en: string; name_ar: string | null }) => ({ id: a.id, code: a.code, nameEn: a.name_en, nameAr: a.name_ar ?? null });
    return {
      baseCurrency: base,
      employees: employees.map((e) => ({ id: e.id, number: e.employee_number, name: `${e.first_name} ${e.last_name}`, nameAr: e.name_ar ?? null })),
      projects: projects.map((p) => ({ id: p.id, code: p.code ?? null, name: p.name })),
      expenseAccounts: accounts.filter((a) => a.account_type === 'EXPENSE').map(account),
      payableAccounts: accounts.filter((a) => a.account_type === 'LIABILITY').map(account),
      advanceAccounts: accounts.filter((a) => a.account_type === 'ASSET').map(account),
      cashAccounts: cash.map((c) => ({ id: c.id, code: c.code, name: c.name })),
    };
  });

  fastify.get('/entities/:entityId/expense-claims/:id', { schema: { response: { 200: ClaimOut, ...Refused } }, preHandler: [requireEntityContext, requireAnyPermission(...READ)] }, async (request, reply) => {
    const { entityId, id } = parseRequest(ItemParams, request.params, 'params');
    return answer(reply, entityId, id);
  });

  fastify.post('/entities/:entityId/expense-claims', { schema: { body: CreateSchema, response: { 200: ClaimOut, 201: ClaimOut, ...Refused } }, preHandler: [requireEntityContext, requirePermission(CLAIM_CREATE)] }, async (request, reply) => {
    const { entityId } = parseRequest(EntityParams, request.params, 'params');
    const body = (request.body as z.output<typeof CreateSchema>);
    const problem = await claimProblem(db, entityId, body);
    if (problem) return reply.code(400).send(problem);
    const { tenantId, userId } = who(request);
    const result = await fastify.pg.transaction(async (client) => {
      await lockIdempotencyKey(client, 'expense_claim', entityId, body.idempotencyKey);
      const done = (await client.query('SELECT id FROM expense_claim WHERE legal_entity_id = $1 AND idempotency_key = $2', [entityId, body.idempotencyKey])).rows[0];
      if (done) return { id: done.id as string, status: 200 };
      await lockIdempotencyKey(client, 'expense_claim_number', entityId, 'next');
      const created = (await client.query(
        `INSERT INTO expense_claim (tenant_id, legal_entity_id, claim_number, employee_id, claim_date, description, payable_account_id, total, idempotency_key, created_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) RETURNING id`,
        [tenantId, entityId, await nextNumber(client, entityId), body.employeeId, body.claimDate, body.description, body.payableAccountId,
          claimTotal(body.lines), body.idempotencyKey, userId]
      )).rows[0];
      await writeLines(client, tenantId, created.id, body.lines);
      return { id: created.id as string, status: 201 };
    });
    return answer(reply, entityId, result.id, result.status);
  });

  /** Changes a draft or sent-back claim; whoever changes it can no longer approve it. */
  fastify.put('/entities/:entityId/expense-claims/:id', { schema: { body: EditSchema, response: { 200: ClaimOut, ...Refused } }, preHandler: [requireEntityContext, requirePermission(CLAIM_CREATE)] }, async (request, reply) => {
    const { entityId, id } = parseRequest(ItemParams, request.params, 'params');
    const body = (request.body as z.output<typeof EditSchema>);
    const found = await readOne(entityId, id);
    if (!found) return reply.code(404).send(notFound);
    if (!['DRAFT', 'REJECTED'].includes(found.row.status)) {
      return reply.code(409).send(refusal('expense_claim_not_editable', 'Only a draft or sent-back claim can be changed', { status: found.row.status }));
    }
    const problem = await claimProblem(db, entityId, body);
    if (problem) return reply.code(400).send(problem);
    const { tenantId, userId } = who(request);
    const saved = await fastify.pg.transaction(async (client) => {
      const updated = (await client.query(
        `UPDATE expense_claim SET employee_id = $3, claim_date = $4, description = $5, payable_account_id = $6, total = $7,
           last_edited_by = $8, last_edited_at = now(), version = version + 1
         WHERE id = $1 AND version = $2 AND status IN ('DRAFT', 'REJECTED') RETURNING id`,
        [id, body.expectedVersion, body.employeeId, body.claimDate, body.description, body.payableAccountId, claimTotal(body.lines), userId]
      )).rows[0];
      if (updated) await writeLines(client, tenantId, id, body.lines);
      return Boolean(updated);
    });
    if (!saved) return reply.code(409).send(changed);
    return answer(reply, entityId, id);
  });

  /** Moves a claim on from the statuses given, or answers why it can't. */
  async function move(
    request: FastifyRequest, reply: FastifyReply, from: string[], notFrom: ReturnType<typeof refusal>,
    set: string, extra: unknown[] = [], after?: (claim: NonNullable<Awaited<ReturnType<typeof readOne>>>['row']) => Promise<void>
  ) {
    const { entityId, id } = parseRequest(ItemParams, request.params, 'params');
    const body = parseRequest(VersionSchema.passthrough(), request.body);
    const found = await readOne(entityId, id);
    if (!found) return reply.code(404).send(notFound);
    if (!from.includes(found.row.status)) return reply.code(409).send({ ...notFrom, details: { ...(notFrom.details ?? {}), status: found.row.status } });
    const saved = await db.query(
      `UPDATE expense_claim SET ${set}, version = version + 1 WHERE id = $1 AND version = $2 AND status = ANY($3::text[]) RETURNING id`,
      [id, body.expectedVersion, from, who(request).userId, ...extra]
    );
    if (saved.rows.length === 0) return reply.code(409).send(changed);
    if (after) await after(found.row);
    return answer(reply, entityId, id);
  }

  const sentBackKey = (id: string) => `expense-claim-sent-back:${id}`;

  fastify.post('/entities/:entityId/expense-claims/:id/submit', { schema: { response: { 200: ClaimOut, ...Refused } }, preHandler: [requireEntityContext, requirePermission(CLAIM_CREATE)] }, async (request, reply) =>
    move(request, reply, ['DRAFT', 'REJECTED'], refusal('expense_claim_not_editable', 'Only a draft or sent-back claim can be submitted'),
      `status = 'SUBMITTED', submitted_by = $4, submitted_at = now()`, [], (c) => withdraw(db, sentBackKey(c.id))));

  fastify.post('/entities/:entityId/expense-claims/:id/reject', { schema: { body: RejectSchema, response: { 200: ClaimOut, ...Refused } }, preHandler: [requireEntityContext, requirePermission(CLAIM_APPROVE)] }, async (request, reply) => {
    const { reason } = (request.body as z.output<typeof RejectSchema>);
    return move(request, reply, ['SUBMITTED'], refusal('expense_claim_not_submitted', 'Only a submitted claim can be approved or sent back'),
      `status = 'REJECTED', rejected_by = $4, rejected_at = now(), rejection_reason = $5`, [reason], (c) => notify(db, {
        tenantId: who(request).tenantId, entityId: (request.params as { entityId: string }).entityId,
        userIds: [...new Set([c.created_by, c.submitted_by].filter((u): u is string => Boolean(u)))],
        kind: 'expense_claim_sent_back', title: `Expense claim ${c.claim_number} was sent back`, body: reason,
        data: { claimId: c.id, number: c.claim_number, employee: `${c.first_name} ${c.last_name}`, reason },
        dedupeKey: sentBackKey(c.id),
      }));
  });

  fastify.post('/entities/:entityId/expense-claims/:id/cancel', { schema: { response: { 200: ClaimOut, ...Refused } }, preHandler: [requireEntityContext, requirePermission(CLAIM_CREATE)] }, async (request, reply) =>
    move(request, reply, ['DRAFT', 'REJECTED'], refusal('expense_claim_not_cancellable', 'Only a draft or sent-back claim can be cancelled'),
      `status = 'CANCELLED', cancelled_by = $4, cancelled_at = now()`, [], (c) => withdraw(db, sentBackKey(c.id))));

  /** Approves a claim someone else prepared, changed and submitted, posting it on the claim's date. */
  fastify.post('/entities/:entityId/expense-claims/:id/approve', { schema: { body: VersionSchema, response: { 200: ClaimOut, ...Refused } }, preHandler: [requireEntityContext, requirePermission(CLAIM_APPROVE)] }, async (request, reply) => {
    const { entityId, id } = parseRequest(ItemParams, request.params, 'params');
    const body = (request.body as z.output<typeof VersionSchema>);
    const { userId } = who(request);
    const found = await readOne(entityId, id);
    if (!found) return reply.code(404).send(notFound);
    const r = found.row;
    if (r.status !== 'SUBMITTED') {
      return reply.code(409).send(refusal('expense_claim_not_submitted', 'Only a submitted claim can be approved or sent back', { status: r.status }));
    }
    if ([r.created_by, r.last_edited_by, r.submitted_by, ...r.edited_by_all].includes(userId)) {
      return reply.code(403).send(refusal('sod_own_expense_claim', 'You prepared, changed or submitted this claim, so someone else must approve it'));
    }
    try {
      await fastify.pg.transaction(async (client) => {
        const locked = (await client.query(
          `SELECT 1 FROM expense_claim WHERE id = $1 AND version = $2 AND status = 'SUBMITTED' FOR UPDATE`, [id, body.expectedVersion]
        )).rows[0];
        if (!locked) throw new Refusal(409, changed);
        const base = (await client.query('SELECT trim(base_currency) AS c FROM legal_entity WHERE id = $1', [entityId])).rows[0].c as string;
        const lines: PostingLine[] = found.lines.map((l) => ({ accountId: l.account_id, side: 'debit', txn: l.amount, func: l.amount, projectId: l.project_id ?? undefined }));
        lines.push({ accountId: r.payable_account_id, side: 'credit', txn: r.total, func: r.total, employeeId: r.employee_id });
        const journal = await createPostedJournal(fastify, request, {
          entityId, accountingDate: r.claim_date, transactionCurrency: base, exchangeRate: '1',
          description: `Expense claim ${r.claim_number}: ${r.first_name} ${r.last_name}`,
          idempotencyKey: `expense-claim:${id}`, source: 'EXPENSE_CLAIM',
          documentReference: { expenseClaimId: id, claimNumber: r.claim_number, employeeId: r.employee_id },
          lines,
        });
        await client.query(
          `UPDATE expense_claim SET status = 'APPROVED', approved_by = $2, approved_at = now(), journal_id = $3, version = version + 1 WHERE id = $1`,
          [id, userId, journal.id]
        );
      });
    } catch (error) {
      // Posting refusals may be 422, which is not declared and goes out as plain JSON.
      if (error instanceof Refusal) return reply.code(error.status as 400).send(error.body);
      throw error;
    }
    return answer(reply, entityId, id);
  });

  /**
   * Pays an approved claim back to the employee: first from their paid advances named, then the rest
   * from a cash or bank account in the company's currency. One journal, dated the payment's date.
   */
  fastify.post('/entities/:entityId/expense-claims/:id/pay', { schema: { body: PaySchema, response: { 200: ClaimOut, 201: ClaimOut, ...Refused } }, preHandler: [requireEntityContext, requirePermission(CLAIM_PAY)] }, async (request, reply) => {
    const { entityId, id } = parseRequest(ItemParams, request.params, 'params');
    const body = (request.body as z.output<typeof PaySchema>);
    const { tenantId, userId } = who(request);
    let number = body.paymentNumber ?? '';
    try {
      const status = await fastify.pg.transaction(async (client) => {
        await lockIdempotencyKey(client, 'cash_transaction', entityId, body.idempotencyKey);
        const done = (await client.query(
          `SELECT c.id FROM expense_claim c JOIN journal_header j ON j.id = c.settlement_journal_id
           WHERE c.legal_entity_id = $1 AND c.id = $2 AND j.document_reference->>'requestKey' = $3`, [entityId, id, body.idempotencyKey]
        )).rows[0];
        if (done) return 200;
        const claim = (await client.query(
          `SELECT c.claim_number, c.claim_date::text AS claim_date, c.total::text AS total, c.status, c.version, c.payable_account_id, c.employee_id,
                  e.first_name, e.last_name
           FROM expense_claim c JOIN payroll_employee e ON e.id = c.employee_id
           WHERE c.legal_entity_id = $1 AND c.id = $2 FOR UPDATE OF c`, [entityId, id]
        )).rows[0];
        if (!claim) throw new Refusal(404, notFound);
        if (claim.status !== 'APPROVED') {
          throw new Refusal(409, refusal('expense_claim_not_approved', 'Only an approved claim not yet paid can be paid', { status: claim.status }));
        }
        if (claim.version !== body.expectedVersion) throw new Refusal(409, changed);
        if (body.date < claim.claim_date) {
          throw new Refusal(400, refusal('claim_payment_too_early', `${claim.claim_number} is dated ${claim.claim_date}: it can be paid from then on`,
            { number: claim.claim_number, date: claim.claim_date }));
        }
        const base = (await client.query('SELECT trim(base_currency) AS c FROM legal_entity WHERE id = $1', [entityId])).rows[0].c as string;
        const name = `${claim.first_name} ${claim.last_name}`;

        // The advances set against it: the employee's, paid, with that much still open.
        const used: Array<{ id: string; number: string; accountId: string; amount: string }> = [];
        for (const a of body.advances) {
          const amount = Money.toString(Money.round(a.amount));
          const advance = (await client.query(
            `SELECT id, advance_number, employee_id, status, advance_account_id, (amount - settled_amount - returned_amount)::text AS open
             FROM employee_advance WHERE id = $1 AND legal_entity_id = $2 FOR UPDATE`, [a.advanceId, entityId]
          )).rows[0];
          if (!advance || advance.employee_id !== claim.employee_id || advance.status !== 'PAID' || used.some((u) => u.id === advance.id)) {
            throw new Refusal(400, refusal('expense_claim_advance_not_open', `That advance is not an open advance paid to ${name}`, { name }));
          }
          if (Money.gt(amount, advance.open)) {
            throw new Refusal(400, refusal('expense_claim_advance_exceeds', `${advance.advance_number} has ${Money.toString(Money.fromString(advance.open))} open`,
              { number: advance.advance_number, open: Money.toString(Money.fromString(advance.open)) }));
          }
          used.push({ id: advance.id, number: advance.advance_number, accountId: advance.advance_account_id, amount });
        }
        const applied = Money.toString(Money.sum(used.map((u) => u.amount)));
        if (Money.gt(applied, claim.total)) {
          throw new Refusal(400, refusal('expense_claim_advances_exceed', `The advances set against ${claim.claim_number} come to ${applied}, more than its ${Money.toString(Money.fromString(claim.total))}`,
            { number: claim.claim_number, applied, total: Money.toString(Money.fromString(claim.total)) }));
        }
        const cashPart = Money.toString(Money.sub(claim.total, applied));

        let cash: { id: string; code: string; gl_account_id: string } | null = null;
        let payment: { id: string } | null = null;
        if (Money.isPositive(cashPart)) {
          number = body.paymentNumber || (body.cashAccountId ? await takeSeriesNumber(client, entityId, 'EMPLOYEE_CASH') : null) || '';
          if (!body.cashAccountId || !number) {
            throw new Refusal(400, refusal('claim_payment_cash_needed', `${cashPart} is left to pay in cash: name the cash or bank account and the payment number`, { amount: cashPart }));
          }
          cash = (await client.query(
            'SELECT id, code, gl_account_id, trim(currency) AS currency, is_active FROM cash_account WHERE id = $1 AND legal_entity_id = $2 FOR SHARE',
            [body.cashAccountId, entityId]
          )).rows[0] ?? null;
          if (!cash) throw new Refusal(404, refusal('cash_account_not_found', 'Cash account not found'));
          const c = cash as typeof cash & { currency: string; is_active: boolean };
          if (!c.is_active) throw new Refusal(400, refusal('cash_account_inactive', `Cash account ${c.code} is retired`, { account: c.code }));
          if (c.currency !== base) {
            throw new Refusal(400, refusal('cash_account_currency', `Cash account ${c.code} is in ${c.currency}, not ${base}`,
              { account: c.code, accountCurrency: c.currency, currency: base }));
          }
          payment = (await client.query(
            `INSERT INTO cash_transaction (
               tenant_id, legal_entity_id, cash_account_id, transaction_number, transaction_date, transaction_type, direction, offset_account_id,
               amount, currency, exchange_rate, description, reference, status, idempotency_key, created_by
             ) VALUES ($1,$2,$3,$4,$5,'CLAIM_PAYMENT','OUT',$6,$7,$8,1,$9,$10,'POSTED',$11,$12) RETURNING id`,
            [tenantId, entityId, cash.id, number, body.date, claim.payable_account_id, cashPart, base,
              `Expense claim ${claim.claim_number}: ${name}`, body.reference || null, body.idempotencyKey, userId]
          )).rows[0];
        }

        const lines: PostingLine[] = [
          { accountId: claim.payable_account_id, side: 'debit', txn: claim.total, func: claim.total, employeeId: claim.employee_id },
          ...used.map((u): PostingLine => ({ accountId: u.accountId, side: 'credit', txn: u.amount, func: u.amount, employeeId: claim.employee_id })),
          ...(cash ? [{ accountId: cash.gl_account_id, side: 'credit' as const, txn: cashPart, func: cashPart }] : []),
        ];
        const journal = await createPostedJournal(fastify, request, {
          entityId, accountingDate: body.date, transactionCurrency: base, exchangeRate: '1',
          description: `${payment ? `Payment ${number}` : 'Settlement'} of expense claim ${claim.claim_number}: ${name}`,
          idempotencyKey: `expense-claim-settle:${id}`, source: 'CLAIM_PAYMENT',
          documentReference: {
            expenseClaimId: id, claimNumber: claim.claim_number, requestKey: body.idempotencyKey,
            ...(payment ? { paymentId: payment.id, paymentNumber: number } : {}), advances: used.map((u) => u.number),
          },
          lines,
        });
        if (payment) await client.query('UPDATE cash_transaction SET journal_id = $1 WHERE id = $2', [journal.id, payment.id]);
        for (const u of used) {
          await client.query('INSERT INTO expense_claim_advance (tenant_id, claim_id, advance_id, amount) VALUES ($1, $2, $3, $4)', [tenantId, id, u.id, u.amount]);
          await client.query(
            `UPDATE employee_advance SET settled_amount = settled_amount + $2,
               status = CASE WHEN settled_amount + returned_amount + $2 = amount THEN 'SETTLED' ELSE status END, version = version + 1 WHERE id = $1`,
            [u.id, u.amount]
          );
        }
        await client.query(
          `UPDATE expense_claim SET status = 'PAID', payment_transaction_id = $2, advance_applied = $3, paid_date = $4, settlement_journal_id = $5,
             version = version + 1 WHERE id = $1`,
          [id, payment?.id ?? null, applied, body.date, journal.id]
        );
        return 201;
      });
      return answer(reply, entityId, id, status);
    } catch (error) {
      // Posting refusals may be 422, which is not declared and goes out as plain JSON.
      if (error instanceof Refusal) return reply.code(error.status as 400).send(error.body);
      const failure = error as { code?: string; constraint?: string };
      if (failure.code === '23505' && failure.constraint === 'cash_transaction_legal_entity_id_transaction_number_key') {
        return reply.code(409).send(refusal('claim_payment_number_used', `Number ${number} is already used by another cash movement`, { number }));
      }
      throw error;
    }
  });
}
