/**
 * What the customer and supplier routes answer. The shapes are loose (extra fields pass through), so they document
 * and check the fields the screens rely on without changing the JSON.
 */
import { z } from 'zod';
import { RefusalSchema } from '../../utils/refusal.js';

const id = z.string();
const text = z.string().nullable();

/** The refusals these routes answer with. */
export const PartyRefused = { 400: RefusalSchema, 404: RefusalSchema, 409: RefusalSchema } as const;

const PartyBase = z.object({
  id, code: z.string(), name: z.string(), name_ar: text, tax_id: text, email: text, phone: text, currency: text,
  payment_term_days: z.number().int(), account_id: id.nullable(), is_active: z.boolean(), account_locked: z.boolean(),
}).loose();

export const CustomerOut = PartyBase.extend({
  credit_limit: z.string(), price_list_id: id.nullable(),
  sales_hold: z.boolean(), sales_hold_reason: text, sales_hold_at: text, sales_hold_by_name: text,
}).loose();

export const SupplierOut = PartyBase.extend({
  withholding_tax_rate: z.string(),
  bank_name: text, bank_account_name: text, bank_account_number: text, iban: text, swift_bic: text,
  bank_details_changed_at: text, bank_details_changed_by_name: text,
  payment_hold: z.boolean(), payment_hold_reason: text, payment_hold_at: text, payment_hold_by_name: text,
}).loose();

export const PARTY_OUT = { customer: CustomerOut, supplier: SupplierOut } as const;
export const PARTY_LIST_OUT = {
  customer: z.object({ customers: z.array(CustomerOut) }),
  supplier: z.object({ suppliers: z.array(SupplierOut) }),
} as const;

export const PartyCreatedOut = z.object({ id, code: z.string(), name: z.string(), is_active: z.boolean(), created_at: z.string() }).loose();
export const AssignedOut = z.object({ updated: z.number().int(), codes: z.array(z.string()), remaining: z.number().int() });

export const ContactOut = z.object({
  id, name: z.string(), jobTitle: text, email: text, phone: text, note: text, isPrimary: z.boolean(),
}).loose();
export const ContactListOut = z.object({ contacts: z.array(ContactOut) });

/** A party row with its timestamps as ISO text (the same JSON a Date gives). */
export function partyRow<T extends Record<string, unknown> | undefined>(row: T): T {
  if (!row) return row;
  const out: Record<string, unknown> = { ...row };
  for (const [k, v] of Object.entries(out)) if (v instanceof Date) out[k] = v.toISOString();
  return out as T;
}
