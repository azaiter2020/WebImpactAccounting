/**
 * What the cash account, cash transfer and bank statement routes answer. The shapes are loose (extra fields pass
 * through), so they document and check the fields the screens rely on without changing the JSON.
 */
import { z } from 'zod';
import { RefusalSchema } from '../../utils/refusal.js';

const id = z.string();
const text = z.string().nullable();
const money = z.string();
const loosely = z.union([z.string(), z.number()]);

/** The refusals these routes answer with. Posting refusals (422) are left undeclared. */
export const CashRefused = { 400: RefusalSchema, 404: RefusalSchema, 409: RefusalSchema } as const;

export const CashAccountListOut = z.object({
  cashAccounts: z.array(z.object({
    id, code: z.string(), name: z.string(), accountType: z.string(), currency: z.string(), glAccountId: id.nullable(),
    bankName: text, iban: text, isActive: z.boolean(),
  }).loose()),
});
/** A cash account as saved (database columns). */
export const CashAccountRowOut = z.object({
  id, code: z.string(), name: z.string(), account_type: z.string(), currency: z.string(), is_active: z.boolean(),
}).loose();
export const CashActivityOut = z.object({
  cashAccount: z.object({ id, code: z.string(), name: z.string(), currency: z.string(), bankName: text }).loose(),
  from: text, to: text, broughtForward: money, totalIn: money, totalOut: money, closing: money, count: z.number().int(),
  entries: z.array(z.object({
    kind: z.string(), id, number: z.string(), date: z.string(), partyName: text, amount: money.nullable(), reference: text,
    paymentMethod: text, journalId: id.nullable(),
  }).loose()),
  more: z.boolean(),
}).loose();

const accountRef = z.object({ id, code: z.string(), name: z.string() }).loose();
const transfer = {
  id, number: z.string(), date: z.string(), amount: money, currency: z.string(), exchangeRate: money.nullable(), reference: text,
  description: text, journalId: id.nullable(), from: accountRef, to: accountRef, createdBy: id, createdByName: text, createdAt: z.string(),
};
export const TransferListOut = z.object({ transfers: z.array(z.object(transfer).loose()) });
export const TransferOut = z.object({
  ...transfer,
  cheques: z.array(z.object({
    receiptId: id, receiptNumber: z.string(), receiptDate: z.string(), chequeNumber: text, bank: text, dueDate: z.string(), amount: money,
    bouncedOn: text, customer: z.object({ id, code: z.string(), name: z.string(), nameAr: text }).loose(),
  }).loose()),
}).loose();
export const TransferSavedOut = z.object({ id, number: z.string(), journalId: id.nullable(), exchangeRate: loosely.nullable() }).loose();

const cashRef = z.object({ id, code: z.string(), name: z.string(), currency: z.string() }).loose();
export const StatementListOut = z.object({
  statements: z.array(z.object({
    id, statementDate: z.string(), openingBalance: money, closingBalance: money, reference: text, lineCount: z.number().int(),
    matchedCount: z.number().int(), cashAccount: cashRef, createdAt: z.string(),
  }).loose()),
});
const movement = z.object({ kind: z.string(), id, number: z.string(), date: z.string(), amount: money, partyName: text.optional(), reference: text.optional() }).loose();
export const StatementOut = z.object({
  id, cashAccount: cashRef, statementDate: z.string(), openingBalance: money, closingBalance: money, reference: text,
  previous: z.object({ id, statementDate: z.string(), reference: text, closingBalance: money }).loose().nullable(),
  openingDiffers: z.boolean(),
  lines: z.array(z.object({
    id, lineNumber: z.number().int(), date: z.string(), description: text, reference: text, amount: money, status: z.string(),
    match: movement.nullable(), suggestion: movement.nullable(),
  }).loose()),
  unmatchedBook: z.array(movement),
  totals: z.object({ unmatchedLines: money, unmatchedBook: money }).loose(),
  ledger: z.object({ accountCode: z.string(), accountName: z.string(), balance: money }).loose().nullable(),
  reconciliation: z.object({ adjustedBank: money, difference: money, reconciled: z.boolean() }).loose().nullable(),
}).loose();
export const StatementSavedOut = z.object({ id }).loose();
export const StatementLinesOut = z.object({
  lines: z.array(z.object({
    date: z.string(), description: text, reference: text, amount: money,
    statement: z.object({ id, statementDate: z.string(), reference: text }).loose(),
  }).loose()),
});
export const LineMatchedOut = z.object({
  id, status: z.string(), match: z.object({ kind: z.string(), id, number: z.string() }).loose().optional(),
}).loose();
export const MatchedSuggestedOut = z.object({ matched: z.number().int(), lines: z.array(z.unknown()) }).loose();
export const LineBookedOut = z.object({ id, number: z.string(), journalId: id.nullable(), exchangeRate: loosely.nullable() }).loose();

export const DepositOut = z.object({ id, number: z.string(), journalId: id.nullable(), amount: money, currency: z.string(), count: z.number().int() }).loose();
export const BankBookingsOut = z.object({
  bookings: z.array(z.object({ description: z.string(), direction: z.string(), accountId: id.nullable(), date: z.string() }).loose()),
});
