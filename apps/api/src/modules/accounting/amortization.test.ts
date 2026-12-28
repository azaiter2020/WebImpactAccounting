import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { TestData, call, integrationEnabled, login, startApp, type TestTenant } from '../../test/fixtures.js';
import { instalments, monthOf, runDueAmortization } from './amortization.js';
import { SYSTEM_ACTOR_ID } from '../assets-tax-payroll-projects/depreciation.js';

describe('the months of a schedule', () => {
  it('dates each month on its last day and gives the last month what rounding left', () => {
    expect(instalments('1000', 3, '2026-11-01', 2)).toEqual([
      { instalment: 1, date: '2026-11-30', amount: '333.3300' },
      { instalment: 2, date: '2026-12-31', amount: '333.3300' },
      { instalment: 3, date: '2027-01-31', amount: '333.3400' },
    ]);
    expect(instalments('1200', 12, '2026-02-01', 2).map((m) => m.date).slice(0, 2)).toEqual(['2026-02-28', '2026-03-31']);
    expect(instalments('100', 3, '2026-01-01', 0).map((m) => m.amount)).toEqual(['33.0000', '33.0000', '34.0000']);
    expect(monthOf('2026-11-17')).toBe('2026-11-01');
  });
});

/**
 * Prepayments and deferred income: a schedule someone else approves, then one posted journal a
 * month by the system while the month's period is open, until the whole amount is released.
 */
