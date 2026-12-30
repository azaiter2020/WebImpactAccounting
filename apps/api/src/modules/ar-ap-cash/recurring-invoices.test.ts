import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { TestData, call, integrationEnabled, login, startApp, type TestTenant } from '../../test/fixtures.js';
import { addDays, invoiceOn, occurrenceNumber, runDueRecurringInvoices } from './recurring-invoices.js';
import { occurrenceKey } from '../accounting/recurring-journals.js';

describe('recurring invoice dates and numbers', () => {
  it('is due the given days after its date', () => {
    expect(addDays('2026-12-31', 30)).toBe('2027-01-30');
    expect(addDays('2028-02-28', 1)).toBe('2028-02-29');
    expect(addDays('2026-12-31', 0)).toBe('2026-12-31');
  });

  it('numbers each invoice with the code and date, and keys it apart from journals', () => {
    expect(occurrenceNumber('SUPPORT', '2026-12-31')).toBe('SUPPORT-2026-12-31');
    expect(occurrenceKey('a', '2026-12-31', 'recurring-invoice')).not.toBe(occurrenceKey('a', '2026-12-31'));
    expect(invoiceOn({ kind: 'AR', code: 'S', customer_id: 'c', supplier_id: null, due_days: 15, template: { currency: 'USD', arAccountId: 'ar', lines: [] } }, '2026-12-31'))
      .toMatchObject({ customerId: 'c', invoiceNumber: 'S-2026-12-31', invoiceDate: '2026-12-31', dueDate: '2027-01-15', currency: 'USD' });
  });
});

