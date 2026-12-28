import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { TestData, call, integrationEnabled, login, startApp, type TestTenant } from '../../test/fixtures.js';

describe.skipIf(!integrationEnabled)('fiscal year lock', () => {
  let app: FastifyInstance;
  let data: TestData;
  let T: TestTenant;
  let U: TestTenant;
  let fy2025: string;
  let fy2026: string;
  const tokens: Record<string, string> = {};
  const periods: Record<string, string> = {};
  const accounts: Record<string, string> = {};

  const lockYear = (who: string, id: string) =>
    call(app, 'POST', `/entities/${T.entityId}/fiscal-years/${id}/lock`, { token: tokens[who]! });
  const states = async (fiscalYearId: string) => (await data.owner.query(
    'SELECT state FROM period WHERE fiscal_calendar_id = $1 ORDER BY start_date', [fiscalYearId]
  )).rows.map((r) => r.state);
  const journal = async (date: string, periodId: string, dr: string, cr: string, amount: number) => {
    const number = `FYL-${randomUUID().slice(0, 8)}`;
    const id = (await data.owner.query(
      `INSERT INTO journal_header (tenant_id, legal_entity_id, journal_number, source, accounting_date, document_date,
         period_id, transaction_currency, exchange_rate, functional_currency, idempotency_key, created_by, status, posted_at)
       VALUES ($1, $2, $3, 'MANUAL', $4, $4, $5, 'USD', 1, 'USD', $3, $6, 'POSTED', now()) RETURNING id`,
      [T.tenantId, T.entityId, number, date, periodId, randomUUID()]
    )).rows[0].id;
    await data.owner.query(
      `INSERT INTO journal_line (journal_id, line_number, account_id, debit_func, credit_func, currency, exchange_rate)
       VALUES ($1, 1, $2, $4, 0, 'USD', 1), ($1, 2, $3, 0, $4, 'USD', 1)`,
      [id, accounts[dr], accounts[cr], amount]
    );
  };

  beforeAll(async () => {
    app = await startApp();
    data = new TestData();
    T = await data.tenant('fylock');
    U = await data.tenant('fylock-other');
    for (const [who, tenant, role] of [
      ['admin', T, 'tenant_admin'], ['director', T, 'finance_director'], ['controller', T, 'chief_accountant'], ['outsider', U, 'tenant_admin'],
    ] as const) {
      tokens[who] = (await login(app, (await data.user(`fylock-${who}`, { tenant, role })).email)).accessToken;
    }

    // FY2025: one closed period. FY2026: November and December (the fixture's), open.
    fy2025 = (await data.owner.query(
      `INSERT INTO fiscal_calendar (legal_entity_id, name, year, start_date, end_date) VALUES ($1, 'FY2025', 2025, '2025-01-01', '2025-12-31') RETURNING id`,
      [T.entityId]
    )).rows[0].id;
    periods['Dec25'] = (await data.owner.query(
      `INSERT INTO period (fiscal_calendar_id, period_number, name, start_date, end_date, state) VALUES ($1, 12, 'December', '2025-12-01', '2025-12-31', 'CLOSED') RETURNING id`,
      [fy2025]
    )).rows[0].id;
    fy2026 = (await data.owner.query('SELECT fiscal_calendar_id FROM period WHERE id = $1', [T.periodId])).rows[0].fiscal_calendar_id;
    periods['Nov26'] = (await data.owner.query(
      `INSERT INTO period (fiscal_calendar_id, period_number, name, start_date, end_date, state) VALUES ($1, 11, 'November', '2026-11-01', '2026-11-30', 'OPEN') RETURNING id`,
      [fy2026]
    )).rows[0].id;
    periods['Dec26'] = T.periodId;

    const coa = (await data.owner.query(
      `INSERT INTO chart_of_accounts (legal_entity_id, name) VALUES ($1, 'Lock test') RETURNING id`, [T.entityId]
    )).rows[0].id;
    for (const [code, type, normal] of [['1000', 'ASSET', 'DEBIT'], ['3200', 'EQUITY', 'CREDIT'], ['4000', 'REVENUE', 'CREDIT']]) {
      accounts[code!] = (await data.owner.query(
        `INSERT INTO account (chart_of_accounts_id, code, name_en, name_ar, account_type, normal_balance, active_from)
         VALUES ($1, $2, $2, $2, $3, $4, '2025-01-01') RETURNING id`,
        [coa, code, type, normal]
      )).rows[0].id;
    }
    await journal('2026-11-10', periods['Nov26']!, '1000', '4000', 100);
  });

  afterAll(async () => {
    await app?.close();
    await data?.cleanup();
  });

  it('needs every period of the year closed', async () => {
    const res = await lockYear('director', fy2026);
    expect(res.status).toBe(409);
    expect(res.body).toEqual({
      error: 'Close every period of FY2026 first: November (OPEN), period 12 (OPEN)',
      code: 'fiscal_year_periods_not_closed',
      details: { year: 'FY2026', periods: 'November, period 12' },
      notClosedPeriods: [periods['Nov26'], periods['Dec26']],
    });
    await data.owner.query(`UPDATE period SET state = 'CLOSED' WHERE fiscal_calendar_id = $1`, [fy2026]);
  });

  it('locks years in order', async () => {
    const res = await lockYear('director', fy2026);
    expect(res.status).toBe(409);
    expect(res.body).toMatchObject({ error: 'Periods lock in order: lock December 2025 (now CLOSED) first', unlockedEarlierPeriods: [periods['Dec25']] });

    const locked = await lockYear('director', fy2025);
    expect(locked.status).toBe(200);
    expect(locked.body).toMatchObject({ id: fy2025, periodStates: { LOCKED: 1 } });
    expect(locked.body.periods[0]).toMatchObject({ state: 'LOCKED' });
    expect(locked.body.periods[0].lockedAt).not.toBeNull();
    expect((await lockYear('director', fy2025)).body.error).toBe('FY2025 is already locked');
  });

  it('needs the year-end close done', async () => {
    const res = await lockYear('director', fy2026);
    expect(res.status).toBe(409);
    expect(res.body).toMatchObject({ unclosedAccounts: 1 });
    expect(res.body.error).toMatch(/^FY2026 has not been closed to retained earnings: 1 revenue or expense account/);
    // The closing journal takes sales to retained earnings. It is posted while
    // December is open (nothing posts to a closed period), which then closes again.
    await data.owner.query(`UPDATE period SET state = 'OPEN' WHERE id = $1`, [periods['Dec26']]);
    await journal('2026-12-31', periods['Dec26']!, '4000', '3200', 100);
    await data.owner.query(`UPDATE period SET state = 'CLOSED' WHERE id = $1`, [periods['Dec26']]);
  });

  it('waits for pending reopen requests', async () => {
    const request = await call(app, 'POST', `/periods/${periods['Dec26']}/reopen-requests`, { token: tokens['director']!, body: { reason: 'Late invoice' } });
    expect(request.status).toBe(201);
    const res = await lockYear('director', fy2026);
    expect(res.status).toBe(409);
    expect(res.body).toMatchObject({ reopenRequestIds: [request.body.id] });
    expect((await call(app, 'POST', `/reopen-requests/${request.body.id}/cancel`, { token: tokens['director']!, body: {} })).status).toBe(200);
  });

  it('needs the lock permission, within the tenant', async () => {
    expect((await lockYear('controller', fy2026)).status).toBe(403);
    expect((await call(app, 'POST', `/entities/${T.entityId}/fiscal-years/${fy2026}/lock`, { token: tokens['outsider']! })).status).toBe(404);
    expect((await lockYear('admin', randomUUID())).status).toBe(404);
    expect(await states(fy2026)).toEqual(['CLOSED', 'CLOSED']);
  });

  it('locks the rest of a year whose first periods are already locked', async () => {
    expect((await call(app, 'POST', `/periods/${periods['Nov26']}/lock`, { token: tokens['director']! })).status).toBe(200);
    const res = await lockYear('admin', fy2026);
    expect(res.status).toBe(200);
    expect(res.body.periodStates).toEqual({ LOCKED: 2 });
    expect(await states(fy2026)).toEqual(['LOCKED', 'LOCKED']);
  });
});
