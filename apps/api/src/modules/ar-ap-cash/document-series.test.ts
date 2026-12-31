import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { TestData, call, integrationEnabled, login, startApp, type TestTenant } from '../../test/fixtures.js';
import { SERIES_TYPES, seriesNumber } from './document-series.js';

describe('series numbers', () => {
  it('writes the prefix then the number padded to its digits', () => {
    expect(seriesNumber('INV-', 5, 4)).toBe('INV-0005');
    expect(seriesNumber('', 12345, 3)).toBe('12345');
    expect(seriesNumber('CN', 1n, 1)).toBe('CN1');
  });
});

describe.skipIf(!integrationEnabled)('numbering series', () => {
  let app: FastifyInstance;
  let data: TestData;
  let T: TestTenant;
  let preparer: string;
  let approver: string;
  let clerk: string;
  const acc: Record<string, string> = {};
  let customerId: string;
  let supplierId: string;

  const series = (type: string, body: Record<string, unknown>, token = approver) =>
    call(app, 'PUT', `/entities/${T.entityId}/document-series/${type}`, { token, body });
  const stop = (type: string) => call(app, 'DELETE', `/entities/${T.entityId}/document-series/${type}`, { token: approver });
  const invoice = (invoiceNumber?: string, invoiceDate = '2026-12-02') => call(app, 'POST', `/entities/${T.entityId}/ar-invoices`, {
    token: preparer,
    body: {
      customerId, arAccountId: acc.receivable, ...(invoiceNumber !== undefined ? { invoiceNumber } : {}), invoiceDate, dueDate: '2027-02-28',
      currency: 'USD', idempotencyKey: randomUUID(), lines: [{ quantity: 1, unitPrice: 100, taxAmount: 0, accountId: acc.revenue }],
    },
  });

  beforeAll(async () => {
    app = await startApp();
    data = new TestData();
    T = await data.tenant('document-series');
    preparer = (await login(app, (await data.user('ds-preparer', { tenant: T, role: 'tenant_admin' })).email)).accessToken;
    approver = (await login(app, (await data.user('ds-approver', { tenant: T, role: 'tenant_admin' })).email)).accessToken;
    clerk = (await login(app, (await data.user('ds-clerk', { tenant: T, role: 'ar_clerk' })).email)).accessToken;
    const coa = (await data.owner.query(`INSERT INTO chart_of_accounts (legal_entity_id, name) VALUES ($1, 'Series test') RETURNING id`, [T.entityId])).rows[0].id;
    for (const [key, code, type, normal] of [
      ['receivable', '1100', 'ASSET', 'DEBIT'], ['payable', '2100', 'LIABILITY', 'CREDIT'], ['revenue', '4000', 'REVENUE', 'CREDIT'], ['expense', '6000', 'EXPENSE', 'DEBIT'],
    ] as const) {
      acc[key] = (await data.owner.query(
        `INSERT INTO account (chart_of_accounts_id, code, name_en, name_ar, account_type, normal_balance, active_from)
         VALUES ($1, $2, $2, $2, $3, $4, '2026-01-01') RETURNING id`, [coa, code, type, normal]
      )).rows[0].id;
    }
    customerId = (await data.owner.query(
      `INSERT INTO customer (tenant_id, legal_entity_id, code, name, account_id) VALUES ($1, $2, 'DS-C', 'Customer', $3) RETURNING id`, [T.tenantId, T.entityId, acc.receivable]
    )).rows[0].id;
    supplierId = (await data.owner.query(
      `INSERT INTO supplier (tenant_id, legal_entity_id, code, name, account_id) VALUES ($1, $2, 'DS-S', 'Supplier', $3) RETURNING id`, [T.tenantId, T.entityId, acc.payable]
    )).rows[0].id;
  });

  afterAll(async () => {
    await data?.cleanup();
    await app?.close();
  });

  it('numbers customer invoices from the series, skipping numbers already used', async () => {
    expect((await stop('AR_INVOICE')).status).toBe(204);
    expect((await invoice()).body.code).toBe('invoice_number_needed');
    expect((await invoice('')).body.code).toBe('invoice_number_needed');
    expect((await series('AR_INVOICE', { prefix: 'INV-', nextNumber: 5, digits: 4 }, clerk)).status).toBe(403);
    expect((await series('AR_INVOICE', { prefix: 'INV 1', nextNumber: 5, digits: 4 })).status).toBe(400);
    expect((await series('AR_INVOICE', { prefix: 'INV-', nextNumber: 5, digits: 4 })).body)
      .toMatchObject({ type: 'AR_INVOICE', prefix: 'INV-', nextNumber: 5, digits: 4, next: 'INV-0005', active: true, saved: true, reset: 'NEVER' });

    // A number typed in is kept, and the series does not move for it.
    expect((await invoice('INV-0006')).body.invoice_number).toBe('INV-0006');
    expect((await invoice()).body.invoice_number).toBe('INV-0005');
    expect((await invoice()).body.invoice_number).toBe('INV-0007');
    // Two at once take two numbers.
    const both = await Promise.all([invoice(), invoice()]);
    expect(both.map((b) => b.body.invoice_number).sort()).toEqual(['INV-0008', 'INV-0009']);
    const listed = (await call(app, 'GET', `/entities/${T.entityId}/document-series?type=AR_INVOICE`, { token: clerk })).body.series;
    expect(listed).toEqual([expect.objectContaining({ type: 'AR_INVOICE', prefix: 'INV-', nextNumber: 10, digits: 4, next: 'INV-0010' })]);
    // Starting the series on a number already used is refused.
    expect((await series('AR_INVOICE', { prefix: 'INV-', nextNumber: 6, digits: 4 })).body).toMatchObject({ code: 'series_number_used', details: { number: 'INV-0006' } });
    // Supplier invoices number themselves too, by the year of their date.
    const ap = await call(app, 'POST', `/entities/${T.entityId}/ap-invoices`, {
      token: preparer,
      body: { supplierId, apAccountId: acc.payable, invoiceDate: '2026-12-02', dueDate: '2026-12-31', currency: 'USD', idempotencyKey: randomUUID(),
        lines: [{ quantity: 1, unitPrice: 50, taxAmount: 0, accountId: acc.expense }] },
    });
    expect(ap.body.invoice_number).toBe('PINV-2026-000001');
  });

  it('numbers customer credit notes from their own series', async () => {
    const made = await invoice();
    expect((await call(app, 'POST', `/entities/${T.entityId}/ar-invoices/${made.body.id}/post`, { token: approver, body: {} })).status).toBe(200);
    const credit = () => call(app, 'POST', `/entities/${T.entityId}/ar-credit-notes`, {
      token: preparer,
      body: { invoiceId: made.body.id, creditDate: '2026-12-04', reason: 'Returned', idempotencyKey: randomUUID(), lines: [{ quantity: 1, unitPrice: 10, taxAmount: 0, accountId: acc.revenue }] },
    });
    await stop('AR_CREDIT_NOTE');
    expect((await credit()).body.code).toBe('credit_number_needed');
    await series('AR_CREDIT_NOTE', { prefix: 'CN', nextNumber: 1, digits: 3 });
    expect((await credit()).body.creditNumber).toBe('CN001');
    expect((await credit()).body.creditNumber).toBe('CN002');
    // Without a series, an empty number is asked for again.
    expect((await call(app, 'DELETE', `/entities/${T.entityId}/document-series/AR_CREDIT_NOTE`, { token: approver })).status).toBe(204);
    expect((await credit()).body.code).toBe('credit_number_needed');
  });
  it('numbers quotations, sales orders and purchase orders, also those made from a quotation or a requisition', async () => {
    const post = async (path: string, body: object) => (await call(app, 'POST', `/entities/${T.entityId}/${path}`, { token: preparer, body }));
    const item = (await post('items', { code: 'DS-BOX', name: 'Box', baseUomCode: 'EA' })).body.id;
    const warehouse = (await post('warehouses', { code: 'DS-MAIN', name: 'Main' })).body.id;
    const lines = [{ itemId: item, warehouseId: warehouse, quantity: '1', unitPrice: '10' }];
    const quote = (extra: object = {}) => post('sales-quotations', { customerId, quotationDate: '2026-12-10', validUntil: '2026-12-31', currency: 'USD',
      idempotencyKey: randomUUID(), lines, ...extra });
    const order = (path: string, party: object) => post(path, { ...party, orderDate: '2026-12-10', currency: 'USD', idempotencyKey: randomUUID(), lines });

    for (const type of ['SALES_QUOTATION', 'SALES_ORDER', 'PURCHASE_ORDER']) await stop(type);
    expect((await quote()).body.code).toBe('quotation_number_needed');
    expect((await order('sales-orders', { customerId })).body.code).toBe('order_number_needed');
    expect((await order('purchase-orders', { supplierId })).body.code).toBe('order_number_needed');
    await series('SALES_QUOTATION', { prefix: 'Q', nextNumber: 1, digits: 5 });
    await series('SALES_ORDER', { prefix: 'SO-', nextNumber: 1, digits: 2 });
    await series('PURCHASE_ORDER', { prefix: 'PO-', nextNumber: 1, digits: 1 });

    const q = (await quote()).body;
    expect(q.quotation_number).toBe('Q00001');
    // A change with the number left empty keeps it.
    const changed = await call(app, 'PUT', `/entities/${T.entityId}/sales-quotations/${q.id}`, {
      token: preparer, body: { customerId, quotationDate: '2026-12-11', validUntil: '2026-12-31', currency: 'USD', lines },
    });
    expect(changed.body.quotation_number).toBe('Q00001');
    const accepted = await post(`sales-quotations/${q.id}/accept`, { orderDate: '2026-12-12', idempotencyKey: randomUUID() });
    expect(accepted.body.orderNumber).toBe('SO-01');
    const so = (await order('sales-orders', { customerId })).body;
    expect(so.order_number).toBe('SO-02');
    const soChanged = await call(app, 'PUT', `/entities/${T.entityId}/sales-orders/${so.id}`, {
      token: preparer, body: { customerId, orderDate: '2026-12-13', currency: 'USD', lines },
    });
    expect(soChanged.body.order_number).toBe('SO-02');
    expect((await order('purchase-orders', { supplierId })).body.order_number).toBe('PO-1');

    // A purchase order made from an approved requisition (approved by someone else).
    const req = (await post('purchase-requisitions', { requisitionNumber: 'DS-R1', requestDate: '2026-12-10', currency: 'USD',
      idempotencyKey: randomUUID(), lines: [{ itemId: item, warehouseId: warehouse, quantity: '1', estimatedPrice: '5' }] })).body;
    expect((await post(`purchase-requisitions/${req.id}/submit`, {})).status).toBe(200);
    expect((await call(app, 'POST', `/entities/${T.entityId}/purchase-requisitions/${req.id}/approve`, { token: approver, body: {} })).status).toBe(200);
    const ordered = await post(`purchase-requisitions/${req.id}/order`, { supplierId, orderDate: '2026-12-14', currency: 'USD', idempotencyKey: randomUUID() });
    expect(ordered.body.orderNumber).toBe('PO-2');
    const listed = (await call(app, 'GET', `/entities/${T.entityId}/document-series`, { token: clerk })).body.series.map((x: { next: string }) => x.next);
    expect(listed).toEqual(expect.arrayContaining(['Q00002', 'SO-03', 'PO-3']));
  });
  it('numbers customer receipts and supplier payments, and gives the number back', async () => {
    const glBank = (await data.owner.query(
      `INSERT INTO account (chart_of_accounts_id, code, name_en, name_ar, account_type, normal_balance, active_from)
       SELECT chart_of_accounts_id, '1000', 'Bank', 'Bank', 'ASSET', 'DEBIT', '2026-01-01' FROM account WHERE id = $1 RETURNING id`, [acc.receivable]
    )).rows[0].id;
    const bank = (await call(app, 'POST', `/entities/${T.entityId}/cash-accounts`, {
      token: preparer, body: { code: 'DS-BANK', name: 'Bank', accountType: 'BANK', currency: 'USD', glAccountId: glBank },
    })).body.id;
    const money = { currency: 'USD', amount: 25, paymentMethod: 'BANK_TRANSFER', cashAccountId: bank, allocations: [] };
    const receipt = (body: object = {}, idempotencyKey = randomUUID()) => call(app, 'POST', `/entities/${T.entityId}/ar-receipts`, {
      token: preparer, body: { customerId, receiptDate: '2026-12-05', ...money, idempotencyKey, ...body } });
    const payment = (body: object = {}) => call(app, 'POST', `/entities/${T.entityId}/ap-payments`, {
      token: preparer, body: { supplierId, paymentDate: '2026-12-05', ...money, idempotencyKey: randomUUID(), ...body } });

    await stop('AR_RECEIPT');
    await stop('AP_PAYMENT');
    expect((await receipt()).body.code).toBe('receipt_number_needed');
    expect((await payment()).body.code).toBe('payment_number_needed');
    await series('AR_RECEIPT', { prefix: 'RC-', nextNumber: 1, digits: 4 });
    await series('AP_PAYMENT', { prefix: 'PV-', nextNumber: 1, digits: 4 });
    expect((await receipt({ receiptNumber: 'RC-0002' })).body.number).toBe('RC-0002');
    const key = randomUUID();
    const first = await receipt({}, key);
    expect(first.status).toBe(201);
    expect(first.body.number).toBe('RC-0001');
    // Asked again with the same key: the same receipt and number, and the series does not move.
    expect((await receipt({}, key)).body).toMatchObject({ id: first.body.id, number: 'RC-0001' });
    expect((await receipt()).body.number).toBe('RC-0003');
    expect((await payment()).body.number).toBe('PV-0001');
    const journal = (await data.owner.query('SELECT description FROM journal_header WHERE id = (SELECT journal_id FROM ap_payment WHERE payment_number = $1 AND legal_entity_id = $2)',
      ['PV-0001', T.entityId])).rows[0];
    expect(journal.description).toBe('Supplier payment PV-0001');
  });

  it('numbers purchase requisitions and cash transfers', async () => {
    const item = (await data.owner.query("SELECT id FROM item WHERE legal_entity_id = $1 AND code = 'DS-BOX'", [T.entityId])).rows[0].id;
    const requisition = (extra: object = {}) => call(app, 'POST', `/entities/${T.entityId}/purchase-requisitions`, {
      token: preparer, body: { requestDate: '2026-12-10', currency: 'USD', idempotencyKey: randomUUID(), lines: [{ itemId: item, quantity: '1', estimatedPrice: '5' }], ...extra },
    });
    await stop('PURCHASE_REQUISITION');
    expect((await requisition()).body.code).toBe('requisition_number_needed');
    await series('PURCHASE_REQUISITION', { prefix: 'PR-', nextNumber: 1, digits: 3 });
    const made = (await requisition()).body;
    expect(made.requisition_number).toBe('PR-001');
    const changed = await call(app, 'PUT', `/entities/${T.entityId}/purchase-requisitions/${made.id}`, {
      token: preparer, body: { requestDate: '2026-12-11', currency: 'USD', lines: [{ itemId: item, quantity: '2', estimatedPrice: '5' }] },
    });
    expect(changed.body.requisition_number).toBe('PR-001');

    const gl = async (code: string) => (await data.owner.query(
      `INSERT INTO account (chart_of_accounts_id, code, name_en, name_ar, account_type, normal_balance, active_from)
       SELECT chart_of_accounts_id, $2, $2, $2, 'ASSET', 'DEBIT', '2026-01-01' FROM account WHERE id = $1 RETURNING id`, [acc.receivable, code]
    )).rows[0].id;
    const cash = async (code: string) => (await call(app, 'POST', `/entities/${T.entityId}/cash-accounts`, {
      token: preparer, body: { code, name: code, accountType: 'BANK', currency: 'USD', glAccountId: await gl(code) },
    })).body.id;
    const [from, to] = [await cash('DS-T1'), await cash('DS-T2')];
    const transfer = (key = randomUUID()) => call(app, 'POST', `/entities/${T.entityId}/cash-transfers`, {
      token: preparer, body: { fromAccountId: from, toAccountId: to, transferDate: '2026-12-06', amount: '10', idempotencyKey: key },
    });
    await stop('CASH_TRANSFER');
    expect((await transfer()).body.code).toBe('transfer_number_needed');
    await series('CASH_TRANSFER', { prefix: 'TR-', nextNumber: 7, digits: 2 });
    const key = randomUUID();
    const moved = await transfer(key);
    expect(moved.status, JSON.stringify(moved.body)).toBe(201);
    expect(moved.body.number).toBe('TR-07');
    expect((await transfer(key)).body).toMatchObject({ id: moved.body.id, number: 'TR-07' });
    expect((await transfer()).body.number).toBe('TR-08');
  });

  it('restarts at the first number each month or fiscal year, by the date of the document', async () => {
    const list = async (query = '') => (await call(app, 'GET', `/entities/${T.entityId}/document-series${query}`, { token: approver })).body.series;
    // Without the year or month in its prefix, two periods would give the same number.
    expect((await series('AR_INVOICE', { prefix: 'M-', digits: 3, reset: 'MONTHLY' })).body.code).toBe('series_prefix_period');
    expect((await series('AR_INVOICE', { prefix: 'M-{YYYY}-', digits: 3, reset: 'MONTHLY' })).body.code).toBe('series_prefix_period');
    expect((await series('AR_INVOICE', { prefix: 'M-{DD}-', digits: 3 })).status).toBe(400);
    expect((await series('AR_INVOICE', { prefix: 'M-{YYYY}-{MM}-', startNumber: 11, digits: 3, reset: 'MONTHLY' })).status).toBe(200);
    expect((await invoice('', '2026-12-30')).body.invoice_number).toBe('M-2026-12-011');
    expect((await invoice('', '2026-12-31')).body.invoice_number).toBe('M-2026-12-012');
    expect((await invoice('', '2027-01-02')).body.invoice_number).toBe('M-2027-01-011');
    // One dated back goes on where its own month stopped.
    expect((await invoice('', '2026-12-31')).body.invoice_number).toBe('M-2026-12-013');
    expect((await list('?type=AR_INVOICE&date=2027-01-15'))[0]).toMatchObject({ next: 'M-2027-01-012', nextNumber: 12, period: '2027-01' });

    // The fiscal year decides, not the calendar year: from April, January 2027 is still 2026.
    await data.owner.query('UPDATE legal_entity SET fiscal_year_start = 4 WHERE id = $1', [T.entityId]);
    expect((await series('AR_INVOICE', { prefix: 'Y{YY}-', digits: 2, reset: 'YEARLY' })).status).toBe(200);
    expect((await invoice('', '2026-12-31')).body.invoice_number).toBe('Y26-01');
    expect((await invoice('', '2027-01-02')).body.invoice_number).toBe('Y26-02');
    expect((await invoice('', '2026-03-31')).body.invoice_number).toBe('Y25-01');
    await data.owner.query('UPDATE legal_entity SET fiscal_year_start = 1 WHERE id = $1', [T.entityId]);
  });

  it('numbers every kind by itself until the company says otherwise', async () => {
    const all = (await call(app, 'GET', `/entities/${T.entityId}/document-series`, { token: approver })).body;
    expect(all.series.map((s: { type: string }) => s.type).sort()).toEqual([...SERIES_TYPES].sort());
    const one = (type: string) => all.series.find((s: { type: string }) => s.type === type);
    expect(one('STOCK_COUNT')).toMatchObject({ saved: false, active: true, document: true, reset: 'YEARLY', prefix: 'SC-{YYYY}-' });
    expect(one('EMPLOYEE')).toMatchObject({ saved: false, active: true, document: false, reset: 'NEVER', next: 'EMP-000001' });
    const add = async (path: string, body: object) => (await call(app, 'POST', `/entities/${T.entityId}/${path}`, { token: preparer, body })).body;
    expect((await add('warehouses', { name: 'One' })).code).toBe('WH-001');
    expect((await add('warehouses', { name: 'Two', code: '' })).code).toBe('WH-002');
    expect((await add('item-categories', { name: 'Paper' })).code).toBe('IC-001');
    expect((await add('price-lists', { name: 'Retail', currency: 'USD' })).code).toBe('PL-001');
    // A stopped series asks for the code again; journals are always numbered.
    await stop('WAREHOUSE');
    expect((await add('warehouses', { name: 'Three' })).code).toBe('warehouse_code_needed');
    expect((await stop('JOURNAL')).body.code).toBe('series_always_on');
  });
});
