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
  /** Net pay was left out: the user has no access to payroll. */
  payHidden: z.boolean(),
});
export const EmployeeStatementOut = z.object({
  employee: z.object({ id, number: z.string(), name: z.string(), nameAr: text }).loose(),
  from: text, to: text, broughtForward: money,
  lines: z.array(z.object({
    journalId: id, journalNumber: text, date: z.string(), source: z.string(), description: text,
    account: z.object({ code: z.string(), nameEn: z.string(), nameAr: text, type: z.string() }).loose(), debit: money, credit: money, balance: money,
  }).loose()),
  closing: money,
  payHidden: z.boolean(),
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

export const SeriesOut = z.object({
  type: z.string(), document: z.boolean(), alwaysOn: z.boolean(), saved: z.boolean(), active: z.boolean(),
  prefix: z.string(), startNumber: z.number().int(), digits: z.number().int(), reset: z.enum(['NEVER', 'YEARLY', 'MONTHLY']), period: z.string(),
  nextNumber: z.number().int(), next: z.string(),
});
export const SeriesListOut = z.object({ series: z.array(SeriesOut), date: z.string(), fiscalYearStart: z.number().int() });

/** Goods receipts an invoice line can name, with the GRNI account matched lines are coded to (database rows as they are). */
export const UnmatchedReceiptsOut = z.object({
  receipts: z.array(z.object({
    id, movement_number: z.string(), movement_date: z.string(), item_code: z.string(), item_name: z.string(),
    quantity: money, unit_cost: text, value: text, order_number: text, order_supplier_id: id.nullable(),
  }).loose()),
  grniAccountId: id.nullable(),
});
export const ReturnsToCreditOut = z.object({
  returns: z.array(z.object({
    id, movement_number: z.string(), movement_date: z.string(), item_code: z.string(), item_name: z.string(),
    quantity: money, value: text, receipt_number: z.string(), invoice_unit_price: text,
  }).loose()),
  grniAccountId: id.nullable(),
  grniAccount: z.object({ id, code: z.string(), nameEn: z.string(), nameAr: text }).loose().nullable(),
});
export const ReturnableReceiptsOut = z.object({
  receipts: z.array(z.object({
    id, movement_number: z.string(), movement_date: z.string(), item_id: id, item_code: z.string(), item_name: z.string(),
    warehouse_id: id.nullable(), unit_cost: text, returnable: money, supplier_name: text, invoice_number: text, invoice_status: text,
  }).loose()),
});
const entry = z.object({ journalId: id, journalNumber: text, accountingDate: z.string(), source: z.string(), description: text, accountCode: z.string(), amount: money }).loose();
export const GrniReconciliationOut = z.object({
  asOfDate: z.string(), currency: z.string(),
  grniAccount: z.object({ id, code: z.string(), name: z.string(), nameAr: text }).loose().nullable(),
  openReceipts: z.array(z.object({
    receiptId: id, movementNumber: z.string(), movementDate: z.string(), itemCode: z.string(), quantity: money, value: money, matchedBy: text,
  }).loose()),
  returnsAwaitingCredit: z.array(z.object({
    returnId: id, movementNumber: z.string(), movementDate: z.string(), itemCode: z.string(), quantity: money, value: money, receiptNumber: z.string(), invoiceNumber: z.string(),
  }).loose()),
  register: money, ledgerBalance: money, difference: money, otherEntries: z.array(entry), otherEntriesTotal: money, unexplained: money,
}).loose();
