import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { PASSWORD, TestData, call, integrationEnabled, login, startApp, type TestTenant } from '../../test/fixtures.js';
import { sendInvitation } from '../identity/password-reset-link.js';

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

  describe('first administrator', () => {
    let fresh: string;
    let operatorId: string;
    const invite = (tenantId: string, body: object, token = operator) => tenants(`/${tenantId}/first-administrator`, 'POST', body, token);
    const latestLink = async (userId: string) => {
      const row = (await data.owner.query(
        `SELECT to_address, body_text FROM email_message WHERE user_id = $1 AND kind = 'user_invitation' ORDER BY created_at DESC LIMIT 1`, [userId]
      )).rows[0];
      return { to: row?.to_address as string | undefined, token: /#token=([A-Za-z0-9_-]+)/.exec(row?.body_text ?? '')?.[1] };
    };

    beforeAll(async () => {
      const created = await tenants('', 'POST', { name: 'Cedar Onboarding' });
      fresh = created.body.id;
      data.adoptTenant(fresh);
      operatorId = (await data.owner.query(`SELECT user_id FROM role_assignment WHERE tenant_id = $1 AND role_id = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaa0001'`, [T.tenantId])).rows[0].user_id;
    });

    type Listed = { id: string; members: number; awaitingFirstAdministrator: boolean };
    const tenantList = async (): Promise<Listed[]> => {
      const all: Listed[] = [];
      let cursor: string | null = null;
      do {
        const page = (await tenants(`?limit=100${cursor ? `&cursor=${cursor}` : ''}`)).body;
        all.push(...page.tenants);
        cursor = page.nextCursor;
      } while (cursor);
      return all;
    };

    it('lists how many members each tenant has', async () => {
      const all = await tenantList();
      expect(all.find((t) => t.id === fresh)?.members).toBe(0);
      expect(all.find((t) => t.id === U.tenantId)?.members).toBe(1);
      expect(all.find((t) => t.id === U.tenantId)).toMatchObject({ awaitingFirstAdministrator: false });
    });

    it('is for platform operators with the lifecycle permission only', async () => {
      expect((await invite(fresh, { email: data.email('fa-x'), firstName: 'A', lastName: 'B' }, admin)).status).toBe(403);
    });

    it('invites the first administrator of an empty tenant, who then signs in as its tenant admin', async () => {
      const email = data.email('fa-first');
      const res = await invite(fresh, { email: email.toUpperCase(), firstName: 'Maya', lastName: 'Khoury', language: 'ar' });
      expect(res.status).toBe(201);
      expect(res.body).toEqual({ userId: expect.any(String), email, resent: false });
      data.trackUser(res.body.userId);
      const roles = (await data.owner.query(
        `SELECT r.name, m.status, m.invited_by FROM role_assignment ra JOIN role r ON r.id = ra.role_id
         JOIN membership m ON m.user_id = ra.user_id AND m.tenant_id = ra.tenant_id WHERE ra.user_id = $1 AND ra.tenant_id = $2`,
        [res.body.userId, fresh]
      )).rows;
      expect(roles).toEqual([{ name: 'tenant_admin', status: 'ACTIVE', invited_by: operatorId }]);
      expect((await data.owner.query(`SELECT 1 FROM email_message WHERE user_id = $1 AND kind = 'user_invitation' AND subject LIKE 'دعوة إلى Cedar Onboarding%'`, [res.body.userId])).rows).toHaveLength(1);

      // Lost the email: the operator sends it again to the same person, until they choose a password.
      const again = await invite(fresh, { email, firstName: 'Maya', lastName: 'Khoury' });
      expect(again.status).toBe(201);
      expect(again.body).toMatchObject({ userId: res.body.userId, resent: true });
      expect((await tenantList()).find((t) => t.id === fresh)).toMatchObject({ members: 1, awaitingFirstAdministrator: true });

      // Anyone else is the tenant's own business.
      const other = await invite(fresh, { email: data.email('fa-second'), firstName: 'Sami', lastName: 'Aoun' });
      expect(other.status).toBe(409);
      expect(other.body.code).toBe('tenant_has_members');

      // Choosing a password through the invitation, then signing in to the tenant as its administrator.
      expect(await sendInvitation(app.pg.system, res.body.userId, fresh, operatorId)).toBe(true);
      const link = await latestLink(res.body.userId);
      expect(link.to).toBe(email);
      expect((await call(app, 'POST', '/password/reset', { body: { token: link.token, newPassword: 'Olive-lamp-river-31' } })).status).toBe(200);
      const signedIn = await call(app, 'POST', '/login', { body: { email, password: 'Olive-lamp-river-31' } });
      expect(signedIn.status).toBe(200);
      const me = await call(app, 'GET', '/me', { token: signedIn.body.accessToken });
      expect(me.body.roles).toContain('tenant_admin');

      // With a password chosen there is nothing to send again.
      expect((await invite(fresh, { email, firstName: 'Maya', lastName: 'Khoury' })).body.code).toBe('tenant_has_members');
      expect((await tenantList()).find((t) => t.id === fresh)).toMatchObject({ members: 1, awaitingFirstAdministrator: false });
      expect((await tenants(`/${fresh}`)).status).toBe(200);
    });

    it('refuses an address already in use, a tenant that is not active, and an unknown tenant', async () => {
      const empty = await tenants('', 'POST', { name: 'Empty Onboarding' });
      data.adoptTenant(empty.body.id);
      const taken = await invite(empty.body.id, { email: customer.email, firstName: 'C', lastName: 'D' });
      expect(taken.status).toBe(409);
      expect(taken.body.code).toBe('email_registered');
      expect((await tenants(`/${empty.body.id}`, 'PATCH', { status: 'SUSPENDED' })).status).toBe(200);
      const suspended = await invite(empty.body.id, { email: data.email('fa-suspended'), firstName: 'E', lastName: 'F' });
      expect(suspended.status).toBe(409);
      expect(suspended.body).toMatchObject({ code: 'tenant_not_active', details: { status: 'SUSPENDED' } });
      expect((await invite('00000000-0000-4000-8000-000000000000', { email: data.email('fa-none'), firstName: 'G', lastName: 'H' })).status).toBe(404);
    });
  });
});
