import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { TestData, call, integrationEnabled, login, startApp, type TestTenant } from '../../test/fixtures.js';
import { Money } from '@impact-erp/domain';
import { creditFunctional, creditTotals } from './credit-notes.js';

describe('credit note amounts', () => {
  it('rounds each line before adding them up', () => {
    const t = creditTotals([{ quantity: 3, unitPrice: 0.335, taxAmount: 0.104 }, { quantity: 1, unitPrice: 10, taxAmount: 1 }]);
    expect([t.subtotal, t.taxAmount, t.total].map((m) => Money.toString(m))).toEqual(['11.0050', '1.1040', '12.1090']);
  });

  it('puts the rounding left on a closing credit on the last line', () => {
    const amounts = [{ accountId: 'a', txn: '33.3300' }, { accountId: 'b', txn: '33.3300' }];
    expect(creditFunctional(amounts, '1.1', null)).toEqual({ lines: ['36.6630', '36.6630'], total: '73.3260' });
    expect(creditFunctional(amounts, '1.1', '73.3300')).toEqual({ lines: ['36.6630', '36.6670'], total: '73.3300' });
  });
});

/**
 * Customer and supplier credit notes against posted invoices: written as a draft,
 * posted by someone else at the invoice's rate, taken off what the invoice has
 * open, and counted in the reconciliation, ageing, statements and tax facts.
 */
