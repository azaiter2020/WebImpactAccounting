import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { TestData, call, integrationEnabled, login, startApp, type TestTenant } from '../../test/fixtures.js';
import { forecastBuckets, lowestPoint, projectedInvoices } from './cash-forecast.js';

describe('forecast buckets', () => {
  it('puts past-due first, then each week, then later, with the running balance', () => {
    const buckets = forecastBuckets('100', '2026-12-20', 2, [
      { date: '2026-12-01', amount: '10', direction: 'in' },
      { date: '2026-12-20', amount: '50', direction: 'out' },
      { date: '2026-12-26', amount: '5', direction: 'in' },
      { date: '2026-12-27', amount: '200', direction: 'out', run: true },
      { date: '2027-03-01', amount: '1000', direction: 'in' },
    ]);
    expect(buckets.map((b) => [b.kind, b.from, b.to, b.receipts, b.payments, b.paymentRuns, b.closing])).toEqual([
      ['overdue', null, '2026-12-19', '10.0000', '0.0000', '0.0000', '110.0000'],
      ['week', '2026-12-20', '2026-12-26', '5.0000', '50.0000', '0.0000', '65.0000'],
      ['week', '2026-12-27', '2027-01-02', '0.0000', '200.0000', '200.0000', '-135.0000'],
      ['later', '2027-01-03', null, '1000.0000', '0.0000', '0.0000', '865.0000'],
    ]);
    expect(lowestPoint('100', buckets)).toEqual({ closing: '-135.0000', from: '2026-12-27' });
    expect(lowestPoint('-5', [])).toEqual({ closing: '-5.0000', from: null });
  });
});

describe('recurring invoices still to be made', () => {
  const template = { kind: 'AR' as const, frequency: 'MONTHLY' as const, day_of_month: 31, due_days: 10, next_date: '2027-01-31', end_date: null,
    lines: [{ quantity: '2', unitPrice: '100', taxAmount: '11' }] };
  it('projects each invoice to its due date within the horizon, at the template total', () => {
    expect(projectedInvoices(template, '2027-04-30')).toEqual([
      { date: '2027-02-10', amount: '211.0000', direction: 'in', recurring: true },
      { date: '2027-03-10', amount: '211.0000', direction: 'in', recurring: true },
      { date: '2027-04-10', amount: '211.0000', direction: 'in', recurring: true },
    ]);
    // A schedule that ends, a supplier invoice, a line saved without quantity or tax.
    expect(projectedInvoices({ ...template, kind: 'AP', end_date: '2027-02-28', lines: [{ unitPrice: 50 }] as never }, '2027-12-31'))
      .toEqual([{ date: '2027-02-10', amount: '50.0000', direction: 'out', recurring: true }, { date: '2027-03-10', amount: '50.0000', direction: 'out', recurring: true }]);
    expect(projectedInvoices({ ...template, next_date: null }, '2027-12-31')).toEqual([]);
    expect(projectedInvoices({ ...template, lines: [] }, '2027-12-31')).toEqual([]);
  });
});

