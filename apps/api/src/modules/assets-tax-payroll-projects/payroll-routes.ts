import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { decimal } from '../../utils/decimal.js';
import { Money } from '@impact-erp/domain';
import { requirePermission } from '../../middleware/auth.js';
import { requireEntityContext } from '../../middleware/tenant-context.js';
import { parseRequest } from '../../utils/request-validation.js';
import { lockIdempotencyKey, withIdempotencyLock } from '../../services/idempotency.js';
import { Refusal, createPostedJournal } from '../ar-ap-cash/document-posting.js';
import { refusal, type Refusal as RefusalBody } from '../../utils/refusal.js';
import {
  PAYROLL_ACCOUNTS, payrollJournalLines, payrollLineAmounts, payrollTotals, reconcilePayroll, type PayrollAccounts,
} from './payroll.js';

/**
 * Employees, payroll runs and their journals, paying a run's net pay, the
 * company's payroll accounts and the payroll reconciliation (see payroll.ts).
 */

const dateSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
// Decimal strings kept exact, or JSON numbers as before (gap G-14).
const amountSchema = decimal('nonnegative');

const EmployeeSchema = z.object({
  employeeNumber: z.string().trim().min(1).max(100),
  firstName: z.string().trim().min(1).max(100),
  lastName: z.string().trim().min(1).max(100),
  contractStartDate: dateSchema,
  contractEndDate: dateSchema.optional(),
  grossSalary: amountSchema.default('0'),
  socialSecurityNumber: z.string().max(100).optional(),
  bankAccountRef: z.string().max(100).optional(),
}).superRefine((e, ctx) => {
  if (e.contractEndDate && e.contractEndDate < e.contractStartDate) {
    ctx.addIssue({ code: 'custom', path: ['contractEndDate'], message: 'A contract cannot end before it starts' });
  }
});

const RunSchema = z.object({
  runNumber: z.string().trim().min(1).max(100),
  payrollDate: dateSchema,
  /** Optional: the period covering the payroll date, which is the one used. */
  periodId: z.string().uuid().optional(),
  /** Older fields: accepted only as the company's wages expense and net pay accounts, which are always the ones used. */
  payrollExpenseAccountId: z.string().uuid().optional(),
  payrollLiabilityAccountId: z.string().uuid().optional(),
  /** Older field: the net pay is paid with POST .../payroll-runs/:runId/payment. */
  payrollCashAccountId: z.string().uuid().optional(),
  lines: z.array(z.object({
    employeeId: z.string().uuid(),
    grossPay: amountSchema,
    employeeDeductions: amountSchema.default('0'),
    employerContributions: amountSchema.default('0'),
  })).min(1).max(5000),
  idempotencyKey: z.string().min(1).max(255),
});

const PaymentSchema = z.object({
  paymentDate: dateSchema,
  /** The bank or cash account the net pay is paid from. */
  paidFromAccountId: z.string().uuid(),
});

const AccountsSchema = z.object({
  wagesExpenseAccountId: z.string().uuid(),
  employerCostExpenseAccountId: z.string().uuid(),
  netPayAccountId: z.string().uuid(),
  deductionsAccountId: z.string().uuid(),
  contributionsAccountId: z.string().uuid(),
});

type EntityRequest = FastifyRequest<{ Params: { entityId: string } }>;
type RunRequest = FastifyRequest<{ Params: { entityId: string; runId: string } }>;
type Queryable = { query: (text: string, params?: unknown[]) => Promise<{ rows: unknown[] }> };
type AccountRow = { id: string; code: string; account_type: string; is_active: boolean };

async function companyAccounts(pg: Queryable, entityId: string, ids: string[]) {
  const rows = (await pg.query(
    `SELECT a.id, a.code, a.account_type, a.is_active FROM account a JOIN chart_of_accounts c ON c.id = a.chart_of_accounts_id
     WHERE c.legal_entity_id = $1 AND a.id = ANY($2::uuid[])`,
    [entityId, ids]
  )).rows as AccountRow[];
  return new Map(rows.map((r) => [r.id, r]));
}

