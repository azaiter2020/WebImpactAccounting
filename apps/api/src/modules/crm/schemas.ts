/** What the customer relations routes take and answer. */
import { z } from 'zod';
import { RefusalSchema } from '../../utils/refusal.js';
import { decimal } from '../../utils/decimal.js';
import { isoDate } from '../../utils/request-validation.js';

export const CrmRefused = { 400: RefusalSchema, 404: RefusalSchema, 409: RefusalSchema } as const;

export const LEAD_SOURCES = ['WEBSITE', 'REFERRAL', 'CALL', 'EVENT', 'SOCIAL', 'OTHER'] as const;
export const STAGES = ['NEW', 'QUALIFIED', 'PROPOSAL', 'NEGOTIATION', 'WON', 'LOST'] as const;
export const ACTIVITY_KINDS = ['CALL', 'MEETING', 'EMAIL', 'NOTE', 'TASK'] as const;

/** Optional text: empty and missing are both null. */
const text = (max: number) => z.string().trim().max(max).nullable().optional().transform((v) => v || null);
const email = z.union([z.literal(''), z.string().trim().email().max(254)]).nullable().optional().transform((v) => v || null);

export const LeadBody = z.object({
  name: z.string().trim().min(1).max(255),
  contactName: text(200),
  email,
  phone: text(50),
  source: z.enum(LEAD_SOURCES).nullable().optional().transform((v) => v ?? null),
  note: text(2000),
  /** Becoming a customer is a step of its own (convert). */
  status: z.enum(['NEW', 'CONTACTED', 'QUALIFIED', 'LOST']).default('NEW'),
  lostReason: text(500),
  /** Left out: whoever adds it; on a change, the owner stays. */
  ownerId: z.string().uuid().optional(),
});
export const LeadCreate = LeadBody.extend({
  /** Empty: the next number of the company's series. */
  number: z.string().trim().max(50).default(''),
});

/** An existing customer, or the terms of a new one named after the lead. */
export const ConvertBody = z.object({
  customerId: z.string().uuid().optional(),
  code: z.string().trim().max(50).default(''),
  currency: z.string().length(3).toUpperCase().optional(),
  paymentTermDays: z.number().int().min(0).max(3650).default(0),
  accountId: z.string().uuid().optional(),
});

export const OpportunityBody = z.object({
  title: z.string().trim().min(1).max(255),
  currency: z.string().length(3).toUpperCase(),
  expectedValue: decimal('nonnegative').default('0'),
  expectedClose: isoDate.nullable().optional().transform((v) => v ?? null),
  note: text(2000),
  stage: z.enum(STAGES).default('NEW'),
  lostReason: text(500),
  ownerId: z.string().uuid().optional(),
});
export const OpportunityCreate = OpportunityBody.extend({
  number: z.string().trim().max(50).default(''),
  /** One of the two: who might buy. It stays. */
  leadId: z.string().uuid().optional(),
  customerId: z.string().uuid().optional(),
});

export const ActivityBody = z.object({
  kind: z.enum(ACTIVITY_KINDS),
  summary: z.string().trim().min(1).max(200),
  details: text(4000),
  /** The day it happened; for one not done yet, the day it is due. */
  day: isoDate,
  done: z.boolean(),
  /** Who is to do it (or did it). Left out: whoever adds it. */
  assignedTo: z.string().uuid().optional(),
});
export const ActivityCreate = ActivityBody.extend({
  leadId: z.string().uuid().optional(),
  opportunityId: z.string().uuid().optional(),
  customerId: z.string().uuid().optional(),
});
export const ActivityQuery = z.object({
  leadId: z.string().uuid().optional(),
  opportunityId: z.string().uuid().optional(),
  customerId: z.string().uuid().optional(),
});

const id = z.string();
const maybe = z.string().nullable();
export const LeadOut = z.object({
  id, number: z.string(), name: z.string(), contactName: maybe, email: maybe, phone: maybe, source: z.enum(LEAD_SOURCES).nullable(), note: maybe,
  status: z.enum(['NEW', 'CONTACTED', 'QUALIFIED', 'CONVERTED', 'LOST']), lostReason: maybe, ownerId: id, ownerName: z.string(),
  customerId: maybe, customerCode: maybe, createdAt: z.string(), nextFollowUp: maybe,
});
export const LeadListOut = z.object({ leads: z.array(LeadOut) });
export const ConvertedOut = z.object({ id, customerId: id, customerCode: z.string(), customerName: z.string() });

export const OpportunityOut = z.object({
  id, number: z.string(), title: z.string(), leadId: maybe, customerId: maybe, partyCode: z.string(), partyName: z.string(),
  currency: z.string(), expectedValue: z.string(), expectedClose: maybe, note: maybe, stage: z.enum(STAGES), lostReason: maybe,
  ownerId: id, ownerName: z.string(), createdAt: z.string(), closedAt: maybe, nextFollowUp: maybe,
});
export const OpportunityListOut = z.object({ opportunities: z.array(OpportunityOut) });
const QuotationRef = z.object({ id, number: z.string(), date: z.string(), currency: z.string(), total: z.string(), status: z.string() });
export const OpportunityDetailOut = OpportunityOut.extend({ quotations: z.array(QuotationRef) });

export const ActivityOut = z.object({
  id, kind: z.enum(ACTIVITY_KINDS), summary: z.string(), details: maybe, day: z.string(), done: z.boolean(), doneAt: maybe,
  assignedTo: id, assignedName: z.string(), createdBy: id, createdByName: z.string(), createdAt: z.string(),
  /** What it is on: a lead, an opportunity or a customer. */
  subject: z.object({ type: z.enum(['lead', 'opportunity', 'customer']), id, number: z.string(), name: z.string() }),
});
export const ActivityListOut = z.object({ activities: z.array(ActivityOut) });
export const PeopleOut = z.object({ people: z.array(z.object({ id, name: z.string() })) });
