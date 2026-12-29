import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { TestData, call, integrationEnabled, login, startApp, type TestTenant } from '../../test/fixtures.js';
import type { StockValuation } from './stock-valuation.js';

/**
 * Books (December 2026): bolts received 10 @ 10 on the 1st and 20 @ 13 on the
 * 2nd (30 at 12), 5 issued on the 10th, 5 moved to another warehouse on the
 * 12th, 2 written off on the 15th; nuts (another inventory account) received
 * 4 @ 5 on the 20th.
 */
describe.skipIf(!integrationEnabled)('stock valuation', () => {
  let app: FastifyInstance;
  let data: TestData;
  let T: TestTenant;
  let token: string;
  let clerkToken: string;
  const acc: Record<string, string> = {};
  const wh: Record<string, string> = {};
  const items: Record<string, string> = {};

  const move = async (item: string, body: Record<string, unknown>) => {
    const res = await call(app, 'POST', `/entities/${T.entityId}/inventory-movements`, {
      token, body: { movementNumber: `SV-${randomUUID().slice(0, 8)}`, idempotencyKey: randomUUID(), warehouseId: wh.MAIN, itemId: items[item], ...(body['movementType'] === 'ISSUE' ? { referenceType: 'internal_use' } : {}), ...body },
    });
    expect(res.status).toBe(201);
  };
  const valuation = async (fromDate: string, toDate: string): Promise<StockValuation> => {
    const res = await call(app, 'GET', `/entities/${T.entityId}/stock-valuation?fromDate=${fromDate}&toDate=${toDate}`, { token });
    expect(res.status).toBe(200);
    return res.body as StockValuation;
  };
  /** code -> [opening qty, opening value, in qty, in value, out qty, out value, closing qty, closing value, average] */
  const table = (v: StockValuation) => Object.fromEntries(v.accounts.flatMap((a) => a.items).map((i) => [i.code,
    [i.openingQuantity, i.openingValue, i.inQuantity, i.inValue, i.outQuantity, i.outValue, i.closingQuantity, i.closingValue, i.averageCost]]));

  beforeAll(async () => {
    app = await startApp();
    data = new TestData();
    T = await data.tenant('stock-valuation');
    token = (await login(app, (await data.user('valuer', { tenant: T, role: 'tenant_admin' })).email)).accessToken;
    clerkToken = (await login(app, (await data.user('valuer-clerk', { tenant: T, role: 'cashier' })).email)).accessToken;
    const coa = (await data.owner.query(`INSERT INTO chart_of_accounts (legal_entity_id, name) VALUES ($1, 'Valuation') RETURNING id`, [T.entityId])).rows[0].id;
    for (const [key, code, type, normal] of [
      ['bolts', '1300', 'ASSET', 'DEBIT'], ['nuts', '1310', 'ASSET', 'DEBIT'], ['grni', '2150', 'LIABILITY', 'CREDIT'],
      ['cogs', '5000', 'EXPENSE', 'DEBIT'], ['adjustment', '5900', 'EXPENSE', 'DEBIT'],
    ] as const) {
      acc[key] = (await data.owner.query(
        `INSERT INTO account (chart_of_accounts_id, code, name_en, name_ar, account_type, normal_balance, active_from)
         VALUES ($1, $2, $2, $2, $3, $4, '2026-01-01') RETURNING id`, [coa, code, type, normal]
      )).rows[0].id;
    }
    expect((await call(app, 'PUT', `/entities/${T.entityId}/inventory-accounts`, { token, body: { grniAccountId: acc.grni, adjustmentAccountId: acc.adjustment } })).status).toBe(200);
    for (const code of ['MAIN', 'BRANCH']) {
      wh[code] = (await call(app, 'POST', `/entities/${T.entityId}/warehouses`, { token, body: { code, name: code } })).body.id;
    }
    for (const [code, inventory] of [['BOLT', 'bolts'], ['NUT', 'nuts']] as const) {
      const res = await call(app, 'POST', `/entities/${T.entityId}/items`, {
        token, body: { code, name: code, baseUomCode: 'EA', inventoryAccountId: acc[inventory], cogsAccountId: acc.cogs },
      });
      expect(res.status).toBe(201);
      items[code] = res.body.id;
    }
    await move('BOLT', { movementType: 'RECEIPT', movementDate: '2026-12-01', quantity: 10, unitCost: 10 });
    await move('BOLT', { movementType: 'RECEIPT', movementDate: '2026-12-02', quantity: 20, unitCost: 13 });
    await move('BOLT', { movementType: 'ISSUE', movementDate: '2026-12-10', quantity: 5 });
    await move('BOLT', { movementType: 'TRANSFER', movementDate: '2026-12-12', quantity: 5, toWarehouseId: wh.BRANCH });
    await move('BOLT', { movementType: 'ADJUSTMENT', movementDate: '2026-12-15', direction: 'DECREASE', quantity: 2 });
    await move('NUT', { movementType: 'RECEIPT', movementDate: '2026-12-20', quantity: 4, unitCost: 5 });
  });

  afterAll(async () => {
    await data?.cleanup();
    await app?.close();
  });

  it("values each item from its opening through what came in and went out, at the average", async () => {
    const v = await valuation('2026-12-05', '2026-12-31');
    expect(v).toMatchObject({ fromDate: '2026-12-05', toDate: '2026-12-31', currency: 'USD' });
    // The transfer between warehouses is neither in nor out.
    expect(table(v)).toEqual({
      BOLT: ['30.000000', '360.0000', '0.000000', '0.0000', '7.000000', '84.0000', '23.000000', '276.0000', '12.0000'],
      NUT: ['0.000000', '0.0000', '4.000000', '20.0000', '0.000000', '0.0000', '4.000000', '20.0000', '5.0000'],
    });
    expect(v.accounts.map((a) => [a.code, a.openingValue, a.inValue, a.outValue, a.closingValue])).toEqual([
      ['1300', '360.0000', '0.0000', '84.0000', '276.0000'],
      ['1310', '0.0000', '20.0000', '0.0000', '20.0000'],
    ]);
    expect(v.totals).toEqual({ openingValue: '360.0000', inValue: '20.0000', outValue: '84.0000', closingValue: '296.0000' });
  });

  it('closes each account at the stock value the inventory reconciliation counts', async () => {
    for (const toDate of ['2026-12-04', '2026-12-12', '2026-12-31']) {
      const [v, rec] = [await valuation('2026-12-01', toDate), (await call(app, 'GET', `/entities/${T.entityId}/inventory-reconciliation?asOfDate=${toDate}`, { token })).body];
      expect(v.totals.closingValue).toBe(rec.stockValue);
      for (const a of rec.accounts as Array<{ code: string; stockValue: string }>) {
        expect(v.accounts.find((x) => x.code === a.code)?.closingValue ?? '0.0000').toBe(a.stockValue);
      }
    }
  });

  it('leaves out items nothing happened to before the window ended', async () => {
    const early = await valuation('2026-11-01', '2026-11-30');
    expect(early.accounts).toEqual([]);
    expect(early.totals.closingValue).toBe('0.0000');
    expect(Object.keys(table(await valuation('2026-12-01', '2026-12-04')))).toEqual(['BOLT']);
  });

  it('refuses reversed dates and readers without inventory access', async () => {
    const reversed = await call(app, 'GET', `/entities/${T.entityId}/stock-valuation?fromDate=2026-12-31&toDate=2026-12-01`, { token });
    expect(reversed.status).toBe(400);
    expect(reversed.body.code).toBe('dates_reversed');
    expect((await call(app, 'GET', `/entities/${T.entityId}/stock-valuation?fromDate=2026-12-01&toDate=2026-12-31`, { token: clerkToken })).status).toBe(403);
  });
});
