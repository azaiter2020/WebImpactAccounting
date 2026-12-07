import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { Money } from '@impact-erp/domain';
import { TestData, call, integrationEnabled, login, startApp, type TestTenant } from '../../test/fixtures.js';
import {
  SYSTEM_ACTOR_ID, depreciationJournalLines, monthsInService, runScheduledDepreciation, straightLineCharge,
  type DepreciableAsset,
} from './depreciation.js';

describe('monthsInService', () => {
  it('counts the in-service month and the run month', () => {
    expect(monthsInService('2026-09-15', '2026-09-30')).toBe(1);
    expect(monthsInService('2026-09-15', '2026-11-30')).toBe(3);
    expect(monthsInService('2026-11-01', '2027-02-28')).toBe(4);
    expect(monthsInService('2026-12-01', '2026-11-30')).toBe(0);
  });
});

describe('straightLineCharge', () => {
  const asset = (over: Partial<DepreciableAsset> = {}): DepreciableAsset => ({
    method: 'STRAIGHT_LINE', cost: 3700, residual: 100, accumulated: 0, inServiceDate: '2026-09-01', usefulLifeMonths: 36, ...over,
  });

  it('charges (cost - residual) / life a month', () => {
    expect(Money.toString(straightLineCharge(asset(), '2026-09-30', 2))).toBe('100.0000');
    expect(Money.toString(straightLineCharge(asset({ accumulated: 100 }), '2026-10-31', 2))).toBe('100.0000');
  });

  it('catches up months not charged', () => {
    expect(Money.toString(straightLineCharge(asset(), '2026-11-30', 2))).toBe('300.0000');
  });

  it('charges nothing twice, nothing before service and nothing past the residual', () => {
    expect(Money.isZero(straightLineCharge(asset({ accumulated: 300 }), '2026-11-30', 2))).toBe(true);
    expect(Money.isZero(straightLineCharge(asset({ inServiceDate: '2026-12-01' }), '2026-11-30', 2))).toBe(true);
    expect(Money.isZero(straightLineCharge(asset({ accumulated: 3600 }), '2030-01-31', 2))).toBe(true);
    expect(Money.toString(straightLineCharge(asset({ accumulated: 3500 }), '2040-01-31', 2))).toBe('100.0000');
  });

  it('rounds each month to the currency and lands exactly on the residual', () => {
    let accumulated = Money.ZERO;
    const charges: string[] = [];
    for (let month = 0; month < 3; month++) {
      const runDate = `2026-${String(month + 1).padStart(2, '0')}-28`;
      const charge = straightLineCharge(asset({ cost: 100, residual: 0, accumulated, inServiceDate: '2026-01-01', usefulLifeMonths: 3 }), runDate, 2);
      charges.push(Money.toString(charge, 2));
      accumulated = Money.add(accumulated, charge);
    }
    expect(charges).toEqual(['33.33', '33.34', '33.33']);
    expect(Money.toString(accumulated, 2)).toBe('100.00');
  });
});

describe('depreciationJournalLines', () => {
  it('debits expense and credits accumulated depreciation per account pair', () => {
    const lines = depreciationJournalLines([
      { amount: Money.of(100), expenseAccountId: 'e1', accumulatedAccountId: 'a1' },
      { amount: Money.of(50), expenseAccountId: 'e2', accumulatedAccountId: 'a2' },
      { amount: Money.of(25), expenseAccountId: 'e1', accumulatedAccountId: 'a1' },
    ]);
    expect(lines.map((l) => [l.accountId, Money.toString(l.debit, 2), Money.toString(l.credit, 2)])).toEqual([
      ['e1', '125.00', '0.00'], ['a1', '0.00', '125.00'],
      ['e2', '50.00', '0.00'], ['a2', '0.00', '50.00'],
    ]);
  });
});

