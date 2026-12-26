import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { TestData, call, integrationEnabled, login, startApp, type TestTenant } from '../../test/fixtures.js';

/**
 * Receivables and payables against the general ledger, as of a date, in the
 * company's currency (USD here). The old endpoint only summed open invoice
 * amounts: in their own currencies added together, with today's payments taken
 * off whatever the date, without the ledger at all.
 */
describe.skipIf(!integrationEnabled)('AR/AP reconciliation', () => {
  let app: FastifyInstance;
  let data: TestData;
  let T: TestTenant;
  let preparer: string;
  let approver: string;
  let preparerId: string;
  const acc: Record<string, string> = {};
  let customerId: string;
  let supplierId: string;
  let usdBank: string;
  let eurBank: string;
  const invoices: Record<string, string> = {};

  const reconcile = async (asOfDate: string) => {
    const res = await call(app, 'GET', `/entities/${T.entityId}/ar-ap-reconciliation?asOfDate=${asOfDate}`, { token: approver });
    expect(res.status).toBe(200);
    return res.body;
  };

  beforeAll(async () => {
    app = await startApp();
    data = new TestData();
    T = await data.tenant('reconcile');
    await data.currencies(T, 'EUR');
    const p = await data.user('rec-preparer', { tenant: T, role: 'tenant_admin' });
    const a = await data.user('rec-approver', { tenant: T, role: 'tenant_admin' });
    preparerId = p.id;
    preparer = (await login(app, p.email)).accessToken;
    approver = (await login(app, a.email)).accessToken;

    const coa = (await data.owner.query(
      `INSERT INTO chart_of_accounts (legal_entity_id, name) VALUES ($1, 'Reconciliation test') RETURNING id`, [T.entityId]
    )).rows[0].id;
    for (const [key, code, type, normal] of [
      ['bank', '1000', 'ASSET', 'DEBIT'], ['receivable', '1100', 'ASSET', 'DEBIT'], ['payable', '2100', 'LIABILITY', 'CREDIT'],
      ['revenue', '4000', 'REVENUE', 'CREDIT'], ['expense', '6000', 'EXPENSE', 'DEBIT'],
      ['fxGain', '7900', 'REVENUE', 'CREDIT'], ['fxLoss', '8900', 'EXPENSE', 'DEBIT'],
    ] as const) {
      acc[key] = (await data.owner.query(
        `INSERT INTO account (chart_of_accounts_id, code, name_en, name_ar, account_type, normal_balance, active_from)
         VALUES ($1, $2, $2, $2, $3, $4, '2026-01-01') RETURNING id`, [coa, code, type, normal]
      )).rows[0].id;
    }
    customerId = (await data.owner.query(
      `INSERT INTO customer (tenant_id, legal_entity_id, code, name, account_id) VALUES ($1, $2, 'REC-C', 'Customer', $3) RETURNING id`,
      [T.tenantId, T.entityId, acc.receivable]
    )).rows[0].id;
    supplierId = (await data.owner.query(
      `INSERT INTO supplier (tenant_id, legal_entity_id, code, name, account_id) VALUES ($1, $2, 'REC-S', 'Supplier', $3) RETURNING id`,
      [T.tenantId, T.entityId, acc.payable]
    )).rows[0].id;
    const bank = async (code: string, currency: string) => (await call(app, 'POST', `/entities/${T.entityId}/cash-accounts`, {
      token: preparer, body: { code, name: code, accountType: 'BANK', currency, glAccountId: acc.bank },
    })).body.id as string;
    usdBank = await bank('USD-BANK', 'USD');
    eurBank = await bank('EUR-BANK', 'EUR');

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
      expect(created.status).toBe(201);
      const posted = await call(app, 'POST', `/entities/${T.entityId}/${kind}-invoices/${created.body.id}/post`, { token: approver, body: {} });
      expect(posted.status).toBe(200);
      return created.body.id as string;
    };
    const settle = async (kind: 'ar' | 'ap', date: string, currency: string, amount: number, allocations: Array<{ invoiceId: string; amount: number }>, rate?: number) => {
      const res = await call(app, 'POST', `/entities/${T.entityId}/${kind === 'ar' ? 'ar-receipts' : 'ap-payments'}`, {
        token: preparer,
        body: {
          ...(kind === 'ar' ? { customerId, receiptNumber: `R-${randomUUID().slice(0, 8)}`, receiptDate: date } : { supplierId, paymentNumber: `P-${randomUUID().slice(0, 8)}`, paymentDate: date }),
          currency, amount, ...(rate ? { exchangeRate: rate } : {}), paymentMethod: 'BANK_TRANSFER',
          cashAccountId: currency === 'EUR' ? eurBank : usdBank, allocations, idempotencyKey: randomUUID(),
        },
      });
      expect(res.status).toBe(201);
    };

    invoices.usd = await invoice('ar', '2026-12-02', 'USD', 100);
    invoices.eur = await invoice('ar', '2026-12-03', 'EUR', 100, 1.1);
    await settle('ar', '2026-12-05', 'USD', 60, [{ invoiceId: invoices.usd, amount: 60 }]);
    await settle('ar', '2026-12-06', 'USD', 30, []);
    await settle('ar', '2026-12-10', 'EUR', 50, [{ invoiceId: invoices.eur, amount: 50 }], 1.1);
    invoices.supplier = await invoice('ap', '2026-12-01', 'USD', 40);
    await settle('ap', '2026-12-08', 'USD', 40, [{ invoiceId: invoices.supplier, amount: 40 }]);

    // Settled at other rates than invoiced: realized gains, and unapplied cash at the receipt's rate.
    await data.owner.query(
      'INSERT INTO fx_realized_accounts (legal_entity_id, tenant_id, gain_account_id, loss_account_id, updated_by) VALUES ($1, $2, $3, $4, $5)',
      [T.entityId, T.tenantId, acc.fxGain, acc.fxLoss, preparerId]
    );
    invoices.eur2 = await invoice('ar', '2026-12-15', 'EUR', 200, 1.1);
    await settle('ar', '2026-12-16', 'EUR', 120, [{ invoiceId: invoices.eur, amount: 50 }], 1.25);
    await settle('ar', '2026-12-17', 'EUR', 200, [{ invoiceId: invoices.eur2, amount: 200 }], 1.2);

    // A manual entry straight on the receivable account: no document behind it.
    const journalId = (await data.owner.query(
      `INSERT INTO journal_header (tenant_id, legal_entity_id, journal_number, source, accounting_date, document_date, period_id,
         transaction_currency, exchange_rate, functional_currency, idempotency_key, created_by, status, description, posted_at, posted_by)
       VALUES ($1, $2, 'JE-REC-1', 'MANUAL', '2026-12-07', '2026-12-07', $3, 'USD', 1, 'USD', $4, $5, 'POSTED', 'Write-up', NOW(), $5)
       RETURNING id`,
      [T.tenantId, T.entityId, T.periodId, randomUUID(), preparerId]
    )).rows[0].id;
    await data.owner.query(
      `INSERT INTO journal_line (journal_id, line_number, account_id, debit_func, credit_func, currency, exchange_rate, description)
       VALUES ($1, 1, $2, 5, 0, 'USD', 1, 'up'), ($1, 2, $3, 0, 5, 'USD', 1, 'up')`,
      [journalId, acc.receivable, acc.revenue]
    );
  });

  afterAll(async () => {
    await data?.cleanup();
    await app?.close();
  });

  it('writes invoice, receipt and payment events to the outbox for webhooks', async () => {
    const events = (await data.owner.query(
      `SELECT event_type, aggregate_id, payload FROM outbox_event WHERE tenant_id = $1 AND event_type <> 'journal_posted' ORDER BY created_at, event_type`,
      [T.tenantId]
    )).rows as Array<{ event_type: string; aggregate_id: string; payload: Record<string, unknown> }>;
    const count = (type: string) => events.filter((e) => e.event_type === type).length;
    expect(count('customer_invoice_posted')).toBe(3);
    expect(count('supplier_invoice_posted')).toBe(1);
    expect(count('customer_receipt_recorded')).toBe(5);
    expect(count('supplier_payment_recorded')).toBe(1);
    // Paid in full: eur2 (200 of 200) and the supplier invoice; usd (60 of 100) and eur (100 of 100 in two receipts).
    expect(events.filter((e) => e.event_type === 'customer_invoice_paid').map((e) => e.aggregate_id).sort())
      .toEqual([invoices.eur, invoices.eur2].sort());
    const supplierPaid = events.find((e) => e.event_type === 'supplier_invoice_paid')!;
    expect(supplierPaid.aggregate_id).toBe(invoices.supplier);
    expect(supplierPaid.payload).toMatchObject({ invoiceId: invoices.supplier, supplierId, currency: 'USD', totalAmount: '40.0000', paidAmount: '40.0000' });
    const posted = events.find((e) => e.event_type === 'customer_invoice_posted' && e.aggregate_id === invoices.usd)!;
    expect(posted.payload).toMatchObject({ customerId, invoiceDate: '2026-12-02', currency: 'USD', totalAmount: '100.0000', paidAmount: '0.0000' });
    expect(posted.payload.journalId).toEqual(expect.any(String));
    const receipt = events.find((e) => e.event_type === 'customer_receipt_recorded' && e.payload.amount === '30.0000')!;
    expect(receipt.payload).toMatchObject({ customerId, receiptDate: '2026-12-06', currency: 'USD', paymentMethod: 'BANK_TRANSFER', legalEntityId: T.entityId });
  });

  it('reads receivables as of a date, in the company currency, before later receipts', async () => {
    const r = await reconcile('2026-12-04');
    expect(r.currency).toBe('USD');
    // 100 USD + 100 EUR at 1.1, nothing received yet: the receipts of the 5th and later don't count.
    expect(r.ar).toMatchObject({ invoiceCount: 2, openBalance: '210.0000', ledgerBalance: '210.0000', difference: '0.0000', otherEntries: [], unexplained: '0.0000' });
  });

  it('agrees with the ledger once receipts, unapplied cash and a manual entry are in, and lists that entry', async () => {
    const r = await reconcile('2026-12-14');
    // 210 less 60, 30 unapplied and 50 EUR at 1.1 (55).
    expect(r.ar.openBalance).toBe('65.0000');
    expect(r.ar.ledgerBalance).toBe('70.0000');
    expect(r.ar.difference).toBe('5.0000');
    expect(r.ar.otherEntries).toEqual([
      expect.objectContaining({ journalNumber: 'JE-REC-1', accountingDate: '2026-12-07', source: 'MANUAL', accountCode: '1100', amount: '5.0000' }),
    ]);
    expect(r.ar.unexplained).toBe('0.0000');
    // The USD invoice has 40 left, the EUR one 50.
    expect(r.ar.invoiceCount).toBe(2);
    expect(r.ar.accounts).toEqual([expect.objectContaining({ code: '1100', subledger: '65.0000', ledger: '70.0000', difference: '5.0000' })]);
  });

  it('agrees with the ledger when receipts settle at other rates than invoiced', async () => {
    const r = await reconcile('2026-12-31');
    // 65, plus EUR 200 at 1.1 (220); less the receipt of EUR 120 at 1.25 (150 cash, 7.5 of it a gain on the
    // EUR invoice it closes, the rest 70 unapplied), and EUR 200 at 1.2 (240 cash, 20 of it a gain).
    expect(r.ar.openBalance).toBe('-77.5000');
    expect(r.ar.ledgerBalance).toBe('-72.5000');
    expect(r.ar.unexplained).toBe('0.0000');
    expect(r.ar.invoiceCount).toBe(1);
  });

  it('reads payables as a credit balance, cleared by the payment on its date', async () => {
    expect((await reconcile('2026-12-07')).ap).toMatchObject({ invoiceCount: 1, openBalance: '40.0000', ledgerBalance: '40.0000', unexplained: '0.0000' });
    expect((await reconcile('2026-12-08')).ap).toMatchObject({ invoiceCount: 0, openBalance: '0.0000', ledgerBalance: '0.0000', unexplained: '0.0000' });
  });

  it('shows a document that disagrees with its journal as unexplained', async () => {
    const shift = (by: number) => data.withoutGuard('ar_invoice', 'posted_invoice_immutable', 'UPDATE ar_invoice SET total_func = total_func + $2 WHERE id = $1', [invoices.usd, by]);
    await shift(1);
    try {
      const r = await reconcile('2026-12-14');
      expect(r.ar.openBalance).toBe('66.0000');
      expect(r.ar.unexplained).toBe('-1.0000');
    } finally {
      await shift(-1);
    }
  });

  it('keeps a posted invoice and its lines fixed in the database, while settling it still works', async () => {
    const lineId = (await data.owner.query('SELECT id FROM ar_invoice_line WHERE invoice_id = $1 ORDER BY line_number LIMIT 1', [invoices.usd])).rows[0].id;
    const refused = /is posted: it cannot be changed or deleted; issue a credit note instead/;
    await expect(data.owner.query('UPDATE ar_invoice SET total_amount = total_amount + 1 WHERE id = $1', [invoices.usd])).rejects.toThrow(refused);
    await expect(data.owner.query("UPDATE ar_invoice SET invoice_date = '2026-01-01' WHERE id = $1", [invoices.usd])).rejects.toThrow(refused);
    await expect(data.owner.query('UPDATE ar_invoice_line SET unit_price = unit_price + 1 WHERE id = $1', [lineId])).rejects.toThrow(refused);
    await expect(data.owner.query('DELETE FROM ar_invoice_line WHERE id = $1', [lineId])).rejects.toThrow(refused);
    await expect(data.owner.query('DELETE FROM ar_invoice WHERE id = $1', [invoices.usd])).rejects.toThrow(refused);

    // What settling and e-mailing change still goes through (rolled back here).
    const client = await data.owner.connect();
    try {
      await client.query('BEGIN');
      await client.query("UPDATE ar_invoice SET paid_amount = total_amount, status = 'PAID', updated_at = now() WHERE id = $1", [invoices.usd]);
      await client.query("UPDATE ar_invoice_line SET description = 'reworded' WHERE id = $1", [lineId]);
    } finally {
      await client.query('ROLLBACK');
      client.release();
    }
  });

  it('keeps a posted receipt and payment fixed in the database, while settling them still works', async () => {
    const posted = async (table: string) =>
      (await data.owner.query(`SELECT id FROM ${table} WHERE legal_entity_id = $1 AND journal_id IS NOT NULL LIMIT 1`, [T.entityId])).rows[0].id as string;
    const receipt = await posted('ar_receipt');
    const payment = await posted('ap_payment');
    await expect(data.owner.query('UPDATE ar_receipt SET amount = amount + 1 WHERE id = $1', [receipt])).rejects.toThrow(/^Receipt .+ is posted: it cannot be changed$/);
    await expect(data.owner.query("UPDATE ar_receipt SET receipt_date = '2026-01-01' WHERE id = $1", [receipt])).rejects.toThrow(/is posted/);
    await expect(data.owner.query('UPDATE ap_payment SET exchange_rate = 2 WHERE id = $1', [payment])).rejects.toThrow(/^Payment .+ is posted: it cannot be changed$/);

    const client = await data.owner.connect();
    try {
      await client.query('BEGIN');
      await client.query("UPDATE ar_receipt SET unapplied_amount = 0, status = status WHERE id = $1", [receipt]);
      await client.query("UPDATE ap_payment SET unapplied_amount = 0, status = status WHERE id = $1", [payment]);
    } finally {
      await client.query('ROLLBACK');
      client.release();
    }
  });

  it('refuses a date that is not one', async () => {
    const res = await call(app, 'GET', `/entities/${T.entityId}/ar-ap-reconciliation?asOfDate=yesterday`, { token: approver });
    expect(res.status).toBe(400);
  });
});
