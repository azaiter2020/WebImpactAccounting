import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { PASSWORD, TestData, call, decodeJwt, integrationEnabled, login, startApp, type TestTenant } from '../../test/fixtures.js';
import { totp } from '../../utils/totp.js';
import { sealStoredTotpSecrets } from './totp-secrets.js';

describe.skipIf(!integrationEnabled)('identity', () => {
  let app: FastifyInstance;
  let data: TestData;
  let tenantA: TestTenant;
  let tenantB: TestTenant;
  let admin: { id: string; email: string };
  let orphan: { id: string; email: string };
  let roleIds: Record<string, string>;

  beforeAll(async () => {
    app = await startApp();
    data = new TestData();
    tenantA = await data.tenant('id-a');
    tenantB = await data.tenant('id-b');
    admin = await data.user('admin', { tenant: tenantA, role: 'tenant_admin', profile: { firstName: 'Ada', lastName: 'Admin' } });
    orphan = await data.user('orphan');
    const roles = await data.owner.query(`SELECT name, id FROM role WHERE tenant_id IS NULL`);
    roleIds = Object.fromEntries(roles.rows.map((r) => [r.name, r.id]));
  });

  afterAll(async () => {
    await data?.cleanup();
    await app?.close();
  });

  describe('login', () => {
    it('rejects a wrong password', async () => {
      const res = await call(app, 'POST', '/login', { body: { email: admin.email, password: 'wrong-password' } });
      expect(res.status).toBe(401);
    });

    it('rejects users without an active membership', async () => {
      const res = await call(app, 'POST', '/login', { body: { email: orphan.email, password: PASSWORD } });
      expect(res.status).toBe(403);
    });

    it('rejects a tenant the user does not belong to', async () => {
      const res = await call(app, 'POST', '/login', { body: { email: admin.email, password: PASSWORD, tenantId: tenantB.tenantId } });
      expect(res.status).toBe(403);
    });

    it('issues tokens carrying tenant, roles and permissions', async () => {
      const { accessToken, user } = await login(app, admin.email);
      expect(user.tenantId).toBe(tenantA.tenantId);
      expect(user.roles).toContain('tenant_admin');
      const claims = decodeJwt(accessToken);
      expect(claims['tenant_id']).toBe(tenantA.tenantId);
      expect(claims['type']).toBe('access');
      expect(claims['permissions']).toContain('identity.user.read');
    });

    it('locks the account after 5 failures, even for the right password', async () => {
      const victim = await data.user('lock', { tenant: tenantA });
      for (let i = 0; i < 5; i++) {
        await call(app, 'POST', '/login', { body: { email: victim.email, password: 'nope' } });
      }
      const res = await call(app, 'POST', '/login', { body: { email: victim.email, password: PASSWORD } });
      expect(res.status).toBe(401);
      // In the words of any refused sign-in: the lock says neither that the account exists nor that the password was right.
      expect(res.body.code).toBe('invalid_credentials');
      const locked = (await data.owner.query('SELECT locked_until > now() AS locked FROM "user" WHERE id = $1', [victim.id])).rows[0].locked;
      expect(locked).toBe(true);
    });
  });

  describe('profile and users', () => {
    let token: string;
    beforeAll(async () => {
      token = (await login(app, admin.email)).accessToken;
    });

    it('GET /me reads names from the profile', async () => {
      const res = await call(app, 'GET', '/me', { token });
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({ firstName: 'Ada', lastName: 'Admin', tenantId: tenantA.tenantId });
      expect(res.body.roles).toContain('tenant_admin');
      expect(Date.parse(res.body.createdAt)).not.toBeNaN();
    });

    it('PATCH /me merges into the profile', async () => {
      const res = await call(app, 'PATCH', '/me', { token, body: { lastNameAr: 'أدمن', timezone: 'UTC' } });
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({ firstName: 'Ada', lastNameAr: 'أدمن', timezone: 'UTC' });
    });

    it('creates, reads, updates and lists users with roles', async () => {
      const created = await call(app, 'POST', '/users', {
        token,
        body: { email: data.email('new'), firstName: 'New', lastName: 'User', password: 'Another-Pass-123', roles: [roleIds['ap_clerk']] },
      });
      expect(created.status).toBe(201);
      data.trackUser(created.body.id);

      const read = await call(app, 'GET', `/users/${created.body.id}`, { token });
      expect(read.status).toBe(200);
      expect(read.body).toMatchObject({ firstName: 'New', roles: ['ap_clerk'] });

      const updated = await call(app, 'PATCH', `/users/${created.body.id}`, { token, body: { firstName: 'Renamed', roles: [] } });
      expect(updated.status).toBe(200);
      expect(updated.body).toMatchObject({ firstName: 'Renamed', roles: [] });

      const list = await call(app, 'GET', '/users', { token });
      expect(list.status).toBe(200);
      expect(list.body.users.map((u: { id: string }) => u.id)).toEqual(expect.arrayContaining([admin.id, created.body.id]));
    });

    it('a tenant admin cannot grant platform_operator', async () => {
      const res = await call(app, 'POST', '/users', {
        token,
        body: { email: data.email('escalate'), firstName: 'E', lastName: 'S', roles: [roleIds['platform_operator']] },
      });
      expect(res.status).toBe(400);
    });

    it('cannot read users outside the tenant', async () => {
      expect((await call(app, 'GET', `/users/${orphan.id}`, { token })).status).toBe(404);
    });

    it('lists roles and permissions', async () => {
      expect((await call(app, 'GET', '/roles', { token })).status).toBe(200);
      expect((await call(app, 'GET', '/permissions', { token })).status).toBe(200);
    });
  });

  describe('refresh tokens', () => {
    it('rotate, cannot be reused, and do not work as access tokens', async () => {
      const { refreshToken } = await login(app, admin.email);
      expect((await call(app, 'GET', '/me', { token: refreshToken })).status).toBe(401);

      const refreshed = await call(app, 'POST', '/refresh', { body: { refreshToken } });
      expect(refreshed.status).toBe(200);
      expect(decodeJwt(refreshed.body.accessToken)['tenant_id']).toBe(tenantA.tenantId);

      // Straight after, the old token is taken for a second tab racing the first: try again.
      const raced = await call(app, 'POST', '/refresh', { body: { refreshToken } });
      expect(raced.status).toBe(409);
      expect(raced.body.retry).toBe(true);
      // Later it is a replayed copy: refused, and the whole session ends (the new tokens too).
      const sid = decodeJwt(refreshToken)['sid'] as string;
      await data.owner.query("UPDATE user_session SET rotated_at = now() - interval '1 minute' WHERE id = $1", [sid]);
      expect((await call(app, 'POST', '/refresh', { body: { refreshToken } })).status).toBe(401);
      expect((await call(app, 'POST', '/refresh', { body: { refreshToken: refreshed.body.refreshToken } })).status).toBe(401);
      const ended = await call(app, 'GET', '/me', { token: refreshed.body.accessToken });
      expect(ended.status).toBe(401);
      expect((await data.owner.query('SELECT ended_reason FROM user_session WHERE id = $1', [sid])).rows[0].ended_reason).toBe('token_reused');
      expect((await call(app, 'POST', '/refresh', { body: { refreshToken: 'garbage' } })).status).toBe(401);
    });

    it('are revoked by logout', async () => {
      const { accessToken, refreshToken } = await login(app, admin.email);
      expect((await call(app, 'POST', '/logout', { token: accessToken })).status).toBe(200);
      expect((await call(app, 'POST', '/refresh', { body: { refreshToken } })).status).toBe(401);
    });
  });

  describe('MFA (TOTP)', () => {
    it('enrolls, enforces codes, and accepts single-use recovery codes', async () => {
      const user = await data.user('mfa', { tenant: tenantA });
      const { accessToken } = await login(app, user.email);

      // The password again: a stolen session alone cannot put in its own authenticator.
      expect((await call(app, 'POST', '/me/mfa', { token: accessToken, body: { type: 'totp', password: 'wrong-password' } })).status).toBe(400);
      const setup = await call(app, 'POST', '/me/mfa', { token: accessToken, body: { type: 'totp', password: PASSWORD } });
      expect(setup.status).toBe(200);
      expect(setup.body.secret).toMatch(/^[A-Z2-7]{32}$/);
      expect(setup.body.otpauthUrl).toMatch(/^otpauth:\/\/totp\//);
      const { secret } = setup.body;

      // Not enforced until verified.
      await login(app, user.email);

      const wrong = totp(secret) === '000000' ? '111111' : '000000';
      expect((await call(app, 'POST', '/me/mfa/verify', { token: accessToken, body: { code: wrong } })).status).toBe(400);
      const spent = totp(secret);
      const verified = await call(app, 'POST', '/me/mfa/verify', { token: accessToken, body: { code: spent } });
      expect(verified.status).toBe(200);
      const recovery: string[] = verified.body.recoveryCodes;
      expect(recovery).toHaveLength(10);

      const noCode = await call(app, 'POST', '/login', { body: { email: user.email, password: PASSWORD } });
      expect(noCode.status).toBe(401);
      expect(noCode.body.mfaRequired).toBe(true);

      // Each code works once: the one that set it up is spent, and so is the next after a sign-in, even with two at once.
      const signIn = (mfaCode: string) => call(app, 'POST', '/login', { body: { email: user.email, password: PASSWORD, mfaCode } });
      expect((await signIn(spent)).status).toBe(401);
      const next = totp(secret, Date.now() + 30_000);
      const both = await Promise.all([signIn(next), signIn(next)]);
      expect(both.map((r) => r.status).sort()).toEqual([200, 401]);
      expect(both.find((r) => r.status === 401)!.body.code).toBe('mfa_code_used');
      expect(decodeJwt(both.find((r) => r.status === 200)!.body.accessToken)['mfa_verified']).toBe(true);

      // The database holds the secret encrypted; one from before is encrypted at the next start, and goes on working.
      const methods = async () => (await data.owner.query('SELECT mfa_methods FROM "user" WHERE id = $1', [user.id])).rows[0].mfa_methods;
      const [saved] = await methods();
      expect(saved.secret).toMatch(/^enc:v1:/);
      await data.owner.query('UPDATE "user" SET mfa_methods = $1::jsonb, totp_last_step = NULL WHERE id = $2', [JSON.stringify([{ ...saved, secret }]), user.id]);
      expect((await sealStoredTotpSecrets(app)).sealed).toBeGreaterThanOrEqual(1);
      const [again] = await methods();
      expect(again).toMatchObject({ type: 'totp', confirmed: true, secret: expect.stringMatching(/^enc:v1:/) });
      expect((await signIn(totp(secret))).status).toBe(200);

      await login(app, user.email, { mfaRecoveryCode: recovery[0] });
      const reused = await call(app, 'POST', '/login', { body: { email: user.email, password: PASSWORD, mfaRecoveryCode: recovery[0] } });
      expect(reused.status).toBe(401);

      const stored = (await data.owner.query('SELECT recovery_codes FROM "user" WHERE id = $1', [user.id])).rows[0].recovery_codes;
      expect(stored).toHaveLength(9);
      expect(stored).not.toContain(recovery[1]); // hashed, not plaintext
    });
  });
});
