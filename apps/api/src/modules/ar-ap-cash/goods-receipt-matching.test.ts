import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { TestData, call, integrationEnabled, login, startApp, type TestTenant } from '../../test/fixtures.js';
import { matchedLinePosting } from './goods-receipt-matching.js';
import { Refusal } from './document-posting.js';

describe('a matched line posting', () => {
  const base = { txn: '104.0000', grniAccountId: 'grni', varianceAccountId: 'ppv', supplierId: 's' };

  it('clears GRNI at the value received and sends the rest to price variance', () => {
    expect(matchedLinePosting({ ...base, func: '104.0000', receiptValue: '100.0000' })).toEqual([
      { accountId: 'grni', side: 'debit', txn: '104.0000', func: '100.0000', supplierId: 's' },
      { accountId: 'ppv', side: 'debit', func: '4.0000', supplierId: 's' },
    ]);
    expect(matchedLinePosting({ ...base, func: '96.5000', receiptValue: '100.0000' })[1]).toEqual({ accountId: 'ppv', side: 'credit', func: '3.5000', supplierId: 's' });
  });

  it('needs no variance account when the price is the value received, and one otherwise', () => {
    expect(matchedLinePosting({ ...base, varianceAccountId: null, func: '100.0000', receiptValue: '100.0000' })).toHaveLength(1);
    expect(() => matchedLinePosting({ ...base, varianceAccountId: null, func: '101.0000', receiptValue: '100.0000' })).toThrow(Refusal);
  });
});

/**
 * Supplier invoices matched to goods receipts. Before this, a receipt
 * credited GRNI and nothing tied the supplier invoice to it: GRNI cleared only
 * if someone coded an invoice line to it at exactly the received value, any
 * price difference stayed on GRNI, and no report showed what was received but
 * not invoiced.
 */
