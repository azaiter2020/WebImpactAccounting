import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { TestData, call, integrationEnabled, login, startApp, type TestTenant } from '../../test/fixtures.js';
import { refundFx } from './refunds.js';

describe('a refund in the company currency', () => {
  it('values the credit at its own rate and the cash at the refund\'s, the difference a gain or loss', () => {
    // 60 EUR left at 1.25 (75) paid back at 1.1 (66): the customer got 9 less, a gain.
    expect(refundFx('ar', '60', '1.1', { rate: '1.25', available: '60', availableFunc: '75.0000' }))
      .toEqual({ creditFunc: '75.0000', cashFunc: '66.0000', realizedFx: '9.0000' });
    // A supplier paying back 100 EUR left at 1 (100) when the euro is at 1.2 (120): a gain of 20.
    expect(refundFx('ap', '100', '1.2', { rate: '1', available: '100', availableFunc: '100.0000' }))
      .toEqual({ creditFunc: '100.0000', cashFunc: '120.0000', realizedFx: '20.0000' });
  });

  it('lets the last of the credit take what is left of it, part of it at its rate', () => {
    expect(refundFx('ar', '33.33', '1.1', { rate: '1.1', available: '33.33', availableFunc: '36.6700' }))
      .toEqual({ creditFunc: '36.6700', cashFunc: '36.6630', realizedFx: '0.0070' });
    expect(refundFx('ar', '10', '1.1', { rate: '1.1', available: '33.33', availableFunc: '36.6700' }))
      .toEqual({ creditFunc: '11.0000', cashFunc: '11.0000', realizedFx: '0.0000' });
  });
});

/**
 * Credit left on a customer's or supplier's account paid back in cash: out of (into) a
 * cash account, off the credit, any exchange difference booked, seen by the ageing, the
 * statement, the cash account and its bank reconciliation, and everything reconciled.
 */