describe.skipIf(!integrationEnabled)('prepayment and deferred income schedules', () => {
  let app: FastifyInstance;
  let data: TestData;
  let T: TestTenant;
  let alice: string;
  let bob: string;
  let carol: string;
  let reader: string;
  const acc: Record<string, string> = {};
  let november: string;

  const base = () => `/entities/${T.entityId}/amortization-schedules`;

  beforeAll(async () => {
    app = await startApp();
    data = new TestData();
    T = await data.tenant('amort');
    alice = (await login(app, (await data.user('am-alice', { tenant: T, role: 'tenant_admin' })).email)).accessToken;
    bob = (await login(app, (await data.user('am-bob', { tenant: T, role: 'chief_accountant' })).email)).accessToken;
    carol = (await login(app, (await data.user('am-carol', { tenant: T, role: 'chief_accountant' })).email)).accessToken;
    reader = (await login(app, (await data.user('am-reader', { tenant: T, role: 'auditor' })).email)).accessToken;
    november = (await data.owner.query(
      `INSERT INTO period (fiscal_calendar_id, period_number, start_date, end_date, state)
       SELECT fiscal_calendar_id, 11, '2026-11-01', '2026-11-30', 'OPEN' FROM period WHERE id = $1 RETURNING id`, [T.periodId]
    )).rows[0].id;
    const coa = (await data.owner.query(`INSERT INTO chart_of_accounts (legal_entity_id, name) VALUES ($1, 'Amortization test') RETURNING id`, [T.entityId])).rows[0].id;
    for (const [key, code, type, normal] of [
      ['prepaid', '1400', 'ASSET', 'DEBIT'], ['insurance', '6200', 'EXPENSE', 'DEBIT'],
      ['deferred', '2400', 'LIABILITY', 'CREDIT'], ['income', '4100', 'REVENUE', 'CREDIT'],
    ] as const) {
      acc[key] = (await data.owner.query(
        `INSERT INTO account (chart_of_accounts_id, code, name_en, name_ar, account_type, normal_balance, active_from)
         VALUES ($1, $2, $2, $2, $3, $4, '2026-01-01') RETURNING id`, [coa, code, type, normal]
      )).rows[0].id;
    }
  });

  afterAll(async () => {
    await data?.cleanup();
    await app?.close();
  });

  const insurance = (extra: Record<string, unknown> = {}) => ({
    code: 'INS-26', kind: 'PREPAID_EXPENSE', description: 'Fire insurance', balanceAccountId: acc.prepaid, plAccountId: acc.insurance,
    amount: '1000', months: 3, startMonth: '2026-11-15', ...extra,
  });
  const journals = (scheduleId: string) => data.owner.query(
    `SELECT j.journal_number, j.accounting_date::text AS date, j.source, j.status, j.created_by, j.posted_by,
            json_agg(json_build_object('account', l.account_id, 'debit', l.debit_func::text, 'credit', l.credit_func::text) ORDER BY l.line_number) AS lines
     FROM amortization_posting p JOIN journal_header j ON j.id = p.journal_id JOIN journal_line l ON l.journal_id = j.id
     WHERE p.schedule_id = $1 GROUP BY j.id ORDER BY j.accounting_date`, [scheduleId]
  ).then((r) => r.rows);

  it('checks the accounts fit the kind and refuses a schedule worth nothing a month', async () => {
    const wrong = await call(app, 'POST', base(), { token: alice, body: insurance({ balanceAccountId: acc.deferred }) });
    expect(wrong.status).toBe(400);
    expect(wrong.body).toMatchObject({ code: 'amortization_account_type', details: { account: '2400', type: 'LIABILITY', expected: 'ASSET' } });
    const tiny = await call(app, 'POST', base(), { token: alice, body: insurance({ amount: '0.01', months: 3 }) });
    expect(tiny.body.code).toBe('amortization_amount_too_small');
    expect((await call(app, 'POST', base(), { token: reader, body: insurance() })).status).toBe(403);
  });

  it('is not approved by anyone who changed it, even when someone else saved it last', async () => {
    const draft = insurance({ code: 'INS-ALL', startMonth: '2027-01-01' });
    const { id } = (await call(app, 'POST', base(), { token: alice, body: draft })).body as { id: string };
    expect((await call(app, 'PUT', `${base()}/${id}`, { token: bob, body: { ...draft, amount: '900', expectedVersion: 1 } })).status).toBe(200);
    expect((await call(app, 'PUT', `${base()}/${id}`, { token: alice, body: { ...draft, amount: '950', expectedVersion: 2 } })).status).toBe(200);
    const waiting = async (token: string) => ((await call(app, 'GET', `/entities/${T.entityId}/approvals/waiting`, { token })).body.items as Array<{ id: string }>).some((i) => i.id === id);
    expect([await waiting(bob), await waiting(carol)]).toEqual([false, true]);
    const approve = (token: string) => call(app, 'POST', `${base()}/${id}/approve`, { token, body: { expectedVersion: 3 } });
    expect((await approve(bob)).body.code).toBe('sod_own_amortization');
    await expect(data.owner.query(`UPDATE amortization_schedule SET status = 'ACTIVE', approved_by = edited_by_all[1] WHERE id = $1`, [id]))
      .rejects.toThrow(/amortization_approver_not_editor/);
    expect((await approve(carol)).body.status).toBe('ACTIVE');
    expect((await call(app, 'POST', `${base()}/${id}/cancel`, { token: alice, body: { expectedVersion: 4, reason: 'Test' } })).body.status).toBe('CANCELLED');
  });

  it('is approved by someone else, then posts each month due as the system, the last one taking the rounding', async () => {
    const created = await call(app, 'POST', base(), { token: alice, body: insurance() });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    expect(created.body).toMatchObject({ status: 'DRAFT', startMonth: '2026-11-01', endMonth: '2027-01-01', remaining: '1000.0000', nextDate: null });
    expect((await call(app, 'POST', base(), { token: alice, body: insurance() })).body.code).toBe('amortization_code_taken');
    const id = created.body.id as string;
    // Waiting in the approvals inbox of someone who may approve it, not its preparer's.
    const inbox = async (token: string) => ((await call(app, 'GET', `/entities/${T.entityId}/approvals/waiting`, { token })).body.items ?? [])
      .filter((i: { id: string }) => i.id === id);
    expect(await inbox(bob)).toMatchObject([{ kind: 'amortization_schedule', reference: 'INS-26', detail: 'Fire insurance', date: '2026-11-01', amount: '1000.0000', currency: 'USD' }]);
    expect(await inbox(alice)).toEqual([]);

    const own = await call(app, 'POST', `${base()}/${id}/approve`, { token: alice, body: { expectedVersion: 1 } });
    expect(own.status).toBe(403);
    expect(own.body.code).toBe('sod_own_amortization');
    // Changed again by its preparer: still for someone else to approve.
    const edited = await call(app, 'PUT', `${base()}/${id}`, { token: alice, body: { ...insurance(), expectedVersion: 1 } });
    expect(edited.status, JSON.stringify(edited.body)).toBe(200);
    // Whoever changes a schedule can't approve it either, and the database holds that too.
    const other = (await call(app, 'POST', base(), { token: alice, body: insurance({ code: 'INS-X' }) })).body;
    expect((await call(app, 'PUT', `${base()}/${other.id}`, { token: bob, body: { ...insurance({ code: 'INS-X' }), expectedVersion: 1 } })).status).toBe(200);
    expect((await call(app, 'POST', `${base()}/${other.id}/approve`, { token: bob, body: { expectedVersion: 2 } })).body.code).toBe('sod_own_amortization');
    await expect(data.owner.query(`UPDATE amortization_schedule SET status = 'ACTIVE', approved_by = created_by WHERE id = $1`, [id]))
      .rejects.toThrow(/amortization_approver/);
    expect((await call(app, 'POST', `${base()}/${other.id}/cancel`, { token: alice, body: { expectedVersion: 2, reason: 'Entered twice' } })).body.status).toBe('CANCELLED');
    const approved = await call(app, 'POST', `${base()}/${id}/approve`, { token: bob, body: { expectedVersion: 2 } });
    expect(approved.status, JSON.stringify(approved.body)).toBe(200);
    expect(approved.body.status).toBe('ACTIVE');
    expect(await inbox(bob)).toEqual([]);
    expect((await call(app, 'PUT', `${base()}/${id}`, { token: alice, body: { ...insurance(), expectedVersion: approved.body.version } })).body.code).toBe('amortization_not_draft');

    // November and December are due by 2027-01-05; January is not. (Approval may already have posted some: the clock decides.)
    const run = await runDueAmortization(app, { today: '2027-01-05', tenantId: T.tenantId });
    expect(run.find((r) => r.scheduleId === id)?.error).toBeUndefined();
    let posted = await journals(id);
    expect(posted.map((j) => [j.journal_number, j.date, j.source, j.status])).toEqual([
      ['AMZ-INS-26-1', '2026-11-30', 'AMORTIZATION', 'POSTED'], ['AMZ-INS-26-2', '2026-12-31', 'AMORTIZATION', 'POSTED'],
    ]);
    expect(posted[0]).toMatchObject({ created_by: SYSTEM_ACTOR_ID, posted_by: SYSTEM_ACTOR_ID });
    expect(posted[0].lines).toEqual([
      { account: acc.insurance, debit: '333.3300', credit: '0.0000' }, { account: acc.prepaid, debit: '0.0000', credit: '333.3300' },
    ]);

    // January has no period yet: it waits and says why.
    const waiting = await runDueAmortization(app, { today: '2027-02-01', tenantId: T.tenantId });
    expect(waiting.find((r) => r.scheduleId === id)).toMatchObject({ posted: 0, problem: 'amortization_period_missing' });
    const read = (await call(app, 'GET', `${base()}/${id}`, { token: reader })).body;
    expect(read).toMatchObject({ status: 'ACTIVE', released: '666.6600', remaining: '333.3400', monthsPosted: 2, nextDate: '2027-01-31',
      lastProblem: { code: 'amortization_period_missing', details: { date: '2027-01-31', instalment: 3 } } });
    expect(read.plan.map((m: { journal: { number: string } | null }) => m.journal?.number ?? null)).toEqual(['AMZ-INS-26-1', 'AMZ-INS-26-2', null]);

    const calendar = (await data.owner.query(
      `INSERT INTO fiscal_calendar (legal_entity_id, name, year, start_date, end_date) VALUES ($1, 'FY2027', 2027, '2027-01-01', '2027-12-31') RETURNING id`, [T.entityId]
    )).rows[0].id;
    await data.owner.query(`INSERT INTO period (fiscal_calendar_id, period_number, start_date, end_date, state) VALUES ($1, 1, '2027-01-01', '2027-01-31', 'OPEN')`, [calendar]);
    await runDueAmortization(app, { today: '2027-02-01', tenantId: T.tenantId });
    posted = await journals(id);
    expect(posted[2]).toMatchObject({ journal_number: 'AMZ-INS-26-3', date: '2027-01-31' });
    expect(posted[2].lines[0]).toEqual({ account: acc.insurance, debit: '333.3400', credit: '0.0000' });
    const ended = (await call(app, 'GET', `${base()}/${id}`, { token: alice })).body;
    expect(ended).toMatchObject({ status: 'ENDED', released: '1000.0000', remaining: '0.0000', nextDate: null, lastProblem: null });
    // Once only.
    expect((await runDueAmortization(app, { today: '2027-03-01', tenantId: T.tenantId })).find((r) => r.scheduleId === id)).toBeUndefined();
  });

  it('releases deferred income to income, waits while a period is closed, and stops when cancelled', async () => {
    await data.owner.query(`UPDATE period SET state = 'CLOSED' WHERE id = $1`, [november]);
    const created = await call(app, 'POST', base(), {
      token: alice,
      body: { code: 'SUB-26', kind: 'DEFERRED_INCOME', description: 'Annual support paid upfront', balanceAccountId: acc.deferred, plAccountId: acc.income,
        amount: '600', months: 6, startMonth: '2026-11-01' },
    });
    const id = created.body.id as string;
    expect((await call(app, 'POST', `${base()}/${id}/approve`, { token: bob, body: { expectedVersion: 1 } })).status).toBe(200);
    const closed = await runDueAmortization(app, { today: '2026-12-31', tenantId: T.tenantId });
    // November's close checklist shows its month not posted.
    const accruals = (await call(app, 'GET', `/periods/${november}/checklist`, { token: alice })).body.steps.find((s: { code: string }) => s.code === 'ACCRUALS').accruals;
    expect(accruals).toMatchObject({ amortizationMonthsDue: 1, amortizationSchedules: ['SUB-26'], amortizationAwaitingApproval: 0 });
    expect(closed.find((r) => r.scheduleId === id)).toMatchObject({ posted: 0, problem: 'amortization_period_not_open' });

    await data.owner.query(`UPDATE period SET state = 'OPEN' WHERE id = $1`, [november]);
    await runDueAmortization(app, { today: '2026-12-31', tenantId: T.tenantId });
    const posted = await journals(id);
    expect(posted.map((j) => j.date)).toEqual(['2026-11-30', '2026-12-31']);
    expect(posted[0].lines).toEqual([
      { account: acc.deferred, debit: '100.0000', credit: '0.0000' }, { account: acc.income, debit: '0.0000', credit: '100.0000' },
    ]);

    const version = (await call(app, 'GET', `${base()}/${id}`, { token: alice })).body.version;
    expect((await call(app, 'POST', `${base()}/${id}/cancel`, { token: alice, body: { expectedVersion: version, reason: 'Contract ended early' } })).body)
      .toMatchObject({ status: 'CANCELLED', cancelReason: 'Contract ended early', remaining: '400.0000' });
    expect((await runDueAmortization(app, { today: '2027-03-31', tenantId: T.tenantId })).find((r) => r.scheduleId === id)).toBeUndefined();
    const list = (await call(app, 'GET', base(), { token: reader })).body.schedules;
    expect(list.map((s: { code: string; status: string }) => [s.code, s.status])).toEqual(expect.arrayContaining([['SUB-26', 'CANCELLED'], ['INS-26', 'ENDED'], ['INS-X', 'CANCELLED']]));
  });
});
