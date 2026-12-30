import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { TestData, call, integrationEnabled, login, startApp, type TestTenant } from '../../test/fixtures.js';
import { daysSince, reminderText, runPeriodCloseReminders } from './period-close-reminders.js';

describe('daysSince', () => {
  it('counts whole days', () => {
    expect(daysSince('2026-11-30', '2026-12-08')).toBe(8);
    expect(daysSince('2026-11-30', '2026-11-30')).toBe(0);
    expect(daysSince('2026-12-31', '2027-03-01')).toBe(60);
  });
});

describe('reminderText', () => {
  const base = { periodName: 'November', entityName: 'Acme', endDate: '2026-11-30', state: 'OPEN', daysOverdue: 1 };

  it('names the period, how long ago it ended and the journals not posted', () => {
    expect(reminderText({ ...base, pending: { draft: 2, submitted: 1, approved: 1 } })).toEqual({
      title: 'Close November for Acme',
      body: 'November ended on 2026-11-30 (1 day ago) and is still OPEN. '
        + 'Journals not yet posted: 2 drafts, 1 awaiting approval, 1 approved but not posted.',
    });
  });

  it('adds the close checklist when known', () => {
    const pending = { draft: 0, submitted: 0, approved: 0 };
    expect(reminderText({ ...base, pending, checklistRemaining: 1 }).body).toMatch(/posted\. Close checklist: 1 step remaining\.$/);
    expect(reminderText({ ...base, pending, checklistRemaining: 0 }).body).toMatch(/The close checklist is complete\.$/);
  });

  it('reads in Arabic for those whose emails are in Arabic', () => {
    expect(reminderText({ ...base, periodName: 'الفترة 11', daysOverdue: 12, pending: { draft: 2, submitted: 0, approved: 1 }, checklistRemaining: 3 }, 'ar')).toEqual({
      title: 'أقفل الفترة 11 لـ Acme',
      body: 'انتهت الفترة 11 في 2026-11-30 (منذ 12 يوماً) وما زالت مفتوحة. قيود لم تُرحَّل بعد، مسودات: 2، معتمدة غير مرحّلة: 1. خطوات متبقية في قائمة الإقفال: 3.',
    });
    expect(reminderText({ ...base, daysOverdue: 2, state: 'SOFT_CLOSE', pending: { draft: 0, submitted: 0, approved: 0 }, checklistRemaining: 0 }, 'ar').body)
      .toBe('انتهت November في 2026-11-30 (منذ يومين) وما زالت مقفلة مبدئياً. رُحّلت جميع قيودها. اكتملت قائمة الإقفال.');
  });

  it('says when every journal is posted', () => {
    expect(reminderText({ ...base, daysOverdue: 3, state: 'SOFT_CLOSE', pending: { draft: 0, submitted: 0, approved: 0 } }).body)
      .toBe('November ended on 2026-11-30 (3 days ago) and is still SOFT_CLOSE. All of its journals are posted.');
  });
});

