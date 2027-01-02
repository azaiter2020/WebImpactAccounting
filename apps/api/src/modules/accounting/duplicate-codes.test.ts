import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { TestData, call, integrationEnabled, login, startApp, type TestTenant } from '../../test/fixtures.js';

describe.skipIf(!integrationEnabled)('codes used twice, and posting rules', () => {
  let app: FastifyInstance;
  let data: TestData;
  let T: TestTenant;
  let token: string;

  beforeAll(async () => {
    app = await startApp();
    data = new TestData();
    T = await data.tenant('dup-codes');
    token = (await login(app, (await data.user('dup-admin', { tenant: T, role: 'tenant_admin' })).email)).accessToken;
  });
  afterAll(async () => {
    await data?.cleanup();
    await app?.close();
  });

  it('answers a code already used as a conflict, not a server error', async () => {
    const bodies: Array<[string, object, string?]> = [
      [`/entities/${T.entityId}/accounts`, { code: '6000', name: 'Rent', nameAr: 'إيجار', accountType: 'EXPENSE', normalBalance: 'DEBIT', activeFrom: '2026-01-01' }],
      ['/roles', { name: 'Store keeper' }, 'role_name_used'],
      ['/reports/definitions', { code: 'R-1', name: 'Report', reportType: 'STATEMENT', legalEntityId: T.entityId, layout: { statement: 'balance-sheet' } }],
      [`/entities/${T.entityId}/posting-rules`, { eventType: 'invoice', version: '1', effectiveFrom: '2026-01-01', accountResolution: [] }],
    ];
    for (const [path, body, code = 'already_exists'] of bodies) {
      const first = await call(app, 'POST', path, { token, body });
      expect(first.status, `${path} ${JSON.stringify(first.body)}`).toBe(201);
      const second = await call(app, 'POST', path, { token, body });
      expect([second.status, second.body.code], path).toEqual([409, code]);
    }
  });

  it('lists the posting rules it made', async () => {
    const res = await call(app, 'GET', `/entities/${T.entityId}/posting-rules`, { token });
    expect(res.status).toBe(200);
    expect(res.body.rules).toEqual([expect.objectContaining({ eventType: 'invoice', version: '1', effectiveFrom: '2026-01-01', effectiveTo: null, isActive: true })]);
  });
});
