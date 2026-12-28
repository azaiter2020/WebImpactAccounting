import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { TestData, call, integrationEnabled, login, startApp, type TestTenant } from '../../test/fixtures.js';

describe.skipIf(!integrationEnabled)('customer and supplier contacts', () => {
  let app: FastifyInstance;
  let data: TestData;
  let T: TestTenant;
  let admin: string;
  let auditor: string;
  let customer: string;
  let supplier: string;
  const path = (kind: 'customers' | 'suppliers', party: string, rest = '') => `/entities/${T.entityId}/${kind}/${party}/contacts${rest}`;

  beforeAll(async () => {
    app = await startApp();
    data = new TestData();
    T = await data.tenant('party-contacts');
    admin = (await login(app, (await data.user('pct-admin', { tenant: T, role: 'tenant_admin' })).email)).accessToken;
    auditor = (await login(app, (await data.user('pct-auditor', { tenant: T, role: 'auditor' })).email)).accessToken;
    customer = (await data.owner.query(`INSERT INTO customer (tenant_id, legal_entity_id, code, name) VALUES ($1, $2, 'C-1', 'Cedar Shop') RETURNING id`, [T.tenantId, T.entityId])).rows[0].id;
    supplier = (await data.owner.query(`INSERT INTO supplier (tenant_id, legal_entity_id, code, name) VALUES ($1, $2, 'S-1', 'Olive Supply') RETURNING id`, [T.tenantId, T.entityId])).rows[0].id;
  });

  afterAll(async () => {
    await data?.cleanup();
    await app?.close();
  });

  it('adds, changes and removes contacts, with one main contact at most', async () => {
    const first = await call(app, 'POST', path('customers', customer), { token: admin, body: { name: ' Rana Haddad ', jobTitle: 'Accounts payable', email: 'rana@example.com', phone: '', isPrimary: true } });
    expect(first.status, JSON.stringify(first.body)).toBe(201);
    expect(first.body).toEqual({ id: expect.any(String), name: 'Rana Haddad', jobTitle: 'Accounts payable', email: 'rana@example.com', phone: null, note: null, isPrimary: true });
    const second = (await call(app, 'POST', path('customers', customer), { token: admin, body: { name: 'Sami Khoury', email: '' } })).body;
    expect(second).toMatchObject({ email: null, isPrimary: false });
    // Making Sami the main contact takes it from Rana.
    const changed = await call(app, 'PUT', path('customers', customer, `/${second.id}`), { token: admin, body: { name: 'Sami Khoury', phone: '+961 1 234567', isPrimary: true } });
    expect(changed.body).toMatchObject({ phone: '+961 1 234567', isPrimary: true });
    const listed = (await call(app, 'GET', path('customers', customer), { token: auditor })).body.contacts;
    expect(listed.map((c: { name: string; isPrimary: boolean }) => [c.name, c.isPrimary])).toEqual([['Sami Khoury', true], ['Rana Haddad', false]]);

    expect((await call(app, 'DELETE', path('customers', customer, `/${first.body.id}`), { token: admin })).status).toBe(204);
    expect((await call(app, 'DELETE', path('customers', customer, `/${first.body.id}`), { token: admin })).body.code).toBe('contact_not_found');
    expect((await call(app, 'GET', path('customers', customer), { token: admin })).body.contacts).toHaveLength(1);
  });

  it('keeps suppliers apart, and refuses bad input and those who may only read', async () => {
    expect((await call(app, 'POST', path('suppliers', supplier), { token: admin, body: { name: 'Karim Saleh', isPrimary: true } })).status).toBe(201);
    expect((await call(app, 'GET', path('suppliers', supplier), { token: admin })).body.contacts.map((c: { name: string }) => c.name)).toEqual(['Karim Saleh']);
    // A customer's contact is not found under the supplier, nor a supplier under the customers path.
    const customerContact = (await call(app, 'GET', path('customers', customer), { token: admin })).body.contacts[0].id;
    expect((await call(app, 'PUT', path('suppliers', supplier, `/${customerContact}`), { token: admin, body: { name: 'X' } })).body.code).toBe('contact_not_found');
    expect((await call(app, 'GET', path('customers', supplier), { token: admin })).body.code).toBe('customer_not_found');
    expect((await call(app, 'POST', path('suppliers', supplier), { token: admin, body: { name: '  ' } })).status).toBe(400);
    expect((await call(app, 'POST', path('suppliers', supplier), { token: admin, body: { name: 'Y', email: 'not-an-email' } })).status).toBe(400);
    expect((await call(app, 'POST', path('suppliers', supplier), { token: auditor, body: { name: 'Z' } })).status).toBe(403);
  });
});