describe.skipIf(!integrationEnabled)('period close reminders', () => {
  let app: FastifyInstance;
  let data: TestData;
  let T: TestTenant;
  let U: TestTenant;
  let november: string;
  let admin: string;
  let director: string;
  let clerk: string;
  let outsider: string;

  const inbox = async (token: string, query = '') => call(app, 'GET', `/notifications${query}`, { token });
  const remind = (today: string) => runPeriodCloseReminders(app, { today, tenantId: T.tenantId });

  beforeAll(async () => {
    app = await startApp();
    data = new TestData();
    T = await data.tenant('notif');
    U = await data.tenant('notif-other');
    const calendar = (await data.owner.query('SELECT fiscal_calendar_id FROM period WHERE id = $1', [T.periodId])).rows[0].fiscal_calendar_id;
    const period = async (n: number, name: string | null, start: string, end: string, state: string) => (await data.owner.query(
      `INSERT INTO period (fiscal_calendar_id, period_number, name, start_date, end_date, state) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
      [calendar, n, name, start, end, state]
    )).rows[0].id as string;
    november = await period(11, null, '2026-11-01', '2026-11-30', 'OPEN');
    await period(10, 'October 2026', '2026-10-01', '2026-10-31', 'CLOSED');
    // An ended period of the other tenant must not reach T's users, nor the other way round.
    const otherCalendar = (await data.owner.query('SELECT fiscal_calendar_id FROM period WHERE id = $1', [U.periodId])).rows[0].fiscal_calendar_id;
    await data.owner.query(
      `INSERT INTO period (fiscal_calendar_id, period_number, start_date, end_date, state) VALUES ($1, 11, '2026-11-01', '2026-11-30', 'OPEN')`,
      [otherCalendar]
    );

    const tokenFor = async (label: string, tenant: TestTenant, role: string) =>
      (await login(app, (await data.user(label, { tenant, role })).email)).accessToken as string;
    admin = await tokenFor('notif-admin', T, 'tenant_admin');
    director = await tokenFor('notif-director', T, 'finance_director');
    clerk = await tokenFor('notif-clerk', T, 'ap_clerk');
    outsider = await tokenFor('notif-outsider', U, 'tenant_admin');
    // The director reads emails in Arabic.
    await data.owner.query(
      `UPDATE "user" SET profile = profile || '{"language": "ar"}'::jsonb
       WHERE email LIKE '%notif-director%' AND id IN (SELECT user_id FROM membership WHERE tenant_id = $1)`, [T.tenantId]
    );

    const author = (await data.owner.query('SELECT user_id FROM membership WHERE tenant_id = $1 LIMIT 1', [T.tenantId])).rows[0].user_id;
    for (const status of ['DRAFT', 'SUBMITTED', 'POSTED']) {
      const number = `JE-N-${status}-${Math.random().toString(36).slice(2, 8)}`;
      await data.owner.query(
        `INSERT INTO journal_header (tenant_id, legal_entity_id, journal_number, source, accounting_date, document_date, period_id,
           transaction_currency, exchange_rate, functional_currency, idempotency_key, created_by, status, description)
         VALUES ($1, $2, $3, 'MANUAL', '2026-11-20', '2026-11-20', $4, 'USD', 1, 'USD', $3, $5, $6, 'november journal')`,
        [T.tenantId, T.entityId, number, november, author, status]
      );
    }
  });

  afterAll(async () => {
    await app?.close();
    await data?.cleanup();
  });

  it('reminds everyone who can close periods about ended periods still open', async () => {
    const results = await remind('2026-12-08');
    expect(results).toEqual([{ tenantId: T.tenantId, entityId: T.entityId, periodId: november, outcome: 'reminded', recipients: 2, emailed: 2 }]);

    const { status, body } = await inbox(admin);
    expect(status).toBe(200);
    expect(body.unreadCount).toBe(1);
    expect(body.notifications).toHaveLength(1);
    expect(body.notifications[0]).toMatchObject({
      kind: 'period_close_reminder',
      title: 'Close Period 11 for Entity notif',
      body: 'Period 11 ended on 2026-11-30 (8 days ago) and is still OPEN. Journals not yet posted: 1 draft, 1 awaiting approval. '
        + 'Close checklist: 8 steps remaining.',
      legalEntityId: T.entityId,
      readAt: null,
      data: {
        periodId: november, endDate: '2026-11-30', state: 'OPEN', daysOverdue: 8,
        pendingJournals: { draft: 1, submitted: 1, approved: 0 }, checklistRemaining: 8,
      },
    });
    expect((await inbox(director)).body.unreadCount).toBe(1);
    expect(body.notifications[0].data).toMatchObject({ periodNumber: 11, periodNamed: false, entityName: 'Entity notif' });
    // Each is emailed in the language of their profile.
    const emails = (await data.owner.query(
      `SELECT m.to_address, m.subject, m.body_text FROM email_message m WHERE m.tenant_id = $1 AND m.kind = 'period_close_reminder' ORDER BY m.to_address`, [T.tenantId]
    )).rows;
    const english = emails.find((m) => !m.to_address.includes('notif-director'));
    const arabic = emails.find((m) => m.to_address.includes('notif-director'));
    expect(english).toMatchObject({ subject: 'Close Period 11 for Entity notif' });
    expect(english.body_text).toContain('Open the Periods screen:');
    expect(arabic).toMatchObject({ subject: 'أقفل الفترة 11 لـ Entity notif' });
    expect(arabic.body_text).toMatch(/^انتهت الفترة 11 في 2026-11-30 \(منذ 8 أيام\) وما زالت مفتوحة\./);
    expect(arabic.body_text).toContain('افتح شاشة الفترات المحاسبية:');
    expect((await inbox(clerk)).body).toEqual({ notifications: [], unreadCount: 0 });
    expect((await inbox(outsider)).body).toEqual({ notifications: [], unreadCount: 0 });
  });

  it('keeps one reminder per period, updated each run, and repeats a read one after a week', async () => {
    await remind('2026-12-09');
    const listed = (await inbox(admin)).body.notifications;
    expect(listed).toHaveLength(1);
    expect(listed[0].body).toMatch(/\(9 days ago\)/);
    const id = listed[0].id;

    expect((await call(app, 'POST', `/notifications/${id}/read`, { token: admin })).status).toBe(204);
    expect((await inbox(admin, '?unread=true')).body).toEqual({ notifications: [], unreadCount: 0 });
    expect((await inbox(admin, '?unread=false')).body.notifications.map((n: { id: string }) => n.id)).toEqual([id]);
    expect((await inbox(director)).body.unreadCount).toBe(1); // reading is per user

    await remind('2026-12-10');
    expect((await inbox(admin)).body.unreadCount).toBe(0); // read recently: stays read

    await data.owner.query(`UPDATE notification SET read_at = '2026-12-02T09:00:00Z' WHERE id = $1`, [id]);
    await remind('2026-12-10');
    const again = (await inbox(admin)).body;
    expect(again.unreadCount).toBe(1);
    expect(again.notifications[0].id).toBe(id);
  });

  it("lets users read only their own notifications", async () => {
    const id = (await inbox(admin)).body.notifications[0].id;
    expect((await call(app, 'POST', `/notifications/${id}/read`, { token: outsider })).status).toBe(404);
    expect((await call(app, 'POST', `/notifications/${id}/read`, { token: director })).status).toBe(404);
    expect((await call(app, 'POST', '/notifications/not-a-uuid/read', { token: admin })).status).toBe(400);
    expect((await call(app, 'GET', '/notifications')).status).toBe(401);

    expect((await call(app, 'POST', '/notifications/read-all', { token: director })).body).toEqual({ updated: 1 });
    expect((await inbox(director)).body.unreadCount).toBe(0);
    expect((await inbox(admin)).body.unreadCount).toBe(1);
  });

  it('removes reminders once the period is closed', async () => {
    await data.owner.query(`UPDATE period SET state = 'CLOSED' WHERE id = $1`, [november]);
    expect(await remind('2026-12-11')).toEqual([]);
    expect((await inbox(admin)).body).toEqual({ notifications: [], unreadCount: 0 });
    expect((await inbox(director)).body.notifications).toEqual([]);
  });
});
