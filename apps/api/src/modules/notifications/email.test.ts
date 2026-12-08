import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { TestData, integrationEnabled, startApp, type TestTenant } from '../../test/fixtures.js';
import {
  MAX_ATTEMPTS, appUrl, createEmailTransport, deliverPendingEmails, logTransport, mailTransportSetting, retryDelayMinutes,
  type EmailTransport, type OutgoingEmail,
} from '../../services/email.js';
import { runPeriodCloseReminders } from './period-close-reminders.js';

describe('email settings', () => {
  it('logs emails in development and keeps them queued elsewhere unless set', () => {
    expect(mailTransportSetting({ NODE_ENV: 'development', MAIL_TRANSPORT: undefined })).toBe('log');
    expect(mailTransportSetting({ NODE_ENV: 'test', MAIL_TRANSPORT: undefined })).toBe('none');
    expect(mailTransportSetting({ NODE_ENV: 'production', MAIL_TRANSPORT: undefined })).toBe('none');
    expect(mailTransportSetting({ NODE_ENV: 'production', MAIL_TRANSPORT: 'smtp' })).toBe('smtp');
  });

  it('needs SMTP_URL for smtp, and gives no transport for none', async () => {
    const log = { info: () => undefined };
    await expect(createEmailTransport({ NODE_ENV: 'production', MAIL_TRANSPORT: 'smtp', SMTP_URL: undefined }, log)).rejects.toThrow('SMTP_URL');
    expect(await createEmailTransport({ NODE_ENV: 'test', MAIL_TRANSPORT: undefined, SMTP_URL: undefined }, log)).toBeNull();
    expect((await createEmailTransport({ NODE_ENV: 'development', MAIL_TRANSPORT: undefined, SMTP_URL: undefined }, log))?.name).toBe('log');
  });

  it('writes to the log with the log transport', async () => {
    const lines: object[] = [];
    await logTransport({ info: (obj) => lines.push(obj) }).send({ from: 'a@x.test', to: 'b@x.test', subject: 'S', text: 'T' });
    expect(lines).toEqual([{ to: 'b@x.test', subject: 'S', text: 'T' }]);
  });

  it('backs off between attempts', () => {
    expect([1, 2, 3, 4, 5].map(retryDelayMinutes)).toEqual([5, 15, 60, 240, 240]);
  });

  it('links to the web app', () => {
    expect(appUrl({ APP_URL: 'https://erp.example.com/', CORS_ORIGIN: 'http://localhost:3000' })).toBe('https://erp.example.com');
    expect(appUrl({ APP_URL: undefined, CORS_ORIGIN: 'http://localhost:3000, http://other' })).toBe('http://localhost:3000');
  });
});

