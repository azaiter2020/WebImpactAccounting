import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { Money } from '@impact-erp/domain';
import { TestData, call, integrationEnabled, login, startApp, type TestTenant } from '../../test/fixtures.js';
import {
  SYSTEM_ACTOR_ID, decliningBalanceCharge, decliningBalanceSchedule, depreciationCharge, depreciationJournalLines,
  monthsInService, runScheduledDepreciation, straightLineCharge, unitsOfProductionCharge,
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

describe('declining balance', () => {
  const asset = (over: Partial<DepreciableAsset> = {}): DepreciableAsset => ({
    method: 'DECLINING_BALANCE', cost: 1000, residual: 100, accumulated: 0, inServiceDate: '2026-01-01',
    usefulLifeMonths: 5, decliningFactor: 2, ...over,
  });
  const totals = (a: DepreciableAsset, months: number, minorUnits = 2) =>
    decliningBalanceSchedule(a, months, minorUnits).map((m) => Money.toString(m, 2));

  it('charges factor / life of the carrying amount, and stops at the residual', () => {
    // 400 (1000 x 2/5), 240, 144, 86.40, then what is left above the residual: 29.60.
    expect(totals(asset(), 5)).toEqual(['400.00', '640.00', '784.00', '870.40', '900.00']);
    expect(totals(asset(), 9)).toHaveLength(5);
  });

  it('switches to straight-line when that is more, and ends on the residual', () => {
    // Month 4: declining gives 62.50, straight-line over the 1 month left gives 125.
    expect(totals(asset({ residual: 0, usefulLifeMonths: 4 }), 4)).toEqual(['500.00', '750.00', '875.00', '1000.00']);
    // 150%: 1000 x 1.5/6 = 250 a month at first; straight-line takes over in month 4.
    expect(totals(asset({ residual: 0, usefulLifeMonths: 6, decliningFactor: 1.5 }), 6))
      .toEqual(['250.00', '437.50', '578.13', '718.75', '859.38', '1000.00']);
  });

  it('rounds each month to the currency', () => {
    expect(totals(asset({ cost: 100, residual: 0, usefulLifeMonths: 3 }), 3)).toEqual(['66.67', '88.89', '100.00']);
  });

  it('charges the schedule to date less what is charged, catching up missed months', () => {
    const charge = (over: Partial<DepreciableAsset>, runDate: string) => Money.toString(decliningBalanceCharge(asset(over), runDate, 2), 2);
    expect(charge({}, '2026-01-31')).toBe('400.00');
    expect(charge({ accumulated: 400 }, '2026-02-28')).toBe('240.00');
    expect(charge({}, '2026-03-31')).toBe('784.00');
    expect(charge({ accumulated: 900 }, '2026-12-31')).toBe('0.00');
    expect(charge({}, '2025-12-31')).toBe('0.00');
  });

});

describe('units of production', () => {
  const asset = (over: Partial<DepreciableAsset> = {}): DepreciableAsset => ({
    method: 'UNITS_OF_PRODUCTION', cost: 3700, residual: 100, accumulated: 0, inServiceDate: '2026-01-01',
    usefulLifeMonths: 36, totalUnits: 1000, unitsToDate: 0, ...over,
  });
  const charge = (over: Partial<DepreciableAsset>) => Money.toString(unitsOfProductionCharge(asset(over), 2), 2);

  it('charges (cost - residual) x units used / total units, less what is charged', () => {
    expect(charge({ unitsToDate: 100 })).toBe('360.00');
    expect(charge({ unitsToDate: 250, accumulated: 360 })).toBe('540.00');
    expect(charge({ unitsToDate: 0 })).toBe('0.00');
    expect(charge({ unitsToDate: 100, accumulated: 360 })).toBe('0.00');
  });

  it('rounds to the currency and stops at the residual', () => {
    expect(charge({ cost: 100, residual: 0, totalUnits: 3, unitsToDate: 1 })).toBe('33.33');
    expect(charge({ cost: 100, residual: 0, totalUnits: 3, unitsToDate: 3, accumulated: 66.67 })).toBe('33.33');
    expect(charge({ unitsToDate: 5000, accumulated: 3000 })).toBe('600.00');
  });
});

describe('depreciationCharge', () => {
  const asset = (over: Partial<DepreciableAsset> = {}): DepreciableAsset => ({
    method: 'DECLINING_BALANCE', cost: 1000, residual: 100, accumulated: 0, inServiceDate: '2026-01-01',
    usefulLifeMonths: 5, decliningFactor: 2, ...over,
  });
  const amount = (a: DepreciableAsset) => {
    const result = depreciationCharge(a, '2026-01-31', 2);
    return 'amount' in result ? Money.toString(result.amount, 2) : result.skip;
  };

  it('picks the calculation by method, or says why it cannot depreciate', () => {
    expect(amount(asset())).toBe('400.00');
    expect(amount(asset({ method: 'STRAIGHT_LINE' }))).toBe('180.00');
    expect(amount(asset({ method: 'UNITS_OF_PRODUCTION', totalUnits: 100, unitsToDate: 10 }))).toBe('90.00');
    expect(amount(asset({ method: 'UNITS_OF_PRODUCTION' }))).toBe('It has no total units to depreciate over');
    expect(amount(asset({ method: 'SUM_OF_DIGITS' }))).toBe('SUM_OF_DIGITS depreciation is not supported');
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
  // Y: its category has no accounts. Z: double declining from 1 Oct.
  // W: units of production, 1000 units in all: 3.60 a unit.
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
    const units = await category('UOP', { depreciationMethod: 'UNITS_OF_PRODUCTION', accumulatedDepreciationAccountId: accounts['1590'], depreciationExpenseAccountId: accounts['6100'] });
    for (const [key, categoryId, inService] of [['W', units, '2026-10-01'], ['X', machines, '2026-09-15'], ['Y', bare, '2026-10-01'], ['Z', declining, '2026-10-01']] as const) {
      const res = await call(app, 'POST', `/entities/${T.entityId}/assets`, {
        token, body: { categoryId, assetNumber: key, name: key, acquisitionDate: inService, inServiceDate: inService,
          acquisitionCost: 3700, residualValue: 100, idempotencyKey: randomUUID(), ...(key === 'W' ? { totalUnits: 1000 } : {}) },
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

  const usage = (key: string, period: string, units: number) =>
    call(app, 'PUT', `/entities/${T.entityId}/assets/${assets[key]}/usage/${periods[period]}`, { token, body: { units } });

  it('depreciates each ended, open period without a run, oldest first', async () => {
    expect((await usage('W', 'oct', 100)).status).toBe(200);
    expect((await usage('W', 'nov', 999)).status).toBe(200);
    const corrected = await usage('W', 'nov', 150); // changed before November is depreciated
    expect(corrected.body).toMatchObject({ periodId: periods['nov'], units: '150.0000' });
    const results = await runScheduledDepreciation(app, { today: '2026-12-01', tenantId: T.tenantId });
    expect(results.map((r) => [r.periodId, r.outcome])).toEqual([[periods['oct'], 'created'], [periods['nov'], 'created']]);
    expect(results[0]!.skipped!.map((s) => s.assetNumber)).toEqual(['Y']);
    expect(results[0]!.skipped![0]!.reason).toMatch(/no depreciation expense/);

    // October: X 200 (it catches up September, closed before it ran) + Z 205.56 (3700 x 2/36) + W 360 (100 units).
    // November: X 100 + Z 194.14 (3494.44 x 2/36) + W 540 (150 units). The categories share accounts: one line pair.
    const runs = (await data.owner.query(
      `SELECT r.period_id, r.run_date, r.total_depreciation, r.created_by, j.status, j.source, j.created_by AS journal_by, j.id AS journal_id
       FROM depreciation_run r JOIN journal_header j ON j.id = r.journal_id
       WHERE r.legal_entity_id = $1 ORDER BY r.run_date`, [T.entityId]
    )).rows;
    expect(runs.map((r: { run_date: string; total_depreciation: string }) => [r.run_date, Number(r.total_depreciation)])).toEqual([['2026-10-31', 765.56], ['2026-11-30', 834.14]]);
    expect(runs[0]).toMatchObject({ status: 'POSTED', source: 'DEPRECIATION', created_by: SYSTEM_ACTOR_ID, journal_by: SYSTEM_ACTOR_ID });
    const lines = (await data.owner.query(
      'SELECT account_id, debit_func, credit_func FROM journal_line WHERE journal_id = $1 ORDER BY line_number', [runs[0].journal_id]
    )).rows;
    expect(lines.map((l: { account_id: string; debit_func: string; credit_func: string }) => [l.account_id, Number(l.debit_func), Number(l.credit_func)])).toEqual([
      [accounts['6100'], 765.56, 0], [accounts['1590'], 0, 765.56],
    ]);
    // Each journal is announced once in the outbox (trigger), under the tenant.
    const events = (await data.owner.query(
      `SELECT tenant_id, payload FROM outbox_event WHERE event_type = 'journal_posted' AND aggregate_id = ANY($1::uuid[])`,
      [runs.map((r: { journal_id: string }) => r.journal_id)]
    )).rows;
    expect(events).toHaveLength(2);
    expect(events[0]).toMatchObject({ tenant_id: T.tenantId, payload: { source: 'DEPRECIATION', legalEntityId: T.entityId, postedBy: SYSTEM_ACTOR_ID } });
    expect(await asset('X')).toMatchObject({ accumulated_depreciation: '300.0000', current_book_value: '3400.0000' });
    expect(await asset('Y')).toMatchObject({ accumulated_depreciation: '0.0000', current_book_value: '3700.0000' });
    expect(await asset('Z')).toMatchObject({ accumulated_depreciation: '399.7000', current_book_value: '3300.3000' });
    expect(await asset('W')).toMatchObject({ accumulated_depreciation: '900.0000', current_book_value: '2800.0000' });

    // Nothing left to do.
    expect(await runScheduledDepreciation(app, { today: '2026-12-01', tenantId: T.tenantId })).toEqual([]);
  });

  it('keeps a declining-balance factor on declining-balance categories only', async () => {
    const make = (body: object) => call(app, 'POST', `/entities/${T.entityId}/asset-categories`, { token, body: { name: 'c', usefulLifeMonths: 60, ...body } });
    expect((await make({ code: 'DB2', depreciationMethod: 'DECLINING_BALANCE' })).body.declining_balance_factor).toBe('2.0000');
    expect((await make({ code: 'DB15', depreciationMethod: 'DECLINING_BALANCE', decliningBalanceFactor: 1.5 })).body.declining_balance_factor).toBe('1.5000');
    const straight = await make({ code: 'SL', depreciationMethod: 'STRAIGHT_LINE' });
    expect(straight.body.declining_balance_factor).toBeNull();
    const wrong = await make({ code: 'SL2', depreciationMethod: 'STRAIGHT_LINE', decliningBalanceFactor: 2 });
    expect(wrong.status).toBe(400);
    expect(wrong.body.error).toMatch(/only to DECLINING_BALANCE/);
  });

  it('records usage only for units-of-production assets, in periods not yet depreciated', async () => {
    const late = await usage('W', 'nov', 200);
    expect(late.status).toBe(409);
    expect(late.body.error).toMatch(/later period/);
    expect((await usage('X', 'dec', 10)).status).toBe(400);
    expect((await call(app, 'PUT', `/entities/${T.entityId}/assets/${assets['W']}/usage/${randomUUID()}`, { token, body: { units: 1 } })).status).toBe(404);
    expect((await call(app, 'PUT', `/entities/${T.entityId}/assets/${randomUUID()}/usage/${periods['dec']}`, { token, body: { units: 1 } })).status).toBe(404);
    expect((await usage('W', 'dec', -1)).status).toBe(400);

    const listed = await call(app, 'GET', `/entities/${T.entityId}/assets/${assets['W']}/usage`, { token });
    expect(listed.body).toMatchObject({ totalUnits: '1000.0000', unitsRecorded: '250.0000' });
    expect(listed.body.usage.map((u: { periodName: string; units: string }) => [u.periodName, u.units])).toEqual([['oct', '100.0000'], ['nov', '150.0000']]);
  });

  it('needs total units on a units-of-production asset, and only there', async () => {
    const categories = (await data.owner.query('SELECT id, code FROM asset_category WHERE legal_entity_id = $1', [T.entityId])).rows;
    const id = (code: string) => categories.find((c: { code: string }) => c.code === code).id;
    const make = (categoryId: string, extra: object) => call(app, 'POST', `/entities/${T.entityId}/assets`, {
      token, body: { categoryId, assetNumber: randomUUID().slice(0, 8), name: 'n', acquisitionDate: '2026-12-01', inServiceDate: '2026-12-01',
        acquisitionCost: 10, idempotencyKey: randomUUID(), ...extra },
    });
    expect((await make(id('UOP'), {})).body.error).toMatch(/needs totalUnits/);
    expect((await make(id('MACH'), { totalUnits: 5 })).body.error).toMatch(/only to units-of-production/);
  });

  it('runs by hand, once per period, only in a period that takes postings', async () => {
    // 2000 more units would take W past its 1000: December takes it to its residual.
    expect((await usage('W', 'dec', 2000)).status).toBe(200);
    const run = (body: object) => call(app, 'POST', `/entities/${T.entityId}/depreciation-runs`, { token, body });
    expect((await run({ runDate: '2026-11-30', idempotencyKey: randomUUID() })).status).toBe(409);
    const closed = await run({ runDate: '2026-09-30', idempotencyKey: randomUUID() });
    expect(closed.status).toBe(409);
    expect(closed.body.error).toMatch(/CLOSED/);
    expect(closed.body).toMatchObject({ code: 'depreciation_period_closed', details: { state: 'CLOSED' } });
    expect((await run({ runDate: '2026-12-31', periodId: periods['nov'], idempotencyKey: randomUUID() })).status).toBe(400);
    expect((await run({ runDate: '2027-01-31', idempotencyKey: randomUUID() })).status).toBe(400);

    const key = randomUUID();
    const december = await run({ runDate: '2026-12-31', idempotencyKey: key });
    expect(december.status).toBe(201);
    expect(december.body).toMatchObject({
      periodId: periods['dec'], totalDepreciation: '2983.3500',
      lines: [
        { assetId: assets['W'], amount: '2700.0000', openingBookValue: '2800.0000', closingBookValue: '100.0000' },
        { assetId: assets['X'], amount: '100.0000', openingBookValue: '3400.0000', closingBookValue: '3300.0000' },
        { assetId: assets['Z'], amount: '183.3500', openingBookValue: '3300.3000', closingBookValue: '3116.9500' },
      ],
    });
    expect(december.body.journalId).toBeTruthy();
    const again = await run({ runDate: '2026-12-31', idempotencyKey: key });
    expect(again.status).toBe(200);
    expect(again.body.id).toBe(december.body.id);

    // The scheduler leaves December alone now.
    expect(await runScheduledDepreciation(app, { today: '2027-01-01', tenantId: T.tenantId })).toEqual([]);
    const list = await call(app, 'GET', `/entities/${T.entityId}/depreciation-runs`, { token });
    expect(list.body.runs.map((r: { runDate: string }) => r.runDate)).toEqual(['2026-12-31', '2026-11-30', '2026-10-31']);
    // Each with its period, journal and how many assets it charged.
    expect(list.body.runs[0]).toMatchObject({ periodStart: '2026-12-01', periodEnd: '2026-12-31', journalNumber: expect.any(String), assetCount: expect.any(Number) });
    expect(list.body.runs.every((r: { assetCount: number }) => r.assetCount >= 0)).toBe(true);
    expect(await asset('X')).toMatchObject({ accumulated_depreciation: '400.0000', current_book_value: '3300.0000' });
  });

  it('keeps a posted run and its lines fixed in the database', async () => {
    const run = (await data.owner.query('SELECT id FROM depreciation_run WHERE legal_entity_id = $1 AND journal_id IS NOT NULL LIMIT 1', [T.entityId])).rows[0];
    expect(run).toBeDefined();
    const refused = /^Depreciation run .+ is posted: it cannot be changed$/;
    await expect(data.owner.query('UPDATE depreciation_run SET total_depreciation = total_depreciation + 1 WHERE id = $1', [run.id])).rejects.toThrow(refused);
    await expect(data.owner.query('UPDATE depreciation_line SET amount = amount + 1 WHERE run_id = $1', [run.id])).rejects.toThrow(refused);
    await expect(data.owner.query('DELETE FROM depreciation_line WHERE run_id = $1', [run.id])).rejects.toThrow(refused);
  });
});
