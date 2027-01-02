import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { TestData, call, integrationEnabled, login, startApp, type TestTenant } from '../../test/fixtures.js';
import { FIELD_PAIRS, grantable } from './roles.js';

describe('what a company may put in a role of its own', () => {
  it('leaves out the platform, the external auditor\'s approval and the administration of users and roles', () => {
    for (const p of ['platform.tenant.read', 'organization.period.reopen_approve_external_auditor', 'identity.user.create', 'identity.role.assign', 'identity.role.update', 'identity.sod_rule.update']) {
      expect([p, grantable(p)]).toEqual([p, false]);
    }
    for (const p of ['identity.user.read', 'identity.role.read', 'accounting.journal.post', 'payroll.employee.pay_read', 'organization.period.reopen_approve_cfo']) {
      expect([p, grantable(p)]).toEqual([p, true]);
    }
  });
});

describe.skipIf(!integrationEnabled)('a company\'s own roles', () => {
  let app: FastifyInstance;
  let data: TestData;
  let T: TestTenant;
  let other: TestTenant;
  let admin: string;
  let otherAdmin: string;

  const make = (body: object, token = admin) => call(app, 'POST', '/roles', { token, body });
  const change = (id: string, body: object, token = admin) => call(app, 'PUT', `/roles/${id}`, { token, body });

  beforeAll(async () => {
    app = await startApp();
    data = new TestData();
    T = await data.tenant('own-roles');
    other = await data.tenant('own-roles-other');
    admin = (await login(app, (await data.user('own-roles-admin', { tenant: T, role: 'tenant_admin' })).email)).accessToken;
    otherAdmin = (await login(app, (await data.user('own-roles-other', { tenant: other, role: 'tenant_admin' })).email)).accessToken;
  });
  afterAll(async () => {
    await data?.cleanup();
    await app?.close();
  });

  it('makes a role, lists it with its people, changes it and deletes it', async () => {
    const made = await make({ name: 'Branch keeper', description: 'Keeps a branch', permissions: ['inventory.item.read', 'inventory.item.read', 'inventory.movement.create'] });
    expect(made.status).toBe(201);
    expect(made.body).toMatchObject({ name: 'Branch keeper', isSystem: false, users: 0, permissions: ['inventory.item.read', 'inventory.movement.create'] });
    const id = made.body.id as string;
    const listed = (await call(app, 'GET', '/roles', { token: admin })).body.roles.find((r: { id: string }) => r.id === id);
    expect(listed).toMatchObject({ name: 'Branch keeper', permissionCount: 2, users: 0 });

    const changed = await change(id, { name: 'Branch stock keeper', permissions: ['inventory.item.read'] });
    expect(changed.status).toBe(200);
    expect(changed.body).toMatchObject({ name: 'Branch stock keeper', description: null, permissions: ['inventory.item.read'] });

    expect((await call(app, 'DELETE', `/roles/${id}`, { token: admin })).status).toBe(204);
    expect((await call(app, 'GET', `/roles/${id}`, { token: admin })).status).toBe(404);
  });

  it('reaches the people who hold it at their next request, and stays while someone holds it', async () => {
    const id = (await make({ name: 'Reader', permissions: ['inventory.item.read'] })).body.id as string;
    const user = await data.user('own-roles-reader', { tenant: T });
    await data.owner.query("INSERT INTO role_assignment (user_id, role_id, tenant_id, scope_type, granted_by) VALUES ($1, $2, $3, 'TENANT', $1)", [user.id, id, T.tenantId]);
    const token = (await login(app, user.email)).accessToken;
    const items = () => call(app, 'GET', `/entities/${T.entityId}/items`, { token });
    const customers = () => call(app, 'GET', `/entities/${T.entityId}/customers`, { token });
    expect([(await items()).status, (await customers()).status]).toEqual([200, 403]);
    expect((await change(id, { name: 'Reader', permissions: ['ar.customer.read'] })).status).toBe(200);
    expect([(await items()).status, (await customers()).status]).toEqual([403, 200]);

    const kept = await call(app, 'DELETE', `/roles/${id}`, { token: admin });
    expect([kept.status, kept.body.code]).toEqual([409, 'role_in_use']);
    await data.owner.query('DELETE FROM role_assignment WHERE role_id = $1', [id]);
    expect((await call(app, 'DELETE', `/roles/${id}`, { token: admin })).status).toBe(204);
  });

  it('refuses names already used, the system\'s names, unknown and reserved permissions, and a change without its see', async () => {
    expect((await make({ name: 'Cashier two' })).status).toBe(201);
    const refused = async (body: object) => { const r = await make(body); return [r.status, r.body.code]; };
    expect(await refused({ name: 'CASHIER TWO' })).toEqual([409, 'role_name_used']);
    for (const name of ['platform_operator', 'Tenant_Admin', 'external_auditor']) expect(await refused({ name })).toEqual([409, 'role_name_used']);
    expect(await refused({ name: 'A', permissions: ['no.such'] })).toEqual([400, 'role_permission_unknown']);
    for (const p of ['platform.tenant.read', 'identity.role.assign']) expect(await refused({ name: 'B', permissions: [p] })).toEqual([400, 'role_permission_reserved']);
    for (const [changeIt, see] of FIELD_PAIRS) {
      expect(await refused({ name: 'C', permissions: [changeIt] })).toEqual([400, 'role_permission_needs']);
      expect((await make({ name: `C ${changeIt}`, permissions: [changeIt, see] })).status).toBe(201);
    }
    // Nothing of a refused role stays.
    expect((await call(app, 'GET', '/roles', { token: admin })).body.roles.some((r: { name: string }) => ['A', 'B', 'C'].includes(r.name))).toBe(false);
    // Nor by another way in: the database refuses a name the programs know.
    await expect(data.owner.query('INSERT INTO role (tenant_id, name) VALUES ($1, $2)', [T.tenantId, 'platform_operator'])).rejects.toThrow(/role_reserved_name/);
  });

  it('leaves the system\'s roles and another company\'s alone', async () => {
    const roles = (await call(app, 'GET', '/roles', { token: admin })).body.roles as Array<{ id: string; isSystem: boolean }>;
    const system = roles.find((r) => r.isSystem)!;
    expect((await change(system.id, { name: 'Mine', permissions: [] })).body.code).toBe('role_system');
    expect((await call(app, 'DELETE', `/roles/${system.id}`, { token: admin })).body.code).toBe('role_system');
    const own = roles.find((r) => !r.isSystem)!;
    expect((await call(app, 'GET', `/roles/${own.id}`, { token: otherAdmin })).status).toBe(404);
    expect((await change(own.id, { name: 'Theirs', permissions: [] }, otherAdmin)).status).toBe(404);
    expect((await call(app, 'DELETE', `/roles/${own.id}`, { token: otherAdmin })).status).toBe(404);
  });

  it('keeps making roles with the administrator', async () => {
    const clerk = (await login(app, (await data.user('own-roles-clerk', { tenant: T, role: 'ap_clerk' })).email)).accessToken;
    expect((await make({ name: 'Nope' }, clerk)).status).toBe(403);
  });

  it('obeys the company\'s duty separation rules', async () => {
    const rule = await call(app, 'POST', '/sod-rules', { token: otherAdmin, body: { name: 'Enter or approve', permissions: ['ap.invoice.create', 'ap.invoice.approve'], severity: 'ERROR', appliesTo: 'BOTH' } });
    if (rule.status !== 201) throw new Error(JSON.stringify(rule.body));
    expect((await make({ name: 'Both', permissions: ['ap.invoice.create', 'ap.invoice.approve'] }, otherAdmin)).status).toBe(409);
    expect((await make({ name: 'One', permissions: ['ap.invoice.create'] }, otherAdmin)).status).toBe(201);
  });
});