describe.skipIf(!integrationEnabled)('cash forecast', () => {
  let app: FastifyInstance;
  let data: TestData;
  let T: TestTenant;
  let admin: string;
  let poster: string;
  let clerk: string;
  const acc: Record<string, string> = {};
  let customerId: string;
  let supplierId: string;
  let bank: string;

  const path = (p: string) => `/entities/${T.entityId}/${p}`;
  const invoice = async (kind: 'ar' | 'ap', dueDate: string, amount: number) => {
    const created = await call(app, 'POST', path(`${kind}-invoices`), {
      token: admin,
      body: {
        ...(kind === 'ar' ? { customerId, arAccountId: acc.receivable } : { supplierId, apAccountId: acc.payable }),
        invoiceNumber: `CF-${randomUUID().slice(0, 8)}`, invoiceDate: '2026-12-01', dueDate, currency: 'USD', idempotencyKey: randomUUID(),
        lines: [{ quantity: 1, unitPrice: amount, accountId: kind === 'ar' ? acc.revenue : acc.expense }],
      },
    });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    expect((await call(app, 'POST', path(`${kind}-invoices/${created.body.id}/post`), { token: poster, body: {} })).status).toBe(200);
    return created.body.id as string;
  };

  beforeAll(async () => {
    app = await startApp();
    data = new TestData();
    T = await data.tenant('cash-forecast');
    admin = (await login(app, (await data.user('cf-admin', { tenant: T, role: 'tenant_admin' })).email)).accessToken;
    poster = (await login(app, (await data.user('cf-poster', { tenant: T, role: 'tenant_admin' })).email)).accessToken;
    clerk = (await login(app, (await data.user('cf-clerk', { tenant: T, role: 'ar_clerk' })).email)).accessToken;
    const coa = (await data.owner.query(`INSERT INTO chart_of_accounts (legal_entity_id, name) VALUES ($1, 'Forecast test') RETURNING id`, [T.entityId])).rows[0].id;
    for (const [key, code, type, normal] of [
      ['bank', '1000', 'ASSET', 'DEBIT'], ['receivable', '1100', 'ASSET', 'DEBIT'], ['payable', '2100', 'LIABILITY', 'CREDIT'],
      ['revenue', '4000', 'REVENUE', 'CREDIT'], ['expense', '6000', 'EXPENSE', 'DEBIT'],
    ] as const) {
      acc[key] = (await data.owner.query(
        `INSERT INTO account (chart_of_accounts_id, code, name_en, name_ar, account_type, normal_balance, active_from)
         VALUES ($1, $2, $2, $2, $3, $4, '2026-01-01') RETURNING id`, [coa, code, type, normal]
      )).rows[0].id;
    }
    customerId = (await data.owner.query(
      `INSERT INTO customer (tenant_id, legal_entity_id, code, name, account_id) VALUES ($1, $2, 'C', 'C', $3) RETURNING id`, [T.tenantId, T.entityId, acc.receivable]
    )).rows[0].id;
    supplierId = (await data.owner.query(
      `INSERT INTO supplier (tenant_id, legal_entity_id, code, name, account_id) VALUES ($1, $2, 'S', 'S', $3) RETURNING id`, [T.tenantId, T.entityId, acc.payable]
    )).rows[0].id;
    bank = (await call(app, 'POST', path('cash-accounts'), {
      token: admin, body: { code: 'B-USD', name: 'Bank', accountType: 'BANK', currency: 'USD', glAccountId: acc.bank },
    })).body.id;
  });

  afterAll(async () => {
    await data?.owner.query('DELETE FROM recurring_invoice WHERE legal_entity_id = $1', [T?.entityId]);
    await data?.cleanup();
    await app?.close();
  });

  it('starts from the bank balance and adds what is due in and out, draft runs on their date', async () => {
    const a = await invoice('ar', '2026-12-10', 100);
    const receipt = await call(app, 'POST', path('ar-receipts'), {
      token: admin,
      body: {
        customerId, receiptNumber: `R-${randomUUID().slice(0, 6)}`, receiptDate: '2026-12-15', currency: 'USD', amount: 30,
        paymentMethod: 'BANK_TRANSFER', cashAccountId: bank, allocations: [{ invoiceId: a, amount: 30 }], idempotencyKey: randomUUID(),
      },
    });
    expect(receipt.status, JSON.stringify(receipt.body)).toBe(201);
    await invoice('ar', '2026-12-22', 200);
    await invoice('ap', '2026-12-28', 50);
    const q = await invoice('ap', '2026-12-21', 80);
    await invoice('ar', '2027-06-01', 40);
    const run = await call(app, 'POST', path('ap-payment-runs'), {
      token: admin,
      body: {
        runNumber: 'CF-RUN', paymentDate: '2026-12-24', cashAccountId: bank, paymentMethod: 'BANK_TRANSFER',
        lines: [{ invoiceId: q, amount: 60 }], idempotencyKey: randomUUID(),
      },
    });
    expect(run.status, JSON.stringify(run.body)).toBe(201);

    // A journal and its reversal cancel out: both count, though the first is no longer POSTED.
    await data.reversedPair(T, '2026-12-16', [[acc.bank!, 500, 0], [acc.revenue!, 0, 500]]);

    const res = await call(app, 'GET', path('reports/cash-forecast?asOf=2026-12-20&weeks=4'), { token: admin });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const f = res.body;
    expect(f).toMatchObject({ currency: 'USD', baseCurrency: 'USD', weeks: 4, currencies: ['USD'] });
    expect(f.opening).toEqual({ total: '30.0000', accounts: [{ codes: ['B-USD'], names: ['Bank'], balance: '30.0000' }] });
    expect(f.buckets.map((b: { kind: string; receipts: string; payments: string; paymentRuns: string; closing: string }) =>
      [b.kind, b.receipts, b.payments, b.paymentRuns, b.closing])).toEqual([
      ['overdue', '70.0000', '0.0000', '0.0000', '100.0000'],
      ['week', '200.0000', '80.0000', '60.0000', '220.0000'],
      ['week', '0.0000', '50.0000', '0.0000', '170.0000'],
      ['week', '0.0000', '0.0000', '0.0000', '170.0000'],
      ['week', '0.0000', '0.0000', '0.0000', '170.0000'],
      ['later', '40.0000', '0.0000', '0.0000', '210.0000'],
    ]);
    expect(f.lowest).toEqual({ closing: '30.0000', from: null });

    // Before the receipt, the bank had nothing.
    expect((await call(app, 'GET', path('reports/cash-forecast?asOf=2026-12-14&weeks=1'), { token: admin })).body.opening.total).toBe('0.0000');
    // Another currency has its own, empty, forecast.
    expect((await call(app, 'GET', path('reports/cash-forecast?asOf=2026-12-20&currency=eur'), { token: admin })).body)
      .toMatchObject({ currency: 'EUR', opening: { total: '0.0000', accounts: [] } });
    expect((await call(app, 'GET', path('reports/cash-forecast?asOf=2026-12-20'), { token: clerk })).status).toBe(403);
  });

  it('counts recurring invoices: drafts made and invoices active templates will make, within the weeks shown', async () => {
    await data.currencies(T, 'EUR');
    const template = async (kind: 'ar' | 'ap', body: Record<string, unknown>) => {
      const created = await call(app, 'POST', path(kind === 'ar' ? 'recurring-invoices' : 'recurring-supplier-invoices'), {
        token: admin,
        body: {
          code: `CF-${kind}-${randomUUID().slice(0, 4)}`, name: 'Forecast', partyId: kind === 'ar' ? customerId : supplierId, startDate: '2027-01-01', ...body,
        },
      });
      expect(created.status, JSON.stringify(created.body)).toBe(201);
      return created.body as { id: string; version: number };
    };
    const rent = await template('ar', {
      frequency: 'MONTHLY', dayOfMonth: 5, dueDays: 10,
      template: { currency: 'EUR', arAccountId: acc.receivable, taxAccountId: acc.payable, lines: [{ quantity: 2, unitPrice: 100, taxAmount: 11, accountId: acc.revenue }] },
    });
    await template('ap', {
      frequency: 'QUARTERLY', dayOfMonth: 15, dueDays: 0,
      template: { currency: 'EUR', apAccountId: acc.payable, lines: [{ unitPrice: 500, accountId: acc.expense }] },
    });
    const paused = await template('ap', {
      frequency: 'MONTHLY', dayOfMonth: 1, dueDays: 0,
      template: { currency: 'EUR', apAccountId: acc.payable, lines: [{ unitPrice: 9999, accountId: acc.expense }] },
    });
    expect((await call(app, 'POST', path(`recurring-supplier-invoices/${paused.id}/pause`), { token: admin, body: { expectedVersion: paused.version } })).status).toBe(200);
    // January's invoice is made now: a draft, due 15 January; the template moves on to February.
    const made = await call(app, 'POST', path(`recurring-invoices/${rent.id}/run`), { token: admin, body: { expectedVersion: rent.version } });
    expect(made.status, JSON.stringify(made.body)).toBe(200);

    const f = (await call(app, 'GET', path('reports/cash-forecast?asOf=2027-01-01&weeks=8&currency=EUR'), { token: admin })).body;
    const moving = f.buckets.filter((b: { receipts: string; payments: string }) => b.receipts !== '0.0000' || b.payments !== '0.0000')
      .map((b: { from: string; receipts: string; payments: string; recurringReceipts: string; recurringPayments: string }) =>
        [b.from, b.receipts, b.recurringReceipts, b.payments, b.recurringPayments]);
    expect(moving).toEqual([
      // The draft (due 15 January) and the quarterly supplier invoice of 15 January.
      ['2027-01-15', '211.0000', '211.0000', '500.0000', '500.0000'],
      // February's, still to be made; March's (due 15 March) and April's supplier invoice fall after the 8 weeks.
      ['2027-02-12', '211.0000', '211.0000', '0.0000', '0.0000'],
    ]);
    expect(f.currencies).toContain('EUR');
    expect((await call(app, 'GET', path('reports/cash-forecast?asOf=2027-01-01&currency=USD'), { token: admin })).body.currencies).toEqual(['EUR', 'USD']);
  });
});
