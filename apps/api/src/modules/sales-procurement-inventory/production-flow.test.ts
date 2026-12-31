import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { TestData, call, integrationEnabled, login, startApp, type TestTenant } from '../../test/fixtures.js';

/**
 * Raw materials bought into stock, made into a finished good on a production
 * order (materials to work in progress, the finished goods in at actual cost),
 * and the finished good sold at that cost (migration 20261220170000).
 */
describe.skipIf(!integrationEnabled)('manufacturing: raw materials to finished goods to sale', () => {
  let app: FastifyInstance;
  let data: TestData;
  let T: TestTenant;
  const token: Record<string, string> = {};
  const email: Record<string, string> = {};
  const acc: Record<string, string> = {};
  const item: Record<string, string> = {};
  let main: string;
  let store: string;
  let bomId: string;
  let orderId: string;

  const path = (rest: string) => `/entities/${T.entityId}/${rest}`;
  const journalLines = async (journalId: string) => (await data.owner.query(
    `SELECT a.code, l.debit_func::text AS debit, l.credit_func::text AS credit, h.source
     FROM journal_line l JOIN account a ON a.id = l.account_id JOIN journal_header h ON h.id = l.journal_id WHERE l.journal_id = $1 ORDER BY l.line_number`,
    [journalId]
  )).rows;
  const stock = async (warehouseId: string, itemId: string) => (await data.owner.query(
    'SELECT on_hand_quantity::text AS quantity, stock_value::text AS value FROM inventory_stock WHERE warehouse_id = $1 AND item_id = $2', [warehouseId, itemId]
  )).rows[0];
  const act = (what: string, body: Record<string, unknown>, as = token.operator!) =>
    call(app, 'POST', path(`production-orders/${orderId}/${what}`), { token: as, body: { idempotencyKey: randomUUID(), ...body } });

  beforeAll(async () => {
    app = await startApp();
    data = new TestData();
    T = await data.tenant('manufacturing');
    for (const [key, role] of [['admin', 'tenant_admin'], ['production', 'production_manager'], ['operator', 'warehouse_operator'], ['chief', 'chief_accountant'], ['auditor', 'auditor']] as const) {
      email[key] = (await data.user(`mfg-${key}`, { tenant: T, role })).email;
      token[key] = (await login(app, email[key]!)).accessToken;
    }
    const coa = (await data.owner.query(`INSERT INTO chart_of_accounts (legal_entity_id, name) VALUES ($1, 'Manufacturing') RETURNING id`, [T.entityId])).rows[0].id;
    for (const [key, code, type, normal] of [
      ['materials', '1310', 'ASSET', 'DEBIT'], ['finished', '1320', 'ASSET', 'DEBIT'], ['wip', '1350', 'ASSET', 'DEBIT'],
      ['grni', '2150', 'LIABILITY', 'CREDIT'], ['cogs', '5000', 'EXPENSE', 'DEBIT'], ['adjustment', '5900', 'EXPENSE', 'DEBIT'],
      ['conversion', '5800', 'EXPENSE', 'DEBIT'],
    ] as const) {
      acc[key] = (await data.owner.query(
        `INSERT INTO account (chart_of_accounts_id, code, name_en, name_ar, account_type, normal_balance, active_from)
         VALUES ($1, $2, $2, $2, $3, $4, '2026-01-01') RETURNING id`, [coa, code, type, normal]
      )).rows[0].id;
    }
    const admin = token.admin!;
    expect((await call(app, 'PUT', path('inventory-accounts'), { token: admin, body: { grniAccountId: acc.grni, adjustmentAccountId: acc.adjustment } })).status).toBe(200);
    main = (await call(app, 'POST', path('warehouses'), { token: admin, body: { code: 'RM', name: 'Raw materials' } })).body.id;
    store = (await call(app, 'POST', path('warehouses'), { token: admin, body: { code: 'FG', name: 'Finished goods' } })).body.id;
    for (const [key, code, role, inventory] of [['flour', 'FLOUR', 'RAW_MATERIAL', 'materials'], ['sugar', 'SUGAR', 'RAW_MATERIAL', 'materials'], ['cake', 'CAKE', 'FINISHED_GOOD', 'finished']] as const) {
      const res = await call(app, 'POST', path('items'), {
        token: admin, body: { code, name: code, baseUomCode: 'EA', productionRole: role, inventoryAccountId: acc[inventory], cogsAccountId: acc.cogs },
      });
      expect(res.status).toBe(201);
      expect(res.body.production_role).toBe(role);
      item[key] = res.body.id;
    }
    for (const [key, quantity, unitCost] of [['flour', '100', '2'], ['sugar', '50', '4']] as const) {
      expect((await call(app, 'POST', path('inventory-movements'), {
        token: admin,
        body: { movementNumber: `R-${key}`, idempotencyKey: randomUUID(), movementType: 'RECEIPT', movementDate: '2026-12-01', warehouseId: main, itemId: item[key], quantity, unitCost },
      })).status).toBe(201);
    }
  });

  afterAll(async () => {
    await data?.cleanup();
    await app?.close();
  });

  it('keeps work in progress on an account of its own, set by those allowed', async () => {
    const put = (body: Record<string, unknown>, as = token.chief!) => call(app, 'PUT', path('manufacturing-accounts'), { token: as, body });
    expect((await put({ wipAccountId: acc.wip }, token.production)).status).toBe(403);
    expect((await put({ wipAccountId: acc.materials })).body.code).toBe('wip_account_is_inventory');
    expect((await put({ wipAccountId: acc.cogs })).body.code).toBe('setup_account_type');
    expect((await put({ wipAccountId: acc.wip, conversionAccountId: acc.finished })).body.code).toBe('setup_account_type');
    const set = await put({ wipAccountId: acc.wip, conversionAccountId: acc.conversion });
    expect(set.status).toBe(200);
    expect((await call(app, 'GET', path('manufacturing-accounts'), { token: token.auditor! })).body).toMatchObject({ wipAccountId: acc.wip, conversionAccountId: acc.conversion });
  });

  it('defines a bill of materials for a finished good', async () => {
    const add = (body: Record<string, unknown>, as = token.production!) => call(app, 'POST', path('boms'), {
      token: as, body: { code: 'CAKE-STD', name: 'Cake', finishedItemId: item.cake, outputQuantity: '10', lines: [{ itemId: item.flour, quantity: '20' }, { itemId: item.sugar, quantity: '5' }], ...body },
    });
    expect((await add({}, token.auditor)).status).toBe(403);
    expect((await add({}, token.operator)).status).toBe(403);
    expect((await add({ finishedItemId: item.flour })).body.code).toBe('bom_item_not_finished_good');
    expect((await add({ lines: [{ itemId: item.cake, quantity: '1' }] })).body.code).toBe('bom_component_is_output');
    expect((await add({ lines: [{ itemId: item.flour, quantity: '1' }, { itemId: item.flour, quantity: '2' }] })).body.code).toBe('bom_component_twice');
    const made = await add({});
    expect(made.status).toBe(201);
    expect(made.body.lines.map((l: { item_code: string; quantity: string }) => [l.item_code, l.quantity])).toEqual([['FLOUR', '20.000000'], ['SUGAR', '5.000000']]);
    bomId = made.body.id;
    expect((await add({})).body.code).toBe('bom_code_used');
    expect((await call(app, 'GET', path('boms'), { token: token.auditor! })).body.boms).toEqual([expect.objectContaining({ code: 'CAKE-STD', line_count: 2 })]);
  });

  it('plans an order from the bill and releases it', async () => {
    const order = await call(app, 'POST', path('production-orders'), {
      token: token.production!,
      body: { orderNumber: 'PO-1', bomId, quantity: '30', plannedDate: '2026-12-05', materialsWarehouseId: main, outputWarehouseId: store, idempotencyKey: randomUUID() },
    });
    expect(order.status).toBe(201);
    orderId = order.body.id;
    expect(order.body).toMatchObject({ status: 'DRAFT', planned_quantity: '30.000000', item_code: 'CAKE' });
    expect(order.body.lines.map((l: { item_code: string; required_quantity: string }) => [l.item_code, l.required_quantity])).toEqual([['FLOUR', '60.000000'], ['SUGAR', '15.000000']]);
    // Nothing is issued before the order is released, and the warehouse cannot release it.
    expect((await act('issue', { date: '2026-12-05' })).body.code).toBe('production_order_status');
    expect((await act('release', {})).status).toBe(403);
    expect((await act('release', {}, token.production)).body.status).toBe('RELEASED');
  });

  it('issues materials to work in progress at their average, and returns what was not used', async () => {
    const issued = await act('issue', { date: '2026-12-05' });
    expect(issued.status).toBe(201);
    expect(issued.body.lines.map((l: { item_code: string; issued_quantity: string; issued_value: string }) => [l.item_code, l.issued_quantity, l.issued_value]))
      .toEqual([['FLOUR', '60.000000', '120.0000'], ['SUGAR', '15.000000', '60.0000']]);
    const journal = issued.body.movements[0].journal_number;
    expect(journal).toMatch(/^PRODUCTION-/);
    const journalId = (await data.owner.query('SELECT id FROM journal_header WHERE journal_number = $1', [journal])).rows[0].id;
    expect(await journalLines(journalId)).toEqual([
      { code: '1350', debit: '180.0000', credit: '0.0000', source: 'PRODUCTION' },
      { code: '1310', debit: '0.0000', credit: '180.0000', source: 'PRODUCTION' },
    ]);
    expect(await stock(main, item.flour!)).toEqual({ quantity: '40.000000', value: '80.0000' });
    // Not more than is on hand.
    expect((await act('issue', { date: '2026-12-05', lines: [{ itemId: item.sugar, quantity: '36' }] })).body.code).toBe('stock_insufficient');
    expect((await act('issue', { date: '2026-12-05', lines: [{ itemId: item.cake, quantity: '1' }] })).body.code).toBe('production_item_not_on_order');

    const back = await act('return', { date: '2026-12-06', lines: [{ itemId: item.flour, quantity: '10' }] });
    expect(back.status).toBe(201);
    expect(back.body.lines[0]).toMatchObject({ issued_quantity: '50.000000', issued_value: '100.0000' });
    expect(back.body.wip_value).toBe('160.0000');
    expect((await act('return', { date: '2026-12-06', lines: [{ itemId: item.flour, quantity: '51' }] })).body.code).toBe('production_return_exceeds');
    // The same request twice does it once.
    const key = randomUUID();
    expect((await act('return', { date: '2026-12-06', lines: [{ itemId: item.flour, quantity: '1' }], idempotencyKey: key })).status).toBe(201);
    expect((await act('return', { date: '2026-12-06', lines: [{ itemId: item.flour, quantity: '1' }], idempotencyKey: key })).status).toBe(200);
    expect(await stock(main, item.flour!)).toEqual({ quantity: '51.000000', value: '102.0000' });
    // A key that only starts like that one is another request: this one is looked at, and refused.
    expect((await act('return', { date: '2026-12-06', lines: [{ itemId: item.flour, quantity: '51' }], idempotencyKey: key.slice(0, -4) })).body.code)
      .toBe('production_return_exceeds');

    const wip = await call(app, 'GET', path('manufacturing/wip?asOfDate=2026-12-06'), { token: token.auditor! });
    expect(wip.body).toMatchObject({ register: '158.0000', ledger: '158.0000', unexplained: '0.0000', orders: [expect.objectContaining({ orderNumber: 'PO-1', value: '158.0000' })] });
    expect((await act('cancel', { reason: 'x' }, token.production)).body.code).toBe('production_order_has_wip');
  });

  it('keeps the work in progress account while an order holds materials on it', async () => {
    const other = (await data.owner.query(
      `INSERT INTO account (chart_of_accounts_id, code, name_en, name_ar, account_type, normal_balance, active_from)
       SELECT chart_of_accounts_id, '1351', '1351', '1351', 'ASSET', 'DEBIT', '2026-01-01' FROM account WHERE id = $1 RETURNING id`, [acc.wip]
    )).rows[0].id;
    const refused = await call(app, 'PUT', path('manufacturing-accounts'), { token: token.chief!, body: { wipAccountId: other } });
    expect([refused.status, refused.body.code]).toEqual([409, 'wip_account_in_use']);
    // The same account again, with another conversion account, is no change to it.
    expect((await call(app, 'PUT', path('manufacturing-accounts'), { token: token.chief!, body: { wipAccountId: acc.wip, conversionAccountId: acc.conversion } })).status).toBe(200);
  });

  it('completes the order at actual cost and leaves nothing in work in progress', async () => {
    expect((await act('complete', { date: '2026-12-04', producedQuantity: '25' })).body.code).toBe('production_complete_before_issue');
    const done = await act('complete', { date: '2026-12-07', producedQuantity: '25', conversionCost: '42' });
    expect(done.status).toBe(201);
    // Materials 98 (flour 49 x 2) + 60 (sugar) = 158, plus 42 conversion: 200 for 25 cakes, 8 each.
    expect(done.body).toMatchObject({ status: 'COMPLETED', material_cost: '158.0000', conversion_cost: '42.0000', finished_value: '200.0000', wip_value: '0.0000' });
    // The people are named (by email when they have no profile name), for the printed order.
    expect(done.body).toMatchObject({ created_by_name: email.production, released_by_name: email.production, completed_by_name: email.operator, released_at: expect.any(String) });
    const journalId = done.body.completion_journal_id;
    expect(await journalLines(journalId)).toEqual([
      { code: '1320', debit: '200.0000', credit: '0.0000', source: 'PRODUCTION' },
      { code: '1350', debit: '0.0000', credit: '158.0000', source: 'PRODUCTION' },
      { code: '5800', debit: '0.0000', credit: '42.0000', source: 'PRODUCTION' },
    ]);
    expect(await stock(store, item.cake!)).toEqual({ quantity: '25.000000', value: '200.0000' });
    expect((await act('complete', { date: '2026-12-07', producedQuantity: '1' })).body.code).toBe('production_order_status');
    const wip = await call(app, 'GET', path('manufacturing/wip?asOfDate=2026-12-31'), { token: token.chief! });
    expect(wip.body).toMatchObject({ register: '0.0000', ledger: '0.0000', unexplained: '0.0000', orders: [] });
  });

  it('sells the finished good at what it cost to make, and stock still agrees with the ledger', async () => {
    const sold = await call(app, 'POST', path('inventory-movements'), {
      token: token.admin!,
      body: { movementNumber: 'S-1', idempotencyKey: randomUUID(), movementType: 'ISSUE', referenceType: 'internal_use', movementDate: '2026-12-08', warehouseId: store, itemId: item.cake, quantity: '5' },
    });
    expect(sold.status).toBe(201);
    expect(await journalLines(sold.body.journal_id)).toEqual([
      { code: '5000', debit: '40.0000', credit: '0.0000', source: 'INVENTORY' },
      { code: '1320', debit: '0.0000', credit: '40.0000', source: 'INVENTORY' },
    ]);
    const rec = await call(app, 'GET', path('inventory-reconciliation?asOfDate=2026-12-31'), { token: token.admin! });
    expect(rec.body).toMatchObject({ unexplained: '0.0000', otherEntriesTotal: '0.0000' });
    // Raw materials 102 + 140 sugar left (35 x 4) = 242; cakes 20 x 8 = 160.
    expect(rec.body.stockValue).toBe('402.0000');
  });

  it('lists work in progress among the subledgers the period close checks', async () => {
    const checklist = await call(app, 'GET', `/periods/${T.periodId}/checklist`, { token: token.admin! });
    expect(checklist.status).toBe(200);
    const subledgers = checklist.body.steps[0].subledgers as Array<{ key: string; agrees: boolean; subledger: string }>;
    expect(subledgers.map((x) => x.key)).toContain('wip');
    expect(subledgers.find((x) => x.key === 'wip')).toMatchObject({ subledger: '0.0000', agrees: true });
  });

  it('cancels an order that holds nothing', async () => {
    const plan = (orderNumber: string) => call(app, 'POST', path('production-orders'), {
      token: token.production!,
      body: { orderNumber, bomId, quantity: '10', plannedDate: '2026-12-09', materialsWarehouseId: main, outputWarehouseId: store, idempotencyKey: randomUUID() },
    });
    await call(app, 'DELETE', `/entities/${T.entityId}/document-series/PRODUCTION_ORDER`, { token: token.admin! });
    expect((await plan('')).body.code).toBe('production_order_number_needed');
    // A series cannot start on PO-1, already used.
    expect((await call(app, 'PUT', path('document-series/PRODUCTION_ORDER'), { token: token.admin!, body: { prefix: 'PO-', nextNumber: 2, digits: 1 } })).status).toBe(200);
    const order = await plan('');
    expect(order.body.order_number).toBe('PO-2');
    const cancelled = await call(app, 'POST', path(`production-orders/${order.body.id}/cancel`), { token: token.production!, body: { reason: 'Not needed' } });
    expect(cancelled.body).toMatchObject({ status: 'CANCELLED', cancelled_reason: 'Not needed' });
    expect((await call(app, 'GET', path('production-orders'), { token: token.auditor! })).body.orders.map((o: { order_number: string; status: string }) => [o.order_number, o.status]))
      .toEqual([['PO-2', 'CANCELLED'], ['PO-1', 'COMPLETED']]);
  });

  it('keeps a completed production order fixed in the database', async () => {
    const order = (await data.owner.query('SELECT id FROM production_order WHERE legal_entity_id = $1 AND completion_journal_id IS NOT NULL LIMIT 1', [T.entityId])).rows[0];
    expect(order).toBeDefined();
    const refused = /^Production order .+ is posted: it cannot be changed$/;
    await expect(data.owner.query('UPDATE production_order SET finished_value = finished_value + 1 WHERE id = $1', [order.id])).rejects.toThrow(refused);
    await expect(data.owner.query('DELETE FROM production_order WHERE id = $1', [order.id])).rejects.toThrow(refused);
    expect((await data.owner.query('UPDATE production_order SET updated_at = now() WHERE id = $1', [order.id])).rowCount).toBe(1);
  });
});
