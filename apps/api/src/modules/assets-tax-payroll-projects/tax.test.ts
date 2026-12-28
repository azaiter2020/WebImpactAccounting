import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { TestData, call, integrationEnabled, login, startApp, type TestTenant } from '../../test/fixtures.js';

describe.skipIf(!integrationEnabled)('tax transactions and the tax summary', () => {
  let app: FastifyInstance;
  let data: TestData;
  let T: TestTenant;
  let U: TestTenant;
  let chief: string;
  let auditor: string;
  let clerk: string;
  let outsider: string;
  let vat: string;
  let wht: string;
  let ended: string;
  let theirs: string;

  beforeAll(async () => {
    app = await startApp();
    data = new TestData();
    T = await data.tenant('tax');
    U = await data.tenant('tax-other');
    chief = (await login(app, (await data.user('tax-chief', { tenant: T, role: 'chief_accountant' })).email)).accessToken;
    auditor = (await login(app, (await data.user('tax-auditor', { tenant: T, role: 'auditor' })).email)).accessToken;
    clerk = (await login(app, (await data.user('tax-clerk', { tenant: T, role: 'ar_clerk' })).email)).accessToken;
    outsider = (await login(app, (await data.user('tax-outsider', { tenant: U, role: 'tenant_admin' })).email)).accessToken;
    const code = async (token: string, entityId: string, body: object) => {
      const res = await call(app, 'POST', `/entities/${entityId}/tax-codes`, { token, body: { nameEn: 'Code', effectiveFrom: '2026-01-01', ...body } });
      expect(res.status, JSON.stringify(res.body)).toBe(201);
      return res.body.id as string;
    };
    vat = await code(chief, T.entityId, { code: 'VAT11', rate: 11, type: 'VAT', reportingBox: 'B1' });
    wht = await code(chief, T.entityId, { code: 'WHT7', rate: 7.5, type: 'WHT' });
    ended = await code(chief, T.entityId, { code: 'OLD', rate: 10, type: 'VAT', effectiveFrom: '2025-01-01', effectiveTo: '2025-12-31' });
    theirs = await code(outsider, U.entityId, { code: 'VAT11', rate: 11, type: 'VAT' });
  });

  afterAll(async () => {
    await app?.close();
    await data?.cleanup();
  });

  const record = (body: object, token = chief) => call(app, 'POST', `/entities/${T.entityId}/tax-transactions`, {
    token, body: { taxCodeId: vat, transactionDate: '2026-03-10', documentType: 'SALE', taxableAmount: 100, taxAmount: 11, direction: 'OUTPUT', idempotencyKey: randomUUID(), ...body },
  });

  it('records a transaction once per key and sums it by direction and by tax code', async () => {
    const key = randomUUID();
    const first = await record({ idempotencyKey: key, documentNumber: 'INV-1' });
    expect(first.status).toBe(201);
    expect((await record({ idempotencyKey: key })).body.id).toBe(first.body.id);
    expect((await record({ transactionDate: '2026-04-02', taxableAmount: 200, taxAmount: 22 })).status).toBe(201);
    expect((await record({ taxCodeId: wht, documentType: 'PAYMENT', direction: 'WHT', taxableAmount: 1000, taxAmount: 75 })).status).toBe(201);

    const all = await call(app, 'GET', `/entities/${T.entityId}/tax-summary`, { token: auditor });
    expect(all.status).toBe(200);
    expect(all.body.summary.map((r: { direction: string; tax_amount: string }) => [r.direction, Number(r.tax_amount)])).toEqual([['OUTPUT', 33], ['WHT', 75]]);
    expect(all.body.byCode.find((r: { tax_code: string }) => r.tax_code === 'VAT11'))
      .toMatchObject({ direction: 'OUTPUT', reporting_box: 'B1', transactions: 2 });

    const march = await call(app, 'GET', `/entities/${T.entityId}/tax-summary?dateFrom=2026-03-01&dateTo=2026-03-31`, { token: auditor });
    expect(march.body.summary.map((r: { direction: string; taxable_amount: string }) => [r.direction, Number(r.taxable_amount)])).toEqual([['OUTPUT', 100], ['WHT', 1000]]);
  });

  it("refuses another company's tax code, an ended one, and an inactive one", async () => {
    const foreign = await record({ taxCodeId: theirs });
    expect(foreign.status).toBe(400);
    expect(foreign.body.code).toBe('record_other_company');

    const old = await record({ taxCodeId: ended });
    expect(old.status).toBe(400);
    expect(old.body).toMatchObject({ code: 'tax_code_not_in_effect', details: { code: 'OLD', day: '2026-03-10' } });
    expect((await record({ taxCodeId: ended, transactionDate: '2025-06-30' })).status).toBe(201);

    await data.owner.query('UPDATE tax_code SET is_active = false WHERE id = $1', [wht]);
    try {
      expect((await record({ taxCodeId: wht, direction: 'WHT' })).body.code).toBe('tax_code_inactive');
    } finally {
      await data.owner.query('UPDATE tax_code SET is_active = true WHERE id = $1', [wht]);
    }
  });

  it('refuses dates it cannot read, and a window that ends before it starts', async () => {
    expect((await call(app, 'GET', `/entities/${T.entityId}/tax-summary?dateFrom=March`, { token: auditor })).status).toBe(400);
    expect((await call(app, 'GET', `/entities/${T.entityId}/tax-summary?dateFrom=2026-04-01&dateTo=2026-03-01`, { token: auditor })).status).toBe(400);
  });

  it('lets only those allowed record or read tax, and only in their own company', async () => {
    expect((await record({}, clerk)).status).toBe(403);
    expect((await record({}, auditor)).status).toBe(403);
    expect((await call(app, 'GET', `/entities/${T.entityId}/tax-summary`, { token: clerk })).status).toBe(403);
    expect((await call(app, 'GET', `/entities/${T.entityId}/tax-summary`, { token: outsider })).status).toBe(404);
  });
});
