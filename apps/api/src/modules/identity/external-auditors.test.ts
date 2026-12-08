import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { TestData, call, decodeJwt, integrationEnabled, login, startApp, type TestTenant } from '../../test/fixtures.js';
import { EXTERNAL_AUDITOR_ROLE_ID, endDateProblem, expiresAt, latestEndDate } from './external-auditors.js';

const APPROVE = 'organization.period.reopen_approve_external_auditor';

describe('engagement dates', () => {
  it('end within a year, and access lasts through the end date', () => {
    expect(latestEndDate('2026-12-08')).toBe('2027-12-09');
    expect(endDateProblem('2026-12-08', '2026-12-08')).toBeNull();
    expect(endDateProblem('2027-12-09', '2026-12-08')).toBeNull();
    expect(endDateProblem('2026-12-07', '2026-12-08')).toBe('The end date is in the past');
    expect(endDateProblem('2027-12-10', '2026-12-08')).toMatch(/at most 366 days ahead/);
    expect(expiresAt('2027-03-31').toISOString()).toBe('2027-04-01T00:00:00.000Z');
  });
});

describe.skipIf(!integrationEnabled)('external auditor assignments', () => {
  let app: FastifyInstance;
  let data: TestData;
  let T: TestTenant;
  let U: TestTenant;
  const users: Record<string, { id: string; email: string; token?: string }> = {};
  const inDays = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);

  const assign = (who: string, userId: string, body: object = { endDate: inDays(90) }) =>
    call(app, 'PUT', `/external-auditors/${userId}`, { token: users[who]!.token, body });
  const roleId = async (name: string) =>
    (await data.owner.query('SELECT id FROM role WHERE name = $1 AND tenant_id IS NULL', [name])).rows[0].id;

  beforeAll(async () => {
    app = await startApp();
    data = new TestData();
    T = await data.tenant('ext-aud');
    U = await data.tenant('ext-aud-other');
    for (const [who, tenant, role] of [
      ['admin', T, 'tenant_admin'], ['director', T, 'finance_director'], ['accountant', T, 'general_accountant'],
      ['auditor', T, null], ['stranger', U, null],
    ] as const) {
      const user = await data.user(`ext-aud-${who}`, { tenant, ...(role ? { role } : {}), profile: { firstName: 'Ext', lastName: who } });
      users[who] = { ...user, ...(role ? { token: (await login(app, user.email)).accessToken } : {}) };
    }
  });

  afterAll(async () => {
    await app?.close();
    await data?.cleanup();
  });

  it('lets a tenant admin engage an external auditor until an end date', async () => {
    const res = await assign('admin', users['auditor']!.id, { endDate: inDays(90) });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      user: { id: users['auditor']!.id, email: users['auditor']!.email, firstName: 'Ext', lastName: 'auditor' },
      endDate: inDays(90), active: true, grantedBy: { id: users['admin']!.id },
    });

    const claims = decodeJwt((await login(app, users['auditor']!.email)).accessToken);
    expect(claims['roles']).toEqual(['external_auditor']);
    expect(claims['permissions']).toContain(APPROVE);
    expect(claims['permissions']).toContain('accounting.journal.read');
    expect(claims['permissions']).not.toContain('accounting.journal.post');

    // Assigning again renews: still one assignment, with the new end date.
    expect((await assign('admin', users['auditor']!.id, { endDate: inDays(200) })).body.endDate).toBe(inDays(200));
    const list = await call(app, 'GET', '/external-auditors', { token: users['admin']!.token });
    expect(list.body.externalAuditors).toHaveLength(1);
    expect(list.body.externalAuditors[0]).toMatchObject({ user: { id: users['auditor']!.id }, endDate: inDays(200), active: true });
  });

  it('refuses bad dates, strangers, the admin themselves and non-admins', async () => {
    const id = users['accountant']!.id;
    expect((await assign('admin', users['auditor']!.id, { endDate: inDays(-1) })).body.error).toBe('The end date is in the past');
    expect((await assign('admin', users['auditor']!.id, { endDate: inDays(400) })).status).toBe(400);
    expect((await assign('admin', users['auditor']!.id, { endDate: '31/12/2027' })).status).toBe(400);
    expect((await assign('admin', users['stranger']!.id)).status).toBe(404);
    expect((await assign('admin', randomUUID())).status).toBe(404);
    expect((await assign('admin', users['admin']!.id)).body.error).toBe('You cannot make yourself the external auditor');
    expect((await assign('director', id)).status).toBe(403);
    expect((await call(app, 'DELETE', `/external-auditors/${users['auditor']!.id}`, { token: users['director']!.token })).status).toBe(403);
  });

  it('keeps the external auditor independent of every other role', async () => {
    // Someone with a role here cannot be the external auditor...
    const refused = await assign('admin', users['accountant']!.id);
    expect(refused.status).toBe(409);
    expect(refused.body.error).toBe('An external auditor must hold no other role; this user holds general_accountant');

    // ...the role is not handed out through the user's roles...
    const patch = (userId: string, roles: string[]) =>
      call(app, 'PATCH', `/users/${userId}`, { token: users['admin']!.token, body: { roles } });
    expect((await patch(users['accountant']!.id, [EXTERNAL_AUDITOR_ROLE_ID])).body.error).toBe('Assign external auditors through /external-auditors');

    // ...and the external auditor gets no other role while engaged; clearing roles keeps the engagement.
    expect((await patch(users['auditor']!.id, [await roleId('general_accountant')])).status).toBe(409);
    expect((await patch(users['auditor']!.id, [])).body.roles).toEqual(['external_auditor']);
  });

  it('ends an engagement, and stops counting it once it expires', async () => {
    const id = users['auditor']!.id;
    const token = users['admin']!.token;
    expect((await call(app, 'DELETE', `/external-auditors/${id}`, { token })).status).toBe(204);
    expect((await call(app, 'DELETE', `/external-auditors/${id}`, { token })).status).toBe(404);
    expect((await call(app, 'GET', '/external-auditors', { token })).body.externalAuditors).toEqual([]);

    expect((await assign('admin', id)).status).toBe(200);
    await data.owner.query(
      `UPDATE role_assignment SET expires_at = now() - interval '1 minute' WHERE user_id = $1 AND role_id = $2`, [id, EXTERNAL_AUDITOR_ROLE_ID]
    );
    expect((await call(app, 'GET', '/external-auditors', { token })).body.externalAuditors[0]).toMatchObject({ active: false });
    // An expired engagement neither signs in with the capacity nor blocks other roles.
    expect(decodeJwt((await login(app, users['auditor']!.email)).accessToken)['permissions']).not.toContain(APPROVE);
    expect((await call(app, 'PATCH', `/users/${id}`, { token, body: { roles: [await roleId('auditor')] } })).status).toBe(200);
    // Back to independence: an auditor role now blocks a new engagement.
    expect((await assign('admin', id)).status).toBe(409);
  });

  it('keeps other tenants\' engagements apart', async () => {
    const other = await data.user('ext-aud-other-admin', { tenant: U, role: 'tenant_admin' });
    const token = (await login(app, other.email)).accessToken;
    expect((await call(app, 'GET', '/external-auditors', { token })).body.externalAuditors).toEqual([]);
    expect((await call(app, 'PUT', `/external-auditors/${users['auditor']!.id}`, { token, body: { endDate: inDays(30) } })).status).toBe(404);
  });
});
