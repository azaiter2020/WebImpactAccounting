import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { PASSWORD, TestData, call, integrationEnabled, login, startApp, type TestTenant } from '../../test/fixtures.js';

describe.skipIf(!integrationEnabled)('removing a user from the company', () => {
  let app: FastifyInstance;
  let data: TestData;
  let T: TestTenant;
  let U: TestTenant;
  let admin: { id: string; token: string };
  const remove = (id: string, token = admin.token) => call(app, 'DELETE', `/users/${id}`, { token });
  const signIn = (email: string, tenantId?: string) =>
    call(app, 'POST', '/login', { body: { email, password: PASSWORD, ...(tenantId ? { tenantId } : {}) } });

  beforeAll(async () => {
    app = await startApp();
    data = new TestData();
    T = await data.tenant('rmuser');
    U = await data.tenant('rmuser-other');
    const a = await data.user('rmuser-admin', { tenant: T, role: 'tenant_admin' });
    admin = { id: a.id, token: (await login(app, a.email)).accessToken };
  });

  afterAll(async () => {
    await app?.close();
    await data?.cleanup();
  });

  it('ends membership, roles and notifications here, keeps the user and the history', async () => {
    const user = await data.user('rmuser-clerk', { tenant: T, role: 'ap_clerk' });
    const session = await login(app, user.email);
    const journal = await data.journal(T, user.id, 'DRAFT');
    await data.owner.query(
      `INSERT INTO notification (tenant_id, user_id, kind, title, body, dedupe_key) VALUES ($1, $2, 'test', 't', 'b', $3)`,
      [T.tenantId, user.id, randomUUID()]
    );

    const res = await remove(user.id);
    expect(res.status).toBe(204);

    const membership = await data.owner.query('SELECT status, expires_at FROM membership WHERE user_id = $1 AND tenant_id = $2', [user.id, T.tenantId]);
    expect(membership.rows[0].status).toBe('REMOVED');
    expect(membership.rows[0].expires_at).not.toBeNull();
    expect((await data.owner.query('SELECT 1 FROM role_assignment WHERE user_id = $1', [user.id])).rows).toEqual([]);
    expect((await data.owner.query('SELECT 1 FROM notification WHERE user_id = $1', [user.id])).rows).toEqual([]);
    expect((await data.owner.query('SELECT status FROM "user" WHERE id = $1', [user.id])).rows[0].status).toBe('ACTIVE');
    expect(await data.journalStatus(journal)).toBe('DRAFT');

    // Signed out of this company: no sign-in, no refresh.
    expect((await signIn(user.email)).status).toBe(403);
    expect((await call(app, 'POST', '/refresh', { body: { refreshToken: session.refreshToken } })).status).toBe(401);

    // Gone from the user screens, and cannot be removed, edited or reset again.
    const list = await call(app, 'GET', '/users', { token: admin.token });
    expect(list.body.users.map((u: { id: string }) => u.id)).not.toContain(user.id);
    expect((await call(app, 'GET', `/users/${user.id}`, { token: admin.token })).status).toBe(404);
    expect((await call(app, 'PATCH', `/users/${user.id}`, { token: admin.token, body: { firstName: 'X' } })).status).toBe(404);
    expect((await call(app, 'POST', `/users/${user.id}/password-reset`, { token: admin.token, body: {} })).status).toBe(404);
    expect((await remove(user.id)).status).toBe(404);

    // The audit trail records who removed them.
    const audit = await data.owner.query(
      `SELECT actor_id FROM audit_event WHERE tenant_id = $1 AND action = 'membership.update' AND subject_id = (
         SELECT id FROM membership WHERE user_id = $2 AND tenant_id = $1)`,
      [T.tenantId, user.id]
    );
    expect(audit.rows.map((r) => r.actor_id)).toContain(admin.id);
  });

  it('leaves the user\'s other companies alone', async () => {
    const shared = await data.user('rmuser-shared', { tenant: T, role: 'ap_clerk' });
    await data.owner.query(`INSERT INTO membership (user_id, tenant_id, status) VALUES ($1, $2, 'ACTIVE')`, [shared.id, U.tenantId]);
    await data.owner.query(
      `INSERT INTO role_assignment (user_id, tenant_id, role_id, scope_type, granted_by)
       SELECT $1, $2, id, 'TENANT', $1 FROM role WHERE name = 'cashier' AND tenant_id IS NULL`,
      [shared.id, U.tenantId]
    );
    expect((await remove(shared.id)).status).toBe(204);
    expect((await signIn(shared.email, T.tenantId)).status).toBe(403);
    const other = await signIn(shared.email);
    expect(other.status).toBe(200);
    expect(other.body.user.tenantId).toBe(U.tenantId);
    expect(other.body.user.roles).toEqual(['cashier']);
  });

  it('ends an external auditor engagement', async () => {
    const auditor = await data.user('rmuser-auditor', { tenant: T });
    const endDate = new Date(Date.now() + 30 * 86_400_000).toISOString().slice(0, 10);
    expect((await call(app, 'PUT', `/external-auditors/${auditor.id}`, { token: admin.token, body: { endDate } })).status).toBe(200);
    expect((await remove(auditor.id)).status).toBe(204);
    const list = await call(app, 'GET', '/external-auditors', { token: admin.token });
    expect(JSON.stringify(list.body)).not.toContain(auditor.id);
  });

  it('refuses yourself, strangers and platform operators', async () => {
    expect((await remove(admin.id)).body.error).toBe('You cannot remove yourself');
    const stranger = await data.user('rmuser-stranger', { tenant: U, role: 'ap_clerk' });
    expect((await remove(stranger.id)).status).toBe(404);
    expect((await remove(randomUUID())).status).toBe(404);
    const operator = await data.user('rmuser-operator', { tenant: T, role: 'platform_operator' });
    expect((await remove(operator.id)).status).toBe(403);
    expect((await signIn(operator.email)).status).toBe(200);
  });

  it('keeps at least one administrator', async () => {
    // A company role that may remove users, held by someone who is not an administrator.
    const V = await data.tenant('rmuser-solo');
    const solo = await data.user('rmuser-solo-admin', { tenant: V, role: 'tenant_admin' });
    const role = (await data.owner.query(
      `INSERT INTO role (tenant_id, name, description) VALUES ($1, 'user remover', 'test') RETURNING id`, [V.tenantId]
    )).rows[0].id;
    await data.owner.query(
      `INSERT INTO role_permission (role_id, permission_id, scope_type, scope_id)
       SELECT $1, id, 'GLOBAL', '00000000-0000-0000-0000-000000000000' FROM permission WHERE module = 'identity' AND action IN ('user.delete', 'user.read')`,
      [role]
    );
    const remover = await data.user('rmuser-remover', { tenant: V });
    await data.owner.query(
      `INSERT INTO role_assignment (user_id, tenant_id, role_id, scope_type, granted_by) VALUES ($1, $2, $3, 'TENANT', $1)`,
      [remover.id, V.tenantId, role]
    );
    const token = (await login(app, remover.email)).accessToken;
    expect((await remove(solo.id, token)).status).toBe(409);

    const second = await data.user('rmuser-second-admin', { tenant: V, role: 'tenant_admin' });
    expect((await remove(solo.id, token)).status).toBe(204);
    expect((await remove(second.id, token)).status).toBe(409);
  });

  it('keeps the administrator role with the only administrator', async () => {
    const V = await data.tenant('rmuser-role');
    const solo = await data.user('rmuser-role-admin', { tenant: V, role: 'tenant_admin' });
    const token = (await login(app, solo.email)).accessToken;
    const roleId = async (name: string) => (await data.owner.query('SELECT id FROM role WHERE name = $1 AND tenant_id IS NULL', [name])).rows[0].id;
    const [adminRole, cashier] = [await roleId('tenant_admin'), await roleId('cashier')];
    const patch = (id: string, body: object) => call(app, 'PATCH', `/users/${id}`, { token, body });

    for (const roles of [[], [cashier]]) {
      const refused = await patch(solo.id, { roles, firstName: 'Changed' });
      expect(refused.status).toBe(409);
      expect(refused.body.code).toBe('remove_last_admin');
    }
    // Nothing of a refused change is kept.
    const after = await call(app, 'GET', `/users/${solo.id}`, { token });
    expect(after.body.roles).toEqual(['tenant_admin']);
    expect(after.body.firstName).not.toBe('Changed');

    // Another role beside it is fine, and so is giving it up once someone else has it.
    expect((await patch(solo.id, { roles: [adminRole, cashier] })).status).toBe(200);
    const second = await data.user('rmuser-role-second', { tenant: V, role: 'tenant_admin' });
    // Both at once: one of them stays.
    const answers = await Promise.all([patch(solo.id, { roles: [cashier] }), patch(second.id, { roles: [cashier] })]);
    expect(answers.filter((a) => a.status === 200)).toHaveLength(1);
  });

  it('lists removed people and re-adds one with new roles', async () => {
    const user = await data.user('rmuser-back', { tenant: T, role: 'ap_clerk' });
    expect((await remove(user.id)).status).toBe(204);

    const removed = await call(app, 'GET', '/users/removed', { token: admin.token });
    expect(removed.status).toBe(200);
    const entry = removed.body.users.find((u: { id: string }) => u.id === user.id);
    expect(entry).toMatchObject({ email: user.email });
    expect(Date.parse(entry.removedAt)).not.toBeNaN();

    // Creating them again points to the restore instead.
    const again = await call(app, 'POST', '/users', { token: admin.token, body: { email: user.email, firstName: 'A', lastName: 'B' } });
    expect(again.status).toBe(409);
    expect(again.body.removedUserId).toBe(user.id);

    const cashier = (await data.owner.query(`SELECT id FROM role WHERE name = 'cashier' AND tenant_id IS NULL`)).rows[0].id;
    const restored = await call(app, 'POST', `/users/${user.id}/restore`, { token: admin.token, body: { roles: [cashier] } });
    expect(restored.status).toBe(200);
    expect(restored.body).toEqual({ id: user.id, email: user.email, status: 'ACTIVE', roles: ['cashier'] });

    const session = await signIn(user.email);
    expect(session.status).toBe(200);
    expect(session.body.user.roles).toEqual(['cashier']);
    expect((await call(app, 'GET', '/users/removed', { token: admin.token })).body.users.map((u: { id: string }) => u.id)).not.toContain(user.id);
    expect((await call(app, 'GET', `/users/${user.id}`, { token: admin.token })).status).toBe(200);
    // Only removed people can be restored.
    expect((await call(app, 'POST', `/users/${user.id}/restore`, { token: admin.token, body: {} })).status).toBe(404);
  });

  it('restores without roles by default and refuses roles managed elsewhere', async () => {
    const user = await data.user('rmuser-plain', { tenant: T, role: 'ap_clerk' });
    expect((await remove(user.id)).status).toBe(204);
    const external = (await data.owner.query(`SELECT id FROM role WHERE name = 'external_auditor' AND tenant_id IS NULL`)).rows[0].id;
    expect((await call(app, 'POST', `/users/${user.id}/restore`, { token: admin.token, body: { roles: [external] } })).status).toBe(400);
    const restored = await call(app, 'POST', `/users/${user.id}/restore`, { token: admin.token, body: {} });
    expect(restored.body.roles).toEqual([]);
    const stranger = await data.user('rmuser-restore-stranger', { tenant: U, role: 'ap_clerk' });
    expect((await call(app, 'POST', `/users/${stranger.id}/restore`, { token: admin.token, body: {} })).status).toBe(404);
  });

  it('needs the create permission to restore', async () => {
    const user = await data.user('rmuser-norestore', { tenant: T, role: 'ap_clerk' });
    expect((await remove(user.id)).status).toBe(204);
    const director = await data.user('rmuser-director2', { tenant: T, role: 'finance_director' });
    const token = (await login(app, director.email)).accessToken;
    expect((await call(app, 'POST', `/users/${user.id}/restore`, { token, body: {} })).status).toBe(403);
    expect((await call(app, 'GET', '/users/removed', { token })).status).toBe(200);
  });

  it('needs the delete permission', async () => {
    const director = await data.user('rmuser-director', { tenant: T, role: 'finance_director' });
    const target = await data.user('rmuser-target', { tenant: T, role: 'ap_clerk' });
    const token = (await login(app, director.email)).accessToken;
    expect((await remove(target.id, token)).status).toBe(403);
    expect((await signIn(target.email)).status).toBe(200);
  });
});
