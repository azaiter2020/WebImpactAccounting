import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { MANUAL_STEP_CODES } from './close-checklist.js';
import { TestData, call, integrationEnabled, login, startApp, type TestTenant } from '../../test/fixtures.js';

describe.skipIf(!integrationEnabled)('period lifecycle', () => {
  let app: FastifyInstance;
  let data: TestData;
  let T: TestTenant;
  let U: TestTenant;
  let admin: string;
  let clerk: string;
  let outsider: string;
  let author: string;
  const periods: Record<string, string> = {};

  const act = (token: string, id: string, action: string, body?: object) =>
    call(app, 'POST', `/periods/${id}/${action}`, { token, ...(body ? { body } : {}) });
  const journal = (periodId: string, status: string) => data.owner.query(
    `INSERT INTO journal_header (tenant_id, legal_entity_id, journal_number, source, accounting_date, document_date, period_id,
       transaction_currency, exchange_rate, functional_currency, idempotency_key, created_by, status, description)
     VALUES ($1, $2, $3, 'MANUAL', '2026-11-20', '2026-11-20', $4, 'USD', 1, 'USD', $3, $5, $6, 'period test')`,
    [T.tenantId, T.entityId, `JE-P-${Math.random().toString(36).slice(2, 10)}`, periodId, author, status]
  );

  const signOffChecklist = async (periodId: string) => {
    for (const step of MANUAL_STEP_CODES) {
      expect((await call(app, 'PUT', `/periods/${periodId}/checklist/${step}`, { token: admin, body: { status: 'DONE' } })).status).toBe(200);
    }
  };

  beforeAll(async () => {
    app = await startApp();
    data = new TestData();
    T = await data.tenant('periods');
    U = await data.tenant('periods-other');
    const adminUser = await data.user('periods-admin', { tenant: T, role: 'tenant_admin' });
    author = adminUser.id;
    admin = (await login(app, adminUser.email)).accessToken;
    clerk = (await login(app, (await data.user('periods-clerk', { tenant: T, role: 'ap_clerk' })).email)).accessToken;
    outsider = (await login(app, (await data.user('periods-outsider', { tenant: U, role: 'tenant_admin' })).email)).accessToken;

    const calendar = (await data.owner.query('SELECT fiscal_calendar_id FROM period WHERE id = $1', [T.periodId])).rows[0].fiscal_calendar_id;
    const add = async (key: string, n: number, start: string, end: string, state: string) => {
      periods[key] = (await data.owner.query(
        `INSERT INTO period (fiscal_calendar_id, period_number, name, start_date, end_date, state) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
        [calendar, n, key, start, end, state]
      )).rows[0].id;
    };
    await add('November', 11, '2026-11-01', '2026-11-30', 'OPEN');
    await add('October', 10, '2026-10-01', '2026-10-31', 'LOCKED');
    const next = (await data.owner.query(
      `INSERT INTO fiscal_calendar (legal_entity_id, name, year, start_date, end_date) VALUES ($1, 'FY2027', 2027, '2027-01-01', '2027-12-31') RETURNING id`,
      [T.entityId]
    )).rows[0].id;
    periods['January'] = (await data.owner.query(
      `INSERT INTO period (fiscal_calendar_id, period_number, name, start_date, end_date) VALUES ($1, 1, 'January', '2027-01-01', '2027-01-31') RETURNING id`,
      [next]
    )).rows[0].id;
    await journal(periods['November']!, 'DRAFT');
    await journal(periods['November']!, 'REJECTED');
    await journal(periods['November']!, 'SUBMITTED');
    await journal(periods['November']!, 'POSTED');
  });

  afterAll(async () => {
    await app?.close();
    await data?.cleanup();
  });

  it('lists periods by date with their fiscal year and unposted journals', async () => {
    const { status, body } = await call(app, 'GET', `/entities/${T.entityId}/periods`, { token: admin });
    expect(status).toBe(200);
    expect(body.periods.map((p: any) => [p.name ?? p.periodNumber, p.fiscalYear, p.state])).toEqual([
      ['October', 2026, 'LOCKED'], ['November', 2026, 'OPEN'], [12, 2026, 'OPEN'], ['January', 2027, 'FUTURE'],
    ]);
    expect(body.periods[1]).toMatchObject({
      id: periods['November'], calendarName: 'FY2026', startDate: '2026-11-01', endDate: '2026-11-30',
      closedAt: null, reopenedAt: null, reopenReason: null, pendingJournals: { draft: 2, submitted: 1, approved: 0 },
    });
  });

  it('opens a future period once', async () => {
    const opened = await act(admin, periods['January']!, 'open');
    expect(opened.status).toBe(200);
    expect(opened.body).toMatchObject({ id: periods['January'], state: 'OPEN', fiscalYear: 2027 });
    const again = await act(admin, periods['January']!, 'open');
    expect(again.status).toBe(409);
    expect(again.body.error).toBe('Cannot open a period that is OPEN');
  });

  it('closes only when every journal is posted, unless forced', async () => {
    expect((await act(admin, periods['November']!, 'soft-close')).body.state).toBe('SOFT_CLOSE');

    // The close checklist comes first: even force does not skip it.
    const unchecked = await act(admin, periods['November']!, 'close', { force: true });
    expect(unchecked.status).toBe(409);
    expect(unchecked.body.error).toMatch(/^The close checklist is not complete: 8 step\(s\) remaining/);
    await signOffChecklist(periods['November']!);
    await signOffChecklist(T.periodId);

    const refused = await act(admin, periods['November']!, 'close', {});
    expect(refused.status).toBe(409);
    expect(refused.body).toEqual({
      error: '3 journal(s) in this period are not posted. Post or cancel them, or close with force.',
      pendingJournals: { draft: 2, submitted: 1, approved: 0 },
    });

    const forced = await act(admin, periods['November']!, 'close', { force: true });
    expect(forced.status).toBe(200);
    expect(forced.body.state).toBe('CLOSED');
    expect(Date.parse(forced.body.closedAt)).not.toBeNaN();

    // A period with every journal posted closes without force.
    expect((await act(admin, T.periodId, 'close', {})).body.state).toBe('CLOSED');
  });

  it('never closes a future, closed or locked period, even with force', async () => {
    const future = (await data.owner.query(
      `INSERT INTO period (fiscal_calendar_id, period_number, start_date, end_date)
       SELECT fiscal_calendar_id, 2, '2027-02-01', '2027-02-28' FROM period WHERE id = $1 RETURNING id`, [periods['January']]
    )).rows[0].id;
    for (const [id, state] of [[future, 'FUTURE'], [periods['November'], 'CLOSED'], [periods['October'], 'LOCKED']] as const) {
      const res = await act(admin, id!, 'close', { force: true });
      expect(res.status).toBe(409);
      expect(res.body.error).toBe(`Cannot close a period that is ${state}`);
    }
    expect((await act(admin, periods['October']!, 'reopen', { reason: 'x' })).status).toBe(409);
  });

  it('reopens with a reason', async () => {
    const missing = await act(admin, periods['November']!, 'reopen', { reason: '  ' });
    expect(missing.status).toBe(400);
    const reopened = await act(admin, periods['November']!, 'reopen', { reason: 'Late supplier invoice' });
    expect(reopened.status).toBe(200);
    expect(reopened.body).toMatchObject({ state: 'OPEN', closedAt: null, reopenReason: 'Late supplier invoice' });
    expect(Date.parse(reopened.body.reopenedAt)).not.toBeNaN();
    const row = (await data.owner.query('SELECT reopened_by FROM period WHERE id = $1', [periods['November']])).rows[0];
    expect(row.reopened_by).toBe(author);
  });

  it('refuses without permission, and for periods of another tenant', async () => {
    expect((await act(clerk, periods['November']!, 'close', { force: true })).status).toBe(403);
    expect((await act(outsider, periods['November']!, 'soft-close')).status).toBe(404);
    expect((await act(admin, randomUUID(), 'open')).status).toBe(404);
    expect((await act(admin, 'nope', 'open')).status).toBe(400);
    expect((await call(app, 'GET', `/entities/${T.entityId}/periods`, { token: outsider })).status).toBe(404);
  });
});
