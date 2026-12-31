import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { TestData, call, integrationEnabled, login, startApp, type TestTenant } from '../../test/fixtures.js';

/** Customers and suppliers added without a code take the next code of the company's series. */
describe.skipIf(!integrationEnabled)('customer and supplier codes', () => {
  let app: FastifyInstance;
  let data: TestData;
  let T: TestTenant;
  let admin: string;
  const add = (kind: 'customers' | 'suppliers', code: string) =>
    call(app, 'POST', `/entities/${T.entityId}/${kind}`, { token: admin, body: { code, name: `Party ${code || 'numbered'}` } });

  beforeAll(async () => {
    app = await startApp();
    data = new TestData();
    T = await data.tenant('party-numbering');
    admin = (await login(app, (await data.user('pn-admin', { tenant: T, role: 'tenant_admin' })).email)).accessToken;
  });

  afterAll(async () => {
    await data?.cleanup();
    await app?.close();
  });

  for (const [kind, type, prefix] of [['customers', 'CUSTOMER', 'C'], ['suppliers', 'SUPPLIER', 'S']] as const) {
    it(`numbers ${kind} left without a code, skipping codes already used`, async () => {
      await call(app, 'DELETE', `/entities/${T.entityId}/document-series/${type}`, { token: admin });
      const none = await add(kind, '');
      expect(none.status).toBe(400);
      expect(none.body.code).toBe(`${kind.slice(0, -1)}_code_needed`);
      expect((await add(kind, `${prefix}0002`)).status).toBe(201);
      expect((await call(app, 'PUT', `/entities/${T.entityId}/document-series/${type}`, { token: admin, body: { prefix, nextNumber: 1, digits: 4 } })).status).toBe(200);
      const first = await add(kind, '');
      expect(first.status, JSON.stringify(first.body)).toBe(201);
      expect(first.body.code).toBe(`${prefix}0001`);
      expect((await add(kind, '')).body.code).toBe(`${prefix}0003`);
      const twice = await add(kind, `${prefix}0001`);
      expect(twice.status).toBe(409);
      expect(twice.body.code).toBe(`${kind.slice(0, -1)}_code_used`);
    });
  }
});
