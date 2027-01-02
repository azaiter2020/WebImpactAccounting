import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { TestData, call, integrationEnabled, login, startApp, type TestTenant } from '../../test/fixtures.js';

/**
 * Stock sold and bought straight on an invoice: a line naming a stock item and a warehouse moves the goods when the
 * invoice is posted. Finished goods, raw materials and services can share an invoice; only the goods move.
 */
describe.skipIf(!integrationEnabled)('selling and buying stock on an invoice', () => {
  let app: FastifyInstance;
  let data: TestData;
  let T: TestTenant;
  let preparer: string;
  let approver: string;
  const acc: Record<string, string> = {};
  const item: Record<string, string> = {};
  let customerId: string;
  let supplierId: string;
  let warehouseId: string;
  let saleId: string;
  let billId: string;

  const path = (rest: string) => `/entities/${T.entityId}/${rest}`;
  const get = async (rest: string) => {
    const res = await call(app, 'GET', path(rest), { token: approver });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return res.body;
  };
  type Line = Record<string, unknown>;
  const sale = (lines: Line[], extra: Line = {}) => call(app, 'POST', path('ar-invoices'), {
    token: preparer, body: { customerId, arAccountId: acc.receivable, invoiceNumber: `INV-${randomUUID().slice(0, 8)}`, invoiceDate: '2026-12-10', dueDate: '2026-12-31', currency: 'USD', idempotencyKey: randomUUID(), lines, ...extra },
  });
  const bill = (lines: Line[], extra: Line = {}) => call(app, 'POST', path('ap-invoices'), {
    token: preparer, body: { supplierId, apAccountId: acc.payable, invoiceNumber: `BILL-${randomUUID().slice(0, 8)}`, invoiceDate: '2026-12-05', dueDate: '2026-12-31', currency: 'USD', idempotencyKey: randomUUID(), lines, ...extra },
  });
  const post = (kind: 'ar' | 'ap', id: string) => call(app, 'POST', path(`${kind}-invoices/${id}/post`), { token: approver, body: {} });
  const stockOf = async (code: string) => (await data.owner.query(
    'SELECT on_hand_quantity::text AS quantity, stock_value::text AS value FROM inventory_stock WHERE item_id = $1 AND warehouse_id = $2', [item[code], warehouseId]
  )).rows[0] as { quantity: string; value: string } | undefined;
  const journal = async (id: string) => (await data.owner.query(
    `SELECT a.code, SUM(l.debit_func)::text AS debit, SUM(l.credit_func)::text AS credit FROM journal_line l JOIN account a ON a.id = l.account_id WHERE l.journal_id = $1 GROUP BY a.code ORDER BY a.code`, [id]
  )).rows;
  const booksAgree = async () => {
    expect(await get('inventory-reconciliation?asOfDate=2026-12-31')).toMatchObject({ difference: '0.0000', otherEntriesTotal: '0.0000' });
    expect(await get('grni-reconciliation?asOfDate=2026-12-31')).toMatchObject({ unexplained: '0.0000', otherEntries: [] });
  };

  beforeAll(async () => {
    app = await startApp();
    data = new TestData();
    T = await data.tenant('invstock');
    preparer = (await login(app, (await data.user('invstock-preparer', { tenant: T, role: 'tenant_admin' })).email)).accessToken;
    approver = (await login(app, (await data.user('invstock-approver', { tenant: T, role: 'tenant_admin' })).email)).accessToken;
    const coa = (await data.owner.query(`INSERT INTO chart_of_accounts (legal_entity_id, name) VALUES ($1, 'Stock') RETURNING id`, [T.entityId])).rows[0].id;
    for (const [key, code, type, normal] of [
      ['receivable', '1100', 'ASSET', 'DEBIT'], ['finished', '1300', 'ASSET', 'DEBIT'], ['raw', '1310', 'ASSET', 'DEBIT'], ['payable', '2100', 'LIABILITY', 'CREDIT'],
      ['grni', '2150', 'LIABILITY', 'CREDIT'], ['sales', '4000', 'REVENUE', 'CREDIT'], ['services', '4100', 'REVENUE', 'CREDIT'],
      ['cogs', '5000', 'EXPENSE', 'DEBIT'], ['fees', '5100', 'EXPENSE', 'DEBIT'], ['adjustment', '5900', 'EXPENSE', 'DEBIT'], ['variance', '5950', 'EXPENSE', 'DEBIT'],
    ] as const) {
      acc[key] = (await data.owner.query(
        `INSERT INTO account (chart_of_accounts_id, code, name_en, name_ar, account_type, normal_balance, active_from) VALUES ($1, $2, $2, $2, $3, $4, '2026-01-01') RETURNING id`, [coa, code, type, normal]
      )).rows[0].id;
    }
    customerId = (await data.owner.query(`INSERT INTO customer (tenant_id, legal_entity_id, code, name, account_id) VALUES ($1, $2, 'C-1', 'Cedar Shop', $3) RETURNING id`, [T.tenantId, T.entityId, acc.receivable])).rows[0].id;
    supplierId = (await data.owner.query(`INSERT INTO supplier (tenant_id, legal_entity_id, code, name, account_id) VALUES ($1, $2, 'S-1', 'Mill', $3) RETURNING id`, [T.tenantId, T.entityId, acc.payable])).rows[0].id;
    warehouseId = (await call(app, 'POST', path('warehouses'), { token: preparer, body: { code: 'MAIN', name: 'Main' } })).body.id;
    for (const [code, body] of Object.entries({
      CAKE: { productionRole: 'FINISHED_GOOD', inventoryAccountId: acc.finished, cogsAccountId: acc.cogs, salesAccountId: acc.sales },
      FLOUR: { productionRole: 'RAW_MATERIAL', inventoryAccountId: acc.raw, cogsAccountId: acc.cogs, salesAccountId: acc.sales },
      DESIGN: { itemType: 'SERVICE', salesAccountId: acc.services },
      LOOSE: {},
    })) {
      const made = await call(app, 'POST', path('items'), { token: preparer, body: { code, name: code, baseUomCode: 'EA', ...body } });
      expect(made.status, JSON.stringify(made.body)).toBe(201);
      item[code] = made.body.id;
    }
  });

  afterAll(async () => {
    await data?.cleanup();
    await app?.close();
  });

  it('asks for the inventory accounts before anything is bought into stock', async () => {
    const line = { quantity: 1, unitPrice: 1, accountId: acc.raw, itemId: item.FLOUR, warehouseId };
    expect((await bill([line])).body.code).toBe('inventory_accounts_missing');
    expect((await call(app, 'PUT', path('inventory-accounts'), { token: preparer, body: { grniAccountId: acc.grni, adjustmentAccountId: acc.adjustment, priceVarianceAccountId: acc.variance } })).status).toBe(200);
  });

  it('refuses a warehouse on a line that has no stock to move', async () => {
    const code = async (line: Line) => { const r = await sale([{ quantity: 1, unitPrice: 1, accountId: acc.sales, warehouseId, ...line }]); expect(r.status).toBe(400); return r.body.code; };
    expect(await code({})).toBe('invoice_stock_needs_item');
    expect(await code({ itemId: item.DESIGN })).toBe('item_not_stock');
    expect(await code({ itemId: item.LOOSE })).toBe('item_no_inventory_account');
    expect(await code({ itemId: item.CAKE, warehouseId: randomUUID() })).toBe('warehouse_not_found');
    const wrong = await bill([{ quantity: 1, unitPrice: 1, accountId: acc.fees, itemId: item.FLOUR, warehouseId }]);
    expect(wrong.body).toMatchObject({ code: 'invoice_stock_account', details: { line: 1, item: 'FLOUR', account: '1310' } });
  });

  it('brings goods bought into the warehouse at exactly what the line costs, next to a service', async () => {
    const draft = await bill([
      { quantity: 3, unitPrice: '3.3333', taxAmount: '1.10', accountId: acc.raw, itemId: item.FLOUR, warehouseId },
      { quantity: 1, unitPrice: 40, accountId: acc.fees, description: 'Transport' },
      { quantity: 10, unitPrice: 6, accountId: acc.finished, itemId: item.CAKE, warehouseId },
    ], { taxAccountId: acc.fees });
    expect(draft.status, JSON.stringify(draft.body)).toBe(201);
    billId = draft.body.id;
    expect(await stockOf('FLOUR')).toBeUndefined();
    expect((await get(`ap-invoices/${billId}`)).lines[0]).toMatchObject({ warehouseId, warehouseCode: 'MAIN', accountId: acc.raw });

    const posted = await post('ap', billId);
    expect(posted.status, JSON.stringify(posted.body)).toBe(200);
    expect(await stockOf('FLOUR')).toEqual({ quantity: '3.000000', value: '9.9999' });
    expect(await stockOf('CAKE')).toEqual({ quantity: '10.000000', value: '60.0000' });
    expect(await journal(posted.body.journalId)).toEqual([
      { code: '2100', debit: '0.0000', credit: '111.0999' }, { code: '2150', debit: '69.9999', credit: '0.0000' }, { code: '5100', debit: '41.1000', credit: '0.0000' },
    ]);
    const lines = (await get(`ap-invoices/${billId}`)).lines;
    expect(lines[0].stockMovement.number).toBe(lines[0].goodsReceiptNumber);
    expect(lines[1].stockMovement).toBeUndefined();
    expect((await get('goods-receipts/unmatched')).receipts).toEqual([]);
    await booksAgree();
  });

  it('takes a finished good and a raw material out of stock when sold, and leaves a service alone', async () => {
    const draft = await sale([
      { quantity: 4, unitPrice: 15, accountId: acc.sales, itemId: item.CAKE, warehouseId },
      { quantity: 1, unitPrice: 5, accountId: acc.sales, itemId: item.FLOUR, warehouseId },
      { quantity: 1, unitPrice: 100, accountId: acc.services, itemId: item.DESIGN },
      { quantity: 2, unitPrice: 15, accountId: acc.sales, itemId: item.CAKE },
    ], { invoiceNumber: 'INV-STOCK' });
    expect(draft.status, JSON.stringify(draft.body)).toBe(201);
    saleId = draft.body.id;
    expect(await stockOf('CAKE')).toMatchObject({ quantity: '10.000000' });
    const posted = await post('ar', saleId);
    expect(posted.status, JSON.stringify(posted.body)).toBe(200);
    // The last line names no warehouse: those two are delivered separately.
    expect(await stockOf('CAKE')).toEqual({ quantity: '6.000000', value: '36.0000' });
    expect(await stockOf('FLOUR')).toEqual({ quantity: '2.000000', value: '6.6666' });
    const moves = (await get(`inventory-movements?itemId=${item.CAKE}`)).movements;
    expect(moves[0]).toMatchObject({ movement_type: 'ISSUE', movement_date: '2026-12-10', reference_type: 'ar_invoice_line', invoice_number: 'INV-STOCK', customer_name: 'Cedar Shop', value_change: '-24.0000' });
    expect(await journal(moves[0].journal_id)).toEqual([{ code: '1300', debit: '0.0000', credit: '24.0000' }, { code: '5000', debit: '24.0000', credit: '0.0000' }]);
    expect(await get(`inventory-movements/${moves[0].id}`)).toMatchObject({ invoiceNumber: 'INV-STOCK', customerName: 'Cedar Shop', orderNumber: null });
    expect((await get(`items/${item.CAKE}/stock-card?fromDate=2026-12-01&toDate=2026-12-31`)).lines.at(-1)).toMatchObject({ invoiceNumber: 'INV-STOCK', quantityOut: '4.000000' });
    // Posted again, nothing moves twice.
    expect((await post('ar', saleId)).status).toBe(200);
    expect(await stockOf('CAKE')).toMatchObject({ quantity: '6.000000' });
    await booksAgree();
  });

  it('posts nothing when the warehouse does not hold enough', async () => {
    const draft = await sale([{ quantity: 1, unitPrice: 5, accountId: acc.sales, itemId: item.FLOUR, warehouseId }, { quantity: 7, unitPrice: 15, accountId: acc.sales, itemId: item.CAKE, warehouseId }]);
    const refused = await post('ar', draft.body.id);
    expect(refused.status).toBe(409);
    expect(refused.body).toMatchObject({ code: 'invoice_stock_insufficient', details: { line: 2, item: 'CAKE', warehouse: 'MAIN', onHand: '6', quantity: '7' } });
    expect((await get(`ar-invoices/${draft.body.id}`))).toMatchObject({ status: 'DRAFT', journalId: null });
    expect(await stockOf('FLOUR')).toMatchObject({ quantity: '2.000000' });
  });

  it('moves the stock once when two approvers post at the same moment', async () => {
    const draft = await sale([{ quantity: 1, unitPrice: 15, accountId: acc.sales, itemId: item.CAKE, warehouseId }]);
    const both = await Promise.all([post('ar', draft.body.id), post('ar', draft.body.id)]);
    expect(both.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(await stockOf('CAKE')).toMatchObject({ quantity: '5.000000', value: '30.0000' });
  });

  it('takes back what was sold on the invoice, at what it went out at, and no more', async () => {
    const waiting = (await get('sales-order-lines/to-return')).lines as Array<{ id: string; order_number: string; item_code: string; returnable: string; reference_type: string }>;
    const line = waiting.find((l) => l.order_number === 'INV-STOCK' && l.item_code === 'CAKE')!;
    expect(line).toMatchObject({ returnable: '4.000000', reference_type: 'ar_invoice_line', warehouse_id: warehouseId });
    const back = (quantity: number, extra: Line = {}) => call(app, 'POST', path('inventory-movements'), {
      token: preparer, body: { movementNumber: `R-${randomUUID().slice(0, 8)}`, movementDate: '2026-12-12', movementType: 'RETURN', warehouseId, itemId: item.CAKE, quantity, referenceType: 'ar_invoice_line', referenceId: line.id, idempotencyKey: randomUUID(), ...extra },
    });
    expect((await back(1, { itemId: item.FLOUR })).body.code).toBe('return_invoice_other_item');
    expect((await back(1, { referenceId: randomUUID() })).status).toBe(404);
    expect((await back(1, { movementType: 'ISSUE' })).status).toBe(400);
    expect((await back(3)).status).toBe(201);
    expect((await back(2)).body).toMatchObject({ code: 'return_exceeds_invoiced', details: { invoice: 'INV-STOCK', line: 1, remaining: '1' } });
    expect(await stockOf('CAKE')).toEqual({ quantity: '8.000000', value: '48.0000' });
    await booksAgree();
  });

  it('sends goods bought on an invoice back to the supplier, to wait for its credit note', async () => {
    const receipt = ((await get('goods-receipts/returnable')).receipts as Array<{ id: string; item_code: string; supplier_name: string }>).find((r) => r.item_code === 'FLOUR')!;
    expect(receipt.supplier_name).toBe('Mill');
    const sent = await call(app, 'POST', path('inventory-movements'), {
      token: preparer, body: { movementNumber: 'SR-1', movementDate: '2026-12-13', movementType: 'SUPPLIER_RETURN', warehouseId, itemId: item.FLOUR, quantity: 1, referenceType: 'goods_receipt', referenceId: receipt.id, idempotencyKey: randomUUID() },
    });
    expect(sent.status, JSON.stringify(sent.body)).toBe(201);
    expect((await get(`goods-returns/to-credit?invoiceId=${billId}`)).returns).toHaveLength(1);
    await booksAgree();
  });

  it('values a foreign-currency purchase at the invoice rate, and takes goods given free at nothing', async () => {
    await data.owner.query(`INSERT INTO tenant_currency (tenant_id, currency_code) SELECT $1, 'EUR' WHERE NOT EXISTS (SELECT 1 FROM tenant_currency WHERE tenant_id = $1 AND currency_code = 'EUR')`, [T.tenantId]).catch(() => undefined);
    const before = (await stockOf('FLOUR'))!;
    const draft = await bill([
      { quantity: 7, unitPrice: '1.111', accountId: acc.raw, itemId: item.FLOUR, warehouseId },
      { quantity: 1, unitPrice: 0, accountId: acc.raw, itemId: item.FLOUR, warehouseId },
    ], { currency: 'EUR', exchangeRate: '1.0837', invoiceDate: '2026-12-14' });
    expect(draft.status, JSON.stringify(draft.body)).toBe(201);
    const posted = await post('ap', draft.body.id);
    expect(posted.status, JSON.stringify(posted.body)).toBe(200);
    const after = (await stockOf('FLOUR'))!;
    expect(Number(after.quantity) - Number(before.quantity)).toBe(8);
    expect(Number(after.value) - Number(before.value)).toBeCloseTo(8.4279, 4); // 7.777 EUR at 1.0837
    await booksAgree();
  });

  it('lets the receivables clerk choose a warehouse, and nobody who may not see the stock', async () => {
    const line = { quantity: 1, unitPrice: 5, accountId: acc.sales, itemId: item.CAKE };
    const body = (lines: Line[]) => ({ customerId, arAccountId: acc.receivable, invoiceNumber: `INV-${randomUUID().slice(0, 8)}`, invoiceDate: '2026-12-10', dueDate: '2026-12-31', currency: 'USD', idempotencyKey: randomUUID(), lines });
    const clerk = (await login(app, (await data.user('invstock-clerk', { tenant: T, role: 'ar_clerk' })).email)).accessToken;
    const seen = await call(app, 'GET', path('warehouses'), { token: clerk });
    expect(seen.body.warehouses.map((w: { id: string }) => w.id)).toEqual([warehouseId]);
    const made = await call(app, 'POST', path('ar-invoices'), { token: clerk, body: body([{ ...line, warehouseId }]) });
    expect(made.status, JSON.stringify(made.body)).toBe(201);

    const role = (await data.owner.query(`INSERT INTO role (tenant_id, name, description) VALUES ($1, 'invoices only', 'test') RETURNING id`, [T.tenantId])).rows[0].id;
    await data.owner.query(
      `INSERT INTO role_permission (role_id, permission_id, scope_type, scope_id)
       SELECT $1, id, 'GLOBAL', '00000000-0000-0000-0000-000000000000' FROM permission WHERE module = 'ar' AND action IN ('invoice.create', 'invoice.read', 'customer.read')`, [role]
    );
    const outsider = await data.user('invstock-outsider', { tenant: T });
    await data.owner.query(`INSERT INTO role_assignment (user_id, tenant_id, role_id, scope_type, granted_by) VALUES ($1, $2, $3, 'TENANT', $1)`, [outsider.id, T.tenantId, role]);
    const token = (await login(app, outsider.email)).accessToken;
    const refused = await call(app, 'POST', path('ar-invoices'), { token, body: body([{ ...line, warehouseId }]) });
    expect([refused.status, refused.body.code]).toEqual([403, 'invoice_stock_not_allowed']);
    expect((await call(app, 'POST', path('ar-invoices'), { token, body: body([line]) })).status).toBe(201);
  });

  it('moves no stock in a company without the stock module, which can still sell its items', async () => {
    const line = { quantity: 1, unitPrice: 5, accountId: acc.sales, itemId: item.CAKE };
    await data.owner.query(`INSERT INTO entitlement (tenant_id, module, enabled) VALUES ($1, 'inventory', false)`, [T.tenantId]);
    try {
      expect((await sale([line])).status).toBe(201);
      const refused = await sale([{ ...line, warehouseId }]);
      expect([refused.status, refused.body.code]).toEqual([403, 'module_switched_off']);
      const list = await call(app, 'GET', path('warehouses'), { token: preparer });
      expect([list.status, list.body.code]).toEqual([403, 'module_switched_off']);
    } finally {
      await data.owner.query(`DELETE FROM entitlement WHERE tenant_id = $1 AND module = 'inventory'`, [T.tenantId]);
    }
  });

  it('keeps the warehouse through an edit, and drops it when it is taken off', async () => {
    const line = { quantity: 1, unitPrice: 15, accountId: acc.sales, itemId: item.CAKE };
    const draft = await sale([{ ...line, warehouseId }]);
    const save = (lines: Line[]) => call(app, 'PUT', path(`ar-invoices/${draft.body.id}`), { token: preparer, body: { customerId, arAccountId: acc.receivable, invoiceNumber: '', invoiceDate: '2026-12-15', dueDate: '2026-12-31', currency: 'USD', lines } });
    expect((await save([{ ...line, warehouseId }])).status).toBe(200);
    expect((await get(`ar-invoices/${draft.body.id}`)).lines[0]).toMatchObject({ warehouseCode: 'MAIN' });
    expect((await save([line])).status).toBe(200);
    expect((await get(`ar-invoices/${draft.body.id}`)).lines[0].warehouseId).toBeUndefined();
  });
});
