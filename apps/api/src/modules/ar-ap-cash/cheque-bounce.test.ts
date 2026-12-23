import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { TestData, call, integrationEnabled, login, startApp, type TestTenant } from '../../test/fixtures.js';
import { reversedLines } from './cheque-bounce.js';

describe('the journal that undoes a receipt', () => {
  it('puts every line on the other side, at its own rate, exchange lines included', () => {
    expect(reversedLines([
      { account_id: 'bank', debit_txn: '150.000000', credit_txn: null, debit_func: '187.5000', credit_func: '0.0000', exchange_rate: '1.25', customer_id: null, supplier_id: null, project_id: null },
      { account_id: 'ar', debit_txn: null, credit_txn: '100.000000', debit_func: '0.0000', credit_func: '120.0000', exchange_rate: '1.2', customer_id: 'c', supplier_id: null, project_id: null },
      { account_id: 'gain', debit_txn: null, credit_txn: null, debit_func: '0.0000', credit_func: '5.0000', exchange_rate: '1', customer_id: null, supplier_id: null, project_id: null },
    ])).toEqual([
      { accountId: 'bank', side: 'credit', txn: '150.000000', rate: '1.25', func: '187.5000' },
      { accountId: 'ar', side: 'debit', txn: '100.000000', rate: '1.2', func: '120.0000', customerId: 'c' },
      { accountId: 'gain', side: 'debit', func: '5.0000' },
    ]);
  });
});

/**
 * A customer's cheque that came back unpaid: the receipt's journal reversed on the day it bounced,
 * the invoices it paid open again from then, and every report that reads receipts agreeing.
 */
