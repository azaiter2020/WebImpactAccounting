import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { TestData, call, integrationEnabled, login, startApp, type TestTenant } from '../../test/fixtures.js';
import { runCard, type StockCard } from './stock-card.js';

describe('runCard', () => {
  const row = (q: string, v: string | null) => ({
    id: randomUUID(), movement_date: '2026-12-01', movement_number: 'M', movement_type: 'X',
    from_warehouse: null, to_warehouse: null, order_number: null, journal_number: null, unit_cost: null, q, v,
  });

  it('carries the balance from the opening through each movement', () => {
    const card = runCard({ quantity: '3', value: '30' }, [row('2', '26'), row('-4', '-44'), row('0', '0')], true);
    expect(card.lines.map((l) => [l.quantityIn, l.quantityOut, l.valueChange, l.balanceQuantity, l.balanceValue])).toEqual([
      ['2.000000', '0.000000', '26.0000', '5.000000', '56.0000'],
      ['0.000000', '4.000000', '-44.0000', '1.000000', '12.0000'],
      ['0.000000', '0.000000', '0.0000', '1.000000', '12.0000'],
    ]);
    expect(card.totals).toEqual({ quantityIn: '2.000000', quantityOut: '4.000000', valueIn: '26.0000', valueOut: '44.0000' });
    expect(card.closing).toEqual({ quantity: '1.000000', value: '12.0000', averageCost: '12.0000' });
  });

  it('gives no values when it counts quantities only, and no average for nothing left', () => {
    const card = runCard({ quantity: '1', value: '0' }, [row('-1', '0')], false);
    expect(card.opening).toEqual({ quantity: '1.000000', value: null });
    expect(card.lines[0]).toMatchObject({ valueChange: null, balanceValue: null, balanceQuantity: '0.000000' });
    expect(card.closing).toEqual({ quantity: '0.000000', value: null, averageCost: null });
  });
});

/**
 * Books (December 2026), as in the stock valuation test: bolts received 10 @ 10
 * on the 1st and 20 @ 13 on the 2nd (30 at 12), 5 issued on the 10th, 5 moved
 * to the branch on the 12th, 2 written off on the 15th.
 */
