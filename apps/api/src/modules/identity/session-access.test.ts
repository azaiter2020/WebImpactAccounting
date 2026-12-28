import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { TestData, call, integrationEnabled, login, startApp, type TestTenant } from '../../test/fixtures.js';

// Access tokens live 15 minutes; access is re-checked on every request so that
// removals, suspensions and password resets take effect at once.
describe.skipIf(!integrationEnabled)('per-request access check', () => {
  let app: FastifyInstance;
  let data: TestData;
  let T: TestTenant;
  let admin: string;
  const periods = (token: string) => call(app, 'GET', `/entities/${T.entityId}/periods`, { token });

  beforeAll(async () => {
    app = await startApp();
    data = new TestData();
    T = await data.tenant('access');
    const a = await data.user('access-admin', { tenant: T, role: 'tenant_admin' });
    admin = (await login(app, a.email)).accessToken;
  });

  afterAll(async () => {
    await app?.close();
    await data?.cleanup();
  });

  async function member(label: string) {
    const user = await data.user(label, { tenant: T, role: 'finance_director' });
    const token = (await login(app, user.email)).accessToken;
    expect((await periods(token)).status).toBe(200);
    return { ...user, token };
  }

  it('ends a removed member\'s token at once', async () => {
    const user = await member('access-removed');
    expect((await call(app, 'DELETE', `/users/${user.id}`, { token: admin })).status).toBe(204);
    const res = await periods(user.token);
    expect(res.status).toBe(401);
    expect(res.body).toEqual({ error: 'You no longer have access to this company', code: 'access_removed', sessionEnded: true });
    expect((await call(app, 'GET', '/me', { token: user.token })).status).toBe(401);
  });

  it('ends the token of a suspended user', async () => {
    const user = await member('access-suspended');
    expect((await call(app, 'PATCH', `/users/${user.id}`, { token: admin, body: { status: 'SUSPENDED' } })).status).toBe(200);
    expect((await periods(user.token)).body.error).toBe('Your account is not active');
  });

  it('leaves the account of someone who also works elsewhere, or runs the platform, to others', async () => {
    const other = await data.tenant('access-elsewhere');
    const shared = await member('access-shared');
    await data.owner.query("INSERT INTO membership (user_id, tenant_id, status) VALUES ($1, $2, 'ACTIVE')", [shared.id, other.tenantId]);
    for (const status of ['SUSPENDED', 'LOCKED']) {
      const refused = await call(app, 'PATCH', `/users/${shared.id}`, { token: admin, body: { status } });
      expect(refused.status).toBe(409);
      expect(refused.body.code).toBe('user_status_shared_user');
    }
    expect((await periods(shared.token)).status).toBe(200);
    // Everything else about them can still be changed, also with the status they have.
    expect((await call(app, 'PATCH', `/users/${shared.id}`, { token: admin, body: { firstName: 'Rana', status: 'ACTIVE' } })).status).toBe(200);

    const operator = await data.user('access-operator-member', { tenant: T, role: 'platform_operator' });
    const refused = await call(app, 'PATCH', `/users/${operator.id}`, { token: admin, body: { status: 'SUSPENDED' } });
    expect(refused.status).toBe(403);
    expect(refused.body.code).toBe('user_status_operator');
  });

  it('ends tokens issued before a password reset, not the ones issued after', async () => {
    const user = await member('access-reset');
    const reset = await call(app, 'POST', `/users/${user.id}/password-reset`, { token: admin, body: { password: 'Temporary-pass-77' } });
    expect(reset.status).toBe(200);
    expect((await periods(user.token)).body.error).toBe('Your password was reset: sign in again');

    const fresh = await call(app, 'POST', '/login', { body: { email: user.email, password: 'Temporary-pass-77' } });
    const token = fresh.body.accessToken;
    expect((await call(app, 'GET', '/me', { token })).status).toBe(200);
    expect((await call(app, 'POST', '/me/password', { token, body: { currentPassword: 'Temporary-pass-77', newPassword: 'My-own-password-42' } })).status).toBe(200);
  });

  it('ends tokens when the membership expires or the company is suspended', async () => {
    const user = await member('access-expired');
    await data.owner.query(`UPDATE membership SET expires_at = NOW() - interval '1 minute' WHERE user_id = $1`, [user.id]);
    expect((await periods(user.token)).status).toBe(401);

    const other = await member('access-tenant');
    await data.owner.query(`UPDATE tenant SET status = 'SUSPENDED' WHERE id = $1`, [T.tenantId]);
    try {
      expect((await periods(other.token)).body.error).toBe('You no longer have access to this company');
    } finally {
      await data.owner.query(`UPDATE tenant SET status = 'ACTIVE' WHERE id = $1`, [T.tenantId]);
    }
    expect((await periods(other.token)).status).toBe(200);
  });

  it('uses the roles held now, not the ones in the token', async () => {
    const user = await member('access-roles');
    const users = async () => (await call(app, 'GET', '/users', { token: user.token })).status;
    expect(await users()).toBe(200);
    const roleId = async (name: string) => (await data.owner.query(`SELECT id FROM role WHERE name = $1 AND tenant_id IS NULL`, [name])).rows[0].id;

    // Taken away: refused at once with the same token.
    expect((await call(app, 'PATCH', `/users/${user.id}`, { token: admin, body: { roles: [await roleId('ap_clerk')] } })).status).toBe(200);
    expect(await users()).toBe(403);

    // Given: works at once with the same token.
    expect((await call(app, 'PATCH', `/users/${user.id}`, { token: admin, body: { roles: [await roleId('finance_director')] } })).status).toBe(200);
    expect(await users()).toBe(200);

    // /me reports the grants held now, for the web app's menu.
    const me = await call(app, 'GET', '/me', { token: user.token });
    expect(me.body.roles).toEqual(['finance_director']);
    expect(me.body.permissions).toContain('identity.user.read');

    // An assignment that has expired no longer counts.
    await data.owner.query(`UPDATE role_assignment SET expires_at = NOW() - interval '1 minute' WHERE user_id = $1`, [user.id]);
    expect(await users()).toBe(403);
    const after = await call(app, 'GET', '/me', { token: user.token });
    expect(after.body).toMatchObject({ roles: [], permissions: [] });
  });

  it('checks platform routes against the roles held now', async () => {
    const platform = (token: string) => call(app, 'GET', '/api/v1/platform', { token });
    const operator = await data.user('access-operator', { tenant: T, role: 'platform_operator' });
    const token = (await login(app, operator.email)).accessToken;
    expect((await platform(token)).status).toBe(200);

    // The role taken away: refused at once with the same token.
    await data.owner.query(
      `DELETE FROM role_assignment WHERE user_id = $1 AND role_id = (SELECT id FROM role WHERE name = 'platform_operator' AND tenant_id IS NULL)`,
      [operator.id]
    );
    expect((await platform(token)).status).toBe(403);

    // Given back: works at once.
    await data.owner.query(
      `INSERT INTO role_assignment (user_id, tenant_id, role_id, scope_type, granted_by)
       SELECT $1, $2, id, 'TENANT', $1 FROM role WHERE name = 'platform_operator' AND tenant_id IS NULL`,
      [operator.id, T.tenantId]
    );
    expect((await platform(token)).status).toBe(200);

    // Suspended: the session ends.
    await data.owner.query(`UPDATE "user" SET status = 'SUSPENDED' WHERE id = $1`, [operator.id]);
    const ended = await platform(token);
    expect(ended.status).toBe(401);
    expect(ended.body).toEqual({ error: 'Your account is not active', code: 'user_account_inactive', sessionEnded: true });
  });
});
