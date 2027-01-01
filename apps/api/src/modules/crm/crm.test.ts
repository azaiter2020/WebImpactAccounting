import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { TestData, call, integrationEnabled, login, startApp, type TestTenant } from '../../test/fixtures.js';
import { runFollowUpReminders } from './follow-ups.js';

describe.skipIf(!integrationEnabled)('customer relations', () => {
  let app: FastifyInstance;
  let data: TestData;
  let T: TestTenant;
  let other: TestTenant;
  const token: Record<string, string> = {};
  const id: Record<string, string> = {};
  let customer: string;
  let item: string;

  const at = (path: string, entity = T) => `/entities/${entity.entityId}/${path}`;
  const crm = (method: 'GET' | 'POST' | 'PUT' | 'DELETE', path: string, body?: object, as = 'sales') =>
    call(app, method, at(`crm/${path}`), { token: token[as]!, ...(body ? { body } : {}) });
  const made = async (path: string, body: object) => {
    const res = await crm('POST', path, body);
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    return res.body;
  };
  const lead = (body: object = {}) => made('leads', { name: 'Cedar Hotel', ...body });
  const opportunity = (body: object) => made('opportunities', { title: 'Kitchen', currency: 'USD', expectedValue: '1500.5', ...body });

  beforeAll(async () => {
    app = await startApp();
    data = new TestData();
    T = await data.tenant('crm');
    other = await data.tenant('crm-other');
    for (const [name, role, tenant] of [['admin', 'tenant_admin', T], ['sales', 'sales_officer', T], ['auditor', 'auditor', T], ['clerk', 'ar_clerk', T], ['stranger', 'tenant_admin', other]] as const) {
      const user = await data.user(`crm-${name}`, { tenant, role });
      id[name] = user.id;
      token[name] = (await login(app, user.email)).accessToken;
    }
    const post = async (path: string, body: object) => {
      const res = await call(app, 'POST', at(path), { token: token['admin']!, body });
      expect(res.status, JSON.stringify(res.body)).toBe(201);
      return res.body.id as string;
    };
    customer = await post('customers', { code: 'C-1', name: 'Cedar Foods', currency: 'USD', paymentTermDays: 30 });
    item = await post('items', { code: 'BOX', name: 'Box', baseUomCode: 'EA' });
  });
  afterAll(async () => {
    await app?.close();
    await data?.cleanup();
  });

  it('numbers leads itself, lists and changes them, and keeps the number given', async () => {
    const first = await lead({ contactName: 'Rana', email: 'rana@cedar.example', source: 'REFERRAL' });
    expect(first).toMatchObject({ number: 'L-000001', name: 'Cedar Hotel', status: 'NEW', ownerId: id['sales'], email: 'rana@cedar.example', customerId: null });
    expect((await lead()).number).toBe('L-000002');
    expect((await crm('POST', 'leads', { name: 'X', number: 'L-000001' })).body.code).toBe('lead_number_taken');
    const changed = await crm('PUT', `leads/${first.id}`, { name: 'Cedar Hotels', status: 'CONTACTED', ownerId: id['admin'] });
    expect(changed.body).toMatchObject({ name: 'Cedar Hotels', status: 'CONTACTED', ownerId: id['admin'], email: null, number: 'L-000001' });
    // Left out, the owner stays.
    expect((await crm('PUT', `leads/${first.id}`, { name: 'Cedar Hotels' })).body.ownerId).toBe(id['admin']);
    expect((await crm('GET', 'leads', undefined, 'auditor')).body.leads.map((l: { number: string }) => l.number)).toEqual(['L-000002', 'L-000001']);
  });

  it('needs a reason to lose a lead, and drops it when the lead is opened again', async () => {
    const l = await lead();
    expect((await crm('PUT', `leads/${l.id}`, { name: l.name, status: 'LOST' })).body.code).toBe('crm_lost_reason_needed');
    expect((await crm('PUT', `leads/${l.id}`, { name: l.name, status: 'LOST', lostReason: 'Too dear' })).body).toMatchObject({ status: 'LOST', lostReason: 'Too dear' });
    expect((await crm('PUT', `leads/${l.id}`, { name: l.name, status: 'NEW', lostReason: 'Too dear' })).body).toMatchObject({ status: 'NEW', lostReason: null });
  });

  it('is open to those with the right only, in their own company', async () => {
    const l = await lead();
    expect((await crm('GET', 'leads', undefined, 'clerk')).status).toBe(403);
    expect((await crm('POST', 'leads', { name: 'X' }, 'auditor')).status).toBe(403);
    expect((await crm('GET', 'leads', undefined, 'stranger')).status).toBeGreaterThanOrEqual(403);
    const across = (path: string) => call(app, 'GET', at(path, other), { token: token['stranger']! });
    expect((await across(`crm/leads/${l.id}`)).status).toBe(404);
    expect((await across('crm/leads')).body.leads).toEqual([]);
    // Nobody from another company, and nobody who cannot open the screens, can be put in charge.
    for (const who of ['stranger', 'clerk']) expect((await crm('POST', 'leads', { name: 'X', ownerId: id[who] })).body.code).toBe('crm_person_unknown');
    // Ids of accounts made before the strict format are ids too, as everywhere in the API.
    expect((await crm('POST', 'leads', { name: 'X', ownerId: '33333333-3333-3333-3333-333333333333' })).body.code).toBe('crm_person_unknown');
    const people = (await crm('GET', 'people')).body.people.map((p: { id: string }) => p.id).sort();
    expect(people).toEqual([id['admin'], id['sales'], id['auditor']].sort());
  });

  it('turns a lead into a new customer with its contact person, and gives its opportunities the customer', async () => {
    const l = await lead({ name: 'Byblos Inn', contactName: 'Rana', email: 'rana@byblos.example', phone: '01 234' });
    const o = await opportunity({ leadId: l.id });
    expect(o).toMatchObject({ number: 'OP-000001', partyName: 'Byblos Inn', partyCode: l.number, customerId: null, expectedValue: '1500.5000', stage: 'NEW' });
    const done = await crm('POST', `leads/${l.id}/convert`, { code: 'C-BYB', currency: 'USD', paymentTermDays: 15 });
    expect(done.status, JSON.stringify(done.body)).toBe(200);
    expect(done.body).toMatchObject({ customerCode: 'C-BYB', customerName: 'Byblos Inn' });
    const customers = (await call(app, 'GET', at('customers'), { token: token['admin']! })).body;
    expect(JSON.stringify(customers)).toContain('C-BYB');
    const contacts = (await data.owner.query('SELECT name, email, is_primary FROM party_contact WHERE customer_id = $1', [done.body.customerId])).rows;
    expect(contacts).toEqual([{ name: 'Rana', email: 'rana@byblos.example', is_primary: true }]);
    expect((await crm('GET', `opportunities/${o.id}`)).body).toMatchObject({ customerId: done.body.customerId, partyCode: 'C-BYB', quotations: [] });
    // A converted lead is settled: not again, and not changed.
    expect((await crm('POST', `leads/${l.id}/convert`, {})).body.code).toBe('lead_converted');
    expect((await crm('PUT', `leads/${l.id}`, { name: 'X' })).body.code).toBe('lead_converted');
    // An opportunity added to it later is the customer's too.
    expect((await opportunity({ leadId: l.id })).customerId).toBe(done.body.customerId);
  });

  it('turns a lead into a customer that exists, and leaves the lead alone when the code is taken', async () => {
    const l = await lead();
    expect((await crm('POST', `leads/${l.id}/convert`, { code: 'C-1' })).body.code).toBe('customer_code_used');
    expect((await crm('GET', `leads/${l.id}`)).body.status).toBe('NEW');
    expect((await crm('POST', `leads/${l.id}/convert`, { customerId: randomUUID() })).body.code).toBe('customer_not_found');
    expect((await crm('POST', `leads/${l.id}/convert`, { customerId: customer })).body).toMatchObject({ customerId: customer, customerCode: 'C-1' });
  });

  it('gives the new customer the next number when no code is given', async () => {
    const l = await lead();
    expect((await crm('POST', `leads/${l.id}/convert`, {})).body.customerCode).toBe('C000001');
  });

  it('takes an opportunity through its stages, closed when won or lost and open again after', async () => {
    expect((await crm('POST', 'opportunities', { title: 'X', currency: 'USD' })).body.code).toBe('opportunity_party_needed');
    expect((await crm('POST', 'opportunities', { title: 'X', currency: 'XXX', customerId: customer })).body.code).toBe('currency_not_used');
    const o = await opportunity({ customerId: customer, expectedClose: '2027-03-31' });
    const put = (body: object) => crm('PUT', `opportunities/${o.id}`, { title: 'Kitchen', currency: 'USD', expectedValue: '2000', ...body });
    expect((await put({ stage: 'LOST' })).body.code).toBe('crm_lost_reason_needed');
    const won = (await put({ stage: 'WON' })).body;
    expect(won).toMatchObject({ stage: 'WON', expectedValue: '2000.0000', expectedClose: null });
    expect(won.closedAt).not.toBeNull();
    expect((await put({ stage: 'NEGOTIATION' })).body).toMatchObject({ stage: 'NEGOTIATION', closedAt: null });
  });

  it('links quotations of the same customer only', async () => {
    const o = await opportunity({ customerId: customer });
    const second = (await call(app, 'POST', at('customers'), { token: token['admin']!, body: { code: 'C-X', name: 'Other', currency: 'USD', paymentTermDays: 0 } })).body.id as string;
    const quotation = (body: object) => call(app, 'POST', at('sales-quotations'), { token: token['sales']!, body: {
      customerId: customer, quotationNumber: '', quotationDate: '2026-12-10', validUntil: '2026-12-31', currency: 'USD', idempotencyKey: randomUUID(),
      lines: [{ itemId: item, quantity: '2', unitPrice: '10' }], ...body } });
    expect((await quotation({ customerId: second, opportunityId: o.id })).body.code).toBe('opportunity_other_customer');
    const q = (await quotation({ opportunityId: o.id })).body;
    const quotations = async () => (await crm('GET', `opportunities/${o.id}`)).body.quotations;
    expect(await quotations()).toEqual([expect.objectContaining({ id: q.id, number: q.quotation_number, total: '20.0000', status: 'DRAFT' })]);
    // Given to another customer, it leaves the opportunity.
    const change = { customerId: second, quotationNumber: q.quotation_number, quotationDate: '2026-12-10', validUntil: '2026-12-31', currency: 'USD', lines: [{ itemId: item, quantity: '2', unitPrice: '10' }] };
    expect((await call(app, 'PUT', at(`sales-quotations/${q.id}`), { token: token['sales']!, body: change })).status).toBe(200);
    expect(await quotations()).toEqual([]);
    // One made before can be put on it and taken off.
    const loose = (await quotation({})).body;
    expect((await crm('PUT', `opportunities/${o.id}/quotations/${loose.id}`)).body.quotations).toHaveLength(1);
    const o2 = await opportunity({ customerId: customer });
    expect((await crm('PUT', `opportunities/${o2.id}/quotations/${loose.id}`)).body.code).toBe('quotation_on_opportunity');
    expect((await crm('DELETE', `opportunities/${o.id}/quotations/${loose.id}`)).body.quotations).toEqual([]);
  });

  it('keeps calls and follow-ups, and shows a customer all of its history', async () => {
    const l = await lead({ name: 'History' });
    const o = await opportunity({ leadId: l.id });
    await made('activities', { leadId: l.id, kind: 'CALL', summary: 'First call', day: '2026-12-01', done: true });
    const todo = await made('activities', { opportunityId: o.id, kind: 'TASK', summary: 'Send prices', day: '2026-12-20', done: false });
    expect(todo).toMatchObject({ done: false, doneAt: null, assignedTo: id['sales'], subject: { type: 'opportunity', number: o.number } });
    expect((await crm('POST', 'activities', { kind: 'NOTE', summary: 'x', day: '2026-12-01', done: true })).body.code).toBe('activity_subject_needed');
    expect((await crm('GET', `opportunities/${o.id}`)).body.nextFollowUp).toBe('2026-12-20');
    await crm('POST', `leads/${l.id}/convert`, { customerId: customer });
    const history = (await crm('GET', `activities?customerId=${customer}`)).body.activities.map((a: { summary: string }) => a.summary);
    expect(history).toEqual(expect.arrayContaining(['Send prices', 'First call']));
    expect(history[0]).toBe('Send prices');
    const ups = async () => (await crm('GET', 'follow-ups')).body.activities.map((a: { id: string }) => a.id);
    expect(await ups()).toContain(todo.id);
    const done = await crm('PUT', `activities/${todo.id}`, { kind: 'TASK', summary: 'Send prices', day: '2026-12-20', done: true });
    expect(done.body.doneAt).not.toBeNull();
    expect(await ups()).not.toContain(todo.id);
    expect((await crm('DELETE', `activities/${todo.id}`)).status).toBe(204);
    expect((await crm('DELETE', `activities/${todo.id}`)).body.code).toBe('activity_not_found');
  });

  it('reminds once of a follow-up that is due, and takes the reminder away when it moves or is done', async () => {
    const l = await lead();
    const body = { kind: 'CALL', summary: 'Ring back', day: '2026-11-10', done: false, assignedTo: id['admin'] };
    const a = await made('activities', { leadId: l.id, ...body });
    const notes = async () => (await data.owner.query(`SELECT user_id, data, read_at FROM notification WHERE dedupe_key = $1`, [`crm-follow-up:${a.id}`])).rows;
    const run = (today: string) => runFollowUpReminders(app, { today, tenantId: T.tenantId });
    await run('2026-11-09');
    expect(await notes()).toEqual([]);
    await run('2026-11-10');
    expect(await notes()).toMatchObject([{ user_id: id['admin'], data: { leadId: l.id, summary: 'Ring back' } }]);
    await data.owner.query(`UPDATE notification SET read_at = now() WHERE dedupe_key = $1`, [`crm-follow-up:${a.id}`]);
    await run('2026-11-11');
    expect((await notes())[0].read_at).not.toBeNull();
    await crm('PUT', `activities/${a.id}`, { ...body, day: '2026-11-20' });
    expect(await notes()).toEqual([]);
    await run('2026-11-20');
    expect(await notes()).toHaveLength(1);
    await crm('PUT', `activities/${a.id}`, { ...body, day: '2026-11-20', done: true });
    expect(await notes()).toEqual([]);
    await run('2026-11-21');
    expect(await notes()).toEqual([]);
  });
});
