import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { Money } from '@impact-erp/domain';
import { TestData, call, integrationEnabled, login, startApp, type TestTenant } from '../../test/fixtures.js';
import { depreciationCharge, rebasedAsset, type DepreciableAsset } from './depreciation.js';
import { impairmentAmount, reversalAmount, unimpairedBookValue } from './asset-impairment.js';

const charge = (asset: DepreciableAsset, runDate: string) => {
  const result = depreciationCharge(asset, runDate, 2);
  if ('skip' in result) throw new Error(result.skip);
  return Money.toString(result.amount);
};

describe('depreciation after an impairment', () => {
  // 3600 over 36 months from November 2026: 100 a month. Two months charged (200), then written down by 700.
  const asset: DepreciableAsset = {
    method: 'STRAIGHT_LINE', cost: 3600, residual: 0, accumulated: 200, inServiceDate: '2026-11-01', usefulLifeMonths: 36,
    impairment: 700, rebaseAccumulated: 200, rebaseMonths: 2,
  };

  it('spreads the book value left over the months left', () => {
    // 2700 over the 34 months left.
    expect(charge(asset, '2027-01-31')).toBe('79.4100');
    // Two months caught up at once, as before an impairment.
    expect(charge(asset, '2027-02-28')).toBe('158.8200');
    // By the end of its life the asset reaches its residual, whatever was charged on the way.
    expect(charge({ ...asset, accumulated: 2850 }, '2029-10-31')).toBe('50.0000');
    expect(charge({ ...asset, accumulated: 2900 }, '2029-12-31')).toBe('0.0000');
  });

  it('leaves an asset without an impairment as it was', () => {
    const plain: DepreciableAsset = { ...asset, impairment: 0, rebaseAccumulated: 0, rebaseMonths: 0 };
    expect(rebasedAsset(plain)).toBe(plain);
    expect(charge(plain, '2027-01-31')).toBe('100.0000');
  });

  it('charges nothing more on an asset impaired after its life, or past its units', () => {
    expect(charge({ ...asset, rebaseMonths: 36 }, '2030-01-31')).toBe('0.0000');
    const units: DepreciableAsset = {
      method: 'UNITS_OF_PRODUCTION', cost: 1000, residual: 0, accumulated: 400, inServiceDate: '2026-01-01', usefulLifeMonths: 60,
      totalUnits: 100, unitsToDate: 60, impairment: 300, rebaseAccumulated: 400, rebaseUnits: 40,
    };
    // 300 left over the 60 units left; 20 used since: 100.
    expect(charge(units, '2026-12-31')).toBe('100.0000');
    expect(charge({ ...units, rebaseUnits: 100, unitsToDate: 120 }, '2026-12-31')).toBe('0.0000');
  });

  it('restarts declining balance from the book value left', () => {
    const declining: DepreciableAsset = {
      method: 'DECLINING_BALANCE', cost: 1200, residual: 0, accumulated: 0, inServiceDate: '2026-12-01', usefulLifeMonths: 12,
      decliningFactor: 2, impairment: 200, rebaseAccumulated: 0, rebaseMonths: 0,
    };
    // 1000 at twice the straight-line rate of 12 months.
    expect(charge(declining, '2026-12-31')).toBe('166.6700');
  });
});