describe.skipIf(!integrationEnabled)('reminder emails', () => {
  let app: FastifyInstance;
  let data: TestData;
  let T: TestTenant;
  let november: string;
  let director: { id: string; email: string };
  let admin: { id: string; email: string };
  const sent: OutgoingEmail[] = [];
  const working: EmailTransport = { name: 'test', send: async (email) => { sent.push(email); } };
  const broken: EmailTransport = { name: 'test', send: async () => { throw new Error('SMTP 421 try later'); } };

  const remind = (today: string) => runPeriodCloseReminders(app, { today, tenantId: T.tenantId, appUrl: 'https://erp.test' });
  const deliver = (transport: EmailTransport) => deliverPendingEmails(app, transport, { tenantId: T.tenantId, from: 'ERP <erp@x.test>' });
  const emails = async () => (await data.owner.query(
    `SELECT user_id, to_address, subject, body_text, status, attempts, last_error, delivered_via FROM email_message WHERE tenant_id = $1 ORDER BY created_at, to_address`,
    [T.tenantId]
  )).rows;
  const dueNow = () => data.owner.query(`UPDATE email_message SET next_attempt_at = now() WHERE tenant_id = $1 AND status = 'PENDING'`, [T.tenantId]);

  beforeAll(async () => {
    app = await startApp();
    data = new TestData();
    T = await data.tenant('email');
    const calendar = (await data.owner.query('SELECT fiscal_calendar_id FROM period WHERE id = $1', [T.periodId])).rows[0].fiscal_calendar_id;
    november = (await data.owner.query(
      `INSERT INTO period (fiscal_calendar_id, period_number, start_date, end_date, state) VALUES ($1, 11, '2026-11-01', '2026-11-30', 'OPEN') RETURNING id`,
      [calendar]
    )).rows[0].id;
    admin = await data.user('email-admin', { tenant: T, role: 'tenant_admin' });
    director = await data.user('email-director', { tenant: T, role: 'finance_director' });
    await data.user('email-clerk', { tenant: T, role: 'ap_clerk' });
  });

  beforeEach(() => { sent.length = 0; });

  afterAll(async () => {
    await data?.owner.query('DELETE FROM email_message WHERE tenant_id = $1', [T?.tenantId]);
    await app?.close();
    await data?.cleanup();
  });

  it('keeps emails queued in tests (no transport)', () => {
    expect(mailTransportSetting({ NODE_ENV: process.env['NODE_ENV'] as 'test', MAIL_TRANSPORT: undefined })).toBe('none');
  });

  it('queues one email per reminder and sends it', async () => {
    const [result] = await remind('2026-12-08');
    expect(result).toMatchObject({ outcome: 'reminded', recipients: 2, emailed: 2 });

    const queued = await emails();
    expect(queued.map((e) => e.to_address).sort()).toEqual([admin.email, director.email].sort());
    expect(queued[0]).toMatchObject({ status: 'PENDING', attempts: 0, subject: 'Close Period 11 for Entity email' });
    expect(queued[0].body_text).toContain('Period 11 ended on 2026-11-30 (8 days ago) and is still OPEN.');
    expect(queued[0].body_text).toContain('Open the Periods screen: https://erp.test/periods');

    expect(await deliver(working)).toEqual({ sent: 2, retrying: 0, failed: 0, cancelled: 0 });
    expect(sent.map((e) => e.to).sort()).toEqual([admin.email, director.email].sort());
    expect(sent[0]).toMatchObject({ from: 'ERP <erp@x.test>', subject: 'Close Period 11 for Entity email' });
    expect((await emails()).every((e) => e.status === 'SENT' && e.delivered_via === 'test')).toBe(true);

    // Nothing left to send.
    expect(await deliver(working)).toEqual({ sent: 0, retrying: 0, failed: 0, cancelled: 0 });
  });

  it('does not email again the next days, but again after a week unread', async () => {
    expect((await remind('2026-12-09'))[0]!.emailed).toBe(0);
    expect((await remind('2026-12-14'))[0]!.emailed).toBe(0);

    // The director read it: only the admin, still unread, is emailed a week later.
    await data.owner.query(`UPDATE notification SET read_at = '2026-12-14T10:00:00Z' WHERE user_id = $1`, [director.id]);
    expect((await remind('2026-12-15'))[0]!.emailed).toBe(1);
    const latest = (await emails()).filter((e) => e.status === 'PENDING');
    expect(latest.map((e) => e.to_address)).toEqual([admin.email]);
    expect(latest[0].body_text).toContain('(15 days ago)');
    await deliver(working);
  });

  it('retries a failed send with back-off, then gives up', async () => {
    await data.owner.query(`UPDATE notification SET emailed_at = '2026-12-01', read_at = NULL WHERE user_id = $1`, [director.id]);
    expect((await remind('2026-12-16'))[0]!.emailed).toBe(1);

    expect(await deliver(broken)).toEqual({ sent: 0, retrying: 1, failed: 0, cancelled: 0 });
    let row = (await emails()).find((e) => e.status !== 'SENT')!;
    expect(row).toMatchObject({ status: 'PENDING', attempts: 1, last_error: 'SMTP 421 try later' });
    // Not due yet: waits for the back-off.
    expect(await deliver(working)).toEqual({ sent: 0, retrying: 0, failed: 0, cancelled: 0 });

    for (let attempt = 2; attempt <= MAX_ATTEMPTS; attempt++) {
      await dueNow();
      await deliver(broken);
    }
    row = (await emails()).find((e) => e.status !== 'SENT')!;
    expect(row).toMatchObject({ status: 'FAILED', attempts: MAX_ATTEMPTS });
    await dueNow();
    expect(await deliver(working)).toEqual({ sent: 0, retrying: 0, failed: 0, cancelled: 0 });
  });

  it('cancels emails no longer worth sending', async () => {
    await data.owner.query(`UPDATE notification SET emailed_at = '2026-12-01', read_at = NULL WHERE tenant_id = $1`, [T.tenantId]);
    expect((await remind('2026-12-17'))[0]!.emailed).toBe(2);

    // The director left the company; then the period was closed.
    await data.owner.query(`UPDATE membership SET status = 'REMOVED' WHERE user_id = $1`, [director.id]);
    expect(await deliver(broken)).toMatchObject({ cancelled: 1, retrying: 1 });
    await data.owner.query(`UPDATE period SET state = 'CLOSED' WHERE id = $1`, [november]);
    await remind('2026-12-18'); // removes the period's reminders
    expect(await deliver(working)).toEqual({ sent: 0, retrying: 0, failed: 0, cancelled: 1 });

    const cancelled = (await emails()).filter((e) => e.status === 'CANCELLED').map((e) => e.last_error).sort();
    expect(cancelled).toEqual(['The notification no longer exists', 'The recipient is no longer an active member']);
    expect(sent).toEqual([]);
  });
});