describe.skipIf(!integrationEnabled)('depreciation runs', () => {
  let app: FastifyInstance;
  let data: TestData;
  let T: TestTenant;
  let token: string;
  const accounts: Record<string, string> = {};
  const periods: Record<string, string> = {};
  const assets: Record<string, string> = {};

  // Periods: Sep CLOSED, Oct and Nov OPEN (plus the fixture's open Dec).
  // X: cost 3700, residual 100, 36 months, in service 15 Sep: 100 a month.
  // Y: its category has no accounts. Z: declining balance, not supported yet.
  beforeAll(async () => {
    app = await startApp();
    data = new TestData();
    T = await data.tenant('depreciation');
    token = (await login(app, (await data.user('dep-admin', { tenant: T, role: 'tenant_admin' })).email)).accessToken;
    const calendar = (await data.owner.query('SELECT fiscal_calendar_id FROM period WHERE id = $1', [T.periodId])).rows[0].fiscal_calendar_id;
    for (const [n, month, end, state] of [[9, 'sep', '2026-09-30', 'CLOSED'], [10, 'oct', '2026-10-31', 'OPEN'], [11, 'nov', '2026-11-30', 'OPEN']] as const) {
      periods[month] = (await data.owner.query(
        `INSERT INTO period (fiscal_calendar_id, period_number, name, start_date, end_date, state)
         VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
        [calendar, n, month, `${end.slice(0, 8)}01`, end, state]
      )).rows[0].id;
    }
    periods['dec'] = T.periodId;
    const coa = (await data.owner.query(`INSERT INTO chart_of_accounts (legal_entity_id, name) VALUES ($1, 'Dep') RETURNING id`, [T.entityId])).rows[0].id;
    for (const [code, type, normal] of [['1500', 'ASSET', 'DEBIT'], ['1590', 'ASSET', 'CREDIT'], ['6100', 'EXPENSE', 'DEBIT']]) {
      accounts[code!] = (await data.owner.query(
        `INSERT INTO account (chart_of_accounts_id, code, name_en, name_ar, account_type, normal_balance, active_from)
         VALUES ($1, $2, $2, $2, $3, $4, '2026-01-01') RETURNING id`, [coa, code, type, normal]
      )).rows[0].id;
    }
    const category = async (code: string, body: object) => {
      const res = await call(app, 'POST', `/entities/${T.entityId}/asset-categories`, { token, body: { code, name: code, usefulLifeMonths: 36, ...body } });
      expect(res.status).toBe(201);
      return res.body.id as string;
    };
    const machines = await category('MACH', { assetAccountId: accounts['1500'], accumulatedDepreciationAccountId: accounts['1590'], depreciationExpenseAccountId: accounts['6100'] });
    const bare = await category('BARE', {});
    const declining = await category('DECL', { depreciationMethod: 'DECLINING_BALANCE', accumulatedDepreciationAccountId: accounts['1590'], depreciationExpenseAccountId: accounts['6100'] });
    for (const [key, categoryId, inService] of [['X', machines, '2026-09-15'], ['Y', bare, '2026-10-01'], ['Z', declining, '2026-10-01']] as const) {
      const res = await call(app, 'POST', `/entities/${T.entityId}/assets`, {
        token, body: { categoryId, assetNumber: key, name: key, acquisitionDate: inService, inServiceDate: inService,
          acquisitionCost: 3700, residualValue: 100, idempotencyKey: randomUUID() },
      });
      expect(res.status).toBe(201);
      expect(Number(res.body.current_book_value)).toBe(3700); // carrying amount = cost
      assets[key] = res.body.id;
    }
  });

  afterAll(async () => {
    await data?.cleanup();
    await app?.close();
  });

  const asset = async (key: string) => (await data.owner.query(
    'SELECT accumulated_depreciation, current_book_value FROM fixed_asset WHERE id = $1', [assets[key]]
  )).rows[0];

  it('depreciates each ended, open period without a run, oldest first', async () => {
    const results = await runScheduledDepreciation(app, { today: '2026-12-01', tenantId: T.tenantId });
    expect(results.map((r) => [r.periodId, r.outcome])).toEqual([[periods['oct'], 'created'], [periods['nov'], 'created']]);
    expect(results[0]!.skipped!.map((s) => s.assetNumber)).toEqual(['Y', 'Z']);
    expect(results[0]!.skipped![0]!.reason).toMatch(/no depreciation expense/);
    expect(results[0]!.skipped![1]!.reason).toMatch(/DECLINING_BALANCE/);

    // October also catches up September, which was closed before it ran.
    const runs = (await data.owner.query(
      `SELECT r.period_id, r.run_date, r.total_depreciation, r.created_by, j.status, j.source, j.created_by AS journal_by, j.id AS journal_id
       FROM depreciation_run r JOIN journal_header j ON j.id = r.journal_id
       WHERE r.legal_entity_id = $1 ORDER BY r.run_date`, [T.entityId]
    )).rows;
    expect(runs.map((r: any) => [r.run_date, Number(r.total_depreciation)])).toEqual([['2026-10-31', 200], ['2026-11-30', 100]]);
    expect(runs[0]).toMatchObject({ status: 'POSTED', source: 'DEPRECIATION', created_by: SYSTEM_ACTOR_ID, journal_by: SYSTEM_ACTOR_ID });
    const lines = (await data.owner.query(
      'SELECT account_id, debit_func, credit_func FROM journal_line WHERE journal_id = $1 ORDER BY line_number', [runs[0].journal_id]
    )).rows;
    expect(lines.map((l: any) => [l.account_id, Number(l.debit_func), Number(l.credit_func)])).toEqual([
      [accounts['6100'], 200, 0], [accounts['1590'], 0, 200],
    ]);
    expect(await asset('X')).toMatchObject({ accumulated_depreciation: '300.0000', current_book_value: '3400.0000' });
    expect(await asset('Y')).toMatchObject({ accumulated_depreciation: '0.0000', current_book_value: '3700.0000' });

    // Nothing left to do.
    expect(await runScheduledDepreciation(app, { today: '2026-12-01', tenantId: T.tenantId })).toEqual([]);
  });

  it('runs by hand, once per period, only in a period that takes postings', async () => {
    const run = (body: object) => call(app, 'POST', `/entities/${T.entityId}/depreciation-runs`, { token, body });
    expect((await run({ runDate: '2026-11-30', idempotencyKey: randomUUID() })).status).toBe(409);
    const closed = await run({ runDate: '2026-09-30', idempotencyKey: randomUUID() });
    expect(closed.status).toBe(409);
    expect(closed.body.error).toMatch(/CLOSED/);
    expect((await run({ runDate: '2026-12-31', periodId: periods['nov'], idempotencyKey: randomUUID() })).status).toBe(400);
    expect((await run({ runDate: '2027-01-31', idempotencyKey: randomUUID() })).status).toBe(400);

    const key = randomUUID();
    const december = await run({ runDate: '2026-12-31', idempotencyKey: key });
    expect(december.status).toBe(201);
    expect(december.body).toMatchObject({
      periodId: periods['dec'], totalDepreciation: '100.0000',
      lines: [{ assetId: assets['X'], amount: '100.0000', openingBookValue: '3400.0000', closingBookValue: '3300.0000' }],
    });
    expect(december.body.journalId).toBeTruthy();
    const again = await run({ runDate: '2026-12-31', idempotencyKey: key });
    expect(again.status).toBe(200);
    expect(again.body.id).toBe(december.body.id);

    // The scheduler leaves December alone now.
    expect(await runScheduledDepreciation(app, { today: '2027-01-01', tenantId: T.tenantId })).toEqual([]);
    const list = await call(app, 'GET', `/entities/${T.entityId}/depreciation-runs`, { token });
    expect(list.body.runs.map((r: any) => r.runDate)).toEqual(['2026-12-31', '2026-11-30', '2026-10-31']);
    expect(await asset('X')).toMatchObject({ accumulated_depreciation: '400.0000', current_book_value: '3300.0000' });
  });
});
