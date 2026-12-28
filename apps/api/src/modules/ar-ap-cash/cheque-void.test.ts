import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { TestData, call, integrationEnabled, login, startApp, type TestTenant } from '../../test/fixtures.js';

/**
 * A cheque the company issued that will not be paid, cancelled: the payment's journal reversed on
 * the day, the supplier invoices it paid open again, every report agreeing; not once the bank paid it.
 */
describe.skipIf(!integrationEnabled)('a cancelled supplier cheque', () => {
  let app: FastifyInstance;
  let data: TestData;
  let T: TestTenant;
  let preparer: string;
  let approver: string;
  let preparerEmail: string;
  let approverEmail: string;
  const acc: Record<string, string> = {};
  let supplierId: string;
  let bank: string;

  const path = (p: string) => `/entities/${T.entityId}/${p}`;
  const invoice = async (date: string, amount: number) => {
    const created = await call(app, 'POST', path('ap-invoices'), {
      token: preparer,
      body: {
        supplierId, apAccountId: acc.payable, invoiceNumber: `AP-${randomUUID().slice(0, 8)}`, invoiceDate: date, dueDate: '2026-12-31', currency: 'USD',
        idempotencyKey: randomUUID(), lines: [{ quantity: 1, unitPrice: amount, accountId: acc.expense }],
      },
    });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    expect((await call(app, 'POST', path(`ap-invoices/${created.body.id}/post`), { token: approver, body: {} })).status).toBe(200);
    return created.body.id as string;
  };
  const pay = async (date: string, amount: number, allocations: Array<{ invoiceId: string; amount: number }>, extra: Record<string, unknown> = {}) => {
    const res = await call(app, 'POST', path('ap-payments'), {
      token: preparer,
      body: {
        supplierId, paymentNumber: `P-${randomUUID().slice(0, 8)}`, paymentDate: date, currency: 'USD', amount, cashAccountId: bank, allocations,
        paymentMethod: 'CHEQUE', cheque: { number: `Q${randomUUID().slice(0, 6)}` }, idempotencyKey: randomUUID(), ...extra,
      },
    });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    return res.body.id as string;
  };
  const cancel = (paymentId: string, body: Record<string, unknown>) =>
    call(app, 'POST', path(`ap-payments/${paymentId}/void`), { token: preparer, body: { idempotencyKey: randomUUID(), ...body } });

  beforeAll(async () => {
    app = await startApp();
    data = new TestData();
    T = await data.tenant('chqvoid');
    preparerEmail = (await data.user('cv-preparer', { tenant: T, role: 'tenant_admin' })).email;
    preparer = (await login(app, preparerEmail)).accessToken;
    approverEmail = (await data.user('cv-approver', { tenant: T, role: 'tenant_admin' })).email;
    approver = (await login(app, approverEmail)).accessToken;
    const coa = (await data.owner.query(`INSERT INTO chart_of_accounts (legal_entity_id, name) VALUES ($1, 'Void test') RETURNING id`, [T.entityId])).rows[0].id;
    for (const [key, code, type, normal] of [
      ['bank', '1000', 'ASSET', 'DEBIT'], ['payable', '2100', 'LIABILITY', 'CREDIT'], ['expense', '6000', 'EXPENSE', 'DEBIT'],
    ] as const) {
      acc[key] = (await data.owner.query(
        `INSERT INTO account (chart_of_accounts_id, code, name_en, name_ar, account_type, normal_balance, active_from)
         VALUES ($1, $2, $2, $2, $3, $4, '2026-01-01') RETURNING id`, [coa, code, type, normal]
      )).rows[0].id;
    }
    supplierId = (await data.owner.query(
      `INSERT INTO supplier (tenant_id, legal_entity_id, code, name, account_id) VALUES ($1, $2, 'CV-S', 'CV-S', $3) RETURNING id`, [T.tenantId, T.entityId, acc.payable]
    )).rows[0].id;
    bank = (await call(app, 'POST', path('cash-accounts'), {
      token: preparer, body: { code: 'B-USD', name: 'Bank', accountType: 'BANK', currency: 'USD', glAccountId: acc.bank },
    })).body.id;
  });

  afterAll(async () => {
    await data?.cleanup();
    await app?.close();
  });

  it('reverses the payment on the day and opens its invoices again, seen everywhere', async () => {
    const inv = await invoice('2026-12-01', 100);
    const payment = await pay('2026-12-02', 130, [{ invoiceId: inv, amount: 100 }]);

    const done = await cancel(payment, { date: '2026-12-09', reason: 'Lost in the post' });
    expect(done.status, JSON.stringify(done.body)).toBe(201);
    expect(done.body).toMatchObject({ paymentId: payment, bouncedOn: '2026-12-09', reopened: [{ invoiceId: inv, amount: '100.0000' }] });
    const lines = (await data.owner.query(
      `SELECT a.code, SUM(l.debit_func)::text AS debit, SUM(l.credit_func)::text AS credit, MIN(h.source) AS source
       FROM journal_line l JOIN account a ON a.id = l.account_id JOIN journal_header h ON h.id = l.journal_id
       WHERE l.journal_id = $1 GROUP BY a.code ORDER BY a.code`, [done.body.journalId]
    )).rows;
    expect(lines).toEqual([
      { code: '1000', debit: '130.0000', credit: '0.0000', source: 'AP_CHEQUE_VOID' },
      { code: '2100', debit: '0.0000', credit: '130.0000', source: 'AP_CHEQUE_VOID' },
    ]);

    expect((await call(app, 'GET', path(`ap-payments/${payment}`), { token: approver })).body)
      .toMatchObject({ unapplied: '0.0000', bounce: { date: '2026-12-09', reason: 'Lost in the post', id: done.body.id } });
    const detail = (await call(app, 'GET', path(`ap-invoices/${inv}`), { token: approver })).body;
    expect(detail).toMatchObject({ status: 'POSTED', paid: '0.0000' });
    // Who entered and posted it, its journal and each line's account, for the printed voucher.
    expect(detail).toMatchObject({ createdByName: preparerEmail, postedByName: approverEmail, journalNumber: expect.any(String), postedAt: expect.any(String) });
    expect(detail.lines[0].account).toMatchObject({ code: expect.any(String), name: expect.any(String) });

    const ageing = async (asOf: string) => (await call(app, 'GET', path(`suppliers/ageing?asOf=${asOf}&currency=USD`), { token: approver })).body.rows
      .find((r: { partyId: string }) => r.partyId === supplierId);
    expect(await ageing('2026-12-05')).toMatchObject({ total: '-30.0000' });
    expect(await ageing('2026-12-09')).toMatchObject({ total: '100.0000' });
    const statement = (await call(app, 'GET', path(`suppliers/${supplierId}/statement?from=2026-12-01&to=2026-12-09&currency=USD`), { token: approver })).body;
    expect(statement.entries.at(-1)).toMatchObject({ type: 'BOUNCED_CHEQUE', invoiced: '130.0000', balance: '100.0000' });

    const register = (await call(app, 'GET', path('cheques/issued?from=2026-12-01&to=2026-12-31'), { token: approver })).body;
    expect(register.cheques.find((c: { documentId: string }) => c.documentId === payment)).toMatchObject({ bouncedOn: '2026-12-09' });
    const activity = (await call(app, 'GET', path(`cash-accounts/${bank}/activity`), { token: approver })).body;
    expect(activity.entries.find((e: { id: string }) => e.id === done.body.id)).toMatchObject({ kind: 'void_in', amount: '130.0000', paymentMethod: 'VOID', partyName: 'CV-S' });

    const recon = (await call(app, 'GET', path('ar-ap-reconciliation?asOfDate=2026-12-31'), { token: approver })).body;
    expect(recon.ap).toMatchObject({ difference: '0.0000', unexplained: '0.0000', otherEntries: [] });
    const recon5 = (await call(app, 'GET', path('ar-ap-reconciliation?asOfDate=2026-12-05'), { token: approver })).body;
    expect(recon5.ap).toMatchObject({ difference: '0.0000', unexplained: '0.0000' });

    expect((await cancel(payment, { date: '2026-12-10' })).body).toMatchObject({ code: 'cheque_void_already', details: { date: '2026-12-09' } });
  });

  it('refuses a cheque the bank has paid, and other cases it cannot undo', async () => {
    const cleared = await pay('2026-12-02', 40, []);
    const statement = await call(app, 'POST', path('bank-statements'), {
      token: approver,
      body: { cashAccountId: bank, statementDate: '2026-12-04', openingBalance: 0, closingBalance: -40, idempotencyKey: randomUUID(), lines: [{ date: '2026-12-04', amount: -40 }] },
    });
    expect(statement.status, JSON.stringify(statement.body)).toBe(201);
    const line = (await call(app, 'GET', path(`bank-statements/${statement.body.id}`), { token: approver })).body.lines[0].id;
    expect((await call(app, 'POST', path(`bank-statement-lines/${line}/match`), { token: approver, body: { kind: 'payment', id: cleared } })).status).toBe(200);
    const refused = await cancel(cleared, { date: '2026-12-06' });
    expect(refused.status).toBe(409);
    expect(refused.body).toMatchObject({ code: 'cheque_void_cleared', details: { date: '2026-12-04' } });

    const plain = await pay('2026-12-02', 5, [], { paymentMethod: 'BANK_TRANSFER', cheque: undefined });
    expect((await cancel(plain, { date: '2026-12-06' })).body.code).toBe('cheque_void_not_cheque');
    const early = await pay('2026-12-05', 5, []);
    expect((await cancel(early, { date: '2026-12-04' })).body).toMatchObject({ code: 'cheque_void_too_early', details: { date: '2026-12-05' } });
    expect((await cancel(randomUUID(), { date: '2026-12-06' })).body.code).toBe('payment_not_found');
  });
});
