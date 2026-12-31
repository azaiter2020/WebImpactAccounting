import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { TestData, call, integrationEnabled, login, startApp, type TestTenant } from '../../test/fixtures.js';

/** Items added without a code take the next code of the company's item series. */
describe.skipIf(!integrationEnabled)('item codes', () => {
  let app: FastifyInstance;
  let data: TestData;
  let T: TestTenant;
  let admin: string;
  const add = (code: string) => call(app, 'POST', `/entities/${T.entityId}/items`, { token: admin, body: { code, name: `Item ${code || 'numbered'}`, baseUomCode: 'EA', itemType: 'SERVICE' } });

  beforeAll(async () => {
    app = await startApp();
    data = new TestData();
    T = await data.tenant('item-numbering');
    admin = (await login(app, (await data.user('in-admin', { tenant: T, role: 'tenant_admin' })).email)).accessToken;
  });

  afterAll(async () => {
    await data?.cleanup();
    await app?.close();
  });

  it('refuses an empty code without a series, then codes from the series and skips codes already used', async () => {
    await call(app, 'DELETE', `/entities/${T.entityId}/document-series/ITEM`, { token: admin });
    const none = await add('');
    expect(none.status).toBe(400);
    expect(none.body.code).toBe('item_code_needed');
    expect((await add('IT-002')).status).toBe(201);
    expect((await call(app, 'PUT', `/entities/${T.entityId}/document-series/ITEM`, { token: admin, body: { prefix: 'IT-', nextNumber: 1, digits: 3 } })).status).toBe(200);
    const first = await add('');
    expect(first.status, JSON.stringify(first.body)).toBe(201);
    expect(first.body.code).toBe('IT-001');
    expect((await add('')).body.code).toBe('IT-003');
    const twice = await add('IT-001');
    expect(twice.status).toBe(409);
    expect(twice.body).toMatchObject({ code: 'item_code_taken', details: { code: 'IT-001' } });
  });
});
