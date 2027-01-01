import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { TestData, call, integrationEnabled, login, startApp, type TestTenant } from '../../test/fixtures.js';
import { MODULE_KEYS, modulesOfPermission, switchedOffModule, unmetNeeds } from '../../services/modules.js';

describe('module switches', () => {
  it('names the switch that covers a permission, and none for the core', () => {
    expect(modulesOfPermission('ar.invoice.create')).toEqual(['receivables']);
    expect(modulesOfPermission('sales.order.create')).toEqual(['receivables']);
    expect(modulesOfPermission('manufacturing.read')).toEqual(['manufacturing']);
    expect(modulesOfPermission('accounting.journal.post')).toEqual(['ledger']);
    for (const core of ['accounting.account.read', 'ar.series.manage', 'audit.read', 'identity.user.manage']) expect([core, modulesOfPermission(core)]).toEqual([core, []]);
  });

  it('keeps what two modules share while either is on', () => {
    expect(modulesOfPermission('ar.customer.read')).toEqual(['receivables', 'crm']);
    expect(switchedOffModule('ar.customer.read', ['receivables'])).toBeNull();
    expect(switchedOffModule('sales.quotation.create', ['crm'])).toBeNull();
    expect(switchedOffModule('ar.customer.read', ['receivables', 'crm'])).toBe('receivables');
    expect(switchedOffModule('ar.invoice.read', ['receivables'])).toBe('receivables');
  });

  it('will not have manufacturing on while inventory is off', () => {
    const all = Object.fromEntries(MODULE_KEYS.map((k) => [k, true])) as Parameters<typeof unmetNeeds>[0];
    expect(unmetNeeds(all)).toEqual([]);
    expect(unmetNeeds({ ...all, inventory: false })).toEqual([['manufacturing', 'inventory']]);
    expect(unmetNeeds({ ...all, inventory: false, manufacturing: false })).toEqual([]);
  });
});

