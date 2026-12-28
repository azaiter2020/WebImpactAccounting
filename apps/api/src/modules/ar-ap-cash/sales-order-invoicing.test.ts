import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { TestData, call, integrationEnabled, login, startApp, type TestTenant } from '../../test/fixtures.js';

/**
 * Customer invoices that bill sales orders. Before this, nothing tied an
 * invoice to the order it billed: an order could be invoiced twice over, by
 * another customer, or after it was cancelled, and no one could see what was
 * still to invoice.
 */
describe.skipIf(!integrationEnabled)('invoicing sales orders', () => {
  let app: FastifyInstance;
  let data: TestData;
  let T: TestTenant;
  let token: string;
  const acc: Record<string, string> = {};
  let customer: string;
  let otherCustomer: string;
  let supplier: string;
  let item: string;
  let orderId: string;
  let lineIds: string[];

  const path = (rest: string) => `/entities/${T.entityId}/${rest}`;
  const invoice = (lines: Array<Record<string, unknown>>, extra: Record<string, unknown> = {}) => call(app, 'POST', path('ar-invoices'), {
    token,
    body: {
      customerId: customer, arAccountId: acc.receivable, invoiceNumber: `INV-${randomUUID().slice(0, 8)}`, invoiceDate: '2026-12-10', dueDate: '2026-12-31',
      currency: 'USD', idempotencyKey: randomUUID(), lines, ...extra,
    },
  });
  const bill = (index: number, quantity: number, extra: Record<string, unknown> = {}) =>
    ({ quantity, unitPrice: 10, accountId: acc.revenue, salesOrderLineId: lineIds[index], ...extra });
  const order = async () => (await call(app, 'GET', path(`sales-orders/${orderId}`), { token })).body;

  beforeAll(async () => {
    app = await startApp();
    data = new TestData();
    T = await data.tenant('so-inv');
    token = (await login(app, (await data.user('so-inv-admin', { tenant: T, role: 'tenant_admin' })).email)).accessToken;
    const coa = (await data.owner.query(`INSERT INTO chart_of_accounts (legal_entity_id, name) VALUES ($1, 'SO') RETURNING id`, [T.entityId])).rows[0].id;
    for (const [key, code, type, normal] of [
      ['receivable', '1100', 'ASSET', 'DEBIT'], ['payable', '2100', 'LIABILITY', 'CREDIT'], ['revenue', '4000', 'REVENUE', 'CREDIT'], ['expense', '6000', 'EXPENSE', 'DEBIT'],
    ] as const) {
      acc[key] = (await data.owner.query(
        `INSERT INTO account (chart_of_accounts_id, code, name_en, name_ar, account_type, normal_balance, active_from)
         VALUES ($1, $2, $2, $2, $3, $4, '2026-01-01') RETURNING id`, [coa, code, type, normal]
      )).rows[0].id;
    }
    const party = async (table: string, code: string, account: string) => (await data.owner.query(
      `INSERT INTO ${table} (tenant_id, legal_entity_id, code, name, account_id) VALUES ($1, $2, $3, $3, $4) RETURNING id`, [T.tenantId, T.entityId, code, account]
    )).rows[0].id as string;
    customer = await party('customer', 'C-1', acc.receivable!);
    otherCustomer = await party('customer', 'C-2', acc.receivable!);
    supplier = await party('supplier', 'S-1', acc.payable!);
    item = (await call(app, 'POST', path('items'), { token, body: { code: 'BOX', name: 'Box', baseUomCode: 'EA', salesAccountId: acc.revenue } })).body.id;
    const made = await call(app, 'POST', path('sales-orders'), {
      token, body: { customerId: customer, orderNumber: 'SO-1', orderDate: '2026-12-01', currency: 'USD', idempotencyKey: randomUUID(),
        lines: [{ itemId: item, quantity: 5, unitPrice: 10, discountAmount: 5, taxAmount: 2 }, { itemId: item, quantity: 2, unitPrice: 3 }] },
    });
    expect(made.status, JSON.stringify(made.body)).toBe(201);
    orderId = made.body.id;
    lineIds = (await order()).lines.map((l: { id: string }) => l.id);
  });

  afterAll(async () => {
    await data?.cleanup();
    await app?.close();
  });

  it('shows each order line with its item\'s sales account and nothing invoiced yet', async () => {
    expect((await order()).lines).toEqual([
      expect.objectContaining({ id: lineIds[0], sales_account_id: acc.revenue, invoiced_quantity: '0.000000' }),
      expect.objectContaining({ id: lineIds[1], invoiced_quantity: '0.000000' }),
    ]);
  });

  it('bills an order line up to what was ordered, counting drafts, and names the order on the invoice', async () => {
    const first = await invoice([bill(0, 3)]);
    expect(first.status, JSON.stringify(first.body)).toBe(201);
    expect((await order()).lines[0].invoiced_quantity).toBe('3.000000');
    const detail = await call(app, 'GET', path(`ar-invoices/${first.body.id}`), { token });
    // The line takes the order line's item.
    expect(detail.body.lines[0]).toMatchObject({ salesOrderLineId: lineIds[0], salesOrderNumber: 'SO-1', itemId: item, itemCode: 'BOX' });

    const over = await invoice([bill(0, 3)]);
    expect(over.status).toBe(409);
    expect(over.body).toMatchObject({ code: 'sales_order_over_invoiced', details: { line: 1, order: 'SO-1', orderLine: 1, remaining: '2' } });

    // The draft's own lines are not counted against it when it is changed.
    const edited = await call(app, 'PUT', path(`ar-invoices/${first.body.id}`), {
      token, body: { customerId: customer, arAccountId: acc.receivable, invoiceNumber: first.body.invoice_number, invoiceDate: '2026-12-10', dueDate: '2026-12-31',
        currency: 'USD', lines: [bill(0, 5)] },
    });
    expect(edited.status, JSON.stringify(edited.body)).toBe(200);
    expect((await order()).lines[0].invoiced_quantity).toBe('5.000000');
  });

  it('refuses another customer, a line billed twice on one invoice, a supplier invoice and an unknown line', async () => {
    expect((await invoice([bill(1, 1)], { customerId: otherCustomer })).body).toMatchObject({ code: 'sales_order_other_customer', details: { line: 1, order: 'SO-1' } });
    expect((await invoice([bill(1, 1), bill(1, 1)])).body).toMatchObject({ code: 'sales_order_line_repeated', details: { line: 2 } });
    expect((await invoice([bill(1, 1, { salesOrderLineId: randomUUID() })])).body.code).toBe('order_line_not_found');
    const lid = (await call(app, 'POST', path('items'), { token, body: { code: 'LID', name: 'Lid', baseUomCode: 'EA' } })).body.id;
    expect((await invoice([bill(1, 1, { itemId: lid })])).body).toMatchObject({ code: 'invoice_line_other_item', details: { line: 1 } });
    const ap = await call(app, 'POST', path('ap-invoices'), {
      token, body: { supplierId: supplier, apAccountId: acc.payable, invoiceNumber: 'AP-1', invoiceDate: '2026-12-10', dueDate: '2026-12-31', currency: 'USD',
        idempotencyKey: randomUUID(), lines: [{ quantity: 1, unitPrice: 1, accountId: acc.expense, salesOrderLineId: lineIds[1] }] },
    });
    expect(ap.status).toBe(400);
    expect(ap.body.code).toBe('sales_order_customer_only');
  });

  it('keeps an invoiced order as it is: no change, no cancel, only close, then nothing more is billed', async () => {
    const stop = (action: string) => call(app, 'POST', path(`sales-orders/${orderId}/${action}`), { token, body: {} });
    const change = await call(app, 'PUT', path(`sales-orders/${orderId}`), {
      token, body: { customerId: customer, orderNumber: 'SO-1', orderDate: '2026-12-01', currency: 'USD', lines: [{ itemId: item, quantity: 9, unitPrice: 1 }] },
    });
    expect(change.status).toBe(409);
    expect(change.body.code).toBe('order_invoiced_fixed');
    expect((await stop('cancel')).body).toMatchObject({ code: 'order_partly_invoiced', details: { number: 'SO-1' } });
    expect((await stop('close')).body.status).toBe('CLOSED');
    const late = await invoice([bill(1, 1)]);
    expect(late.status).toBe(409);
    expect(late.body).toMatchObject({ code: 'order_not_open', details: { number: 'SO-1', status: 'CLOSED' } });
  });

  it('closes a sales order only once something is invoiced', async () => {
    const fresh = await call(app, 'POST', path('sales-orders'), {
      token, body: { customerId: customer, orderNumber: 'SO-2', orderDate: '2026-12-01', currency: 'USD', idempotencyKey: randomUUID(), lines: [{ itemId: item, quantity: 1, unitPrice: 1 }] },
    });
    const close = await call(app, 'POST', path(`sales-orders/${fresh.body.id}/close`), { token, body: {} });
    expect(close.status).toBe(409);
    expect(close.body.code).toBe('order_nothing_invoiced');
  });
});
