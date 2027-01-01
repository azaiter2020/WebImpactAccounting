import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { PASSWORD, TestData, call, decodeJwt, integrationEnabled, login, startApp, type TestTenant } from '../../test/fixtures.js';
import { SoftwareAuthenticator } from '../../test/software-authenticator.js';
import { totp } from '../../utils/totp.js';
import { relyingParty } from './webauthn.js';

describe('relyingParty', () => {
  const env = { CORS_ORIGIN: 'https://erp.example.com', WEBAUTHN_RP_NAME: 'Impact Accounting System' } as never;
  it('binds keys to the web app’s host by default', () => {
    expect(relyingParty(env)).toEqual({ id: 'erp.example.com', name: 'Impact Accounting System', origins: ['https://erp.example.com'] });
  });
  it('takes a configured domain and several origins', () => {
    expect(relyingParty({ ...(env as object), WEBAUTHN_RP_ID: 'example.com', WEBAUTHN_ORIGINS: 'https://erp.example.com, https://app.example.com' } as never))
      .toEqual({ id: 'example.com', name: 'Impact Accounting System', origins: ['https://erp.example.com', 'https://app.example.com'] });
  });
});

describe.skipIf(!integrationEnabled)('MFA (WebAuthn security keys)', () => {
  let app: FastifyInstance;
  let data: TestData;
  let tenant: TestTenant;
  const rp = () => relyingParty();
  const key = () => new SoftwareAuthenticator(rp().origins[0], rp().id);

  const passwordOnly = (email: string, password = PASSWORD) => call(app, 'POST', '/login', { body: { email, password } });
  const withKey = (email: string, response: unknown, password = PASSWORD) =>
    call(app, 'POST', '/login', { body: { email, password, webauthnResponse: response } });

  /** A user with one security key added; returns what the test needs. */
  async function enrolled(name: string) {
    const user = await data.user(name, { tenant });
    const { accessToken } = await login(app, user.email);
    const authenticator = key();
    const options = await call(app, 'POST', '/me/mfa/webauthn/options', { token: accessToken, body: { password: PASSWORD } });
    expect(options.status).toBe(200);
    const added = await call(app, 'POST', '/me/mfa/webauthn', { token: accessToken, body: { response: authenticator.register(options.body), name: 'Office key' } });
    expect(added.status).toBe(200);
    return { user, accessToken, authenticator, added };
  }

  beforeAll(async () => {
    app = await startApp();
    data = new TestData();
    tenant = await data.tenant('webauthn');
  });

  afterAll(async () => {
    await data?.cleanup();
    await app?.close();
  });

  it('adds a key only with the password again, and turns MFA on with recovery codes', async () => {
    const user = await data.user('wa-add', { tenant });
    const { accessToken } = await login(app, user.email);
    expect((await call(app, 'POST', '/me/mfa/webauthn/options', { token: accessToken, body: { password: 'wrong-password' } })).status).toBe(400);
    expect((await call(app, 'POST', '/me/mfa/webauthn/options', { body: { password: PASSWORD } })).status).toBe(401);

    const options = await call(app, 'POST', '/me/mfa/webauthn/options', { token: accessToken, body: { password: PASSWORD } });
    expect(options.body).toMatchObject({ rp: { id: rp().id, name: 'Impact Accounting System' }, user: { name: user.email }, attestation: 'none' });
    const authenticator = key();
    const registration = authenticator.register(options.body);
    const added = await call(app, 'POST', '/me/mfa/webauthn', { token: accessToken, body: { response: registration, name: 'Office key' } });
    expect(added.status).toBe(200);
    expect(added.body.key).toEqual({ id: authenticator.id, name: 'Office key' });
    expect(added.body.recoveryCodes).toHaveLength(10);

    // The same answer again: its challenge is used up.
    expect((await call(app, 'POST', '/me/mfa/webauthn', { token: accessToken, body: { response: registration, name: 'Again' } })).status).toBe(400);

    const settings = await call(app, 'GET', '/me/mfa', { token: accessToken });
    expect(settings.body).toMatchObject({ enabled: true, recoveryCodesLeft: 10, methods: [{ type: 'webauthn', id: authenticator.id, name: 'Office key', lastUsedAt: null }] });
    const stored = (await data.owner.query('SELECT mfa_methods FROM "user" WHERE id = $1', [user.id])).rows[0].mfa_methods;
    expect(JSON.stringify(stored)).not.toMatch(/private|secret/i);
    const audit = await data.owner.query(`SELECT metadata FROM audit_event WHERE action = 'auth.mfa_change' AND subject_id = $1`, [user.id]);
    expect(audit.rows.map((r) => r.metadata.change)).toEqual(['webauthn_added']);
  });

  it('refuses a key answering for another site, or the same key twice', async () => {
    const { accessToken, authenticator } = await enrolled('wa-site');
    const options = await call(app, 'POST', '/me/mfa/webauthn/options', { token: accessToken, body: { password: PASSWORD } });
    // The options leave out the key already added, and a browser would refuse; answering anyway is refused.
    expect(options.body.excludeCredentials.map((c: { id: string }) => c.id)).toEqual([authenticator.id]);
    expect((await call(app, 'POST', '/me/mfa/webauthn', { token: accessToken, body: { response: authenticator.register(options.body), name: 'Twice' } })).status).toBe(400);

    const phishing = await call(app, 'POST', '/me/mfa/webauthn/options', { token: accessToken, body: { password: PASSWORD } });
    const elsewhere = key().register(phishing.body, { origin: 'https://evil.example' });
    expect((await call(app, 'POST', '/me/mfa/webauthn', { token: accessToken, body: { response: elsewhere, name: 'Phished' } })).status).toBe(400);
  });

  it('asks for the key after the password, and signs in with its answer once', async () => {
    const { user, authenticator } = await enrolled('wa-login');
    const first = await passwordOnly(user.email);
    expect(first.status).toBe(401);
    expect(first.body).toMatchObject({ mfaRequired: true, methods: ['webauthn'] });
    expect(first.body.webauthnOptions.rpId).toBe(rp().id);
    expect(first.body.webauthnOptions.allowCredentials.map((c: { id: string }) => c.id)).toEqual([authenticator.id]);

    // A wrong password says nothing about keys.
    const wrong = await passwordOnly(user.email, 'wrong-password');
    expect(wrong.status).toBe(401);
    expect(wrong.body.webauthnOptions).toBeUndefined();

    const answer = authenticator.answer(first.body.webauthnOptions);
    const signedIn = await withKey(user.email, answer);
    expect(signedIn.status).toBe(200);
    expect(decodeJwt(signedIn.body.accessToken)['mfa_verified']).toBe(true);
    // Replayed: the challenge is gone.
    expect((await withKey(user.email, answer)).status).toBe(401);

    const methods = (await data.owner.query('SELECT mfa_methods FROM "user" WHERE id = $1', [user.id])).rows[0].mfa_methods;
    expect(methods[0]).toMatchObject({ counter: 1, lastUsedAt: expect.any(String) });
  });

  it('refuses an answer with the wrong password, to a made-up or expired challenge, or from another key', async () => {
    const { user, authenticator } = await enrolled('wa-refuse');
    const options = (await passwordOnly(user.email)).body.webauthnOptions;
    expect((await withKey(user.email, authenticator.answer(options), 'wrong-password')).status).toBe(401);

    expect((await withKey(user.email, authenticator.answer({ challenge: 'bWFkZS11cC1jaGFsbGVuZ2U' }))).status).toBe(401);
    expect((await withKey(user.email, authenticator.answer((await passwordOnly(user.email)).body.webauthnOptions, { origin: 'https://evil.example' }))).status).toBe(401);
    expect((await withKey(user.email, key().answer((await passwordOnly(user.email)).body.webauthnOptions))).status).toBe(401);

    const late = (await passwordOnly(user.email)).body.webauthnOptions;
    await data.owner.query(`UPDATE webauthn_challenge SET expires_at = now() - interval '1 second' WHERE user_id = $1`, [user.id]);
    expect((await withKey(user.email, authenticator.answer(late))).status).toBe(401);
    // Refused answers count as failed sign-ins: after five the account is locked for a while.
    const afterLock = await withKey(user.email, authenticator.answer({ challenge: 'bG9ja2Vk' }));
    expect(afterLock.status).toBe(401);
    expect(afterLock.body.webauthnOptions).toBeUndefined();
  });

  it('refuses a copy of a key answering with an older count', async () => {
    const { user, authenticator } = await enrolled('wa-clone');
    // A good sign-in moves the counter on; a copy of the key answering with an older count is refused.
    expect((await withKey(user.email, authenticator.answer((await passwordOnly(user.email)).body.webauthnOptions, { counter: 10 }))).status).toBe(200);
    expect((await withKey(user.email, authenticator.answer((await passwordOnly(user.email)).body.webauthnOptions, { counter: 5 }))).status).toBe(401);
  });

  it('refuses a replayed answer from a key that never counts (many passkeys always report 0)', async () => {
    const { user, authenticator } = await enrolled('wa-zero');
    const answer = authenticator.answer((await passwordOnly(user.email)).body.webauthnOptions, { counter: 0 });
    expect((await withKey(user.email, answer)).status).toBe(200);
    expect((await withKey(user.email, answer)).status).toBe(401);
  });

  it('offers both factors when the user also has an authenticator app', async () => {
    const { user, accessToken, authenticator } = await enrolled('wa-both');
    expect((await call(app, 'POST', '/me/mfa', { token: accessToken, body: { type: 'totp' } })).status).toBe(400);
    const setup = await call(app, 'POST', '/me/mfa', { token: accessToken, body: { type: 'totp', password: PASSWORD } });
    const verified = await call(app, 'POST', '/me/mfa/verify', { token: accessToken, body: { code: totp(setup.body.secret) } });
    expect(verified.status).toBe(200);
    // The recovery codes saved with the key stay valid: none new.
    expect(verified.body.recoveryCodes).toEqual([]);
    expect((await call(app, 'GET', '/me/mfa', { token: accessToken })).body.recoveryCodesLeft).toBe(10);
    const first = await passwordOnly(user.email);
    expect([...first.body.methods].sort()).toEqual(['totp', 'webauthn']);
    expect((await login(app, user.email, { mfaCode: totp(setup.body.secret, Date.now() + 30_000) })).accessToken).toBeTruthy();
    // Adding the app kept the key.
    expect((await withKey(user.email, authenticator.answer(first.body.webauthnOptions))).status).toBe(200);
  });

  it('removes a key; without another factor MFA goes off with the recovery codes', async () => {
    const { user, accessToken, authenticator } = await enrolled('wa-remove');
    const again = { password: PASSWORD };
    expect((await call(app, 'DELETE', `/me/mfa/webauthn/unknown-key`, { token: accessToken, body: again })).status).toBe(404);
    // Not without the password again.
    expect((await call(app, 'DELETE', `/me/mfa/webauthn/${authenticator.id}`, { token: accessToken })).status).toBe(400);
    expect((await call(app, 'DELETE', `/me/mfa/webauthn/${authenticator.id}`, { token: accessToken, body: { password: 'wrong-password' } })).status).toBe(400);
    expect((await call(app, 'GET', '/me/mfa', { token: accessToken })).body.enabled).toBe(true);
    const removed = await call(app, 'DELETE', `/me/mfa/webauthn/${authenticator.id}`, { token: accessToken, body: again });
    expect(removed.body).toEqual({ enabled: false });
    expect((await passwordOnly(user.email)).status).toBe(200);
    const row = (await data.owner.query('SELECT mfa_enabled, recovery_codes FROM "user" WHERE id = $1', [user.id])).rows[0];
    expect(row).toEqual({ mfa_enabled: false, recovery_codes: [] });
  });

  it('removes the authenticator app but keeps the key, and turns everything off only with the password', async () => {
    const { user, accessToken, authenticator } = await enrolled('wa-app-off');
    const setup = await call(app, 'POST', '/me/mfa', { token: accessToken, body: { type: 'totp', password: PASSWORD } });
    await call(app, 'POST', '/me/mfa/verify', { token: accessToken, body: { code: totp(setup.body.secret) } });

    expect((await call(app, 'DELETE', '/me/mfa/totp', { token: accessToken, body: { password: 'wrong-password' } })).status).toBe(400);
    expect((await call(app, 'DELETE', '/me/mfa/totp', { token: accessToken, body: { password: PASSWORD } })).body).toEqual({ enabled: true });
    expect((await call(app, 'DELETE', '/me/mfa/totp', { token: accessToken, body: { password: PASSWORD } })).status).toBe(404);
    expect((await passwordOnly(user.email)).body.methods).toEqual(['webauthn']);
    expect((await withKey(user.email, authenticator.answer((await passwordOnly(user.email)).body.webauthnOptions))).status).toBe(200);

    expect((await call(app, 'DELETE', '/me/mfa', { token: accessToken })).status).toBe(400);
    expect((await call(app, 'DELETE', '/me/mfa', { token: accessToken, body: { password: 'wrong-password' } })).status).toBe(400);
    expect((await call(app, 'GET', '/me/mfa', { token: accessToken })).body.enabled).toBe(true);
    expect((await call(app, 'DELETE', '/me/mfa', { token: accessToken, body: { password: PASSWORD } })).status).toBe(200);
    expect((await passwordOnly(user.email)).status).toBe(200);

    const audit = await data.owner.query(
      `SELECT metadata->>'change' AS change FROM audit_event WHERE action = 'auth.mfa_change' AND subject_id = $1 ORDER BY seq`, [user.id]);
    expect(audit.rows.map((r) => r.change)).toEqual(['webauthn_added', 'totp_added', 'totp_removed', 'disabled']);
  });

  it('keeps the challenges away from the tenant-scoped database role', async () => {
    const granted = await data.owner.query(`SELECT has_table_privilege('impact_erp_app', 'webauthn_challenge', 'SELECT') AS can`);
    expect(granted.rows[0].can).toBe(false);
  });
});
