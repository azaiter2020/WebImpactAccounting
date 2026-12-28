import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { MAX_ATTEMPTS, deliverPendingEmails } from '../../services/email.js';
import { TestData, call, deliverTenantEmails, integrationEnabled, login, startApp, type TestTenant } from '../../test/fixtures.js';

describe.skipIf(!integrationEnabled)('Emails sent (the outbox, for administrators)', () => {
  let app: FastifyInstance;
  let data: TestData;
  let T: TestTenant;
  let other: TestTenant;
  let admin: { id: string; email: string };
  let adminToken: string;

  async function queue(tenant: TestTenant, userId: string, kind: string, status: string, extra: { to?: string; subject?: string; error?: string; body?: string } = {}) {
    return (await data.owner.query(
      `INSERT INTO email_message (tenant_id, user_id, kind, to_address, subject, body_text, status, attempts, last_error, sent_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) RETURNING id`,
      [tenant.tenantId, userId, kind, extra.to ?? 'buyer@example.test', extra.subject ?? `Subject ${kind}`, extra.body ?? 'Secret text #token=abc',
        status, status === 'FAILED' ? 5 : status === 'SENT' ? 1 : 0, extra.error ?? (status === 'FAILED' ? 'SMTP 550 no such mailbox' : null), status === 'SENT' ? new Date() : null]
    )).rows[0].id as string;
  }

  beforeAll(async () => {
    app = await startApp();
    data = new TestData();
    T = await data.tenant('outbox');
    other = await data.tenant('outbox-other');
    admin = await data.user('outbox-admin', { tenant: T, role: 'tenant_admin' });
    adminToken = (await login(app, admin.email)).accessToken;
  });

  afterAll(async () => {
    await app?.close();
    await data?.cleanup();
  });

  it('lists the company\'s emails newest first, never their text, with counts by status', async () => {
    const stranger = await data.user('outbox-stranger', { tenant: other, role: 'tenant_admin' });
    await queue(other, stranger.id, 'customer_invoice', 'FAILED', { to: 'not-ours@example.test' });
    const sent = await queue(T, admin.id, 'customer_invoice', 'SENT', { to: 'paid@example.test', subject: 'Invoice INV-1' });
    const failed = await queue(T, admin.id, 'customer_statement', 'FAILED', { to: 'bounce@example.test', subject: 'Statement' });

    const res = await call(app, 'GET', '/email-messages', { token: adminToken });
    expect(res.status).toBe(200);
    const ids = res.body.emails.map((e: { id: string }) => e.id);
    expect(ids.indexOf(failed)).toBeLessThan(ids.indexOf(sent));
    expect(res.body.emails.some((e: { to: string }) => e.to === 'not-ours@example.test')).toBe(false);
    expect(JSON.stringify(res.body)).not.toContain('#token=');
    const bounced = res.body.emails.find((e: { id: string }) => e.id === failed);
    expect(bounced).toMatchObject({
      kind: 'customer_statement', to: 'bounce@example.test', subject: 'Statement', status: 'FAILED', attempts: 5,
      lastError: 'SMTP 550 no such mailbox', sentAt: null, nextAttemptAt: null, retriable: true, user: { id: admin.id },
    });
    expect(bounced).not.toHaveProperty('body');
    expect(res.body.counts.SENT).toBeGreaterThanOrEqual(1);
    expect(res.body.counts.FAILED).toBeGreaterThanOrEqual(1);
    expect(res.body.kinds).toEqual(expect.arrayContaining(['customer_invoice', 'customer_statement']));

    const onlyFailed = await call(app, 'GET', '/email-messages?status=FAILED', { token: adminToken });
    expect(onlyFailed.body.emails.every((e: { status: string }) => e.status === 'FAILED')).toBe(true);
    const found = await call(app, 'GET', '/email-messages?q=PAID%40', { token: adminToken });
    expect(found.body.emails.map((e: { id: string }) => e.id)).toEqual([sent]);
    const byKind = await call(app, 'GET', '/email-messages?kind=customer_invoice', { token: adminToken });
    expect(byKind.body.emails.map((e: { id: string }) => e.id)).toContain(sent);
    expect(byKind.body.emails.map((e: { id: string }) => e.id)).not.toContain(failed);
  });

  it('pages with before, and says when there are more', async () => {
    for (let i = 0; i < 3; i++) await queue(T, admin.id, 'payment_advice', 'SENT', { subject: `Advice ${i}` });
    const first = await call(app, 'GET', '/email-messages?kind=payment_advice&limit=2', { token: adminToken });
    expect(first.body.emails).toHaveLength(2);
    expect(first.body.more).toBe(true);
    const next = await call(app, 'GET', `/email-messages?kind=payment_advice&limit=2&before=${first.body.emails[1].id}`, { token: adminToken });
    expect(next.body.emails).toHaveLength(1);
    expect(next.body.more).toBe(false);
    const all = [...first.body.emails, ...next.body.emails].map((e: { subject: string }) => e.subject).sort();
    expect(all).toEqual(['Advice 0', 'Advice 1', 'Advice 2']);
  });

  it('sends a failed email again, and it goes', async () => {
    const failed = await queue(T, admin.id, 'payment_reminder', 'FAILED', { to: 'late-payer@example.test', body: 'Please pay' });
    const res = await call(app, 'POST', `/email-messages/${failed}/retry`, { token: adminToken });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ id: failed, attempts: 0, lastError: null, retriable: false });
    expect(['PENDING', 'SENT']).toContain(res.body.status);
    const delivered = await deliverTenantEmails(app, data.owner, T.tenantId);
    expect(delivered.sentTo).toContain('late-payer@example.test');

    const again = await call(app, 'POST', `/email-messages/${failed}/retry`, { token: adminToken });
    expect(again.status).toBe(409);
    expect(again.body).toMatchObject({ code: 'email_retry_not_failed', details: { status: 'SENT' } });
  });

  it('keeps the file of a failed document email, so sending it again sends the file too', async () => {
    const file = { filename: 'INV-9.pdf', contentType: 'application/pdf', contentBase64: 'JVBERi0=' };
    const withFile = async (kind: string) => {
      const id = await queue(T, admin.id, kind, 'PENDING', { to: `${kind}@example.test` });
      await data.owner.query('UPDATE email_message SET attachments = $2, attempts = $3 WHERE id = $1', [id, JSON.stringify([file]), MAX_ATTEMPTS - 1]);
      return id;
    };
    const invoice = await withFile('customer_invoice');
    const report = await withFile('report_schedule_run');
    await deliverPendingEmails(app, { name: 'down', send: async () => { throw new Error('SMTP is down'); } }, { tenantId: T.tenantId, from: 'ERP <erp@x.test>' });
    const row = async (id: string) => (await data.owner.query('SELECT status, attachments FROM email_message WHERE id = $1', [id])).rows[0];
    expect(await row(invoice)).toEqual({ status: 'FAILED', attachments: [file] });
    // A failed report is run again instead: its file goes.
    expect(await row(report)).toEqual({ status: 'FAILED', attachments: null });

    expect((await call(app, 'POST', `/email-messages/${invoice}/retry`, { token: adminToken })).status).toBe(200);
    const sent: unknown[] = [];
    await deliverPendingEmails(app, { name: 'test', send: async (email) => { sent.push(email.attachments); } }, { tenantId: T.tenantId, from: 'ERP <erp@x.test>' });
    expect(sent).toEqual([[file]]);
    expect(await row(invoice)).toEqual({ status: 'SENT', attachments: null });
  });

  it.each(['password_reset', 'user_invitation', 'email_confirmation', 'report_schedule_run'])(
    'does not send a failed %s again: its link or attachment is gone',
    async (kind) => {
      const failed = await queue(T, admin.id, kind, 'FAILED', { body: '[removed once sent]' });
      const listed = await call(app, 'GET', `/email-messages?kind=${kind}`, { token: adminToken });
      expect(listed.body.emails.find((e: { id: string }) => e.id === failed).retriable).toBe(false);
      const res = await call(app, 'POST', `/email-messages/${failed}/retry`, { token: adminToken });
      expect(res.status).toBe(409);
      expect(res.body).toMatchObject({ code: 'email_retry_gone', details: { kind } });
      const row = (await data.owner.query('SELECT status FROM email_message WHERE id = $1', [failed])).rows[0];
      expect(row.status).toBe('FAILED');
    }
  );

  it('does not find another company\'s email', async () => {
    const stranger = await data.user('outbox-stranger-2', { tenant: other, role: 'tenant_admin' });
    const theirs = await queue(other, stranger.id, 'customer_receipt', 'FAILED');
    const res = await call(app, 'POST', `/email-messages/${theirs}/retry`, { token: adminToken });
    expect(res.status).toBe(404);
    expect(res.body.code).toBe('email_not_found');
    expect((await data.owner.query('SELECT status FROM email_message WHERE id = $1', [theirs])).rows[0].status).toBe('FAILED');
  });

  it('lets the auditor look but not send, and nobody else in', async () => {
    const auditor = await data.user('outbox-auditor', { tenant: T, role: 'auditor' });
    const auditorToken = (await login(app, auditor.email)).accessToken;
    expect((await call(app, 'GET', '/email-messages', { token: auditorToken })).status).toBe(200);
    const failed = await queue(T, admin.id, 'customer_invoice', 'FAILED');
    const refused = await call(app, 'POST', `/email-messages/${failed}/retry`, { token: auditorToken });
    expect(refused.status).toBe(403);

    const clerk = await data.user('outbox-clerk', { tenant: T, role: 'ar_clerk' });
    const clerkToken = (await login(app, clerk.email)).accessToken;
    expect((await call(app, 'GET', '/email-messages', { token: clerkToken })).status).toBe(403);
    expect((await call(app, 'POST', `/email-messages/${failed}/retry`, { token: clerkToken })).status).toBe(403);
  });
});
