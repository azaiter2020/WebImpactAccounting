import { describe, expect, it, vi } from 'vitest';
import {
  activityForm, activityProblem, activityRequest, convertProblem, convertRequest, dayAfter, dueState, inFilter, leadForm, leadProblem, leadRequest, listActivities, matches, newActivity,
  opportunityForm, opportunityProblem, opportunityRequest, pipeline, saveActivity, saveOpportunity, subjectHref, type Activity, type Lead, type Opportunity,
} from './crm';
import { notificationLink, notificationText } from './notifications';
import { newQuotationForm, quotationRequest } from './quotations';
import { translate, type MessageKey } from './i18n';

const opportunity = (over: Partial<Opportunity> = {}): Opportunity => ({
  id: 'o1', number: 'OP-000001', title: 'Kitchen', leadId: null, customerId: 'c1', partyCode: 'C-1', partyName: 'Cedar', currency: 'USD', expectedValue: '1500.5000',
  expectedClose: null, note: null, stage: 'NEW', lostReason: null, ownerId: 'u1', ownerName: 'Rana', createdAt: '', closedAt: null, nextFollowUp: null, ...over,
});
const answering = (body: unknown) => vi.fn(async () => new Response(JSON.stringify(body), { status: 200 }));

describe('leads', () => {
  it('needs a name, a good email and, when lost, the reason', () => {
    const f = { ...leadForm(null), name: 'Cedar' };
    expect(leadProblem(f, true)).toBeNull();
    expect(leadProblem(f, false)).toBe('number');
    expect(leadProblem({ ...f, name: ' ' }, true)).toBe('name');
    expect(leadProblem({ ...f, email: 'rana@' }, true)).toBe('email');
    expect(leadProblem({ ...f, status: 'LOST' }, true)).toBe('lost');
  });
  it('sends the reason only for a lost one, and the owner only when chosen', () => {
    const f = { ...leadForm({ name: 'Cedar', status: 'LOST', lostReason: 'Price', ownerId: 'u1' } as Lead) };
    expect(leadRequest(f)).toMatchObject({ status: 'LOST', lostReason: 'Price', ownerId: 'u1', source: null });
    expect(leadRequest({ ...f, status: 'NEW' }).lostReason).toBe('');
    expect(leadRequest(leadForm(null))).not.toHaveProperty('ownerId');
  });
  it('becomes the customer chosen, or a new one', () => {
    const f = { customerId: '', code: '', currency: 'USD', paymentTermDays: '30', accountId: '' };
    expect(convertProblem(f, true)).toBeNull();
    expect(convertProblem(f, false)).toBe('code');
    expect(convertProblem({ ...f, paymentTermDays: '-1' }, true)).toBe('days');
    expect(convertRequest(f)).toEqual({ code: '', currency: 'USD', paymentTermDays: 30 });
    expect(convertRequest({ ...f, customerId: 'c1' })).toEqual({ customerId: 'c1' });
  });
});

describe('opportunities', () => {
  it('needs someone, a title and an amount', () => {
    const f = { ...opportunityForm(null, 'USD', 'lead:l1'), title: 'Kitchen' };
    expect(opportunityProblem(f, true)).toBeNull();
    expect(opportunityProblem({ ...f, party: '' }, true)).toBe('party');
    expect(opportunityProblem({ ...f, title: '' }, true)).toBe('title');
    expect(opportunityProblem({ ...f, expectedValue: 'many' }, true)).toBe('value');
    expect(opportunityProblem({ ...f, expectedValue: '-5' }, true)).toBe('value');
    expect(opportunityProblem({ ...f, stage: 'LOST' }, true)).toBe('lost');
  });
  it('keeps the exact value, and sends whom it is for only when it is new', async () => {
    expect(opportunityRequest(opportunityForm(opportunity()))).toMatchObject({ expectedValue: '1500.5', expectedClose: null, stage: 'NEW' });
    const fetcher = answering({});
    await saveOpportunity('t', 'e1', null, { ...opportunityForm(null, 'USD', 'lead:l1'), title: 'K' }, fetcher as unknown as typeof fetch);
    await saveOpportunity('t', 'e1', 'o1', opportunityForm(opportunity()), fetcher as unknown as typeof fetch);
    const [first, second] = fetcher.mock.calls as unknown as Array<[string, { method: string; body: string }]>;
    expect([first![0], first![1].method]).toEqual(['/api/v1/entities/e1/crm/opportunities', 'POST']);
    expect(JSON.parse(first![1].body)).toMatchObject({ leadId: 'l1', number: '' });
    expect([second![0], second![1].method]).toEqual(['/api/v1/entities/e1/crm/opportunities/o1', 'PUT']);
    expect(JSON.parse(second![1].body)).not.toHaveProperty('customerId');
  });
  it('adds up each open stage by currency', () => {
    const rows = pipeline([opportunity(), opportunity({ expectedValue: '0.5000' }), opportunity({ currency: 'LBP', expectedValue: '1000000.0000' }), opportunity({ stage: 'WON' })]);
    expect(rows.map((r) => r.stage)).toEqual(['NEW', 'QUALIFIED', 'PROPOSAL', 'NEGOTIATION']);
    expect(rows[0]).toEqual({ stage: 'NEW', count: 3, values: [{ currency: 'LBP', value: '1000000' }, { currency: 'USD', value: '1501' }] });
  });
  it('is named on its quotation until another customer is chosen', () => {
    const f = { ...newQuotationForm('2026-12-10', 'USD'), partyId: 'c1', opportunity: { id: 'o1', number: 'OP-1', title: 'K', customerId: 'c1' } };
    expect(quotationRequest(f, 'k')).toHaveProperty('opportunityId', 'o1');
    expect(quotationRequest({ ...f, partyId: 'c2' }, 'k')).not.toHaveProperty('opportunityId');
    expect(quotationRequest(f, null)).not.toHaveProperty('opportunityId');
  });
});

