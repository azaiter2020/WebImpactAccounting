/**
 * What the credit-loss allowance, employee balance, receivable and payable reconciliation and numbering
 * series routes answer. The shapes are loose (extra fields pass through), so they document and check the
 * fields the screens rely on without changing the JSON.
 */
import { z } from 'zod';
import { RefusalSchema } from '../../utils/refusal.js';

const id = z.string();
const text = z.string().nullable();
const money = z.string();

/** The refusals these routes answer with. Posting refusals (422) are left undeclared. */
export const LedgerRefused = { 400: RefusalSchema, 404: RefusalSchema, 409: RefusalSchema } as const;

const buckets = z.object({ current: money, days1to30: money, days31to60: money, days61to90: money, over90: money }).loose();
const accountRef = z.object({ id, code: z.string(), name: z.string(), nameAr: text }).loose();
export const CreditLossRunOut = z.object({
  id: id.nullable(), asOfDate: z.string(), allowanceAccount: accountRef, expenseAccount: accountRef,
  rates: buckets, open: buckets, allowance: buckets, requiredAllowance: money, previousAllowance: money, adjustment: money,
  note: text, journalId: id.nullable(), journalNumber: text, createdAt: text, createdBy: text,
}).loose();
export const CreditLossRunsOut = z.object({ runs: z.array(CreditLossRunOut) });

export const EmployeeBalancesOut = z.object({
  asOf: text,
  employees: z.array(z.object({
    id, number: z.string(), name: z.string(), nameAr: text, active: z.boolean(), owes: money, owed: money, other: money, net: money, lastDay: text,
  }).loose()),
  totals: z.object({ owes: money, owed: money, net: money }).loose(),
});
export const EmployeeStatementOut = z.object({
  employee: z.object({ id, number: z.string(), name: z.string(), nameAr: text }).loose(),
  from: text, to: text, broughtForward: money,
  lines: z.array(z.object({
    journalId: id, journalNumber: text, date: z.string(), source: z.string(), description: text,
    account: z.object({ code: z.string(), nameEn: z.string(), nameAr: text, type: z.string() }).loose(), debit: money, credit: money, balance: money,
  }).loose()),
  closing: money,
});

const reconciledSide = z.object({
  invoiceCount: z.number().int(), openBalance: money, ledgerBalance: money, difference: money,
  accounts: z.array(z.object({ accountId: id, code: z.string(), name: z.string(), subledger: money, ledger: money, difference: money }).loose()),
  otherEntries: z.array(z.object({
    journalId: id, journalNumber: text, accountingDate: z.string(), source: z.string(), description: text, accountCode: z.string(), amount: money,
  }).loose()),
  otherEntriesTotal: money, unexplained: money,
}).loose();
export const ArApReconciliationOut = z.object({ asOfDate: z.string(), currency: z.string(), ar: reconciledSide, ap: reconciledSide }).loose();

export const SeriesOut = z.object({ type: z.string(), prefix: z.string(), nextNumber: z.number().int(), digits: z.number().int(), next: z.string() }).loose();
export const SeriesListOut = z.object({ series: z.array(SeriesOut) });
