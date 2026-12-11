import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { TestData, call, integrationEnabled, login, startApp, type TestTenant } from '../../test/fixtures.js';

/**
 * Nothing is posted to a period that is not open. Invoices, receipts and
 * payments used to post into whatever period covered their date, CLOSED or
 * LOCKED included, changing figures already closed. The database now refuses
 * it for every path (migration 20261212090000), answered with 409.
 */
describe.skipIf(!integrationEnabled)('posting to a closed period', () => {
  let app: FastifyInstance;
  let data: TestData;
  let T: TestTenant;
  let preparer: string;
  let approver: string;
  let preparerId: string;
  let cash: string;
  let receivable: string;
  let revenue: string;
  let customerId: string;
  let cashAccountId: string;

  const setPeriod = (state: string) => data.owner.query('UPDATE period SET state = $2 WHERE id = $1', [T.periodId, state]);

  beforeAll(async () => {
    app = await startApp();
    data = new TestData();
    T = await data.tenant('closed-period');
    const p = await data.user('cp-preparer', { tenant: T, role: 'tenant_admin' });
    const a = await data.user('cp-approver', { tenant: T, role: 'tenant_admin' });
    preparerId = p.id;
    preparer = (await login(app, p.email)).accessToken;
    approver = (await login(app, a.email)).accessToken;

    const coa = (await data.owner.query(
      `INSERT INTO chart_of_accounts (legal_entity_id, name) VALUES ($1, 'Closed period test') RETURNING id`, [T.entityId]
    )).rows[0].id;
    const account = async (code: string, type: string, normal: string) => (await data.owner.query(
      `INSERT INTO account (chart_of_accounts_id, code, name_en, name_ar, account_type, normal_balance, active_from)
       VALUES ($1, $2, $2, $2, $3, $4, '2026-01-01') RETURNING id`, [coa, code, type, normal]
    )).rows[0].id as string;
    cash = await account('1000', 'ASSET', 'DEBIT');
    receivable = await account('1100', 'ASSET', 'DEBIT');
    revenue = await account('4000', 'REVENUE', 'CREDIT');
    customerId = (await data.owner.query(
      `INSERT INTO customer (tenant_id, legal_entity_id, code, name, account_id) VALUES ($1, $2, 'CP-C', 'Customer', $3) RETURNING id`,
      [T.tenantId, T.entityId, receivable]
    )).rows[0].id;
    const created = await call(app, 'POST', `/entities/${T.entityId}/cash-accounts`, {
      token: preparer, body: { code: 'BANK', name: 'Bank', accountType: 'BANK', currency: 'USD', glAccountId: cash },
    });
    expect(created.status).toBe(201);
    cashAccountId = created.body.id;
  });

  afterAll(async () => {
    await data?.cleanup();
    await app?.close();
  });

  const draftInvoice = async (invoiceDate = '2026-12-07') => {
    const res = await call(app, 'POST', `/entities/${T.entityId}/ar-invoices`, {
      token: preparer,
      body: {
        customerId, invoiceNumber: `CP-${randomUUID().slice(0, 8)}`, invoiceDate, dueDate: '2026-12-31',
        currency: 'USD', arAccountId: receivable, idempotencyKey: randomUUID(),
        lines: [{ quantity: 1, unitPrice: 100, accountId: revenue }],
      },
    });
    expect(res.status).toBe(201);
    return res.body.id as string;
  };
  const postInvoice = (id: string) => call(app, 'POST', `/entities/${T.entityId}/ar-invoices/${id}/post`, { token: approver, body: {} });
  const invoiceState = async (id: string) => (await data.owner.query('SELECT status, journal_id FROM ar_invoice WHERE id = $1', [id])).rows[0];

  it('refuses to post an invoice into a CLOSED period, which stays a draft', async () => {
    const id = await draftInvoice();
    await setPeriod('CLOSED');
    try {
      const res = await postInvoice(id);
      expect(res.status).toBe(409);
      expect(res.body.error).toBe('The period 2026-12-01 to 2026-12-31 is CLOSED: nothing can be posted to it');
      expect(await invoiceState(id)).toEqual({ status: 'DRAFT', journal_id: null });
    } finally {
      await setPeriod('OPEN');
    }
  });

  it('refuses to post an invoice into a LOCKED period', async () => {
    // November, closed then locked for good (the tenant's cleanup removes it).
    const november = (await data.owner.query(
      `INSERT INTO period (fiscal_calendar_id, period_number, start_date, end_date, state)
       SELECT fiscal_calendar_id, 11, '2026-11-01', '2026-11-30', 'CLOSED' FROM period WHERE id = $1 RETURNING id`,
      [T.periodId]
    )).rows[0].id;
    await data.owner.query("UPDATE period SET state = 'LOCKED', locked_by = $2, locked_at = NOW() WHERE id = $1", [november, preparerId]);
    const id = await draftInvoice('2026-11-15');
    const res = await postInvoice(id);
    expect(res.status).toBe(409);
    expect(res.body.error).toBe('The period 2026-11-01 to 2026-11-30 is LOCKED: nothing can be posted to it');
    expect(await invoiceState(id)).toEqual({ status: 'DRAFT', journal_id: null });
  });

  it('refuses a receipt dated in a closed period', async () => {
    await setPeriod('CLOSED');
    try {
      const res = await call(app, 'POST', `/entities/${T.entityId}/ar-receipts`, {
        token: preparer,
        body: {
          customerId, receiptNumber: `R-${randomUUID().slice(0, 8)}`, receiptDate: '2026-12-08', currency: 'USD', amount: 10,
          paymentMethod: 'BANK_TRANSFER', cashAccountId, idempotencyKey: randomUUID(),
        },
      });
      expect(res.status).toBe(409);
      expect(res.body.error).toMatch(/is CLOSED: nothing can be posted to it$/);
    } finally {
      await setPeriod('OPEN');
    }
  });

  it('posts once the period is open again', async () => {
    const id = await draftInvoice();
    await setPeriod('CLOSED');
    expect((await postInvoice(id)).status).toBe(409);
    await setPeriod('OPEN');
    const res = await postInvoice(id);
    expect(res.status).toBe(200);
    expect((await invoiceState(id)).status).toBe('POSTED');
  });

  it('refuses in the database a posted journal in a closed period, whatever writes it', async () => {
    const draft = await data.journal(T, preparerId, 'DRAFT');
    await setPeriod('CLOSED');
    try {
      const insertPosted = data.owner.query(
        `INSERT INTO journal_header (tenant_id, legal_entity_id, journal_number, source, accounting_date, document_date, period_id,
           transaction_currency, exchange_rate, functional_currency, idempotency_key, created_by, status, description)
         VALUES ($1, $2, $3, 'MANUAL', '2026-12-07', '2026-12-07', $4, 'USD', 1, 'USD', $3, $5, 'POSTED', 'test')`,
        [T.tenantId, T.entityId, `JE-CP-${randomUUID().slice(0, 8)}`, T.periodId, preparerId]
      );
      await expect(insertPosted).rejects.toMatchObject({ code: 'JPC01' });
      // A draft may still be kept in a closed period; it is posting that is refused.
      expect(await data.journalStatus(draft)).toBe('DRAFT');
    } finally {
      await setPeriod('OPEN');
    }
  });
});