describe.skipIf(!integrationEnabled)('stock card', () => {
  let app: FastifyInstance;
  let data: TestData;
  let T: TestTenant;
  let token: string;
  let clerkToken: string;
  const acc: Record<string, string> = {};
  const wh: Record<string, string> = {};
  let bolt = '';

  const move = async (body: Record<string, unknown>) => {
    const res = await call(app, 'POST', `/entities/${T.entityId}/inventory-movements`, {
      token, body: { movementNumber: `SC-${randomUUID().slice(0, 8)}`, idempotencyKey: randomUUID(), warehouseId: wh.MAIN, itemId: bolt, ...(body['movementType'] === 'ISSUE' ? { referenceType: 'internal_use' } : {}), ...body },
    });
    expect(res.status).toBe(201);
  };
  const card = async (query: string, as = token) => call(app, 'GET', `/entities/${T.entityId}/items/${bolt}/stock-card?${query}`, { token: as });

  beforeAll(async () => {
    app = await startApp();
    data = new TestData();
    T = await data.tenant('stock-card');
    token = (await login(app, (await data.user('carder', { tenant: T, role: 'tenant_admin' })).email)).accessToken;
    clerkToken = (await login(app, (await data.user('carder-clerk', { tenant: T, role: 'cashier' })).email)).accessToken;
    const coa = (await data.owner.query(`INSERT INTO chart_of_accounts (legal_entity_id, name) VALUES ($1, 'Card') RETURNING id`, [T.entityId])).rows[0].id;
    for (const [key, code, type, normal] of [
      ['stock', '1300', 'ASSET', 'DEBIT'], ['grni', '2150', 'LIABILITY', 'CREDIT'], ['cogs', '5000', 'EXPENSE', 'DEBIT'], ['adjustment', '5900', 'EXPENSE', 'DEBIT'],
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
    const res = await call(app, 'POST', `/entities/${T.entityId}/items`, {
      token, body: { code: 'BOLT', name: 'Bolt', baseUomCode: 'EA', inventoryAccountId: acc.stock, cogsAccountId: acc.cogs },
    });
    expect(res.status).toBe(201);
    bolt = res.body.id;
    await move({ movementType: 'RECEIPT', movementDate: '2026-12-01', quantity: 10, unitCost: 10, movementNumber: 'R1' });
    await move({ movementType: 'RECEIPT', movementDate: '2026-12-02', quantity: 20, unitCost: 13, movementNumber: 'R2' });
    await move({ movementType: 'ISSUE', movementDate: '2026-12-10', quantity: 5, movementNumber: 'I1' });
    await move({ movementType: 'TRANSFER', movementDate: '2026-12-12', quantity: 5, toWarehouseId: wh.BRANCH, movementNumber: 'T1' });
    await move({ movementType: 'ADJUSTMENT', movementDate: '2026-12-15', direction: 'DECREASE', quantity: 2, movementNumber: 'A1' });
  });

  afterAll(async () => {
    await data?.cleanup();
    await app?.close();
  });

  it('follows the company stock from the opening, valuing each movement; a transfer changes nothing', async () => {
    const res = await card('fromDate=2026-12-05&toDate=2026-12-31');
    expect(res.status).toBe(200);
    const c = res.body as StockCard;
    expect(c).toMatchObject({ item: { code: 'BOLT', name: 'Bolt', unit: 'EA' }, warehouse: null, currency: 'USD', opening: { quantity: '30.000000', value: '360.0000' } });
    expect(c.lines.map((l) => [l.number, l.type, l.quantityIn, l.quantityOut, l.valueChange, l.balanceQuantity, l.balanceValue])).toEqual([
      ['I1', 'ISSUE', '0.000000', '5.000000', '-60.0000', '25.000000', '300.0000'],
      ['T1', 'TRANSFER', '0.000000', '0.000000', '0.0000', '25.000000', '300.0000'],
      ['A1', 'ADJUSTMENT', '0.000000', '2.000000', '-24.0000', '23.000000', '276.0000'],
    ]);
    expect(c.lines[1]).toMatchObject({ fromWarehouse: 'MAIN', toWarehouse: 'BRANCH' });
    expect(c.lines[0]!.journalNumber).toBeTruthy();
    expect(c.totals).toEqual({ quantityIn: '0.000000', quantityOut: '7.000000', valueIn: '0.0000', valueOut: '84.0000' });
    expect(c.closing).toEqual({ quantity: '23.000000', value: '276.0000', averageCost: '12.0000' });
    // The card closes at the stock valuation's figure.
    const v = (await call(app, 'GET', `/entities/${T.entityId}/stock-valuation?fromDate=2026-12-05&toDate=2026-12-31`, { token })).body;
    expect(v.totals.closingValue).toBe(c.closing.value);
  });

  it('counts one warehouse in quantities: a transfer goes out of one and into the other', async () => {
    const main = (await card(`fromDate=2026-12-01&toDate=2026-12-31&warehouseId=${wh.MAIN}`)).body as StockCard;
    expect(main.warehouse).toMatchObject({ code: 'MAIN' });
    expect(main.opening).toEqual({ quantity: '0.000000', value: null });
    expect(main.lines.map((l) => [l.number, l.quantityIn, l.quantityOut, l.balanceQuantity, l.balanceValue])).toEqual([
      ['R1', '10.000000', '0.000000', '10.000000', null],
      ['R2', '20.000000', '0.000000', '30.000000', null],
      ['I1', '0.000000', '5.000000', '25.000000', null],
      ['T1', '0.000000', '5.000000', '20.000000', null],
      ['A1', '0.000000', '2.000000', '18.000000', null],
    ]);
    expect(main.closing).toEqual({ quantity: '18.000000', value: null, averageCost: null });
    const branch = (await card(`fromDate=2026-12-13&toDate=2026-12-31&warehouseId=${wh.BRANCH}`)).body as StockCard;
    expect(branch.opening.quantity).toBe('5.000000');
    expect(branch.lines).toEqual([]);
    expect(branch.closing.quantity).toBe('5.000000');
    // What the warehouses hold now.
    const stock = (await call(app, 'GET', `/entities/${T.entityId}/inventory-stock`, { token })).body.stock as Array<{ warehouse_code: string; quantity: string }>;
    expect(Object.fromEntries(stock.map((s) => [s.warehouse_code, s.quantity]))).toEqual({ MAIN: '18.000000', BRANCH: '5.000000' });
  });

  it('refuses reversed dates, things of another company and readers without inventory access', async () => {
    expect((await card('fromDate=2026-12-31&toDate=2026-12-01')).body.code).toBe('dates_reversed');
    const other = await call(app, 'GET', `/entities/${T.entityId}/items/${randomUUID()}/stock-card?fromDate=2026-12-01&toDate=2026-12-31`, { token });
    expect([other.status, other.body.code]).toEqual([404, 'item_not_found']);
    const noWarehouse = await card(`fromDate=2026-12-01&toDate=2026-12-31&warehouseId=${randomUUID()}`);
    expect([noWarehouse.status, noWarehouse.body.code]).toEqual([404, 'warehouse_not_found']);
    expect((await card('fromDate=2026-12-01&toDate=2026-12-31', clerkToken)).status).toBe(403);
  });
});
