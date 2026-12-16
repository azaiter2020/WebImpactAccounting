import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { PASSWORD, TestData, call, integrationEnabled, login, startApp, type TestTenant } from '../../test/fixtures.js';

describe.skipIf(!integrationEnabled)('tenants on the platform', () => {
  let app: FastifyInstance;
  let data: TestData;
  let T: TestTenant;
  let U: TestTenant;
  let operator: string;
  let admin: string;
  let customer: { id: string; email: string };
  let made: string;

  const tenants = (path = '', method = 'GET', body?: object, token = operator) =>
    call(app, method, `/api/v1/platform${path}`, { token, ...(body ? { body } : {}) });

  beforeAll(async () => {
    app = await startApp();
    data = new TestData();
    T = await data.tenant('tn-home');
    U = await data.tenant('tn-customer');
    operator = (await login(app, (await data.user('tn-operator', { tenant: T, role: 'platform_operator' })).email)).accessToken;
    admin = (await login(app, (await data.user('tn-admin', { tenant: T, role: 'tenant_admin' })).email)).accessToken;
    customer = await data.user('tn-customer-admin', { tenant: U, role: 'tenant_admin' });
  });

  afterAll(async () => {
    await app?.close();
    await data?.cleanup();
  });

  it('creates a tenant, then lists and reads it', async () => {
    const created = await tenants('', 'POST', { name: 'Harbour Traders', legalName: 'Harbour Traders SAL' });
    expect(created.status).toBe(201);
    made = created.body.id;
    data.adoptTenant(made);
    expect(created.body).toMatchObject({ name: 'Harbour Traders', legalName: 'Harbour Traders SAL', plan: 'STARTER', status: 'ACTIVE' });

    const one = await tenants(`/${made}`);
    expect(one.status).toBe(200);
    expect(one.body).toMatchObject({ name: 'Harbour Traders', settings: {} });

    // Paged by id: walking every page finds it once.
    const seen: string[] = [];
    let cursor: string | null = null;
    do {
      const page: { status: number; body: { tenants: { id: string }[]; nextCursor: string | null } } =
        await tenants(`?limit=100${cursor ? `&cursor=${cursor}` : ''}`);
      expect(page.status).toBe(200);
      seen.push(...page.body.tenants.map((t) => t.id));
      cursor = page.body.nextCursor;
    } while (cursor);
    expect(seen.filter((id) => id === made)).toHaveLength(1);
    expect(seen).toEqual(expect.arrayContaining([T.tenantId, U.tenantId]));

    expect((await tenants('/00000000-0000-0000-0000-000000000000')).status).toBe(404);
  });

  it('keeps tenant users out of tenant administration', async () => {
    expect((await tenants('', 'GET', undefined, admin)).status).toBe(403);
    expect((await tenants('', 'POST', { name: 'X' }, admin)).status).toBe(403);
    expect((await tenants(`/${T.tenantId}`, 'PATCH', { name: 'X' }, admin)).status).toBe(403);
  });

  it('changes name, plan and settings', async () => {
    const res = await tenants(`/${made}`, 'PATCH', { name: 'Harbour Traders Co', plan: 'PROFESSIONAL', settings: { seats: 5 } });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ name: 'Harbour Traders Co', plan: 'PROFESSIONAL', settings: { seats: 5 }, status: 'ACTIVE' });
    expect((await tenants(`/${made}`, 'PATCH', {})).status).toBe(400);
    expect((await tenants('/00000000-0000-0000-0000-000000000000', 'PATCH', { name: 'X' })).status).toBe(404);
  });

  it('suspending a tenant shuts its users out at once; reactivating lets them back', async () => {
    const token = (await login(app, customer.email)).accessToken;
    expect((await call(app, 'GET', '/users', { token })).status).toBe(200);

    expect((await tenants(`/${U.tenantId}`, 'PATCH', { status: 'SUSPENDED' })).body.status).toBe('SUSPENDED');
    // The token already issued stops working, and signing in no longer gives the tenant.
    expect((await call(app, 'GET', '/users', { token })).status).not.toBe(200);
    const signIn = await call(app, 'POST', '/login', { body: { email: customer.email, password: PASSWORD } });
    expect(signIn.status).toBe(403);
    expect(signIn.body.error).toBe('No active tenant membership');

    expect((await tenants(`/${U.tenantId}`, 'PATCH', { status: 'ACTIVE' })).body.status).toBe('ACTIVE');
    const again = (await login(app, customer.email)).accessToken;
    expect((await call(app, 'GET', '/users', { token: again })).status).toBe(200);
  });

  it('will not let an operator suspend or cancel the tenant they are signed in to', async () => {
    for (const status of ['SUSPENDED', 'CANCELLED']) {
      const res = await tenants(`/${T.tenantId}`, 'PATCH', { status });
      expect(res.status).toBe(409);
      expect(res.body.error).toBe('You cannot suspend or cancel the tenant you are signed in to');
      expect(res.body.code).toBe('tenant_own');
    }
    // Other changes to it are fine, and the operator still has access.
    expect((await tenants(`/${T.tenantId}`, 'PATCH', { status: 'ACTIVE', name: 'Home tenant' })).status).toBe(200);
    expect((await tenants()).status).toBe(200);
  });

  it('keeps a cancelled tenant cancelled', async () => {
    expect((await tenants(`/${made}`, 'PATCH', { status: 'CANCELLED' })).body.status).toBe('CANCELLED');
    for (const body of [{ status: 'ACTIVE' }, { name: 'Back again' }]) {
      const res = await tenants(`/${made}`, 'PATCH', body);
      expect(res.status).toBe(409);
      expect(res.body.error).toBe('The tenant is cancelled; a cancelled tenant does not change');
    }
    expect((await tenants(`/${made}`)).body).toMatchObject({ status: 'CANCELLED', name: 'Harbour Traders Co' });
  });
});
