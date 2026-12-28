import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { Money } from '@impact-erp/domain';
import { TestData, call, integrationEnabled, login, startApp, type TestTenant } from '../../test/fixtures.js';

type Figures = Record<'costOpening' | 'additions' | 'costDisposals' | 'costClosing' | 'depreciationOpening' | 'charge'
  | 'depreciationDisposals' | 'depreciationClosing' | 'netBookValueOpening' | 'netBookValueClosing', string>;
type Schedule = { fromDate: string; toDate: string; currency: string; totals: Figures; categories: Array<Figures & { code: string; assets: Array<Figures & { assetNumber: string }> }> };

/**
 * Books: equipment FA-A (3600) bought 1 Nov, FA-B (1200) bought 10 Dec, both
 * 36 months; depreciation runs 30 Nov and 31 Dec; FA-A written off 31 Dec.
 * Vehicles VH-1 (2400) bought 1 Nov.
 */
describe.skipIf(!integrationEnabled)('fixed asset movement schedule', () => {
  let app: FastifyInstance;
  let data: TestData;
  let T: TestTenant;
  let token: string;
  let clerkToken: string;
  const acc: Record<string, string> = {};

  const schedule = async (fromDate: string, toDate: string): Promise<Schedule> => {
    const res = await call(app, 'GET', `/entities/${T.entityId}/asset-schedule?fromDate=${fromDate}&toDate=${toDate}`, { token });
    expect(res.status).toBe(200);
    return res.body as Schedule;
  };
  const register = async (asOfDate: string) =>
    (await call(app, 'GET', `/entities/${T.entityId}/asset-reconciliation?asOfDate=${asOfDate}`, { token })).body as { cost: { register: string }; accumulated: { register: string } };
  const n = (s: string) => Money.toString(Money.of(s));
  /** opening + in - out = closing, on both sides, and net book value = cost - depreciation. */
  const rollsForward = (f: Figures) => {
    expect(n(Money.toString(Money.sub(Money.add(f.costOpening, f.additions), f.costDisposals)))).toBe(n(f.costClosing));
    expect(n(Money.toString(Money.sub(Money.add(f.depreciationOpening, f.charge), f.depreciationDisposals)))).toBe(n(f.depreciationClosing));
    expect(n(f.netBookValueOpening)).toBe(n(Money.toString(Money.sub(f.costOpening, f.depreciationOpening))));
    expect(n(f.netBookValueClosing)).toBe(n(Money.toString(Money.sub(f.costClosing, f.depreciationClosing))));
  };

  beforeAll(async () => {
    app = await startApp();
    data = new TestData();
    T = await data.tenant('asset-schedule');
    token = (await login(app, (await data.user('schedule-admin', { tenant: T, role: 'tenant_admin' })).email)).accessToken;
    clerkToken = (await login(app, (await data.user('schedule-clerk', { tenant: T, role: 'ar_clerk' })).email)).accessToken;
    const calendar = (await data.owner.query('SELECT fiscal_calendar_id FROM period WHERE id = $1', [T.periodId])).rows[0].fiscal_calendar_id;
    await data.owner.query(
      `INSERT INTO period (fiscal_calendar_id, period_number, name, start_date, end_date, state)
       VALUES ($1, 11, 'nov', '2026-11-01', '2026-11-30', 'OPEN')`, [calendar]
    );
    const coa = (await data.owner.query(`INSERT INTO chart_of_accounts (legal_entity_id, name) VALUES ($1, 'Schedule') RETURNING id`, [T.entityId])).rows[0].id;
    for (const [key, code, type, normal] of [
      ['bank', '1000', 'ASSET', 'DEBIT'], ['equipment', '1500', 'ASSET', 'DEBIT'], ['eqAccumulated', '1590', 'ASSET', 'CREDIT'],
      ['vehicles', '1600', 'ASSET', 'DEBIT'], ['vhAccumulated', '1690', 'ASSET', 'CREDIT'],
      ['depreciation', '6100', 'EXPENSE', 'DEBIT'], ['gainLoss', '7100', 'EXPENSE', 'DEBIT'],
    ] as const) {
      acc[key] = (await data.owner.query(
        `INSERT INTO account (chart_of_accounts_id, code, name_en, name_ar, account_type, normal_balance, active_from)
         VALUES ($1, $2, $2, $2, $3, $4, '2026-01-01') RETURNING id`, [coa, code, type, normal]
      )).rows[0].id;
    }
    const category = async (code: string, asset: string, accumulated: string) => {
      const res = await call(app, 'POST', `/entities/${T.entityId}/asset-categories`, {
        token,
        body: { code, name: code, usefulLifeMonths: 36, assetAccountId: acc[asset], accumulatedDepreciationAccountId: acc[accumulated], depreciationExpenseAccountId: acc.depreciation, disposalAccountId: acc.gainLoss },
      });
      expect(res.status).toBe(201);
      return res.body.id as string;
    };
    const equipment = await category('EQ', 'equipment', 'eqAccumulated');
    const vehicles = await category('VH', 'vehicles', 'vhAccumulated');
    const asset = async (categoryId: string, number: string, date: string, cost: number) => {
      const res = await call(app, 'POST', `/entities/${T.entityId}/assets`, {
        token,
        body: { categoryId, assetNumber: number, name: number, acquisitionDate: date, inServiceDate: date, acquisitionCost: cost, creditAccountId: acc.bank, idempotencyKey: randomUUID() },
      });
      expect(res.status).toBe(201);
      return res.body.id as string;
    };
    const faA = await asset(equipment, 'FA-A', '2026-11-01', 3600);
    await asset(vehicles, 'VH-1', '2026-11-01', 2400);
    const run = async (runDate: string) =>
      expect((await call(app, 'POST', `/entities/${T.entityId}/depreciation-runs`, { token, body: { runDate, idempotencyKey: randomUUID() } })).status).toBe(201);
    await run('2026-11-30');
    await asset(equipment, 'FA-B', '2026-12-10', 1200);
    await run('2026-12-31');
    const disposal = await call(app, 'POST', `/entities/${T.entityId}/assets/${faA}/disposal`, { token, body: { disposalDate: '2026-12-31' } });
    expect(disposal.status).toBe(201);
  });

  afterAll(async () => {
    await data?.cleanup();
    await app?.close();
  });

  it('rolls November forward from nothing to the register at its end', async () => {
    const s = await schedule('2026-11-01', '2026-11-30');
    expect(s).toMatchObject({ fromDate: '2026-11-01', toDate: '2026-11-30' });
    expect(s.categories.map((c) => [c.code, c.assets.map((a) => a.assetNumber)])).toEqual([['EQ', ['FA-A']], ['VH', ['VH-1']]]);
    expect(s.totals).toMatchObject({ costOpening: '0.0000', additions: '6000.0000', costDisposals: '0.0000', costClosing: '6000.0000', depreciationOpening: '0.0000' });
    expect(n(s.totals.charge)).not.toBe('0.0000');
    const atEnd = await register('2026-11-30');
    expect(n(s.totals.costClosing)).toBe(n(atEnd.cost.register));
    expect(n(s.totals.depreciationClosing)).toBe(n(atEnd.accumulated.register));
    rollsForward(s.totals);
  });

  it('shows December additions and the write-off, opening where November closed', async () => {
    const [nov, dec] = [await schedule('2026-11-01', '2026-11-30'), await schedule('2026-12-01', '2026-12-31')];
    expect(dec.totals.costOpening).toBe(nov.totals.costClosing);
    expect(dec.totals.depreciationOpening).toBe(nov.totals.depreciationClosing);
    const eq = dec.categories.find((c) => c.code === 'EQ')!;
    expect(eq).toMatchObject({ costOpening: '3600.0000', additions: '1200.0000', costDisposals: '3600.0000', costClosing: '1200.0000' });
    const faA = eq.assets.find((a) => a.assetNumber === 'FA-A')!;
    // Written off: everything charged on it comes off with it.
    expect(faA.costClosing).toBe('0.0000');
    expect(faA.depreciationClosing).toBe('0.0000');
    expect(n(faA.depreciationDisposals)).toBe(n(Money.toString(Money.add(faA.depreciationOpening, faA.charge))));
    const atEnd = await register('2026-12-31');
    expect(n(dec.totals.costClosing)).toBe(n(atEnd.cost.register));
    expect(n(dec.totals.depreciationClosing)).toBe(n(atEnd.accumulated.register));
    for (const f of [dec.totals, ...dec.categories, ...dec.categories.flatMap((c) => c.assets)]) rollsForward(f);
  });

  it('covers a window spanning both months the same as the months together', async () => {
    const [both, nov, dec] = [await schedule('2026-11-01', '2026-12-31'), await schedule('2026-11-01', '2026-11-30'), await schedule('2026-12-01', '2026-12-31')];
    expect(n(both.totals.charge)).toBe(n(Money.toString(Money.add(nov.totals.charge, dec.totals.charge))));
    expect(both.totals.additions).toBe('7200.0000');
    expect(both.totals.costClosing).toBe(dec.totals.costClosing);
    // After the write-off FA-A is out of later windows.
    const jan = await schedule('2027-01-01', '2027-01-31');
    expect(jan.categories.flatMap((c) => c.assets.map((a) => a.assetNumber))).toEqual(['FA-B', 'VH-1']);
  });

  it('refuses reversed dates and readers without asset access', async () => {
    const reversed = await call(app, 'GET', `/entities/${T.entityId}/asset-schedule?fromDate=2026-12-31&toDate=2026-12-01`, { token });
    expect(reversed.status).toBe(400);
    expect(reversed.body.code).toBe('dates_reversed');
    expect((await call(app, 'GET', `/entities/${T.entityId}/asset-schedule?fromDate=2026-12-01`, { token })).status).toBe(400);
    expect((await call(app, 'GET', `/entities/${T.entityId}/asset-schedule?fromDate=2026-12-01&toDate=2026-12-31`, { token: clerkToken })).status).toBe(403);
  });
});
