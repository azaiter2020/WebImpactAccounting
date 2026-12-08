import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { TestData, call, integrationEnabled, login, startApp, type TestTenant } from '../test/fixtures.js';
import { RequestValidationError, parseRequest } from './request-validation.js';

describe('parseRequest', () => {
  const schema = z.object({ name: z.string().min(1), amount: z.number().min(0).default(0) });

  it('returns the parsed data, defaults applied', () => {
    expect(parseRequest(schema, { name: 'a' })).toEqual({ name: 'a', amount: 0 });
  });

  it('throws a 400 RequestValidationError listing every issue', () => {
    try {
      parseRequest(schema, { name: '', amount: -1 });
      expect.unreachable();
    } catch (error) {
      expect(error).toBeInstanceOf(RequestValidationError);
      const e = error as RequestValidationError;
      expect(e.statusCode).toBe(400);
      expect(e.issues.map((i) => i.path)).toEqual(['name', 'amount']);
      expect(e.message).toMatch(/^name: .+; amount: .+$/);
    }
  });

  it('names the part of the request when the issue has no path', () => {
    expect(() => parseRequest(schema, undefined, 'query')).toThrow(/^query: /);
  });
});

describe.skipIf(!integrationEnabled)('invalid requests', () => {
  let app: FastifyInstance;
  let data: TestData;
  let T: TestTenant;
  let token: string;

  beforeAll(async () => {
    app = await startApp();
    data = new TestData();
    T = await data.tenant('bad-requests');
    token = (await login(app, (await data.user('bad-admin', { tenant: T, role: 'tenant_admin' })).email)).accessToken;
  });

  afterAll(async () => {
    await data?.cleanup();
    await app?.close();
  });

  // One route of each module that validated with schema.parse and answered 500.
  it.each([
    ['ar-ap-cash', () => `/entities/${T.entityId}/customers`, { name: 42 }],
    ['sales-procurement-inventory', () => `/entities/${T.entityId}/warehouses`, {}],
    ['consolidation-reporting-integrations', () => '/consolidation/groups', { name: '' }],
    ['assets-tax-payroll-projects', () => `/entities/${T.entityId}/asset-categories`, { code: 'X', usefulLifeMonths: -3 }],
  ])('%s answers a bad body with 400 and the issues', async (_module, path, body) => {
    const res = await call(app, 'POST', path(), { token, body });
    expect(res.status).toBe(400);
    expect(typeof res.body.error).toBe('string');
    expect(res.body.issues.length).toBeGreaterThan(0);
    expect(res.body.issues[0]).toEqual({ path: expect.any(String), message: expect.any(String) });
  });

  it('answers a bad query or path with 400', async () => {
    expect((await call(app, 'GET', '/reports/runs?limit=0', { token })).body.issues[0].path).toBe('limit');
    expect((await call(app, 'GET', '/reports/runs/not-a-uuid', { token })).status).toBe(400);
  });
});
