import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { decimal } from '../../utils/decimal.js';
import { Money } from '@impact-erp/domain';
import { requirePermission } from '../../middleware/auth.js';
import { requireEntityContext } from '../../middleware/tenant-context.js';
import { parseRequest, isoDate } from '../../utils/request-validation.js';
import { lockIdempotencyKey, withIdempotencyLock } from '../../services/idempotency.js';
import { Refusal, createPostedJournal } from '../ar-ap-cash/document-posting.js';
import { takeSeriesNumber } from '../ar-ap-cash/document-series.js';
import { checkedRecoveries, netPayByEmployee, payrollRecoveryRoutes, recoveriesByEmployee, recoveryJournalLines, settleRecoveries } from './payroll-advance-recovery.js';
import { refusal, type Refusal as RefusalBody } from '../../utils/refusal.js';
import {
  PAYROLL_ACCOUNTS, payrollJournalLines, payrollLineAmounts, payrollTotals, reconcilePayroll, type PayrollAccounts,
} from './payroll.js';
import { personNameSql } from '../../utils/person-name.js';
import { calculatePay, type EmployeeElement, type PayDetail } from './payroll-calc.js';
import { EMPLOYEE_COLUMNS, employeeItems, payrollSetupRoutes } from './payroll-setup-routes.js';
import { belowMinimumWage, lineBasicPay, payrollSettingsRoutes } from './payroll-settings.js';
import { payrollSummaryRoutes } from './payroll-summary.js';
import {
  AccountsOut, EmployeeListOut, EmployeeOut, PayslipOut, ReconciliationOut, RemittanceOut, RemittancesOut, RunDetailOut, RunListOut, RunOut, remittanceRow, runRow,
} from './payroll-schemas.js';
import { businessToday } from '../../utils/business-day.js';
import type { Queryable } from '../../plugins/queryable.js';
import { SEES_PAY, fieldRefusal } from '../../services/field-access.js';

/**
 * Employees, payroll runs and their journals, paying a run's net pay, paying
 * deductions and contributions over to the authorities, the company's payroll
 * accounts and the payroll reconciliation (see payroll.ts, payroll-calc.ts).
 *
 * A run is prepared as a DRAFT: worked out from each employee's basic salary
 * and pay items (or, as before, typed in as three amounts per employee). While
 * it is a draft its lines can change. Submitted, it waits for someone else to
 * approve it (payroll.run.approve): approving posts its journal. Whoever
 * prepared or submitted a run cannot approve it.
 */

const dateSchema = isoDate;
// Decimal strings kept exact, or JSON numbers as before (gap G-14).
const amountSchema = decimal('nonnegative');

