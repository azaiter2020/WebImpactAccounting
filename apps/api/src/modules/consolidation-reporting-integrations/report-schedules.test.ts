import { Buffer } from 'node:buffer';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { deliverPendingEmails, type EmailTransport } from '../../services/email.js';
import { TestData, call, integrationEnabled, login, startApp, type TestTenant } from '../../test/fixtures.js';
import { emailScheduledRun, nextRunAt, runDueSchedules, scheduleProblem, scheduledRunEmail } from './report-schedules.js';

describe('schedule timing', () => {
  const now = new Date('2026-12-15T00:00:00Z');

  it('reads the cron expression in the schedule\'s time zone', () => {
    // Beirut is UTC+2 in December.
    expect(nextRunAt('0 7 * * *', 'Asia/Beirut', now).toISOString()).toBe('2026-12-15T05:00:00.000Z');
    expect(nextRunAt('0 7 * * *', 'UTC', now).toISOString()).toBe('2026-12-15T07:00:00.000Z');
    expect(nextRunAt('0 6 1 * *', 'Asia/Beirut', now).toISOString()).toBe('2027-01-01T04:00:00.000Z');
  });

  it('accepts a sound schedule and says what is wrong with others', () => {
    expect(scheduleProblem('0 7 * * 1', 'Asia/Beirut', now)).toBeNull();
    expect(scheduleProblem('0 * * * *', 'UTC', now)).toBeNull();
    expect(scheduleProblem('0 7 * * 1', 'Mars/Olympus', now)?.error).toMatch(/^Unknown time zone Mars\/Olympus/);
    expect(scheduleProblem('every monday', 'UTC', now)?.error).toMatch(/^Invalid cron expression "every monday"/);
    expect(scheduleProblem('* * * * *', 'UTC', now)?.error).toBe('A report schedule runs at most once an hour');
    expect(scheduleProblem('0,30 * * * *', 'UTC', now)?.error).toBe('A report schedule runs at most once an hour');
    expect(scheduleProblem('0 7 30 2 *', 'UTC', now)).not.toBeNull();
    expect(scheduleProblem('* * * * *', 'UTC', now)?.code).toBe('schedule_too_often');
    expect(scheduleProblem('0 7 * * 1', 'Mars/Olympus', now)).toMatchObject({ code: 'schedule_timezone_unknown', details: { timezone: 'Mars/Olympus' } });
  });
});

describe('a scheduled run\'s email', () => {
  const facts = { ok: true, schedule: 'Morning BS', report: 'Daily balance sheet', at: '2026-12-22 06:00', error: null, link: 'https://erp.test/reports/custom', attachment: 'bs.csv' };
  it('is worded in English or Arabic', () => {
    expect(scheduledRunEmail(facts).subject).toBe('Report ready: Daily balance sheet');
    const ar = scheduledRunEmail(facts, 'ar');
    expect(ar.subject).toBe('التقرير جاهز: Daily balance sheet');
    expect(ar.body).toContain('شُغّل التقرير المجدول «Morning BS» (Daily balance sheet) في 2026-12-22 06:00 بالتوقيت العالمي.');
    expect(ar.body).toContain('افتحه في Impact Accounting System: https://erp.test/reports/custom');
    expect(ar.body).toContain('الأرقام مرفقة في ملف CSV (bs.csv).');
    const failed = scheduledRunEmail({ ...facts, ok: false, error: null, attachment: null }, 'ar');
    expect(failed.subject).toBe('تعذّر تشغيل التقرير: Daily balance sheet');
    expect(failed.body).toContain('لم يُسجَّل سبب');
    expect(failed.body).not.toContain('CSV');
  });
});

