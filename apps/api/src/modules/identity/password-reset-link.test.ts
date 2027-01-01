import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { PASSWORD, TestData, call, integrationEnabled, login, startApp, type TestTenant } from '../../test/fixtures.js';
import { MAX_ATTEMPTS, deliverPendingEmails, type EmailTransport } from '../../services/email.js';
import {
  MAX_PER_HOUR, RESET_LINK_INVALID, RESET_REQUESTED, invitationEmail, requestPasswordReset, resetEmail, resetLink, sendInvitation, tokenHash,
} from './password-reset-link.js';

describe('reset link', () => {
  it('carries the token in the fragment, never the query', () => {
    expect(resetLink('https://erp.example', 'abc_-1')).toBe('https://erp.example/reset-password#token=abc_-1');
  });

  it('keeps only a hash of the token', () => {
    expect(tokenHash('x')).toMatch(/^[0-9a-f]{64}$/);
    expect(tokenHash('x')).not.toBe(tokenHash('y'));
  });

  it('marks an invitation link as a welcome', () => {
    expect(resetLink('https://erp.example', 'abc', true)).toBe('https://erp.example/reset-password#token=abc&welcome=1');
    const en = invitationEmail('en', { company: 'Acme', inviter: 'Rania Haddad', email: 'a@b.test', link: 'L' });
    expect(en.subject).toBe('You are invited to Acme on Impact Accounting System');
    expect(en.body).toContain('Rania Haddad added you to Acme');
    expect(invitationEmail('ar', { company: 'Acme', inviter: 'R', email: 'a@b.test', link: 'L' }).body).toContain('خلال 7 أيام');
  });

  it('is worded in the person\'s language', () => {
    expect(resetEmail('ar', 'L').subject).toBe('إعادة تعيين كلمة المرور');
    expect(resetEmail('en-US', 'L').body).toContain('within 30 minutes:\nL\n');
    expect(resetEmail(undefined, 'L').subject).toBe('Reset your password');
  });
});

