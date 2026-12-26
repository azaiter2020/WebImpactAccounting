import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { TestData, call, integrationEnabled, login, startApp, type TestTenant } from '../../test/fixtures.js';
import { applicationFx } from './applications.js';

describe('an application in the company currency', () => {
  it('values the credit at its rate and the invoice at its own, the difference a gain or loss', () => {
    // 60 EUR received at 1.25 (75), used on an invoice at 1.1 (66): a 9 gain on a receivable.
    expect(applicationFx('receivable', '60', { rate: '1.25', available: '60', availableFunc: '75.0000' }, { rate: '1.1', open: '100', totalFunc: '110.0000', settledFunc: '0' }))
      .toEqual({ creditFunc: '75.0000', settledFunc: '66.0000', realizedFx: '9.0000' });
    // A payable the other way round: paying with a credit worth less than the invoice is a gain.
    expect(applicationFx('payable', '100', { rate: '1', available: '100', availableFunc: '100.0000' }, { rate: '1.2', open: '100', totalFunc: '120.0000', settledFunc: '0' }))
      .toEqual({ creditFunc: '100.0000', settledFunc: '120.0000', realizedFx: '20.0000' });
  });

  it('lets the last of the credit and the closing of the invoice take what is left', () => {
    const fx = applicationFx('receivable', '33.33', { rate: '1.1', available: '33.33', availableFunc: '36.6700' }, { rate: '1.1', open: '33.33', totalFunc: '36.6600', settledFunc: '0' });
    expect(fx).toEqual({ creditFunc: '36.6700', settledFunc: '36.6600', realizedFx: '0.0100' });
    // Part of each: both at their rates.
    expect(applicationFx('receivable', '10', { rate: '1.1', available: '33.33', availableFunc: '36.6700' }, { rate: '1.1', open: '33.33', totalFunc: '36.6600', settledFunc: '0' }))
      .toEqual({ creditFunc: '11.0000', settledFunc: '11.0000', realizedFx: '0.0000' });
  });
});

/**
 * Unapplied cash and credit left on the account, used later on another open invoice
 * of the same customer or supplier: off the invoice, off the credit, any exchange
 * difference booked that day, and everything still reconciled.
 */