describe.skipIf(!integrationEnabled)('recurring customer invoices', () => {
  let app: FastifyInstance;
  let data: TestData;
  let T: TestTenant;
  let clerk: { id: string; token: string };
  let approver: { id: string; token: string };
  let auditor: { id: string; token: string };
  const accounts: Record<string, string> = {};
  let customerId: string;
  let supportId: string;
  let supplierId: string;
  let apClerk: { id: string; token: string };

  const user = async (label: string, role: string) => {
    const u = await data.user(label, { tenant: T, role });
    return { id: u.id, token: (await login(app, u.email)).accessToken };
  };
  const path = (rest = '') => `/entities/${T.entityId}/recurring-invoices${rest}`;
  const template = (over: object = {}) => ({
    currency: 'USD', arAccountId: accounts['1100'], taxAccountId: accounts['2100'],
    lines: [{ description: 'Support', quantity: 2, unitPrice: 150, taxAmount: 33, accountId: accounts['4000'] }],
    ...over,
  });
  const create = (token: string, over: object = {}) => call(app, 'POST', path(), {
    token,
    body: { code: 'SUPPORT', name: 'Monthly support', partyId: customerId, frequency: 'MONTHLY', dayOfMonth: 31, dueDays: 30, startDate: '2026-12-01', template: template(), ...over },
  });
  const read = async (id: string) => (await call(app, 'GET', path(`/${id}`), { token: clerk.token })).body;
  const due = (today: string) => runDueRecurringInvoices(app, { today, tenantId: T.tenantId });

  beforeAll(async () => {
    app = await startApp();
    data = new TestData();
    T = await data.tenant('recurring-inv');
    await data.currencies(T, 'EUR');
    clerk = await user('ri-clerk', 'ar_clerk');
    approver = await user('ri-approver', 'tenant_admin');
    auditor = await user('ri-auditor', 'auditor');
    apClerk = await user('ri-ap-clerk', 'ap_clerk');
    const coa = (await data.owner.query(
      `INSERT INTO chart_of_accounts (legal_entity_id, name) VALUES ($1, 'Recurring invoices test') RETURNING id`, [T.entityId]
    )).rows[0].id;
    for (const [code, type, balance] of [['1100', 'ASSET', 'DEBIT'], ['4000', 'REVENUE', 'CREDIT'], ['2100', 'LIABILITY', 'CREDIT'], ['6100', 'EXPENSE', 'DEBIT']] as const) {
      accounts[code] = (await data.owner.query(
        `INSERT INTO account (chart_of_accounts_id, code, name_en, name_ar, account_type, normal_balance, active_from)
         VALUES ($1, $2, $2, $2, $3, $4, '2026-01-01') RETURNING id`, [coa, code, type, balance]
      )).rows[0].id;
    }
    customerId = (await call(app, 'POST', `/entities/${T.entityId}/customers`, {
      token: approver.token, body: { code: 'C1', name: 'Cedar Clinic', accountId: accounts['1100'] },
    })).body.id;
    supplierId = (await call(app, 'POST', `/entities/${T.entityId}/suppliers`, {
      token: approver.token, body: { code: 'S1', name: 'Beirut Landlord', accountId: accounts['2100'] },
    })).body.id;
  });

  afterAll(async () => {
    await data?.cleanup();
    await app?.close();
  });

  it('saves a template that passes the invoice checks; readers may only read', async () => {
    const badCurrency = await create(clerk.token, { template: template({ currency: 'JPY' }) });
    expect(badCurrency.status).toBe(400);
    expect(badCurrency.body.code).toBe('currency_not_used');
    const noCustomer = await create(clerk.token, { partyId: '00000000-0000-4000-8000-000000000000' });
    expect(noCustomer.status).toBe(400);
    expect(noCustomer.body.code).toBe('customer_not_found');

    const created = await create(clerk.token);
    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({
      code: 'SUPPORT', status: 'ACTIVE', nextDate: '2026-12-31', total: '333.0000', currency: 'USD', dueDays: 30,
      kind: 'ar', party: { id: customerId, code: 'C1', name: 'Cedar Clinic' }, owner: { id: clerk.id }, nextNumber: 'SUPPORT-2026-12-31',
      upcoming: ['2026-12-31', '2027-01-31', '2027-02-28'], occurrences: [],
    });
    supportId = created.body.id;

    const again = await create(clerk.token, { code: 'support' });
    expect(again.status).toBe(409);
    expect(again.body.code).toBe('recurring_invoice_code_taken');

    expect((await call(app, 'GET', path(), { token: auditor.token })).body.recurringInvoices.map((r: { code: string }) => r.code)).toEqual(['SUPPORT']);
    expect((await create(auditor.token, { code: 'X' })).status).toBe(403);
  });

  it('makes a draft invoice on its date, prepared by its owner, once; someone else posts it', async () => {
    expect((await due('2026-12-30')).filter((r) => r.recurringInvoiceId === supportId)).toEqual([]);
    expect((await due('2026-12-31')).find((r) => r.recurringInvoiceId === supportId)).toMatchObject({ made: 1 });
    expect(await due('2026-12-31')).toEqual([]);

    const t = await read(supportId);
    expect(t).toMatchObject({ nextDate: '2027-01-31', status: 'ACTIVE', nextNumber: 'SUPPORT-2027-01-31' });
    expect(t.occurrences).toHaveLength(1);
    expect(t.occurrences[0]).toMatchObject({
      date: '2026-12-31', outcome: 'CREATED', invoice: { number: 'SUPPORT-2026-12-31', status: 'DRAFT' }, madeBy: { id: clerk.id },
    });

    const id = t.occurrences[0].invoice.id;
    const invoice = (await call(app, 'GET', `/entities/${T.entityId}/ar-invoices/${id}`, { token: approver.token })).body;
    expect(invoice).toMatchObject({
      invoiceNumber: 'SUPPORT-2026-12-31', partyId: customerId, invoiceDate: '2026-12-31', dueDate: '2027-01-30',
      subtotal: '300.0000', taxAmount: '33.0000', total: '333.0000', status: 'DRAFT',
      recurringInvoice: { id: supportId, code: 'SUPPORT', name: 'Monthly support', date: '2026-12-31' },
    });
    expect((await data.owner.query('SELECT created_by FROM ar_invoice WHERE id = $1', [id])).rows[0].created_by).toBe(clerk.id);

    expect((await call(app, 'POST', `/entities/${T.entityId}/ar-invoices/${id}/post`, { token: approver.token })).status).toBe(200);
  });

  it('makes a foreign-currency invoice without a rate: the approver gives it', async () => {
    const created = await create(clerk.token, { code: 'EURO', name: 'Euro retainer', startDate: '2026-12-15', dayOfMonth: 15, template: template({ currency: 'EUR' }) });
    expect(created.status).toBe(201);
    const now = await call(app, 'POST', path(`/${created.body.id}/run`), { token: clerk.token, body: { expectedVersion: created.body.version } });
    expect(now.status).toBe(200);
    expect(now.body.nextDate).toBe('2027-01-15');
    const id = now.body.occurrences[0].invoice.id;
    expect((await data.owner.query('SELECT exchange_rate FROM ar_invoice WHERE id = $1', [id])).rows[0].exchange_rate).toBeNull();
    const post = (body?: object) => call(app, 'POST', `/entities/${T.entityId}/ar-invoices/${id}/post`, { token: approver.token, ...(body ? { body } : {}) });
    expect((await post()).body.code).toBe('missing_rate');
    expect((await post({ exchangeRate: 1.1 })).status).toBe(200);
  });

  it('names the template line\'s item on each invoice it makes', async () => {
    const uom = (await data.owner.query(`INSERT INTO uom (tenant_id, legal_entity_id, code, name) VALUES ($1, $2, 'HR', 'Hour') RETURNING id`, [T.tenantId, T.entityId])).rows[0].id;
    const item = (await data.owner.query(
      `INSERT INTO item (tenant_id, legal_entity_id, code, name, base_uom_id, item_type) VALUES ($1, $2, 'SUP-HR', 'Support hour', $3, 'SERVICE') RETURNING id`,
      [T.tenantId, T.entityId, uom])).rows[0].id;
    const lines = [{ description: 'Support', quantity: 2, unitPrice: 150, taxAmount: 0, accountId: accounts['4000'], itemId: item }];
    const created = await create(clerk.token, { code: 'HOURS', name: 'Support hours', startDate: '2026-12-20', dayOfMonth: 20, template: template({ lines }) });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    expect((await read(created.body.id)).template.lines[0]).toMatchObject({ itemId: item });
    const now = await call(app, 'POST', path(`/${created.body.id}/run`), { token: clerk.token, body: { expectedVersion: created.body.version } });
    expect(now.status, JSON.stringify(now.body)).toBe(200);
    const invoice = await call(app, 'GET', `/entities/${T.entityId}/ar-invoices/${now.body.occurrences[0].invoice.id}`, { token: approver.token });
    expect(invoice.body.lines[0]).toMatchObject({ itemId: item, itemCode: 'SUP-HR' });
  });

  it('pauses when an invoice cannot be made, tells its owner, and resumes', async () => {
    await data.owner.query('UPDATE customer SET is_active = false WHERE id = $1', [customerId]);
    const result = await due('2027-01-31');
    expect(result.find((r) => r.recurringInvoiceId === supportId)).toMatchObject({ made: 0, paused: 'party_inactive' });
    const t = await read(supportId);
    expect(t).toMatchObject({ status: 'PAUSED', nextDate: '2027-01-31', lastError: { code: 'party_inactive' } });
    expect(t.occurrences[0]).toMatchObject({ date: '2027-01-31', outcome: 'FAILED', invoice: null, error: { code: 'party_inactive' } });
    const told = await data.owner.query(`SELECT user_id FROM notification WHERE dedupe_key = $1`, [`recurring-invoice-paused:${supportId}`]);
    expect(told.rows.map((r: { user_id: string }) => r.user_id)).toEqual([clerk.id]);
    expect(await due('2027-01-31')).toEqual([]);

    // Still inactive: resuming says why.
    const refused = await call(app, 'POST', path(`/${supportId}/resume`), { token: approver.token, body: { expectedVersion: t.version } });
    expect(refused.status).toBe(400);
    expect(refused.body.code).toBe('party_inactive');

    await data.owner.query('UPDATE customer SET is_active = true WHERE id = $1', [customerId]);
    const resumed = await call(app, 'POST', path(`/${supportId}/resume`), { token: approver.token, body: { expectedVersion: t.version } });
    expect(resumed.status).toBe(200);
    expect(resumed.body).toMatchObject({ status: 'ACTIVE', lastError: null, owner: { id: approver.id } });
    expect((await data.owner.query(`SELECT 1 FROM notification WHERE dedupe_key = $1`, [`recurring-invoice-paused:${supportId}`])).rows).toHaveLength(0);

    // Made now by the clerk; the same date again is refused, the template left running.
    const now = await call(app, 'POST', path(`/${supportId}/run`), { token: clerk.token, body: { expectedVersion: resumed.body.version } });
    expect(now.status).toBe(200);
    expect(now.body.occurrences[0]).toMatchObject({ date: '2027-01-31', outcome: 'CREATED', madeBy: { id: clerk.id } });
    await data.owner.query(`UPDATE recurring_invoice SET next_date = '2027-01-31' WHERE id = $1`, [supportId]);
    const twice = await call(app, 'POST', path(`/${supportId}/run`), { token: clerk.token, body: { expectedVersion: now.body.version } });
    // The idempotency key finds the invoice already made: nothing new, the template moves on.
    expect(twice.status).toBe(200);
    expect((await data.owner.query(`SELECT count(*)::int AS n FROM ar_invoice WHERE invoice_number = 'SUPPORT-2027-01-31'`)).rows[0].n).toBe(1);
  });

  it('changes with the version loaded, and ends after its last date', async () => {
    const created = await create(clerk.token, { code: 'AUDIT', name: 'Audit fee', frequency: 'QUARTERLY', dayOfMonth: 15, endDate: '2026-12-31' });
    expect(created.status).toBe(201);
    const id = created.body.id;
    expect(created.body.upcoming).toEqual(['2026-12-15']);

    expect((await call(app, 'PATCH', path(`/${id}`), { token: clerk.token, body: { expectedVersion: 99, name: 'X' } })).status).toBe(409);
    const changed = await call(app, 'PATCH', path(`/${id}`), {
      token: clerk.token, body: { expectedVersion: created.body.version, name: 'Audit fee (quarter)', dueDays: 10 },
    });
    expect(changed.status).toBe(200);
    expect(changed.body).toMatchObject({ name: 'Audit fee (quarter)', dueDays: 10 });
    const noDates = await call(app, 'PATCH', path(`/${id}`), { token: clerk.token, body: { expectedVersion: changed.body.version, endDate: '2026-12-10' } });
    expect(noDates.status).toBe(400);
    expect(noDates.body.code).toBe('recurring_no_dates');

    await due('2026-12-31');
    const ended = await read(id);
    expect(ended).toMatchObject({ status: 'ENDED', nextDate: null, upcoming: [], nextNumber: null });
    expect(ended.occurrences).toHaveLength(1);
    expect((await call(app, 'PATCH', path(`/${id}`), { token: clerk.token, body: { expectedVersion: ended.version, name: 'Y' } })).body.code)
      .toBe('recurring_invoice_ended');
  });

  it('pauses a template whose owner may no longer prepare customer invoices', async () => {
    const leaver = await user('ri-leaver', 'ar_clerk');
    const created = await create(leaver.token, { code: 'HOSTING', name: 'Hosting' });
    expect(created.status).toBe(201);
    await data.owner.query('DELETE FROM role_assignment WHERE user_id = $1', [leaver.id]);
    const result = await due('2026-12-31');
    expect(result.find((r) => r.recurringInvoiceId === created.body.id)).toMatchObject({ made: 0, paused: 'recurring_owner_cannot_prepare_invoices' });
    expect(await read(created.body.id)).toMatchObject({ status: 'PAUSED', occurrences: [] });

    const paused = await call(app, 'POST', path(`/${created.body.id}/pause`), { token: clerk.token, body: { expectedVersion: 1 } });
    expect(paused.status).toBe(409);
    expect(paused.body.code).toBe('recurring_invoice_not_active');
  });

  it('makes supplier invoices from supplier templates, managed by those who prepare them', async () => {
    const ap = (rest = '') => `/entities/${T.entityId}/recurring-supplier-invoices${rest}`;
    const body = {
      code: 'RENT', name: 'Office rent', partyId: supplierId, frequency: 'MONTHLY', dayOfMonth: 1, dueDays: 0, startDate: '2026-12-01',
      template: { currency: 'USD', apAccountId: accounts['2100'], lines: [{ description: 'Rent', unitPrice: 1200, accountId: accounts['6100'] }] },
    };
    // Customer clerks don't manage supplier templates; a customer is not a supplier.
    expect((await call(app, 'POST', ap(), { token: clerk.token, body })).status).toBe(403);
    const wrongParty = await call(app, 'POST', ap(), { token: apClerk.token, body: { ...body, partyId: customerId } });
    expect(wrongParty.status).toBe(400);
    expect(wrongParty.body.code).toBe('supplier_not_found');

    const created = await call(app, 'POST', ap(), { token: apClerk.token, body });
    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({ kind: 'ap', party: { id: supplierId, code: 'S1' }, nextDate: '2026-12-01', total: '1200.0000' });
    // Each list holds its own kind.
    expect((await call(app, 'GET', ap(), { token: apClerk.token })).body.recurringInvoices.map((r: { code: string }) => r.code)).toEqual(['RENT']);
    expect((await call(app, 'GET', path(), { token: clerk.token })).body.recurringInvoices.map((r: { code: string }) => r.code)).not.toContain('RENT');
    expect((await call(app, 'GET', path(`/${created.body.id}`), { token: clerk.token })).status).toBe(404);

    expect((await due('2026-12-01')).find((r) => r.recurringInvoiceId === created.body.id)).toMatchObject({ made: 1 });
    const t = (await call(app, 'GET', ap(`/${created.body.id}`), { token: apClerk.token })).body;
    expect(t).toMatchObject({ nextDate: '2027-01-01' });
    expect(t.occurrences[0]).toMatchObject({ outcome: 'CREATED', invoice: { number: 'RENT-2026-12-01', status: 'DRAFT' }, madeBy: { id: apClerk.id } });
    const id = t.occurrences[0].invoice.id;
    const invoice = (await call(app, 'GET', `/entities/${T.entityId}/ap-invoices/${id}`, { token: approver.token })).body;
    expect(invoice).toMatchObject({
      invoiceNumber: 'RENT-2026-12-01', partyId: supplierId, dueDate: '2026-12-01', total: '1200.0000', status: 'DRAFT',
      recurringInvoice: { id: created.body.id, code: 'RENT', date: '2026-12-01' },
    });
    expect((await call(app, 'POST', `/entities/${T.entityId}/ap-invoices/${id}/post`, { token: approver.token })).status).toBe(200);
  });
});
