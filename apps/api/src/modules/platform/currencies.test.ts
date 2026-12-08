import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { TestData, call, integrationEnabled, login, startApp, type TestTenant } from '../../test/fixtures.js';

describe.skipIf(!integrationEnabled)('/platform/currencies', () => {
  let app: FastifyInstance;
  let data: TestData;
  let T: TestTenant;
  let operator: string;
  let admin: string;
  // A code ISO has not assigned (XQ.), not yet in the catalogue, so the test removes only what it added.
  let code = '';
  let created = false;

  beforeAll(async () => {
    app = await startApp();
    data = new TestData();
    T = await data.tenant('cur-platform');
    operator = (await login(app, (await data.user('cur-operator', { tenant: T, role: 'platform_operator' })).email)).accessToken;
    admin = (await login(app, (await data.user('cur-admin', { tenant: T, role: 'tenant_admin' })).email)).accessToken;
    const taken = new Set((await data.owner.query(`SELECT trim(code) AS code FROM currency WHERE code LIKE 'XQ%'`)).rows.map((r) => r.code));
    const free = [...'ABCDEFGHIJKLMNOPQRSTUVWXYZ'].map((l) => `XQ${l}`).filter((c) => !taken.has(c));
    code = free[Math.floor(Math.random() * free.length)]!;
  });

  afterAll(async () => {
    if (created) {
      await data.owner.query('DELETE FROM tenant_currency WHERE currency_code = $1', [code]);
      await data.owner.query('DELETE FROM currency WHERE code = $1', [code]);
    }
    await data?.cleanup();
    await app?.close();
  });

  const companyView = async () => (await call(app, 'GET', `/currencies/${code}`, { token: admin }));

  it('is for platform operators only', async () => {
    expect((await call(app, 'GET', '/platform/currencies', { token: admin })).status).toBe(403);
    expect((await call(app, 'POST', '/platform/currencies', { token: admin, body: { code, nameEn: 'Test' } })).status).toBe(403);
    expect((await call(app, 'PATCH', '/platform/currencies/USD', { token: admin, body: { nameEn: 'Renamed' } })).status).toBe(403);
  });

  it('lists the whole catalogue with how many companies use each currency', async () => {
    const res = await call(app, 'GET', '/platform/currencies', { token: operator });
    expect(res.status).toBe(200);
    const usd = res.body.currencies.find((c: { code: string }) => c.code === 'USD');
    expect(usd).toMatchObject({ code: 'USD', isActive: true });
    expect(usd.companies).toBeGreaterThan(0);
    expect(usd.entities).toBeGreaterThan(0);
  });

  it('adds a currency that companies can then choose', async () => {
    const res = await call(app, 'POST', '/platform/currencies', {
      token: operator, body: { code: code.toLowerCase(), nameEn: 'Test currency', symbol: 'T$', minorUnits: 3, precision: 6 },
    });
    expect(res.status).toBe(201);
    created = true;
    expect(res.body).toEqual({
      code, nameEn: 'Test currency', nameAr: null, symbol: 'T$', minorUnits: 3, precision: 6, isActive: true, companies: 0, entities: 0,
    });
    expect((await call(app, 'POST', '/platform/currencies', { token: operator, body: { code, nameEn: 'Again' } })).status).toBe(409);

    expect((await companyView()).body).toMatchObject({ code, enabled: false });
    expect((await call(app, 'PUT', `/currencies/${code}`, { token: admin, body: { enabled: true } })).status).toBe(200);
    expect((await companyView()).body.enabled).toBe(true);
  });

  it("renames a currency, but keeps a used currency's decimals", async () => {
    const renamed = await call(app, 'PATCH', `/platform/currencies/${code}`, { token: operator, body: { nameEn: 'Test dollar', nameAr: 'دولار' } });
    expect(renamed.status).toBe(200);
    expect(renamed.body).toMatchObject({ nameEn: 'Test dollar', nameAr: 'دولار', companies: 1 });

    const decimals = await call(app, 'PATCH', `/platform/currencies/${code}`, { token: operator, body: { minorUnits: 2 } });
    expect(decimals.status).toBe(409);
    expect(decimals.body.error).toMatch(/decimals stay/);
    expect((await call(app, 'PATCH', `/platform/currencies/${code}`, { token: operator, body: {} })).status).toBe(400);
    expect((await call(app, 'PATCH', '/platform/currencies/ZZZ', { token: operator, body: { nameEn: 'x' } })).status).toBe(404);
  });

  it("deactivates a currency, taking it out of companies' choice, but never an entity's base currency", async () => {
    const usd = await call(app, 'PATCH', '/platform/currencies/USD', { token: operator, body: { isActive: false } });
    expect(usd.status).toBe(409);
    expect(usd.body.error).toMatch(/base currency/);

    const off = await call(app, 'PATCH', `/platform/currencies/${code}`, { token: operator, body: { isActive: false } });
    expect(off.status).toBe(200);
    expect(off.body.isActive).toBe(false);
    expect((await companyView()).body).toMatchObject({ isActive: false, enabled: false });
    const listed = (await call(app, 'GET', '/currencies', { token: admin })).body.currencies.map((c: { code: string }) => c.code);
    expect(listed).not.toContain(code);
    expect((await call(app, 'PUT', `/currencies/${code}`, { token: admin, body: { enabled: true } })).status).toBe(400);
  });
});