describe.skipIf(!integrationEnabled)('applying credits later', () => {
  let app: FastifyInstance;
  let data: TestData;
  let T: TestTenant;
  let preparer: string;
  let approver: string;
  const acc: Record<string, string> = {};
  let customerId: string;
  let otherCustomerId: string;
  let supplierId: string;
  const banks: Record<string, string> = {};

  const invoice = async (kind: 'ar' | 'ap', date: string, currency: string, amount: number, rate?: number, party?: string) => {
    const created = await call(app, 'POST', `/entities/${T.entityId}/${kind}-invoices`, {
      token: preparer,
      body: {
        ...(kind === 'ar' ? { customerId: party ?? customerId, arAccountId: acc.receivable } : { supplierId, apAccountId: acc.payable }),
        invoiceNumber: `${kind}-${randomUUID().slice(0, 8)}`, invoiceDate: date, dueDate: '2026-12-31', currency,
        ...(rate ? { exchangeRate: rate } : {}), idempotencyKey: randomUUID(),
        lines: [{ quantity: 1, unitPrice: amount, accountId: kind === 'ar' ? acc.revenue : acc.expense }],
      },
    });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    expect((await call(app, 'POST', `/entities/${T.entityId}/${kind}-invoices/${created.body.id}/post`, { token: approver, body: {} })).status).toBe(200);
    return created.body.id as string;
  };
  const settle = async (kind: 'ar' | 'ap', date: string, currency: string, amount: number, allocations: Array<{ invoiceId: string; amount: number }>, rate?: number, party?: string) => {
    const res = await call(app, 'POST', `/entities/${T.entityId}/${kind === 'ar' ? 'ar-receipts' : 'ap-payments'}`, {
      token: preparer,
      body: {
        ...(kind === 'ar' ? { customerId: party ?? customerId, receiptNumber: `R-${randomUUID().slice(0, 8)}`, receiptDate: date } : { supplierId, paymentNumber: `P-${randomUUID().slice(0, 8)}`, paymentDate: date }),
        currency, amount, ...(rate ? { exchangeRate: rate } : {}), paymentMethod: 'BANK_TRANSFER', cashAccountId: banks[currency], allocations, idempotencyKey: randomUUID(),
      },
    });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    return res.body.id as string;
  };
  const apply = (kind: 'ar' | 'ap', body: Record<string, unknown>) =>
    call(app, 'POST', `/entities/${T.entityId}/${kind}-applications`, { token: preparer, body: { idempotencyKey: randomUUID(), ...body } });
  const reconcile = async (asOfDate: string) => {
    const res = await call(app, 'GET', `/entities/${T.entityId}/ar-ap-reconciliation?asOfDate=${asOfDate}`, { token: approver });
    expect(res.status).toBe(200);
    return res.body;
  };
  const expectReconciled = async (dates: string[]) => {
    for (const date of dates) {
      const r = await reconcile(date);
      for (const side of [r.ar, r.ap]) expect(side, date).toMatchObject({ difference: '0.0000', unexplained: '0.0000' });
    }
  };
  const invoiceRow = async (kind: 'ar' | 'ap', id: string) =>
    (await data.owner.query(`SELECT status, paid_amount::text AS paid FROM ${kind}_invoice WHERE id = $1`, [id])).rows[0];
  const journalOf = async (journalId: string) =>
    (await data.owner.query(
      `SELECT a.code, l.debit_func::text AS debit, l.credit_func::text AS credit, h.accounting_date::text AS date, h.source
       FROM journal_line l JOIN account a ON a.id = l.account_id JOIN journal_header h ON h.id = l.journal_id
       WHERE l.journal_id = $1 ORDER BY a.code`, [journalId]
    )).rows;

  beforeAll(async () => {
    app = await startApp();
    data = new TestData();
    T = await data.tenant('applications');
    await data.currencies(T, 'EUR');
    const p = await data.user('ap-preparer', { tenant: T, role: 'tenant_admin' });
    const a = await data.user('ap-approver', { tenant: T, role: 'tenant_admin' });
    preparer = (await login(app, p.email)).accessToken;
    approver = (await login(app, a.email)).accessToken;
    const coa = (await data.owner.query(`INSERT INTO chart_of_accounts (legal_entity_id, name) VALUES ($1, 'Applications test') RETURNING id`, [T.entityId])).rows[0].id;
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
    customerId = await party('customer', 'AP-C', acc.receivable!);
    otherCustomerId = await party('customer', 'AP-C2', acc.receivable!);
    supplierId = await party('supplier', 'AP-S', acc.payable!);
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

  it('uses a receipt\'s unapplied cash on another invoice later, with no journal when the rates agree', async () => {
    const first = await invoice('ar', '2026-12-01', 'USD', 100);
    const receipt = await settle('ar', '2026-12-02', 'USD', 150, [{ invoiceId: first, amount: 100 }]);
    const second = await invoice('ar', '2026-12-03', 'USD', 80);

    const available = await call(app, 'GET', `/entities/${T.entityId}/ar-applications/available?invoiceId=${second}`, { token: approver });
    expect(available.body.credits).toEqual([expect.objectContaining({ type: 'RECEIPT', id: receipt, available: '50.0000', currency: 'USD' })]);

    const key = randomUUID();
    const applied = await apply('ar', { sourceType: 'SETTLEMENT', sourceId: receipt, invoiceId: second, amount: 50, date: '2026-12-05', idempotencyKey: key });
    expect(applied.status, JSON.stringify(applied.body)).toBe(201);
    expect(applied.body).toEqual({ applied: '50.0000', realizedFx: '0.0000', journalId: null });
    // The same request again gives the same answer and applies nothing more.
    const again = await apply('ar', { sourceType: 'SETTLEMENT', sourceId: receipt, invoiceId: second, amount: 50, date: '2026-12-05', idempotencyKey: key });
    expect(again.status).toBe(200);
    expect(await invoiceRow('ar', second)).toEqual({ status: 'POSTED', paid: '50.0000' });
    expect((await data.owner.query('SELECT unapplied_amount::text AS u FROM ar_receipt WHERE id = $1', [receipt])).rows[0].u).toBe('0.0000');

    // The invoice lists it on the day it was applied.
    const detail = await call(app, 'GET', `/entities/${T.entityId}/ar-invoices/${second}`, { token: approver });
    expect(detail.body.settlements).toEqual([expect.objectContaining({ id: receipt, date: '2026-12-05', amount: '50.0000', type: 'RECEIPT' })]);
    // The ageing counts it from that day: before, 80 open and 50 unapplied; after, 30 open.
    const ageing = async (asOf: string) => (await call(app, 'GET', `/entities/${T.entityId}/customers/ageing?asOf=${asOf}&currency=USD`, { token: approver })).body.rows
      .find((r: { partyId: string }) => r.partyId === customerId);
    expect(await ageing('2026-12-04')).toMatchObject({ unapplied: '50.0000', total: '30.0000' });
    expect(await ageing('2026-12-05')).toMatchObject({ unapplied: '0.0000', total: '30.0000' });
    await expectReconciled(['2026-12-04', '2026-12-05']);
  });

  it('books the exchange difference between the receipt\'s rate and the invoice\'s on the day', async () => {
    const inv = await invoice('ar', '2026-12-06', 'EUR', 100, 1.1);
    const receipt = await settle('ar', '2026-12-07', 'EUR', 60, [], 1.25);
    const applied = await apply('ar', { sourceType: 'SETTLEMENT', sourceId: receipt, invoiceId: inv, amount: 60, date: '2026-12-09' });
    expect(applied.status, JSON.stringify(applied.body)).toBe(201);
    expect(applied.body.realizedFx).toBe('9.0000');
    expect(await journalOf(applied.body.journalId)).toEqual([
      { code: '1100', debit: '9.0000', credit: '0.0000', date: '2026-12-09', source: 'AR_APPLICATION' },
      { code: '7900', debit: '0.0000', credit: '9.0000', date: '2026-12-09', source: 'AR_APPLICATION' },
    ]);
    await expectReconciled(['2026-12-07', '2026-12-08', '2026-12-09', '2026-12-31']);
  });

  it('uses a credit note\'s credit left on the account on another invoice', async () => {
    const credited = await invoice('ar', '2026-12-10', 'EUR', 50, 1.2);
    await settle('ar', '2026-12-10', 'EUR', 50, [{ invoiceId: credited, amount: 50 }], 1.2);
    const note = await call(app, 'POST', `/entities/${T.entityId}/ar-credit-notes`, {
      token: preparer,
      body: { invoiceId: credited, creditNumber: 'CN-LATER', creditDate: '2026-12-11', reason: 'Overcharged', idempotencyKey: randomUUID(), lines: [{ quantity: 1, unitPrice: 20, accountId: acc.revenue }] },
    });
    expect((await call(app, 'POST', `/entities/${T.entityId}/ar-credit-notes/${note.body.id}/post`, { token: approver, body: {} })).body).toMatchObject({ leftOnAccount: '20.0000' });
    const next = await invoice('ar', '2026-12-12', 'EUR', 100, 1);
    const applied = await apply('ar', { sourceType: 'CREDIT_NOTE', sourceId: note.body.id, invoiceId: next, amount: 20, date: '2026-12-13' });
    expect(applied.status, JSON.stringify(applied.body)).toBe(201);
    // 20 left at 1.2 (24) used on an invoice at 1 (20): a 4 gain.
    expect(applied.body.realizedFx).toBe('4.0000');
    const one = await call(app, 'GET', `/entities/${T.entityId}/ar-credit-notes/${note.body.id}`, { token: approver });
    expect(one.body).toMatchObject({ leftOnAccount: '0.0000', usedLater: '20.0000' });
    expect(await invoiceRow('ar', next)).toEqual({ status: 'POSTED', paid: '20.0000' });
    const detail = await call(app, 'GET', `/entities/${T.entityId}/ar-invoices/${next}`, { token: approver });
    expect(detail.body.settlements).toEqual([expect.objectContaining({ number: 'CN-LATER', type: 'CREDIT_NOTE', date: '2026-12-13' })]);
    // Nothing left to use.
    const more = await apply('ar', { sourceType: 'CREDIT_NOTE', sourceId: note.body.id, invoiceId: next, amount: 1, date: '2026-12-13' });
    expect([more.status, more.body.code]).toEqual([404, 'application_source_not_found']);
    await expectReconciled(['2026-12-11', '2026-12-12', '2026-12-13']);
  });

  it('uses a supplier payment\'s unapplied cash, a gain when the invoice was booked dearer', async () => {
    const inv = await invoice('ap', '2026-12-14', 'EUR', 100, 1.2);
    const payment = await settle('ap', '2026-12-15', 'EUR', 100, [], 1);
    const applied = await apply('ap', { sourceType: 'SETTLEMENT', sourceId: payment, invoiceId: inv, amount: 100, date: '2026-12-16' });
    expect(applied.status, JSON.stringify(applied.body)).toBe(201);
    expect(applied.body.realizedFx).toBe('20.0000');
    expect(await journalOf(applied.body.journalId)).toEqual([
      expect.objectContaining({ code: '2100', debit: '20.0000', credit: '0.0000' }),
      expect.objectContaining({ code: '7900', debit: '0.0000', credit: '20.0000' }),
    ]);
    expect(await invoiceRow('ap', inv)).toEqual({ status: 'PAID', paid: '100.0000' });
    await expectReconciled(['2026-12-15', '2026-12-16']);
  });

  it('refuses another customer\'s invoice, another currency, too much, and too early', async () => {
    const receipt = await settle('ar', '2026-12-17', 'USD', 40, []);
    const others = await invoice('ar', '2026-12-17', 'USD', 10, undefined, otherCustomerId);
    const euro = await invoice('ar', '2026-12-17', 'EUR', 10, 1.1);
    const small = await invoice('ar', '2026-12-18', 'USD', 10);
    const big = await invoice('ar', '2026-12-17', 'USD', 100);
    const refused = async (body: Record<string, unknown>) => (await apply('ar', { sourceType: 'SETTLEMENT', sourceId: receipt, date: '2026-12-19', ...body })).body;
    expect(await refused({ invoiceId: others, amount: 5 })).toMatchObject({ code: 'application_other_party' });
    expect(await refused({ invoiceId: euro, amount: 5 })).toMatchObject({ code: 'application_other_currency', details: { currency: 'USD', invoiceCurrency: 'EUR' } });
    expect(await refused({ invoiceId: small, amount: 11 })).toMatchObject({ code: 'application_exceeds_open', details: { open: '10.0000' } });
    expect(await refused({ invoiceId: big, amount: 41 })).toMatchObject({ code: 'application_exceeds_available', details: { available: '40.0000' } });
    expect(await refused({ invoiceId: small, amount: 5, date: '2026-12-17' })).toMatchObject({ code: 'application_too_early', details: { date: '2026-12-18' } });
    await expectReconciled(['2026-12-31']);
  });

  it('keeps an allocation that booked an exchange difference fixed in the database', async () => {
    const allocation = (await data.owner.query(
      `SELECT a.id FROM ar_receipt_allocation a JOIN ar_receipt r ON r.id = a.receipt_id
       WHERE r.legal_entity_id = $1 AND a.journal_id IS NOT NULL LIMIT 1`, [T.entityId])).rows[0];
    expect(allocation).toBeDefined();
    await expect(data.owner.query('UPDATE ar_receipt_allocation SET amount = amount + 1 WHERE id = $1', [allocation.id]))
      .rejects.toThrow(/^Allocation .+ is posted: it cannot be changed$/);
  });
});
