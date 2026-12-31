import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { TestData, call, integrationEnabled, login, startApp, type TestTenant } from '../../test/fixtures.js';

describe.skipIf(!integrationEnabled)('stock counts', () => {
  let app: FastifyInstance;
  let data: TestData;
  let T: TestTenant;
  let admin: string;
  let storeman: string;
  let chief: string;
  let main: string;
  const acc: Record<string, string> = {};
  const item: Record<string, string> = {};

  const sheet = (body: object, token = storeman) => call(app, 'POST', `/entities/${T.entityId}/stock-counts`, {
    token, body: { countNumber: `SC-${randomUUID().slice(0, 6)}`, warehouseId: main, countDate: '2026-12-05', idempotencyKey: randomUUID(), ...body },
  });
  const counts = (id: string, lines: object[], token = storeman) => call(app, 'PUT', `/entities/${T.entityId}/stock-counts/${id}/lines`, { token, body: { lines } });
  const post = (id: string, token = chief) => call(app, 'POST', `/entities/${T.entityId}/stock-counts/${id}/post`, { token });
  const stock = async (code: string) => (await data.owner.query(
    `SELECT on_hand_quantity::text AS quantity, stock_value::text AS value FROM inventory_stock WHERE warehouse_id = $1 AND item_id = $2`, [main, item[code]])).rows[0];

  beforeAll(async () => {
    app = await startApp();
    data = new TestData();
    T = await data.tenant('stock-count');
    admin = (await login(app, (await data.user('sc-admin', { tenant: T, role: 'tenant_admin' })).email)).accessToken;
    storeman = (await login(app, (await data.user('sc-store', { tenant: T, role: 'warehouse_operator' })).email)).accessToken;
    chief = (await login(app, (await data.user('sc-chief', { tenant: T, role: 'chief_accountant' })).email)).accessToken;
    const coa = (await data.owner.query(`INSERT INTO chart_of_accounts (legal_entity_id, name) VALUES ($1, 'Count test') RETURNING id`, [T.entityId])).rows[0].id;
    for (const [key, code, type, normal] of [
      ['inventory', '1300', 'ASSET', 'DEBIT'], ['grni', '2150', 'LIABILITY', 'CREDIT'], ['cogs', '5000', 'EXPENSE', 'DEBIT'], ['adjustment', '5900', 'EXPENSE', 'DEBIT'],
    ] as const) {
      acc[key] = (await data.owner.query(
        `INSERT INTO account (chart_of_accounts_id, code, name_en, name_ar, account_type, normal_balance, active_from)
         VALUES ($1, $2, $2, $2, $3, $4, '2026-01-01') RETURNING id`, [coa, code, type, normal])).rows[0].id;
    }
    expect((await call(app, 'PUT', `/entities/${T.entityId}/inventory-accounts`, { token: admin, body: { grniAccountId: acc.grni, adjustmentAccountId: acc.adjustment } })).status).toBe(200);
    main = (await call(app, 'POST', `/entities/${T.entityId}/warehouses`, { token: admin, body: { code: 'MAIN', name: 'Main' } })).body.id;
    for (const code of ['PIPE', 'VALVE', 'GASKET', 'SEAL']) {
      const res = await call(app, 'POST', `/entities/${T.entityId}/items`, {
        token: admin, body: { code, name: code, baseUomCode: 'EA', inventoryAccountId: acc.inventory, cogsAccountId: acc.cogs } });
      expect(res.status).toBe(201);
      item[code] = res.body.id;
    }
    for (const [code, quantity, unitCost] of [['PIPE', 10, 5], ['VALVE', 4, 20]] as const) {
      const res = await call(app, 'POST', `/entities/${T.entityId}/inventory-movements`, {
        token: admin, body: { movementNumber: `R-${code}`, movementDate: '2026-12-01', movementType: 'RECEIPT', warehouseId: main, itemId: item[code], quantity, unitCost, idempotencyKey: randomUUID() } });
      expect(res.status).toBe(201);
    }
  });

  afterAll(async () => {
    await data?.cleanup();
    await app?.close();
  });

  it('counts a warehouse: lists what is there, takes the counts, and someone else posts the differences', async () => {
    expect((await sheet({}, chief)).status).toBe(403);
    const made = await sheet({ countNumber: 'SC-1' });
    expect(made.status).toBe(201);
    expect(made.body.lines.map((l: { itemCode: string; expected: string }) => [l.itemCode, l.expected])).toEqual([['PIPE', '10.000000'], ['VALVE', '4.000000']]);
    expect((await sheet({ countNumber: 'SC-1' })).body.code).toBe('stock_count_number_taken');
    const id = made.body.id as string;

    expect((await post(id)).body).toMatchObject({ code: 'stock_count_uncounted', details: { count: 2, item: 'PIPE' } });
    const counted = await counts(id, [
      { itemId: item.PIPE, countedQuantity: '8' }, { itemId: item.VALVE, countedQuantity: '4' },
      { itemId: item.GASKET, countedQuantity: '3', unitCost: '2' },
    ]);
    expect(counted.status).toBe(200);
    expect(counted.body.lines.map((l: Record<string, unknown>) => [l.itemCode, l.counted, l.difference, l.differenceValue])).toEqual([
      ['PIPE', '8.000000', '-2.000000', '-10.0000'], ['VALVE', '4.000000', '0.000000', '0.0000'], ['GASKET', '3.000000', '3.000000', '6.0000'],
    ]);

    const inbox = async (token: string) => ((await call(app, 'GET', `/entities/${T.entityId}/approvals/waiting`, { token })).body.items ?? [])
      .filter((i: { id: string }) => i.id === id);
    // Every line counted: waiting for those who may post it (neither made nor counted it).
    expect(await inbox(chief)).toMatchObject([{ kind: 'stock_count', reference: 'SC-1' }]);
    expect(await inbox(admin)).toMatchObject([{ kind: 'stock_count' }]);
    expect((await post(id, storeman)).status).toBe(403);
    const posted = await post(id);
    expect(posted.status, JSON.stringify(posted.body)).toBe(200);
    expect(posted.body).toMatchObject({ status: 'POSTED', postedBy: expect.any(String) });
    expect(posted.body.lines.map((l: Record<string, unknown>) => [l.movementNumber, l.difference, l.differenceValue]))
      .toEqual([['SC-1-1', '-2.000000', '-10.0000'], ['SC-1-2', '0.000000', '0.0000'], ['SC-1-3', '3.000000', '6.0000']]);
    expect(await stock('PIPE')).toEqual({ quantity: '8.000000', value: '40.0000' });
    expect(await stock('GASKET')).toEqual({ quantity: '3.000000', value: '6.0000' });
    const movements = (await data.owner.query(
      `SELECT m.movement_number, a.code, l.debit_func::text AS debit, l.credit_func::text AS credit
       FROM inventory_movement m JOIN journal_line l ON l.journal_id = m.journal_id JOIN account a ON a.id = l.account_id
       WHERE m.movement_number LIKE 'SC-1-%' ORDER BY m.movement_number, l.line_number`)).rows;
    expect(movements).toEqual([
      { movement_number: 'SC-1-1', code: '5900', debit: '10.0000', credit: '0.0000' }, { movement_number: 'SC-1-1', code: '1300', debit: '0.0000', credit: '10.0000' },
      { movement_number: 'SC-1-3', code: '1300', debit: '6.0000', credit: '0.0000' }, { movement_number: 'SC-1-3', code: '5900', debit: '0.0000', credit: '6.0000' },
    ]);
    expect((await data.owner.query(`SELECT count(*)::int AS n FROM inventory_movement WHERE movement_number = 'SC-1-2' AND movement_type = 'COUNT'`)).rows[0].n).toBe(1);

    expect((await post(id)).body.code).toBe('stock_count_not_draft');
    expect((await counts(id, [{ itemId: item.PIPE, countedQuantity: '1' }])).body.code).toBe('stock_count_not_draft');
    const list = await call(app, 'GET', `/entities/${T.entityId}/stock-counts`, { token: chief });
    expect(list.body.counts[0]).toMatchObject({ countNumber: 'SC-1', status: 'POSTED', lines: 3, countedLines: 3 });
    const reconciled = await call(app, 'GET', `/entities/${T.entityId}/inventory-reconciliation?asOfDate=2026-12-31`, { token: admin });
    expect(reconciled.body).toMatchObject({ unexplained: '0.0000' });
  });

  it('is not posted by whoever made or counted it, and can be cancelled while a draft', async () => {
    const made = await sheet({ countNumber: 'SC-2', countDate: '2026-12-06' }, admin);
    await counts(made.body.id, made.body.lines.map((l: { itemId: string; expected: string }) => ({ itemId: l.itemId, countedQuantity: l.expected })), admin);
    expect((await post(made.body.id, admin)).body.code).toBe('sod_own_stock_count');
    // Not in the inbox of whoever made and counted it; in the chief's.
    const waiting = async (token: string) => ((await call(app, 'GET', `/entities/${T.entityId}/approvals/waiting`, { token })).body.items ?? [])
      .filter((i: { id: string }) => i.id === made.body.id);
    expect(await waiting(admin)).toEqual([]);
    expect(await waiting(chief)).toHaveLength(1);
    const cancelled = await call(app, 'POST', `/entities/${T.entityId}/stock-counts/${made.body.id}/cancel`, { token: storeman });
    expect(cancelled.body.status).toBe('CANCELLED');
  });

  it('is not posted by anyone who counted it, even when someone else counted last', async () => {
    const made = await sheet({ countNumber: 'SC-LAST', countDate: '2026-12-06' });
    const same = made.body.lines.map((l: { itemId: string; expected: string }) => ({ itemId: l.itemId, countedQuantity: l.expected }));
    expect((await counts(made.body.id, same, admin)).status).toBe(200);
    expect((await counts(made.body.id, same.slice(0, 1), storeman)).status).toBe(200);
    expect((await post(made.body.id, admin)).body.code).toBe('sod_own_stock_count');
    const waiting = async (token: string) => ((await call(app, 'GET', `/entities/${T.entityId}/approvals/waiting`, { token })).body.items ?? [])
      .filter((i: { id: string }) => i.id === made.body.id);
    expect(await waiting(admin)).toEqual([]);
    expect(await waiting(chief)).toHaveLength(1);
    await call(app, 'POST', `/entities/${T.entityId}/stock-counts/${made.body.id}/cancel`, { token: storeman });
  });

  it('posts all lines or none: one that cannot be posted names its line and changes nothing', async () => {
    const made = await sheet({ countNumber: 'SC-3', countDate: '2026-12-07', includeZero: true });
    expect(made.body.lines.map((l: { itemCode: string }) => l.itemCode)).toEqual(['GASKET', 'PIPE', 'SEAL', 'VALVE']);
    await counts(made.body.id, [
      { itemId: item.GASKET, countedQuantity: '3' }, { itemId: item.PIPE, countedQuantity: '7' },
      { itemId: item.SEAL, countedQuantity: '1' }, { itemId: item.VALVE, countedQuantity: '4' },
    ]);
    const refused = await post(made.body.id);
    expect(refused.status).toBe(400);
    expect(refused.body).toMatchObject({ code: 'no_average_cost', countLine: { line: 3, item: 'SEAL' } });
    expect(await stock('PIPE')).toEqual({ quantity: '8.000000', value: '40.0000' });
    expect((await call(app, 'GET', `/entities/${T.entityId}/stock-counts/${made.body.id}`, { token: chief })).body.status).toBe('DRAFT');
    // With a cost for what was found where there was none, it posts.
    await counts(made.body.id, [{ itemId: item.SEAL, countedQuantity: '1', unitCost: '9' }]);
    expect((await post(made.body.id)).body.status).toBe('POSTED');
    expect(await stock('PIPE')).toEqual({ quantity: '7.000000', value: '35.0000' });
  });

  it('numbers a sheet saved without a number from the company\'s stock count series', async () => {
    await call(app, 'DELETE', `/entities/${T.entityId}/document-series/STOCK_COUNT`, { token: admin });
    expect((await sheet({ countNumber: '' })).body.code).toBe('stock_count_number_needed');
    expect((await call(app, 'PUT', `/entities/${T.entityId}/document-series/STOCK_COUNT`, { token: admin, body: { prefix: 'SC-', nextNumber: 1, digits: 4 } })).status).toBe(200);
    const made = await sheet({ countNumber: '' });
    expect(made.status, JSON.stringify(made.body)).toBe(201);
    expect(made.body.countNumber).toBe('SC-0001');
    await call(app, 'POST', `/entities/${T.entityId}/stock-counts/${made.body.id}/cancel`, { token: storeman });
  });
});