describe('impairment reversal', () => {
  it('writes back no more than the impairments standing, nor above the unimpaired book value', () => {
    // Book 3000; 410 impaired; with no impairment the book value would be 3400.
    expect(Money.toString(reversalAmount(3000, 410, 3400, { recoverableAmount: 5000 }) as Money)).toBe('400.0000');
    expect(Money.toString(reversalAmount(3000, 410, 3400, { recoverableAmount: 3100 }) as Money)).toBe('100.0000');
    expect(Money.toString(reversalAmount(3000, 50, 3400, { amount: 50 }) as Money)).toBe('50.0000');
    expect(reversalAmount(3000, 410, 3400, { amount: 500 })).toMatchObject({ code: 'impairment_reversal_too_large', details: { most: '400.0000' } });
    expect(reversalAmount(3000, 410, 3400, { recoverableAmount: 3000 })).toMatchObject({ code: 'impairment_reversal_not_above' });
    expect(reversalAmount(3400, 10, 3400, { amount: 5 })).toMatchObject({ code: 'impairment_reversal_none' });
  });

  it('finds the unimpaired book value from the depreciation the asset would have had', () => {
    const asset: DepreciableAsset = { method: 'STRAIGHT_LINE', cost: 3600, residual: 0, accumulated: 0, inServiceDate: '2026-11-01', usefulLifeMonths: 36 };
    expect(Money.toString(unimpairedBookValue(asset, '2026-12-31', 2))).toBe('3400.0000');
    expect(Money.toString(unimpairedBookValue(asset, null, 2))).toBe('3600.0000');
  });

  it('starts the unimpaired book value of an opening asset from the depreciation it brought', () => {
    // 1200 brought after 10 of 36 months: 2400 left over 26 months, one of them charged by December.
    const asset: DepreciableAsset = { method: 'STRAIGHT_LINE', cost: 3600, residual: 0, accumulated: 0, inServiceDate: '2026-02-01', usefulLifeMonths: 36 };
    const opening = { date: '2026-11-30', accumulated: '1200' };
    expect(Money.toString(unimpairedBookValue(asset, null, 2, opening))).toBe('2400.0000');
    expect(Money.toString(unimpairedBookValue(asset, '2026-11-30', 2, opening))).toBe('2400.0000');
    expect(Money.toString(unimpairedBookValue(asset, '2026-12-31', 2, opening))).toBe('2307.6900');
  });

  it('keeps depreciating from the restart point once the impairments are all reversed', () => {
    // Nothing impaired any more, but rebased after two months at 200 charged: 3400 over 34 months.
    expect(charge({ method: 'STRAIGHT_LINE', cost: 3600, residual: 0, accumulated: 200, inServiceDate: '2026-11-01', usefulLifeMonths: 36,
      impairment: 0, rebaseAccumulated: 200, rebaseMonths: 2 }, '2027-01-31')).toBe('100.0000');
  });
});

describe('impairment amount', () => {
  it('is the amount given, or book value less the recoverable amount', () => {
    expect(Money.toString(impairmentAmount(3500, { amount: 350 }) as Money)).toBe('350.0000');
    expect(Money.toString(impairmentAmount(3500, { recoverableAmount: 3150 }) as Money)).toBe('350.0000');
    expect(impairmentAmount(3500, { amount: 3600 })).toMatchObject({ code: 'impairment_exceeds_book_value', details: { bookValue: '3500.0000' } });
    expect(impairmentAmount(3500, { recoverableAmount: 3500 })).toMatchObject({ code: 'impairment_not_below_book_value' });
  });
});

/**
 * Writing a fixed asset down to its recoverable amount. Before this an asset
 * worth less than its book value could only be disposed of.
 */
