/**
 * What the tax transaction and tax summary routes answer: database rows as they are. The shapes are loose
 * (extra fields pass through), so they document and check the fields the screens rely on without changing the JSON.
 */
import { z } from 'zod';
import { RefusalSchema } from '../../utils/refusal.js';

const id = z.string();
const text = z.string().nullable();
const amount = z.union([z.string(), z.number()]);

export const TaxRefused = { 400: RefusalSchema } as const;

/** 201: the transaction recorded; 200: the same request again, answered with the first one's id. */
export const TaxTransactionOut = z.object({
  id, document_type: z.string().optional(), taxable_amount: amount.optional(), tax_amount: amount.optional(), direction: z.string().optional(), status: z.string().optional(),
}).loose();

export const TaxSummaryOut = z.object({
  summary: z.array(z.object({ direction: z.string(), taxable_amount: amount, tax_amount: amount }).loose()),
  byCode: z.array(z.object({
    direction: z.string(), tax_code_id: id, tax_code: z.string(), name_en: z.string(), name_ar: text, rate: amount.nullable(), reporting_box: text,
    recoverability: text, taxable_amount: amount, tax_amount: amount, transactions: z.number().int(),
  }).loose()),
  /** Tax that names no tax code: in the summary, but not by code. */
  withoutCode: z.array(z.object({ direction: z.string(), taxable_amount: amount, tax_amount: amount, transactions: z.number().int() })),
  /** Document lines with neither tax nor a tax code: not in the summary. */
  untaxed: z.array(z.object({ direction: z.string(), net_amount: amount, transactions: z.number().int() })),
});
