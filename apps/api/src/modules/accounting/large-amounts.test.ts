import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { TestData, call, integrationEnabled, login, startApp, type TestTenant } from '../../test/fixtures.js';
import { decimal, numberToDecimal } from '../../utils/decimal.js';
import { AssetSchema } from '../assets-tax-payroll-projects/routes.js';

/**
 * Gap G-14: a JSON number holds ~15-16 significant digits, so amounts in the hundreds of
 * billions (LBP) at four decimals lost their last digits. Amounts now travel as decimal strings.
 */
describe('decimal request fields', () => {
  it('takes a decimal string exactly, and a JSON number as before', () => {
    expect(decimal().parse('123456789012345.1234')).toBe('123456789012345.1234');
    expect(decimal().parse(' 12.5 ')).toBe('12.5');
    expect(decimal().parse(1250.5)).toBe('1250.5');
    expect(decimal().parse(1e-7)).toBe('0.0000001');
    expect(decimal('nonnegative').parse('-0.00')).toBe('0.00');
    expect(numberToDecimal(Number.POSITIVE_INFINITY)).toBeNull();
  });

  it('refuses what is not a decimal, a negative where none is allowed, and zero where more is needed', () => {
    const message = (schema: ReturnType<typeof decimal>, value: unknown) => schema.safeParse(value).error?.issues[0]?.message;
    expect(message(decimal(), '1e5')).toBe('A decimal number, such as 1250.50');
    expect(message(decimal(), '1,250')).toBe('A decimal number, such as 1250.50');
    expect(message(decimal(), '1234567890123456')).toBe('A decimal number, such as 1250.50');
    expect(message(decimal(), true)).toBeDefined();
    expect(message(decimal('nonnegative'), '-1')).toBe('Must not be negative');
    expect(message(decimal('positive'), '0.0000')).toBe('Must be greater than zero');
  });
});

