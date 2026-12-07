import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { TestData, call, integrationEnabled, login, startApp, type TestTenant } from './test/fixtures.js';

describe.skipIf(!integrationEnabled)('ERP API smoke', () => {
  let app: FastifyInstance;
  let data: TestData;
  let tenant: TestTenant;
  let token: string;
  const stamp = Date.now();

  beforeAll(async () => {
    app = await startApp();
    data = new TestData();
    tenant = await data.tenant('smoke');
    const admin = await data.user('smoke-admin', { tenant, role: 'tenant_admin' });
    token = (await login(app, admin.email)).accessToken;
  });

  afterAll(async () => {
    await data?.cleanup();
    await app?.close();
  });

  it('reports health', async () => {
    expect((await call(app, 'GET', '/health')).status).toBe(200);
    expect((await call(app, 'GET', '/health/ready')).body).toMatchObject({ status: 'ready' });
  });

  it('rejects protected routes without authentication', async () => {
    expect((await call(app, 'GET', `/entities/${tenant.entityId}/customers`)).status).toBe(401);
  });

  it('creates and lists a customer', async () => {
    const create = await call(app, 'POST', `/entities/${tenant.entityId}/customers`, {
      token,
      body: {
        code: `INT-C-${stamp}`,
        name: `Integration Customer ${stamp}`,
        email: `integration-${stamp}@test.invalid`,
        currency: 'LBP',
        paymentTermDays: 30,
        creditLimit: 100000,
      },
    });
    expect(create.status).toBe(201);

    const list = await call(app, 'GET', `/entities/${tenant.entityId}/customers`, { token });
    expect(list.status).toBe(200);
    expect(list.body.customers.some((c: { code: string }) => c.code === `INT-C-${stamp}`)).toBe(true);
  });

  it('creates a supplier and an inventory item', async () => {
    const supplier = await call(app, 'POST', `/entities/${tenant.entityId}/suppliers`, {
      token,
      body: { code: `INT-S-${stamp}`, name: `Integration Supplier ${stamp}`, currency: 'LBP', paymentTermDays: 30 },
    });
    expect(supplier.status).toBe(201);

    const item = await call(app, 'POST', `/entities/${tenant.entityId}/items`, {
      token,
      body: {
        code: `INT-I-${stamp}`,
        name: `Integration Item ${stamp}`,
        itemType: 'STOCK',
        valuationMethod: 'WEIGHTED_AVERAGE',
        baseUomCode: 'EA',
        standardCost: 100,
      },
    });
    expect(item.status).toBe(201);
  });

  it('creates project and consolidation records', async () => {
    const project = await call(app, 'POST', `/entities/${tenant.entityId}/projects`, {
      token,
      body: {
        code: `INT-P-${stamp}`,
        name: `Integration Project ${stamp}`,
        startDate: '2026-12-01',
        endDate: '2026-12-31',
        budgetAmount: 500000,
      },
    });
    expect(project.status).toBe(201);

    const group = await call(app, 'POST', '/consolidation/groups', {
      token,
      body: { parentEntityId: tenant.entityId, name: `Integration Group ${stamp}`, functionalCurrency: 'LBP', consolidationMethod: 'FULL' },
    });
    expect(group.status).toBe(201);
  });

  it("does not show one tenant's customers to another", async () => {
    const other = await data.tenant('smoke-other');
    const otherAdmin = await data.user('smoke-other-admin', { tenant: other, role: 'tenant_admin' });
    const otherToken = (await login(app, otherAdmin.email)).accessToken;

    expect((await call(app, 'GET', `/entities/${tenant.entityId}/customers`, { token: otherToken })).status).toBe(404);
    const own = await call(app, 'GET', `/entities/${other.entityId}/customers`, { token: otherToken });
    expect(own.status).toBe(200);
    expect(own.body.customers).toEqual([]);
  });
});