const EmployeeSchema = z.object({
  /** Empty: the next number of the company's employee series. */
  employeeNumber: z.string().trim().max(100).default(''),
  firstName: z.string().trim().min(1).max(100),
  lastName: z.string().trim().min(1).max(100),
  nameAr: z.string().trim().max(200).optional(),
  jobTitle: z.string().trim().max(200).optional(),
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

const ManualLine = z.object({
  employeeId: z.string().uuid(),
  grossPay: amountSchema,
  employeeDeductions: amountSchema.default('0'),
  employerContributions: amountSchema.default('0'),
});

const RunSchema = z.object({
  /** Empty: the next number of the company's payroll run series. */
  runNumber: z.string().trim().max(100).default(''),
  payrollDate: dateSchema,
  /** Optional: the period covering the payroll date, which is the one used. */
  periodId: z.string().uuid().optional(),
  /** Older fields: accepted only as the company's wages expense and net pay accounts, which are always the ones used. */
  payrollExpenseAccountId: z.string().uuid().optional(),
  payrollLiabilityAccountId: z.string().uuid().optional(),
  /** Older field: the net pay is paid with POST .../payroll-runs/:runId/payment. */
  payrollCashAccountId: z.string().uuid().optional(),
  /** Amounts typed in per employee. Leave out to work the run out from the employees' salaries and pay items. */
  lines: z.array(ManualLine).min(1).max(5000).optional(),
  /** With no lines: only these employees (default: everyone employed on the payroll date). */
  employeeIds: z.array(z.string().uuid()).min(1).max(5000).optional(),
  idempotencyKey: z.string().min(1).max(255),
});

const LineChange = z.union([
  z.object({
    overrides: z.array(z.object({ elementId: z.string().uuid(), amount: amountSchema.nullable() })).max(100).default([]),
    /** Hours for the employee's hourly items (overtime); null takes them off. At most the hours in a month. */
    hours: z.array(z.object({
      elementId: z.string().uuid(),
      hours: decimal('nonnegative').refine((v) => !Money.gt(v, 744), { message: 'At most 744 hours in a month' }).nullable(),
    })).max(100).default([]),
  }).strict(),
  ManualLine.omit({ employeeId: true }).strict(),
]);

const PaymentSchema = z.object({
  paymentDate: dateSchema,
  /** The bank or cash account the net pay is paid from. */
  paidFromAccountId: z.string().uuid(),
});

const RemittanceSchema = z.object({
  kind: z.enum(['DEDUCTIONS', 'CONTRIBUTIONS']),
  paymentDate: dateSchema,
  amount: decimal('positive'),
  paidFromAccountId: z.string().uuid(),
  reference: z.string().trim().max(200).optional(),
  idempotencyKey: z.string().min(1).max(255),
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
type LineRequest = FastifyRequest<{ Params: { entityId: string; runId: string; employeeId: string } }>;
type AccountRow = { id: string; code: string; account_type: string; is_active: boolean };

/** What a payroll line keeps of how it was worked out. */
type LineDetails = { calculated: true; items: PayDetail[]; overrides: Record<string, string>; hours?: Record<string, string> } | { manual: true };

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

/** The period covering a date and its state. */
async function periodCovering(pg: Queryable, entityId: string, date: string) {
  return (await pg.query(
    `SELECT p.id, p.state FROM period p JOIN fiscal_calendar f ON f.id = p.fiscal_calendar_id
     WHERE f.legal_entity_id = $1 AND p.start_date <= $2::date AND p.end_date >= $2::date
     ORDER BY p.start_date DESC LIMIT 1`,
    [entityId, date]
  )).rows[0] as { id: string; state: string } | undefined;
}

/** The open period covering a date, or a refusal. */
async function openPeriod(pg: Queryable, entityId: string, date: string) {
  const period = await periodCovering(pg, entityId, date);
  if (!period) throw new Refusal(422, refusal('period_missing_on', `No fiscal period covers ${date}`, { day: date }));
  if (!['OPEN', 'SOFT_CLOSE'].includes(period.state)) {
    throw new Refusal(409, refusal('period_not_open_on', `The period covering ${date} is ${period.state}: nothing can be posted to it`, { day: date, state: period.state }));
  }
  return period;
}

const RUN_COLUMNS = `r.id, r.run_number, r.payroll_date::text AS payroll_date, r.status, r.gross_total, r.deduction_total,
  r.net_total, r.employer_cost_total, r.advance_recovery_total, (r.net_total - r.advance_recovery_total) AS net_to_pay, r.journal_id, j.journal_number, r.paid_date::text AS paid_date,
  r.payment_journal_id, pj.journal_number AS payment_journal_number,
  r.created_by, r.edited_by_all, r.submitted_by, r.submitted_at, r.approved_by, r.approved_at, r.returned_reason,
  ${personNameSql('r.created_by')} AS created_by_name, ${personNameSql('r.submitted_by')} AS submitted_by_name,
  ${personNameSql('r.approved_by')} AS approved_by_name,
  (SELECT count(*)::int FROM payroll_line l WHERE l.run_id = r.id) AS employee_count`;
const RUN_FROM = `payroll_run r LEFT JOIN journal_header j ON j.id = r.journal_id LEFT JOIN journal_header pj ON pj.id = r.payment_journal_id`;

const monthStart = (date: string) => `${date.slice(0, 8)}01`;

export async function payrollRoutes(fastify: FastifyInstance) {
  const pg = fastify.pg as unknown as Queryable;
  await payrollSetupRoutes(fastify);
  await payrollSettingsRoutes(fastify);
  await payrollSummaryRoutes(fastify);

  async function readRun(entityId: string, runId: string) {
    return runRow((await pg.query(`SELECT ${RUN_COLUMNS} FROM ${RUN_FROM} WHERE r.id = $1 AND r.legal_entity_id = $2`, [runId, entityId])).rows[0]);
  }

  async function runLines(runId: string) {
    const recovered = await recoveriesByEmployee(pg, runId);
    // Approved unpaid leave overlapping the run's month (that of its payroll date), for the officer to reflect in pay:
    // nothing is deducted on its own.
    const unpaid = new Map<string, Array<{ id: string; startDate: string; endDate: string; days: string }>>();
    for (const u of (await pg.query(
      `SELECT l.employee_id, lv.id, lv.start_date::text AS start_date, lv.end_date::text AS end_date, lv.days::text AS days
       FROM payroll_line l JOIN payroll_run r ON r.id = l.run_id
       JOIN employee_leave lv ON lv.employee_id = l.employee_id AND lv.status = 'APPROVED' AND lv.leave_type = 'UNPAID'
         AND lv.start_date < (date_trunc('month', r.payroll_date) + interval '1 month')::date AND lv.end_date >= date_trunc('month', r.payroll_date)::date
       WHERE l.run_id = $1 ORDER BY lv.start_date`, [runId]
    )).rows) {
      const list = unpaid.get(u.employee_id) ?? [];
      list.push({ id: u.id, startDate: u.start_date, endDate: u.end_date, days: u.days });
      unpaid.set(u.employee_id, list);
    }
    return (await pg.query(
      `SELECT l.employee_id, e.employee_number, e.first_name, e.last_name, e.name_ar, e.job_title,
              l.gross_pay::text AS gross_pay, l.employee_deductions::text AS employee_deductions,
              l.employer_contributions::text AS employer_contributions, l.net_pay::text AS net_pay, l.details,
              s.minimum_monthly_wage::text AS minimum_wage
       FROM payroll_line l JOIN payroll_employee e ON e.id = l.employee_id JOIN payroll_run r ON r.id = l.run_id
       LEFT JOIN payroll_settings s ON s.legal_entity_id = r.legal_entity_id
       WHERE l.run_id = $1 ORDER BY e.employee_number`,
      [runId]
    )).rows.map((l) => ({
      employeeId: l.employee_id, employeeNumber: l.employee_number, firstName: l.first_name, lastName: l.last_name,
      nameAr: l.name_ar ?? null, jobTitle: l.job_title ?? null,
      grossPay: l.gross_pay, employeeDeductions: l.employee_deductions, employerContributions: l.employer_contributions, netPay: l.net_pay,
      calculated: Boolean(l.details?.calculated),
      items: (l.details?.items ?? []) as PayDetail[],
      overrides: (l.details?.overrides ?? {}) as Record<string, string>,
      hours: (l.details?.hours ?? {}) as Record<string, string>,
      advanceRecoveries: recovered.get(l.employee_id) ?? [],
      advanceRecovery: Money.toString(Money.sum((recovered.get(l.employee_id) ?? []).map((x) => x.amount))),
      unpaidLeave: unpaid.get(l.employee_id) ?? [],
      // The company's minimum monthly wage when this line's basic pay is below it: flagged, not refused.
      belowMinimumWage: belowMinimumWage(
        lineBasicPay({ calculated: Boolean(l.details?.calculated), items: (l.details?.items ?? []) as PayDetail[], grossPay: l.gross_pay }),
        l.minimum_wage ?? null,
      ),
    }));
  }

  /** A run, locked, that must be in one of these states. */
  async function lockRun(entityId: string, runId: string, states: string[]) {
    const run = (await pg.query(
      `SELECT id, run_number, payroll_date::text AS payroll_date, status, created_by, submitted_by, edited_by_all FROM payroll_run
       WHERE id = $1 AND legal_entity_id = $2 FOR UPDATE`, [runId, entityId]
    )).rows[0] as { id: string; run_number: string; payroll_date: string; status: string; created_by: string; submitted_by: string | null; edited_by_all: string[] } | undefined;
    if (!run) throw new Refusal(404, refusal('payroll_run_not_found', 'Payroll run not found'));
    if (!states.includes(run.status)) {
      throw new Refusal(409, refusal('payroll_run_status', `Payroll run ${run.run_number} is ${run.status}`, { run: run.run_number, status: run.status }));
    }
    return run;
  }

  /** A draft run, locked for this person to change: whoever changes what it pays cannot approve it. */
  async function lockToChange(entityId: string, runId: string, userId: string) {
    const run = await lockRun(entityId, runId, ['DRAFT']);
    await pg.query('UPDATE payroll_run SET edited_by_all = array_append(edited_by_all, $2::uuid) WHERE id = $1 AND $2::uuid <> ALL (edited_by_all)', [runId, userId]);
    return run;
  }

  /** The company's employees (all, or these), with what decides whether they are on a run (employedProblem). */
  async function employeesOn(entityId: string, ids?: string[]) {
    const rows = (await pg.query(
      `SELECT id, employee_number, employment_status, contract_start_date::text AS start, contract_end_date::text AS end, gross_salary::text AS salary
       FROM payroll_employee WHERE legal_entity_id = $1 ${ids ? 'AND id = ANY($2::uuid[])' : ''} ORDER BY employee_number`,
      ids ? [entityId, ids] : [entityId]
    )).rows as Array<{ id: string; employee_number: string; employment_status: string; start: string; end: string | null; salary: string }>;
    return rows;
  }

  function employedProblem(e: { employee_number: string; employment_status: string; start: string; end: string | null }, date: string) {
    if (e.start > date) return refusal('employee_not_started', `Employee ${e.employee_number}'s contract starts after ${date}`, { employee: e.employee_number, day: date });
    if (e.end && e.end < monthStart(date)) return refusal('employee_inactive', `Employee ${e.employee_number} is not active`, { employee: e.employee_number });
    if (e.employment_status !== 'ACTIVE' && !e.end) return refusal('employee_inactive', `Employee ${e.employee_number} is not active`, { employee: e.employee_number });
    return null;
  }

  /** One employee's line calculated from their pay items (employeeItems), with the run's typed amounts kept. */
  function calculatedLine(items: EmployeeElement[], employee: { employee_number: string; salary: string }, overrides: Record<string, string>, hours: Record<string, string> = {}) {
    const known = new Set(items.map((i) => i.id));
    const hourly = new Set(items.filter((i) => i.calculation === 'HOURLY').map((i) => i.id));
    const kept = Object.fromEntries(Object.entries(overrides).filter(([id]) => known.has(id)));
    const keptHours = Object.fromEntries(Object.entries(hours).filter(([id]) => hourly.has(id)));
    const result = calculatePay(employee.salary, items, kept, undefined, keptHours);
    if ('problem' in result) throw new Refusal(400, refusal(result.code, `Employee ${employee.employee_number}: ${result.problem}`, { employee: employee.employee_number }));
    return {
      amounts: { gross: result.gross, deductions: result.deductions, contributions: result.contributions, net: result.net },
      details: { calculated: true, items: result.details, overrides: kept, hours: keptHours } satisfies LineDetails,
    };
  }

  type RunLine = { employeeId: string; amounts: { gross: string; deductions: string; contributions: string; net: string }; details: LineDetails };

  /** Saves lines, one per employee, in one statement. */
  async function writeLines(runId: string, lines: RunLine[]) {
    const all = (value: (l: RunLine) => string) => lines.map(value);
    await pg.query(
      `INSERT INTO payroll_line (run_id, employee_id, gross_pay, employee_deductions, employer_contributions, net_pay, details)
       SELECT $1, t.* FROM unnest($2::uuid[], $3::numeric[], $4::numeric[], $5::numeric[], $6::numeric[], $7::jsonb[]) t
       ON CONFLICT (run_id, employee_id) DO UPDATE SET gross_pay = EXCLUDED.gross_pay, employee_deductions = EXCLUDED.employee_deductions,
         employer_contributions = EXCLUDED.employer_contributions, net_pay = EXCLUDED.net_pay, details = EXCLUDED.details`,
      [runId, all((l) => l.employeeId), all((l) => l.amounts.gross), all((l) => l.amounts.deductions), all((l) => l.amounts.contributions),
        all((l) => l.amounts.net), all((l) => JSON.stringify(l.details))]
    );
  }

  /** The run's totals from its lines. */
  async function retotal(runId: string) {
    await pg.query(
      `UPDATE payroll_run r SET gross_total = t.gross, deduction_total = t.deductions, net_total = t.net, employer_cost_total = t.contributions, updated_at = now()
       FROM (SELECT COALESCE(SUM(gross_pay), 0) AS gross, COALESCE(SUM(employee_deductions), 0) AS deductions, COALESCE(SUM(net_pay), 0) AS net,
                    COALESCE(SUM(employer_contributions), 0) AS contributions FROM payroll_line WHERE run_id = $1) t
       WHERE r.id = $1`,
      [runId]
    );
  }

  async function checkedAccounts(entityId: string) {
    const accounts = await readPayrollAccounts(pg, entityId);
    if (!accounts) throw new Refusal(422, { ...refusal('payroll_accounts_missing', 'Set the payroll accounts before running payroll'), missingPayrollAccounts: true });
    const accountProblem = await payrollAccountsProblem(pg, entityId, accounts);
    if (accountProblem) throw new Refusal(422, { ...accountProblem, error: `${accountProblem.error}: change the payroll accounts`, missingPayrollAccounts: true });
    return accounts;
  }

  async function createRun(request: EntityRequest, body: z.infer<typeof RunSchema>) {
    const { entityId } = request.params;
    const { tenantId, userId } = request.tenantContext!;
    const accounts = await checkedAccounts(entityId);
    if (body.payrollExpenseAccountId && body.payrollExpenseAccountId !== accounts.wagesExpenseAccountId) {
      throw new Refusal(400, refusal('payroll_expense_account_fixed', 'Payroll is debited to the company\'s wages expense account; payrollExpenseAccountId is a different one'));
    }
    if (body.payrollLiabilityAccountId && body.payrollLiabilityAccountId !== accounts.netPayAccountId) {
      throw new Refusal(400, refusal('payroll_net_pay_account_fixed', 'Net pay is credited to the company\'s net pay account; payrollLiabilityAccountId is a different one'));
    }
    if (body.payrollCashAccountId) {
      throw new Refusal(400, refusal('payroll_pay_after_run', 'Pay the net pay after the run, with POST /payroll-runs/:runId/payment'));
    }
    const period = await openPeriod(pg, entityId, body.payrollDate);
    if (body.periodId && body.periodId !== period.id) throw new Refusal(400, refusal('period_not_covering', `periodId is not the period covering ${body.payrollDate}`, { day: body.payrollDate }));

    // The lines: typed in, or worked out.
    const lines: RunLine[] = [];
    if (body.lines) {
      const employeeIds = body.lines.map((l) => l.employeeId);
      if (new Set(employeeIds).size !== employeeIds.length) throw new Refusal(400, refusal('payroll_employee_twice', 'An employee is on the run more than once'));
      const employeeOf = new Map((await employeesOn(entityId, employeeIds)).map((e) => [e.id, e]));
      for (const line of body.lines) {
        const employee = employeeOf.get(line.employeeId);
        if (!employee) throw new Refusal(400, refusal('payroll_employee_other', 'An employee on the run is not an employee of this company'));
        const problem = employedProblem(employee, body.payrollDate);
        if (problem) throw new Refusal(400, problem);
        const result = payrollLineAmounts(line);
        if ('problem' in result) throw new Refusal(400, refusal(result.code, `Employee ${employee.employee_number}: ${result.problem}`, { employee: employee.employee_number }));
        lines.push({ employeeId: line.employeeId, amounts: result, details: { manual: true } });
      }
    } else {
      const asked = body.employeeIds ? [...new Set(body.employeeIds)] : undefined;
      const employees = await employeesOn(entityId, asked);
      if (asked && employees.length !== asked.length) throw new Refusal(400, refusal('payroll_employee_other', 'An employee on the run is not an employee of this company'));
      const items = await employeeItems(pg, entityId, employees.map((e) => e.id));
      for (const employee of employees) {
        const problem = employedProblem(employee, body.payrollDate);
        if (problem) {
          if (asked) throw new Refusal(400, problem);
          continue;
        }
        lines.push({ employeeId: employee.id, ...calculatedLine(items.get(employee.id) ?? [], employee, {}) });
      }
      if (lines.length === 0) throw new Refusal(400, refusal('payroll_run_no_employees', `No employee is on the payroll on ${body.payrollDate}`, { day: body.payrollDate }));
    }
    const totals = payrollTotals(lines.map((l) => l.amounts));
    if (!Money.isPositive(totals.gross) && !Money.isPositive(totals.contributions)) {
      throw new Refusal(400, refusal('payroll_run_empty', 'The run pays nothing'));
    }

    const number = body.runNumber || await takeSeriesNumber(fastify.pg as never, entityId, 'PAYROLL_RUN', body.payrollDate) || '';
    if (!number) throw new Refusal(400, refusal('payroll_run_number_needed', 'Give the payroll run a number: the company has no numbering series for payroll runs'));
    await lockIdempotencyKey(fastify.pg, 'payroll-run-number', entityId, number);
    const taken = await pg.query('SELECT 1 FROM payroll_run WHERE legal_entity_id = $1 AND run_number = $2', [entityId, number]);
    if (taken.rows.length > 0) throw new Refusal(409, refusal('payroll_run_number_used', `Payroll run ${number} already exists`, { run: number }));

    const run = (await pg.query(
      `INSERT INTO payroll_run (tenant_id, legal_entity_id, period_id, run_number, payroll_date, status, idempotency_key, created_by)
       VALUES ($1,$2,$3,$4,$5,'DRAFT',$6,$7) RETURNING id`,
      [tenantId, entityId, period.id, number, body.payrollDate, body.idempotencyKey, userId]
    )).rows[0] as { id: string };
    await writeLines(run.id, lines);
    await retotal(run.id);
    return readRun(entityId, run.id);
  }

  /** Approving: the run's journal, posted with the run. */
  async function approveRun(request: RunRequest) {
    const { entityId, runId } = request.params;
    const { userId } = request.tenantContext!;
    const run = await lockRun(entityId, runId, ['SUBMITTED']);
    if (run.created_by === userId || run.submitted_by === userId || run.edited_by_all.includes(userId)) {
      throw new Refusal(403, refusal('payroll_approve_own', 'Segregation of duties: you cannot approve a payroll run you prepared, changed or submitted'));
    }
    const accounts = await checkedAccounts(entityId);
    await openPeriod(pg, entityId, run.payroll_date);
    const totalsRow = (await pg.query(
      'SELECT gross_total::text AS gross, deduction_total::text AS deductions, net_total::text AS net, employer_cost_total::text AS contributions FROM payroll_run WHERE id = $1',
      [runId]
    )).rows[0] as { gross: string; deductions: string; net: string; contributions: string };
    const currency = String(((await pg.query('SELECT base_currency FROM legal_entity WHERE id = $1', [entityId])).rows[0] as { base_currency: string }).base_currency).trim();
    const recoveries = await checkedRecoveries(pg, entityId, run.id, true);
    // Net pay payable: one line per employee, tagged with them, of what is left to pay them.
    const others = payrollJournalLines({ ...totalsRow, net: '0' }, accounts);
    const netPay = (await netPayByEmployee(pg, run.id)).map((e) => ({
      accountId: accounts.netPayAccountId, side: 'credit' as const, txn: e.amount, func: e.amount, employeeId: e.employeeId,
    }));
    const journal = await createPostedJournal(fastify, request, {
      entityId,
      accountingDate: run.payroll_date,
      transactionCurrency: currency,
      exchangeRate: '1',
      description: `Payroll run ${run.run_number}`,
      idempotencyKey: `payroll-run-post:${run.id}`,
      source: 'PAYROLL',
      documentReference: { payrollRunId: run.id, runNumber: run.run_number },
      // Net pay payable takes only what is left to pay; what is recovered goes to the advances.
      lines: [...others.filter((l) => l.side === 'debit'), ...netPay, ...others.filter((l) => l.side === 'credit'), ...recoveryJournalLines(recoveries)],
    });
    await settleRecoveries(pg, request.tenantContext!.tenantId, run.id, userId, recoveries);
    await pg.query(
      `UPDATE payroll_run SET status = 'POSTED', journal_id = $2, approved_by = $3, approved_at = now(), returned_reason = NULL,
         payroll_expense_account_id = $4, employer_cost_expense_account_id = $5, payroll_liability_account_id = $6,
         deductions_account_id = $7, contributions_account_id = $8, updated_at = now()
       WHERE id = $1`,
      [run.id, journal.id, userId, accounts.wagesExpenseAccountId, accounts.employerCostExpenseAccountId, accounts.netPayAccountId,
        accounts.deductionsAccountId, accounts.contributionsAccountId]
    );
  }

  /** Payroll runs, payslips and what is paid over are nothing but pay. */
  const sees = requirePermission(SEES_PAY);

  const refused = (reply: FastifyReply, error: unknown) => {
    if (error instanceof Refusal) return reply.code(error.status).send(error.body);
    throw error;
  };
  /** Runs a change in one transaction and answers with the run, or the refusal. */
  const change = async (reply: FastifyReply, entityId: string, runId: string, work: () => Promise<unknown>, status = 200) => {
    try {
      await fastify.pg.transaction(work);
    } catch (error) {
      return refused(reply, error);
    }
    const run = await readRun(entityId, runId);
    return reply.code(status).send(run ? { ...run, lines: await runLines(runId) } : null);
  };

  fastify.get<{ Params: { entityId: string } }>(
    '/entities/:entityId/payroll-accounts',
    { schema: { response: { 200: AccountsOut } }, preHandler: [requireEntityContext, requirePermission('payroll.run.read')] },
    async (request: EntityRequest, reply) => {
      const accounts = await readPayrollAccounts(pg, request.params.entityId);
      if (!accounts) return reply.code(404).send(refusal('payroll_accounts_not_set', 'This entity has no payroll accounts yet'));
      return accounts;
    }
  );

  fastify.put<{ Params: { entityId: string } }>(
    '/entities/:entityId/payroll-accounts',
    { schema: { body: AccountsSchema, response: { 200: AccountsOut } }, preHandler: [requireEntityContext, requirePermission('payroll.accounts.manage')] },
    async (request: EntityRequest, reply) => {
      const { entityId } = request.params;
      const body = (request.body as z.output<typeof AccountsSchema>);
      const problem = await payrollAccountsProblem(pg, entityId, body);
      if (problem) return reply.code(400).send(problem);
      if (body.netPayAccountId === body.deductionsAccountId || body.netPayAccountId === body.contributionsAccountId) {
        return reply.code(400).send(refusal('payroll_net_pay_shared', 'Net pay needs an account of its own: what is paid to employees and what is owed to the authorities are settled apart'));
      }
      // What is owed to the authorities is paid from the account set at the time, so it must not change while
      // something is owed on it. (Net pay is paid from the account its own run used.)
      const set = await readPayrollAccounts(pg, entityId);
      for (const [kind, field, role, label] of [
        ['DEDUCTIONS', 'deductionsAccountId', 'deductions_payable', 'employee deductions'],
        ['CONTRIBUTIONS', 'contributionsAccountId', 'contributions_payable', 'employer contributions'],
      ] as const) {
        if (!set || set[field] === body[field]) continue;
        const owed = await outstanding(entityId, kind, null);
        if (!Money.isZero(Money.of(owed))) {
          return reply.code(409).send(refusal('payroll_account_in_use', `${owed} of ${label} is still owed on the account set now: pay it over before changing the account`, { role, owed }));
        }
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
    { schema: { response: { 200: EmployeeListOut } }, preHandler: [requireEntityContext, requirePermission('payroll.run.read')] },
    async (request: EntityRequest) => {
      const result = await pg.query(`SELECT ${EMPLOYEE_COLUMNS} FROM payroll_employee WHERE legal_entity_id = $1 ORDER BY employee_number`, [request.params.entityId]);
      return { employees: result.rows };
    }
  );

  fastify.post<{ Params: { entityId: string } }>(
    '/entities/:entityId/payroll-employees',
    { schema: { body: EmployeeSchema, response: { 201: EmployeeOut } }, preHandler: [requireEntityContext, requirePermission('payroll.employee.manage')] },
    async (request: EntityRequest, reply) => {
      const { entityId } = request.params;
      const body = (request.body as z.output<typeof EmployeeSchema>);
      const hidden = (Money.isPositive(body.grossSalary) ? fieldRefusal(request, 'pay') : null)
        ?? (body.socialSecurityNumber || body.bankAccountRef ? fieldRefusal(request, 'personal') : null);
      if (hidden) return reply.code(403).send(hidden);
      // The reply is sent after the transaction: a reply returned inside it would hold the commit.
      const created = await fastify.pg.transaction(async () => {
        const number = body.employeeNumber || await takeSeriesNumber(fastify.pg as never, entityId, 'EMPLOYEE') || '';
        if (!number) return { refused: refusal('employee_number_needed', 'Give the employee a number: the company has no numbering series for employees') };
        await lockIdempotencyKey(fastify.pg, 'payroll-employee', entityId, number);
        const taken = await pg.query('SELECT 1 FROM payroll_employee WHERE legal_entity_id = $1 AND employee_number = $2', [entityId, number]);
        if (taken.rows.length > 0) return { refused: refusal('employee_number_used', `Employee ${number} already exists`, { employee: number }), status: 409 };
        const result = await pg.query(
          `INSERT INTO payroll_employee (
             tenant_id, legal_entity_id, employee_number, first_name, last_name, name_ar, job_title,
             employment_status, contract_start_date, contract_end_date, gross_salary,
             social_security_number, bank_account_ref
           ) VALUES ($1,$2,$3,$4,$5,$6,$7,'ACTIVE',$8,$9,$10,$11,$12)
           RETURNING ${EMPLOYEE_COLUMNS}`,
          [
            request.tenantContext!.tenantId, entityId, number, body.firstName, body.lastName, body.nameAr ?? null, body.jobTitle ?? null,
            body.contractStartDate, body.contractEndDate ?? null, Money.toString(Money.round(body.grossSalary)),
            body.socialSecurityNumber ?? null, body.bankAccountRef ?? null,
          ]
        );
        return { employee: result.rows[0] };
      });
      if ('refused' in created) return reply.code(created.status ?? 400).send(created.refused);
      return reply.code(201).send(created.employee);
    }
  );

  fastify.get<{ Params: { entityId: string } }>(
    '/entities/:entityId/payroll-runs',
    { schema: { response: { 200: RunListOut } }, preHandler: [requireEntityContext, requirePermission('payroll.run.read'), sees] },
    async (request: EntityRequest) => {
      const result = await pg.query(
        `SELECT ${RUN_COLUMNS} FROM ${RUN_FROM} WHERE r.legal_entity_id = $1 ORDER BY r.payroll_date DESC, r.run_number DESC`,
        [request.params.entityId]
      );
      return { runs: result.rows.map(runRow) };
    }
  );

  fastify.post<{ Params: { entityId: string } }>(
    '/entities/:entityId/payroll-runs',
    { schema: { body: RunSchema, response: { 200: RunDetailOut, 201: RunDetailOut } }, preHandler: [requireEntityContext, requirePermission('payroll.run.create'), sees] },
    async (request: EntityRequest, reply) => {
      const body = (request.body as z.output<typeof RunSchema>);
      const { entityId } = request.params;
      // The same request arriving twice at once: the second waits, then finds the first's run.
      return withIdempotencyLock(fastify.pg, 'payroll_run', entityId, body.idempotencyKey, async () => {
        const existing = (await pg.query(
          'SELECT id FROM payroll_run WHERE legal_entity_id = $1 AND idempotency_key = $2', [entityId, body.idempotencyKey]
        )).rows[0] as { id: string } | undefined;
        // The same run as the first answer gave, lines included.
        if (existing) return reply.code(200).send({ ...(await readRun(entityId, existing.id)), lines: await runLines(existing.id) });
        try {
          // The run and its lines together, or neither.
          const run = await fastify.pg.transaction(() => createRun(request, body));
          return reply.code(201).send({ ...run, lines: await runLines(run.id) });
        } catch (error) {
          return refused(reply, error);
        }
      });
    }
  );

  await payrollRecoveryRoutes(fastify, lockToChange,
    (reply, entityId, runId, work) => change(reply, entityId, runId, work));

  fastify.get<{ Params: { entityId: string; runId: string } }>(
    '/entities/:entityId/payroll-runs/:runId',
    { schema: { response: { 200: RunDetailOut } }, preHandler: [requireEntityContext, requirePermission('payroll.run.read'), sees] },
    async (request: RunRequest, reply) => {
      const run = await readRun(request.params.entityId, request.params.runId);
      if (!run) return reply.code(404).send(refusal('payroll_run_not_found', 'Payroll run not found'));
      return { ...run, lines: await runLines(run.id) };
    }
  );

  // Changing one employee's line on a draft: typed amounts for pay items (null puts the worked-out amount back),
  // or, on a typed-in line, the three amounts. An employee not on the run yet is added.
  fastify.put<{ Params: { entityId: string; runId: string; employeeId: string } }>(
    '/entities/:entityId/payroll-runs/:runId/lines/:employeeId',
    { schema: { body: LineChange, response: { 200: RunDetailOut } }, preHandler: [requireEntityContext, requirePermission('payroll.run.create'), sees] },
    async (request: LineRequest, reply) => {
      const { entityId, runId, employeeId } = request.params;
      const body = (request.body as z.output<typeof LineChange>);
      return change(reply, entityId, runId, async () => {
        const run = await lockToChange(entityId, runId, request.tenantContext!.userId);
        const employee = (await employeesOn(entityId, [employeeId]))[0];
        if (!employee) throw new Refusal(404, refusal('payroll_employee_not_found', 'Employee not found'));
        const problem = employedProblem(employee, run.payroll_date);
        if (problem) throw new Refusal(400, problem);
        const current = (await pg.query('SELECT details FROM payroll_line WHERE run_id = $1 AND employee_id = $2', [runId, employeeId])).rows[0];
        if ('overrides' in body) {
          if (current?.details?.manual) throw new Refusal(409, refusal('payroll_line_typed', `Employee ${employee.employee_number}'s line was typed in: change its amounts`, { employee: employee.employee_number }));
          const overrides: Record<string, string> = { ...(current?.details?.overrides ?? {}) };
          for (const o of body.overrides) {
            if (o.amount === null) delete overrides[o.elementId];
            else overrides[o.elementId] = Money.toString(Money.round(o.amount));
          }
          const hours: Record<string, string> = { ...(current?.details?.hours ?? {}) };
          for (const h of body.hours) {
            if (h.hours === null) delete hours[h.elementId];
            else hours[h.elementId] = Money.toString(Money.round(h.hours, 2));
          }
          const line = calculatedLine((await employeeItems(pg, entityId, [employeeId])).get(employeeId) ?? [], employee, overrides, hours);
          const unknown = Object.keys(overrides).filter((id) => !(id in line.details.overrides));
          if (unknown.length) throw new Refusal(400, refusal('payroll_element_not_on_employee', `A pay item typed is not one employee ${employee.employee_number} is paid with`, { employee: employee.employee_number }));
          if (Object.keys(hours).some((id) => !(id in (line.details.hours ?? {})))) {
            throw new Refusal(400, refusal('payroll_element_not_hourly', `Hours were typed for a pay item employee ${employee.employee_number} is not paid by the hour with`, { employee: employee.employee_number }));
          }
          await writeLines(runId, [{ employeeId, ...line }]);
        } else {
          if (current && !current.details?.manual) throw new Refusal(409, refusal('payroll_line_calculated', `Employee ${employee.employee_number}'s line is worked out from pay items: type amounts for the items`, { employee: employee.employee_number }));
          const result = payrollLineAmounts({ employeeId, ...body });
          if ('problem' in result) throw new Refusal(400, refusal(result.code, `Employee ${employee.employee_number}: ${result.problem}`, { employee: employee.employee_number }));
          await writeLines(runId, [{ employeeId, amounts: result, details: { manual: true } }]);
        }
        await retotal(runId);
      });
    }
  );

  fastify.delete<{ Params: { entityId: string; runId: string; employeeId: string } }>(
    '/entities/:entityId/payroll-runs/:runId/lines/:employeeId',
    { schema: { response: { 200: RunDetailOut } }, preHandler: [requireEntityContext, requirePermission('payroll.run.create'), sees] },
    async (request: LineRequest, reply) => {
      const { entityId, runId, employeeId } = request.params;
      return change(reply, entityId, runId, async () => {
        await lockToChange(entityId, runId, request.tenantContext!.userId);
        await pg.query('DELETE FROM payroll_line WHERE run_id = $1 AND employee_id = $2', [runId, employeeId]);
        await pg.query('DELETE FROM payroll_advance_recovery WHERE run_id = $1 AND employee_id = $2', [runId, employeeId]);
        await pg.query(`UPDATE payroll_run SET advance_recovery_total = (SELECT COALESCE(SUM(amount), 0) FROM payroll_advance_recovery WHERE run_id = $1) WHERE id = $1`, [runId]);
        await retotal(runId);
      });
    }
  );

  // Working a draft out again from the employees' salaries and pay items as they are now; typed amounts are kept.
  fastify.post<{ Params: { entityId: string; runId: string } }>(
    '/entities/:entityId/payroll-runs/:runId/recalculate',
    { schema: { response: { 200: RunDetailOut } }, preHandler: [requireEntityContext, requirePermission('payroll.run.create'), sees] },
    async (request: RunRequest, reply) => {
      const { entityId, runId } = request.params;
      return change(reply, entityId, runId, async () => {
        await lockToChange(entityId, runId, request.tenantContext!.userId);
        const lines = (await pg.query('SELECT employee_id, details FROM payroll_line WHERE run_id = $1', [runId])).rows;
        const employees = new Map((await employeesOn(entityId, lines.map((l) => l.employee_id))).map((e) => [e.id, e]));
        const items = await employeeItems(pg, entityId, [...employees.keys()]);
        await writeLines(runId, lines.filter((l) => !l.details?.manual).map((l) => ({
          employeeId: l.employee_id,
          ...calculatedLine(items.get(l.employee_id) ?? [], employees.get(l.employee_id)!, l.details?.overrides ?? {}, l.details?.hours ?? {}),
        })));
        await retotal(runId);
      });
    }
  );

  fastify.post<{ Params: { entityId: string; runId: string } }>(
    '/entities/:entityId/payroll-runs/:runId/submit',
    { schema: { response: { 200: RunDetailOut } }, preHandler: [requireEntityContext, requirePermission('payroll.run.create'), sees] },
    async (request: RunRequest, reply) => {
      const { entityId, runId } = request.params;
      return change(reply, entityId, runId, async () => {
        const run = await lockRun(entityId, runId, ['DRAFT']);
        const totals = (await pg.query('SELECT gross_total, employer_cost_total, (SELECT count(*)::int FROM payroll_line WHERE run_id = $1) AS n FROM payroll_run WHERE id = $1', [runId])).rows[0];
        if (totals.n === 0 || (!Money.isPositive(totals.gross_total) && !Money.isPositive(totals.employer_cost_total))) {
          throw new Refusal(400, refusal('payroll_run_empty', 'The run pays nothing'));
        }
        await checkedRecoveries(pg, entityId, runId);
        await pg.query(`UPDATE payroll_run SET status = 'SUBMITTED', submitted_by = $2, submitted_at = now(), returned_reason = NULL, updated_at = now() WHERE id = $1`,
          [run.id, request.tenantContext!.userId]);
      });
    }
  );

  // Sending a submitted run back to its preparer, with the reason.
  const returnBody = z.object({ reason: z.string().trim().min(1).max(500) });
  fastify.post<{ Params: { entityId: string; runId: string } }>(
    '/entities/:entityId/payroll-runs/:runId/return',
    { schema: { body: returnBody, response: { 200: RunDetailOut } }, preHandler: [requireEntityContext, requirePermission('payroll.run.approve'), sees] },
    async (request: RunRequest, reply) => {
      const { entityId, runId } = request.params;
      const body = (request.body as z.output<typeof returnBody>);
      return change(reply, entityId, runId, async () => {
        await lockRun(entityId, runId, ['SUBMITTED']);
        await pg.query(`UPDATE payroll_run SET status = 'DRAFT', submitted_by = NULL, submitted_at = NULL, returned_reason = $2, updated_at = now() WHERE id = $1`, [runId, body.reason]);
      });
    }
  );

  fastify.post<{ Params: { entityId: string; runId: string } }>(
    '/entities/:entityId/payroll-runs/:runId/approve',
    { schema: { response: { 200: RunDetailOut } }, preHandler: [requireEntityContext, requirePermission('payroll.run.approve'), sees] },
    async (request: RunRequest, reply) => change(reply, request.params.entityId, request.params.runId, () => approveRun(request))
  );

  fastify.delete<{ Params: { entityId: string; runId: string } }>(
    '/entities/:entityId/payroll-runs/:runId',
    { preHandler: [requireEntityContext, requirePermission('payroll.run.create'), sees] },
    async (request: RunRequest, reply) => {
      const { entityId, runId } = request.params;
      try {
        await fastify.pg.transaction(async () => {
          await lockRun(entityId, runId, ['DRAFT']);
          await pg.query('DELETE FROM payroll_run WHERE id = $1', [runId]);
        });
      } catch (error) {
        return refused(reply, error);
      }
      return reply.code(204).send();
    }
  );

  // One employee's payslip for a run.
  fastify.get<{ Params: { entityId: string; runId: string; employeeId: string } }>(
    '/entities/:entityId/payroll-runs/:runId/payslips/:employeeId',
    { schema: { response: { 200: PayslipOut } }, preHandler: [requireEntityContext, requirePermission('payroll.run.read'), sees] },
    async (request: LineRequest, reply) => {
      const { entityId, runId, employeeId } = request.params;
      const run = await readRun(entityId, runId);
      if (!run) return reply.code(404).send(refusal('payroll_run_not_found', 'Payroll run not found'));
      const line = (await runLines(runId)).find((l) => l.employeeId === employeeId);
      if (!line) return reply.code(404).send(refusal('payroll_line_not_found', 'This employee is not on the run'));
      const employee = (await pg.query(`SELECT ${EMPLOYEE_COLUMNS}, annual_leave_days::text AS annual_leave_days FROM payroll_employee WHERE id = $1`, [employeeId])).rows[0];
      const company = (await pg.query('SELECT name, base_currency FROM legal_entity WHERE id = $1', [entityId])).rows[0];
      // Approved leave of every kind overlapping the month of the payroll date, and the year's annual leave
      // when the company set an entitlement: shown on the slip, pay is not worked out from it.
      const leave = (await pg.query(
        `SELECT leave_type, start_date::text AS start_date, end_date::text AS end_date, days::text AS days FROM employee_leave
         WHERE employee_id = $1 AND status = 'APPROVED'
           AND start_date < (date_trunc('month', $2::date) + interval '1 month')::date AND end_date >= date_trunc('month', $2::date)::date
         ORDER BY start_date`, [employeeId, run.payroll_date]
      )).rows.map((l) => ({ leaveType: String(l.leave_type), startDate: String(l.start_date), endDate: String(l.end_date), days: String(l.days) }));
      const year = Number(String(run.payroll_date).slice(0, 4));
      const taken = employee.annual_leave_days === null || employee.annual_leave_days === undefined ? null : String((await pg.query(
        `SELECT COALESCE(SUM(days), 0)::text AS taken FROM employee_leave
         WHERE employee_id = $1 AND status = 'APPROVED' AND leave_type = 'ANNUAL' AND extract(year FROM start_date) = $2::int`, [employeeId, year]
      )).rows[0].taken);
      const entitlement = taken === null ? null : String(employee.annual_leave_days);
      return {
        company: { name: company.name, currency: String(company.base_currency).trim() },
        run: { id: run.id, runNumber: run.run_number, payrollDate: run.payroll_date, status: run.status },
        employee: {
          id: employee.id, employeeNumber: employee.employee_number, firstName: employee.first_name, lastName: employee.last_name,
          nameAr: employee.name_ar ?? null, jobTitle: employee.job_title ?? null, socialSecurityNumber: employee.social_security_number ?? null,
          bankAccountRef: employee.bank_account_ref ?? null,
        },
        line,
        leave,
        annualLeave: entitlement === null || taken === null ? null
          : { year, entitlement, taken, left: (Math.round((Number(entitlement) - Number(taken)) * 100) / 100).toFixed(2) },
      };
    }
  );

  // Paying the run's net pay: Dr net pay payable, Cr the account paid from. Once
  // per run; asking again with the same date and account returns the payment.
  fastify.post<{ Params: { entityId: string; runId: string } }>(
    '/entities/:entityId/payroll-runs/:runId/payment',
    { schema: { body: PaymentSchema, response: { 200: RunOut, 201: RunOut } }, preHandler: [requireEntityContext, requirePermission('payroll.run.pay'), sees] },
    async (request: RunRequest, reply) => {
      const { entityId, runId } = request.params;
      const body = (request.body as z.output<typeof PaymentSchema>);
      try {
        const outcome = await fastify.pg.transaction(async () => {
          const run = (await pg.query(
            `SELECT id, run_number, status, payroll_date::text AS payroll_date, (net_total - advance_recovery_total)::text AS net_total, journal_id, payroll_liability_account_id,
                    paid_date::text AS paid_date, payroll_cash_account_id, payment_journal_id
             FROM payroll_run WHERE id = $1 AND legal_entity_id = $2 FOR UPDATE`,
            [runId, entityId]
          )).rows[0] as {
            id: string; run_number: string; status: string; payroll_date: string; net_total: string; journal_id: string | null;
            payroll_liability_account_id: string | null; paid_date: string | null; payroll_cash_account_id: string | null; payment_journal_id: string | null;
          } | undefined;
          if (!run) throw new Refusal(404, refusal('payroll_run_not_found', 'Payroll run not found'));
          if (run.payment_journal_id) {
            if (run.paid_date === body.paymentDate && run.payroll_cash_account_id === body.paidFromAccountId) return { status: 200 };
            throw new Refusal(409, refusal('payroll_run_paid', `Payroll run ${run.run_number} was paid on ${run.paid_date}`, { run: run.run_number, day: run.paid_date ?? '' }));
          }
          if (run.status !== 'POSTED') throw new Refusal(409, refusal('payroll_run_status', `Payroll run ${run.run_number} is ${run.status}`, { run: run.run_number, status: run.status }));
          if (!run.journal_id || !run.payroll_liability_account_id) {
            throw new Refusal(409, refusal('payroll_run_no_journal', `Payroll run ${run.run_number} has no journal: its net pay is not in the ledger to pay`, { run: run.run_number }));
          }
          if (!Money.isPositive(run.net_total)) throw new Refusal(409, refusal('payroll_run_no_net_pay', `Payroll run ${run.run_number} has no net pay to pay`, { run: run.run_number }));
          if (body.paymentDate < run.payroll_date) throw new Refusal(400, refusal('payroll_payment_before_run', `The net pay cannot be paid before the run, ${run.payroll_date}`, { day: run.payroll_date }));
          await paidFromProblem(entityId, body.paidFromAccountId);
          if (!(await periodCovering(pg, entityId, body.paymentDate))) throw new Refusal(422, refusal('period_missing_on', `No fiscal period covers ${body.paymentDate}`, { day: body.paymentDate }));

          const currency = String(((await pg.query('SELECT base_currency FROM legal_entity WHERE id = $1', [entityId])).rows[0] as { base_currency: string }).base_currency).trim();
          const amount = Money.toString(run.net_total);
          const perEmployee = ((await pg.query(
            'SELECT 1 FROM journal_line WHERE journal_id = $1 AND account_id = $2 AND employee_id IS NOT NULL LIMIT 1', [run.journal_id, run.payroll_liability_account_id]
          )).rows.length > 0);
          const journal = await createPostedJournal(fastify, request, {
            entityId,
            accountingDate: body.paymentDate,
            transactionCurrency: currency,
            exchangeRate: '1',
            description: `Net pay of payroll run ${run.run_number}`,
            idempotencyKey: `payroll-run-payment:${run.id}`,
            source: 'PAYROLL_PAYMENT',
            documentReference: { payrollRunId: run.id, runNumber: run.run_number },
            // A run whose net pay was credited per employee is paid per employee; older runs in one line.
            lines: [
              ...(perEmployee
                ? (await netPayByEmployee(pg, run.id)).map((e) => ({ accountId: run.payroll_liability_account_id!, side: 'debit' as const, txn: e.amount, func: e.amount, employeeId: e.employeeId }))
                : [{ accountId: run.payroll_liability_account_id, side: 'debit' as const, txn: amount, func: amount }]),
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

  async function paidFromProblem(entityId: string, accountId: string) {
    const account = (await companyAccounts(pg, entityId, [accountId])).get(accountId);
    if (!account) throw new Refusal(400, refusal('paid_from_account_other', 'The account paid from is not an account of this company'));
    if (!account.is_active) throw new Refusal(400, refusal('paid_from_account_inactive', `The account paid from, ${account.code}, is not active`, { account: account.code }));
    if (account.account_type !== 'ASSET') throw new Refusal(400, refusal('paid_from_account_type', `The account paid from, ${account.code}, must be a bank or cash (asset) account`, { account: account.code }));
  }

  const REMITTANCE_COLUMNS = `m.id, m.kind, m.payment_date::text AS payment_date, m.amount::text AS amount, m.reference,
    m.liability_account_id, m.paid_from_account_id, m.journal_id, j.journal_number, m.created_by, m.created_at,
    (SELECT code FROM account WHERE id = m.liability_account_id) AS liability_account_code,
    (SELECT name_en FROM account WHERE id = m.liability_account_id) AS liability_account_name,
    (SELECT name_ar FROM account WHERE id = m.liability_account_id) AS liability_account_name_ar,
    (SELECT code FROM account WHERE id = m.paid_from_account_id) AS paid_from_account_code,
    (SELECT name_en FROM account WHERE id = m.paid_from_account_id) AS paid_from_account_name,
    (SELECT name_ar FROM account WHERE id = m.paid_from_account_id) AS paid_from_account_name_ar,
    ${personNameSql('m.created_by')} AS created_by_name`;

  /** What payroll owes the authorities, by kind: posted runs (dated by asOf, when given) less what was paid over. */
  async function outstanding(entityId: string, kind: 'DEDUCTIONS' | 'CONTRIBUTIONS', asOf: string | null) {
    const column = kind === 'DEDUCTIONS' ? 'deduction_total' : 'employer_cost_total';
    const row = (await pg.query(
      `SELECT (COALESCE((SELECT SUM(${column}) FROM payroll_run WHERE legal_entity_id = $1 AND status = 'POSTED' AND journal_id IS NOT NULL AND ($3::date IS NULL OR payroll_date <= $3::date)), 0)
             - COALESCE((SELECT SUM(amount) FROM payroll_remittance WHERE legal_entity_id = $1 AND kind = $2), 0))::text AS owed`,
      [entityId, kind, asOf]
    )).rows[0] as { owed: string };
    return Money.toString(row.owed);
  }

  fastify.get<{ Params: { entityId: string } }>(
    '/entities/:entityId/payroll-remittances',
    { schema: { response: { 200: RemittancesOut } }, preHandler: [requireEntityContext, requirePermission('payroll.run.read'), sees] },
    async (request: EntityRequest) => {
      const { entityId } = request.params;
      const rows = (await pg.query(
        `SELECT ${REMITTANCE_COLUMNS} FROM payroll_remittance m JOIN journal_header j ON j.id = m.journal_id
         WHERE m.legal_entity_id = $1 ORDER BY m.payment_date DESC, m.created_at DESC`, [entityId]
      )).rows;
      return {
        remittances: rows.map(remittanceRow),
        outstanding: { deductions: await outstanding(entityId, 'DEDUCTIONS', null), contributions: await outstanding(entityId, 'CONTRIBUTIONS', null) },
      };
    }
  );

  // Paying deductions or contributions over to the authority: Dr the payable, Cr the account paid from.
  fastify.post<{ Params: { entityId: string } }>(
    '/entities/:entityId/payroll-remittances',
    { schema: { body: RemittanceSchema, response: { 200: RemittanceOut, 201: RemittanceOut } }, preHandler: [requireEntityContext, requirePermission('payroll.remittance.create'), sees] },
    async (request: EntityRequest, reply) => {
      const { entityId } = request.params;
      const body = (request.body as z.output<typeof RemittanceSchema>);
      return withIdempotencyLock(fastify.pg, 'payroll_remittance', entityId, body.idempotencyKey, async () => {
        const read = async (id: string) => remittanceRow((await pg.query(
          `SELECT ${REMITTANCE_COLUMNS} FROM payroll_remittance m JOIN journal_header j ON j.id = m.journal_id WHERE m.id = $1`, [id]
        )).rows[0]);
        const existing = (await pg.query('SELECT id FROM payroll_remittance WHERE legal_entity_id = $1 AND idempotency_key = $2', [entityId, body.idempotencyKey])).rows[0];
        if (existing) return reply.code(200).send(await read(existing.id));
        try {
          const id = await fastify.pg.transaction(async () => {
            const accounts = await checkedAccounts(entityId);
            await lockIdempotencyKey(fastify.pg, 'payroll-remittance-kind', entityId, body.kind);
            const owed = await outstanding(entityId, body.kind, body.paymentDate);
            const amount = Money.toString(Money.round(body.amount));
            if (Money.gt(amount, owed)) {
              throw new Refusal(400, refusal('payroll_remittance_exceeds', `Only ${Money.toString(owed)} of ${body.kind === 'DEDUCTIONS' ? 'deductions' : 'contributions'} is owed on ${body.paymentDate}`,
                { owed: Money.toString(owed), day: body.paymentDate }));
            }
            await paidFromProblem(entityId, body.paidFromAccountId);
            await openPeriod(pg, entityId, body.paymentDate);
            const liability = body.kind === 'DEDUCTIONS' ? accounts.deductionsAccountId : accounts.contributionsAccountId;
            const currency = String(((await pg.query('SELECT base_currency FROM legal_entity WHERE id = $1', [entityId])).rows[0] as { base_currency: string }).base_currency).trim();
            const journal = await createPostedJournal(fastify, request, {
              entityId,
              accountingDate: body.paymentDate,
              transactionCurrency: currency,
              exchangeRate: '1',
              description: `Payroll ${body.kind === 'DEDUCTIONS' ? 'deductions' : 'contributions'} paid over${body.reference ? `: ${body.reference}` : ''}`,
              idempotencyKey: `payroll-remittance:${body.idempotencyKey}`,
              source: 'PAYROLL_REMITTANCE',
              documentReference: { kind: body.kind, reference: body.reference ?? null },
              lines: [
                { accountId: liability, side: 'debit', txn: amount, func: amount },
                { accountId: body.paidFromAccountId, side: 'credit', txn: amount, func: amount },
              ],
            });
            return ((await pg.query(
              `INSERT INTO payroll_remittance (tenant_id, legal_entity_id, kind, payment_date, amount, liability_account_id, paid_from_account_id,
                 reference, journal_id, idempotency_key, created_by)
               VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING id`,
              [request.tenantContext!.tenantId, entityId, body.kind, body.paymentDate, amount, liability, body.paidFromAccountId,
                body.reference ?? null, journal.id, body.idempotencyKey, request.tenantContext!.userId]
            )).rows[0] as { id: string }).id;
          });
          return reply.code(201).send(await read(id));
        } catch (error) {
          return refused(reply, error);
        }
      });
    }
  );

  const payrollReconciliationQuery = z.object({ asOfDate: dateSchema.optional() });
  fastify.get<{ Params: { entityId: string } }>(
    '/entities/:entityId/payroll-reconciliation',
    { schema: { querystring: payrollReconciliationQuery, response: { 200: ReconciliationOut } }, preHandler: [requireEntityContext, requirePermission('payroll.run.read'), sees] },
    async (request: EntityRequest) => {
      const query = parseRequest(payrollReconciliationQuery, request.query ?? {}, 'query');
      return reconcilePayroll(pg, request.params.entityId, query.asOfDate ?? businessToday());
    }
  );
}
