import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { TestData, call, integrationEnabled, login, startApp, type TestTenant } from '../../test/fixtures.js';
import { depositProblem, type DepositCheque } from './cheque-deposit.js';

const cheque = (over: Partial<DepositCheque> = {}): DepositCheque => ({
  number: 'R-1', cheque: '100', cashAccountId: 'held', currency: 'USD', date: '2026-12-01', dueDate: '2026-12-01', bouncedOn: null, depositedOn: null, ...over,
});

describe('which cheques can go into the bank', () => {
  it('takes due cheques held in one account', () => {
    expect(depositProblem([cheque(), cheque({ number: 'R-2', dueDate: '2026-12-06' })], '2026-12-06')).toBeNull();
  });
  it('refuses a bounced, deposited, post-dated or mixed lot', () => {
    expect(depositProblem([cheque({ bouncedOn: '2026-12-03' })], '2026-12-06')?.code).toBe('deposit_bounced');
    expect(depositProblem([cheque({ depositedOn: '2026-12-03' })], '2026-12-06')?.code).toBe('deposit_already');
    expect(depositProblem([cheque({ dueDate: '2026-12-20' })], '2026-12-06')).toMatchObject({ code: 'deposit_not_due', details: { date: '2026-12-20' } });
    expect(depositProblem([cheque(), cheque({ cashAccountId: 'other' })], '2026-12-06')?.code).toBe('deposit_mixed_accounts');
    expect(depositProblem([cheque(), cheque({ currency: 'EUR' })], '2026-12-06')?.code).toBe('deposit_mixed_accounts');
  });
});

/**
 * Cheques taken into "cheques on hand" paid into the bank as one transfer at the value they were
 * booked at, the register showing where each went, and a deposited cheque that bounces coming back
 * out of the bank it went into.
 */