/** Why these payroll accounts cannot be used, or null. */
async function payrollAccountsProblem(pg: Queryable, entityId: string, accounts: PayrollAccounts): Promise<RefusalBody | null> {
  const found = await companyAccounts(pg, entityId, PAYROLL_ACCOUNTS.map((a) => accounts[a.field]));
  for (const check of PAYROLL_ACCOUNTS) {
    const account = found.get(accounts[check.field]);
    if (!account) return refusal('payroll_account_other', `The ${check.label} account is not an account of this company`, { role: check.role });
    if (!account.is_active) return refusal('payroll_account_inactive', `The ${check.label} account ${account.code} is not active`, { role: check.role, account: account.code });
    if (account.account_type !== check.type) {
      return refusal('payroll_account_type', `The ${check.label} account ${account.code} must be ${check.type === 'EXPENSE' ? 'an expense' : 'a liability'} account`,
        { role: check.role, account: account.code, needed: check.type.toLowerCase() });
    }
  }
  return null;
}

async function readPayrollAccounts(pg: Queryable, entityId: string): Promise<(PayrollAccounts & { updatedBy: string; updatedAt: string }) | null> {
  const row = (await pg.query('SELECT * FROM payroll_accounts WHERE legal_entity_id = $1', [entityId])).rows[0] as Record<string, string> | undefined;
  if (!row) return null;
  return {
    wagesExpenseAccountId: row['wages_expense_account_id']!,
    employerCostExpenseAccountId: row['employer_cost_expense_account_id']!,
    netPayAccountId: row['net_pay_account_id']!,
    deductionsAccountId: row['deductions_account_id']!,
    contributionsAccountId: row['contributions_account_id']!,
    updatedBy: row['updated_by']!,
    updatedAt: new Date(row['updated_at']!).toISOString(),
  };
}

/** The open-or-not period covering a date (posting to a closed one is refused when the journal is written). */
async function periodCovering(pg: Queryable, entityId: string, date: string) {
  return (await pg.query(
    `SELECT p.id FROM period p JOIN fiscal_calendar f ON f.id = p.fiscal_calendar_id
     WHERE f.legal_entity_id = $1 AND p.start_date <= $2::date AND p.end_date >= $2::date
     ORDER BY p.start_date DESC LIMIT 1`,
    [entityId, date]
  )).rows[0] as { id: string } | undefined;
}

const RUN_COLUMNS = `r.id, r.run_number, r.payroll_date::text AS payroll_date, r.status, r.gross_total, r.deduction_total,
  r.net_total, r.employer_cost_total, r.journal_id, j.journal_number, r.paid_date::text AS paid_date,
  r.payment_journal_id, pj.journal_number AS payment_journal_number,
  (SELECT count(*)::int FROM payroll_line l WHERE l.run_id = r.id) AS employee_count`;
const RUN_FROM = `payroll_run r LEFT JOIN journal_header j ON j.id = r.journal_id LEFT JOIN journal_header pj ON pj.id = r.payment_journal_id`;

