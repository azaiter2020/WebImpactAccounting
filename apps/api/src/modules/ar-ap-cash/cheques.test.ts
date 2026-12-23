import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { TestData, call, integrationEnabled, login, startApp, type TestTenant } from '../../test/fixtures.js';

/**
 * Receipts and payments by cheque keep the cheque's number, bank and date, and the cheque register
 * lists them by the date they are drawn for.
 */
describe.skipIf(!integrationEnabled)('cheques', () => {
  let app: FastifyInstance;
  let data: TestData;
  let T: TestTenant;
  let clerk: string;
  const acc: Record<string, string> = {};
  let customerId: string;
  let supplierId: string;
  let bank: string;

  const path = (p: string) => `/entities/${T.entityId}/${p}`;
  const settle = (kind: 'ar' | 'ap', date: string, amount: number, extra: Record<string, unknown>) => call(app, 'POST', path(kind === 'ar' ? 'ar-receipts' : 'ap-payments'), {
    token: clerk,
    body: {
      ...(kind === 'ar' ? { customerId, receiptNumber: `R-${randomUUID().slice(0, 6)}`, receiptDate: date } : { supplierId, paymentNumber: `P-${randomUUID().slice(0, 6)}`, paymentDate: date }),
      currency: 'USD', amount, cashAccountId: bank, idempotencyKey: randomUUID(), ...extra,
    },
  });

  beforeAll(async () => {
    app = await startApp();
    data = new TestData();
    T = await data.tenant('cheques');
    clerk = (await login(app, (await data.user('chq-clerk', { tenant: T, role: 'tenant_admin' })).email)).accessToken;
    const coa = (await data.owner.query(`INSERT INTO chart_of_accounts (legal_entity_id, name) VALUES ($1, 'Cheques') RETURNING id`, [T.entityId])).rows[0].id;
    for (const [key, code, type, normal] of [
      ['onHand', '1050', 'ASSET', 'DEBIT'], ['receivable', '1100', 'ASSET', 'DEBIT'], ['payable', '2100', 'LIABILITY', 'CREDIT'],
    ] as const) {
      acc[key] = (await data.owner.query(
        `INSERT INTO account (chart_of_accounts_id, code, name_en, name_ar, account_type, normal_balance, active_from)
         VALUES ($1, $2, $2, $2, $3, $4, '2026-01-01') RETURNING id`, [coa, code, type, normal]
      )).rows[0].id;
    }
    const party = async (table: string, code: string, account: string) => (await data.owner.query(
      `INSERT INTO ${table} (tenant_id, legal_entity_id, code, name, name_ar, account_id) VALUES ($1, $2, $3, $3, $4, $5) RETURNING id`, [T.tenantId, T.entityId, code, `ع${code}`, account]
    )).rows[0].id as string;
    customerId = await party('customer', 'CQ-C', acc.receivable!);
    supplierId = await party('supplier', 'CQ-S', acc.payable!);
    bank = (await call(app, 'POST', path('cash-accounts'), {
      token: clerk, body: { code: 'CHQ', name: 'Cheques on hand', accountType: 'BANK', currency: 'USD', glAccountId: acc.onHand },
    })).body.id;
  });

  afterAll(async () => {
    await data?.cleanup();
    await app?.close();
  });

  it('keeps a cheque\'s details on the receipt or payment, only with the cheque method', async () => {
    const received = await settle('ar', '2026-12-20', 500, { paymentMethod: 'CHEQUE', cheque: { number: '100234', bank: ' Bank Audi ', dueDate: '2027-01-15' } });
    expect(received.status, JSON.stringify(received.body)).toBe(201);
    const read = await call(app, 'GET', path(`ar-receipts/${received.body.id}`), { token: clerk });
    expect(read.body.cheque).toEqual({ number: '100234', bank: 'Bank Audi', dueDate: '2027-01-15' });

    const issued = await settle('ap', '2026-12-21', 120.5, { paymentMethod: 'CHEQUE', cheque: { number: '7001' } });
    expect(issued.status).toBe(201);
    const paid = await call(app, 'GET', path(`ap-payments/${issued.body.id}`), { token: clerk });
    expect(paid.body.cheque).toEqual({ number: '7001', bank: null, dueDate: null });

    const plain = await settle('ar', '2026-12-20', 10, { paymentMethod: 'BANK_TRANSFER' });
    expect((await call(app, 'GET', path(`ar-receipts/${plain.body.id}`), { token: clerk })).body.cheque).toBeNull();

    const wrong = await settle('ar', '2026-12-20', 10, { paymentMethod: 'BANK_TRANSFER', cheque: { number: '1' } });
    expect(wrong.status).toBe(400);
    expect(wrong.body).toMatchObject({ code: 'cheque_needs_method', details: { method: 'BANK_TRANSFER' } });
  });

  it('lists cheques by the date they are drawn for', async () => {
    const january = await call(app, 'GET', path('cheques/received?from=2027-01-01&to=2027-01-31'), { token: clerk });
    expect(january.status).toBe(200);
    expect(january.body.cheques).toEqual([expect.objectContaining({
      documentDate: '2026-12-20', dueDate: '2027-01-15', postDated: true, chequeNumber: '100234', bank: 'Bank Audi',
      party: expect.objectContaining({ code: 'CQ-C', nameAr: 'عCQ-C' }), amount: '500.0000', currency: 'USD',
      cashAccount: expect.objectContaining({ code: 'CHQ' }),
    })]);
    expect(january.body.totals).toEqual([{ currency: 'USD', count: 1, amount: '500.0000', outstandingCount: 1, outstandingAmount: '500.0000' }]);

    const december = await call(app, 'GET', path('cheques/received?from=2026-12-01&to=2026-12-31'), { token: clerk });
    expect(december.body.cheques).toEqual([]);
    const issued = await call(app, 'GET', path('cheques/issued?from=2026-12-01&to=2026-12-31'), { token: clerk });
    expect(issued.body.cheques).toEqual([expect.objectContaining({ chequeNumber: '7001', dueDate: '2026-12-21', postDated: false, amount: '120.5000' })]);

    // Cleared when bank reconciliation matches it to a statement line.
    const payment = issued.body.cheques[0].documentId;
    expect(issued.body.cheques[0].clearedOn).toBeNull();
    const statement = await call(app, 'POST', path('bank-statements'), {
      token: clerk,
      body: { cashAccountId: bank, statementDate: '2026-12-28', openingBalance: 0, closingBalance: -120.5, idempotencyKey: randomUUID(), lines: [{ date: '2026-12-28', amount: -120.5 }] },
    });
    expect(statement.status, JSON.stringify(statement.body)).toBe(201);
    const line = (await call(app, 'GET', path(`bank-statements/${statement.body.id}`), { token: clerk })).body.lines[0].id;
    expect((await call(app, 'POST', path(`bank-statement-lines/${line}/match`), { token: clerk, body: { kind: 'payment', id: payment } })).status).toBe(200);
    const cleared = (await call(app, 'GET', path('cheques/issued?from=2026-12-01&to=2026-12-31'), { token: clerk })).body;
    expect(cleared.cheques[0].clearedOn).toBe('2026-12-28');
    expect(cleared.totals).toEqual([{ currency: 'USD', count: 1, amount: '120.5000', outstandingCount: 0, outstandingAmount: '0.0000' }]);

    const backwards = await call(app, 'GET', path('cheques/issued?from=2026-12-31&to=2026-12-01'), { token: clerk });
    expect(backwards.status).toBe(400);
    expect(backwards.body.code).toBe('window_from_after_to');
  });
});
