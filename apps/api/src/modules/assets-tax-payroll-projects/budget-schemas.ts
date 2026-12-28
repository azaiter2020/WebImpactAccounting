/**
 * What the budget routes answer. The shapes are loose (extra fields pass through), so they
 * document and check the fields the screens rely on without changing the JSON. Timestamps come from the database as ISO text.
 */
import { z } from 'zod';
import { RefusalSchema } from '../../utils/refusal.js';

const id = z.string();
const text = z.string().nullable();
const amount = z.string();

/** The refusals these routes answer with (403: approving one's own budget; 422: no fiscal year or no lines). */
export const BudgetRefused = { 400: RefusalSchema, 403: RefusalSchema, 404: RefusalSchema, 409: RefusalSchema, 422: RefusalSchema } as const;

const dimensions = {
  departmentId: id.nullable(), departmentCode: text, departmentName: text, departmentNameAr: text,
  costCenterId: id.nullable(), costCenterCode: text, costCenterName: text, costCenterNameAr: text,
};

const headerShape = {
  id, name: z.string(), version: z.string(), status: z.string(),
  fiscalYearId: id.nullable(), fiscalYear: z.number().int(), fiscalYearName: text, startDate: text, endDate: text,
  lineCount: z.number().int(), revenue: amount, expenses: amount,
  createdBy: id, createdAt: z.string(), lastEditedBy: id.nullable(), editedByIds: z.array(id), lastEditedAt: text, approvedBy: id.nullable(), approvedAt: text,
};

export const BudgetListOut = z.object({ budgets: z.array(z.object(headerShape).loose()) });

export const BudgetOut = z.object({
  ...headerShape,
  lines: z.array(z.object({
    id, accountId: id, accountCode: z.string(), accountName: z.string(), accountNameAr: text, accountType: z.string(),
    periodId: id.nullable(), periodNumber: z.number().int().nullable(), periodName: text, amount, ...dimensions,
  }).loose()),
}).loose();

export const BudgetProposalOut = z.object({
  lines: z.array(z.object({ accountId: id, periodId: id.nullable(), amount, departmentId: id.nullable(), costCenterId: id.nullable() }).loose()),
  folded: z.number().int(), skipped: z.number().int(),
});

const budgetRef = z.object({ id, name: z.string(), version: z.string(), status: z.string(), fiscalYearName: text }).loose();
const accountRow = { accountId: id, accountCode: z.string(), accountName: z.string(), accountNameAr: text, accountType: z.string(), ...dimensions };
const totals = z.object({ budget: amount, budgetToDate: amount, actual: amount, variance: amount }).loose();

export const BudgetVsActualOut = z.object({
  budget: budgetRef, asOfDate: text, periodsStarted: z.number().int(), periods: z.number().int(),
  lines: z.array(z.object({
    ...accountRow, budget: amount, budgetToDate: amount, actual: amount, variance: amount, favourable: z.boolean(),
  }).loose()),
  revenue: totals, expenses: totals, result: totals,
}).loose();

const cell = z.object({ budget: amount, actual: amount, variance: amount }).loose();
export const BudgetByPeriodOut = z.object({
  budget: budgetRef,
  periods: z.array(z.object({ id, periodNumber: z.number().int(), name: text, startDate: z.string(), endDate: z.string() }).loose()),
  lines: z.array(z.object({ ...accountRow, periods: z.array(cell) }).loose()),
  revenue: z.array(cell), expenses: z.array(cell), result: z.array(cell),
}).loose();
