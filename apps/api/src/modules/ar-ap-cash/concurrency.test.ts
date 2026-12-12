import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { TestData, call, integrationEnabled, journalAction, login, startApp, type TestTenant } from '../../test/fixtures.js';

/**
 * Requests that arrive together, as a double click, a retry or two clerks at
 * once do. Each request runs on its own database connection, so these races
 * are real: the outcome must be as if they had come one after the other.
 */
describe.skipIf(!integrationEnabled)('concurrent requests', () => {
  let app: FastifyInstance;
  let data: TestData;
  let T: TestTenant;
  let preparer: string;
  let approver: string;
  let cash: string;
  let receivable: string;
  let revenue: string;
  let customerId: string;
  let cashAccountId: string;

  beforeAll(async () => {
    app = await startApp();
    data = new TestData();
    T = await data.tenant('concurrency');
    const p = await data.user('cc-preparer', { tenant: T, role: 'tenant_admin' });
    const a = await data.user('cc-approver', { tenant: T, role: 'tenant_admin' });
    preparer = (await login(app, p.email)).accessToken;
    approver = (await login(app, a.email)).accessToken;

    const coa = (await data.owner.query(
      `INSERT INTO chart_of_accounts (legal_entity_id, name) VALUES ($1, 'Concurrency test') RETURNING id`, [T.entityId]
    )).rows[0].id;
    const account = async (code: string, type: string, normal: string) => (await data.owner.query(
      `INSERT INTO account (chart_of_accounts_id, code, name_en, name_ar, account_type, normal_balance, active_from)
       VALUES ($1, $2, $2, $2, $3, $4, '2026-01-01') RETURNING id`, [coa, code, type, normal]
    )).rows[0].id as string;
    cash = await account('1000', 'ASSET', 'DEBIT');
    receivable = await account('1100', 'ASSET', 'DEBIT');
    revenue = await account('4000', 'REVENUE', 'CREDIT');
    customerId = (await data.owner.query(
      `INSERT INTO customer (tenant_id, legal_entity_id, code, name, account_id) VALUES ($1, $2, 'CC-C', 'Customer', $3) RETURNING id`,
      [T.tenantId, T.entityId, receivable]
    )).rows[0].id;
    const created = await call(app, 'POST', `/entities/${T.entityId}/cash-accounts`, {
      token: preparer, body: { code: 'BANK', name: 'Bank', accountType: 'BANK', currency: 'USD', glAccountId: cash },
    });
    cashAccountId = created.body.id;
  });

  afterAll(async () => {
    await data?.cleanup();
    await app?.close();
  });

  const draftInvoice = async (amount = 100) => (await call(app, 'POST', `/entities/${T.entityId}/ar-invoices`, {
    token: preparer,
    body: {
      customerId, invoiceNumber: `CC-${randomUUID().slice(0, 8)}`, invoiceDate: '2026-12-07', dueDate: '2026-12-31',
      currency: 'USD', arAccountId: receivable, idempotencyKey: randomUUID(), lines: [{ quantity: 1, unitPrice: amount, accountId: revenue }],
    },
  })).body.id as string;
  const postInvoice = (id: string) => call(app, 'POST', `/entities/${T.entityId}/ar-invoices/${id}/post`, { token: approver, body: {} });
  const postedInvoice = async (amount = 100) => {
    const id = await draftInvoice(amount);
    expect((await postInvoice(id)).status).toBe(200);
    return id;
  };
  const receipt = (allocations: Array<{ invoiceId: string; amount: number }>, amount: number, idempotencyKey = randomUUID()) =>
    call(app, 'POST', `/entities/${T.entityId}/ar-receipts`, {
      token: preparer,
      body: {
        customerId, receiptNumber: `R-${randomUUID().slice(0, 8)}`, receiptDate: '2026-12-08', currency: 'USD', amount,
        paymentMethod: 'BANK_TRANSFER', cashAccountId, allocations, idempotencyKey,
      },
    });
  const invoiceRow = async (id: string) =>
    (await data.owner.query(`SELECT status, paid_amount::text AS paid, journal_id FROM ar_invoice WHERE id = $1`, [id])).rows[0];
  const statuses = (responses: Array<{ status: number }>) => responses.map((r) => r.status).sort();

  it('settles an invoice once when two receipts pay it in full at the same time', async () => {
    const invoice = await postedInvoice();
    const answers = await Promise.all([receipt([{ invoiceId: invoice, amount: 100 }], 100), receipt([{ invoiceId: invoice, amount: 100 }], 100)]);
    expect(statuses(answers)).toEqual([201, 400]);
    expect(await invoiceRow(invoice)).toMatchObject({ status: 'PAID', paid: '100.0000' });
  });

  it('settles both when two receipts take the same two invoices in opposite order', async () => {
    for (let round = 0; round < 5; round++) {
      const [x, y] = [await postedInvoice(), await postedInvoice()];
      const answers = await Promise.all([
        receipt([{ invoiceId: x, amount: 10 }, { invoiceId: y, amount: 10 }], 20),
        receipt([{ invoiceId: y, amount: 10 }, { invoiceId: x, amount: 10 }], 20),
      ]);
      expect(statuses(answers)).toEqual([201, 201]);
      expect((await invoiceRow(x)).paid).toBe('20.0000');
      expect((await invoiceRow(y)).paid).toBe('20.0000');
    }
  });

  it('records a receipt once when the same request arrives several times', async () => {
    const invoice = await postedInvoice();
    const key = randomUUID();
    const answers = await Promise.all(Array.from({ length: 4 }, () => receipt([{ invoiceId: invoice, amount: 30 }], 30, key)));
    expect(answers.every((a) => a.status === 201 || a.status === 200)).toBe(true);
    expect(new Set(answers.map((a) => a.body.id)).size).toBe(1);
    const count = await data.owner.query('SELECT count(*)::int AS n FROM ar_receipt WHERE legal_entity_id = $1 AND idempotency_key = $2', [T.entityId, key]);
    expect(count.rows[0].n).toBe(1);
    expect((await invoiceRow(invoice)).paid).toBe('30.0000');
  });

  it('creates an invoice once when the same request arrives several times', async () => {
    const key = randomUUID();
    const body = {
      customerId, invoiceNumber: `CC-${randomUUID().slice(0, 8)}`, invoiceDate: '2026-12-07', dueDate: '2026-12-31',
      currency: 'USD', arAccountId: receivable, idempotencyKey: key, lines: [{ quantity: 1, unitPrice: 5, accountId: revenue }],
    };
    const answers = await Promise.all(Array.from({ length: 4 }, () => call(app, 'POST', `/entities/${T.entityId}/ar-invoices`, { token: preparer, body })));
    expect(answers.every((a) => a.status === 201 || a.status === 200)).toBe(true);
    expect(new Set(answers.map((a) => a.body.id)).size).toBe(1);
  });

  it('posts an invoice once when it is posted twice at the same time', async () => {
    const invoice = await draftInvoice();
    const answers = await Promise.all([postInvoice(invoice), postInvoice(invoice)]);
    expect(answers.every((a) => a.status === 200 || a.status === 409)).toBe(true);
    const row = await invoiceRow(invoice);
    expect(row.status).toBe('POSTED');
    const journals = await data.owner.query(
      `SELECT count(*)::int AS n FROM journal_header WHERE legal_entity_id = $1 AND document_reference->>'invoiceId' = $2`, [T.entityId, invoice]
    );
    expect(journals.rows[0].n).toBe(1);
  });

  it('creates a journal once when the same request arrives several times', async () => {
    const key = randomUUID();
    const body = {
      accountingDate: '2026-12-07', transactionCurrency: 'USD', exchangeRate: 1, description: 'concurrent', idempotencyKey: key,
      lines: [
        { accountId: cash, debitFunc: 1, creditFunc: 0, currency: 'USD', exchangeRate: 1, description: 'line' },
        { accountId: revenue, debitFunc: 0, creditFunc: 1, currency: 'USD', exchangeRate: 1, description: 'line' },
      ],
    };
    const answers = await Promise.all(Array.from({ length: 4 }, () => call(app, 'POST', `/entities/${T.entityId}/journals`, { token: preparer, body })));
    expect(answers.every((a) => a.status === 201 || a.status === 200)).toBe(true);
    expect(new Set(answers.map((a) => a.body.id)).size).toBe(1);
  });

  it('approves and posts a journal once when two people act at the same time', async () => {
    const created = await call(app, 'POST', `/entities/${T.entityId}/journals`, {
      token: preparer,
      body: {
        accountingDate: '2026-12-07', transactionCurrency: 'USD', exchangeRate: 1, description: 'race', idempotencyKey: randomUUID(),
        lines: [
          { accountId: cash, debitFunc: 2, creditFunc: 0, currency: 'USD', exchangeRate: 1, description: 'line' },
          { accountId: revenue, debitFunc: 0, creditFunc: 2, currency: 'USD', exchangeRate: 1, description: 'line' },
        ],
      },
    });
    const id = created.body.id as string;
    expect((await journalAction(app, data, id, 'submit', preparer)).status).toBe(200);
    const approvals = await Promise.all([journalAction(app, data, id, 'approve', approver), journalAction(app, data, id, 'approve', approver)]);
    // The second finds it approved already (400) or changed under it (409): either way, refused.
    expect(statuses(approvals)[0]).toBe(200);
    expect([400, 409]).toContain(statuses(approvals)[1]);
    const posts = await Promise.all([journalAction(app, data, id, 'post', preparer), journalAction(app, data, id, 'post', preparer)]);
    expect(statuses(posts)[0]).toBe(200);
    expect([400, 409]).toContain(statuses(posts)[1]);
    const events = await data.owner.query(
      `SELECT count(*) FILTER (WHERE action = 'journal_header.update' AND after_state->>'status' = 'POSTED' AND before_state->>'status' = 'APPROVED')::int AS posted
       FROM audit_event WHERE subject_id = $1`, [id]
    );
    expect(events.rows[0].posted).toBe(1);
    expect(await data.journalStatus(id)).toBe('POSTED');
  });

  describe('other records made once per request', () => {
    const together = (count: number, send: () => Promise<{ status: number; body: { id?: string } }>) => Promise.all(Array.from({ length: count }, send));
    const once = (answers: Array<{ status: number; body: { id?: string } }>) => {
      expect(answers.map((a) => a.status).every((s) => s === 200 || s === 201)).toBe(true);
      expect(new Set(answers.map((a) => a.body.id)).size).toBe(1);
    };

    it('a tax transaction', async () => {
      const taxCodeId = (await data.owner.query(
        `INSERT INTO tax_code (legal_entity_id, code, name_en, rate, type, effective_from) VALUES ($1, 'VAT', 'VAT', 11, 'VAT', '2026-01-01') RETURNING id`,
        [T.entityId]
      )).rows[0].id;
      const key = randomUUID();
      const body = { taxCodeId, transactionDate: '2026-12-07', documentType: 'SALE', taxableAmount: 100, taxAmount: 11, direction: 'OUTPUT', idempotencyKey: key };
      once(await together(4, () => call(app, 'POST', `/entities/${T.entityId}/tax-transactions`, { token: preparer, body })));
      const n = await data.owner.query('SELECT count(*)::int AS n FROM tax_transaction WHERE legal_entity_id = $1 AND idempotency_key = $2', [T.entityId, key]);
      expect(n.rows[0].n).toBe(1);
    });

    it('a fixed asset', async () => {
      const categoryId = (await data.owner.query(
        `INSERT INTO asset_category (tenant_id, legal_entity_id, code, name, useful_life_months) VALUES ($1, $2, 'EQ', 'Equipment', 60) RETURNING id`,
        [T.tenantId, T.entityId]
      )).rows[0].id;
      const key = randomUUID();
      const body = {
        categoryId, assetNumber: `FA-${randomUUID().slice(0, 8)}`, name: 'Laptop', acquisitionDate: '2026-12-01', inServiceDate: '2026-12-01',
        acquisitionCost: 1200, idempotencyKey: key,
      };
      once(await together(4, () => call(app, 'POST', `/entities/${T.entityId}/assets`, { token: preparer, body })));
      const n = await data.owner.query('SELECT count(*)::int AS n FROM fixed_asset WHERE legal_entity_id = $1 AND idempotency_key = $2', [T.entityId, key]);
      expect(n.rows[0].n).toBe(1);
    });
  });
});
