import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { TestData, call, integrationEnabled, login, startApp, type TestTenant } from '../../test/fixtures.js';

/** Employees added without a number take the next number of the company's employee series. */
describe.skipIf(!integrationEnabled)('employee numbering', () => {
  let app: FastifyInstance;
  let data: TestData;
  let T: TestTenant;
  let admin: string;
  let officer: string;
  const add = (employeeNumber: string, token = officer) => call(app, 'POST', `/entities/${T.entityId}/payroll-employees`, {
    token, body: { employeeNumber, firstName: 'Rana', lastName: 'Haddad', contractStartDate: '2026-01-01', grossSalary: 1000 },
  });

  beforeAll(async () => {
    app = await startApp();
    data = new TestData();
    T = await data.tenant('employee-numbering');
    admin = (await login(app, (await data.user('en-admin', { tenant: T, role: 'tenant_admin' })).email)).accessToken;
    officer = (await login(app, (await data.user('en-officer', { tenant: T, role: 'payroll_officer' })).email)).accessToken;
  });

  afterAll(async () => {
    await data?.cleanup();
    await app?.close();
  });

  it('refuses an empty number without a series, then numbers from the series and skips numbers already used', async () => {
    await call(app, 'DELETE', `/entities/${T.entityId}/document-series/EMPLOYEE`, { token: admin });
    const none = await add('');
    expect(none.status).toBe(400);
    expect(none.body.code).toBe('employee_number_needed');
    expect((await add('EMP-0001')).status).toBe(201);
    expect((await call(app, 'GET', `/entities/${T.entityId}/document-series`, { token: officer })).status).toBe(200);
    expect((await call(app, 'PUT', `/entities/${T.entityId}/document-series/EMPLOYEE`, { token: admin, body: { prefix: 'EMP-', nextNumber: 2, digits: 4 } })).status).toBe(200);
    expect((await add('EMP-0002')).status).toBe(201);
    const numbered = await add('');
    expect(numbered.status, JSON.stringify(numbered.body)).toBe(201);
    expect(numbered.body.employee_number).toBe('EMP-0003');
    expect((await add('')).body.employee_number).toBe('EMP-0004');
    const twice = await add('EMP-0001');
    expect(twice.status).toBe(409);
    expect(twice.body.code).toBe('employee_number_used');
  });
});
