/**
 * Customer relations (API: /api/v1/entities/:id/crm): leads (who might buy), opportunities (what they
 * might buy, its stage and expected value) and activities: the calls, meetings, emails and notes on a
 * lead, an opportunity or a customer. One not done yet is a follow-up, due on its day.
 */
import { readApiError } from './api-error';
import { amountString, parseAmount } from './amounts';

type Fetch = typeof fetch;

export const LEAD_SOURCES = ['WEBSITE', 'REFERRAL', 'CALL', 'EVENT', 'SOCIAL', 'OTHER'] as const;
export const LEAD_STATUSES = ['NEW', 'CONTACTED', 'QUALIFIED', 'CONVERTED', 'LOST'] as const;
export const STAGES = ['NEW', 'QUALIFIED', 'PROPOSAL', 'NEGOTIATION', 'WON', 'LOST'] as const;
export const ACTIVITY_KINDS = ['CALL', 'MEETING', 'EMAIL', 'NOTE', 'TASK'] as const;
export type LeadSource = (typeof LEAD_SOURCES)[number];
export type LeadStatus = (typeof LEAD_STATUSES)[number];
export type Stage = (typeof STAGES)[number];
export type ActivityKind = (typeof ACTIVITY_KINDS)[number];

export type Lead = {
  id: string; number: string; name: string; contactName: string | null; email: string | null; phone: string | null; source: LeadSource | null; note: string | null;
  status: LeadStatus; lostReason: string | null; ownerId: string; ownerName: string; customerId: string | null; customerCode: string | null; createdAt: string; nextFollowUp: string | null;
};
export type Opportunity = {
  id: string; number: string; title: string; leadId: string | null; customerId: string | null; partyCode: string; partyName: string; currency: string; expectedValue: string;
  expectedClose: string | null; note: string | null; stage: Stage; lostReason: string | null; ownerId: string; ownerName: string; createdAt: string; closedAt: string | null; nextFollowUp: string | null;
};
export type OpportunityQuotation = { id: string; number: string; date: string; currency: string; total: string; status: 'DRAFT' | 'SENT' | 'ACCEPTED' | 'DECLINED' | 'CANCELLED' };
export type OpportunityDetail = Opportunity & { quotations: OpportunityQuotation[] };
export type SubjectType = 'lead' | 'opportunity' | 'customer';
export type Activity = {
  id: string; kind: ActivityKind; summary: string; details: string | null; day: string; done: boolean; doneAt: string | null; assignedTo: string; assignedName: string;
  createdBy: string; createdByName: string; createdAt: string; subject: { type: SubjectType; id: string; number: string; name: string };
};
export type Person = { id: string; name: string };

const root = (entityId: string, rest: string) => `/api/v1/entities/${encodeURIComponent(entityId)}/crm/${rest}`;
const enc = encodeURIComponent;

