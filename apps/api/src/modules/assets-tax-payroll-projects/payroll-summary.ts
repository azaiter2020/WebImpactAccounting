import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { Money } from '@impact-erp/domain';
import { requirePermission } from '../../middleware/auth.js';
import { requireEntityContext } from '../../middleware/tenant-context.js';
import { RefusalSchema, refusal } from '../../utils/refusal.js';
import { isoDate } from '../../utils/request-validation.js';
import type { PayDetail } from './payroll-calc.js';
import { SEES_PAY } from '../../services/field-access.js';

/**
 * What each employee was paid over a window of dates, by pay item: the posted
 * payroll runs whose payroll date falls in the window, added up. The figures an
 * employer needs for the year's salary tax and social security statements and for
 * an employee's salary certificate.
 *
 * Only POSTED runs count: a draft or submitted run can still change. A line worked
 * out from pay items is added up item by item; a line typed in as three amounts has
 * no items, and only its totals count (the employee's typedRuns says how many).
 * For each item: the amount; for a percentage or a table also what it was applied to
 * (for a table, the taxable pay left after the tax-free allowance) and, for a table,
 * the allowance; for an item paid by the hour, the hours. Amounts in the company's currency.
 */

type Queryable = { query: (sql: string, params?: unknown[]) => Promise<{ rows: Array<Record<string, unknown>> }> };

export type SummaryLine = {
  employeeId: string; employeeNumber: string; firstName: string; lastName: string; nameAr: string | null; jobTitle: string | null;
  runId: string; grossPay: string; employeeDeductions: string; employerContributions: string; netPay: string;
  calculated: boolean; items: PayDetail[];
};

const ItemTotal = z.object({ amount: z.string(), base: z.string().nullable(), allowance: z.string().nullable(), hours: z.string().nullable() });
const Totals = { grossPay: z.string(), employeeDeductions: z.string(), employerContributions: z.string(), netPay: z.string() };
const SummarySchema = z.object({
  fromDate: z.string(),
  toDate: z.string(),
  currency: z.string(),
  runs: z.array(z.object({ id: z.string().uuid(), runNumber: z.string(), payrollDate: z.string() })),
  /** The items paid in the window, basic salary first, then earnings, deductions and contributions. key: the item id, or BASIC. */
  items: z.array(z.object({
    key: z.string(), elementId: z.string().uuid().nullable(), code: z.string(), name: z.string(), nameAr: z.string().nullable(),
    kind: z.string(), calculation: z.string(),
  })),
  employees: z.array(z.object({
    employeeId: z.string().uuid(), employeeNumber: z.string(), firstName: z.string(), lastName: z.string(), nameAr: z.string().nullable(), jobTitle: z.string().nullable(),
    /** Runs the employee was on, and of those the lines typed in as three amounts (no items). */
    runs: z.number().int(), typedRuns: z.number().int(),
    ...Totals,
    items: z.record(z.string(), ItemTotal),
  })),
  totals: z.object({ ...Totals, items: z.record(z.string(), ItemTotal) }),
});
export type PayrollSummary = z.infer<typeof SummarySchema>;
type ItemSum = z.infer<typeof ItemTotal>;

const KIND_ORDER: Record<string, number> = { BASIC: 0, EARNING: 1, DEDUCTION: 2, CONTRIBUTION: 3 };
const itemKey = (d: PayDetail) => d.elementId ?? 'BASIC';
const plus = (a: string | null, b: string | null | undefined) => (b === null || b === undefined ? a : Money.toString(Money.add(a ?? '0', b)));

function addItem(into: Record<string, ItemSum>, d: PayDetail) {
  const key = itemKey(d);
  const sum = into[key] ?? { amount: '0', base: null, allowance: null, hours: null };
  sum.amount = Money.toString(Money.add(sum.amount, d.amount));
  if (d.calculation === 'PERCENT_OF_BASIC' || d.calculation === 'PERCENT_OF_GROSS' || d.calculation === 'BRACKETS') sum.base = plus(sum.base, d.base);
  if (d.calculation === 'BRACKETS') sum.allowance = plus(sum.allowance, d.allowance ?? null);
  if (d.calculation === 'HOURLY') sum.hours = plus(sum.hours, d.hours ?? '0');
  into[key] = sum;
}

