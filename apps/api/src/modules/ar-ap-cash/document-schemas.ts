/**
 * What the customer and supplier invoice and credit-note routes answer. The shapes are loose (extra fields pass
 * through), so they document and check the fields the screens rely on without changing the JSON.
 */
import { z } from 'zod';
import { RefusalSchema } from '../../utils/refusal.js';

const id = z.string();
const text = z.string().nullable();
const money = z.string();

/** The refusals these routes answer with. Posting refusals (422: a missing rate or account) are left undeclared. */
export const DocumentRefused = { 400: RefusalSchema, 403: RefusalSchema, 404: RefusalSchema, 409: RefusalSchema } as const;

const invoice = {
  id, invoiceNumber: z.string(), partyId: id, partyName: z.string(), supplierReference: text, invoiceDate: z.string(), dueDate: z.string(), originalDate: text,
  currency: z.string(), subtotal: money.nullable(), taxAmount: money.nullable(), total: money.nullable(), paid: money.nullable(),
  open: money.nullable(), status: z.string(), exchangeRate: money.nullable(), exchangeRateId: id.nullable(), totalFunc: money.nullable(), journalId: id.nullable(), taxAccountId: id.nullable(),
  createdBy: id, createdAt: z.string(), lastEditedBy: id.nullable(), editedByIds: z.array(id), lastEditedAt: text, fileCount: z.number().int(),
};
export const InvoiceListOut = z.object({ invoices: z.array(z.object(invoice).loose()), nextCursor: id.nullable() });
export const InvoiceDetailOut = z.object({
  ...invoice,
  journalNumber: text, createdByName: text, lastEditedByName: text, postedByName: text, postedAt: text,
  lines: z.array(z.object({
    lineNumber: z.number().int(), description: text, quantity: money.nullable(), unitPrice: money.nullable(), taxAmount: money.nullable(),
    lineTotal: money.nullable(), accountId: id.nullable(),
    account: z.object({ code: z.string(), name: z.string(), nameAr: text }).loose().nullable(),
  }).loose()),
  settlements: z.array(z.object({
    id, number: z.string(), date: z.string(), amount: money.nullable(), settledFunc: money.nullable(), realizedFx: money.nullable(), type: z.string(),
    bouncedOn: text,
  }).loose()),
}).loose();
/** A draft saved: its id, number, status and rate. */
export const InvoiceSavedOut = z.object({ id, invoice_number: z.string(), status: z.string(), exchangeRate: z.union([z.string(), z.number()]).nullable() }).loose();
export const InvoicePostedOut = z.object({ id, status: z.string(), journalId: id.nullable(), exchangeRate: z.union([z.string(), z.number()]).nullable() }).loose();

const credit = {
  id, creditNumber: z.string(), invoiceId: id, invoiceNumber: text, partyId: id, partyName: text, supplierReference: text, creditDate: z.string(),
  reason: text, currency: z.string(), exchangeRate: money.nullable(), subtotal: money, taxAmount: money, total: money, totalFunc: money.nullable(),
  applied: money.nullable(), leftOnAccount: money.nullable(), usedLater: money.nullable(), refunded: money.nullable(), status: z.string(),
  writeOff: z.boolean(), journalId: id.nullable(), createdBy: id, postedBy: id.nullable(), postedAt: text, createdAt: z.string(),
};
export const CreditNoteListOut = z.object({ creditNotes: z.array(z.object(credit).loose()) });
export const CreditNoteDetailOut = z.object({
  ...credit,
  lines: z.array(z.object({
    lineNumber: z.number().int(), description: text, quantity: money.nullable(), unitPrice: money.nullable(), taxAmount: money.nullable(),
    lineTotal: money.nullable(), accountId: id.nullable(),
  }).loose()),
}).loose();
export const CreditSavedOut = z.object({ id, creditNumber: z.string(), status: z.string() }).loose();
export const CreditPostedOut = z.object({ id, status: z.string(), journalId: id.nullable(), applied: money.optional(), leftOnAccount: money.optional() }).loose();

const loosely = z.union([z.string(), z.number()]);

const settlement = z.object({
  id, number: z.string(), partyId: id, partyName: z.string(), date: z.string(), currency: z.string(), amount: money.nullable(),
  unapplied: money.nullable(), paymentMethod: text, reference: text,
  cheque: z.object({ number: z.string(), bank: text, dueDate: text }).loose().nullable(),
  cashAccount: z.object({ id, code: z.string().nullish(), name: z.string().nullish(), bankName: z.string().nullish() }).loose().nullable(),
  exchangeRate: money.nullable(), realizedFx: money.nullable(), journalId: id.nullable(), createdBy: id, createdAt: z.string(),
  allocations: z.array(z.object({ invoiceId: id, invoiceNumber: z.string(), amount: money.nullable(), realizedFx: money.nullable() }).loose()),
  bounce: z.object({ date: z.string(), reason: text, id, number: z.string(), journalId: id.nullable() }).loose().nullable(),
  fileCount: z.number().int(),
}).loose();
export const SettlementOut = settlement;
export const SETTLEMENT_LIST_OUT = {
  ar: z.object({ receipts: z.array(settlement), nextCursor: id.nullable() }),
  ap: z.object({ payments: z.array(settlement), nextCursor: id.nullable() }),
} as const;
/** A receipt or payment recorded (201), or the one an earlier request with the same key recorded. */
export const SettlementSavedOut = z.object({
  id, number: z.string(), status: z.string(), journalId: id.nullable(), exchangeRate: loosely.nullable(), realizedFx: loosely.nullable(),
}).loose();

/** A cheque bounced (customer's) or cancelled (the company's): the cash movement and the invoices reopened. */
export const BounceOut = z.object({
  id, bouncedOn: z.string(), journalId: id.nullable(),
  reopened: z.array(z.object({ invoiceId: id, invoiceNumber: z.string(), amount: money }).loose()),
}).loose();

const refund = {
  id, number: z.string(), date: z.string(), amount: money, currency: z.string(), exchangeRate: money.nullable(), creditFunc: money.nullable(),
  realizedFx: money.nullable(), reference: text, cashAccount: z.string(), sourceType: z.string(), sourceId: id, sourceNumber: text,
};
export const RefundListOut = z.object({
  refunds: z.array(z.object({ ...refund, journalId: id.nullable(), partyId: id, partyName: z.string() }).loose()),
});
export const RefundOut = z.object({
  ...refund, journalNumber: text, party: z.object({ id, code: z.string(), name: z.string(), nameAr: text }).loose(),
  createdByName: text, createdAt: z.string(),
}).loose();
export const RefundSavedOut = z.object({
  id, number: z.string(), refunded: loosely, realizedFx: loosely.nullable(), journalId: id.nullable(),
}).loose();

export const AvailableCreditsOut = z.object({
  credits: z.array(z.object({ type: z.string(), id, number: z.string(), date: z.string(), currency: z.string(), rate: loosely.nullable(), available: loosely }).loose()),
});
export const AppliedOut = z.object({ applied: loosely, realizedFx: loosely.nullable(), journalId: id.nullable() }).loose();