describe.skipIf(!integrationEnabled)('fixed asset impairments', () => {
  let app: FastifyInstance;
  let data: TestData;
  let T: TestTenant;
  let token: string;
  let accountantToken: string;
  const acc: Record<string, string> = {};
  let categoryId: string;
  let assetId: string;

  const impair = (body: Record<string, unknown>, as = token) =>
    call(app, 'POST', `/entities/${T.entityId}/assets/${assetId}/impairments`, { token: as, body: { idempotencyKey: randomUUID(), reason: 'Market value fell', ...body } });
  const journalLines = async (journalId: string) => (await data.owner.query(
    `SELECT a.code, l.debit_func::text AS debit, l.credit_func::text AS credit, h.source
     FROM journal_line l JOIN account a ON a.id = l.account_id JOIN journal_header h ON h.id = l.journal_id
     WHERE l.journal_id = $1 ORDER BY l.line_number`,
    [journalId]
  )).rows;
  const asset = async () => (await call(app, 'GET', `/entities/${T.entityId}/assets`, { token })).body.assets
    .find((a: { id: string }) => a.id === assetId);

  beforeAll(async () => {
    app = await startApp();
    data = new TestData();
    T = await data.tenant('asset-impairment');
    token = (await login(app, (await data.user('impairer', { tenant: T, role: 'tenant_admin' })).email)).accessToken;
    accountantToken = (await login(app, (await data.user('impairment-clerk', { tenant: T, role: 'general_accountant' })).email)).accessToken;
    const calendar = (await data.owner.query('SELECT fiscal_calendar_id FROM period WHERE id = $1', [T.periodId])).rows[0].fiscal_calendar_id;
    await data.owner.query(
      `INSERT INTO period (fiscal_calendar_id, period_number, name, start_date, end_date, state)
       VALUES ($1, 11, 'nov', '2026-11-01', '2026-11-30', 'OPEN')`, [calendar]
    );
    const coa = (await data.owner.query(`INSERT INTO chart_of_accounts (legal_entity_id, name) VALUES ($1, 'Impairments') RETURNING id`, [T.entityId])).rows[0].id;
    for (const [key, code, type, normal] of [
      ['bank', '1000', 'ASSET', 'DEBIT'], ['equipment', '1500', 'ASSET', 'DEBIT'], ['accumulated', '1590', 'ASSET', 'CREDIT'],
      ['depreciation', '6100', 'EXPENSE', 'DEBIT'], ['impairment', '6200', 'EXPENSE', 'DEBIT'], ['gainLoss', '7100', 'REVENUE', 'CREDIT'],
    ] as const) {
      acc[key] = (await data.owner.query(
        `INSERT INTO account (chart_of_accounts_id, code, name_en, name_ar, account_type, normal_balance, active_from)
         VALUES ($1, $2, $2, $2, $3, $4, '2026-01-01') RETURNING id`, [coa, code, type, normal]
      )).rows[0].id;
    }
    const category = await call(app, 'POST', `/entities/${T.entityId}/asset-categories`, {
      token,
      body: { code: 'EQ', name: 'Equipment', usefulLifeMonths: 36, assetAccountId: acc.equipment, accumulatedDepreciationAccountId: acc.accumulated, depreciationExpenseAccountId: acc.depreciation, disposalAccountId: acc.gainLoss },
    });
    expect(category.status).toBe(201);
    categoryId = category.body.id;
    const made = await call(app, 'POST', `/entities/${T.entityId}/assets`, {
      token,
      body: { categoryId, assetNumber: 'FA-1', name: 'Press', acquisitionDate: '2026-11-01', inServiceDate: '2026-11-01', acquisitionCost: 3600, creditAccountId: acc.bank, idempotencyKey: randomUUID() },
    });
    expect(made.status).toBe(201);
    assetId = made.body.id;
    expect((await call(app, 'POST', `/entities/${T.entityId}/depreciation-runs`, { token, body: { runDate: '2026-11-30', idempotencyKey: randomUUID() } })).status).toBe(201);
  });

  afterAll(async () => {
    await data?.cleanup();
    await app?.close();
  });

  it('needs the permission, an amount that fits the book value, and a date the asset had', async () => {
    expect((await impair({ impairmentDate: '2026-11-30', amount: 100 }, accountantToken)).status).toBe(403);
    expect((await impair({ impairmentDate: '2026-11-30', amount: 3600 })).body).toMatchObject({ code: 'impairment_exceeds_book_value', details: { bookValue: '3500.0000' } });
    expect((await impair({ impairmentDate: '2026-11-30', recoverableAmount: 3500 })).body.code).toBe('impairment_not_below_book_value');
    expect((await impair({ impairmentDate: '2026-11-30', amount: 10, recoverableAmount: 3000 })).body.code).toBe('validation_impairment_amount');
    expect((await impair({ impairmentDate: '2026-10-31', amount: 10 })).body.code).toBe('impairment_before_acquisition');
    expect((await impair({ impairmentDate: '2026-11-30', amount: 10, reason: ' ' })).status).toBe(400);
    const patch = (impairmentAccountId: string) => call(app, 'PATCH', `/entities/${T.entityId}/asset-categories/${categoryId}`, { token, body: { impairmentAccountId } });
    expect((await patch(acc.gainLoss)).body.code).toBe('impairment_account_type');
    expect((await patch(randomUUID())).body.code).toBe('impairment_account_other');
  });

  it('writes the asset down to its recoverable amount, once per key, and depreciates what is left over the life left', async () => {
    const key = randomUUID();
    const first = await impair({ impairmentDate: '2026-11-30', recoverableAmount: 3150, idempotencyKey: key });
    expect(first.status).toBe(201);
    expect(first.body).toMatchObject({ amount: '350.0000', book_value_before: '3500.0000', book_value_after: '3150.0000', reason: 'Market value fell' });
    // No impairment account on the category yet: the loss goes to depreciation expense.
    expect(await journalLines(first.body.journal_id)).toEqual([
      { code: '6100', debit: '350.0000', credit: '0.0000', source: 'ASSET_IMPAIRMENT' },
      { code: '1590', debit: '0.0000', credit: '350.0000', source: 'ASSET_IMPAIRMENT' },
    ]);
    const again = await impair({ impairmentDate: '2026-11-30', recoverableAmount: 3150, idempotencyKey: key });
    expect(again.status).toBe(200);
    expect(again.body.id).toBe(first.body.id);
    expect(await asset()).toMatchObject({ accumulated_depreciation: '100.0000', accumulated_impairment: '350.0000', current_book_value: '3150.0000' });

    // 3150 over the 35 months left: 90 in December.
    const run = await call(app, 'POST', `/entities/${T.entityId}/depreciation-runs`, { token, body: { runDate: '2026-12-31', idempotencyKey: randomUUID() } });
    expect(run.status).toBe(201);
    expect(run.body.lines).toEqual([expect.objectContaining({ assetId, amount: '90.0000', openingBookValue: '3150.0000', closingBookValue: '3060.0000' })]);
    expect((await impair({ impairmentDate: '2026-12-15', amount: 10 })).body).toMatchObject({ code: 'asset_changed_after', details: { day: '2026-12-31' } });

    const list = await call(app, 'GET', `/entities/${T.entityId}/assets/${assetId}/impairments`, { token: accountantToken });
    expect(list.status).toBe(200);
    expect(list.body.impairments).toHaveLength(1);
  });

  it('posts later losses to the category impairment account, and shows them in the schedule and the reconciliation', async () => {
    expect((await call(app, 'PATCH', `/entities/${T.entityId}/asset-categories/${categoryId}`, { token, body: { impairmentAccountId: acc.impairment } })).body)
      .toMatchObject({ impairment_account_id: acc.impairment, disposal_account_id: acc.gainLoss });
    const second = await impair({ impairmentDate: '2026-12-31', amount: 60 });
    expect(second.status).toBe(201);
    expect((await journalLines(second.body.journal_id)).map((l: { code: string }) => l.code)).toEqual(['6200', '1590']);

    const schedule = await call(app, 'GET', `/entities/${T.entityId}/asset-schedule?fromDate=2026-11-01&toDate=2026-12-31`, { token });
    expect(schedule.body.totals).toMatchObject({ charge: '190.0000', impairment: '410.0000', depreciationClosing: '600.0000', netBookValueClosing: '3000.0000' });
    const december = await call(app, 'GET', `/entities/${T.entityId}/asset-schedule?fromDate=2026-12-01&toDate=2026-12-31`, { token });
    expect(december.body.totals).toMatchObject({ depreciationOpening: '450.0000', charge: '90.0000', impairment: '60.0000', depreciationClosing: '600.0000' });

    const reconciled = await call(app, 'GET', `/entities/${T.entityId}/asset-reconciliation?asOfDate=2026-12-31`, { token });
    expect(reconciled.body.accumulated).toMatchObject({ register: '600.0000', ledgerBalance: '600.0000', otherEntriesTotal: '0.0000', unexplained: '0.0000' });
  });

  it('writes back what the value has recovered, within the impairments and the unimpaired book value', async () => {
    const reverse = (body: Record<string, unknown>) =>
      call(app, 'POST', `/entities/${T.entityId}/assets/${assetId}/impairment-reversals`, { token, body: { idempotencyKey: randomUUID(), reason: 'Market recovered', ...body } });
    expect((await call(app, 'POST', `/entities/${T.entityId}/assets/${assetId}/impairment-reversals`, { token: accountantToken, body: { reversalDate: '2026-12-31', amount: 1, reason: 'x', idempotencyKey: randomUUID() } })).status).toBe(403);
    // Book 3000; with no impairment, after two months' depreciation, it would be 3400: at most 400 of the 410 comes back.
    expect((await reverse({ reversalDate: '2026-12-31', amount: 500 })).body).toMatchObject({ code: 'impairment_reversal_too_large', details: { most: '400.0000' } });
    expect((await reverse({ reversalDate: '2026-12-31', recoverableAmount: 2900 })).body.code).toBe('impairment_reversal_not_above');
    const back = await reverse({ reversalDate: '2026-12-31', recoverableAmount: 5000 });
    expect(back.status).toBe(201);
    expect(back.body).toMatchObject({ kind: 'REVERSAL', amount: '400.0000', book_value_before: '3000.0000', book_value_after: '3400.0000' });
    expect(await journalLines(back.body.journal_id)).toEqual([
      { code: '1590', debit: '400.0000', credit: '0.0000', source: 'ASSET_IMPAIRMENT_REVERSAL' },
      { code: '6200', debit: '0.0000', credit: '400.0000', source: 'ASSET_IMPAIRMENT_REVERSAL' },
    ]);
    expect(await asset()).toMatchObject({ accumulated_impairment: '10.0000', current_book_value: '3400.0000' });
    expect((await reverse({ reversalDate: '2026-12-31', amount: 5 })).body.code).toBe('impairment_reversal_none');

    const schedule = await call(app, 'GET', `/entities/${T.entityId}/asset-schedule?fromDate=2026-11-01&toDate=2026-12-31`, { token });
    expect(schedule.body.totals).toMatchObject({ impairment: '410.0000', reversal: '400.0000', depreciationClosing: '200.0000', netBookValueClosing: '3400.0000' });
    const reconciled = await call(app, 'GET', `/entities/${T.entityId}/asset-reconciliation?asOfDate=2026-12-31`, { token });
    expect(reconciled.body.accumulated).toMatchObject({ register: '200.0000', ledgerBalance: '200.0000', otherEntriesTotal: '0.0000', unexplained: '0.0000' });
  });

  it('takes impairments off with the asset when it is disposed of, and impairs no disposed asset', async () => {
    const sold = await call(app, 'POST', `/entities/${T.entityId}/assets/${assetId}/disposal`, {
      token, body: { disposalDate: '2026-12-31', proceeds: 2900, proceedsAccountId: acc.bank },
    });
    expect(sold.status).toBe(201);
    expect(sold.body).toMatchObject({ disposal_gain_loss: '-500.0000', disposal_accumulated_depreciation: '190.0000', disposal_accumulated_impairment: '10.0000' });
    expect(await journalLines(sold.body.disposal_journal_id)).toEqual([
      { code: '1590', debit: '200.0000', credit: '0.0000', source: 'ASSET_DISPOSAL' },
      { code: '1000', debit: '2900.0000', credit: '0.0000', source: 'ASSET_DISPOSAL' },
      { code: '1500', debit: '0.0000', credit: '3600.0000', source: 'ASSET_DISPOSAL' },
      { code: '7100', debit: '500.0000', credit: '0.0000', source: 'ASSET_DISPOSAL' },
    ]);
    const reconciled = await call(app, 'GET', `/entities/${T.entityId}/asset-reconciliation?asOfDate=2026-12-31`, { token });
    expect(reconciled.body.accumulated).toMatchObject({ register: '0.0000', ledgerBalance: '0.0000', unexplained: '0.0000' });
    const schedule = await call(app, 'GET', `/entities/${T.entityId}/asset-schedule?fromDate=2026-11-01&toDate=2026-12-31`, { token });
    expect(schedule.body.totals).toMatchObject({ depreciationDisposals: '200.0000', depreciationClosing: '0.0000', netBookValueClosing: '0.0000' });
    expect((await impair({ impairmentDate: '2026-12-31', amount: 10 })).body.code).toBe('asset_disposed');
  });

  it('keeps a capitalised asset\'s cost, dates and number fixed in the database', async () => {
    const asset = (await data.owner.query('SELECT id FROM fixed_asset WHERE legal_entity_id = $1 AND journal_id IS NOT NULL LIMIT 1', [T.entityId])).rows[0];
    expect(asset).toBeDefined();
    const refused = /^Fixed asset .+ is posted: it cannot be changed$/;
    await expect(data.owner.query('UPDATE fixed_asset SET acquisition_cost = acquisition_cost + 1 WHERE id = $1', [asset.id])).rejects.toThrow(refused);
    await expect(data.owner.query("UPDATE fixed_asset SET in_service_date = in_service_date + 1 WHERE id = $1", [asset.id])).rejects.toThrow(refused);
    await expect(data.owner.query('DELETE FROM fixed_asset WHERE id = $1', [asset.id])).rejects.toThrow(refused);
    // Its name and what depreciation records still change.
    expect((await data.owner.query("UPDATE fixed_asset SET name = name || '', current_book_value = current_book_value WHERE id = $1", [asset.id])).rowCount).toBe(1);
  });
});