describe.skipIf(!integrationEnabled)('forgot password', () => {
  let app: FastifyInstance;
  let data: TestData;
  let T: TestTenant;
  const forgot = (email: string) => call(app, 'POST', '/password/forgot', { body: { email } });
  const choose = (token: string, newPassword: string) => call(app, 'POST', '/password/reset', { body: { token, newPassword } });
  const signIn = (email: string, password: string) => call(app, 'POST', '/login', { body: { email, password } });

  /** The token from the newest reset email to this user. */
  async function tokenFor(userId: string): Promise<string | null> {
    const row = (await data.owner.query(
      `SELECT body_text FROM email_message WHERE user_id = $1 AND kind = 'password_reset' ORDER BY created_at DESC LIMIT 1`, [userId]
    )).rows[0];
    return row ? /#token=([A-Za-z0-9_-]+)/.exec(row.body_text)?.[1] ?? null : null;
  }

  async function requests(userId: string): Promise<number> {
    return (await data.owner.query('SELECT count(*)::int AS n FROM password_reset_request WHERE user_id = $1', [userId])).rows[0].n;
  }

  /** The route answers before the work is done: wait for it (up to 15 s; the full suite can be slow). */
  async function waitFor(check: () => Promise<boolean>): Promise<void> {
    for (let i = 0; i < 150; i++) {
      if (await check()) return;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    throw new Error('timed out');
  }

  beforeAll(async () => {
    app = await startApp();
    data = new TestData();
    T = await data.tenant('pwlink');
  });

  afterAll(async () => {
    await app?.close();
    await data?.cleanup();
  });

  it('answers the same for a known and an unknown address, and emails only the known one', async () => {
    const user = await data.user('pwlink-clerk', { tenant: T, role: 'ar_clerk', profile: { language: 'en-US' } });
    const unknown = await forgot(data.email('pwlink-nobody'));
    const known = await forgot(user.email.toUpperCase());
    expect(unknown.status).toBe(202);
    expect(known.status).toBe(202);
    expect(known.body).toEqual(unknown.body);
    expect(known.body.message).toBe(RESET_REQUESTED);

    await waitFor(async () => (await tokenFor(user.id)) !== null);
    const email = (await data.owner.query(
      `SELECT tenant_id, to_address, subject, body_text FROM email_message WHERE user_id = $1 AND kind = 'password_reset'`, [user.id]
    )).rows[0];
    expect(email.tenant_id).toBe(T.tenantId);
    expect(email.to_address).toBe(user.email);
    expect(email.subject).toBe('Reset your password');
    const token = (await tokenFor(user.id))!;
    // Only the hash is stored, and neither the token nor the email text reaches the audit trail.
    const stored = (await data.owner.query('SELECT token_hash FROM password_reset_request WHERE user_id = $1', [user.id])).rows[0];
    expect(stored.token_hash).toBe(tokenHash(token));
    const audited = (await data.owner.query(
      `SELECT count(*)::int AS n FROM audit_event WHERE timestamp > now() - interval '10 minutes' AND (after_state::text LIKE $1 OR after_state::text LIKE $2)`,
      [`%${token}%`, `%${stored.token_hash}%`]
    )).rows[0];
    expect(audited.n).toBe(0);
    const emailAudit = (await data.owner.query(
      `SELECT after_state ->> 'body_text' AS body FROM audit_event WHERE tenant_id = $1 AND subject_type = 'email_message' ORDER BY timestamp DESC LIMIT 1`,
      [T.tenantId]
    )).rows[0];
    expect(emailAudit.body).toBe('[REDACTED]');
    // The request is audited after the reply and the stored token: wait for it.
    const requestedRows = async () => (await data.owner.query(
      `SELECT result FROM audit_event WHERE subject_id = $1 AND action = 'auth.password_reset_requested'`, [user.id]
    )).rows;
    await waitFor(async () => (await requestedRows()).length > 0);
    const requested = await requestedRows();
    expect(requested.map((r) => r.result)).toEqual(['SUCCESS']);
  });

  it('lets the link set a new password once: signs out everywhere, unlocks, ends an administrator reset', async () => {
    const user = await data.user('pwlink-locked', { tenant: T, role: 'cashier' });
    const session = await signIn(user.email, PASSWORD);
    await data.owner.query(
      `UPDATE "user" SET failed_login_attempts = 5, locked_until = now() + interval '1 hour', password_change_required = true WHERE id = $1`,
      [user.id]
    );
    await requestPasswordReset(app.pg.system, user.email, '127.0.0.1');
    const token = (await tokenFor(user.id))!;

    expect((await choose(token, 'short')).status).toBe(400);
    // An easy-to-guess password is refused without using up the link.
    expect((await choose(token, 'Password12345')).body).toEqual({ error: 'Choose a password that is not built on a common word such as "password"', code: 'password_common_word' });
    expect((await choose(token, `${user.email.split('@')[0]}-2026`)).body.code).toBe('password_from_email');
    const done = await choose(token, 'Brand-new-password-9');
    expect(done.status).toBe(200);
    expect((await choose(token, 'Another-password-10')).body).toEqual({ error: RESET_LINK_INVALID, code: 'reset_link_invalid' });

    expect((await signIn(user.email, PASSWORD)).status).toBe(401);
    const after = await signIn(user.email, 'Brand-new-password-9');
    expect(after.status).toBe(200);
    expect(after.body.user.passwordChangeRequired).toBe(false);
    expect((await call(app, 'POST', '/refresh', { body: { refreshToken: session.body.refreshToken } })).status).toBe(401);
    const event = (await data.owner.query(
      `SELECT result FROM audit_event WHERE subject_id = $1 AND action = 'auth.password_reset_by_link'`, [user.id]
    )).rows;
    expect(event).toEqual([{ result: 'SUCCESS' }]);
  });

  it('refuses an expired, superseded or made-up token', async () => {
    const user = await data.user('pwlink-expiry', { tenant: T, role: 'cashier' });
    await requestPasswordReset(app.pg.system, user.email, null);
    const first = (await tokenFor(user.id))!;
    await requestPasswordReset(app.pg.system, user.email, null);
    const second = (await tokenFor(user.id))!;
    expect(second).not.toBe(first);
    expect((await choose(first, 'Brand-new-password-9')).status).toBe(400);

    await data.owner.query('UPDATE password_reset_request SET expires_at = now() - interval \'1 second\' WHERE user_id = $1', [user.id]);
    expect((await choose(second, 'Brand-new-password-9')).status).toBe(400);
    expect((await choose('x'.repeat(43), 'Brand-new-password-9')).status).toBe(400);
    expect((await signIn(user.email, PASSWORD)).status).toBe(200);
  });

  it('sends no link to a platform operator, an inactive user, a former member, or after three in an hour', async () => {
    const operator = await data.user('pwlink-operator', { tenant: T, role: 'platform_operator' });
    expect(await requestPasswordReset(app.pg.system, operator.email, null)).toMatchObject({ queued: false, reason: 'platform_operator' });

    const suspended = await data.user('pwlink-suspended', { tenant: T, role: 'cashier' });
    await data.owner.query(`UPDATE "user" SET status = 'SUSPENDED' WHERE id = $1`, [suspended.id]);
    expect(await requestPasswordReset(app.pg.system, suspended.email, null)).toMatchObject({ queued: false, reason: 'unknown' });

    const former = await data.user('pwlink-former', { tenant: T, role: 'cashier' });
    await data.owner.query(`UPDATE membership SET status = 'REMOVED' WHERE user_id = $1`, [former.id]);
    expect(await requestPasswordReset(app.pg.system, former.email, null)).toMatchObject({ queued: false, reason: 'no_company' });

    const busy = await data.user('pwlink-busy', { tenant: T, role: 'cashier' });
    for (let i = 0; i < MAX_PER_HOUR; i++) expect((await requestPasswordReset(app.pg.system, busy.email, null)).queued).toBe(true);
    expect(await requestPasswordReset(app.pg.system, busy.email, null)).toMatchObject({ queued: false, reason: 'too_many' });
    expect(await requests(busy.id)).toBe(MAX_PER_HOUR);
    // A suspended user's token stops working too.
    const token = (await tokenFor(busy.id))!;
    await data.owner.query(`UPDATE "user" SET status = 'SUSPENDED' WHERE id = $1`, [busy.id]);
    expect((await choose(token, 'Brand-new-password-9')).status).toBe(400);
  });

  it('blanks the link in the outbox once the email is sent', async () => {
    const user = await data.user('pwlink-sent', { tenant: T, role: 'cashier' });
    await requestPasswordReset(app.pg.system, user.email, null);
    const transport: EmailTransport = { name: 'test', send: async () => undefined };
    await deliverPendingEmails(app, transport, { tenantId: T.tenantId, from: 'ERP <erp@x.test>' });
    // The dev server's own worker may have sent it first; either way it ends sent and blank.
    const row = (await data.owner.query(
      `SELECT status, body_text FROM email_message WHERE user_id = $1 AND kind = 'password_reset'`, [user.id]
    )).rows[0];
    expect(row).toEqual({ status: 'SENT', body_text: '[removed once sent]' });
  });

  it('blanks the link too when the email is given up on', async () => {
    const user = await data.user('pwlink-bounced', { tenant: T, role: 'cashier' });
    await requestPasswordReset(app.pg.system, user.email, null);
    const broken: EmailTransport = { name: 'test', send: async () => { throw new Error('SMTP 550 no such mailbox'); } };
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
      await data.owner.query(`UPDATE email_message SET next_attempt_at = now() WHERE user_id = $1 AND status = 'PENDING'`, [user.id]);
      await deliverPendingEmails(app, broken, { tenantId: T.tenantId, from: 'ERP <erp@x.test>' });
    }
    const row = (await data.owner.query(
      `SELECT status, body_text FROM email_message WHERE user_id = $1 AND kind = 'password_reset'`, [user.id]
    )).rows[0];
    // FAILED here; SENT only if the dev server's worker got to it first. Blank either way.
    expect(['FAILED', 'SENT']).toContain(row.status);
    expect(row.body_text).toBe('[removed once sent]');
  });

  it('limits how often anyone may ask', async () => {
    const statuses: number[] = [];
    for (let i = 0; i < 12; i++) statuses.push((await forgot(data.email(`pwlink-flood-${i}`))).status);
    expect(statuses).toContain(429);
  });
});