describe.skipIf(!integrationEnabled)('a journal of large LBP amounts', () => {
  let app: FastifyInstance;
  let data: TestData;
  let T: TestTenant;
  let token: string;
  const acc: Record<string, string> = {};

  beforeAll(async () => {
    app = await startApp();
    data = new TestData();
    T = await data.tenant('bigamt');
    token = (await login(app, (await data.user('bigamt-preparer', { tenant: T, role: 'general_accountant' })).email)).accessToken;
    const coa = (await data.owner.query(`INSERT INTO chart_of_accounts (legal_entity_id, name) VALUES ($1, 'Big') RETURNING id`, [T.entityId])).rows[0].id;
    for (const [key, code, type, normal] of [['cash', '1000', 'ASSET', 'DEBIT'], ['receivable', '1100', 'ASSET', 'DEBIT'], ['revenue', '4000', 'REVENUE', 'CREDIT']] as const) {
      acc[key] = (await data.owner.query(
        `INSERT INTO account (chart_of_accounts_id, code, name_en, name_ar, account_type, normal_balance, active_from)
         VALUES ($1, $2, $2, $2, $3, $4, '2026-01-01') RETURNING id`, [coa, code, type, normal]
      )).rows[0].id;
    }
  });

  afterAll(async () => {
    await data?.cleanup();
    await app?.close();
  });

  const journal = (amount: unknown) => call(app, 'POST', `/entities/${T.entityId}/journals`, {
    token,
    body: {
      accountingDate: '2026-12-10', transactionCurrency: 'USD', exchangeRate: '1', description: 'Large', idempotencyKey: randomUUID(),
      lines: [
        { accountId: acc.cash, debitFunc: amount, currency: 'USD', exchangeRate: '1', description: 'dr' },
        { accountId: acc.revenue, creditFunc: amount, currency: 'USD', exchangeRate: 1, description: 'cr' },
      ],
    },
  });

  it('keeps every digit of 123,456,789,012,345.1234 there and back', async () => {
    const created = await journal('123456789012345.1234');
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    const detail = await call(app, 'GET', `/journals/${created.body.id}`, { token });
    expect(detail.body.exchangeRate).toBe('1.00000000');
    expect(detail.body.lines.map((l: { debitFunc: string; creditFunc: string; debitTxn: string | null }) => [l.debitFunc, l.creditFunc, l.debitTxn])).toEqual([
      ['123456789012345.1234', '0.0000', null],
      ['0.0000', '123456789012345.1234', null],
    ]);
    const listed = await call(app, 'GET', `/entities/${T.entityId}/journals?limit=1`, { token });
    expect(listed.body.journals[0]).toMatchObject({ totalDebitFunc: '123456789012345.1234', totalCreditFunc: '123456789012345.1234' });
  });

  it('keeps every digit in the trial balance and the statements', async () => {
    // A posted journal, set up directly as the report tests do (posting itself is tested elsewhere).
    const number = `BIG-${randomUUID().slice(0, 8)}`;
    const id = (await data.owner.query(
      `INSERT INTO journal_header (tenant_id, legal_entity_id, journal_number, source, accounting_date, document_date,
         period_id, transaction_currency, exchange_rate, functional_currency, idempotency_key, created_by, status, posted_at)
       VALUES ($1, $2, $3, 'MANUAL', '2026-12-11', '2026-12-11', $4, 'USD', 1, 'USD', $3, $5, 'POSTED', NOW()) RETURNING id`,
      [T.tenantId, T.entityId, number, T.periodId, randomUUID()]
    )).rows[0].id;
    await data.owner.query(
      `INSERT INTO journal_line (journal_id, line_number, account_id, debit_func, credit_func, currency, exchange_rate, description)
       VALUES ($1, 1, $2, $4, 0, 'USD', 1, 'dr'), ($1, 2, $3, 0, $4, 'USD', 1, 'cr')`,
      [id, acc.receivable, acc.revenue, '987654321012345.6789']
    );
    const tb = await call(app, 'GET', `/entities/${T.entityId}/reports/trial-balance?periodId=${T.periodId}`, { token });
    expect(tb.status, JSON.stringify(tb.body)).toBe(200);
    expect(tb.body.accounts.find((a: { accountCode: string }) => a.accountCode === '1100')).toMatchObject({ periodDebit: '987654321012345.6789', closingDebit: '987654321012345.6789' });
    expect(tb.body.totals).toMatchObject({ totalClosingDebit: '987654321012345.6789', totalClosingCredit: '987654321012345.6789' });
    const pl = await call(app, 'GET', `/entities/${T.entityId}/reports/profit-and-loss?periodId=${T.periodId}`, { token });
    expect(pl.status, JSON.stringify(pl.body)).toBe(200);
    expect(pl.body.netProfit).toBe('987654321012345.6789');
    const bs = await call(app, 'GET', `/entities/${T.entityId}/reports/balance-sheet?accountingDate=2026-12-31`, { token });
    expect(bs.status, JSON.stringify(bs.body)).toBe(200);
    expect(bs.body).toMatchObject({ totalLiabilitiesAndEquity: '987654321012345.6789', difference: '0.0000', balanced: true });
  });

  it('answers a malformed amount with a coded refusal', async () => {
    const bad = await journal('12,000');
    expect(bad.status).toBe(400);
    expect(bad.body).toMatchObject({ code: 'validation_decimal' });
    const negative = await journal('-5');
    expect(negative.body).toMatchObject({ code: 'validation_not_negative' });
  });

  it('keeps every digit of a customer invoice line priced as a string', async () => {
    const customerId = (await data.owner.query(
      `INSERT INTO customer (tenant_id, legal_entity_id, code, name, account_id) VALUES ($1, $2, 'C-BIG', 'Big customer', $3) RETURNING id`,
      [T.tenantId, T.entityId, acc.receivable]
    )).rows[0].id;
    const admin = (await login(app, (await data.user('bigamt-admin', { tenant: T, role: 'tenant_admin' })).email)).accessToken;
    const created = await call(app, 'POST', `/entities/${T.entityId}/ar-invoices`, {
      token: admin,
      body: {
        customerId, arAccountId: acc.receivable, invoiceNumber: 'INV-BIG', invoiceDate: '2026-12-10', dueDate: '2026-12-31', currency: 'USD',
        idempotencyKey: randomUUID(), lines: [{ quantity: '1000', unitPrice: '123456789012.3456', taxAmount: '0', accountId: acc.revenue }],
      },
    });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    const detail = await call(app, 'GET', `/entities/${T.entityId}/ar-invoices/${created.body.id}`, { token: admin });
    expect(detail.body.total).toBe('123456789012345.6000');
    expect(detail.body.lines[0]).toMatchObject({ unitPrice: '123456789012.3456', lineTotal: '123456789012345.6000' });
  });
});

describe('amounts compared as amounts, not as text', () => {
  const asset = (acquisitionCost: unknown, residualValue: unknown) => AssetSchema.safeParse({
    categoryId: randomUUID(), assetNumber: 'A-1', name: 'Van', acquisitionDate: '2026-12-01', inServiceDate: '2026-12-01',
    acquisitionCost, residualValue, idempotencyKey: 'k',
  });

  it('takes a residual of 900 on a cost of 1000 ("900" > "1000" as text)', () => {
    expect(asset('1000', '900').success).toBe(true);
    expect(asset('1000', '1000.0001').error?.issues[0]?.message).toBe('The residual value cannot be more than the cost');
    expect(asset(1000, 900).success).toBe(true);
  });
});
