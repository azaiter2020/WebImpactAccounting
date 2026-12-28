/**
 * What the expense-claim and employee-advance routes answer. The shapes are loose (extra fields pass through), so they
 * document and check the fields the screens rely on without changing the JSON.
 */
import { z } from 'zod';
import { RefusalSchema } from '../../utils/refusal.js';

/** The refusals these routes answer with. */
export const Refused = { 400: RefusalSchema, 403: RefusalSchema, 404: RefusalSchema, 409: RefusalSchema } as const;

const id = z.string();
const money = z.string();
const when = z.string().nullable();
const person = z.object({ id, name: z.string().nullable() }).nullable();

/** A timestamp as ISO text: the same JSON a Date gives. */
export const iso = (v: unknown) => (v instanceof Date ? v.toISOString() : (v ?? null));

const payment = z.object({ id, number: z.string(), date: z.string(), journalId: id.nullable(), cashAccount: z.string() }).loose().nullable();

export const ClaimOut = z.object({
  id, number: z.string(), employeeId: id, employeeNumber: z.string(), employeeName: z.string(), claimDate: z.string(), description: z.string().nullable(),
  payableAccountId: id, payableAccount: z.string(), total: money, status: z.string(), journalId: id.nullable(), journalNumber: z.string().nullable(),
  payment, paidDate: z.string().nullable(), settlementJournalId: id.nullable(), advanceApplied: money.nullable(),
  advances: z.array(z.object({ id, number: z.string(), amount: money }).loose()),
  createdBy: person, createdAt: when, lastEditedBy: person, editedByIds: z.array(id), submittedBy: person, submittedAt: when, approvedBy: person, approvedAt: when,
  rejectedBy: person, rejectedAt: when, rejectionReason: z.string().nullable(), cancelledBy: person, cancelledAt: when,
  version: z.number().int(), files: z.number().int(),
  lines: z.array(z.object({
    id, lineNumber: z.number().int(), expenseDate: z.string(), accountId: id, account: z.string(), description: z.string().nullable(), amount: money,
    projectId: id.nullable(), project: z.string().nullable(),
  }).loose()),
}).loose();

export const ClaimListOut = z.object({
  claims: z.array(z.object({
    id, number: z.string(), employeeId: id, employeeName: z.string(), claimDate: z.string(), description: z.string().nullable(), total: money,
    status: z.string(), createdBy: id, lastEditedBy: id.nullable(), editedByIds: z.array(id), submittedBy: id.nullable(), files: z.number().int(),
  }).loose()),
});

const option = z.object({ id, code: z.string(), nameEn: z.string(), nameAr: z.string().nullable() }).loose();
export const ClaimChoicesOut = z.object({
  baseCurrency: z.string().nullable(),
  employees: z.array(z.object({ id, number: z.string(), name: z.string(), nameAr: z.string().nullable() }).loose()),
  projects: z.array(z.object({ id, code: z.string().nullable(), name: z.string() }).loose()),
  expenseAccounts: z.array(option), payableAccounts: z.array(option), advanceAccounts: z.array(option),
  cashAccounts: z.array(z.object({ id, code: z.string(), name: z.string() }).loose()),
}).loose();

export const AdvanceOut = z.object({
  id, number: z.string(), employeeId: id, employeeNumber: z.string(), employeeName: z.string(), advanceDate: z.string(), description: z.string().nullable(),
  advanceAccountId: id, advanceAccount: z.string(), amount: money, settled: money, returned: money, open: money, instalment: money.nullable(), status: z.string(),
  payment,
  claims: z.array(z.object({ id, number: z.string(), amount: money }).loose()),
  returns: z.array(z.object({
    id, number: z.string().nullable(), date: z.string().nullable(), amount: money, journalId: id.nullable(), cashAccount: z.string().nullable(), payrollRunId: id.nullable(),
  }).loose()),
  createdBy: person, createdAt: when, lastEditedBy: person, editedByIds: z.array(id), approvedBy: person, approvedAt: when, cancelledBy: person, cancelledAt: when,
  version: z.number().int(),
}).loose();

export const AdvanceListOut = z.object({
  advances: z.array(z.object({
    id, number: z.string(), employeeId: id, employeeName: z.string(), advanceDate: z.string(), description: z.string().nullable(),
    amount: money, settled: money, returned: money, open: money, instalment: money.nullable(), status: z.string(), createdBy: id, lastEditedBy: id.nullable(), editedByIds: z.array(id),
  }).loose()),
});