async function call<T>(fetcher: Fetch, url: string, token: string | null, method: string, body: unknown, fallback: string): Promise<T> {
  const response = await fetcher(url, {
    method, cache: 'no-store',
    headers: { ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  if (!response.ok) throw await readApiError(response, fallback);
  return response.status === 204 ? (undefined as T) : response.json();
}

export const listPeople = async (token: string | null, entityId: string, fetcher: Fetch = fetch) =>
  (await call<{ people: Person[] }>(fetcher, root(entityId, 'people'), token, 'GET', undefined, 'Unable to load the people')).people;

export const listLeads = async (token: string | null, entityId: string, fetcher: Fetch = fetch) =>
  (await call<{ leads: Lead[] }>(fetcher, root(entityId, 'leads'), token, 'GET', undefined, 'Unable to load the leads')).leads;
/** Adds a lead, or changes the one with the id. */
export const saveLead = (token: string | null, entityId: string, id: string | null, form: LeadForm, fetcher: Fetch = fetch): Promise<Lead> => (id
  ? call(fetcher, `${root(entityId, 'leads')}/${enc(id)}`, token, 'PUT', leadRequest(form), 'Unable to save the lead')
  : call(fetcher, root(entityId, 'leads'), token, 'POST', { ...leadRequest(form), number: form.number.trim() }, 'Unable to save the lead'));
export const convertLead = (token: string | null, entityId: string, id: string, form: ConvertForm, fetcher: Fetch = fetch): Promise<{ id: string; customerId: string; customerCode: string; customerName: string }> =>
  call(fetcher, `${root(entityId, 'leads')}/${enc(id)}/convert`, token, 'POST', convertRequest(form), 'Unable to make the lead a customer');

export const listOpportunities = async (token: string | null, entityId: string, fetcher: Fetch = fetch) =>
  (await call<{ opportunities: Opportunity[] }>(fetcher, root(entityId, 'opportunities'), token, 'GET', undefined, 'Unable to load the opportunities')).opportunities;
export const getOpportunity = (token: string | null, entityId: string, id: string, fetcher: Fetch = fetch): Promise<OpportunityDetail> =>
  call(fetcher, `${root(entityId, 'opportunities')}/${enc(id)}`, token, 'GET', undefined, 'Unable to load the opportunity');
export const saveOpportunity = (token: string | null, entityId: string, id: string | null, form: OpportunityForm, fetcher: Fetch = fetch): Promise<Opportunity> => (id
  ? call(fetcher, `${root(entityId, 'opportunities')}/${enc(id)}`, token, 'PUT', opportunityRequest(form), 'Unable to save the opportunity')
  : call(fetcher, root(entityId, 'opportunities'), token, 'POST', { ...opportunityRequest(form), ...partyOf(form.party), number: form.number.trim() }, 'Unable to save the opportunity'));
/** Puts a quotation made before on the opportunity, or takes it off. */
export const linkQuotation = (token: string | null, entityId: string, id: string, quotationId: string, on: boolean, fetcher: Fetch = fetch): Promise<OpportunityDetail> =>
  call(fetcher, `${root(entityId, 'opportunities')}/${enc(id)}/quotations/${enc(quotationId)}`, token, on ? 'PUT' : 'DELETE', undefined, 'Unable to save the opportunity');

export const listActivities = async (token: string | null, entityId: string, subject: { type: SubjectType; id: string }, fetcher: Fetch = fetch) =>
  (await call<{ activities: Activity[] }>(fetcher, `${root(entityId, 'activities')}?${subject.type}Id=${enc(subject.id)}`, token, 'GET', undefined, 'Unable to load the activities')).activities;
export const listFollowUps = async (token: string | null, entityId: string, fetcher: Fetch = fetch) =>
  (await call<{ activities: Activity[] }>(fetcher, root(entityId, 'follow-ups'), token, 'GET', undefined, 'Unable to load the follow-ups')).activities;
/** Adds an activity to the subject, or changes the one with the id (it stays where it is). */
export const saveActivity = (token: string | null, entityId: string, target: { id: string } | { subject: { type: SubjectType; id: string } }, form: ActivityForm, fetcher: Fetch = fetch): Promise<Activity> => ('id' in target
  ? call(fetcher, `${root(entityId, 'activities')}/${enc(target.id)}`, token, 'PUT', activityRequest(form), 'Unable to save the activity')
  : call(fetcher, root(entityId, 'activities'), token, 'POST', { ...activityRequest(form), [`${target.subject.type}Id`]: target.subject.id }, 'Unable to save the activity'));
export const removeActivity = (token: string | null, entityId: string, id: string, fetcher: Fetch = fetch): Promise<void> =>
  call(fetcher, `${root(entityId, 'activities')}/${enc(id)}`, token, 'DELETE', undefined, 'Unable to remove the activity');

// ---------- Forms ----------

export type LeadForm = { number: string; name: string; contactName: string; email: string; phone: string; source: '' | LeadSource; note: string; status: Exclude<LeadStatus, 'CONVERTED'>; lostReason: string; ownerId: string };
export const leadForm = (l: Lead | null): LeadForm => ({
  number: l?.number ?? '', name: l?.name ?? '', contactName: l?.contactName ?? '', email: l?.email ?? '', phone: l?.phone ?? '', source: l?.source ?? '', note: l?.note ?? '',
  status: l && l.status !== 'CONVERTED' ? l.status : 'NEW', lostReason: l?.lostReason ?? '', ownerId: l?.ownerId ?? '',
});
export type LeadProblem = 'number' | 'name' | 'email' | 'lost';
/** What stops the form being sent, or null. `numbered`: an empty number is filled in by the series. */
export function leadProblem(f: LeadForm, numbered: boolean): LeadProblem | null {
  if (!f.number.trim() && !numbered) return 'number';
  if (!f.name.trim()) return 'name';
  if (f.email.trim() && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(f.email.trim())) return 'email';
  return f.status === 'LOST' && !f.lostReason.trim() ? 'lost' : null;
}
export const leadRequest = (f: LeadForm) => ({
  name: f.name.trim(), contactName: f.contactName.trim(), email: f.email.trim(), phone: f.phone.trim(), source: f.source || null, note: f.note.trim(),
  status: f.status, lostReason: f.status === 'LOST' ? f.lostReason.trim() : '', ...(f.ownerId ? { ownerId: f.ownerId } : {}),
});

/** customerId empty: a new customer with the lead's name. */
export type ConvertForm = { customerId: string; code: string; currency: string; paymentTermDays: string; accountId: string };
export type ConvertProblem = 'code' | 'days';
export function convertProblem(f: ConvertForm, numbered: boolean): ConvertProblem | null {
  if (f.customerId) return null;
  if (!f.code.trim() && !numbered) return 'code';
  return /^\d{1,4}$/.test(f.paymentTermDays.trim()) && Number(f.paymentTermDays) <= 3650 ? null : 'days';
}
export const convertRequest = (f: ConvertForm) => (f.customerId ? { customerId: f.customerId } : {
  code: f.code.trim(), paymentTermDays: Number(f.paymentTermDays), ...(f.currency ? { currency: f.currency } : {}), ...(f.accountId ? { accountId: f.accountId } : {}),
});

/** party: 'lead:<id>' or 'customer:<id>'; it is chosen once. */
export type OpportunityForm = { number: string; title: string; party: string; currency: string; expectedValue: string; expectedClose: string; note: string; stage: Stage; lostReason: string; ownerId: string };
export const opportunityForm = (o: Opportunity | null, currency = '', party = ''): OpportunityForm => ({
  number: o?.number ?? '', title: o?.title ?? '', party: o ? (o.customerId ? `customer:${o.customerId}` : `lead:${o.leadId}`) : party, currency: o?.currency ?? currency,
  expectedValue: o ? amountString(parseAmount(o.expectedValue) ?? BigInt(0)) : '', expectedClose: o?.expectedClose ?? '', note: o?.note ?? '', stage: o?.stage ?? 'NEW', lostReason: o?.lostReason ?? '', ownerId: o?.ownerId ?? '',
});
export type OpportunityProblem = 'number' | 'title' | 'party' | 'value' | 'lost';
export function opportunityProblem(f: OpportunityForm, numbered: boolean): OpportunityProblem | null {
  if (!f.party) return 'party';
  if (!f.number.trim() && !numbered) return 'number';
  if (!f.title.trim()) return 'title';
  const value = f.expectedValue.trim() ? parseAmount(f.expectedValue) : BigInt(0);
  if (value === null || value < BigInt(0)) return 'value';
  return f.stage === 'LOST' && !f.lostReason.trim() ? 'lost' : null;
}
export const opportunityRequest = (f: OpportunityForm) => ({
  title: f.title.trim(), currency: f.currency, expectedValue: amountString(parseAmount(f.expectedValue) ?? BigInt(0)), expectedClose: f.expectedClose || null, note: f.note.trim(),
  stage: f.stage, lostReason: f.stage === 'LOST' ? f.lostReason.trim() : '', ...(f.ownerId ? { ownerId: f.ownerId } : {}),
});
const partyOf = (party: string) => { const [type, id] = party.split(':'); return type === 'lead' ? { leadId: id } : { customerId: id }; };

export type ActivityForm = { kind: ActivityKind; summary: string; details: string; day: string; done: boolean; assignedTo: string };
export const activityForm = (a: Activity): ActivityForm => ({ kind: a.kind, summary: a.summary, details: a.details ?? '', day: a.day, done: a.done, assignedTo: a.assignedTo });
/** Something that happened today, or something to do tomorrow. */
export const newActivity = (planned: boolean, today: string): ActivityForm => ({ kind: planned ? 'TASK' : 'CALL', summary: '', details: '', day: planned ? dayAfter(today) : today, done: !planned, assignedTo: '' });
export type ActivityProblem = 'summary' | 'day' | 'future';
export function activityProblem(f: ActivityForm, today: string): ActivityProblem | null {
  if (!f.summary.trim()) return 'summary';
  if (!f.day) return 'day';
  return f.kind === 'NOTE' && f.day > today ? 'future' : null;
}
export const activityRequest = (f: ActivityForm) => ({
  // A note is written, not to be done.
  kind: f.kind, summary: f.summary.trim(), details: f.details.trim(), day: f.day, done: f.done || f.kind === 'NOTE', ...(f.assignedTo ? { assignedTo: f.assignedTo } : {}),
});
export function dayAfter(day: string): string {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10);
}

// ---------- Lists ----------

export const leadOpen = (status: LeadStatus) => status !== 'CONVERTED' && status !== 'LOST';
export const stageOpen = (stage: Stage) => stage !== 'WON' && stage !== 'LOST';
/** 'open' (the usual view), '' for all of them, or one status. */
export const inFilter = (filter: string, value: string, open: boolean) => !filter || (filter === 'open' ? open : filter === value);
export const matches = (query: string, ...texts: Array<string | null>) => {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const text = texts.filter(Boolean).join(' ').toLowerCase();
  return words.every((w) => text.includes(w));
};

/** How many opportunities stand at each open stage, and their expected value in each currency. */
export function pipeline(opportunities: Opportunity[]): Array<{ stage: Stage; count: number; values: Array<{ currency: string; value: string }> }> {
  return STAGES.filter(stageOpen).map((stage) => {
    const here = opportunities.filter((o) => o.stage === stage);
    const sums = new Map<string, bigint>();
    for (const o of here) sums.set(o.currency, (sums.get(o.currency) ?? BigInt(0)) + (parseAmount(o.expectedValue) ?? BigInt(0)));
    return { stage, count: here.length, values: [...sums].sort(([a], [b]) => a.localeCompare(b)).map(([currency, value]) => ({ currency, value: amountString(value) })) };
  });
}

/** When a follow-up is due, from today. */
export const dueState = (a: Pick<Activity, 'day' | 'done'>, today: string): 'done' | 'overdue' | 'today' | 'later' =>
  (a.done ? 'done' : a.day < today ? 'overdue' : a.day === today ? 'today' : 'later');

/** The screen where the subject of an activity is shown with its history. */
export const subjectHref = (s: { type: SubjectType; id: string }) =>
  (s.type === 'customer' ? `/ar?activities=${enc(s.id)}` : `/crm/${s.type === 'lead' ? 'leads' : 'opportunities'}?id=${enc(s.id)}`);
export const quotationForOpportunityHref = (id: string) => `/ar/quotations?opportunity=${enc(id)}`;