describe.skipIf(!integrationEnabled)('credit notes', () => {
  let app: FastifyInstance;
  let data: TestData;
  let T: TestTenant;
  let preparer: string;
  let preparerId: string;
  let approver: string;
  const acc: Record<string, string> = {};
  let customerId: string;
  let supplierId: string;

  const invoice = async (kind: 'ar' | 'ap', date: string, currency: string, amount: number, tax = 0, rate?: number) => {
    const created = await call(app, 'POST', `/entities/${T.entityId}/${kind}-invoices`, {
      token: preparer,
      body: {
        ...(kind === 'ar' ? { customerId, arAccountId: acc.receivable } : { supplierId, apAccountId: acc.payable }),
        invoiceNumber: `${kind}-${randomUUID().slice(0, 8)}`, invoiceDate: date, dueDate: '2026-12-31', currency,
        ...(rate ? { exchangeRate: rate } : {}), ...(tax ? { taxAccountId: acc.tax } : {}), idempotencyKey: randomUUID(),
        lines: [{ quantity: 1, unitPrice: amount, taxAmount: tax, accountId: kind === 'ar' ? acc.revenue : acc.expense }],
      },
    });
    expect(created.status).toBe(201);
    const posted = await call(app, 'POST', `/entities/${T.entityId}/${kind}-invoices/${created.body.id}/post`, { token: approver, body: {} });
    expect(posted.status).toBe(200);
    return created.body.id as string;
  };
  const draft = (kind: 'ar' | 'ap', invoiceId: string, creditDate: string, lines: Array<Record<string, unknown>>, extra: Record<string, unknown> = {}) =>
    call(app, 'POST', `/entities/${T.entityId}/${kind}-credit-notes`, {
      token: preparer,
      body: { invoiceId, creditNumber: `CN-${randomUUID().slice(0, 8)}`, creditDate, reason: 'Goods returned', lines, idempotencyKey: randomUUID(), ...extra },
    });
  const post = (kind: 'ar' | 'ap', id: string, token = approver) =>
    call(app, 'POST', `/entities/${T.entityId}/${kind}-credit-notes/${id}/post`, { token, body: {} });
  const reconcile = async (asOfDate: string) => {
    const res = await call(app, 'GET', `/entities/${T.entityId}/ar-ap-reconciliation?asOfDate=${asOfDate}`, { token: approver });
    expect(res.status).toBe(200);
    return res.body;
  };
  const invoiceRow = async (kind: 'ar' | 'ap', id: string) =>
    (await data.owner.query(`SELECT status, paid_amount::text AS paid FROM ${kind}_invoice WHERE id = $1`, [id])).rows[0];
  const journalLines = async (creditId: string, kind: 'ar' | 'ap') =>
    (await data.owner.query(
      `SELECT a.code, l.debit_func::text AS debit, l.credit_func::text AS credit FROM ${kind}_credit_note c
       JOIN journal_line l ON l.journal_id = c.journal_id JOIN account a ON a.id = l.account_id
       WHERE c.id = $1 ORDER BY a.code, l.debit_func`, [creditId]
    )).rows;

  beforeAll(async () => {
    app = await startApp();
    data = new TestData();
    T = await data.tenant('credit-notes');
    await data.currencies(T, 'EUR');
    const p = await data.user('cn-preparer', { tenant: T, role: 'tenant_admin' });
    const a = await data.user('cn-approver', { tenant: T, role: 'tenant_admin' });
    preparerId = p.id;
    preparer = (await login(app, p.email)).accessToken;
    approver = (await login(app, a.email)).accessToken;

    const coa = (await data.owner.query(
      `INSERT INTO chart_of_accounts (legal_entity_id, name) VALUES ($1, 'Credit note test') RETURNING id`, [T.entityId]
    )).rows[0].id;
    for (const [key, code, type, normal] of [
      ['bank', '1000', 'ASSET', 'DEBIT'], ['receivable', '1100', 'ASSET', 'DEBIT'], ['fxGain', '7900', 'REVENUE', 'CREDIT'], ['fxLoss', '8900', 'EXPENSE', 'DEBIT'], ['payable', '2100', 'LIABILITY', 'CREDIT'], ['tax', '2200', 'LIABILITY', 'CREDIT'],
      ['revenue', '4000', 'REVENUE', 'CREDIT'], ['expense', '6000', 'EXPENSE', 'DEBIT'],
    ] as const) {
      acc[key] = (await data.owner.query(
        `INSERT INTO account (chart_of_accounts_id, code, name_en, name_ar, account_type, normal_balance, active_from)
         VALUES ($1, $2, $2, $2, $3, $4, '2026-01-01') RETURNING id`, [coa, code, type, normal]
      )).rows[0].id;
    }
    customerId = (await data.owner.query(
      `INSERT INTO customer (tenant_id, legal_entity_id, code, name, account_id) VALUES ($1, $2, 'CN-C', 'Customer', $3) RETURNING id`,
      [T.tenantId, T.entityId, acc.receivable]
    )).rows[0].id;
    supplierId = (await data.owner.query(
      `INSERT INTO supplier (tenant_id, legal_entity_id, code, name, account_id) VALUES ($1, $2, 'CN-S', 'Supplier', $3) RETURNING id`,
      [T.tenantId, T.entityId, acc.payable]
    )).rows[0].id;
  });

  afterAll(async () => {
    await data?.cleanup();
    await app?.close();
  });

  it('credits part of a customer invoice: revenue and tax debited, the receivable credited, the invoice still open', async () => {
    const inv = await invoice('ar', '2026-12-02', 'USD', 100, 10);
    const created = await draft('ar', inv, '2026-12-04', [{ quantity: 1, unitPrice: 20, taxAmount: 2, accountId: acc.revenue }]);
    expect(created.status).toBe(201);
    expect(created.body.status).toBe('DRAFT');

    // The one who wrote it cannot post it.
    const own = await post('ar', created.body.id, preparer);
    expect(own.status).toBe(403);
    expect(own.body.code).toBe('sod_own_credit_note');

    // The approvals inbox lists it, with its invoice, for the one who may post it, and not for its writer.
    const inbox = async (token: string) => ((await call(app, 'GET', `/entities/${T.entityId}/approvals/waiting`, { token })).body.items ?? []) as
      Array<{ kind: string; id: string; parentId: string | null; amount: string; reference: string }>;
    expect((await inbox(approver)).find((i) => i.id === created.body.id)).toMatchObject({ kind: 'ar_credit_note', parentId: inv, amount: '22.0000' });
    expect((await inbox(preparer)).some((i) => i.id === created.body.id)).toBe(false);
    // A draft invoice waits there too, until it is posted.
    const waitingInvoice = await call(app, 'POST', `/entities/${T.entityId}/ar-invoices`, {
      token: preparer,
      body: { customerId, arAccountId: acc.receivable, invoiceNumber: `ar-${randomUUID().slice(0, 8)}`, invoiceDate: '2026-12-03', dueDate: '2026-12-31',
        currency: 'USD', idempotencyKey: randomUUID(), lines: [{ quantity: 1, unitPrice: 30, taxAmount: 0, accountId: acc.revenue }] },
    });
    expect((await inbox(approver)).find((i) => i.id === waitingInvoice.body.id)).toMatchObject({ kind: 'ar_invoice', parentId: null, amount: '30.0000' });
    expect((await inbox(preparer)).some((i) => i.id === waitingInvoice.body.id)).toBe(false);
    // Deleted, it no longer waits (and the later tests keep one customer invoice in dollars).
    expect((await call(app, 'DELETE', `/entities/${T.entityId}/ar-invoices/${waitingInvoice.body.id}`, { token: preparer })).status).toBe(204);
    expect((await inbox(approver)).some((i) => i.id === waitingInvoice.body.id)).toBe(false);

    const posted = await post('ar', created.body.id);
    expect(posted.status).toBe(200);
    expect(posted.body).toMatchObject({ status: 'POSTED', journalId: expect.any(String) });
    // Posting twice gives back the same result.
    expect((await post('ar', created.body.id)).body.journalId).toBe(posted.body.journalId);

    expect(await journalLines(created.body.id, 'ar')).toEqual([
      { code: '1100', debit: '0.0000', credit: '22.0000' },
      { code: '2200', debit: '2.0000', credit: '0.0000' },
      { code: '4000', debit: '20.0000', credit: '0.0000' },
    ]);
    expect(await invoiceRow('ar', inv)).toEqual({ status: 'POSTED', paid: '22.0000' });

    const one = await call(app, 'GET', `/entities/${T.entityId}/ar-credit-notes/${created.body.id}`, { token: approver });
    expect(one.body).toMatchObject({ status: 'POSTED', total: '22.0000', totalFunc: '22.0000', currency: 'USD', reason: 'Goods returned' });
    expect(one.body.lines).toHaveLength(1);
    const list = await call(app, 'GET', `/entities/${T.entityId}/ar-credit-notes?invoiceId=${inv}`, { token: approver });
    expect(list.body.creditNotes.map((c: { id: string }) => c.id)).toEqual([created.body.id]);

    // No more than the invoice's total less its posted credits: 88.
    const tooMuch = await draft('ar', inv, '2026-12-05', [{ quantity: 1, unitPrice: 89, accountId: acc.revenue }]);
    expect(tooMuch.status).toBe(400);
    expect(tooMuch.body).toMatchObject({ code: 'credit_exceeds_invoice', details: { creditable: '88.0000' } });
  });

  it('closes a euro invoice at its own rate with no rounding left on the receivable', async () => {
    const inv = await invoice('ar', '2026-12-03', 'EUR', 33.33, 0, 1.1);
    const first = await draft('ar', inv, '2026-12-06', [{ quantity: 1, unitPrice: 11.11, accountId: acc.revenue }]);
    expect((await post('ar', first.body.id)).status).toBe(200);
    const second = await draft('ar', inv, '2026-12-06', [{ quantity: 1, unitPrice: 22.22, accountId: acc.revenue }]);
    expect((await post('ar', second.body.id)).status).toBe(200);
    expect(await invoiceRow('ar', inv)).toEqual({ status: 'PAID', paid: '33.3300' });
    const func = (await data.owner.query(
      `SELECT i.total_func::text AS invoice, (SELECT SUM(total_func) FROM ar_credit_note WHERE invoice_id = i.id)::text AS credited
       FROM ar_invoice i WHERE i.id = $1`, [inv]
    )).rows[0];
    expect(func.credited).toBe(func.invoice);
    // Credited in full: nothing more can be credited.
    const more = await draft('ar', inv, '2026-12-07', [{ quantity: 1, unitPrice: 1, accountId: acc.revenue }]);
    expect(more.body.code).toBe('credit_exceeds_invoice');
  });

  it('credits a supplier invoice the other way round', async () => {
    const inv = await invoice('ap', '2026-12-02', 'USD', 50, 5);
    const created = await draft('ap', inv, '2026-12-04', [{ quantity: 2, unitPrice: 10, taxAmount: 2, accountId: acc.expense }], { supplierReference: 'SUP-CN-1' });
    expect(created.status).toBe(201);
    expect((await post('ap', created.body.id)).status).toBe(200);
    expect(await journalLines(created.body.id, 'ap')).toEqual([
      { code: '2100', debit: '22.0000', credit: '0.0000' },
      { code: '2200', debit: '0.0000', credit: '2.0000' },
      { code: '6000', debit: '0.0000', credit: '20.0000' },
    ]);
    expect(await invoiceRow('ap', inv)).toEqual({ status: 'POSTED', paid: '22.0000' });
    const one = await call(app, 'GET', `/entities/${T.entityId}/ap-credit-notes/${created.body.id}`, { token: approver });
    expect(one.body.supplierReference).toBe('SUP-CN-1');
  });

  it('keeps receivables and payables reconciled to the ledger before and after the credits', async () => {
    for (const date of ['2026-12-03', '2026-12-05', '2026-12-31']) {
      const r = await reconcile(date);
      expect(r.ar).toMatchObject({ difference: '0.0000', unexplained: '0.0000' });
      expect(r.ap).toMatchObject({ difference: '0.0000', unexplained: '0.0000' });
    }
    // Customer: 110 less 22 (USD), and the euro invoice credited in full.
    const r = await reconcile('2026-12-31');
    expect(r.ar.openBalance).toBe('88.0000');
    expect(r.ar.invoiceCount).toBe(1);
    expect(r.ap.openBalance).toBe('33.0000');
  });

  it('counts posted credits in the ageing and the statement, not drafts', async () => {
    const pending = await draft('ar', (await data.owner.query(
      `SELECT id FROM ar_invoice WHERE legal_entity_id = $1 AND currency = 'USD'`, [T.entityId]
    )).rows[0].id, '2026-12-08', [{ quantity: 1, unitPrice: 5, accountId: acc.revenue }]);
    expect(pending.status).toBe(201);

    const ageing = await call(app, 'GET', `/entities/${T.entityId}/customers/ageing?asOf=2026-12-31&currency=USD`, { token: approver });
    expect(ageing.status).toBe(200);
    expect(ageing.body.rows[0]).toMatchObject({ partyId: customerId, total: '88.0000' });

    const statement = await call(app, 'GET', `/entities/${T.entityId}/customers/${customerId}/statement?from=2026-12-04&to=2026-12-31&currency=USD`, { token: approver });
    expect(statement.status).toBe(200);
    expect(statement.body).toMatchObject({ openingBalance: '110.0000', closingBalance: '88.0000', totals: { credited: '22.0000' } });
    expect(statement.body.entries).toEqual([expect.objectContaining({ type: 'CREDIT_NOTE', reference: 'Goods returned', paid: '22.0000', balance: '88.0000' })]);
    expect(statement.body.ageing.total).toBe('88.0000');

    // A draft can be deleted, and its attached files go with it; a posted one cannot.
    await data.owner.query(
      `INSERT INTO attachment (tenant_id, legal_entity_id, owner_type, owner_id, file_name, file_size, mime_type, storage_key, checksum, uploaded_by)
       VALUES ($1, $2, 'ar_credit_note', $3, 'return.pdf', 10, 'application/pdf', $4, repeat('a', 64), $5)`,
      [T.tenantId, T.entityId, pending.body.id, `${T.tenantId}/credit-note-test/return.pdf`, preparerId]);
    expect((await call(app, 'DELETE', `/entities/${T.entityId}/ar-credit-notes/${pending.body.id}`, { token: preparer })).status).toBe(204);
    expect((await data.owner.query('SELECT 1 FROM attachment WHERE owner_id = $1', [pending.body.id])).rowCount).toBe(0);
    const postedId = (await data.owner.query(`SELECT id FROM ar_credit_note WHERE legal_entity_id = $1 AND status = 'POSTED' LIMIT 1`, [T.entityId])).rows[0].id;
    const refused = await call(app, 'DELETE', `/entities/${T.entityId}/ar-credit-notes/${postedId}`, { token: preparer });
    expect(refused.status).toBe(409);
    expect(refused.body.code).toBe('credit_note_posted');
  });

  it('keeps a posted credit note and its lines fixed in the database', async () => {
    const id = (await data.owner.query(`SELECT id FROM ar_credit_note WHERE legal_entity_id = $1 AND journal_id IS NOT NULL LIMIT 1`, [T.entityId])).rows[0].id;
    const lineId = (await data.owner.query('SELECT id FROM ar_credit_note_line WHERE credit_note_id = $1 LIMIT 1', [id])).rows[0].id;
    const refused = /^Credit note .+ is posted: it cannot be changed$/;
    await expect(data.owner.query('UPDATE ar_credit_note SET total_amount = total_amount + 1 WHERE id = $1', [id])).rejects.toThrow(refused);
    await expect(data.owner.query('UPDATE ar_credit_note SET write_off = NOT write_off WHERE id = $1', [id])).rejects.toThrow(refused);
    await expect(data.owner.query('DELETE FROM ar_credit_note WHERE id = $1', [id])).rejects.toThrow(refused);
    await expect(data.owner.query('UPDATE ar_credit_note_line SET unit_price = unit_price + 1 WHERE id = $1', [lineId])).rejects.toThrow(refused);
    await expect(data.owner.query('DELETE FROM ar_credit_note_line WHERE id = $1', [lineId])).rejects.toThrow(refused);
    const client = await data.owner.connect();
    try {
      await client.query('BEGIN');
      await client.query("UPDATE ar_credit_note SET updated_at = now() WHERE id = $1", [id]);
      await client.query("UPDATE ar_credit_note_line SET description = 'reworded' WHERE id = $1", [lineId]);
    } finally {
      await client.query('ROLLBACK');
      client.release();
    }
  });

  it('refuses a draft invoice, a date before the invoice, an empty credit and a used number', async () => {
    const created = await call(app, 'POST', `/entities/${T.entityId}/ar-invoices`, {
      token: preparer,
      body: {
        customerId, arAccountId: acc.receivable, invoiceNumber: `ar-${randomUUID().slice(0, 8)}`, invoiceDate: '2026-12-10', dueDate: '2026-12-31',
        currency: 'USD', idempotencyKey: randomUUID(), lines: [{ quantity: 1, unitPrice: 10, accountId: acc.revenue }],
      },
    });
    const notPosted = await draft('ar', created.body.id, '2026-12-11', [{ quantity: 1, unitPrice: 1, accountId: acc.revenue }]);
    expect([notPosted.status, notPosted.body.code]).toEqual([409, 'credit_invoice_not_posted']);

    const inv = await invoice('ar', '2026-12-10', 'USD', 10);
    const early = await draft('ar', inv, '2026-12-09', [{ quantity: 1, unitPrice: 1, accountId: acc.revenue }]);
    expect([early.status, early.body.code]).toEqual([400, 'credit_before_invoice']);
    const empty = await draft('ar', inv, '2026-12-11', [{ quantity: 1, unitPrice: 0, accountId: acc.revenue }]);
    expect([empty.status, empty.body.code]).toEqual([400, 'credit_note_empty']);
    const once = await draft('ar', inv, '2026-12-11', [{ quantity: 1, unitPrice: 1, accountId: acc.revenue }], { creditNumber: 'CN-SAME' });
    expect(once.status).toBe(201);
    const twice = await draft('ar', inv, '2026-12-11', [{ quantity: 1, unitPrice: 1, accountId: acc.revenue }], { creditNumber: 'CN-SAME' });
    expect([twice.status, twice.body.code]).toEqual([409, 'credit_number_used']);
    const missing = await call(app, 'GET', `/entities/${T.entityId}/ar-credit-notes/${randomUUID()}`, { token: approver });
    expect([missing.status, missing.body.code]).toEqual([404, 'credit_note_not_found']);
  });

  it('leaves what goes beyond the open amount on the account as a credit, at the invoice rate', async () => {
    const userId = (await data.owner.query(`SELECT created_by FROM ar_invoice WHERE legal_entity_id = $1 LIMIT 1`, [T.entityId])).rows[0].created_by;
    await data.owner.query(
      'INSERT INTO fx_realized_accounts (legal_entity_id, tenant_id, gain_account_id, loss_account_id, updated_by) VALUES ($1, $2, $3, $4, $5)',
      [T.entityId, T.tenantId, acc.fxGain, acc.fxLoss, userId]
    );
    const bank = async (code: string, currency: string) => (await call(app, 'POST', `/entities/${T.entityId}/cash-accounts`, {
      token: preparer, body: { code, name: code, accountType: 'BANK', currency, glAccountId: acc.bank },
    })).body.id as string;
    const banks: Record<string, string> = { USD: await bank('CN-USD', 'USD'), EUR: await bank('CN-EUR', 'EUR') };
    const receive = async (date: string, currency: string, amount: number, invoiceId: string, rate?: number) => {
      const res = await call(app, 'POST', `/entities/${T.entityId}/ar-receipts`, {
        token: preparer,
        body: {
          customerId, receiptNumber: `R-${randomUUID().slice(0, 8)}`, receiptDate: date, currency, amount, ...(rate ? { exchangeRate: rate } : {}),
          paymentMethod: 'BANK_TRANSFER', cashAccountId: banks[currency], allocations: [{ invoiceId, amount }], idempotencyKey: randomUUID(),
        },
      });
      expect(res.status, JSON.stringify(res.body)).toBe(201);
    };

    // Paid in part: 50 invoiced, 30 received, 30 credited: 20 off the invoice, 10 left on the account.
    const usd = await invoice('ar', '2026-12-20', 'USD', 50);
    await receive('2026-12-21', 'USD', 30, usd);
    const part = await draft('ar', usd, '2026-12-22', [{ quantity: 1, unitPrice: 30, accountId: acc.revenue }]);
    expect(part.status).toBe(201);
    const partPosted = await post('ar', part.body.id);
    expect(partPosted.body).toMatchObject({ applied: '20.0000', leftOnAccount: '10.0000' });
    expect(await invoiceRow('ar', usd)).toEqual({ status: 'PAID', paid: '50.0000' });

    // Paid in full in euros at another rate: all 10 credited is left on the account, at the invoice's 1.1.
    const eur = await invoice('ar', '2026-12-20', 'EUR', 100, 0, 1.1);
    await receive('2026-12-21', 'EUR', 100, eur, 1.25);
    const paid = await draft('ar', eur, '2026-12-23', [{ quantity: 1, unitPrice: 10, accountId: acc.revenue }]);
    const paidPosted = await post('ar', paid.body.id);
    expect(paidPosted.body).toMatchObject({ applied: '0.0000', leftOnAccount: '10.0000' });
    const one = await call(app, 'GET', `/entities/${T.entityId}/ar-credit-notes/${paid.body.id}`, { token: approver });
    expect(one.body).toMatchObject({ totalFunc: '11.0000', applied: '0.0000', leftOnAccount: '10.0000' });
    expect(await invoiceRow('ar', eur)).toEqual({ status: 'PAID', paid: '100.0000' });
    // No more than the invoice's total, paid or not: 90 can still be credited.
    const beyond = await draft('ar', eur, '2026-12-23', [{ quantity: 1, unitPrice: 90.01, accountId: acc.revenue }]);
    expect(beyond.body).toMatchObject({ code: 'credit_exceeds_invoice', details: { creditable: '90.0000' } });

    for (const date of ['2026-12-22', '2026-12-31']) {
      const r = await reconcile(date);
      expect(r.ar, date).toMatchObject({ difference: '0.0000', unexplained: '0.0000' });
    }
    // The credits show as unapplied in the ageing, against the customer's balance.
    const ageing = await call(app, 'GET', `/entities/${T.entityId}/customers/ageing?asOf=2026-12-31&currency=EUR`, { token: approver });
    expect(ageing.body.rows[0]).toMatchObject({ unapplied: '10.0000', total: '-10.0000' });
    const statement = await call(app, 'GET', `/entities/${T.entityId}/customers/${customerId}/statement?from=2026-12-20&to=2026-12-31&currency=EUR`, { token: approver });
    expect(statement.body).toMatchObject({ closingBalance: '-10.0000', totals: { credited: '10.0000' } });
  });
});