describe.skipIf(!integrationEnabled)('depositing cheques', () => {
  let app: FastifyInstance;
  let data: TestData;
  let T: TestTenant;
  let clerk: string;
  let approver: string;
  const acc: Record<string, string> = {};
  const cash: Record<string, string> = {};
  let customerId: string;

  const path = (p: string) => `/entities/${T.entityId}/${p}`;
  const receive = async (account: string, date: string, currency: string, amount: number, extra: Record<string, unknown> = {}) => {
    const res = await call(app, 'POST', path('ar-receipts'), {
      token: clerk,
      body: {
        customerId, receiptNumber: `R-${randomUUID().slice(0, 8)}`, receiptDate: date, currency, amount, cashAccountId: cash[account],
        paymentMethod: 'CHEQUE', cheque: { number: `C${randomUUID().slice(0, 6)}` }, idempotencyKey: randomUUID(), ...extra,
      },
    });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    return res.body.id as string;
  };
  const deposit = (receiptIds: string[], to: string, date: string, extra: Record<string, unknown> = {}) => call(app, 'POST', path('cheques/deposit'), {
    token: clerk, body: { receiptIds, toAccountId: cash[to], depositNumber: `DEP-${randomUUID().slice(0, 6)}`, date, idempotencyKey: randomUUID(), ...extra },
  });
  const journal = async (id: string) => (await data.owner.query(
    `SELECT a.code, SUM(l.debit_func)::text AS debit, SUM(l.credit_func)::text AS credit
     FROM journal_line l JOIN account a ON a.id = l.account_id WHERE l.journal_id = $1 GROUP BY a.code ORDER BY a.code`, [id]
  )).rows;

  beforeAll(async () => {
    app = await startApp();
    data = new TestData();
    T = await data.tenant('deposit');
    await data.currencies(T, 'EUR');
    clerk = (await login(app, (await data.user('dp-clerk', { tenant: T, role: 'tenant_admin' })).email)).accessToken;
    approver = (await login(app, (await data.user('dp-approver', { tenant: T, role: 'tenant_admin' })).email)).accessToken;
    const coa = (await data.owner.query(`INSERT INTO chart_of_accounts (legal_entity_id, name) VALUES ($1, 'Deposit test') RETURNING id`, [T.entityId])).rows[0].id;
    for (const [key, code, type, normal] of [
      ['bank', '1000', 'ASSET', 'DEBIT'], ['onHand', '1050', 'ASSET', 'DEBIT'], ['receivable', '1100', 'ASSET', 'DEBIT'],
    ] as const) {
      acc[key] = (await data.owner.query(
        `INSERT INTO account (chart_of_accounts_id, code, name_en, name_ar, account_type, normal_balance, active_from)
         VALUES ($1, $2, $2, $2, $3, $4, '2026-01-01') RETURNING id`, [coa, code, type, normal]
      )).rows[0].id;
    }
    customerId = (await data.owner.query(
      `INSERT INTO customer (tenant_id, legal_entity_id, code, name, account_id) VALUES ($1, $2, 'DP-C', 'DP-C', $3) RETURNING id`, [T.tenantId, T.entityId, acc.receivable]
    )).rows[0].id;
    for (const [key, currency, gl] of [['held', 'USD', 'onHand'], ['bank', 'USD', 'bank'], ['heldEur', 'EUR', 'onHand'], ['bankEur', 'EUR', 'bank']] as const) {
      const made = await call(app, 'POST', path('cash-accounts'), {
        token: clerk, body: { code: key.toUpperCase(), name: key, accountType: 'BANK', currency, glAccountId: acc[gl] },
      });
      expect(made.status, JSON.stringify(made.body)).toBe(201);
      cash[key] = made.body.id;
    }
  });

  afterAll(async () => {
    await data?.cleanup();
    await app?.close();
  });

  it('pays due cheques into the bank as one transfer, and a bounce afterwards comes out of the bank', async () => {
    const r1 = await receive('held', '2026-12-01', 'USD', 100, { cheque: { number: '5001', dueDate: '2026-12-05' } });
    const r2 = await receive('held', '2026-12-02', 'USD', 50);
    const r3 = await receive('held', '2026-12-02', 'USD', 70, { cheque: { number: '5003', dueDate: '2026-12-20' } });

    const early = await deposit([r1, r2, r3], 'bank', '2026-12-06');
    expect(early.status).toBe(400);
    expect(early.body).toMatchObject({ code: 'deposit_not_due', details: { date: '2026-12-20' } });
    expect((await deposit([r1], 'held', '2026-12-06')).body.code).toBe('cash_transfer_same_account');
    expect((await deposit([r1], 'bankEur', '2026-12-06')).body.code).toBe('cash_transfer_currency');

    const key = randomUUID();
    const done = await deposit([r1, r2], 'bank', '2026-12-06', { depositNumber: 'DEP-1', idempotencyKey: key });
    expect(done.status, JSON.stringify(done.body)).toBe(201);
    expect(done.body).toMatchObject({ amount: '150.0000', currency: 'USD', count: 2 });
    expect((await deposit([r1, r2], 'bank', '2026-12-06', { depositNumber: 'DEP-1', idempotencyKey: key })).status).toBe(200);
    expect(await journal(done.body.journalId)).toEqual([
      { code: '1000', debit: '150.0000', credit: '0.0000' },
      { code: '1050', debit: '0.0000', credit: '150.0000' },
    ]);
    const again = await deposit([r2], 'bank', '2026-12-07');
    expect(again.status).toBe(409);
    expect(again.body).toMatchObject({ code: 'deposit_already', details: { date: '2026-12-06' } });

    const register = (await call(app, 'GET', path('cheques/received?from=2026-12-01&to=2026-12-31'), { token: approver })).body;
    expect(register.cheques.find((c: { documentId: string }) => c.documentId === r1).deposit)
      .toEqual({ id: done.body.id, number: 'DEP-1', date: '2026-12-06', account: { id: cash.bank, code: 'BANK', name: 'bank' } });
    expect(register.cheques.find((c: { documentId: string }) => c.documentId === r3).deposit).toBeNull();

    // The transfer read lists the cheques paid in, for the printed deposit slip.
    const slip = await call(app, 'GET', path(`cash-transfers/${done.body.id}`), { token: approver });
    expect(slip.status, JSON.stringify(slip.body)).toBe(200);
    expect(slip.body).toMatchObject({ number: 'DEP-1', amount: '150.0000' });
    expect(slip.body.cheques.map((c: { receiptId: string }) => c.receiptId).sort()).toEqual([r1, r2].sort());
    expect(slip.body.cheques.find((c: { receiptId: string }) => c.receiptId === r1))
      .toMatchObject({ chequeNumber: '5001', dueDate: '2026-12-05', amount: '100.0000', bouncedOn: null, customer: { id: customerId, code: 'DP-C' } });

    // The slip's statement line clears both cheques.
    const statement = await call(app, 'POST', path('bank-statements'), {
      token: approver,
      body: { cashAccountId: cash.bank, statementDate: '2026-12-07', openingBalance: 0, closingBalance: 150, idempotencyKey: randomUUID(), lines: [{ date: '2026-12-07', amount: 150 }] },
    });
    expect(statement.status, JSON.stringify(statement.body)).toBe(201);
    const line = (await call(app, 'GET', path(`bank-statements/${statement.body.id}`), { token: approver })).body.lines[0].id;
    const matched = await call(app, 'POST', path(`bank-statement-lines/${line}/match`), { token: approver, body: { kind: 'transfer', id: done.body.id } });
    expect(matched.status, JSON.stringify(matched.body)).toBe(200);
    const clearedRegister = (await call(app, 'GET', path('cheques/received?from=2026-12-01&to=2026-12-31'), { token: approver })).body;
    expect(clearedRegister.cheques.filter((c: { clearedOn: string | null }) => c.clearedOn === '2026-12-07').map((c: { documentId: string }) => c.documentId).sort()).toEqual([r1, r2].sort());
    expect(clearedRegister.totals).toEqual([{ currency: 'USD', count: 3, amount: '220.0000', outstandingCount: 1, outstandingAmount: '70.0000' }]);

    // One line on the bank account for the slip.
    const activity = (await call(app, 'GET', path(`cash-accounts/${cash.bank}/activity`), { token: approver })).body;
    expect(activity.entries.find((e: { id: string }) => e.id === done.body.id)).toMatchObject({ kind: 'transfer_in', amount: '150.0000' });

    // Bouncing after the deposit: from the deposit's day, out of the bank.
    const before = await call(app, 'POST', path(`ar-receipts/${r1}/bounce`), { token: clerk, body: { date: '2026-12-05', idempotencyKey: randomUUID() } });
    expect(before.body).toMatchObject({ code: 'bounce_before_deposit', details: { date: '2026-12-06' } });
    const bounced = await call(app, 'POST', path(`ar-receipts/${r1}/bounce`), { token: clerk, body: { date: '2026-12-08', idempotencyKey: randomUUID() } });
    expect(bounced.status, JSON.stringify(bounced.body)).toBe(201);
    expect(await journal(bounced.body.journalId)).toEqual([
      { code: '1000', debit: '0.0000', credit: '100.0000' },
      { code: '1100', debit: '100.0000', credit: '0.0000' },
    ]);
    const bankActivity = (await call(app, 'GET', path(`cash-accounts/${cash.bank}/activity`), { token: approver })).body;
    expect(bankActivity.entries.find((e: { id: string }) => e.id === bounced.body.id)).toMatchObject({ kind: 'bounce', amount: '100.0000' });
    const heldActivity = (await call(app, 'GET', path(`cash-accounts/${cash.held}/activity`), { token: approver })).body;
    expect(heldActivity.closing).toBe('70.0000');

    const recon = (await call(app, 'GET', path('ar-ap-reconciliation?asOfDate=2026-12-31'), { token: approver })).body;
    expect(recon.ar).toMatchObject({ difference: '0.0000', unexplained: '0.0000' });

    expect((await deposit([r1], 'bank', '2026-12-09')).body.code).toBe('deposit_bounced');
  });

  it('moves foreign cheques at the value they were booked at, and keeps accounts apart', async () => {
    const e1 = await receive('heldEur', '2026-12-03', 'EUR', 100, { exchangeRate: 1.25 });
    const e2 = await receive('heldEur', '2026-12-03', 'EUR', 100, { exchangeRate: 1.3 });
    const usd = await receive('held', '2026-12-03', 'USD', 10);
    expect((await deposit([e1, usd], 'bankEur', '2026-12-06')).body.code).toBe('deposit_mixed_accounts');

    const done = await deposit([e1, e2], 'bankEur', '2026-12-06');
    expect(done.status, JSON.stringify(done.body)).toBe(201);
    expect(await journal(done.body.journalId)).toEqual([
      { code: '1000', debit: '255.0000', credit: '0.0000' },
      { code: '1050', debit: '0.0000', credit: '255.0000' },
    ]);

    const plain = await receive('held', '2026-12-03', 'USD', 5, { paymentMethod: 'BANK_TRANSFER', cheque: undefined });
    expect((await deposit([plain], 'bank', '2026-12-06')).body.code).toBe('bounce_not_cheque');
    expect((await deposit([randomUUID()], 'bank', '2026-12-06')).status).toBe(404);
  });

  it('numbers a deposit saved without a number from the company\'s transfer series', async () => {
    const cheque = await receive('held', '2026-12-03', 'USD', 25);
    await call(app, 'DELETE', `/entities/${T.entityId}/document-series/CASH_TRANSFER`, { token: clerk });
    expect((await deposit([cheque], 'bank', '2026-12-06', { depositNumber: '' })).body.code).toBe('transfer_number_needed');
    expect((await call(app, 'PUT', `/entities/${T.entityId}/document-series/CASH_TRANSFER`, { token: clerk, body: { prefix: 'DEP-', nextNumber: 1, digits: 4 } })).status).toBe(200);
    const done = await deposit([cheque], 'bank', '2026-12-06', { depositNumber: '' });
    expect(done.status, JSON.stringify(done.body)).toBe(201);
    expect(done.body.number).toBe('DEP-0001');
  });
});