/** Adds up the lines (oldest run first: an item's name is taken from the latest). Pure, for testing. */
export function summarisePayLines(lines: readonly SummaryLine[]): Pick<PayrollSummary, 'items' | 'employees' | 'totals'> {
  const items = new Map<string, PayrollSummary['items'][number]>();
  const people = new Map<string, PayrollSummary['employees'][number]>();
  const totals: PayrollSummary['totals'] = { grossPay: '0', employeeDeductions: '0', employerContributions: '0', netPay: '0', items: {} };
  const money = ['grossPay', 'employeeDeductions', 'employerContributions', 'netPay'] as const;
  for (const l of lines) {
    const p = people.get(l.employeeId) ?? {
      employeeId: l.employeeId, employeeNumber: l.employeeNumber, firstName: l.firstName, lastName: l.lastName, nameAr: l.nameAr, jobTitle: l.jobTitle,
      runs: 0, typedRuns: 0, grossPay: '0', employeeDeductions: '0', employerContributions: '0', netPay: '0', items: {},
    };
    p.runs += 1;
    if (!l.calculated) p.typedRuns += 1;
    for (const m of money) {
      p[m] = Money.toString(Money.add(p[m], l[m]));
      totals[m] = Money.toString(Money.add(totals[m], l[m]));
    }
    if (l.calculated) {
      for (const d of l.items) {
        items.set(itemKey(d), { key: itemKey(d), elementId: d.elementId, code: d.code, name: d.name, nameAr: d.nameAr ?? null, kind: d.kind, calculation: d.calculation });
        addItem(p.items, d);
        addItem(totals.items, d);
      }
    }
    people.set(l.employeeId, p);
  }
  return {
    items: [...items.values()].sort((a, b) => (KIND_ORDER[a.kind] ?? 9) - (KIND_ORDER[b.kind] ?? 9) || a.code.localeCompare(b.code)),
    employees: [...people.values()].sort((a, b) => a.employeeNumber.localeCompare(b.employeeNumber)),
    totals,
  };
}

export async function buildPayrollSummary(pg: Queryable, entityId: string, fromDate: string, toDate: string): Promise<Omit<PayrollSummary, 'currency'>> {
  const runs = (await pg.query(
    `SELECT id, run_number, payroll_date::text AS payroll_date FROM payroll_run
     WHERE legal_entity_id = $1 AND status = 'POSTED' AND payroll_date BETWEEN $2 AND $3 ORDER BY payroll_date, run_number`,
    [entityId, fromDate, toDate]
  )).rows as Array<{ id: string; run_number: string; payroll_date: string }>;
  const lines = (await pg.query(
    `SELECT l.employee_id, e.employee_number, e.first_name, e.last_name, e.name_ar, e.job_title, l.run_id,
            l.gross_pay::text AS gross_pay, l.employee_deductions::text AS employee_deductions,
            l.employer_contributions::text AS employer_contributions, l.net_pay::text AS net_pay, l.details
     FROM payroll_line l JOIN payroll_run r ON r.id = l.run_id JOIN payroll_employee e ON e.id = l.employee_id
     WHERE r.legal_entity_id = $1 AND r.status = 'POSTED' AND r.payroll_date BETWEEN $2 AND $3
     ORDER BY r.payroll_date, r.run_number, e.employee_number`,
    [entityId, fromDate, toDate]
  )).rows as Array<{
    employee_id: string; employee_number: string; first_name: string; last_name: string; name_ar: string | null; job_title: string | null; run_id: string;
    gross_pay: string; employee_deductions: string; employer_contributions: string; net_pay: string;
    details: { calculated?: boolean; items?: PayDetail[] } | null;
  }>;
  return {
    fromDate, toDate,
    runs: runs.map((r) => ({ id: r.id, runNumber: r.run_number, payrollDate: r.payroll_date })),
    ...summarisePayLines(lines.map((l) => ({
      employeeId: l.employee_id, employeeNumber: l.employee_number, firstName: l.first_name, lastName: l.last_name,
      nameAr: l.name_ar ?? null, jobTitle: l.job_title ?? null, runId: l.run_id,
      grossPay: l.gross_pay, employeeDeductions: l.employee_deductions, employerContributions: l.employer_contributions, netPay: l.net_pay,
      calculated: Boolean(l.details?.calculated), items: l.details?.items ?? [],
    }))),
  };
}

export async function payrollSummaryRoutes(app: FastifyInstance) {
  const fastify = app.withTypeProvider<ZodTypeProvider>();
  fastify.get('/entities/:entityId/payroll-summary', {
    schema: {
      params: z.object({ entityId: z.string().uuid() }),
      querystring: z.object({ fromDate: isoDate, toDate: isoDate }),
      response: { 200: SummarySchema, 400: RefusalSchema },
      tags: ['Payroll'],
      security: [{ bearerAuth: [] }],
    },
    preHandler: [requireEntityContext, requirePermission('payroll.run.read'), requirePermission(SEES_PAY)],
  }, async (request, reply) => {
    const { entityId } = request.params;
    const { fromDate, toDate } = request.query;
    if (fromDate > toDate) return reply.code(400).send(refusal('dates_reversed', 'The end date must not be before the start date'));
    const currency = String((await fastify.pg.query('SELECT base_currency FROM legal_entity WHERE id = $1', [entityId])).rows[0].base_currency).trim();
    return reply.send({ ...(await buildPayrollSummary(fastify.pg as unknown as Queryable, entityId, fromDate, toDate)), currency });
  });
}
