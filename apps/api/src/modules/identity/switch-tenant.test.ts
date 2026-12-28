import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { TestData, call, decodeJwt, integrationEnabled, login, startApp, type TestTenant } from '../../test/fixtures.js';

describe.skipIf(!integrationEnabled)('choosing the company (GET /me/tenants, POST /me/tenant)', () => {
  let app: FastifyInstance;
  let data: TestData;
  let first: TestTenant;
  let second: TestTenant;
  let stranger: TestTenant;
  let user: { id: string; email: string };

  beforeAll(async () => {
    app = await startApp();
    data = new TestData();
    first = await data.tenant('switch-first');
    second = await data.tenant('switch-second');
    stranger = await data.tenant('switch-stranger');
    // Member of `first` (oldest membership: the login default) as admin, and of `second` as AR clerk.
    user = await data.user('switcher', { tenant: first, role: 'tenant_admin' });
    await data.owner.query(`INSERT INTO membership (user_id, tenant_id, status) VALUES ($1, $2, 'ACTIVE')`, [user.id, second.tenantId]);
    await data.owner.query(
      `INSERT INTO role_assignment (user_id, tenant_id, role_id, scope_type, granted_by)
       SELECT $1, $2, id, 'TENANT', $1 FROM role WHERE name = 'ar_clerk' AND tenant_id IS NULL`,
      [user.id, second.tenantId]
    );
  });

  afterAll(async () => {
    await data?.cleanup();
    await app?.close();
  });

  const tenantName = async (t: TestTenant) => (await data.owner.query('SELECT name FROM tenant WHERE id = $1', [t.tenantId])).rows[0].name as string;

  it('lists the companies the user belongs to, marking the current one', async () => {
    const { accessToken } = await login(app, user.email);
    const res = await call(app, 'GET', '/me/tenants', { token: accessToken });
    expect(res.status).toBe(200);
    const tenants = res.body.tenants as Array<{ id: string; name: string; current: boolean }>;
    expect(tenants.map((t) => t.id).sort()).toEqual([first.tenantId, second.tenantId].sort());
    expect(tenants.find((t) => t.current)?.id).toBe(first.tenantId);
    expect(tenants.find((t) => t.id === second.tenantId)?.name).toBe(await tenantName(second));
  });

  it('switches to another company: new tokens with its roles, the old refresh token stops working', async () => {
    const signedIn = await login(app, user.email);
    const res = await call(app, 'POST', '/me/tenant', { token: signedIn.accessToken, body: { tenantId: second.tenantId } });
    expect(res.status).toBe(200);
    expect(res.body.user.tenantId).toBe(second.tenantId);
    expect(res.body.user.roles).toEqual(['ar_clerk']);
    const claims = decodeJwt(res.body.accessToken);
    expect(claims['tenant_id']).toBe(second.tenantId);
    expect(claims['permissions']).not.toContain('identity.user.read');

    const me = await call(app, 'GET', '/me', { token: res.body.accessToken });
    expect(me.body.tenantId).toBe(second.tenantId);
    expect(me.body.roles).toEqual(['ar_clerk']);

    // Refreshing keeps the chosen company; the refresh token from before the switch no longer
    // refreshes (straight after, it is told to try again with the new one).
    const stale = await call(app, 'POST', '/refresh', { body: { refreshToken: signedIn.refreshToken } });
    expect(stale.status).toBe(409);
    const refreshed = await call(app, 'POST', '/refresh', { body: { refreshToken: res.body.refreshToken } });
    expect(refreshed.status).toBe(200);
    expect(decodeJwt(refreshed.body.accessToken)['tenant_id']).toBe(second.tenantId);

    const audit = await data.owner.query(
      `SELECT tenant_id, result, metadata FROM audit_event WHERE action = 'auth.switch_tenant' AND subject_id = $1 AND result = 'SUCCESS'`,
      [user.id]
    );
    expect(audit.rows).toHaveLength(1);
    expect(audit.rows[0].tenant_id).toBe(second.tenantId);
    expect(audit.rows[0].metadata.fromTenantId).toBe(first.tenantId);
  });

  it('refuses a company the user does not belong to', async () => {
    const { accessToken } = await login(app, user.email);
    const res = await call(app, 'POST', '/me/tenant', { token: accessToken, body: { tenantId: stranger.tenantId } });
    expect(res.status).toBe(403);
  });

  it('leaves out and refuses a company the user was removed from or that is suspended', async () => {
    const { accessToken } = await login(app, user.email);
    await data.owner.query(`UPDATE membership SET status = 'REMOVED', expires_at = NOW() WHERE user_id = $1 AND tenant_id = $2`, [user.id, second.tenantId]);
    try {
      const list = await call(app, 'GET', '/me/tenants', { token: accessToken });
      expect(list.body.tenants.map((t: { id: string }) => t.id)).toEqual([first.tenantId]);
      const res = await call(app, 'POST', '/me/tenant', { token: accessToken, body: { tenantId: second.tenantId } });
      expect(res.status).toBe(403);
    } finally {
      await data.owner.query(`UPDATE membership SET status = 'ACTIVE', expires_at = NULL WHERE user_id = $1 AND tenant_id = $2`, [user.id, second.tenantId]);
    }

    await data.owner.query(`UPDATE tenant SET status = 'SUSPENDED' WHERE id = $1`, [second.tenantId]);
    try {
      const list = await call(app, 'GET', '/me/tenants', { token: accessToken });
      expect(list.body.tenants.map((t: { id: string }) => t.id)).toEqual([first.tenantId]);
      const res = await call(app, 'POST', '/me/tenant', { token: accessToken, body: { tenantId: second.tenantId } });
      expect(res.status).toBe(403);
    } finally {
      await data.owner.query(`UPDATE tenant SET status = 'ACTIVE' WHERE id = $1`, [second.tenantId]);
    }
  });

  it('needs a signed-in user', async () => {
    expect((await call(app, 'GET', '/me/tenants')).status).toBe(401);
    expect((await call(app, 'POST', '/me/tenant', { body: { tenantId: second.tenantId } })).status).toBe(401);
  });
});
