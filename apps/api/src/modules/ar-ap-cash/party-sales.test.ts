import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { TestData, call, integrationEnabled, login, startApp, type TestTenant } from '../../test/fixtures.js';
import { previousPeriod } from './party-sales.js';

describe('the period before', () => {
  it('is as many days, ending the day before', () => {
    expect(previousPeriod('2026-12-10', '2026-12-19')).toEqual({ from: '2026-11-30', to: '2026-12-09' });
    expect(previousPeriod('2026-03-01', '2026-03-31')).toEqual({ from: '2026-01-29', to: '2026-02-28' });
    expect(previousPeriod('2026-01-01', '2026-01-01')).toEqual({ from: '2025-12-31', to: '2025-12-31' });
  });
});

describe.skipIf(!integrationEnabled)('sales by customer, purchases by supplier', () => {
  let app: FastifyInstance;
  let data: TestData;
  let T: TestTenant;
  let preparer: string;
  let approver: string;
  let buyer: string;
  const acc: Record<string, string> = {};
  let customerId: string;
  let supplierId: string;

  const draftInvoice = (kind: 'ar' | 'ap', date: string, currency: string, amount: number, tax = 0, rate?: number) => call(app, 'POST', `/entities/${T.entityId}/${kind}-invoices`, {
    token: preparer,
    body: {
      ...(kind === 'ar' ? { customerId, arAccountId: acc.receivable } : { supplierId, apAccountId: acc.payable }),
      invoiceNumber: `${kind}-${randomUUID().slice(0, 8)}`, invoiceDate: date, dueDate: '2026-12-31', currency,
      ...(rate ? { exchangeRate: rate } : {}), ...(tax ? { taxAccountId: acc.tax } : {}), idempotencyKey: randomUUID(),
      lines: [{ quantity: 1, unitPrice: amount, taxAmount: tax, accountId: kind === 'ar' ? acc.revenue : acc.expense }],
    },
  });
  const invoice = async (kind: 'ar' | 'ap', date: string, currency: string, amount: number, tax = 0, rate?: number) => {
    const created = await draftInvoice(kind, date, currency, amount, tax, rate);
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    const posted = await call(app, 'POST', `/entities/${T.entityId}/${kind}-invoices/${created.body.id}/post`, { token: approver, body: {} });
    expect(posted.status, JSON.stringify(posted.body)).toBe(200);
    return created.body.id as string;
  };
  const credit = async (invoiceId: string, creditDate: string, amount: number, tax = 0) => {
    const made = await call(app, 'POST', `/entities/${T.entityId}/ar-credit-notes`, {
      token: preparer,
      body: { invoiceId, creditNumber: `CN-${randomUUID().slice(0, 8)}`, creditDate, reason: 'Returned', idempotencyKey: randomUUID(),
        lines: [{ quantity: 1, unitPrice: amount, taxAmount: tax, accountId: acc.revenue }] },
    });
    expect(made.status, JSON.stringify(made.body)).toBe(201);
    expect((await call(app, 'POST', `/entities/${T.entityId}/ar-credit-notes/${made.body.id}/post`, { token: approver, body: {} })).status).toBe(200);
    return made.body.id as string;
  };

  beforeAll(async () => {
    app = await startApp();
    data = new TestData();
    T = await data.tenant('party-sales');
    await data.currencies(T, 'EUR');
    preparer = (await login(app, (await data.user('ps-preparer', { tenant: T, role: 'tenant_admin' })).email)).accessToken;
    approver = (await login(app, (await data.user('ps-approver', { tenant: T, role: 'tenant_admin' })).email)).accessToken;
    buyer = (await login(app, (await data.user('ps-ap', { tenant: T, role: 'ap_clerk' })).email)).accessToken;
    const coa = (await data.owner.query(
      `INSERT INTO chart_of_accounts (legal_entity_id, name) VALUES ($1, 'Sales report test') RETURNING id`, [T.entityId]
    )).rows[0].id;
    for (const [key, code, type, normal] of [
      ['receivable', '1100', 'ASSET', 'DEBIT'], ['payable', '2100', 'LIABILITY', 'CREDIT'], ['tax', '2200', 'LIABILITY', 'CREDIT'],
      ['revenue', '4000', 'REVENUE', 'CREDIT'], ['expense', '6000', 'EXPENSE', 'DEBIT'],
    ] as const) {
      acc[key] = (await data.owner.query(
        `INSERT INTO account (chart_of_accounts_id, code, name_en, name_ar, account_type, normal_balance, active_from)
         VALUES ($1, $2, $2, $2, $3, $4, '2026-01-01') RETURNING id`, [coa, code, type, normal]
      )).rows[0].id;
    }
    customerId = (await data.owner.query(
      `INSERT INTO customer (tenant_id, legal_entity_id, code, name, name_ar, account_id) VALUES ($1, $2, 'PS-C', 'Cedar Foods', 'أرز للأغذية', $3) RETURNING id`,
      [T.tenantId, T.entityId, acc.receivable]
    )).rows[0].id;
    supplierId = (await data.owner.query(
      `INSERT INTO supplier (tenant_id, legal_entity_id, code, name, account_id) VALUES ($1, $2, 'PS-S', 'Box Maker', $3) RETURNING id`,
      [T.tenantId, T.entityId, acc.payable]
    )).rows[0].id;
  });

  afterAll(async () => {
    await data?.cleanup();
    await app?.close();
  });

  it('adds up posted invoices less credit notes per customer, in the company currency, beside the period before', async () => {
    await invoice('ar', '2026-12-05', 'USD', 50);
    const usd = await invoice('ar', '2026-12-12', 'USD', 100, 10);
    await invoice('ar', '2026-12-15', 'EUR', 200, 0, 1.1);
    expect((await draftInvoice('ar', '2026-12-13', 'USD', 999)).status).toBe(201);
    await credit(usd, '2026-12-16', 20, 2);
    // A bad-debt write-off is not a sales return: left out.
    const writeOff = await credit(usd, '2026-12-17', 5);
    // Marked as one directly (a write-off is made through the credit loss screens); the guard on posted credit notes is off for this one statement.
    await data.withoutGuard('ar_credit_note', 'posted_document_immutable', 'UPDATE ar_credit_note SET write_off = true WHERE id = $1', [writeOff]);

    const res = await call(app, 'GET', `/entities/${T.entityId}/customers/sales?from=2026-12-10&to=2026-12-19`, { token: approver });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body).toMatchObject({ from: '2026-12-10', to: '2026-12-19', previousFrom: '2026-11-30', previousTo: '2026-12-09', currency: 'USD' });
    expect(res.body.rows).toEqual([{
      partyId: customerId, code: 'PS-C', name: 'Cedar Foods', nameAr: 'أرز للأغذية',
      invoices: 2, invoiced: '320.0000', credits: 1, credited: '20.0000', net: '300.0000', tax: '8.0000', previousNet: '50.0000', lastInvoice: '2026-12-15',
    }]);
    expect(res.body.totals).toEqual({ invoices: 2, invoiced: '320.0000', credited: '20.0000', net: '300.0000', tax: '8.0000', previousNet: '50.0000' });
    // A customer with sales only before the period still shows, with nothing in it.
    const before = (await call(app, 'GET', `/entities/${T.entityId}/customers/sales?from=2026-12-06&to=2026-12-09`, { token: approver })).body;
    expect(before.rows[0]).toMatchObject({ invoices: 0, net: '0.0000', previousNet: '50.0000' });
  });

  it('adds up supplier invoices the same way, for those who read payables, and refuses a period that is not one', async () => {
    await invoice('ap', '2026-12-11', 'USD', 80, 8);
    const res = await call(app, 'GET', `/entities/${T.entityId}/suppliers/purchases?from=2026-12-10&to=2026-12-19`, { token: buyer });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.rows).toEqual([expect.objectContaining({ code: 'PS-S', invoices: 1, invoiced: '80.0000', credited: '0.0000', net: '80.0000', tax: '8.0000' })]);
    expect((await call(app, 'GET', `/entities/${T.entityId}/customers/sales?from=2026-12-10&to=2026-12-19`, { token: buyer })).status).toBe(403);
    const backwards = await call(app, 'GET', `/entities/${T.entityId}/customers/sales?from=2026-12-19&to=2026-12-10`, { token: approver });
    expect([backwards.status, backwards.body.code]).toEqual([400, 'report_period_invalid']);
    const long = await call(app, 'GET', `/entities/${T.entityId}/customers/sales?from=2010-01-01&to=2026-12-10`, { token: approver });
    expect([long.status, long.body.code]).toEqual([400, 'report_period_too_long']);
  });

  it('adds up invoice and credit note lines per item, lines without an item apart, and refuses an inactive item', async () => {
    const uom = (await data.owner.query(`INSERT INTO uom (tenant_id, legal_entity_id, code, name) VALUES ($1, $2, 'EA', 'Each') RETURNING id`, [T.tenantId, T.entityId])).rows[0].id;
    const item = async (code: string, active = true) => (await data.owner.query(
      `INSERT INTO item (tenant_id, legal_entity_id, code, name, name_ar, base_uom_id, is_active) VALUES ($1, $2, $3, $3, 'صنف', $4, $5) RETURNING id`,
      [T.tenantId, T.entityId, code, uom, active])).rows[0].id as string;
    const [jar, old] = [await item('PS-JAR'), await item('PS-OLD', false)];
    const glass = (await data.owner.query(`INSERT INTO item_category (tenant_id, legal_entity_id, code, name, name_ar) VALUES ($1, $2, 'GLASS', 'Glassware', 'زجاجيات') RETURNING id`, [T.tenantId, T.entityId])).rows[0].id;
    await data.owner.query('UPDATE item SET category_id = $1 WHERE id = $2', [glass, jar]);
    // October open too, away from the December documents above.
    await data.owner.query(
      `INSERT INTO period (fiscal_calendar_id, period_number, start_date, end_date, state)
       SELECT fiscal_calendar_id, 10, '2026-10-01', '2026-10-31', 'OPEN' FROM period WHERE id = $1`, [T.periodId]);
    const sell = async (date: string, lines: Array<Record<string, unknown>>, rate?: number) => {
      const created = await call(app, 'POST', `/entities/${T.entityId}/ar-invoices`, {
        token: preparer,
        body: { customerId, arAccountId: acc.receivable, taxAccountId: acc.tax, invoiceNumber: `IT-${randomUUID().slice(0, 8)}`, invoiceDate: date, dueDate: '2026-12-31',
          currency: rate ? 'EUR' : 'USD', ...(rate ? { exchangeRate: rate } : {}), idempotencyKey: randomUUID(),
          lines: lines.map((l) => ({ accountId: acc.revenue, ...l })) },
      });
      if (created.status !== 201) return created;
      expect((await call(app, 'POST', `/entities/${T.entityId}/ar-invoices/${created.body.id}/post`, { token: approver, body: {} })).status).toBe(200);
      return created;
    };
    await sell('2026-10-05', [{ itemId: jar, quantity: 1, unitPrice: 7 }]);
    const first = await sell('2026-10-12', [{ itemId: jar, quantity: 3, unitPrice: 10, taxAmount: 1 }, { quantity: 1, unitPrice: 5 }]);
    await sell('2026-10-14', [{ itemId: jar, quantity: 1, unitPrice: 20 }], 2);
    const back = await call(app, 'POST', `/entities/${T.entityId}/ar-credit-notes`, {
      token: preparer,
      body: { invoiceId: first.body.id, creditNumber: `CN-${randomUUID().slice(0, 8)}`, creditDate: '2026-10-15', reason: 'Broken', idempotencyKey: randomUUID(),
        lines: [{ itemId: jar, quantity: 1, unitPrice: 10, taxAmount: 1, accountId: acc.revenue }] },
    });
    expect(back.status, JSON.stringify(back.body)).toBe(201);
    expect((await call(app, 'GET', `/entities/${T.entityId}/ar-credit-notes/${back.body.id}`, { token: approver })).body.lines[0]).toMatchObject({ itemId: jar, itemCode: 'PS-JAR' });
    expect((await call(app, 'POST', `/entities/${T.entityId}/ar-credit-notes/${back.body.id}/post`, { token: approver, body: {} })).status).toBe(200);

    const inactive = await sell('2026-10-16', [{ itemId: old, quantity: 1, unitPrice: 1 }]);
    expect([inactive.status, inactive.body.code, inactive.body.details]).toEqual([400, 'item_inactive', { item: 'PS-OLD' }]);

    // Goods out and back, at the value the stock records booked (their journals are not this report's concern).
    const author = (await data.owner.query('SELECT created_by FROM ar_invoice WHERE legal_entity_id = $1 LIMIT 1', [T.entityId])).rows[0].created_by;
    const moved = (itemId: string, type: 'ISSUE' | 'RETURN', date: string, quantity: number, value: number) => data.owner.query(
      `INSERT INTO inventory_movement (tenant_id, legal_entity_id, movement_number, movement_date, movement_type, item_id, quantity, unit_cost,
         quantity_change, value_change, idempotency_key, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $3, $11)`,
      [T.tenantId, T.entityId, `MV-${randomUUID().slice(0, 8)}`, date, type, itemId, quantity, value / quantity,
        type === 'ISSUE' ? -quantity : quantity, type === 'ISSUE' ? -value : value, author]);
    await moved(jar, 'ISSUE', '2026-10-05', 1, 4);
    await moved(jar, 'ISSUE', '2026-10-13', 4, 24);
    await moved(jar, 'RETURN', '2026-10-15', 1, 6);
    await moved(old, 'ISSUE', '2026-10-12', 1, 3);

    const res = await call(app, 'GET', `/entities/${T.entityId}/customers/sales-by-item?from=2026-10-10&to=2026-10-19`, { token: approver });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.rows).toEqual([
      { itemId: jar, category: { code: 'GLASS', name: 'Glassware', nameAr: 'زجاجيات' }, code: 'PS-JAR', name: 'PS-JAR', nameAr: 'صنف', invoices: 2, quantity: '4.0000', invoiced: '70.0000', creditedQuantity: '1.0000',
        credited: '10.0000', net: '60.0000', previousNet: '7.0000', cost: '18.0000', previousCost: '4.0000' },
      // Delivered, not yet invoiced: its cost shows, against no sales.
      { itemId: old, category: null, code: 'PS-OLD', name: 'PS-OLD', nameAr: 'صنف', invoices: 0, quantity: '0.0000', invoiced: '0.0000', creditedQuantity: '0.0000',
        credited: '0.0000', net: '0.0000', previousNet: '0.0000', cost: '3.0000', previousCost: '0.0000' },
      { itemId: null, category: null, code: null, name: null, nameAr: null, invoices: 1, quantity: '1.0000', invoiced: '5.0000', creditedQuantity: '0.0000',
        credited: '0.0000', net: '5.0000', previousNet: '0.0000', cost: '0.0000', previousCost: '0.0000' },
    ]);
    expect(res.body.totals).toEqual({ invoiced: '75.0000', credited: '10.0000', net: '65.0000', previousNet: '7.0000', cost: '21.0000', previousCost: '4.0000' });
    // Purchases carry no cost of their own.
    const bought = (await call(app, 'GET', `/entities/${T.entityId}/suppliers/purchases-by-item?from=2026-10-10&to=2026-10-19`, { token: buyer })).body;
    expect([bought.rows, bought.totals.cost]).toEqual([[], null]);
    expect((await call(app, 'GET', `/entities/${T.entityId}/customers/sales-by-item?from=2026-10-10&to=2026-10-19`, { token: buyer })).status).toBe(403);

    // One item by customer; lines without an item likewise; an item of no one's 404.
    const one = await call(app, 'GET', `/entities/${T.entityId}/customers/sales-by-item/${jar}?from=2026-10-10&to=2026-10-19`, { token: approver });
    expect(one.status, JSON.stringify(one.body)).toBe(200);
    expect(one.body.item).toEqual({ id: jar, code: 'PS-JAR', name: 'PS-JAR', nameAr: 'صنف' });
    expect(one.body.rows).toEqual([{ partyId: customerId, code: 'PS-C', name: 'Cedar Foods', nameAr: 'أرز للأغذية', invoices: 2, quantity: '4.0000', invoiced: '70.0000',
      creditedQuantity: '1.0000', credited: '10.0000', net: '60.0000', previousNet: '7.0000' }]);
    expect(one.body.totals).toEqual({ quantity: '4.0000', invoiced: '70.0000', credited: '10.0000', net: '60.0000', previousNet: '7.0000' });
    const none = (await call(app, 'GET', `/entities/${T.entityId}/customers/sales-by-item/none?from=2026-10-10&to=2026-10-19`, { token: approver })).body;
    expect([none.item, none.rows.map((r: { net: string }) => r.net)]).toEqual([null, ['5.0000']]);
    const missing = await call(app, 'GET', `/entities/${T.entityId}/customers/sales-by-item/${randomUUID()}?from=2026-10-10&to=2026-10-19`, { token: approver });
    expect([missing.status, missing.body.code]).toEqual([404, 'item_not_found']);
  });
});