describe.skipIf(!integrationEnabled)('refunding credit left on the account', () => {
  let app: FastifyInstance;
  let data: TestData;
  let T: TestTenant;
  let preparer: string;
  let approver: string;
  const acc: Record<string, string> = {};
  let customerId: string;
  let supplierId: string;
  const banks: Record<string, string> = {};

  const invoice = async (kind: 'ar' | 'ap', date: string, currency: string, amount: number, rate?: number) => {
    const created = await call(app, 'POST', `/entities/${T.entityId}/${kind}-invoices`, {
      token: preparer,
      body: {
        ...(kind === 'ar' ? { customerId, arAccountId: acc.receivable } : { supplierId, apAccountId: acc.payable }),
        invoiceNumber: `${kind}-${randomUUID().slice(0, 8)}`, invoiceDate: date, dueDate: '2026-12-31', currency,
        ...(rate ? { exchangeRate: rate } : {}), idempotencyKey: randomUUID(),
        lines: [{ quantity: 1, unitPrice: amount, accountId: kind === 'ar' ? acc.revenue : acc.expense }],
      },
    });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    expect((await call(app, 'POST', `/entities/${T.entityId}/${kind}-invoices/${created.body.id}/post`, { token: approver, body: {} })).status).toBe(200);
    return created.body.id as string;
  };
  const settle = async (kind: 'ar' | 'ap', date: string, currency: string, amount: number, allocations: Array<{ invoiceId: string; amount: number }>, rate?: number) => {
    const number = `${kind === 'ar' ? 'R' : 'P'}-${randomUUID().slice(0, 8)}`;
    const res = await call(app, 'POST', `/entities/${T.entityId}/${kind === 'ar' ? 'ar-receipts' : 'ap-payments'}`, {
      token: preparer,
      body: {
        ...(kind === 'ar' ? { customerId, receiptNumber: number, receiptDate: date } : { supplierId, paymentNumber: number, paymentDate: date }),
        currency, amount, ...(rate ? { exchangeRate: rate } : {}), paymentMethod: 'BANK_TRANSFER', cashAccountId: banks[currency], allocations, idempotencyKey: randomUUID(),
      },
    });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    return res.body.id as string;
  };
  const refund = (kind: 'ar' | 'ap', body: Record<string, unknown>) =>
    call(app, 'POST', `/entities/${T.entityId}/${kind}-refunds`, {
      token: preparer, body: { refundNumber: `RF-${randomUUID().slice(0, 8)}`, idempotencyKey: randomUUID(), ...body },
    });
  const reconcile = async (asOfDate: string) => {
    const res = await call(app, 'GET', `/entities/${T.entityId}/ar-ap-reconciliation?asOfDate=${asOfDate}`, { token: approver });
    expect(res.status).toBe(200);
    return res.body;
  };
  const expectReconciled = async (dates: string[]) => {
    for (const date of dates) {
      const r = await reconcile(date);
      for (const side of [r.ar, r.ap]) expect(side, date).toMatchObject({ difference: '0.0000', unexplained: '0.0000', otherEntries: [] });
    }
  };
  const journalOf = async (journalId: string) =>
    (await data.owner.query(
      `SELECT a.code, l.debit_func::text AS debit, l.credit_func::text AS credit, h.source
       FROM journal_line l JOIN account a ON a.id = l.account_id JOIN journal_header h ON h.id = l.journal_id
       WHERE l.journal_id = $1 ORDER BY a.code`, [journalId]
    )).rows;

  beforeAll(async () => {
    app = await startApp();
    data = new TestData();
    T = await data.tenant('refunds');
    await data.currencies(T, 'EUR');
    const p = await data.user('rf-preparer', { tenant: T, role: 'tenant_admin' });
    const a = await data.user('rf-approver', { tenant: T, role: 'tenant_admin' });
    preparer = (await login(app, p.email)).accessToken;
    approver = (await login(app, a.email)).accessToken;
    const coa = (await data.owner.query(`INSERT INTO chart_of_accounts (legal_entity_id, name) VALUES ($1, 'Refunds test') RETURNING id`, [T.entityId])).rows[0].id;
    for (const [key, code, type, normal] of [
      ['bank', '1000', 'ASSET', 'DEBIT'], ['receivable', '1100', 'ASSET', 'DEBIT'], ['payable', '2100', 'LIABILITY', 'CREDIT'],
      ['revenue', '4000', 'REVENUE', 'CREDIT'], ['expense', '6000', 'EXPENSE', 'DEBIT'], ['fxGain', '7900', 'REVENUE', 'CREDIT'], ['fxLoss', '8900', 'EXPENSE', 'DEBIT'],
    ] as const) {
      acc[key] = (await data.owner.query(
        `INSERT INTO account (chart_of_accounts_id, code, name_en, name_ar, account_type, normal_balance, active_from)
         VALUES ($1, $2, $2, $2, $3, $4, '2026-01-01') RETURNING id`, [coa, code, type, normal]
      )).rows[0].id;
    }
    const party = async (table: string, code: string, account: string) => (await data.owner.query(
      `INSERT INTO ${table} (tenant_id, legal_entity_id, code, name, account_id) VALUES ($1, $2, $3, $3, $4) RETURNING id`, [T.tenantId, T.entityId, code, account]
    )).rows[0].id as string;
    customerId = await party('customer', 'RF-C', acc.receivable!);
    supplierId = await party('supplier', 'RF-S', acc.payable!);
    await data.owner.query(
      'INSERT INTO fx_realized_accounts (legal_entity_id, tenant_id, gain_account_id, loss_account_id, updated_by) VALUES ($1, $2, $3, $4, $5)',
      [T.entityId, T.tenantId, acc.fxGain, acc.fxLoss, p.id]
    );
    for (const currency of ['USD', 'EUR']) {
      banks[currency] = (await call(app, 'POST', `/entities/${T.entityId}/cash-accounts`, {
        token: preparer, body: { code: `B-${currency}`, name: currency, accountType: 'BANK', currency, glAccountId: acc.bank },
      })).body.id;
    }
  });

  afterAll(async () => {
    await data?.cleanup();
    await app?.close();
  });

  it('pays a customer back part of their unapplied cash, seen everywhere the account is', async () => {
    const first = await invoice('ar', '2026-12-01', 'USD', 100);
    const receipt = await settle('ar', '2026-12-02', 'USD', 150, [{ invoiceId: first, amount: 100 }]);

    const key = randomUUID();
    const body = { sourceType: 'SETTLEMENT', sourceId: receipt, cashAccountId: banks.USD, refundNumber: 'RF-USD-1', date: '2026-12-05', amount: 30, idempotencyKey: key };
    const done = await refund('ar', body);
    expect(done.status, JSON.stringify(done.body)).toBe(201);
    expect(done.body).toMatchObject({ refunded: '30.0000', realizedFx: '0.0000' });
    // The same request again gives the same answer and pays out nothing more.
    const again = await refund('ar', body);
    expect([again.status, again.body.id]).toEqual([200, done.body.id]);
    expect(await journalOf(done.body.journalId)).toEqual([
      { code: '1000', debit: '0.0000', credit: '30.0000', source: 'AR_REFUND' },
      { code: '1100', debit: '30.0000', credit: '0.0000', source: 'AR_REFUND' },
    ]);
    expect((await data.owner.query('SELECT unapplied_amount::text AS u FROM ar_receipt WHERE id = $1', [receipt])).rows[0].u).toBe('20.0000');

    // What is left to use on an invoice is less the refund.
    const next = await invoice('ar', '2026-12-06', 'USD', 10);
    const available = await call(app, 'GET', `/entities/${T.entityId}/ar-applications/available?invoiceId=${next}`, { token: approver });
    expect(available.body.credits).toEqual([expect.objectContaining({ id: receipt, available: '20.0000' })]);

    // Listed with the receipt it came from.
    const list = await call(app, 'GET', `/entities/${T.entityId}/ar-refunds?sourceId=${receipt}`, { token: approver });
    expect(list.body.refunds).toEqual([expect.objectContaining({
      number: 'RF-USD-1', date: '2026-12-05', amount: '30.0000', currency: 'USD', sourceType: 'SETTLEMENT', sourceId: receipt, partyName: 'RF-C', cashAccount: 'B-USD USD',
    })]);

    // One refund, for its printed voucher.
    const one = await call(app, 'GET', `/entities/${T.entityId}/ar-refunds/${done.body.id}`, { token: approver });
    expect(one.status, JSON.stringify(one.body)).toBe(200);
    expect(one.body).toMatchObject({
      number: 'RF-USD-1', date: '2026-12-05', amount: '30.0000', currency: 'USD', sourceType: 'SETTLEMENT', sourceId: receipt,
      party: { id: customerId, code: 'RF-C' }, cashAccount: 'B-USD USD', journalNumber: expect.any(String), createdByName: expect.any(String),
    });
    expect((await call(app, 'GET', `/entities/${T.entityId}/ap-refunds/${done.body.id}`, { token: approver })).body.code).toBe('refund_not_found');

    // Ageing: 50 unapplied before the refund, 20 after.
    const ageing = async (asOf: string) => (await call(app, 'GET', `/entities/${T.entityId}/customers/ageing?asOf=${asOf}&currency=USD`, { token: approver })).body.rows
      .find((r: { partyId: string }) => r.partyId === customerId);
    expect(await ageing('2026-12-04')).toMatchObject({ unapplied: '50.0000', total: '-50.0000' });
    expect(await ageing('2026-12-05')).toMatchObject({ unapplied: '20.0000', total: '-20.0000' });

    // The statement shows it adding back to the balance.
    const statement = (await call(app, 'GET', `/entities/${T.entityId}/customers/${customerId}/statement?from=2026-12-01&to=2026-12-05&currency=USD`, { token: approver })).body;
    expect(statement.entries.at(-1)).toMatchObject({ type: 'REFUND', number: 'RF-USD-1', invoiced: '30.0000', paid: '0.0000', balance: '-20.0000' });
    expect(statement.totals.refunded).toBe('30.0000');
    const later = (await call(app, 'GET', `/entities/${T.entityId}/customers/${customerId}/statement?from=2026-12-06&to=2026-12-06&currency=USD`, { token: approver })).body;
    expect(later.openingBalance).toBe('-20.0000');

    // The cash account shows the money going out, and its bank statement line matches it.
    const activity = (await call(app, 'GET', `/entities/${T.entityId}/cash-accounts/${banks.USD}/activity`, { token: approver })).body;
    expect(activity.entries.find((e: { number: string }) => e.number === 'RF-USD-1')).toMatchObject({ kind: 'refund_out', amount: '30.0000' });
    const statementMade = await call(app, 'POST', `/entities/${T.entityId}/bank-statements`, {
      token: approver,
      body: { cashAccountId: banks.USD, statementDate: '2026-12-05', openingBalance: 0, closingBalance: 120, idempotencyKey: randomUUID(),
        lines: [{ date: '2026-12-02', amount: 150 }, { date: '2026-12-05', description: 'Refund RF-C', amount: -30 }] },
    });
    expect(statementMade.status, JSON.stringify(statementMade.body)).toBe(201);
    const read = (await call(app, 'GET', `/entities/${T.entityId}/bank-statements/${statementMade.body.id}`, { token: approver })).body;
    expect(read.lines[1].suggestion).toMatchObject({ kind: 'refund_out', number: 'RF-USD-1', partyName: 'RF-C' });
    const matched = await call(app, 'POST', `/entities/${T.entityId}/bank-statement-lines/${read.lines[1].id}/match`, { token: approver, body: { kind: 'refund', id: done.body.id } });
    expect(matched.body, JSON.stringify(matched.body)).toMatchObject({ status: 'MATCHED', match: { kind: 'refund_out', number: 'RF-USD-1' } });

    await expectReconciled(['2026-12-04', '2026-12-05']);
  });

  it('books the exchange difference between the receipt\'s rate and the refund\'s', async () => {
    const receipt = await settle('ar', '2026-12-07', 'EUR', 60, [], 1.25);
    const done = await refund('ar', { sourceType: 'SETTLEMENT', sourceId: receipt, cashAccountId: banks.EUR, date: '2026-12-09', amount: 60, exchangeRate: 1.1 });
    expect(done.status, JSON.stringify(done.body)).toBe(201);
    expect(done.body).toMatchObject({ realizedFx: '9.0000', exchangeRate: '1.10000000' });
    expect(await journalOf(done.body.journalId)).toEqual([
      { code: '1000', debit: '0.0000', credit: '66.0000', source: 'AR_REFUND' },
      { code: '1100', debit: '75.0000', credit: '0.0000', source: 'AR_REFUND' },
      { code: '7900', debit: '0.0000', credit: '9.0000', source: 'AR_REFUND' },
    ]);
    // All of it gone: nothing left to refund.
    const more = await refund('ar', { sourceType: 'SETTLEMENT', sourceId: receipt, cashAccountId: banks.EUR, date: '2026-12-09', amount: 1, exchangeRate: 1.1 });
    expect([more.status, more.body.code]).toEqual([404, 'refund_source_not_found']);
    await expectReconciled(['2026-12-08', '2026-12-09', '2026-12-31']);
  });

  it('pays back a credit note\'s credit left on the account', async () => {
    const credited = await invoice('ar', '2026-12-10', 'EUR', 50, 1.2);
    await settle('ar', '2026-12-10', 'EUR', 50, [{ invoiceId: credited, amount: 50 }], 1.2);
    const note = await call(app, 'POST', `/entities/${T.entityId}/ar-credit-notes`, {
      token: preparer,
      body: { invoiceId: credited, creditNumber: 'CN-RF', creditDate: '2026-12-11', reason: 'Returned', idempotencyKey: randomUUID(), lines: [{ quantity: 1, unitPrice: 20, accountId: acc.revenue }] },
    });
    expect((await call(app, 'POST', `/entities/${T.entityId}/ar-credit-notes/${note.body.id}/post`, { token: approver, body: {} })).body).toMatchObject({ leftOnAccount: '20.0000' });
    const early = await refund('ar', { sourceType: 'CREDIT_NOTE', sourceId: note.body.id, cashAccountId: banks.EUR, date: '2026-12-10', amount: 5, exchangeRate: 1.3 });
    expect([early.status, early.body.code, early.body.details]).toEqual([400, 'refund_too_early', { number: 'CN-RF', date: '2026-12-11' }]);
    const done = await refund('ar', { sourceType: 'CREDIT_NOTE', sourceId: note.body.id, cashAccountId: banks.EUR, date: '2026-12-12', amount: 20, exchangeRate: 1.3 });
    expect(done.status, JSON.stringify(done.body)).toBe(201);
    // 20 left at 1.2 (24) paid back at 1.3 (26): a loss of 2.
    expect(done.body.realizedFx).toBe('-2.0000');
    expect(await journalOf(done.body.journalId)).toEqual([
      { code: '1000', debit: '0.0000', credit: '26.0000', source: 'AR_REFUND' },
      { code: '1100', debit: '24.0000', credit: '0.0000', source: 'AR_REFUND' },
      { code: '8900', debit: '2.0000', credit: '0.0000', source: 'AR_REFUND' },
    ]);
    const one = await call(app, 'GET', `/entities/${T.entityId}/ar-credit-notes/${note.body.id}`, { token: approver });
    expect(one.body).toMatchObject({ leftOnAccount: '0.0000', refunded: '20.0000' });
    await expectReconciled(['2026-12-11', '2026-12-12']);
  });

  it('takes back a supplier\'s refund of an overpayment, money into the bank', async () => {
    const payment = await settle('ap', '2026-12-14', 'EUR', 100, [], 1);
    const done = await refund('ap', { sourceType: 'SETTLEMENT', sourceId: payment, cashAccountId: banks.EUR, date: '2026-12-16', amount: 100, exchangeRate: 1.2 });
    expect(done.status, JSON.stringify(done.body)).toBe(201);
    expect(done.body.realizedFx).toBe('20.0000');
    expect(await journalOf(done.body.journalId)).toEqual([
      { code: '1000', debit: '120.0000', credit: '0.0000', source: 'AP_REFUND' },
      { code: '2100', debit: '0.0000', credit: '100.0000', source: 'AP_REFUND' },
      { code: '7900', debit: '0.0000', credit: '20.0000', source: 'AP_REFUND' },
    ]);
    const activity = (await call(app, 'GET', `/entities/${T.entityId}/cash-accounts/${banks.EUR}/activity`, { token: approver })).body;
    expect(activity.entries.find((e: { id: string }) => e.id === done.body.id)).toMatchObject({ kind: 'refund_in', amount: '100.0000' });
    // Owed 100 back the day before; nothing once it is paid back, so off the ageing.
    const ageing = async (asOf: string) => (await call(app, 'GET', `/entities/${T.entityId}/suppliers/ageing?asOf=${asOf}&currency=EUR`, { token: approver })).body.rows
      .find((r: { partyId: string }) => r.partyId === supplierId);
    expect(await ageing('2026-12-15')).toMatchObject({ unapplied: '100.0000', total: '-100.0000' });
    expect(await ageing('2026-12-16')).toBeUndefined();
    await expectReconciled(['2026-12-15', '2026-12-16']);
  });

  it('refuses a refund that is more than is left, in another currency, or with a number already used', async () => {
    const receipt = await settle('ar', '2026-12-17', 'USD', 40, []);
    const over = await refund('ar', { sourceType: 'SETTLEMENT', sourceId: receipt, cashAccountId: banks.USD, date: '2026-12-17', amount: 41 });
    expect([over.status, over.body.code, over.body.details]).toEqual([400, 'refund_exceeds_available', { number: expect.any(String), available: '40.0000' }]);
    const wrongCash = await refund('ar', { sourceType: 'SETTLEMENT', sourceId: receipt, cashAccountId: banks.EUR, date: '2026-12-17', amount: 10, exchangeRate: 1 });
    expect([wrongCash.status, wrongCash.body.code]).toEqual([400, 'cash_account_currency']);
    const wrongType = await refund('ar', { sourceType: 'CREDIT_NOTE', sourceId: receipt, cashAccountId: banks.USD, date: '2026-12-17', amount: 10 });
    expect([wrongType.status, wrongType.body.code]).toEqual([404, 'refund_source_not_found']);
    const used = await refund('ar', { sourceType: 'SETTLEMENT', sourceId: receipt, cashAccountId: banks.USD, date: '2026-12-17', amount: 10, refundNumber: 'RF-USD-1' });
    expect([used.status, used.body.code]).toEqual([409, 'refund_number_used']);
    // Someone who cannot record receipts cannot pay refunds either.
    const reader = await data.user('rf-reader', { tenant: T, role: 'auditor' });
    const readerToken = (await login(app, reader.email)).accessToken;
    const denied = await call(app, 'POST', `/entities/${T.entityId}/ar-refunds`, {
      token: readerToken, body: { sourceType: 'SETTLEMENT', sourceId: receipt, cashAccountId: banks.USD, refundNumber: 'RF-X', date: '2026-12-17', amount: 1, idempotencyKey: randomUUID() },
    });
    expect(denied.status).toBe(403);
    expect((await data.owner.query('SELECT unapplied_amount::text AS u FROM ar_receipt WHERE id = $1', [receipt])).rows[0].u).toBe('40.0000');
    await expectReconciled(['2026-12-17']);
  });

  it('numbers a refund saved without a number from the company\'s refund series', async () => {
    const owed = await invoice('ar', '2026-12-20', 'USD', 10);
    const receipt = await settle('ar', '2026-12-21', 'USD', 30, [{ invoiceId: owed, amount: 10 }]);
    const body = { sourceType: 'SETTLEMENT', sourceId: receipt, cashAccountId: banks.USD, refundNumber: '', date: '2026-12-22', amount: 5 };
    await call(app, 'DELETE', `/entities/${T.entityId}/document-series/REFUND`, { token: preparer });
    expect((await refund('ar', body)).body.code).toBe('refund_number_needed');
    expect((await call(app, 'PUT', `/entities/${T.entityId}/document-series/REFUND`, { token: preparer, body: { prefix: 'RF-', nextNumber: 1, digits: 3 } })).status).toBe(200);
    const key = randomUUID();
    const done = await refund('ar', { ...body, idempotencyKey: key });
    expect(done.status, JSON.stringify(done.body)).toBe(201);
    expect(done.body.number).toBe('RF-001');
    expect((await refund('ar', { ...body, idempotencyKey: key })).body).toMatchObject({ id: done.body.id, number: 'RF-001' });
  });
});