describe.skipIf(!integrationEnabled)('a bounced cheque', () => {
  let app: FastifyInstance;
  let data: TestData;
  let T: TestTenant;
  let preparer: string;
  let approver: string;
  const acc: Record<string, string> = {};
  let customerId: string;
  const banks: Record<string, string> = {};

  const path = (p: string) => `/entities/${T.entityId}/${p}`;
  const invoice = async (date: string, currency: string, amount: number, rate?: number) => {
    const created = await call(app, 'POST', path('ar-invoices'), {
      token: preparer,
      body: {
        customerId, arAccountId: acc.receivable, invoiceNumber: `INV-${randomUUID().slice(0, 8)}`, invoiceDate: date, dueDate: '2026-12-31', currency,
        ...(rate ? { exchangeRate: rate } : {}), idempotencyKey: randomUUID(),
        lines: [{ quantity: 1, unitPrice: amount, accountId: acc.revenue }],
      },
    });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    expect((await call(app, 'POST', path(`ar-invoices/${created.body.id}/post`), { token: approver, body: {} })).status).toBe(200);
    return created.body.id as string;
  };
  const receive = async (date: string, currency: string, amount: number, allocations: Array<{ invoiceId: string; amount: number }>, extra: Record<string, unknown> = {}) => {
    const res = await call(app, 'POST', path('ar-receipts'), {
      token: preparer,
      body: {
        customerId, receiptNumber: `R-${randomUUID().slice(0, 8)}`, receiptDate: date, currency, amount, cashAccountId: banks[currency], allocations,
        paymentMethod: 'CHEQUE', cheque: { number: `CQ${randomUUID().slice(0, 6)}` }, idempotencyKey: randomUUID(), ...extra,
      },
    });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    return res.body.id as string;
  };
  const bounce = (receiptId: string, body: Record<string, unknown>) =>
    call(app, 'POST', path(`ar-receipts/${receiptId}/bounce`), { token: preparer, body: { idempotencyKey: randomUUID(), ...body } });
  const expectReconciled = async (dates: string[]) => {
    for (const date of dates) {
      const r = (await call(app, 'GET', path(`ar-ap-reconciliation?asOfDate=${date}`), { token: approver })).body;
      expect(r.ar, date).toMatchObject({ difference: '0.0000', unexplained: '0.0000', otherEntries: [] });
    }
  };

  beforeAll(async () => {
    app = await startApp();
    data = new TestData();
    T = await data.tenant('bounce');
    await data.currencies(T, 'EUR');
    const p = await data.user('bn-preparer', { tenant: T, role: 'tenant_admin' });
    const a = await data.user('bn-approver', { tenant: T, role: 'tenant_admin' });
    preparer = (await login(app, p.email)).accessToken;
    approver = (await login(app, a.email)).accessToken;
    const coa = (await data.owner.query(`INSERT INTO chart_of_accounts (legal_entity_id, name) VALUES ($1, 'Bounce test') RETURNING id`, [T.entityId])).rows[0].id;
    for (const [key, code, type, normal] of [
      ['bank', '1000', 'ASSET', 'DEBIT'], ['receivable', '1100', 'ASSET', 'DEBIT'],
      ['revenue', '4000', 'REVENUE', 'CREDIT'], ['fxGain', '7900', 'REVENUE', 'CREDIT'], ['fxLoss', '8900', 'EXPENSE', 'DEBIT'],
    ] as const) {
      acc[key] = (await data.owner.query(
        `INSERT INTO account (chart_of_accounts_id, code, name_en, name_ar, account_type, normal_balance, active_from)
         VALUES ($1, $2, $2, $2, $3, $4, '2026-01-01') RETURNING id`, [coa, code, type, normal]
      )).rows[0].id;
    }
    customerId = (await data.owner.query(
      `INSERT INTO customer (tenant_id, legal_entity_id, code, name, account_id) VALUES ($1, $2, 'BN-C', 'BN-C', $3) RETURNING id`, [T.tenantId, T.entityId, acc.receivable]
    )).rows[0].id;
    await data.owner.query(
      'INSERT INTO fx_realized_accounts (legal_entity_id, tenant_id, gain_account_id, loss_account_id, updated_by) VALUES ($1, $2, $3, $4, $5)',
      [T.entityId, T.tenantId, acc.fxGain, acc.fxLoss, p.id]
    );
    for (const currency of ['USD', 'EUR']) {
      banks[currency] = (await call(app, 'POST', path('cash-accounts'), {
        token: preparer, body: { code: `B-${currency}`, name: currency, accountType: 'BANK', currency, glAccountId: acc.bank },
      })).body.id;
    }
  });

  afterAll(async () => {
    await data?.cleanup();
    await app?.close();
  });

  it('reverses the receipt on the day it bounced and opens its invoices again, seen everywhere', async () => {
    // 100 EUR invoiced at 1.2 (120); a cheque for 150 EUR at 1.25 pays it (a gain of 5) and leaves 50 on the account.
    const inv = await invoice('2026-12-01', 'EUR', 100, 1.2);
    const receipt = await receive('2026-12-03', 'EUR', 150, [{ invoiceId: inv, amount: 100 }], { exchangeRate: 1.25 });

    const key = randomUUID();
    const done = await bounce(receipt, { date: '2026-12-10', reason: 'Insufficient funds', idempotencyKey: key });
    expect(done.status, JSON.stringify(done.body)).toBe(201);
    expect(done.body).toMatchObject({ receiptId: receipt, bouncedOn: '2026-12-10', reopened: [{ invoiceId: inv, amount: '100.0000' }] });
    expect((await bounce(receipt, { date: '2026-12-10', idempotencyKey: key })).status).toBe(200);

    // The receipt's journal with every line on the other side.
    const lines = (await data.owner.query(
      `SELECT a.code, SUM(l.debit_func)::text AS debit, SUM(l.credit_func)::text AS credit, MIN(h.source) AS source, MIN(h.accounting_date)::text AS day
       FROM journal_line l JOIN account a ON a.id = l.account_id JOIN journal_header h ON h.id = l.journal_id
       WHERE l.journal_id = $1 GROUP BY a.code ORDER BY a.code`, [done.body.journalId]
    )).rows;
    expect(lines).toEqual([
      { code: '1000', debit: '0.0000', credit: '187.5000', source: 'AR_CHEQUE_BOUNCE', day: '2026-12-10' },
      { code: '1100', debit: '182.5000', credit: '0.0000', source: 'AR_CHEQUE_BOUNCE', day: '2026-12-10' },
      { code: '7900', debit: '5.0000', credit: '0.0000', source: 'AR_CHEQUE_BOUNCE', day: '2026-12-10' },
    ]);

    const read = (await call(app, 'GET', path(`ar-receipts/${receipt}`), { token: approver })).body;
    expect(read).toMatchObject({ unapplied: '0.0000', bounce: { date: '2026-12-10', reason: 'Insufficient funds', id: done.body.id, journalId: done.body.journalId } });
    const invoiceRead = (await call(app, 'GET', path(`ar-invoices/${inv}`), { token: approver })).body;
    expect(invoiceRead).toMatchObject({ status: 'POSTED', paid: '0.0000', open: '100.0000' });
    expect(invoiceRead.settlements).toEqual([expect.objectContaining({ id: receipt, bouncedOn: '2026-12-10' })]);

    // Nothing it left on the account can be used.
    const available = (await call(app, 'GET', path(`ar-applications/available?invoiceId=${inv}`), { token: approver })).body;
    expect(JSON.stringify(available)).not.toContain(receipt);

    // Ageing and statement: paid until the bounce, owed again from it.
    const ageing = async (asOf: string) => (await call(app, 'GET', path(`customers/ageing?asOf=${asOf}&currency=EUR`), { token: approver })).body.rows
      .find((r: { partyId: string }) => r.partyId === customerId);
    expect(await ageing('2026-12-05')).toMatchObject({ unapplied: '50.0000', total: '-50.0000' });
    expect(await ageing('2026-12-10')).toMatchObject({ unapplied: '0.0000', total: '100.0000' });
    const statement = (await call(app, 'GET', path(`customers/${customerId}/statement?from=2026-12-01&to=2026-12-10&currency=EUR`), { token: approver })).body;
    expect(statement.entries.at(-1)).toMatchObject({ type: 'BOUNCED_CHEQUE', id: done.body.id, invoiced: '150.0000', balance: '100.0000' });
    expect(statement.totals.bounced).toBe('150.0000');
    expect(statement.ageing.total).toBe('100.0000');
    const later = (await call(app, 'GET', path(`customers/${customerId}/statement?from=2026-12-11&to=2026-12-11&currency=EUR`), { token: approver })).body;
    expect(later.openingBalance).toBe('100.0000');

    // The register keeps the cheque, marked, out of its totals.
    const register = (await call(app, 'GET', path('cheques/received?from=2026-12-01&to=2026-12-31'), { token: approver })).body;
    expect(register.cheques.find((c: { documentId: string }) => c.documentId === receipt)).toMatchObject({ bouncedOn: '2026-12-10' });
    expect(register.totals.find((t: { currency: string }) => t.currency === 'EUR')).toBeUndefined();

    // The bank account shows the money going back out, and a statement line matches it.
    const activity = (await call(app, 'GET', path(`cash-accounts/${banks.EUR}/activity`), { token: approver })).body;
    expect(activity.entries.find((e: { id: string }) => e.id === done.body.id)).toMatchObject({ kind: 'bounce', amount: '150.0000', partyName: 'BN-C', paymentMethod: 'BOUNCE' });
    const made = await call(app, 'POST', path('bank-statements'), {
      token: approver,
      body: { cashAccountId: banks.EUR, statementDate: '2026-12-10', openingBalance: 0, closingBalance: 0, idempotencyKey: randomUUID(),
        lines: [{ date: '2026-12-04', amount: 150 }, { date: '2026-12-10', description: 'Returned cheque', amount: -150 }] },
    });
    expect(made.status, JSON.stringify(made.body)).toBe(201);
    const lineId = (await call(app, 'GET', path(`bank-statements/${made.body.id}`), { token: approver })).body.lines[1].id;
    const matched = await call(app, 'POST', path(`bank-statement-lines/${lineId}/match`), { token: approver, body: { kind: 'bounce', id: done.body.id } });
    expect(matched.body, JSON.stringify(matched.body)).toMatchObject({ status: 'MATCHED', match: { kind: 'bounce' } });

    await expectReconciled(['2026-12-05', '2026-12-10', '2026-12-31']);

    const again = await bounce(receipt, { date: '2026-12-11' });
    expect(again.status).toBe(409);
    expect(again.body).toMatchObject({ code: 'bounce_already', details: { date: '2026-12-10' } });

    // The receipt is not emailed to the customer any more.
    const mailed = await call(app, 'POST', path(`ar-receipts/${receipt}/email`), { token: preparer, body: { language: 'en' } });
    expect(mailed.status).toBe(409);
    expect(mailed.body).toMatchObject({ code: 'receipt_email_bounced', details: { date: '2026-12-10' } });
  });

  it('refuses what it cannot undo', async () => {
    const plain = await receive('2026-12-03', 'USD', 10, [], { paymentMethod: 'BANK_TRANSFER', cheque: undefined });
    expect((await bounce(plain, { date: '2026-12-04' })).body).toMatchObject({ code: 'bounce_not_cheque' });

    const early = await receive('2026-12-03', 'USD', 10, []);
    const tooEarly = await bounce(early, { date: '2026-12-02' });
    expect(tooEarly.status).toBe(400);
    expect(tooEarly.body).toMatchObject({ code: 'bounce_too_early', details: { date: '2026-12-03' } });

    // Its credit applied to an invoice later.
    const inv = await invoice('2026-12-01', 'USD', 40);
    const applied = await receive('2026-12-03', 'USD', 40, []);
    const application = await call(app, 'POST', path('ar-applications'), {
      token: preparer, body: { sourceType: 'SETTLEMENT', sourceId: applied, invoiceId: inv, amount: 40, date: '2026-12-05', idempotencyKey: randomUUID() },
    });
    expect(application.status, JSON.stringify(application.body)).toBe(201);
    expect((await bounce(applied, { date: '2026-12-06' })).body).toMatchObject({ code: 'bounce_applied_later' });

    // Its credit refunded.
    const refunded = await receive('2026-12-03', 'USD', 30, []);
    const refund = await call(app, 'POST', path('ar-refunds'), {
      token: preparer,
      body: { sourceType: 'SETTLEMENT', sourceId: refunded, cashAccountId: banks.USD, refundNumber: `RF-${randomUUID().slice(0, 6)}`, date: '2026-12-04', amount: 5, idempotencyKey: randomUUID() },
    });
    expect(refund.status, JSON.stringify(refund.body)).toBe(201);
    expect((await bounce(refunded, { date: '2026-12-06' })).body).toMatchObject({ code: 'bounce_refunded' });

    const missing = await bounce(randomUUID(), { date: '2026-12-06' });
    expect(missing.status).toBe(404);
    expect(missing.body.code).toBe('receipt_not_found');
  });
});