describe.skipIf(!integrationEnabled)('switching a tenant\'s modules', () => {
  let app: FastifyInstance;
  let data: TestData;
  let home: TestTenant;
  let T: TestTenant;
  let operator: string;
  let operatorId: string;
  let admin: { id: string; email: string };

  const modules = (tenantId: string, method = 'GET', body?: object, token = operator) =>
    call(app, method, `/platform/${tenantId}/modules`, { token, ...(body ? { body } : {}) });

  beforeAll(async () => {
    app = await startApp();
    data = new TestData();
    home = await data.tenant('md-home');
    T = await data.tenant('md-customer');
    const op = await data.user('md-operator', { tenant: home, role: 'platform_operator' });
    operatorId = op.id;
    operator = (await login(app, op.email)).accessToken;
    admin = await data.user('md-admin', { tenant: T, role: 'tenant_admin' });
  });

  afterAll(async () => {
    await app?.close();
    await data?.cleanup();
  });

  it('has every module on until one is switched off', async () => {
    const res = await modules(T.tenantId);
    expect(res.status).toBe(200);
    expect(res.body.modules.map((m: { key: string }) => m.key)).toEqual(MODULE_KEYS);
    expect(res.body.modules.every((m: { on: boolean }) => m.on)).toBe(true);
    expect(res.body.modules.find((m: { key: string }) => m.key === 'manufacturing')).toMatchObject({ covers: ['manufacturing'], needs: ['inventory'] });
    expect((await modules('00000000-0000-4000-8000-000000000000')).status).toBe(404);
  });

  it('takes a switched-off module away from members at once, and gives it back', async () => {
    const token = (await login(app, admin.email)).accessToken;
    const boms = () => call(app, 'GET', `/entities/${T.entityId}/boms`, { token });
    expect((await boms()).status).toBe(200);

    const off = await modules(T.tenantId, 'PUT', { modules: { manufacturing: false } });
    expect(off.status).toBe(200);
    expect(off.body.modules.find((m: { key: string }) => m.key === 'manufacturing').on).toBe(false);

    // The token issued before still works, but no longer for the module.
    const refused = await boms();
    expect(refused.status).toBe(403);
    expect(refused.body).toMatchObject({ code: 'module_switched_off', details: { module: 'manufacturing' } });
    const me = await call(app, 'GET', '/me', { token });
    expect(me.body.modulesOff).toEqual(['manufacturing']);
    expect(me.body.permissions.some((p: string) => p.startsWith('manufacturing.'))).toBe(false);
    expect(me.body.permissions).toContain('inventory.item.read');
    // The rest of the books still answer.
    expect((await call(app, 'GET', `/entities/${T.entityId}/items`, { token })).status).toBe(200);

    // A new sign-in carries the same.
    const fresh = (await login(app, admin.email)).accessToken;
    expect((await call(app, 'GET', `/entities/${T.entityId}/boms`, { token: fresh })).status).toBe(403);

    expect((await modules(T.tenantId, 'PUT', { modules: { manufacturing: true } })).status).toBe(200);
    expect((await boms()).status).toBe(200);
  });

  it('refuses inventory off while manufacturing is on, and both off together', async () => {
    const refused = await modules(T.tenantId, 'PUT', { modules: { inventory: false } });
    expect(refused.status).toBe(409);
    expect(refused.body).toMatchObject({ code: 'module_needs_module', details: { module: 'manufacturing', requiredModule: 'inventory' } });

    const both = await modules(T.tenantId, 'PUT', { modules: { inventory: false, manufacturing: false } });
    expect(both.status).toBe(200);
    const on = Object.fromEntries(both.body.modules.map((m: { key: string; on: boolean }) => [m.key, m.on]));
    expect(on).toMatchObject({ inventory: false, manufacturing: false, receivables: true });

    // Turning manufacturing back on alone is refused; with inventory it is fine.
    expect((await modules(T.tenantId, 'PUT', { modules: { manufacturing: true } })).status).toBe(409);
    expect((await modules(T.tenantId, 'PUT', { modules: { inventory: true, manufacturing: true } })).status).toBe(200);
  });

  it('refuses unknown modules, empty changes, and tenant users', async () => {
    expect((await modules(T.tenantId, 'PUT', { modules: { accounting: false } })).status).toBe(400);
    expect((await modules(T.tenantId, 'PUT', { modules: {} })).status).toBe(400);
    const token = (await login(app, admin.email)).accessToken;
    expect((await modules(T.tenantId, 'GET', undefined, token)).status).toBe(403);
    expect((await modules(T.tenantId, 'PUT', { modules: { payroll: false } }, token)).status).toBe(403);
  });

  it('gives a company one package, or several together', async () => {
    const token = (await login(app, admin.email)).accessToken;
    const only = async (...on: string[]) => {
      expect((await modules(T.tenantId, 'PUT', { modules: Object.fromEntries(MODULE_KEYS.map((k) => [k, on.includes(k)])) })).status).toBe(200);
    };
    const open = async (paths: string[]) => Object.fromEntries(await Promise.all(paths.map(async (p) =>
      [p, (await call(app, 'GET', `/entities/${T.entityId}/${p}`, { token })).status === 200])));
    const paths = ['customers', 'sales-quotations', 'ar-invoices', 'items', 'warehouses', 'payroll-employees', 'suppliers', 'document-series'];

    // Quotations are made of items, so their list comes along; the stock does not.
    await only('crm');
    expect(await open(paths)).toEqual({ 'customers': true, 'sales-quotations': true, 'ar-invoices': false, 'items': true, 'warehouses': false, 'payroll-employees': false, 'suppliers': false, 'document-series': true });
    await only('inventory');
    expect(await open(paths)).toEqual({ 'customers': false, 'sales-quotations': false, 'ar-invoices': false, 'items': true, 'warehouses': true, 'payroll-employees': false, 'suppliers': false, 'document-series': true });
    await only('payroll');
    expect(await open(paths)).toEqual({ 'customers': false, 'sales-quotations': false, 'ar-invoices': false, 'items': false, 'warehouses': false, 'payroll-employees': true, 'suppliers': false, 'document-series': true });
    await only('crm', 'inventory', 'payroll');
    expect(await open(paths)).toEqual({ 'customers': true, 'sales-quotations': true, 'ar-invoices': false, 'items': true, 'warehouses': true, 'payroll-employees': true, 'suppliers': false, 'document-series': true });
    const off = await call(app, 'GET', `/entities/${T.entityId}/reports/trial-balance?asOfDate=2026-12-31`, { token });
    expect(off.status).toBe(403);
    await only(...MODULE_KEYS);
  });

  it('records each switch in the audit trail as the operator', async () => {
    await modules(T.tenantId, 'PUT', { modules: { payroll: false } });
    const rows = await data.owner.query(
      `SELECT actor_id, after_state->>'module' AS module, after_state->>'enabled' AS enabled
         FROM audit_event WHERE subject_type = 'entitlement' AND tenant_id = $1 ORDER BY seq DESC LIMIT 1`, [T.tenantId]
    );
    expect(rows.rows[0]).toEqual({ actor_id: operatorId, module: 'payroll', enabled: 'false' });
    await modules(T.tenantId, 'PUT', { modules: { payroll: true } });
  });
});