describe('activities', () => {
  const today = '2026-12-31';
  it('starts as done today, or planned for tomorrow', () => {
    expect(newActivity(false, today)).toMatchObject({ kind: 'CALL', day: today, done: true });
    expect(newActivity(true, today)).toMatchObject({ kind: 'TASK', day: '2027-01-01', done: false });
    expect(dayAfter('2028-02-28')).toBe('2028-02-29');
  });
  it('needs a few words and a day, and a note is never still to do', () => {
    const f = { ...newActivity(true, today), summary: 'Ring' };
    expect(activityProblem(f, today)).toBeNull();
    expect(activityProblem({ ...f, summary: '' }, today)).toBe('summary');
    expect(activityProblem({ ...f, day: '' }, today)).toBe('day');
    expect(activityProblem({ ...f, kind: 'NOTE' }, today)).toBe('future');
    expect(activityRequest({ ...f, kind: 'NOTE' }).done).toBe(true);
    expect(activityRequest(f)).not.toHaveProperty('assignedTo');
  });
  it('asks for and adds to one subject', async () => {
    const fetcher = answering({ activities: [] });
    await listActivities('t', 'e1', { type: 'lead', id: 'l1' }, fetcher as unknown as typeof fetch);
    await saveActivity('t', 'e1', { subject: { type: 'customer', id: 'c1' } }, { ...newActivity(false, today), summary: 'Call' }, fetcher as unknown as typeof fetch);
    const calls = fetcher.mock.calls as unknown as Array<[string, { body: string }]>;
    expect(calls[0]![0]).toBe('/api/v1/entities/e1/crm/activities?leadId=l1');
    expect(JSON.parse(calls[1]![1].body)).toMatchObject({ customerId: 'c1', done: true });
  });
  it('says when one is due, and reads back as its form', () => {
    expect(dueState({ day: '2026-12-30', done: false }, today)).toBe('overdue');
    expect(dueState({ day: today, done: false }, today)).toBe('today');
    expect(dueState({ day: '2027-01-02', done: false }, today)).toBe('later');
    expect(dueState({ day: '2026-12-30', done: true }, today)).toBe('done');
    expect(activityForm({ kind: 'CALL', summary: 'x', details: null, day: today, done: false, assignedTo: 'u' } as Activity).details).toBe('');
  });
});

describe('lists and links', () => {
  it('filters by what is open, by one status and by words', () => {
    expect(inFilter('open', 'LOST', false)).toBe(false);
    expect(inFilter('', 'LOST', false)).toBe(true);
    expect(inFilter('LOST', 'LOST', false)).toBe(true);
    expect(matches('ced ran', 'Cedar Hotel', null, 'Rana')).toBe(true);
    expect(matches('ced oak', 'Cedar Hotel', null)).toBe(false);
  });
  it('leads a reminder to the record, in the reader\'s language', () => {
    const id = '11111111-1111-4111-a111-111111111111';
    expect(subjectHref({ type: 'customer', id })).toBe(`/ar?activities=${id}`);
    const n = { kind: 'crm_follow_up', title: 'Stored', body: 'Stored', data: { leadId: id, opportunityId: null, customerId: null, summary: 'Ring back', name: 'Cedar', day: '2026-12-31' } };
    expect(notificationLink(n)?.href).toBe(`/crm/leads?id=${id}`);
    expect(notificationLink({ ...n, data: {} })).toBeNull();
    expect(notificationText(n, (k: MessageKey, v) => translate('en', k, v), 'en')).toEqual({ title: 'Follow up: Ring back', body: 'Cedar, due 2026-12-31' });
    expect(notificationText({ ...n, data: {} }, (k: MessageKey, v) => translate('en', k, v), 'en').title).toBe('Stored');
  });
});
