import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { TestData, call, integrationEnabled, login, startApp, type TestTenant } from '../../test/fixtures.js';

describe.skipIf(!integrationEnabled)('companies, branches and dimensions', () => {
  let app: FastifyInstance;
  let data: TestData;
  let T: TestTenant;
  let U: TestTenant;
  let admin: string;
  let chief: string;
  let clerk: string;
  let outsider: string;
  let adminId: string;
  let fresh: string;

  beforeAll(async () => {
    app = await startApp();
    data = new TestData();
    T = await data.tenant('org');
    U = await data.tenant('org-other');
    const adminUser = await data.user('org-admin', { tenant: T, role: 'tenant_admin' });
    adminId = adminUser.id;
    admin = (await login(app, adminUser.email)).accessToken;
    chief = (await login(app, (await data.user('org-chief', { tenant: T, role: 'chief_accountant' })).email)).accessToken;
    clerk = (await login(app, (await data.user('org-clerk', { tenant: T, role: 'ap_clerk' })).email)).accessToken;
    outsider = (await login(app, (await data.user('org-outsider', { tenant: U, role: 'tenant_admin' })).email)).accessToken;
  });

  afterAll(async () => {
    await app?.close();
    await data?.cleanup();
  });

  describe('companies', () => {
    it('creates a company in a catalogue currency, and lists and reads it', async () => {
      const created = await call(app, 'POST', '/entities', {
        token: admin, body: { name: 'Cedar Branch Co', legalName: 'Cedar Branch Co SAL', baseCurrency: 'lbp', fiscalYearStart: 4, taxId: 'TX-1' },
      });
      expect(created.status).toBe(201);
      expect(created.body).toMatchObject({ name: 'Cedar Branch Co', legalName: 'Cedar Branch Co SAL', baseCurrency: 'LBP', status: 'ACTIVE' });
      fresh = created.body.id;

      const list = await call(app, 'GET', '/entities', { token: clerk });
      expect(list.status).toBe(200);
      expect(list.body.entities.map((e: { id: string }) => e.id).sort()).toEqual([T.entityId, fresh].sort());

      const one = await call(app, 'GET', `/entities/${fresh}`, { token: clerk });
      expect(one.status).toBe(200);
      expect(one.body).toMatchObject({ baseCurrency: 'LBP', fiscalYearStart: 4, taxId: 'TX-1', registrationNumber: null, coaTemplate: null, settings: {} });
    });

    it('refuses a currency that is not in the catalogue', async () => {
      const res = await call(app, 'POST', '/entities', { token: admin, body: { name: 'X', legalName: 'X', baseCurrency: 'XYZ' } });
      expect(res.status).toBe(400);
      expect(res.body.error).toBe('Currency XYZ is not in the currency catalogue');
    });

    it('lets only those allowed create or change a company, and only in their own tenant', async () => {
      expect((await call(app, 'POST', '/entities', { token: chief, body: { name: 'X', legalName: 'X', baseCurrency: 'USD' } })).status).toBe(403);
      expect((await call(app, 'PATCH', `/entities/${fresh}`, { token: chief, body: { name: 'Y' } })).status).toBe(403);
      expect((await call(app, 'GET', `/entities/${fresh}`, { token: outsider })).status).toBe(404);
      expect((await call(app, 'PATCH', `/entities/${fresh}`, { token: outsider, body: { name: 'Y' } })).status).toBe(404);
    });

    it('changes the base currency and year start of a company with nothing recorded yet', async () => {
      const res = await call(app, 'PATCH', `/entities/${fresh}`, { token: admin, body: { baseCurrency: 'usd', fiscalYearStart: 1, name: 'Cedar Co' } });
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({ name: 'Cedar Co', baseCurrency: 'USD' });
      const bad = await call(app, 'PATCH', `/entities/${fresh}`, { token: admin, body: { baseCurrency: 'XYZ' } });
      expect(bad.status).toBe(400);
      expect((await call(app, 'PATCH', `/entities/${fresh}`, { token: admin, body: {} })).status).toBe(400);
    });

    it('fixes the year start once the company has fiscal years, and the base currency once it has journals', async () => {
      // The test company has a fiscal year from the start.
      const year = await call(app, 'PATCH', `/entities/${T.entityId}`, { token: admin, body: { fiscalYearStart: 7 } });
      expect(year.status).toBe(409);
      expect(year.body.error).toMatch(/already has fiscal years/);

      // No journals yet: the base currency may still change (and change back).
      expect((await call(app, 'PATCH', `/entities/${T.entityId}`, { token: admin, body: { baseCurrency: 'EUR' } })).status).toBe(200);
      expect((await call(app, 'PATCH', `/entities/${T.entityId}`, { token: admin, body: { baseCurrency: 'USD' } })).status).toBe(200);

      await data.journal(T, adminId, 'DRAFT');
      const currency = await call(app, 'PATCH', `/entities/${T.entityId}`, { token: admin, body: { baseCurrency: 'EUR' } });
      expect(currency.status).toBe(409);
      expect(currency.body.error).toBe('The base currency stays USD: the company already has journals or documents in it');

      // Restating the same values is not a change, and other fields still change.
      const same = await call(app, 'PATCH', `/entities/${T.entityId}`, { token: admin, body: { baseCurrency: 'USD', fiscalYearStart: 1, taxId: 'TX-9' } });
      expect(same.status).toBe(200);
      expect((await data.owner.query('SELECT base_currency, tax_id FROM legal_entity WHERE id = $1', [T.entityId])).rows[0])
        .toEqual({ base_currency: 'USD', tax_id: 'TX-9' });
    });
  });

  describe('branches', () => {
    it('creates, lists and reads a branch of the company', async () => {
      const created = await call(app, 'POST', `/entities/${T.entityId}/branches`, {
        token: admin, body: { name: 'Beirut', nameAr: 'بيروت', address: { city: 'Beirut' } },
      });
      expect(created.status).toBe(201);
      expect(created.body).toMatchObject({ name: 'Beirut', nameAr: 'بيروت', isActive: true });

      const list = await call(app, 'GET', `/entities/${T.entityId}/branches`, { token: clerk });
      expect(list.status).toBe(200);
      expect(list.body.branches.map((b: { name: string }) => b.name)).toEqual(['Beirut']);

      const one = await call(app, 'GET', `/entities/${T.entityId}/branches/${created.body.id}`, { token: clerk });
      expect(one.status).toBe(200);
      expect(one.body).toMatchObject({ name: 'Beirut', address: { city: 'Beirut' } });

      // Not found through another company, nor by another tenant.
      expect((await call(app, 'GET', `/entities/${fresh}/branches/${created.body.id}`, { token: admin })).status).toBe(404);
      expect((await call(app, 'GET', `/entities/${T.entityId}/branches/${created.body.id}`, { token: outsider })).status).not.toBe(200);
      expect((await call(app, 'POST', `/entities/${T.entityId}/branches`, { token: chief, body: { name: 'X' } })).status).toBe(403);
    });
  });

  describe('departments, cost centres and profit centres', () => {
    const ids: Record<string, string> = {};

    it('creates each kind, with a code used once per company', async () => {
      for (const [path, code] of [['departments', 'FIN'], ['cost_centers', 'CC-1'], ['profit_centers', 'PC-1']] as const) {
        const res = await call(app, 'POST', `/entities/${T.entityId}/${path}`, { token: chief, body: { name: `${path} one`, code } });
        expect(res.status, path).toBe(201);
        expect(res.body).toMatchObject({ name: `${path} one`, code, nameAr: null });
        ids[path] = res.body.id;

        const again = await call(app, 'POST', `/entities/${T.entityId}/${path}`, { token: chief, body: { name: 'Again', code } });
        expect(again.status, path).toBe(409);
        expect(again.body.error).toMatch(new RegExp(`code ${code} is already used`));

        if (path !== 'departments') {
          const uncoded = await call(app, 'POST', `/entities/${T.entityId}/${path}`, { token: chief, body: { name: 'No code' } });
          expect(uncoded.status, path).toBe(400);
          expect(uncoded.body.error).toMatch(/needs a code/);
        } else {
          // Departments may go without a code, any number of them.
          expect((await call(app, 'POST', `/entities/${T.entityId}/${path}`, { token: chief, body: { name: 'No code 1' } })).status).toBe(201);
          expect((await call(app, 'POST', `/entities/${T.entityId}/${path}`, { token: chief, body: { name: 'No code 2' } })).status).toBe(201);
        }

        // Another company may use the same code.
        expect((await call(app, 'POST', `/entities/${fresh}/${path}`, { token: chief, body: { name: 'Elsewhere', code } })).status, path).toBe(201);
      }
    });

    it('links a cost centre and a sub-department to a department of the same company only', async () => {
      const cc = await call(app, 'POST', `/entities/${T.entityId}/cost_centers`, { token: chief, body: { name: 'Payroll desk', code: 'CC-2', departmentId: ids['departments'] } });
      expect(cc.status).toBe(201);
      const sub = await call(app, 'POST', `/entities/${T.entityId}/departments`, { token: chief, body: { name: 'Treasury', departmentId: ids['departments'] } });
      expect(sub.status).toBe(201);

      expect((await call(app, 'GET', `/entities/${T.entityId}/cost_centers/${cc.body.id}`, { token: clerk })).body.departmentId).toBe(ids['departments']);
      expect((await call(app, 'GET', `/entities/${T.entityId}/departments/${sub.body.id}`, { token: clerk })).body.departmentId).toBe(ids['departments']);

      const foreign = await call(app, 'POST', `/entities/${fresh}/cost_centers`, { token: chief, body: { name: 'X', code: 'CC-3', departmentId: ids['departments'] } });
      expect(foreign.status).toBe(400);
      expect(foreign.body.error).toBe("The department is not one of this company's departments");
      const profit = await call(app, 'POST', `/entities/${T.entityId}/profit_centers`, { token: chief, body: { name: 'X', code: 'PC-2', departmentId: ids['departments'] } });
      expect(profit.status).toBe(400);
      expect(profit.body.error).toBe('Profit centres have no department');
    });

    it('lists and reads each kind, and only those allowed create them', async () => {
      for (const path of ['departments', 'cost_centers', 'profit_centers']) {
        const list = await call(app, 'GET', `/entities/${T.entityId}/${path}`, { token: clerk });
        expect(list.status, path).toBe(200);
        expect(list.body.items[0]).toMatchObject({ name: `${path} one`, isActive: true });

        const one = await call(app, 'GET', `/entities/${T.entityId}/${path}/${ids[path]}`, { token: clerk });
        expect(one.status, path).toBe(200);
        expect(one.body).toMatchObject({ id: ids[path], departmentId: null });

        expect((await call(app, 'GET', `/entities/${fresh}/${path}/${ids[path]}`, { token: clerk })).status, path).toBe(404);
        expect((await call(app, 'POST', `/entities/${T.entityId}/${path}`, { token: clerk, body: { name: 'X' } })).status, path).toBe(403);
      }
    });
  });
});
