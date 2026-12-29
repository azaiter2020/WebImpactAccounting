import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { TestData, call, integrationEnabled, login, startApp, type TestTenant } from '../../test/fixtures.js';

/**
 * Goods sent back to the supplier (SUPPLIER_RETURN), against the goods receipt they came in on and at
 * that receipt's cost. Before the receipt is invoiced the return takes the goods off GRNI and the invoice
 * matches what was kept; after a posted invoice the return waits on GRNI for the supplier's credit note.
 */
describe.skipIf(!integrationEnabled)('sending goods back to the supplier', () => {
  let app: FastifyInstance;
  let data: TestData;
  let T: TestTenant;
  let preparer: string;
  let approver: string;
  const acc: Record<string, string> = {};
  const moves: Record<string, string> = {};
  let supplierId: string;
  let itemId: string;
  let otherItemId: string;
  let warehouseId: string;
  let sideId: string;
  let invoiceId: string;

  const path = (rest: string) => `/entities/${T.entityId}/${rest}`;
  const move = (body: Record<string, unknown>) => call(app, 'POST', path('inventory-movements'), {
    token: preparer, body: { warehouseId, itemId, idempotencyKey: randomUUID(), ...body },
  });
  const giveBack = (number: string, receipt: string, quantity: number, date: string, extra: Record<string, unknown> = {}) => move({
    movementNumber: number, movementDate: date, movementType: 'SUPPLIER_RETURN', quantity,
    referenceType: 'goods_receipt', referenceId: moves[receipt], ...extra,
  });
  const draft = (lines: Array<Record<string, unknown>>, extra: Record<string, unknown> = {}) => call(app, 'POST', path('ap-invoices'), {
    token: preparer,
    body: {
      supplierId, apAccountId: acc.payable, invoiceNumber: `AP-${randomUUID().slice(0, 8)}`, invoiceDate: '2026-12-05', dueDate: '2026-12-31',
      currency: 'USD', idempotencyKey: randomUUID(), lines, ...extra,
    },
  });
  const post = (id: string) => call(app, 'POST', path(`ap-invoices/${id}/post`), { token: approver, body: {} });
  const journalOf = async (movementId: string) => (await data.owner.query(
    `SELECT a.code, l.debit_func::text AS debit, l.credit_func::text AS credit
     FROM inventory_movement m JOIN journal_line l ON l.journal_id = m.journal_id JOIN account a ON a.id = l.account_id
     WHERE m.id = $1 ORDER BY l.line_number`,
    [movementId]
  )).rows;
  const reconcile = async (asOfDate: string) => {
    const res = await call(app, 'GET', path(`grni-reconciliation?asOfDate=${asOfDate}`), { token: approver });
    expect(res.status).toBe(200);
    return res.body;
  };
  const unmatched = async () => (await call(app, 'GET', path('goods-receipts/unmatched'), { token: preparer })).body.receipts as
    Array<{ movement_number: string; quantity: string; value: string }>;

  beforeAll(async () => {
    app = await startApp();
    data = new TestData();
    T = await data.tenant('supret');
    preparer = (await login(app, (await data.user('supret-preparer', { tenant: T, role: 'tenant_admin' })).email)).accessToken;
    approver = (await login(app, (await data.user('supret-approver', { tenant: T, role: 'tenant_admin' })).email)).accessToken;
    const coa = (await data.owner.query(`INSERT INTO chart_of_accounts (legal_entity_id, name) VALUES ($1, 'Returns') RETURNING id`, [T.entityId])).rows[0].id;
    for (const [key, code, type, normal] of [
      ['inventory', '1300', 'ASSET', 'DEBIT'], ['payable', '2100', 'LIABILITY', 'CREDIT'], ['grni', '2150', 'LIABILITY', 'CREDIT'],
      ['cogs', '5000', 'EXPENSE', 'DEBIT'], ['adjustment', '5900', 'EXPENSE', 'DEBIT'], ['variance', '5950', 'EXPENSE', 'DEBIT'],
    ] as const) {
      acc[key] = (await data.owner.query(
        `INSERT INTO account (chart_of_accounts_id, code, name_en, name_ar, account_type, normal_balance, active_from)
         VALUES ($1, $2, $2, $2, $3, $4, '2026-01-01') RETURNING id`, [coa, code, type, normal]
      )).rows[0].id;
    }
    supplierId = (await data.owner.query(
      `INSERT INTO supplier (tenant_id, legal_entity_id, code, name, account_id) VALUES ($1, $2, 'S-1', 'Supplier', $3) RETURNING id`,
      [T.tenantId, T.entityId, acc.payable]
    )).rows[0].id;
    expect((await call(app, 'PUT', path('inventory-accounts'), {
      token: preparer, body: { grniAccountId: acc.grni, adjustmentAccountId: acc.adjustment, priceVarianceAccountId: acc.variance },
    })).status).toBe(200);
    warehouseId = (await call(app, 'POST', path('warehouses'), { token: preparer, body: { code: 'MAIN', name: 'Main' } })).body.id;
    sideId = (await call(app, 'POST', path('warehouses'), { token: preparer, body: { code: 'SIDE', name: 'Side' } })).body.id;
    const item = (code: string) => call(app, 'POST', path('items'), {
      token: preparer, body: { code, name: code, baseUomCode: 'EA', inventoryAccountId: acc.inventory, cogsAccountId: acc.cogs },
    });
    itemId = (await item('BOLT')).body.id;
    otherItemId = (await item('NUT')).body.id;
    for (const [number, date, quantity, unitCost] of [['GRN-1', '2026-12-02', 10, 5], ['GRN-2', '2026-12-03', 10, 8]] as const) {
      const res = await move({ movementNumber: number, movementDate: date, movementType: 'RECEIPT', quantity, unitCost });
      expect(res.status, JSON.stringify(res.body)).toBe(201);
      moves[number] = res.body.id;
    }
  });

  afterAll(async () => {
    await data?.cleanup();
    await app?.close();
  });

  it('refuses a return that names no receipt, another item\'s, one dated before it, or more than came in', async () => {
    const noReceipt = await move({ movementNumber: 'SR-X', movementDate: '2026-12-04', movementType: 'SUPPLIER_RETURN', quantity: 1 });
    expect(noReceipt.status).toBe(400);
    expect(noReceipt.body.code).toBe('validation_supplier_return_needs_receipt');
    expect((await giveBack('SR-X', 'GRN-1', 1, '2026-12-04', { itemId: otherItemId })).body.code).toBe('goods_receipt_other_item');
    expect((await giveBack('SR-X', 'GRN-2', 1, '2026-12-02')).body.code).toBe('return_before_receipt');
    const tooMany = await giveBack('SR-X', 'GRN-1', 11, '2026-12-04');
    expect(tooMany.status).toBe(409);
    expect(tooMany.body).toMatchObject({ code: 'return_exceeds_received', details: { movement: 'GRN-1', remaining: '10' } });
    moves.unknown = randomUUID();
    expect((await giveBack('SR-X', 'unknown', 1, '2026-12-04')).status).toBe(404);
  });

  it('takes goods sent back before invoicing off GRNI at the receipt\'s cost, and the invoice matches what was kept', async () => {
    const sent = await giveBack('SR-1', 'GRN-1', 4, '2026-12-04');
    expect(sent.status, JSON.stringify(sent.body)).toBe(201);
    expect(sent.body.receipt_value).toBe('20.0000');
    // Stock of 130 for 20: the 4 leave at their own cost of 5, not the average of 6.5.
    expect(await journalOf(sent.body.id)).toEqual([
      { code: '2150', debit: '20.0000', credit: '0.0000' },
      { code: '1300', debit: '0.0000', credit: '20.0000' },
    ]);
    expect((await unmatched()).find((r) => r.movement_number === 'GRN-1')).toMatchObject({ quantity: '6.000000', value: '30.0000' });
    expect(await reconcile('2026-12-04')).toMatchObject({ register: '110.0000', ledgerBalance: '110.0000', unexplained: '0.0000', returnsAwaitingCredit: [] });

    const whole = await draft([{ quantity: 10, unitPrice: 5, accountId: acc.grni, goodsReceiptId: moves['GRN-1'] }]);
    expect(whole.status).toBe(400);
    const kept = await draft([{ quantity: 6, unitPrice: 5, accountId: acc.grni, goodsReceiptId: moves['GRN-1'] }], { invoiceNumber: 'AP-KEPT' });
    expect(kept.status, JSON.stringify(kept.body)).toBe(201);
    invoiceId = kept.body.id;
    const posted = await post(invoiceId);
    expect(posted.status).toBe(200);
    expect(await reconcile('2026-12-05')).toMatchObject({ register: '80.0000', ledgerBalance: '80.0000', unexplained: '0.0000' });
  });

  it('keeps goods sent back after a posted invoice on GRNI until the supplier credits them', async () => {
    const sent = await giveBack('SR-2', 'GRN-1', 2, '2026-12-06');
    expect(sent.status, JSON.stringify(sent.body)).toBe(201);
    expect(sent.body.receipt_value).toBe('10.0000');
    const stored = (await data.owner.query('SELECT returned_after_invoice_id FROM inventory_movement WHERE id = $1', [sent.body.id])).rows[0];
    expect(stored.returned_after_invoice_id).toBe(invoiceId);
    const now = await reconcile('2026-12-31');
    expect(now).toMatchObject({ register: '70.0000', ledgerBalance: '70.0000', difference: '0.0000', unexplained: '0.0000' });
    expect(now.returnsAwaitingCredit).toEqual([expect.objectContaining({
      movementNumber: 'SR-2', receiptNumber: 'GRN-1', invoiceNumber: 'AP-KEPT', quantity: '2.000000', value: '10.0000',
    })]);
    // What the invoice matched stays as it was.
    expect((await unmatched()).map((r) => r.movement_number)).toEqual(['GRN-2']);
    const left = await giveBack('SR-X', 'GRN-1', 5, '2026-12-06');
    expect(left.body).toMatchObject({ code: 'return_exceeds_received', details: { remaining: '4' } });
  });

  it('credits goods sent back after the invoice with a supplier credit note line naming the return, once', async () => {
    const toCredit = (await call(app, 'GET', path(`goods-returns/to-credit?invoiceId=${invoiceId}`), { token: preparer })).body;
    expect(toCredit.grniAccountId).toBe(acc.grni);
    expect(toCredit.grniAccount).toEqual({ id: acc.grni, code: '2150', nameEn: '2150', nameAr: '2150' });
    expect(toCredit.returns).toEqual([expect.objectContaining({ movement_number: 'SR-2', receipt_number: 'GRN-1', quantity: '2.000000', value: '10.0000' })]);
    const sr2 = toCredit.returns[0].id as string;
    const sr1 = (await data.owner.query(`SELECT id FROM inventory_movement WHERE movement_number = 'SR-1' AND legal_entity_id = $1`, [T.entityId])).rows[0].id;
    const credit = (lines: Array<Record<string, unknown>>, extra: Record<string, unknown> = {}) => call(app, 'POST', path('ap-credit-notes'), {
      token: preparer,
      body: { invoiceId, creditNumber: `CN-${randomUUID().slice(0, 6)}`, creditDate: '2026-12-06', reason: 'Goods sent back', idempotencyKey: randomUUID(), lines, ...extra },
    });
    const code = async (lines: Array<Record<string, unknown>>, extra: Record<string, unknown> = {}) => (await credit(lines, extra)).body.code;
    expect(await code([{ quantity: 2, unitPrice: 5, accountId: acc.grni }])).toBe('grni_line_needs_return');
    expect(await code([{ quantity: 2, unitPrice: 5, accountId: acc.variance, goodsReturnId: sr2 }])).toBe('goods_return_wrong_account');
    expect(await code([{ quantity: 1, unitPrice: 5, accountId: acc.grni, goodsReturnId: sr2 }])).toBe('goods_return_partial');
    expect(await code([{ quantity: 2, unitPrice: 5, accountId: acc.grni, goodsReturnId: sr2 }], { creditDate: '2026-12-05' })).toBe('credit_before_return');
    expect(await code([{ quantity: 4, unitPrice: 5, accountId: acc.grni, goodsReturnId: sr1 }])).toBe('goods_return_not_invoiced');
    expect(await code([{ quantity: 2, unitPrice: 5, accountId: acc.grni, goodsReturnId: randomUUID() }])).toBe('goods_return_not_found');

    // The supplier credits 6 a unit for goods that cost 5: GRNI cleared at 10, the 2 more to price variance.
    const created = await credit([{ quantity: 2, unitPrice: 6, accountId: acc.grni, goodsReturnId: sr2 }], { creditNumber: 'CN-SR2' });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    const again = await credit([{ quantity: 2, unitPrice: 6, accountId: acc.grni, goodsReturnId: sr2 }]);
    expect(again.status).toBe(409);
    expect(again.body).toMatchObject({ code: 'goods_return_credited', details: { movement: 'SR-2', credit: 'CN-SR2' } });
    expect((await call(app, 'GET', path(`goods-returns/to-credit?invoiceId=${invoiceId}`), { token: preparer })).body.returns).toEqual([]);
    const detail = await call(app, 'GET', path(`ap-credit-notes/${created.body.id}`), { token: preparer });
    expect(detail.body.lines[0]).toMatchObject({ goodsReturnId: sr2, goodsReturnNumber: 'SR-2' });

    // A draft does not clear it yet.
    expect((await reconcile('2026-12-31')).returnsAwaitingCredit).toHaveLength(1);
    const posted = await call(app, 'POST', path(`ap-credit-notes/${created.body.id}/post`), { token: approver, body: {} });
    expect(posted.status, JSON.stringify(posted.body)).toBe(200);
    const lines = (await data.owner.query(
      `SELECT a.code, l.debit_func::text AS debit, l.credit_func::text AS credit FROM journal_line l JOIN account a ON a.id = l.account_id
       WHERE l.journal_id = $1 ORDER BY l.line_number`, [posted.body.journalId]
    )).rows;
    expect(lines).toEqual([
      { code: '2100', debit: '12.0000', credit: '0.0000' },
      { code: '2150', debit: '0.0000', credit: '10.0000' },
      { code: '5950', debit: '0.0000', credit: '2.0000' },
    ]);
    const now = await reconcile('2026-12-31');
    expect(now).toMatchObject({ register: '80.0000', ledgerBalance: '80.0000', difference: '0.0000', otherEntries: [], unexplained: '0.0000', returnsAwaitingCredit: [] });
  });

  it('refuses a return while a draft invoice holds the receipt, and a receipt sent back in full cannot be invoiced', async () => {
    const held = await draft([{ quantity: 10, unitPrice: 8, accountId: acc.grni, goodsReceiptId: moves['GRN-2'] }], { invoiceNumber: 'AP-DRAFT' });
    expect(held.status).toBe(201);
    const refused = await giveBack('SR-3', 'GRN-2', 1, '2026-12-07');
    expect(refused.status).toBe(409);
    expect(refused.body).toMatchObject({ code: 'goods_receipt_on_draft_invoice', details: { movement: 'GRN-2', invoice: 'AP-DRAFT' } });

    const receipt = await move({ movementNumber: 'GRN-3', movementDate: '2026-12-07', movementType: 'RECEIPT', quantity: 3, unitCost: 4 });
    moves['GRN-3'] = receipt.body.id;
    expect((await giveBack('SR-4', 'GRN-3', 3, '2026-12-08')).status).toBe(201);
    expect((await unmatched()).map((r) => r.movement_number)).not.toContain('GRN-3');
    const none = await draft([{ quantity: 3, unitPrice: 4, accountId: acc.grni, goodsReceiptId: moves['GRN-3'] }]);
    expect(none.body.code).toBe('goods_receipt_returned');

    // What can still go back: GRN-1 (invoiced, 4 left) and GRN-2 (on the draft); GRN-3 went back in full.
    const returnable = (await call(app, 'GET', path('goods-receipts/returnable'), { token: preparer })).body.receipts;
    expect(returnable.map((r: { movement_number: string }) => r.movement_number)).toEqual(['GRN-2', 'GRN-1']);
    expect(returnable[1]).toMatchObject({
      item_id: itemId, warehouse_id: warehouseId, returnable: '4.000000', invoice_number: 'AP-KEPT', invoice_status: 'POSTED', supplier_name: 'Supplier',
    });
    expect(returnable[0]).toMatchObject({ invoice_number: 'AP-DRAFT', invoice_status: 'DRAFT' });
  });

  it('sends the difference to price variance when the return empties the warehouse at another average', async () => {
    const into = (number: string, date: string, unitCost: number) => move({ movementNumber: number, movementDate: date, movementType: 'RECEIPT', warehouseId: sideId, quantity: 2, unitCost });
    moves['GRN-S1'] = (await into('GRN-S1', '2026-12-09', 10)).body.id;
    moves['GRN-S2'] = (await into('GRN-S2', '2026-12-10', 20)).body.id;
    expect((await move({ movementNumber: 'ISS-S', movementDate: '2026-12-11', movementType: 'ISSUE', referenceType: 'internal_use', warehouseId: sideId, quantity: 2 })).status).toBe(201);
    // Left: 2 at the average of 15. Sending back GRN-S2's 2 (cost 40) empties the warehouse at 30.
    const sent = await giveBack('SR-S', 'GRN-S2', 2, '2026-12-12', { warehouseId: sideId });
    expect(sent.status, JSON.stringify(sent.body)).toBe(201);
    expect(await journalOf(sent.body.id)).toEqual([
      { code: '2150', debit: '40.0000', credit: '0.0000' },
      { code: '1300', debit: '0.0000', credit: '30.0000' },
      { code: '5950', debit: '0.0000', credit: '10.0000' },
    ]);
    const end = await reconcile('2026-12-31');
    expect(end).toMatchObject({ difference: '0.0000', unexplained: '0.0000' });
  });
});