describe.skipIf(!integrationEnabled)('invitations', () => {
  let app: FastifyInstance;
  let data: TestData;
  let T: TestTenant;
  let admin: string;
  let adminId: string;

  async function invitation(userId: string): Promise<{ subject: string; token: string; welcome: boolean } | null> {
    const row = (await data.owner.query(
      `SELECT subject, body_text FROM email_message WHERE user_id = $1 AND kind = 'user_invitation' ORDER BY created_at DESC LIMIT 1`, [userId]
    )).rows[0];
    const match = row && /#token=([A-Za-z0-9_-]+)(&welcome=1)?/.exec(row.body_text);
    return match ? { subject: row.subject, token: match[1]!, welcome: Boolean(match[2]) } : null;
  }
  const listed = async (email: string) =>
    (await call(app, 'GET', `/users?email=${encodeURIComponent(email)}`, { token: admin })).body.users[0];

  beforeAll(async () => {
    app = await startApp();
    data = new TestData();
    T = await data.tenant('invite');
    const a = await data.user('invite-admin', { tenant: T, role: 'tenant_admin', profile: { firstName: 'Rania', lastName: 'Haddad' } });
    admin = (await login(app, a.email)).accessToken;
    adminId = a.id;
  });

  afterAll(async () => {
    await app?.close();
    await data?.cleanup();
  });

  /**
   * A fresh invitation whose link can still be read: the routes have the email sent at
   * once (by whichever worker takes the job), and a sent email no longer holds its link.
   */
  async function readableInvitation(userId: string) {
    expect(await sendInvitation(app.pg.system, userId, T.tenantId, adminId)).toBe(true);
    return (await invitation(userId))!;
  }

  it('emails someone added without a password a link to choose one', async () => {
    const email = data.email('invite-new');
    const created = await call(app, 'POST', '/users', { token: admin, body: { email, firstName: 'New', lastName: 'Clerk' } });
    expect(created.status).toBe(201);
    expect(created.body.invited).toBe(true);
    expect((await listed(email)).passwordSet).toBe(false);

    const queued = (await data.owner.query(
      `SELECT subject FROM email_message WHERE user_id = $1 AND kind = 'user_invitation'`, [created.body.id]
    )).rows;
    expect(queued).toEqual([{ subject: expect.stringMatching(/^You are invited to test-invite-.+ on Impact Accounting System$/) }]);
    const request = (await data.owner.query(
      `SELECT purpose, expires_at > now() + interval '6 days' AS week FROM password_reset_request WHERE user_id = $1`, [created.body.id]
    )).rows[0];
    expect(request).toEqual({ purpose: 'invite', week: true });
    // The message was recorded once, with its body (the link) redacted. A mail worker may already be
    // sending it, which adds update events: those must not carry the body either.
    const audited = (await data.owner.query(
      `SELECT action, before_state ->> 'body_text' AS before_body, after_state ->> 'body_text' AS body FROM audit_event
       WHERE subject_type = 'email_message' AND subject_id IN (SELECT id FROM email_message WHERE user_id = $1)`, [created.body.id]
    )).rows;
    expect(audited.filter((r) => r.action === 'email_message.insert').map((r) => r.body)).toEqual(['[REDACTED]']);
    for (const event of audited) {
      if (event.action !== 'email_message.delete') expect(event.body, event.action).toBe('[REDACTED]');
      if (event.action !== 'email_message.insert') expect(event.before_body, event.action).toBe('[REDACTED]');
    }

    const sent = await readableInvitation(created.body.id);
    expect(sent.welcome).toBe(true);

    const chosen = await call(app, 'POST', '/password/reset', { body: { token: sent.token, newPassword: 'My-first-password-1' } });
    expect(chosen.status).toBe(200);
    expect((await call(app, 'POST', '/login', { body: { email, password: 'My-first-password-1' } })).status).toBe(200);
    expect((await listed(email)).passwordSet).toBe(true);
    // Done: no invitation to send again.
    expect((await call(app, 'POST', `/users/${created.body.id}/invitation`, { token: admin })).status).toBe(409);
  });

  it('sends the invitation again with a new link, only to a member without a password, by someone who adds users', async () => {
    const email = data.email('invite-again');
    const created = await call(app, 'POST', '/users', { token: admin, body: { email, firstName: 'Late', lastName: 'Joiner' } });
    const first = await readableInvitation(created.body.id);
    const again = await call(app, 'POST', `/users/${created.body.id}/invitation`, { token: admin });
    expect(again.body).toEqual({ sent: true });
    expect(await data.owner.query(`SELECT 1 FROM email_message WHERE user_id = $1 AND kind = 'user_invitation'`, [created.body.id]))
      .toMatchObject({ rowCount: 3 });
    expect((await call(app, 'POST', '/password/reset', { body: { token: first.token, newPassword: 'My-first-password-1' } })).status).toBe(400);

    const clerk = await data.user('invite-clerk', { tenant: T, role: 'ar_clerk' });
    const clerkToken = (await login(app, clerk.email)).accessToken;
    expect((await call(app, 'POST', `/users/${created.body.id}/invitation`, { token: clerkToken })).status).toBe(403);
    const other = await data.tenant('invite-other');
    const stranger = await data.user('invite-stranger', { tenant: other, role: 'cashier' });
    expect((await call(app, 'POST', `/users/${stranger.id}/invitation`, { token: admin })).status).toBe(404);

    // A lost invitation can also be replaced from the sign-in page.
    expect(await requestPasswordReset(app.pg.system, email, null)).toMatchObject({ queued: true });
  });

  it('sends nothing when the administrator sets the password', async () => {
    const email = data.email('invite-set');
    const created = await call(app, 'POST', '/users', { token: admin, body: { email, firstName: 'Set', lastName: 'Already', password: 'Given-password-123' } });
    expect(created.body.invited).toBe(false);
    expect(await invitation(created.body.id)).toBeNull();
    expect((await listed(email)).passwordSet).toBe(true);
  });
});
