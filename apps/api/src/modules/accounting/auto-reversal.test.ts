import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { TestData, call, journalAction, integrationEnabled, login, startApp, type TestTenant } from '../../test/fixtures.js';
import { runDueAutoReversals } from './auto-reversal.js';
import { SYSTEM_ACTOR_ID } from '../assets-tax-payroll-projects/depreciation.js';

/**
 * Accruals that undo themselves: a manual journal names the day its full reversal is posted. Once
 * the journal is posted and that day has come, the system posts the reversal, if that day's period
 * is open; until then it waits, says why, and tells the preparer.
 */
describe.skipIf(!integrationEnabled)('journals that reverse themselves', () => {
  let app: FastifyInstance;
  let data: TestData;
  let T: TestTenant;
  let alice: string;
  let aliceId: string;
  let bob: string;
  let accrued: string;
  let expense: string;

  beforeAll(async () => {
    app = await startApp();
    data = new TestData();
    T = await data.tenant('autorev');
    const aliceUser = await data.user('ar-alice', { tenant: T, role: 'tenant_admin' });
    aliceId = aliceUser.id;
    alice = (await login(app, aliceUser.email)).accessToken;
    bob = (await login(app, (await data.user('ar-bob', { tenant: T, role: 'tenant_admin' })).email)).accessToken;
    // The accruals are dated in November; they reverse in December, which starts FUTURE.
    await data.owner.query(
      `INSERT INTO period (fiscal_calendar_id, period_number, start_date, end_date, state)
       SELECT fiscal_calendar_id, 11, '2026-11-01', '2026-11-30', 'OPEN' FROM period WHERE id = $1`, [T.periodId]
    );
    await data.owner.query(`UPDATE period SET state = 'FUTURE' WHERE id = $1`, [T.periodId]);
    const coa = (await data.owner.query(`INSERT INTO chart_of_accounts (legal_entity_id, name) VALUES ($1, 'Auto reversal test') RETURNING id`, [T.entityId])).rows[0].id;
    const account = async (code: string, type: string, normal: string) => (await data.owner.query(
      `INSERT INTO account (chart_of_accounts_id, code, name_en, name_ar, account_type, normal_balance, active_from)
       VALUES ($1, $2, $2, $2, $3, $4, '2026-01-01') RETURNING id`, [coa, code, type, normal]
    )).rows[0].id as string;
    accrued = await account('2200', 'LIABILITY', 'CREDIT');
    expense = await account('6100', 'EXPENSE', 'DEBIT');
  });

  afterAll(async () => {
    await data?.cleanup();
    await app?.close();
  });

  const body = (extra: Record<string, unknown> = {}) => ({
    accountingDate: '2026-11-30', transactionCurrency: 'USD', exchangeRate: 1, description: 'Electricity accrued', idempotencyKey: randomUUID(),
    lines: [[expense, 250, 0], [accrued, 0, 250]].map(([accountId, debitFunc, creditFunc]) => ({
      accountId, debitFunc, creditFunc, currency: 'USD', exchangeRate: 1, description: 'November electricity',
    })),
    ...extra,
  });
  const posted = async (reverseOn: string) => {
    const created = await call(app, 'POST', `/entities/${T.entityId}/journals`, { token: alice, body: body({ reverseOn }) });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    const id = created.body.id as string;
    expect((await journalAction(app, data, id, 'submit', alice)).status).toBe(200);
    expect((await journalAction(app, data, id, 'approve', bob)).status).toBe(200);
    expect((await journalAction(app, data, id, 'post', alice)).status).toBe(200);
    return id;
  };
  const detail = async (id: string) => (await call(app, 'GET', `/journals/${id}`, { token: alice })).body;
  const run = (today: string) => runDueAutoReversals(app, { today, tenantId: T.tenantId });

  it('refuses a reversal day on or before the accounting date', async () => {
    for (const reverseOn of ['2026-11-30', '2026-11-01']) {
      const res = await call(app, 'POST', `/entities/${T.entityId}/journals`, { token: alice, body: body({ reverseOn }) });
      expect(res.status).toBe(400);
      expect(res.body).toMatchObject({ code: 'journal_reverse_on_before', details: { date: reverseOn, accountingDate: '2026-11-30' } });
    }
    // The database holds it too, and only a manual journal can carry one.
    const journal = (await call(app, 'POST', `/entities/${T.entityId}/journals`, { token: alice, body: body() })).body.id;
    await expect(data.owner.query(`UPDATE journal_header SET reverse_on = accounting_date WHERE id = $1`, [journal])).rejects.toThrow(/journal_reverse_on/);
    await expect(data.owner.query(`UPDATE journal_header SET source = 'REVERSAL', reverse_on = '2026-12-01' WHERE id = $1`, [journal])).rejects.toThrow(/journal_reverse_on/);
  });

  it('keeps the day on the draft and lets the preparer change or drop it', async () => {
    const created = await call(app, 'POST', `/entities/${T.entityId}/journals`, { token: alice, body: body({ reverseOn: '2026-12-01' }) });
    expect((await detail(created.body.id)).reverseOn).toBe('2026-12-01');
    const { idempotencyKey: _key, ...edit } = body();
    const changed = await call(app, 'PUT', `/journals/${created.body.id}`, { token: alice, body: { ...edit, reverseOn: '2026-12-02', expectedVersion: 1 } });
    expect(changed.status, JSON.stringify(changed.body)).toBe(200);
    expect((await detail(created.body.id)).reverseOn).toBe('2026-12-02');
    const dropped = await call(app, 'PUT', `/journals/${created.body.id}`, { token: alice, body: { ...edit, expectedVersion: 2 } });
    expect(dropped.status).toBe(200);
    expect((await detail(created.body.id)).reverseOn).toBeNull();
  });

  it('waits while the reversal day\'s period is not open, telling the preparer, then posts the reversal', async () => {
    const id = await posted('2026-12-01');
    const waiting = await run('2026-12-05');
    expect(waiting.find((r) => r.journalId === id)).toMatchObject({ outcome: 'waiting', problem: { code: 'auto_reversal_period_not_open' } });
    const before = await detail(id);
    expect(before.status).toBe('POSTED');
    expect(before.autoReversalProblem).toMatchObject({ code: 'auto_reversal_period_not_open', details: { date: '2026-12-01', state: 'FUTURE' } });
    const told = await data.owner.query(
      `SELECT data FROM notification WHERE user_id = $1 AND kind = 'journal_auto_reversal_waiting' AND dedupe_key = $2`, [aliceId, `journal-auto-reversal:${id}`]
    );
    expect(told.rows[0]?.data).toMatchObject({ journalId: id, date: '2026-12-01', errorCode: 'auto_reversal_period_not_open' });
    // December's close checklist says it is still to be reversed.
    const accruals = (await call(app, 'GET', `/periods/${T.periodId}/checklist`, { token: alice })).body.steps.find((s: { code: string }) => s.code === 'ACCRUALS').accruals;
    expect(accruals.reversalJournals).toContain(before.journalNumber);

    await data.owner.query(`UPDATE period SET state = 'OPEN' WHERE id = $1`, [T.periodId]);
    const done = await run('2026-12-05');
    const outcome = done.find((r) => r.journalId === id);
    expect(outcome, JSON.stringify(outcome)).toMatchObject({ outcome: 'posted' });

    const after = await detail(id);
    expect(after.status).toBe('REVERSED');
    expect(after.autoReversalProblem).toBeNull();
    const reversal = await detail(after.reversalJournalId);
    expect(reversal).toMatchObject({
      status: 'POSTED', source: 'REVERSAL', accountingDate: '2026-12-01', reversesJournalId: id,
      createdBy: SYSTEM_ACTOR_ID, postedBy: SYSTEM_ACTOR_ID, reversalReason: 'Automatic reversal on 2026-12-01',
    });
    expect(reversal.lines.map((l: { accountId: string; debitFunc: string; creditFunc: string }) => [l.accountId, l.debitFunc, l.creditFunc]))
      .toEqual([[expense, '0.0000', '250.0000'], [accrued, '250.0000', '0.0000']]);
    expect((await data.owner.query(`SELECT count(*)::int AS n FROM notification WHERE dedupe_key = $1`, [`journal-auto-reversal:${id}`])).rows[0].n).toBe(0);

    // Once only.
    expect((await run('2026-12-06')).find((r) => r.journalId === id)).toBeUndefined();
  });

  it('does nothing before the day, and the day it comes reverses only what is left', async () => {
    await data.owner.query(`UPDATE period SET state = 'OPEN' WHERE id = $1`, [T.periodId]);
    const id = await posted('2026-12-31');
    expect((await run('2026-12-15')).find((r) => r.journalId === id)).toBeUndefined();

    // Reversed by hand in part meanwhile (40 of the expense line): the automatic one takes the rest.
    const lines = (await detail(id)).lines as Array<{ id: string; accountId: string }>;
    if ((await detail(id)).status === 'POSTED') {
      const partial = await call(app, 'POST', `/journals/${id}/reverse`, {
        token: alice,
        body: {
          reversalDate: '2026-12-10', reversalReason: 'Part paid early', reversalType: 'PARTIAL',
          lines: [{ lineId: lines.find((l) => l.accountId === expense)!.id, debitFunc: 40 }, { lineId: lines.find((l) => l.accountId === accrued)!.id, creditFunc: 40 }],
        },
      });
      expect(partial.status, JSON.stringify(partial.body)).toBe(201);
      await run('2026-12-31');
      const automatic = (await data.owner.query(
        `SELECT j.status, sum(l.debit_func)::text AS total FROM journal_header j JOIN journal_line l ON l.journal_id = j.id
         WHERE j.idempotency_key = $1 GROUP BY j.status`, [`auto-reversal:${id}`]
      )).rows[0];
      expect(automatic).toEqual({ status: 'POSTED', total: '210.0000' });
      // The hand-made draft is not posted yet, so the journal is not fully reversed.
      expect((await detail(id)).status).toBe('POSTED');
      expect((await journalAction(app, data, partial.body.id, 'submit', alice)).status).toBe(200);
      expect((await journalAction(app, data, partial.body.id, 'approve', bob)).status).toBe(200);
      expect((await journalAction(app, data, partial.body.id, 'post', alice)).status).toBe(200);
    } else {
      // The clock is past the day: posting it reversed it at once.
      await run('2026-12-31');
    }
    expect((await detail(id)).status).toBe('REVERSED');
  });

});