export async function payrollRoutes(fastify: FastifyInstance) {
  const pg = fastify.pg as unknown as Queryable;

  async function readRun(entityId: string, runId: string) {
    return (await pg.query(`SELECT ${RUN_COLUMNS} FROM ${RUN_FROM} WHERE r.id = $1 AND r.legal_entity_id = $2`, [runId, entityId])).rows[0];
  }

  async function createRun(request: EntityRequest, body: z.infer<typeof RunSchema>) {
    const { entityId } = request.params;
    const { tenantId, userId } = request.tenantContext!;
    const accounts = await readPayrollAccounts(pg, entityId);
    if (!accounts) throw new Refusal(422, { ...refusal('payroll_accounts_missing', 'Set the payroll accounts before running payroll'), missingPayrollAccounts: true });
    if (body.payrollExpenseAccountId && body.payrollExpenseAccountId !== accounts.wagesExpenseAccountId) {
      throw new Refusal(400, refusal('payroll_expense_account_fixed', 'Payroll is debited to the company\'s wages expense account; payrollExpenseAccountId is a different one'));
    }
    if (body.payrollLiabilityAccountId && body.payrollLiabilityAccountId !== accounts.netPayAccountId) {
      throw new Refusal(400, refusal('payroll_net_pay_account_fixed', 'Net pay is credited to the company\'s net pay account; payrollLiabilityAccountId is a different one'));
    }
    if (body.payrollCashAccountId) {
      throw new Refusal(400, refusal('payroll_pay_after_run', 'Pay the net pay after the run, with POST /payroll-runs/:runId/payment'));
    }
    const accountProblem = await payrollAccountsProblem(pg, entityId, accounts);
    if (accountProblem) throw new Refusal(422, { ...accountProblem, error: `${accountProblem.error}: change the payroll accounts`, missingPayrollAccounts: true });

    const period = await periodCovering(pg, entityId, body.payrollDate);
    if (!period) throw new Refusal(422, refusal('period_missing_on', `No fiscal period covers ${body.payrollDate}`, { day: body.payrollDate }));
    if (body.periodId && body.periodId !== period.id) throw new Refusal(400, refusal('period_not_covering', `periodId is not the period covering ${body.payrollDate}`, { day: body.payrollDate }));

    const employeeIds = body.lines.map((l) => l.employeeId);
    if (new Set(employeeIds).size !== employeeIds.length) throw new Refusal(400, refusal('payroll_employee_twice', 'An employee is on the run more than once'));
    const employees = (await pg.query(
      `SELECT id, employee_number, employment_status, contract_start_date::text AS start, contract_end_date::text AS end
       FROM payroll_employee WHERE legal_entity_id = $1 AND id = ANY($2::uuid[])`,
      [entityId, employeeIds]
    )).rows as Array<{ id: string; employee_number: string; employment_status: string; start: string; end: string | null }>;
    const employeeOf = new Map(employees.map((e) => [e.id, e]));
    const amounts = body.lines.map((line) => {
      const employee = employeeOf.get(line.employeeId);
      if (!employee) throw new Refusal(400, refusal('payroll_employee_other', 'An employee on the run is not an employee of this company'));
      if (employee.employment_status !== 'ACTIVE') throw new Refusal(400, refusal('employee_inactive', `Employee ${employee.employee_number} is not active`, { employee: employee.employee_number }));
      if (employee.start > body.payrollDate) throw new Refusal(400, refusal('employee_not_started', `Employee ${employee.employee_number}'s contract starts after ${body.payrollDate}`, { employee: employee.employee_number, day: body.payrollDate }));
      const result = payrollLineAmounts(line);
      if ('problem' in result) throw new Refusal(400, refusal(result.code, `Employee ${employee.employee_number}: ${result.problem}`, { employee: employee.employee_number }));
      return { employeeId: line.employeeId, ...result };
    });
    const totals = payrollTotals(amounts);
    if (!Money.isPositive(totals.gross) && !Money.isPositive(totals.contributions)) {
      throw new Refusal(400, refusal('payroll_run_empty', 'The run pays nothing'));
    }

    await lockIdempotencyKey(fastify.pg, 'payroll-run-number', entityId, body.runNumber);
    const taken = await pg.query('SELECT 1 FROM payroll_run WHERE legal_entity_id = $1 AND run_number = $2', [entityId, body.runNumber]);
    if (taken.rows.length > 0) throw new Refusal(409, refusal('payroll_run_number_used', `Payroll run ${body.runNumber} already exists`, { run: body.runNumber }));

    const run = (await pg.query(
      `INSERT INTO payroll_run (
         tenant_id, legal_entity_id, period_id, run_number, payroll_date, status,
         gross_total, deduction_total, net_total, employer_cost_total,
         payroll_expense_account_id, employer_cost_expense_account_id, payroll_liability_account_id,
         deductions_account_id, contributions_account_id, idempotency_key, created_by
       ) VALUES ($1,$2,$3,$4,$5,'POSTED',$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)
       RETURNING id`,
      [
        tenantId, entityId, period.id, body.runNumber, body.payrollDate,
        totals.gross, totals.deductions, totals.net, totals.contributions,
        accounts.wagesExpenseAccountId, accounts.employerCostExpenseAccountId, accounts.netPayAccountId,
        accounts.deductionsAccountId, accounts.contributionsAccountId, body.idempotencyKey, userId,
      ]
    )).rows[0] as { id: string };
    for (const line of amounts) {
      await pg.query(
        `INSERT INTO payroll_line (run_id, employee_id, gross_pay, employee_deductions, employer_contributions, net_pay)
         VALUES ($1,$2,$3,$4,$5,$6)`,
        [run.id, line.employeeId, line.gross, line.deductions, line.contributions, line.net]
      );
    }
    const currency = String(((await pg.query('SELECT base_currency FROM legal_entity WHERE id = $1', [entityId])).rows[0] as { base_currency: string }).base_currency).trim();
    const journal = await createPostedJournal(fastify, request, {
      entityId,
      accountingDate: body.payrollDate,
      transactionCurrency: currency,
      exchangeRate: '1',
      description: `Payroll run ${body.runNumber}`,
      idempotencyKey: `payroll-run-post:${run.id}`,
      source: 'PAYROLL',
      documentReference: { payrollRunId: run.id, runNumber: body.runNumber },
      lines: payrollJournalLines(totals, accounts),
    });
    await pg.query('UPDATE payroll_run SET journal_id = $1 WHERE id = $2', [journal.id, run.id]);
    return readRun(entityId, run.id);
  }

  const refused = (reply: FastifyReply, error: unknown) => {
    if (error instanceof Refusal) return reply.code(error.status).send(error.body);
    throw error;
  };

  fastify.get<{ Params: { entityId: string } }>(
    '/entities/:entityId/payroll-accounts',
    { preHandler: [requireEntityContext, requirePermission('payroll.run.read')] },
    async (request: EntityRequest, reply) => {
      const accounts = await readPayrollAccounts(pg, request.params.entityId);
      if (!accounts) return reply.code(404).send(refusal('payroll_accounts_not_set', 'This entity has no payroll accounts yet'));
      return accounts;
    }
  );

  fastify.put<{ Params: { entityId: string } }>(
    '/entities/:entityId/payroll-accounts',
    { preHandler: [requireEntityContext, requirePermission('payroll.accounts.manage')] },
    async (request: EntityRequest, reply) => {
      const { entityId } = request.params;
      const body = parseRequest(AccountsSchema, request.body);
      const problem = await payrollAccountsProblem(pg, entityId, body);
      if (problem) return reply.code(400).send(problem);
      if (body.netPayAccountId === body.deductionsAccountId || body.netPayAccountId === body.contributionsAccountId) {
        return reply.code(400).send(refusal('payroll_net_pay_shared', 'Net pay needs an account of its own: what is paid to employees and what is owed to the authorities are settled apart'));
      }
      const { tenantId, userId } = request.tenantContext!;
      await pg.query(
        `INSERT INTO payroll_accounts (legal_entity_id, tenant_id, wages_expense_account_id, employer_cost_expense_account_id,
           net_pay_account_id, deductions_account_id, contributions_account_id, updated_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
         ON CONFLICT (legal_entity_id) DO UPDATE SET
           wages_expense_account_id = EXCLUDED.wages_expense_account_id,
           employer_cost_expense_account_id = EXCLUDED.employer_cost_expense_account_id,
           net_pay_account_id = EXCLUDED.net_pay_account_id,
           deductions_account_id = EXCLUDED.deductions_account_id,
           contributions_account_id = EXCLUDED.contributions_account_id,
           updated_by = EXCLUDED.updated_by, updated_at = now()`,
        [entityId, tenantId, body.wagesExpenseAccountId, body.employerCostExpenseAccountId, body.netPayAccountId,
          body.deductionsAccountId, body.contributionsAccountId, userId]
      );
      return readPayrollAccounts(pg, entityId);
    }
  );

  fastify.get<{ Params: { entityId: string } }>(
    '/entities/:entityId/payroll-employees',
    { preHandler: [requireEntityContext, requirePermission('payroll.run.read')] },
    async (request: EntityRequest) => {
      const result = await pg.query(
        `SELECT id, employee_number, first_name, last_name, employment_status,
                contract_start_date::text AS contract_start_date, contract_end_date::text AS contract_end_date, gross_salary
         FROM payroll_employee WHERE legal_entity_id = $1 ORDER BY employee_number`,
        [request.params.entityId]
      );
      return { employees: result.rows };
    }
  );

  fastify.post<{ Params: { entityId: string } }>(
    '/entities/:entityId/payroll-employees',
    { preHandler: [requireEntityContext, requirePermission('payroll.employee.manage')] },
    async (request: EntityRequest, reply) => {
      const { entityId } = request.params;
      const body = parseRequest(EmployeeSchema, request.body);
      // The reply is sent after the transaction: a reply returned inside it would hold the commit.
      const created = await fastify.pg.transaction(async () => {
        await lockIdempotencyKey(fastify.pg, 'payroll-employee', entityId, body.employeeNumber);
        const taken = await pg.query('SELECT 1 FROM payroll_employee WHERE legal_entity_id = $1 AND employee_number = $2', [entityId, body.employeeNumber]);
        if (taken.rows.length > 0) return null;
        const result = await pg.query(
          `INSERT INTO payroll_employee (
             tenant_id, legal_entity_id, employee_number, first_name, last_name,
             employment_status, contract_start_date, contract_end_date, gross_salary,
             social_security_number, bank_account_ref
           ) VALUES ($1,$2,$3,$4,$5,'ACTIVE',$6,$7,$8,$9,$10)
           RETURNING id, employee_number, first_name, last_name, employment_status,
             contract_start_date::text AS contract_start_date, contract_end_date::text AS contract_end_date, gross_salary`,
          [
            request.tenantContext!.tenantId, entityId, body.employeeNumber, body.firstName, body.lastName,
            body.contractStartDate, body.contractEndDate ?? null, Money.toString(Money.round(body.grossSalary)),
            body.socialSecurityNumber ?? null, body.bankAccountRef ?? null,
          ]
        );
        return result.rows[0];
      });
      if (!created) return reply.code(409).send(refusal('employee_number_used', `Employee ${body.employeeNumber} already exists`, { employee: body.employeeNumber }));
      return reply.code(201).send(created);
    }
  );

  fastify.get<{ Params: { entityId: string } }>(
    '/entities/:entityId/payroll-runs',
    { preHandler: [requireEntityContext, requirePermission('payroll.run.read')] },
    async (request: EntityRequest) => {
      const result = await pg.query(
        `SELECT ${RUN_COLUMNS} FROM ${RUN_FROM} WHERE r.legal_entity_id = $1 ORDER BY r.payroll_date DESC, r.run_number DESC`,
        [request.params.entityId]
      );
      return { runs: result.rows };
    }
  );

  fastify.post<{ Params: { entityId: string } }>(
    '/entities/:entityId/payroll-runs',
    { preHandler: [requireEntityContext, requirePermission('payroll.run.create')] },
    async (request: EntityRequest, reply) => {
      const body = parseRequest(RunSchema, request.body);
      const { entityId } = request.params;
      // The same request arriving twice at once: the second waits, then finds the first's run.
      return withIdempotencyLock(fastify.pg, 'payroll_run', entityId, body.idempotencyKey, async () => {
        const existing = (await pg.query(
          'SELECT id FROM payroll_run WHERE legal_entity_id = $1 AND idempotency_key = $2', [entityId, body.idempotencyKey]
        )).rows[0] as { id: string } | undefined;
        if (existing) return reply.code(200).send(await readRun(entityId, existing.id));
        try {
          // The run, its lines and its journal together, or none of them.
          const run = await fastify.pg.transaction(() => createRun(request, body));
          return reply.code(201).send(run);
        } catch (error) {
          return refused(reply, error);
        }
      });
    }
  );

  // Paying the run's net pay: Dr net pay payable, Cr the account paid from. Once
  // per run; asking again with the same date and account returns the payment.
  fastify.post<{ Params: { entityId: string; runId: string } }>(
    '/entities/:entityId/payroll-runs/:runId/payment',
    { preHandler: [requireEntityContext, requirePermission('payroll.run.pay')] },
    async (request: RunRequest, reply) => {
      const { entityId, runId } = request.params;
      const body = parseRequest(PaymentSchema, request.body);
      try {
        const outcome = await fastify.pg.transaction(async () => {
          const run = (await pg.query(
            `SELECT id, run_number, payroll_date::text AS payroll_date, net_total, journal_id, payroll_liability_account_id,
                    paid_date::text AS paid_date, payroll_cash_account_id, payment_journal_id
             FROM payroll_run WHERE id = $1 AND legal_entity_id = $2 FOR UPDATE`,
            [runId, entityId]
          )).rows[0] as {
            id: string; run_number: string; payroll_date: string; net_total: string; journal_id: string | null;
            payroll_liability_account_id: string | null; paid_date: string | null; payroll_cash_account_id: string | null; payment_journal_id: string | null;
          } | undefined;
          if (!run) throw new Refusal(404, refusal('payroll_run_not_found', 'Payroll run not found'));
          if (run.payment_journal_id) {
            if (run.paid_date === body.paymentDate && run.payroll_cash_account_id === body.paidFromAccountId) return { status: 200 };
            throw new Refusal(409, refusal('payroll_run_paid', `Payroll run ${run.run_number} was paid on ${run.paid_date}`, { run: run.run_number, day: run.paid_date ?? '' }));
          }
          if (!run.journal_id || !run.payroll_liability_account_id) {
            throw new Refusal(409, refusal('payroll_run_no_journal', `Payroll run ${run.run_number} has no journal: its net pay is not in the ledger to pay`, { run: run.run_number }));
          }
          if (!Money.isPositive(run.net_total)) throw new Refusal(409, refusal('payroll_run_no_net_pay', `Payroll run ${run.run_number} has no net pay to pay`, { run: run.run_number }));
          if (body.paymentDate < run.payroll_date) throw new Refusal(400, refusal('payroll_payment_before_run', `The net pay cannot be paid before the run, ${run.payroll_date}`, { day: run.payroll_date }));
          const account = (await companyAccounts(pg, entityId, [body.paidFromAccountId])).get(body.paidFromAccountId);
          if (!account) throw new Refusal(400, refusal('paid_from_account_other', 'The account paid from is not an account of this company'));
          if (!account.is_active) throw new Refusal(400, refusal('paid_from_account_inactive', `The account paid from, ${account.code}, is not active`, { account: account.code }));
          if (account.account_type !== 'ASSET') throw new Refusal(400, refusal('paid_from_account_type', `The account paid from, ${account.code}, must be a bank or cash (asset) account`, { account: account.code }));
          if (!(await periodCovering(pg, entityId, body.paymentDate))) throw new Refusal(422, refusal('period_missing_on', `No fiscal period covers ${body.paymentDate}`, { day: body.paymentDate }));

          const currency = String(((await pg.query('SELECT base_currency FROM legal_entity WHERE id = $1', [entityId])).rows[0] as { base_currency: string }).base_currency).trim();
          const amount = Money.toString(run.net_total);
          const journal = await createPostedJournal(fastify, request, {
            entityId,
            accountingDate: body.paymentDate,
            transactionCurrency: currency,
            exchangeRate: '1',
            description: `Net pay of payroll run ${run.run_number}`,
            idempotencyKey: `payroll-run-payment:${run.id}`,
            source: 'PAYROLL_PAYMENT',
            documentReference: { payrollRunId: run.id, runNumber: run.run_number },
            lines: [
              { accountId: run.payroll_liability_account_id, side: 'debit', txn: amount, func: amount },
              { accountId: body.paidFromAccountId, side: 'credit', txn: amount, func: amount },
            ],
          });
          await pg.query(
            'UPDATE payroll_run SET paid_date = $1, payroll_cash_account_id = $2, payment_journal_id = $3, updated_at = now() WHERE id = $4',
            [body.paymentDate, body.paidFromAccountId, journal.id, run.id]
          );
          return { status: 201 };
        });
        return reply.code(outcome.status).send(await readRun(entityId, runId));
      } catch (error) {
        return refused(reply, error);
      }
    }
  );

  fastify.get<{ Params: { entityId: string } }>(
    '/entities/:entityId/payroll-reconciliation',
    { preHandler: [requireEntityContext, requirePermission('payroll.run.read')] },
    async (request: EntityRequest) => {
      const query = parseRequest(z.object({ asOfDate: dateSchema.optional() }), request.query ?? {}, 'query');
      return reconcilePayroll(pg, request.params.entityId, query.asOfDate ?? new Date().toISOString().slice(0, 10));
    }
  );
}
