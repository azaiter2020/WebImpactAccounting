import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { TestData, call, integrationEnabled, login, startApp, type TestTenant } from '../../test/fixtures.js';
import { taxFacts } from '../organization/close-tax.js';

type Line = { amount: number; tax?: number; code?: string };

/** The tax summary worked out from posted invoices and credit notes, each test in a month of its own. */
describe.skipIf(!integrationEnabled)('tax summary from posted documents', () => {
  let app: FastifyInstance;
  let data: TestData;
  let T: TestTenant;
  let preparer: string;
  let approver: string;
  let customerId: string;
  let supplierId: string;
  const acc: Record<string, string> = {};
  const code: Record<string, string> = {};

  const lines = (kind: 'ar' | 'ap', list: Line[], credit = false) => list.map((l) => ({
    quantity: 1, unitPrice: l.amount, taxAmount: l.tax ?? 0, accountId: kind === 'ar' ? acc.revenue : acc.expense, ...(l.code && !credit ? { taxCodeId: code[l.code] } : {}),
  }));
  const draft = async (kind: 'ar' | 'ap', date: string, list: Line[], currency = 'USD', rate?: number) => {
    const res = await call(app, 'POST', `/entities/${T.entityId}/${kind}-invoices`, {
      token: preparer,
      body: {
        ...(kind === 'ar' ? { customerId, arAccountId: acc.receivable } : { supplierId, apAccountId: acc.payable }),
        invoiceNumber: `${kind}-${randomUUID().slice(0, 8)}`, invoiceDate: date, dueDate: '2026-12-31', currency, ...(rate ? { exchangeRate: rate } : {}),
        taxAccountId: acc.tax, idempotencyKey: randomUUID(), lines: lines(kind, list),
      },
    });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    return res.body.id as string;
  };
  const posted = async (kind: 'ar' | 'ap', date: string, list: Line[], currency?: string, rate?: number) => {
    const id = await draft(kind, date, list, currency, rate);
    const res = await call(app, 'POST', `/entities/${T.entityId}/${kind}-invoices/${id}/post`, { token: approver, body: {} });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return id;
  };
  const credit = async (kind: 'ar' | 'ap', invoiceId: string, creditDate: string, list: Line[]) => {
    const made = await call(app, 'POST', `/entities/${T.entityId}/${kind}-credit-notes`, {
      token: preparer, body: { invoiceId, creditNumber: `CN-${randomUUID().slice(0, 8)}`, creditDate, reason: 'Returned', lines: lines(kind, list, true), idempotencyKey: randomUUID() },
    });
    expect(made.status, JSON.stringify(made.body)).toBe(201);
    const res = await call(app, 'POST', `/entities/${T.entityId}/${kind}-credit-notes/${made.body.id}/post`, { token: approver, body: {} });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return made.body.id as string;
  };
  const summary = async (month: string) => {
    const from = `${month}-01`;
    const to = `${month}-28`;
    const res = await call(app, 'GET', `/entities/${T.entityId}/tax-summary?dateFrom=${from}&dateTo=${to}`, { token: approver });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    // Whatever the period, the totals are the period close's own.
    const total = (direction: string) => Number(res.body.summary.find((r: { direction: string }) => r.direction === direction)?.tax_amount ?? 0);
    const facts = await taxFacts(data.owner, T.entityId, from, to);
    const byHand = (direction: string) => Number(facts.transactions.find((t) => t.direction === direction)?.tax ?? 0);
    return { ...res.body, agrees: total('OUTPUT') === Number(facts.outputTax) + byHand('OUTPUT') && total('INPUT') === Number(facts.inputTax) + byHand('INPUT') };
  };
  const byCode = (body: { byCode: Array<Record<string, unknown>> }) =>
    body.byCode.map((r) => [r.direction, r.tax_code, Number(r.taxable_amount), Number(r.tax_amount), r.transactions]);

  beforeAll(async () => {
    app = await startApp();
    data = new TestData();
    T = await data.tenant('tax-summary');
    await data.currencies(T, 'EUR');
    preparer = (await login(app, (await data.user('ts-preparer', { tenant: T, role: 'tenant_admin' })).email)).accessToken;
    approver = (await login(app, (await data.user('ts-approver', { tenant: T, role: 'tenant_admin' })).email)).accessToken;
    const coa = (await data.owner.query(`INSERT INTO chart_of_accounts (legal_entity_id, name) VALUES ($1, 'Tax summary') RETURNING id`, [T.entityId])).rows[0].id;
    for (const [key, number, type, normal] of [
      ['receivable', '1100', 'ASSET', 'DEBIT'], ['payable', '2100', 'LIABILITY', 'CREDIT'], ['tax', '2200', 'LIABILITY', 'CREDIT'],
      ['revenue', '4000', 'REVENUE', 'CREDIT'], ['expense', '6000', 'EXPENSE', 'DEBIT'],
    ] as const) {
      acc[key] = (await data.owner.query(
        `INSERT INTO account (chart_of_accounts_id, code, name_en, name_ar, account_type, normal_balance, active_from) VALUES ($1, $2, $2, $2, $3, $4, '2026-01-01') RETURNING id`,
        [coa, number, type, normal],
      )).rows[0].id;
    }
    await data.owner.query(
      `INSERT INTO period (fiscal_calendar_id, period_number, start_date, end_date, state)
       SELECT c.id, m, make_date(2026, m, 1), (make_date(2026, m, 1) + interval '1 month - 1 day')::date, 'OPEN'
       FROM fiscal_calendar c, generate_series(1, 6) m WHERE c.legal_entity_id = $1`, [T.entityId]);
    for (const [name, rate, extra] of [['VAT11', 11, { reportingBox: 'B1', recoverability: 'FULL' }], ['VAT5', 5, {}], ['VAT0', 0, { reportingBox: 'B2' }]] as const) {
      const res = await call(app, 'POST', `/entities/${T.entityId}/tax-codes`, { token: approver, body: { code: name, nameEn: name, rate, type: 'VAT', effectiveFrom: '2026-01-01', ...extra } });
      expect(res.status, JSON.stringify(res.body)).toBe(201);
      code[name] = res.body.id;
    }
    const party = async (kind: 'customers' | 'suppliers', accountId: string) => {
      const res = await call(app, 'POST', `/entities/${T.entityId}/${kind}`, { token: approver, body: { code: 'P1', name: 'Party', accountId } });
      expect(res.status, JSON.stringify(res.body)).toBe(201);
      return res.body.id as string;
    };
    customerId = await party('customers', acc.receivable!);
    supplierId = await party('suppliers', acc.payable!);
  });

  afterAll(async () => {
    await app?.close();
    await data?.cleanup();
  });

  it('adds up posted invoices by tax code, in the company currency, and leaves drafts and other months out', async () => {
    await posted('ar', '2026-01-10', [{ amount: 100, tax: 11, code: 'VAT11' }, { amount: 50, code: 'VAT0' }]);
    await posted('ar', '2026-01-12', [{ amount: 200, tax: 22, code: 'VAT11' }], 'EUR', 1.5);
    await posted('ap', '2026-01-15', [{ amount: 40, tax: 4.4, code: 'VAT11' }]);
    await draft('ar', '2026-01-20', [{ amount: 1000, tax: 110, code: 'VAT11' }]);
    await posted('ar', '2026-02-01', [{ amount: 7, tax: 0.77, code: 'VAT11' }]);

    const january = await summary('2026-01');
    expect(byCode(january)).toEqual([['INPUT', 'VAT11', 40, 4.4, 1], ['OUTPUT', 'VAT0', 50, 0, 1], ['OUTPUT', 'VAT11', 400, 44, 2]]);
    expect(january.summary.map((r: Record<string, string>) => [r.direction, Number(r.taxable_amount), Number(r.tax_amount)])).toEqual([['INPUT', 40, 4.4], ['OUTPUT', 450, 44]]);
    expect(january.byCode[2]).toMatchObject({ reporting_box: 'B1', recoverability: 'FULL' });
    expect([january.withoutCode, january.untaxed]).toEqual([[], []]);
    expect(january.agrees).toBe(true);
  });

  it('takes credit notes off, under the code of the invoice they correct', async () => {
    const sale = await posted('ar', '2026-03-02', [{ amount: 100, tax: 11, code: 'VAT11' }, { amount: 30, code: 'VAT0' }]);
    const purchase = await posted('ap', '2026-03-03', [{ amount: 60, tax: 6.6, code: 'VAT11' }]);
    await credit('ar', sale, '2026-03-10', [{ amount: 20, tax: 2.2 }, { amount: 10 }]);
    await credit('ap', purchase, '2026-03-11', [{ amount: 10, tax: 1.1 }]);
    const march = await summary('2026-03');
    expect(byCode(march)).toEqual([['INPUT', 'VAT11', 50, 5.5, 2], ['OUTPUT', 'VAT0', 20, 0, 2], ['OUTPUT', 'VAT11', 80, 8.8, 2]]);
    expect(march.agrees).toBe(true);
  });

  it('shows tax without a code, and lines with neither, instead of hiding or guessing them', async () => {
    await posted('ar', '2026-04-01', [{ amount: 100, tax: 11 }, { amount: 25 }]);
    // Taxed at two rates: which one the credit note corrects cannot be told.
    const mixed = await posted('ar', '2026-04-02', [{ amount: 100, tax: 11, code: 'VAT11' }, { amount: 100, tax: 5, code: 'VAT5' }]);
    await credit('ar', mixed, '2026-04-03', [{ amount: 10, tax: 1 }]);
    const april = await summary('2026-04');
    expect(byCode(april)).toEqual([['OUTPUT', 'VAT11', 100, 11, 1], ['OUTPUT', 'VAT5', 100, 5, 1]]);
    expect(april.withoutCode.map((r: Record<string, string>) => [r.direction, Number(r.taxable_amount), Number(r.tax_amount), r.transactions])).toEqual([['OUTPUT', 90, 10, 2]]);
    expect(april.untaxed.map((r: Record<string, string>) => [r.direction, Number(r.net_amount), r.transactions])).toEqual([['OUTPUT', 25, 1]]);
    expect(april.summary.map((r: Record<string, string>) => [r.direction, Number(r.taxable_amount), Number(r.tax_amount)])).toEqual([['OUTPUT', 290, 26]]);
    expect(april.agrees).toBe(true);
  });

  it('counts tax recorded by hand, but not a second time for a posted invoice', async () => {
    const sale = await posted('ar', '2026-05-04', [{ amount: 100, tax: 11, code: 'VAT11' }]);
    const record = (documentId?: string) => call(app, 'POST', `/entities/${T.entityId}/tax-transactions`, {
      token: approver, body: { taxCodeId: code.VAT11, transactionDate: '2026-05-05', documentType: 'SALE', taxableAmount: 10, taxAmount: 1.1, direction: 'OUTPUT', idempotencyKey: randomUUID(), ...(documentId ? { documentId } : {}) },
    });
    expect((await record()).status).toBe(201);
    expect(byCode(await summary('2026-05'))).toEqual([['OUTPUT', 'VAT11', 110, 12.1, 2]]);
    expect((await record(sale)).status).toBe(201);
    expect(byCode(await summary('2026-05'))).toEqual([['OUTPUT', 'VAT11', 110, 12.1, 2]]);
  });

  it("gives an invoice line's tax code back, so editing a draft keeps it", async () => {
    const id = await draft('ap', '2026-06-01', [{ amount: 10, tax: 1.1, code: 'VAT11' }, { amount: 5 }]);
    const res = await call(app, 'GET', `/entities/${T.entityId}/ap-invoices/${id}`, { token: preparer });
    expect(res.body.lines[0]).toMatchObject({ taxCodeId: code.VAT11, taxCode: 'VAT11' });
    expect(res.body.lines[1].taxCodeId).toBeUndefined();
  });
});