describe.skipIf(!integrationEnabled)('matching supplier invoices to goods receipts', () => {
  let app: FastifyInstance;
  let data: TestData;
  let T: TestTenant;
  let preparer: string;
  let approver: string;
  const acc: Record<string, string> = {};
  const receipts: Record<string, string> = {};
  let supplierId: string;
  let customerId: string;
  let itemId: string;
  let warehouseId: string;

  const path = (rest: string) => `/entities/${T.entityId}/${rest}`;
  const draft = (lines: Array<Record<string, unknown>>, extra: Record<string, unknown> = {}) => call(app, 'POST', path('ap-invoices'), {
    token: preparer,
    body: {
      supplierId, apAccountId: acc.payable, invoiceNumber: `AP-${randomUUID().slice(0, 8)}`, invoiceDate: '2026-12-05', dueDate: '2026-12-31',
      currency: 'USD', idempotencyKey: randomUUID(), lines, ...extra,
    },
  });
  const post = (id: string) => call(app, 'POST', path(`ap-invoices/${id}/post`), { token: approver, body: {} });
  const journalLines = async (journalId: string) => (await data.owner.query(
    `SELECT a.code, l.debit_func::text AS debit, l.credit_func::text AS credit
     FROM journal_line l JOIN account a ON a.id = l.account_id WHERE l.journal_id = $1 ORDER BY l.line_number`,
    [journalId]
  )).rows;
  const setAccounts = (extra: Record<string, unknown> = {}) => call(app, 'PUT', path('inventory-accounts'), {
    token: preparer, body: { grniAccountId: acc.grni, adjustmentAccountId: acc.adjustment, ...extra },
  });
  const reconcile = async (asOfDate: string) => {
    const res = await call(app, 'GET', path(`grni-reconciliation?asOfDate=${asOfDate}`), { token: approver });
    expect(res.status).toBe(200);
    return res.body;
  };

  beforeAll(async () => {
    app = await startApp();
    data = new TestData();
    T = await data.tenant('grni');
    preparer = (await login(app, (await data.user('grni-preparer', { tenant: T, role: 'tenant_admin' })).email)).accessToken;
    approver = (await login(app, (await data.user('grni-approver', { tenant: T, role: 'tenant_admin' })).email)).accessToken;
    const coa = (await data.owner.query(`INSERT INTO chart_of_accounts (legal_entity_id, name) VALUES ($1, 'GRNI') RETURNING id`, [T.entityId])).rows[0].id;
    for (const [key, code, type, normal] of [
      ['bank', '1000', 'ASSET', 'DEBIT'], ['receivable', '1100', 'ASSET', 'DEBIT'], ['inventory', '1300', 'ASSET', 'DEBIT'],
      ['payable', '2100', 'LIABILITY', 'CREDIT'], ['grni', '2150', 'LIABILITY', 'CREDIT'], ['revenue', '4000', 'REVENUE', 'CREDIT'],
      ['cogs', '5000', 'EXPENSE', 'DEBIT'], ['adjustment', '5900', 'EXPENSE', 'DEBIT'], ['variance', '5950', 'EXPENSE', 'DEBIT'],
      ['expense', '6000', 'EXPENSE', 'DEBIT'],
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
    customerId = (await data.owner.query(
      `INSERT INTO customer (tenant_id, legal_entity_id, code, name, account_id) VALUES ($1, $2, 'C-1', 'Customer', $3) RETURNING id`,
      [T.tenantId, T.entityId, acc.receivable]
    )).rows[0].id;
    expect((await setAccounts()).status).toBe(200);
    warehouseId = (await call(app, 'POST', path('warehouses'), { token: preparer, body: { code: 'MAIN', name: 'Main' } })).body.id;
    itemId = (await call(app, 'POST', path('items'), {
      token: preparer, body: { code: 'BOLT', name: 'Bolt', baseUomCode: 'EA', inventoryAccountId: acc.inventory, cogsAccountId: acc.cogs },
    })).body.id;
    for (const [number, date, type, quantity, unitCost] of [
      ['GRN-1', '2026-12-02', 'RECEIPT', 10, 5], ['GRN-2', '2026-12-03', 'RECEIPT', 4, 25], ['GRN-3', '2026-12-04', 'RECEIPT', 2, 10],
      ['ISS-1', '2026-12-04', 'ISSUE', 1, undefined],
    ] as const) {
      const res = await call(app, 'POST', path('inventory-movements'), {
        token: preparer,
        body: { movementNumber: number, movementDate: date, movementType: type, warehouseId, itemId, quantity, ...(unitCost ? { unitCost } : {}), ...(type === 'ISSUE' ? { referenceType: 'internal_use' } : {}), idempotencyKey: randomUUID() },
      });
      expect(res.status).toBe(201);
      receipts[number] = res.body.id;
    }
  });

  afterAll(async () => {
    await data?.cleanup();
    await app?.close();
  });

  it('refuses a GRNI line without its receipt, and a receipt line that does not match', async () => {
    const message = async (lines: Array<Record<string, unknown>>) => (await draft(lines)).body.error as string;
    expect(await message([{ quantity: 10, unitPrice: 5, accountId: acc.grni }])).toContain('name the goods receipt it invoices');
    expect(await message([{ quantity: 10, unitPrice: 5, accountId: acc.expense, goodsReceiptId: receipts['GRN-1'] }])).toContain('code it to goods received not invoiced (2150)');
    expect(await message([{ quantity: 9, unitPrice: 5, accountId: acc.grni, goodsReceiptId: receipts['GRN-1'] }])).toContain('invoice the whole receipt');
    expect(await message([{ quantity: 1, unitPrice: 5, accountId: acc.grni, goodsReceiptId: receipts['ISS-1'] }])).toContain('is not a goods receipt');
    expect(await message([{ quantity: 1, unitPrice: 5, accountId: acc.grni, goodsReceiptId: randomUUID() }])).toContain("not one of this company's");
    expect(await message([
      { quantity: 10, unitPrice: 5, accountId: acc.grni, goodsReceiptId: receipts['GRN-1'] },
      { quantity: 10, unitPrice: 5, accountId: acc.grni, goodsReceiptId: receipts['GRN-1'] },
    ])).toBe('A goods receipt is on the invoice more than once');
    const ar = await call(app, 'POST', path('ar-invoices'), {
      token: preparer,
      body: {
        customerId, arAccountId: acc.receivable, invoiceNumber: 'AR-1', invoiceDate: '2026-12-05', dueDate: '2026-12-31', currency: 'USD', idempotencyKey: randomUUID(),
        lines: [{ quantity: 10, unitPrice: 5, accountId: acc.revenue, goodsReceiptId: receipts['GRN-1'] }],
      },
    });
    expect(ar.status).toBe(400);
  });

  it('clears GRNI at the received value, and matches a receipt once', async () => {
    const created = await draft([{ quantity: 10, unitPrice: 5, accountId: acc.grni, goodsReceiptId: receipts['GRN-1'] }], { invoiceNumber: 'AP-GRN1' });
    expect(created.status).toBe(201);
    const unmatched = await call(app, 'GET', path('goods-receipts/unmatched'), { token: preparer });
    expect(unmatched.body.receipts.map((r: { movement_number: string }) => r.movement_number)).toEqual(['GRN-2', 'GRN-3']);
    expect(unmatched.body.grniAccountId).toBe(acc.grni);
    const editing = await call(app, 'GET', path(`goods-receipts/unmatched?invoiceId=${created.body.id}`), { token: preparer });
    expect(editing.body.receipts.map((r: { movement_number: string }) => r.movement_number)).toEqual(['GRN-1', 'GRN-2', 'GRN-3']);
    const twice = await draft([{ quantity: 10, unitPrice: 5, accountId: acc.grni, goodsReceiptId: receipts['GRN-1'] }]);
    expect(twice.status).toBe(409);
    expect(twice.body.error).toBe('Goods receipt GRN-1 is already matched to invoice AP-GRN1');
    const posted = await post(created.body.id);
    expect(posted.status).toBe(200);
    expect(await journalLines(posted.body.journalId)).toEqual([
      { code: '2150', debit: '50.0000', credit: '0.0000' },
      { code: '2100', debit: '0.0000', credit: '50.0000' },
    ]);
    const detail = await call(app, 'GET', path(`ap-invoices/${created.body.id}`), { token: preparer });
    expect(detail.body.lines[0].goodsReceiptId).toBe(receipts['GRN-1']);
    expect(detail.body.lines[0].goodsReceiptNumber).toBe('GRN-1');
  });

  it('sends a price difference to the variance account, which must be set first', async () => {
    const created = await draft([{ quantity: 4, unitPrice: 26, accountId: acc.grni, goodsReceiptId: receipts['GRN-2'] }], { invoiceDate: '2026-12-06' });
    expect(created.status).toBe(201);
    const noAccount = await post(created.body.id);
    expect(noAccount.status).toBe(422);
    expect(noAccount.body.missingInventoryAccount).toBe('priceVariance');
    expect((await setAccounts({ priceVarianceAccountId: acc.payable })).body.error).toBe('The purchase price variance account 2100 must be an expense account');
    const saved = await setAccounts({ priceVarianceAccountId: acc.variance });
    expect(saved.body.priceVarianceAccountId).toBe(acc.variance);
    // Saving without the field keeps it.
    expect((await setAccounts()).body.priceVarianceAccountId).toBe(acc.variance);
    const posted = await post(created.body.id);
    expect(posted.status).toBe(200);
    expect(await journalLines(posted.body.journalId)).toEqual([
      { code: '2150', debit: '100.0000', credit: '0.0000' },
      { code: '5950', debit: '4.0000', credit: '0.0000' },
      { code: '2100', debit: '0.0000', credit: '104.0000' },
    ]);
  });

  it('lists what was received but not invoiced against the GRNI balance, as of a date', async () => {
    const early = await reconcile('2026-12-03');
    expect(early).toMatchObject({ register: '150.0000', ledgerBalance: '150.0000', unexplained: '0.0000' });
    expect(early.openReceipts.map((r: { movementNumber: string }) => r.movementNumber)).toEqual(['GRN-1', 'GRN-2']);

    // GRN-3 is on no invoice at all: open, matched by nobody.
    const unnamed = await reconcile('2026-12-31');
    expect(unnamed).toMatchObject({ register: '20.0000', ledgerBalance: '20.0000', unexplained: '0.0000' });
    expect(unnamed.openReceipts).toEqual([expect.objectContaining({ movementNumber: 'GRN-3', matchedBy: null })]);

    // A draft holds GRN-3 but has not posted: still open, shown as matched by the draft.
    await draft([{ quantity: 2, unitPrice: 10, accountId: acc.grni, goodsReceiptId: receipts['GRN-3'] }], { invoiceNumber: 'AP-DRAFT' });
    const now = await reconcile('2026-12-31');
    expect(now).toMatchObject({ grniAccount: { code: '2150' }, register: '20.0000', ledgerBalance: '20.0000', difference: '0.0000', unexplained: '0.0000' });
    expect(now.openReceipts).toEqual([expect.objectContaining({ movementNumber: 'GRN-3', itemCode: 'BOLT', value: '20.0000', matchedBy: 'AP-DRAFT' })]);

    // An entry on GRNI by hand is listed, so explained.
    const userId = (await data.owner.query(`SELECT id FROM "user" WHERE email LIKE 'grni-preparer%' LIMIT 1`)).rows[0].id;
    const journalId = (await data.owner.query(
      `INSERT INTO journal_header (tenant_id, legal_entity_id, journal_number, source, accounting_date, document_date, period_id,
         transaction_currency, exchange_rate, functional_currency, idempotency_key, created_by, status, description, posted_at, posted_by)
       VALUES ($1, $2, 'JE-GRNI', 'MANUAL', '2026-12-20', '2026-12-20', $3, 'USD', 1, 'USD', $4, $5, 'POSTED', 'Clear GRNI by hand', NOW(), $5)
       RETURNING id`,
      [T.tenantId, T.entityId, T.periodId, randomUUID(), userId]
    )).rows[0].id;
    await data.owner.query(
      `INSERT INTO journal_line (journal_id, line_number, account_id, debit_func, credit_func, currency, exchange_rate, description)
       VALUES ($1, 1, $2, 5, 0, 'USD', 1, 'x'), ($1, 2, $3, 0, 5, 'USD', 1, 'x')`,
      [journalId, acc.grni, acc.expense]
    );
    const manual = await reconcile('2026-12-31');
    expect(manual).toMatchObject({ ledgerBalance: '15.0000', difference: '-5.0000', otherEntriesTotal: '-5.0000', unexplained: '0.0000' });
    expect(manual.otherEntries).toEqual([expect.objectContaining({ journalNumber: 'JE-GRNI', accountCode: '2150', amount: '-5.0000' })]);
  });

  it('lets only the order\'s supplier invoice a receipt made against a purchase order', async () => {
    const other = (await data.owner.query(
      `INSERT INTO supplier (tenant_id, legal_entity_id, code, name, account_id) VALUES ($1, $2, 'S-2', 'Other Supplier', $3) RETURNING id`,
      [T.tenantId, T.entityId, acc.payable]
    )).rows[0].id;
    const order = await call(app, 'POST', path('purchase-orders'), {
      token: preparer,
      body: { supplierId, orderNumber: 'PO-1', orderDate: '2026-12-20', currency: 'USD', idempotencyKey: randomUUID(), lines: [{ itemId, warehouseId, quantity: 3, unitPrice: 7 }] },
    });
    expect(order.status, JSON.stringify(order.body)).toBe(201);
    const lineId = (await call(app, 'GET', path('purchase-order-lines/to-receive'), { token: preparer })).body.lines[0].id;
    const receipt = await call(app, 'POST', path('inventory-movements'), {
      token: preparer,
      body: { movementNumber: 'GRN-PO', movementDate: '2026-12-21', movementType: 'RECEIPT', warehouseId, itemId, quantity: 3, unitCost: 7,
        referenceType: 'purchase_order_line', referenceId: lineId, idempotencyKey: randomUUID() },
    });
    expect(receipt.status, JSON.stringify(receipt.body)).toBe(201);

    const listed = (await call(app, 'GET', path('goods-receipts/unmatched'), { token: preparer })).body.receipts;
    expect(listed.find((r: { movement_number: string }) => r.movement_number === 'GRN-PO')).toMatchObject({ order_number: 'PO-1', order_supplier_id: supplierId });

    const line = { quantity: 3, unitPrice: 7, accountId: acc.grni, goodsReceiptId: receipt.body.id };
    const wrong = await draft([line], { supplierId: other, invoiceDate: '2026-12-22' });
    expect(wrong.status).toBe(400);
    expect(wrong.body).toMatchObject({ code: 'goods_receipt_other_supplier', details: { line: 1, movement: 'GRN-PO', order: 'PO-1', supplier: 'Supplier' } });
    expect((await draft([line], { invoiceDate: '2026-12-22' })).status).toBe(201);
  });
});
