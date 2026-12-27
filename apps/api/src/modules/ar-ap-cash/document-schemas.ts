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
  id, invoiceNumber: z.string(), partyId: id, partyName: z.string(), supplierReference: text, invoiceDate: z.string(), dueDate: z.string(),
  currency: z.string(), subtotal: money.nullable(), taxAmount: money.nullable(), total: money.nullable(), paid: money.nullable(),
  open: money.nullable(), status: z.string(), exchangeRate: money.nullable(), exchangeRateId: id.nullable(), totalFunc: money.nullable(), journalId: id.nullable(), taxAccountId: id.nullable(),
  createdBy: id, createdAt: z.string(), lastEditedBy: id.nullable(), lastEditedAt: text, fileCount: z.number().int(),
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
