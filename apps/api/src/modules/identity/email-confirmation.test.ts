import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { PASSWORD, TestData, call, deliverTenantEmails, integrationEnabled, login, startApp, type TestTenant } from '../../test/fixtures.js';
import { CONFIRM_LINK_INVALID, MAX_PER_HOUR, confirmLink, confirmationEmail } from './email-confirmation.js';
import { requestPasswordReset } from './password-reset-link.js';

describe('confirmation email', () => {
  it('carries the token in the fragment, and is written in the person\'s language', () => {
    expect(confirmLink('https://erp.example', 'abc_-1')).toBe('https://erp.example/confirm-email#token=abc_-1');
    const en = confirmationEmail('en-US', 'L', 'a@b.test');
    expect(en.subject).toBe('Confirm your email address');
    expect(en.body).toContain('a@b.test');
    expect(en.body).toContain('\nL\n');
    expect(confirmationEmail('ar', 'L', 'a@b.test').subject).toBe('تأكيد بريدك الإلكتروني');
  });
});

describe.skipIf(!integrationEnabled)('confirming an email address', () => {
  let app: FastifyInstance;
  let data: TestData;
  let T: TestTenant;
  let adminToken: string;

  const ask = (token: string) => call(app, 'POST', '/me/email-confirmation', { token });
  const confirm = (token: string) => call(app, 'POST', '/email/confirm', { body: { token } });
  const me = async (token: string) => (await call(app, 'GET', '/me', { token })).body;

  async function linkFor(userId: string): Promise<string | null> {
    const row = (await data.owner.query(
      `SELECT body_text FROM email_message WHERE user_id = $1 AND kind = 'email_confirmation' ORDER BY created_at DESC LIMIT 1`, [userId]
    )).rows[0];
    return row ? /#token=([A-Za-z0-9_-]+)/.exec(row.body_text)?.[1] ?? null : null;
  }

  beforeAll(async () => {
    app = await startApp();
    data = new TestData();
    T = await data.tenant('confirm');
    const admin = await data.user('confirm-admin', { tenant: T, role: 'tenant_admin' });
    adminToken = (await login(app, admin.email)).accessToken;
  });

  afterAll(async () => {
    await app?.close();
    await data?.cleanup();
  });

  it('starts a user an administrator adds unconfirmed, and says so on the list', async () => {
    const email = data.email('confirm-added');
    const made = await call(app, 'POST', '/users', { token: adminToken, body: { email, password: PASSWORD, firstName: 'New', lastName: 'Person' } });
    expect(made.status).toBe(201);
    data.trackUser(made.body.id);
    const listed = (await call(app, 'GET', `/users?email=${encodeURIComponent(email)}`, { token: adminToken })).body.users;
    expect(listed).toEqual([expect.objectContaining({ email, emailVerified: false, passwordSet: true })]);
  });

  it('confirms the address with the link sent to it, once', async () => {
    const user = await data.user('confirm-clerk', { tenant: T, role: 'ar_clerk', profile: { language: 'en-US' } });
    const token = (await login(app, user.email)).accessToken;
    expect((await me(token)).emailVerified).toBe(false);

    const asked = await ask(token);
    expect(asked.status).toBe(202);
    expect(asked.body).toEqual({ sent: true, hours: 24 });
    const link = (await linkFor(user.id))!;
    expect(link).toBeTruthy();
    const email = (await data.owner.query(
      `SELECT tenant_id, to_address, subject FROM email_message WHERE user_id = $1 AND kind = 'email_confirmation'`, [user.id]
    )).rows[0];
    expect(email).toEqual({ tenant_id: T.tenantId, to_address: user.email, subject: 'Confirm your email address' });

    // Only the token's hash is kept, and the email's text stays out of the audit trail.
    const stored = (await data.owner.query('SELECT token_hash FROM email_confirmation WHERE user_id = $1', [user.id])).rows[0];
    expect(stored.token_hash).not.toContain(link);
    const audited = (await data.owner.query(
      `SELECT count(*)::int AS n FROM audit_event WHERE timestamp > now() - interval '10 minutes' AND (after_state::text LIKE $1)`, [`%${link}%`]
    )).rows[0];
    expect(audited.n).toBe(0);

    expect((await confirm(link)).body).toEqual({ confirmed: true });
    expect((await me(token)).emailVerified).toBe(true);
    expect((await confirm(link)).body).toEqual({ error: CONFIRM_LINK_INVALID, code: 'confirm_link_invalid' });
    expect((await ask(token)).body.code).toBe('email_already_confirmed');
    const events = (await data.owner.query(
      `SELECT action FROM audit_event WHERE subject_id = $1 AND action LIKE 'auth.email_%' ORDER BY timestamp`, [user.id]
    )).rows.map((r) => r.action);
    expect(events).toEqual(['auth.email_confirmation_requested', 'auth.email_confirmed']);
  });

  it('cannot be used to choose a password, and stops working once the address changes', async () => {
    const user = await data.user('confirm-changed', { tenant: T, role: 'cashier' });
    const token = (await login(app, user.email)).accessToken;
    await ask(token);
    const link = (await linkFor(user.id))!;
    expect((await call(app, 'POST', '/password/reset', { body: { token: link, newPassword: 'Brand-new-password-9' } })).status).toBe(400);

    await data.owner.query(`UPDATE "user" SET email = $2 WHERE id = $1`, [user.id, data.email('confirm-changed-new')]);
    expect((await confirm(link)).status).toBe(400);
    const row = (await data.owner.query('SELECT email_verified FROM "user" WHERE id = $1', [user.id])).rows[0];
    expect(row.email_verified).toBe(false);
  });

  it('refuses an expired, superseded or made-up link, and more than three requests an hour', async () => {
    const user = await data.user('confirm-busy', { tenant: T, role: 'cashier' });
    const token = (await login(app, user.email)).accessToken;
    await ask(token);
    const first = (await linkFor(user.id))!;
    await ask(token);
    const second = (await linkFor(user.id))!;
    expect(second).not.toBe(first);
    expect((await confirm(first)).status).toBe(400);
    for (let i = 2; i < MAX_PER_HOUR; i++) expect((await ask(token)).status).toBe(202);
    const tooMany = await ask(token);
    expect(tooMany.status).toBe(429);
    expect(tooMany.body.code).toBe('email_confirmation_too_many');

    const latest = (await linkFor(user.id))!;
    await data.owner.query(`UPDATE email_confirmation SET expires_at = now() - interval '1 second' WHERE user_id = $1`, [user.id]);
    expect((await confirm(latest)).status).toBe(400);
    expect((await confirm('x'.repeat(43))).status).toBe(400);
  });

  it('counts a password chosen from a reset link as confirming the address', async () => {
    const user = await data.user('confirm-reset', { tenant: T, role: 'cashier' });
    await requestPasswordReset(app.pg.system, user.email, null);
    const row = (await data.owner.query(
      `SELECT body_text FROM email_message WHERE user_id = $1 AND kind = 'password_reset' ORDER BY created_at DESC LIMIT 1`, [user.id]
    )).rows[0];
    const reset = /#token=([A-Za-z0-9_-]+)/.exec(row.body_text)![1]!;
    expect((await call(app, 'POST', '/password/reset', { body: { token: reset, newPassword: 'Brand-new-password-9' } })).status).toBe(200);
    expect((await data.owner.query('SELECT email_verified FROM "user" WHERE id = $1', [user.id])).rows[0].email_verified).toBe(true);
  });

  it('is delivered, not cancelled, and the link is blanked once it is sent', async () => {
    const user = await data.user('confirm-sent', { tenant: T, role: 'cashier' });
    const token = (await login(app, user.email)).accessToken;
    expect((await ask(token)).status).toBe(202);
    const delivered = await deliverTenantEmails(app, data.owner, T.tenantId);
    expect(delivered.sentTo).toContain(user.email);
    const row = (await data.owner.query(
      `SELECT status, body_text FROM email_message WHERE user_id = $1 AND kind = 'email_confirmation'`, [user.id]
    )).rows[0];
    expect(row).toEqual({ status: 'SENT', body_text: '[removed once sent]' });
  });
});
