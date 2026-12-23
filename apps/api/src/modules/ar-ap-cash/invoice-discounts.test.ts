import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { TestData, call, integrationEnabled, login, startApp, type TestTenant } from '../../test/fixtures.js';
import { invoiceTotals } from './invoice-drafts.js';

describe('invoice totals with a discount', () => {
  it('takes the discount off quantity x price before tax', () => {
    const t = invoiceTotals([{ quantity: '4', unitPrice: '50', discountAmount: '20', taxAmount: '18' }, { quantity: '1', unitPrice: '10', taxAmount: '0' }]);
    expect([t.subtotal, t.taxAmount, t.total].map(String)).toEqual(['190', '18', '208']);
  });
});

/**
 * A discount on a customer invoice line: an amount off quantity x unit price, before tax. The line
 * total is net of it, so the posting credits income with the discounted amount.
 */
describe.skipIf(!integrationEnabled)('discounts on customer invoice lines', () => {
  let app: FastifyInstance;
  let data: TestData;
  let T: TestTenant;
  let clerk: string;
  let director: string;
  const accounts: Record<string, string> = {};
  let customerId: string;
  let supplierId: string;

  const path = (p: string) => `/entities/${T.entityId}/${p}`;
  const body = (kind: 'ar' | 'ap', lines: Array<Record<string, unknown>>) => ({
    ...(kind === 'ar' ? { customerId, arAccountId: accounts['1100'] } : { supplierId, apAccountId: accounts['2100'] }),
    invoiceNumber: `DS-${randomUUID().slice(0, 8)}`, invoiceDate: '2026-12-10', dueDate: '2027-01-09', currency: 'USD',
    taxAccountId: accounts['2200'], lines,
  });
  const draft = (kind: 'ar' | 'ap', lines: Array<Record<string, unknown>>) =>
    call(app, 'POST', path(`${kind}-invoices`), { token: clerk, body: { ...body(kind, lines), idempotencyKey: randomUUID() } });

  beforeAll(async () => {
    app = await startApp();
    data = new TestData();
    T = await data.tenant('invoice-discounts');
    clerk = (await login(app, (await data.user('ds-clerk', { tenant: T, role: 'tenant_admin' })).email)).accessToken;
    director = (await login(app, (await data.user('ds-director', { tenant: T, role: 'finance_director' })).email)).accessToken;
    const coa = (await data.owner.query(`INSERT INTO chart_of_accounts (legal_entity_id, name) VALUES ($1, 'Discounts') RETURNING id`, [T.entityId])).rows[0].id;
    for (const [code, type, balance] of [
      ['1100', 'ASSET', 'DEBIT'], ['2100', 'LIABILITY', 'CREDIT'], ['2200', 'LIABILITY', 'CREDIT'], ['4000', 'REVENUE', 'CREDIT'], ['6000', 'EXPENSE', 'DEBIT'],
    ] as const) {
      accounts[code] = (await data.owner.query(
        `INSERT INTO account (chart_of_accounts_id, code, name_en, name_ar, account_type, normal_balance, active_from)
         VALUES ($1, $2, $2, $2, $3, $4, '2026-01-01') RETURNING id`, [coa, code, type, balance]
      )).rows[0].id;
    }
    customerId = (await call(app, 'POST', path('customers'), { token: clerk, body: { code: 'C1', name: 'Customer', accountId: accounts['1100'] } })).body.id;
    supplierId = (await call(app, 'POST', path('suppliers'), { token: clerk, body: { code: 'S1', name: 'Supplier', accountId: accounts['2100'] } })).body.id;
  });

  afterAll(async () => {
    await data?.cleanup();
    await app?.close();
  });

  it('keeps the discount on the line, totals net of it, and posts the discounted income', async () => {
    const sale = await draft('ar', [
      { quantity: 4, unitPrice: 50, discountAmount: 20, taxAmount: 18, accountId: accounts['4000'] },
      { unitPrice: 10, accountId: accounts['4000'] },
    ]);
    expect(sale.status).toBe(201);
    const read = await call(app, 'GET', path(`ar-invoices/${sale.body.id}`), { token: clerk });
    expect(read.body.lines.map((l: Record<string, string>) => [l['discountAmount'], l['lineTotal']])).toEqual([['20.0000', '198.0000'], [undefined, '10.0000']]);
    expect([read.body.subtotal, read.body.taxAmount, read.body.total].map(Number)).toEqual([190, 18, 208]);

    // Editing the draft changes it; the editor can't post, so another approver does.
    const edited = await call(app, 'PUT', path(`ar-invoices/${sale.body.id}`), { token: clerk, body: body('ar', [
      { quantity: 4, unitPrice: 50, discountAmount: 30, taxAmount: 17, accountId: accounts['4000'] },
    ]) });
    expect(edited.status).toBe(200);
    const again = await call(app, 'GET', path(`ar-invoices/${sale.body.id}`), { token: clerk });
    expect(again.body.lines[0]).toMatchObject({ discountAmount: '30.0000', lineTotal: '187.0000' });

    const posted = await call(app, 'POST', path(`ar-invoices/${sale.body.id}/post`), { token: director, body: {} });
    expect(posted.status).toBe(200);
    const journalId = (await data.owner.query('SELECT journal_id FROM ar_invoice WHERE id = $1', [sale.body.id])).rows[0].journal_id;
    const lines = (await data.owner.query(
      `SELECT a.code, l.debit_func::text AS debit, l.credit_func::text AS credit
       FROM journal_line l JOIN account a ON a.id = l.account_id WHERE l.journal_id = $1 ORDER BY l.line_number`, [journalId]
    )).rows;
    expect(lines).toEqual(expect.arrayContaining([
      { code: '1100', debit: '187.0000', credit: '0.0000' },
      { code: '4000', debit: '0.0000', credit: '170.0000' },
      { code: '2200', debit: '0.0000', credit: '17.0000' },
    ]));
  });

  it('refuses a discount above the line, and any on a supplier invoice', async () => {
    const over = await draft('ar', [
      { unitPrice: 10, accountId: accounts['4000'] },
      { quantity: 2, unitPrice: 5, discountAmount: 10.01, accountId: accounts['4000'] },
    ]);
    expect(over.status).toBe(400);
    expect(over.body).toMatchObject({ code: 'invoice_discount_exceeds_line', details: { line: 2 } });

    const whole = await draft('ar', [{ unitPrice: 10, accountId: accounts['4000'] }, { quantity: 2, unitPrice: 5, discountAmount: 10, accountId: accounts['4000'] }]);
    expect(whole.status).toBe(201);

    const supplier = await draft('ap', [{ unitPrice: 100, discountAmount: 5, accountId: accounts['6000'] }]);
    expect(supplier.status).toBe(400);
    expect(supplier.body).toMatchObject({ code: 'invoice_discount_customer_only', details: { line: 1 } });
    expect((await draft('ap', [{ unitPrice: 100, discountAmount: 0, accountId: accounts['6000'] }])).status).toBe(201);
  });
});
