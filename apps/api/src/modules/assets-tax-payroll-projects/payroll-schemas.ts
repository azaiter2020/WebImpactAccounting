import { z } from 'zod';

/**
 * What the payroll run routes answer, for the published API description and the web's checks of its
 * fixtures. Loose: a field added later passes through rather than being dropped. A line's items come from
 * the JSON stored with it, and lines saved by older versions leave some fields out, so those are optional.
 */
const money = z.string();
const id = z.string();

export const PayDetailOut = z.object({
  elementId: id.nullable(), code: z.string(), name: z.string(), nameAr: z.string().nullable().optional(),
  kind: z.string(), calculation: z.string(), amount: money,
  base: money.nullable().optional(), rate: money.nullable().optional(), overridden: z.boolean().optional(),
  /** A tax table's tax-free allowance. */
  allowance: money.nullable().optional(),
  /** An hourly item's hours. */
  hours: money.nullable().optional(),
}).loose();

export const RunLineOut = z.object({
  employeeId: id, employeeNumber: z.string(), firstName: z.string(), lastName: z.string(), nameAr: z.string().nullable(), jobTitle: z.string().nullable(),
  grossPay: money, employeeDeductions: money, employerContributions: money, netPay: money,
  calculated: z.boolean(), items: z.array(PayDetailOut), overrides: z.record(z.string(), money), hours: z.record(z.string(), money),
  advanceRecoveries: z.array(z.object({ advanceId: id, advanceNumber: z.string(), amount: money }).loose()),
  advanceRecovery: money,
  unpaidLeave: z.array(z.object({ id, startDate: z.string(), endDate: z.string(), days: z.string() }).loose()),
  belowMinimumWage: money.nullable(),
}).loose();

export const RunOut = z.object({
  id, run_number: z.string(), payroll_date: z.string(), status: z.string(),
  gross_total: money, deduction_total: money, net_total: money, employer_cost_total: money, advance_recovery_total: money, net_to_pay: money,
  journal_id: id.nullable(), journal_number: z.string().nullable(), paid_date: z.string().nullable(),
  payment_journal_id: id.nullable(), payment_journal_number: z.string().nullable(),
  created_by: id, submitted_by: id.nullable(), submitted_at: z.string().nullable(), approved_by: id.nullable(), approved_at: z.string().nullable(),
  returned_reason: z.string().nullable(),
  created_by_name: z.string().nullable(), submitted_by_name: z.string().nullable(), approved_by_name: z.string().nullable(),
  employee_count: z.number().int(),
}).loose();

export const RunDetailOut = RunOut.extend({ lines: z.array(RunLineOut) });
export const RunListOut = z.object({ runs: z.array(RunOut) });

export const PayslipOut = z.object({
  company: z.object({ name: z.string(), currency: z.string() }),
  run: z.object({ id, runNumber: z.string(), payrollDate: z.string(), status: z.string() }),
  employee: z.object({
    id, employeeNumber: z.string(), firstName: z.string(), lastName: z.string(), nameAr: z.string().nullable(), jobTitle: z.string().nullable(),
    socialSecurityNumber: z.string().nullable(), bankAccountRef: z.string().nullable(),
  }),
  line: RunLineOut,
  /** Approved leave overlapping the month of the payroll date. */
  leave: z.array(z.object({ leaveType: z.string(), startDate: z.string(), endDate: z.string(), days: z.string() })),
  /** The year's annual leave, when the company set an entitlement. */
  annualLeave: z.object({ year: z.number().int(), entitlement: z.string(), taken: z.string(), left: z.string() }).nullable(),
}).loose();

/** A run row with its timestamps as ISO text (what JSON gives a Date anyway), so it fits RunOut. */
export function runRow<T extends Record<string, unknown> | undefined>(row: T): T {
  if (!row) return row;
  const iso = (v: unknown) => (v instanceof Date ? v.toISOString() : v);
  return { ...row, submitted_at: iso(row['submitted_at']), approved_at: iso(row['approved_at']) };
}

/** A pay item (elementBody). Brackets come from stored JSON: rates and limits as text, or numbers in older rows. */
const loosely = z.union([z.string(), z.number()]);
export const ElementOut = z.object({
  id, code: z.string(), name: z.string(), nameAr: z.string().nullable(), kind: z.string(), calculation: z.string(),
  amount: money, rate: money, ceiling: money.nullable(),
  brackets: z.array(z.object({ upTo: loosely.nullable(), rate: loosely }).loose()),
  preTax: z.boolean(), taxable: z.boolean(), inGrossBase: z.boolean(), roundUpTo: money.nullable(), source: z.string().nullable(),
  appliesToAll: z.boolean(), isActive: z.boolean(), sortOrder: z.number().int(),
}).loose();
export const ElementListOut = z.object({ elements: z.array(ElementOut) });

/** An employee row (EMPLOYEE_COLUMNS). */
export const EmployeeOut = z.object({
  id, employee_number: z.string(), first_name: z.string(), last_name: z.string(), name_ar: z.string().nullable(), job_title: z.string().nullable(),
  employment_status: z.string(), contract_start_date: z.string(), contract_end_date: z.string().nullable(), gross_salary: money.nullable(),
  termination_reason: z.string().nullable(), social_security_number: z.string().nullable(), bank_account_ref: z.string().nullable(),
}).loose();
export const EmployeeListOut = z.object({ employees: z.array(EmployeeOut) });
export const EmployeeDetailOut = EmployeeOut.extend({
  assignments: z.array(z.object({
    elementId: id, code: z.string(), name: z.string(), nameAr: z.string().nullable(), kind: z.string(), calculation: z.string(),
    amount: money.nullable(), rate: money.nullable(), excluded: z.boolean(),
  }).loose()),
  /** The items a run pays this employee with now. */
  items: z.array(z.object({ elementId: id, code: z.string(), name: z.string(), nameAr: z.string().nullable(), kind: z.string() }).loose()),
});
export const AssignmentOut = z.object({ employeeId: id, elementId: id, amount: money.nullable(), rate: money.nullable(), excluded: z.boolean() }).loose();