describe.skipIf(!integrationEnabled)('report schedules', () => {
  let app: FastifyInstance;
  let data: TestData;
  let T: TestTenant;
  let other: TestTenant;
  let adminToken: string;
  let admin: { id: string; email: string };
  let deputy: { id: string; token: string };
  let otherToken: string;
  let definitionId: string;

  beforeAll(async () => {
    app = await startApp();
    data = new TestData();
    T = await data.tenant('rsched');
    other = await data.tenant('rsched-other');
    admin = await data.user('rsched-admin', { tenant: T, role: 'tenant_admin' });
    adminToken = (await login(app, admin.email)).accessToken;
    const deputyUser = await data.user('rsched-deputy', { tenant: T, role: 'tenant_admin' });
    deputy = { id: deputyUser.id, token: (await login(app, deputyUser.email)).accessToken };
    otherToken = (await login(app, (await data.user('rsched-other', { tenant: other, role: 'tenant_admin' })).email)).accessToken;
    const definition = await call(app, 'POST', '/reports/definitions', { token: adminToken, body: {
      code: 'BS-DAILY', name: 'Daily balance sheet', reportType: 'STATEMENT', legalEntityId: T.entityId, layout: { statement: 'balance-sheet' },
    } });
    expect(definition.status).toBe(201);
    definitionId = definition.body.id;
  });

  afterAll(async () => {
    await data?.cleanup();
    await app?.close();
  });

  const schedule = (body: object, token = adminToken) =>
    call(app, 'POST', '/reports/schedules', { token, body: { reportDefinitionId: definitionId, name: 'Morning BS', ...body } });
  type Schedule = { id: string; isActive: boolean; lastRunAt: string | null; nextRunAt: string; lastError: string | null };
  const schedules = async () => (await call(app, 'GET', '/reports/schedules', { token: adminToken })).body.schedules as Schedule[];
  async function finished(runId: string) {
    for (let i = 0; i < 100; i++) {
      const res = await call(app, 'GET', `/reports/runs/${runId}`, { token: adminToken });
      if (res.body.status === 'COMPLETED' || res.body.status === 'FAILED') return res.body;
      await new Promise((r) => setTimeout(r, 200));
    }
    throw new Error(`report run ${runId} did not finish`);
  }

  /** The worker marks a run finished, then emails it in a second step: waits for that too. */
  async function emailedByWorker(runId: string) {
    for (let i = 0; i < 100; i++) {
      const run = (await data.owner.query('SELECT emailed_at FROM report_run WHERE id = $1', [runId])).rows[0];
      if (run?.emailed_at) return;
      await new Promise((r) => setTimeout(r, 200));
    }
    throw new Error(`report run ${runId} was not emailed`);
  }

  it('lists the tenant\'s report definitions to those who schedule reports', async () => {
    const listed = await call(app, 'GET', '/reports/definitions', { token: adminToken });
    expect(listed.status).toBe(200);
    expect(listed.body.definitions).toContainEqual({
      id: definitionId, code: 'BS-DAILY', name: 'Daily balance sheet', reportType: 'STATEMENT', legalEntityId: T.entityId,
      layout: { statement: 'balance-sheet' }, isActive: true,
    });
    expect((await call(app, 'GET', '/reports/definitions', { token: otherToken })).body.definitions).toEqual([]);
    const clerk = await data.user('rsched-defs-clerk', { tenant: T, role: 'ar_clerk' });
    expect((await call(app, 'GET', '/reports/definitions', { token: (await login(app, clerk.email)).accessToken })).status).toBe(403);
  });

  it('refuses schedules that cannot run', async () => {
    expect((await schedule({ cronExpression: '* * * * *' })).body.error).toBe('A report schedule runs at most once an hour');
    expect((await schedule({ cronExpression: '0 7 * * *', timezone: 'Nowhere/City' })).status).toBe(400);
    expect((await schedule({ cronExpression: '0 7 * * *', parameters: { colour: 'red' } })).status).toBe(400);
    // Another tenant's report definition is not there to schedule.
    expect((await schedule({ cronExpression: '0 7 * * *' }, otherToken)).status).toBe(404);
  });

  it('runs a due schedule once, as its creator, and moves it to its next time', async () => {
    const made = await schedule({ cronExpression: '0 7 * * *', timezone: 'Asia/Beirut' });
    expect(made.status).toBe(201);
    expect(made.body).toMatchObject({ isActive: true, timezone: 'Asia/Beirut', lastRunAt: null, lastError: null });
    const due = new Date(made.body.nextRunAt);
    expect(due.getUTCHours()).toBe(5);

    // Not due yet: nothing.
    expect(await runDueSchedules(app, new Date(due.getTime() - 1000), T.tenantId)).toEqual([]);

    const at = new Date(due.getTime() + 30_000);
    const results = await runDueSchedules(app, at, T.tenantId);
    expect(results).toEqual([{ scheduleId: made.body.id, tenantId: T.tenantId, outcome: 'queued', runId: expect.any(String) }]);
    // The same minute again finds it moved on.
    expect(await runDueSchedules(app, at, T.tenantId)).toEqual([]);

    const after = (await schedules()).find((s) => s.id === made.body.id)!;
    expect(after.lastRunAt).toBe(at.toISOString());
    expect(new Date(after.nextRunAt).getTime() - due.getTime()).toBe(24 * 60 * 60 * 1000);

    const run = await finished(results[0]!.runId!);
    expect(run).toMatchObject({ status: 'COMPLETED', scheduleId: made.body.id, reportDefinitionId: definitionId, statementRun: { legalEntityId: T.entityId } });
  });

  it('stops a schedule whose creator may no longer run reports, until someone switches it on again', async () => {
    const made = await schedule({ cronExpression: '30 6 * * 1', timezone: 'UTC' }, deputy.token);
    expect(made.status).toBe(201);
    await data.owner.query('DELETE FROM role_assignment WHERE user_id = $1 AND tenant_id = $2', [deputy.id, T.tenantId]);

    const results = await runDueSchedules(app, new Date(new Date(made.body.nextRunAt).getTime() + 1000), T.tenantId);
    // (Other schedules of the tenant due by then run too.)
    expect(results.find((r) => r.scheduleId === made.body.id)).toMatchObject({ outcome: 'stopped', reason: 'The person who set it up may no longer run reports' });
    const stopped = (await schedules()).find((s) => s.id === made.body.id)!;
    expect(stopped).toMatchObject({ isActive: false, lastError: 'The person who set it up may no longer run reports', lastErrorCode: 'schedule_owner_cannot_run' });
    const runs = await call(app, 'GET', `/reports/runs?reportDefinitionId=${definitionId}`, { token: adminToken });
    expect(runs.body.runs.filter((r: { scheduleId: string | null }) => r.scheduleId === made.body.id)).toEqual([]);

    // Switched on again by an admin: it now runs as them, from now on.
    const on = await call(app, 'PATCH', `/reports/schedules/${made.body.id}`, { token: adminToken, body: { isActive: true } });
    expect(on.status).toBe(200);
    expect(on.body).toMatchObject({ isActive: true, lastError: null, lastErrorCode: null, lastErrorDetails: null });
    expect(on.body.createdBy).not.toBe(deputy.id);
    expect(new Date(on.body.nextRunAt).getTime()).toBeGreaterThan(Date.now());
  });

  it('changes a schedule, and keeps the hourly limit on a change', async () => {
    const made = await schedule({ cronExpression: '0 8 * * *' });
    expect((await call(app, 'PATCH', `/reports/schedules/${made.body.id}`, { token: adminToken, body: { cronExpression: '*/5 * * * *' } })).status).toBe(400);
    const moved = await call(app, 'PATCH', `/reports/schedules/${made.body.id}`, { token: adminToken, body: { cronExpression: '0 18 * * 5', name: 'Friday BS' } });
    expect(moved.body).toMatchObject({ name: 'Friday BS', cronExpression: '0 18 * * 5' });
    expect(new Date(moved.body.nextRunAt).getUTCDay()).toBe(5);
    const off = await call(app, 'PATCH', `/reports/schedules/${made.body.id}`, { token: adminToken, body: { isActive: false } });
    expect(off.body.isActive).toBe(false);
    expect((await call(app, 'PATCH', `/reports/schedules/${randomUUID()}`, { token: adminToken, body: { isActive: false } })).status).toBe(404);
    // Another tenant neither sees nor changes it.
    expect((await call(app, 'PATCH', `/reports/schedules/${made.body.id}`, { token: otherToken, body: { isActive: true } })).status).toBe(404);
    expect((await call(app, 'GET', '/reports/schedules', { token: otherToken })).body.schedules).toEqual([]);
  });

  describe('emailing the runs', () => {
    const emails = async (userId: string) => (await data.owner.query(
      `SELECT subject, body_text, to_address FROM email_message WHERE tenant_id = $1 AND user_id = $2 AND kind = 'report_schedule_run' ORDER BY created_at`,
      [T.tenantId, userId]
    )).rows as Array<{ subject: string; body_text: string; to_address: string }>;

    it('takes as recipients only members of the company who may read reports', async () => {
      const clerk = await data.user('rsched-clerk', { tenant: T, role: 'ar_clerk' });
      const outsider = await data.user('rsched-outsider', { tenant: other, role: 'tenant_admin' });
      const refused = await schedule({ cronExpression: '0 9 * * *', recipients: [admin.email, 'someone@example.com', clerk.email, outsider.email] });
      expect(refused.status).toBe(400);
      expect(refused.body.error).toBe(
        `Reports are emailed only to members of this company who may read reports: someone@example.com, ${clerk.email.toLowerCase()}, ${outsider.email.toLowerCase()} are not`);

      const made = await schedule({ cronExpression: '0 9 * * *', recipients: [admin.email.toUpperCase(), ` ${admin.email} `] });
      expect(made.status).toBe(201);
      expect(made.body.recipients).toEqual([admin.email.toLowerCase()]);
      const patched = await call(app, 'PATCH', `/reports/schedules/${made.body.id}`, { token: adminToken, body: { recipients: ['someone@example.com'] } });
      expect(patched.status).toBe(400);
      const cleared = await call(app, 'PATCH', `/reports/schedules/${made.body.id}`, { token: adminToken, body: { recipients: [] } });
      expect(cleared.body.recipients).toEqual([]);
      await call(app, 'PATCH', `/reports/schedules/${made.body.id}`, { token: adminToken, body: { isActive: false } });
    });

    it('emails a finished run once to the recipients still allowed to read reports, with a link and no figures', async () => {
      const reader = await data.user('rsched-reader', { tenant: T, role: 'tenant_admin' });
      const made = await schedule({ cronExpression: '15 10 * * *', recipients: [admin.email, reader.email] });
      expect(made.status).toBe(201);
      // The reader loses the right to read reports before it runs.
      await data.owner.query('DELETE FROM role_assignment WHERE user_id = $1 AND tenant_id = $2', [reader.id, T.tenantId]);
      const before = (await emails(admin.id)).length;

      const results = await runDueSchedules(app, new Date(new Date(made.body.nextRunAt).getTime() + 1000), T.tenantId);
      const runId = results.find((r) => r.scheduleId === made.body.id)!.runId!;
      expect((await finished(runId)).status).toBe('COMPLETED');
      await emailedByWorker(runId);
      // The worker emailed it when the run finished; asking again sends nothing.
      expect(await emailScheduledRun(app, runId, T.tenantId)).toBe(0);

      const sent = (await emails(admin.id)).slice(before);
      expect(sent).toHaveLength(1);
      expect(sent[0]).toMatchObject({ subject: 'Report ready: Daily balance sheet', to_address: admin.email });
      expect(sent[0]!.body_text).toContain('The scheduled report "Morning BS" (Daily balance sheet) ran at');
      expect(sent[0]!.body_text).toContain('/reports/custom');
      expect(sent[0]!.body_text).not.toMatch(/\d{1,3}(,\d{3})+|\d+\.\d{2}/);
      expect(await emails(reader.id)).toEqual([]);

      // It goes out: it is not about a notification, so having none does not cancel it.
      // (A running dev server's worker may send it first; either way it ends SENT.)
      const transport: EmailTransport = { name: 'test', send: async () => undefined };
      await deliverPendingEmails(app, transport, { tenantId: T.tenantId, from: 'ERP <erp@x.test>' });
      const status = await data.owner.query(
        `SELECT status FROM email_message WHERE tenant_id = $1 AND user_id = $2 AND kind = 'report_schedule_run' ORDER BY created_at DESC LIMIT 1`, [T.tenantId, admin.id]);
      expect(status.rows[0].status).toBe('SENT');
      await call(app, 'PATCH', `/reports/schedules/${made.body.id}`, { token: adminToken, body: { isActive: false } });
    });

    it('attaches the figures as a CSV file only when the schedule asks, and keeps them out of the audit trail', async () => {
      const made = await schedule({ cronExpression: '30 10 * * *', recipients: [admin.email], attachCsv: true });
      expect(made.status).toBe(201);
      expect(made.body.attachCsv).toBe(true);
      const off = await call(app, 'PATCH', `/reports/schedules/${made.body.id}`, { token: adminToken, body: { attachCsv: false } });
      expect(off.body.attachCsv).toBe(false);
      const on = await call(app, 'PATCH', `/reports/schedules/${made.body.id}`, { token: adminToken, body: { attachCsv: true } });
      expect(on.body.attachCsv).toBe(true);

      const results = await runDueSchedules(app, new Date(new Date(made.body.nextRunAt).getTime() + 1000), T.tenantId);
      const runId = results.find((r) => r.scheduleId === made.body.id)!.runId!;
      expect((await finished(runId)).status).toBe('COMPLETED');
      await emailedByWorker(runId);
      // Email it again here (the worker already did), so the row is read before any worker sends it.
      await data.owner.query('UPDATE report_run SET emailed_at = NULL WHERE id = $1', [runId]);
      expect(await emailScheduledRun(app, runId, T.tenantId)).toBe(1);
      const row = (await data.owner.query(
        `SELECT id, body_text, attachments FROM email_message WHERE tenant_id = $1 AND user_id = $2 AND kind = 'report_schedule_run'
          ORDER BY created_at DESC LIMIT 1`, [T.tenantId, admin.id])).rows[0];
      expect(row.body_text).toContain('The figures are attached as a CSV file (Daily balance sheet ');
      expect(row.attachments).toHaveLength(1);
      {
        const [file] = row.attachments;
        expect(file.filename).toMatch(/^Daily balance sheet \d{4}-\d{2}-\d{2}\.csv$/);
        expect(file.contentType).toBe('text/csv; charset=utf-8');
        const csv = Buffer.from(file.contentBase64, 'base64').toString('utf8');
        expect(csv.startsWith('\uFEFFReport,Daily balance sheet\r\nCompany,')).toBe(true);
        expect(csv).toContain('Section,Code,Line,Amount');
        expect(csv).toContain('Total liabilities and equity');
      }
      const audited = (await data.owner.query(
        `SELECT after_state ->> 'attachments' AS files FROM audit_event WHERE subject_type = 'email_message' AND subject_id = $1 ORDER BY timestamp LIMIT 1`,
        [row.id])).rows[0];
      expect(audited.files).toBe('[REDACTED]');

      // Sent with the file, then the outbox lets it go. (A dev server's worker may send it first.)
      const got: Array<{ filename: string }> = [];
      const transport: EmailTransport = { name: 'test', send: async (email) => { got.push(...(email.attachments ?? [])); } };
      await deliverPendingEmails(app, transport, { tenantId: T.tenantId, from: 'ERP <erp@x.test>' });
      if (got.length) expect(got.map((f) => f.filename)).toContain(row.attachments[0].filename);
      const after = (await data.owner.query('SELECT status, attachments FROM email_message WHERE id = $1', [row.id])).rows[0];
      expect(after).toEqual({ status: 'SENT', attachments: null });

      // An Arabic reader gets the file worded in Arabic.
      await data.owner.query(`UPDATE "user" SET profile = profile || '{"language": "ar"}'::jsonb WHERE id = $1`, [admin.id]);
      try {
        await data.owner.query('UPDATE report_run SET emailed_at = NULL WHERE id = $1', [runId]);
        expect(await emailScheduledRun(app, runId, T.tenantId)).toBe(1);
        const arabic = (await data.owner.query(
          `SELECT body_text, attachments FROM email_message WHERE tenant_id = $1 AND user_id = $2 AND kind = 'report_schedule_run'
            ORDER BY created_at DESC LIMIT 1`, [T.tenantId, admin.id])).rows[0];
        expect(arabic.body_text).toContain('الأرقام مرفقة في ملف CSV (Daily balance sheet ');
        const csv = Buffer.from(arabic.attachments[0].contentBase64, 'base64').toString('utf8');
        expect(csv.startsWith('\uFEFFالتقرير,Daily balance sheet\r\nالشركة,')).toBe(true);
        expect(csv).toContain('القسم,الرمز,البند,المبلغ');
        expect(csv).toContain('مجموع الخصوم وحقوق الملكية');
        await deliverPendingEmails(app, { name: 'test', send: async () => {} }, { tenantId: T.tenantId, from: 'ERP <erp@x.test>' });
      } finally {
        await data.owner.query(`UPDATE "user" SET profile = profile - 'language' WHERE id = $1`, [admin.id]);
      }
      await call(app, 'PATCH', `/reports/schedules/${made.body.id}`, { token: adminToken, body: { isActive: false } });
    });

    it('runs a key ratios report on a schedule and attaches its ratios as a CSV file', async () => {
      // The run is for the day it happens, which the company's 2026 calendar does not cover from 2027 on.
      const year = new Date().getUTCFullYear();
      if (year > 2026) {
        await data.owner.query(
          `WITH calendar AS (INSERT INTO fiscal_calendar (legal_entity_id, name, year, start_date, end_date)
              VALUES ($1, 'FY' || $2::int, $2::int, make_date($2::int, 1, 1), make_date($2::int, 12, 31)) RETURNING id, start_date, end_date)
           INSERT INTO period (fiscal_calendar_id, period_number, start_date, end_date, state) SELECT id, 1, start_date, end_date, 'OPEN' FROM calendar`, [T.entityId, year]);
      }
      const kpiDefinition = await call(app, 'POST', '/reports/definitions', { token: adminToken, body: {
        code: 'KPI-MONTHLY', name: 'Monthly ratios', reportType: 'KPI', legalEntityId: T.entityId, layout: {},
      } });
      expect(kpiDefinition.status).toBe(201);
      const made = await call(app, 'POST', '/reports/schedules', { token: adminToken, body: {
        reportDefinitionId: kpiDefinition.body.id, name: 'Ratios', cronExpression: '15 9 * * *', recipients: [admin.email], attachCsv: true,
      } });
      expect(made.status).toBe(201);
      const results = await runDueSchedules(app, new Date(new Date(made.body.nextRunAt).getTime() + 1000), T.tenantId);
      const runId = results.find((r) => r.scheduleId === made.body.id)!.runId!;
      const run = await finished(runId);
      expect(run.status).toBe('COMPLETED');
      expect(run.outputHash).toMatch(/^[0-9a-f]{64}$/);
      expect(run.report.kpis).toHaveLength(9);
      await emailedByWorker(runId);
      await data.owner.query('UPDATE report_run SET emailed_at = NULL WHERE id = $1', [runId]);
      expect(await emailScheduledRun(app, runId, T.tenantId)).toBe(1);
      const row = (await data.owner.query(
        `SELECT body_text, attachments FROM email_message WHERE tenant_id = $1 AND user_id = $2 AND kind = 'report_schedule_run'
          ORDER BY created_at DESC LIMIT 1`, [T.tenantId, admin.id])).rows[0];
      expect(row.body_text).toContain('/reports/kpis');
      expect(row.body_text).toContain('The figures are attached as a CSV file (Monthly ratios ');
      const [file] = row.attachments;
      expect(file.filename).toMatch(/^Monthly ratios \d{4}-\d{2}-\d{2}\.csv$/);
      const csv = Buffer.from(file.contentBase64, 'base64').toString('utf8');
      expect(csv.startsWith('\uFEFFReport,Monthly ratios\r\nCompany,')).toBe(true);
      expect(csv).toContain('Ratio,Value,Unit,Numerator,Denominator');
      expect(csv).toContain('Current ratio,');
      expect(csv).toContain('Payable days,');
      await call(app, 'PATCH', `/reports/schedules/${made.body.id}`, { token: adminToken, body: { isActive: false } });
    });

    it('says why when the run could not start', async () => {
      const made = await schedule({ cronExpression: '45 11 * * *', recipients: [admin.email] });
      const before = (await emails(admin.id)).length;
      await data.owner.query(`UPDATE legal_entity SET status = 'INACTIVE' WHERE id = $1`, [T.entityId]);
      try {
        const results = await runDueSchedules(app, new Date(new Date(made.body.nextRunAt).getTime() + 1000), T.tenantId);
        expect(results.find((r) => r.scheduleId === made.body.id)).toMatchObject({ outcome: 'failed' });
      } finally {
        await data.owner.query(`UPDATE legal_entity SET status = 'ACTIVE' WHERE id = $1`, [T.entityId]);
      }
      const sent = (await emails(admin.id)).slice(before);
      expect(sent.map((e) => e.subject)).toEqual(['Report failed: Daily balance sheet']);
      expect(sent[0]!.body_text).toContain('could not run at');
      expect(sent[0]!.body_text).toContain('UTC: Legal entity not found.');
      await call(app, 'PATCH', `/reports/schedules/${made.body.id}`, { token: adminToken, body: { isActive: false } });
    });

    it('writes to each recipient in the language of their profile', async () => {
      await data.owner.query(`UPDATE "user" SET profile = profile || '{"language": "ar-LB"}'::jsonb WHERE id = $1`, [admin.id]);
      try {
        const made = await schedule({ cronExpression: '50 11 * * *', recipients: [admin.email] });
        const before = (await emails(admin.id)).length;
        await data.owner.query(`UPDATE legal_entity SET status = 'INACTIVE' WHERE id = $1`, [T.entityId]);
        try {
          await runDueSchedules(app, new Date(new Date(made.body.nextRunAt).getTime() + 1000), T.tenantId);
        } finally {
          await data.owner.query(`UPDATE legal_entity SET status = 'ACTIVE' WHERE id = $1`, [T.entityId]);
        }
        const sent = (await emails(admin.id)).slice(before);
        expect(sent.map((e) => e.subject)).toEqual(['تعذّر تشغيل التقرير: Daily balance sheet']);
        expect(sent[0]!.body_text).toContain('تصلك هذه الرسالة لأنك ضمن قائمة مستلمي الجدولة.');
        // The reason in Arabic too, from the code the run kept.
        expect(sent[0]!.body_text).toContain('بالتوقيت العالمي: لم يُعثر على الشركة.');
        await call(app, 'PATCH', `/reports/schedules/${made.body.id}`, { token: adminToken, body: { isActive: false } });
      } finally {
        await data.owner.query(`UPDATE "user" SET profile = profile - 'language' WHERE id = $1`, [admin.id]);
      }
    });
  });
});
