import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { TestData, call, integrationEnabled, login, startApp, type TestTenant } from '../../test/fixtures.js';

/**
 * Two companies (legal entities) of one tenant. A user may work in both, but a
 * document of company A may only name A's records: row-level security keeps
 * tenants apart, not the companies of a tenant, and foreign keys check neither.
 * Before these checks a journal of A could carry B's customer, branch or tax
 * code, and an invoice of A could post to B's accounts.
 */
describe.skipIf(!integrationEnabled)('records of another company of the same tenant', () => {
  let app: FastifyInstance;
  let data: TestData;
  let T: TestTenant;
  let token: string;
  let userId: string;
  /** Company A: the fixture's entity. */
  const A: Record<string, string> = {};
  /** Company B: a second entity of the same tenant. */
  const B: Record<string, string> = {};

  async function records(entityId: string, into: Record<string, string>, label: string) {
    const one = async (sql: string, params: unknown[]) => (await data.owner.query(sql, params)).rows[0].id as string;
    const coa = await one(`INSERT INTO chart_of_accounts (legal_entity_id, name) VALUES ($1, $2) RETURNING id`, [entityId, `Chart ${label}`]);
    const account = (code: string, type: string, normal: string) => one(
      `INSERT INTO account (chart_of_accounts_id, code, name_en, name_ar, account_type, normal_balance, active_from)
       VALUES ($1, $2, $2, $2, $3, $4, '2026-01-01') RETURNING id`, [coa, code, type, normal]);
    into.cash = await account('1000', 'ASSET', 'DEBIT');
    into.receivable = await account('1100', 'ASSET', 'DEBIT');
    into.vat = await account('2200', 'LIABILITY', 'CREDIT');
    into.revenue = await account('4000', 'REVENUE', 'CREDIT');
    into.customer = await one(
      `INSERT INTO customer (tenant_id, legal_entity_id, code, name, account_id) VALUES ($1, $2, $3, $3, $4) RETURNING id`,
      [T.tenantId, entityId, `C-${label}`, into.receivable]);
    into.supplier = await one(
      `INSERT INTO supplier (tenant_id, legal_entity_id, code, name) VALUES ($1, $2, $3, $3) RETURNING id`, [T.tenantId, entityId, `S-${label}`]);
    into.employee = await one(
      `INSERT INTO payroll_employee (tenant_id, legal_entity_id, employee_number, first_name, last_name, contract_start_date)
       VALUES ($1, $2, $3, 'Test', $3, '2026-01-01') RETURNING id`, [T.tenantId, entityId, `E-${label}`]);
    const category = await one(
      `INSERT INTO asset_category (tenant_id, legal_entity_id, code, name, useful_life_months) VALUES ($1, $2, $3, $3, 60) RETURNING id`,
      [T.tenantId, entityId, `AC-${label}`]);
    into.asset = await one(
      `INSERT INTO fixed_asset (tenant_id, legal_entity_id, category_id, asset_number, name, acquisition_date, in_service_date,
         acquisition_cost, current_book_value, idempotency_key, created_by)
       VALUES ($1, $2, $3, $4, $4, '2026-01-01', '2026-01-01', 100, 100, $4, $5) RETURNING id`,
      [T.tenantId, entityId, category, `FA-${label}-${randomUUID()}`, userId]);
    into.project = await one(`INSERT INTO project (legal_entity_id, name) VALUES ($1, $2) RETURNING id`, [entityId, `P-${label}`]);
    into.costCenter = await one(`INSERT INTO cost_center (legal_entity_id, code, name) VALUES ($1, $2, $2) RETURNING id`, [entityId, `CC-${label}`]);
    into.department = await one(`INSERT INTO department (legal_entity_id, name) VALUES ($1, $2) RETURNING id`, [entityId, `D-${label}`]);
    into.profitCenter = await one(`INSERT INTO profit_center (legal_entity_id, code, name) VALUES ($1, $2, $2) RETURNING id`, [entityId, `PC-${label}`]);
    into.branch = await one(`INSERT INTO branch (legal_entity_id, name) VALUES ($1, $2) RETURNING id`, [entityId, `B-${label}`]);
    into.taxCode = await one(
      `INSERT INTO tax_code (legal_entity_id, code, name_en, rate, type, effective_from, effective_to)
       VALUES ($1, 'VAT', 'VAT', 11, 'VAT', '2026-01-01', '2026-12-31') RETURNING id`, [entityId]);
  }

  beforeAll(async () => {
    app = await startApp();
    data = new TestData();
    T = await data.tenant('xco');
    const user = await data.user('xco-admin', { tenant: T, role: 'tenant_admin' });
    userId = user.id;
    token = (await login(app, user.email)).accessToken;

    A.entity = T.entityId;
    B.entity = (await data.owner.query(
      `INSERT INTO legal_entity (tenant_id, name, legal_name, base_currency) VALUES ($1, 'Entity B', 'Entity B', 'USD') RETURNING id`,
      [T.tenantId]
    )).rows[0].id;
    const calendar = (await data.owner.query(
      `INSERT INTO fiscal_calendar (legal_entity_id, name, year, start_date, end_date) VALUES ($1, 'FY2026', 2026, '2026-01-01', '2026-12-31') RETURNING id`,
      [B.entity]
    )).rows[0].id;
    B.calendar = calendar;
    await data.owner.query(
      `INSERT INTO period (fiscal_calendar_id, period_number, start_date, end_date, state) VALUES ($1, 12, '2026-12-01', '2026-12-31', 'OPEN')`,
      [calendar]
    );
    await records(A.entity, A, 'A');
    await records(B.entity!, B, 'B');
  });

  afterAll(async () => {
    await data?.cleanup();
    await app?.close();
  });

  const journal = (line: Record<string, unknown>) =>
    call(app, 'POST', `/entities/${A.entity}/journals`, {
      token,
      body: {
        accountingDate: '2026-12-07', transactionCurrency: 'USD', exchangeRate: 1, description: 'cross-company test', idempotencyKey: randomUUID(),
        lines: [
          { accountId: A.cash, debitFunc: 10, creditFunc: 0, currency: 'USD', exchangeRate: 1, description: 'line', ...line },
          { accountId: A.revenue, debitFunc: 0, creditFunc: 10, currency: 'USD', exchangeRate: 1, description: 'line' },
        ],
      },
    });

  describe('a journal of company A', () => {
    it("takes A's own records", async () => {
      const res = await journal({
        customerId: A.customer, supplierId: A.supplier, employeeId: A.employee, assetId: A.asset, projectId: A.project,
        costCenterId: A.costCenter, departmentId: A.department, profitCenterId: A.profitCenter, branchId: A.branch, taxCodeId: A.taxCode,
      });
      expect(res.status).toBe(201);
    });

    it("refuses B's account", async () => {
      const res = await journal({ accountId: B.cash });
      expect(res.status).toBe(400);
    });

    it.each([
      ['customerId', 'customer', 'Customer'], ['supplierId', 'supplier', 'Supplier'], ['employeeId', 'employee', 'Employee'],
      ['assetId', 'asset', 'Asset'], ['projectId', 'project', 'Project'], ['costCenterId', 'costCenter', 'Cost center'],
      ['departmentId', 'department', 'Department'], ['profitCenterId', 'profitCenter', 'Profit center'],
      ['branchId', 'branch', 'Branch'], ['taxCodeId', 'taxCode', 'Tax code'],
    ])("refuses B's %s", async (field, key, label) => {
      const res = await journal({ [field]: B[key] });
      expect(res.status).toBe(400);
      expect(res.body.error).toBe(`${label} ${B[key]} is not one of this company's`);
    });

    it('refuses an id that is no record at all', async () => {
      const res = await journal({ projectId: randomUUID() });
      expect(res.status).toBe(400);
      expect(res.body.error).toMatch(/^Project .* is not one of this company's$/);
    });

    it('refuses a tax code version not in effect on the accounting date', async () => {
      const ended = (await data.owner.query(
        `INSERT INTO tax_code (legal_entity_id, code, name_en, rate, type, effective_from, effective_to)
         VALUES ($1, 'OLD', 'Old VAT', 10, 'VAT', '2025-01-01', '2026-11-30') RETURNING id`,
        [A.entity]
      )).rows[0].id;
      const res = await journal({ taxCodeId: ended });
      expect(res.status).toBe(400);
      expect(res.body.error).toBe('Tax code OLD (from 2025-01-01 to 2026-11-30) is not in effect on 2026-12-07');
    });
  });

  describe('the database, whatever path writes a journal line', () => {
    it("refuses a line of A's journal that names B's record", async () => {
      const journalId = await data.journal(T, userId, 'DRAFT');
      const insert = (column: string, value: string) => data.owner.query(
        `INSERT INTO journal_line (journal_id, line_number, account_id, debit_func, credit_func, currency, exchange_rate${column ? `, ${column}` : ''})
         VALUES ($1, 1, $2, 1, 0, 'USD', 1${column ? ', $3' : ''})`,
        column ? [journalId, A.cash, value] : [journalId, value]
      );
      await expect(insert('', B.cash!)).rejects.toMatchObject({ code: 'JLC01', message: "Journal line 1: the account is not one of this company's" });
      await expect(insert('tax_code_id', B.taxCode!)).rejects.toMatchObject({ code: 'JLC01' });
      await expect(insert('customer_id', B.customer!)).rejects.toMatchObject({ code: 'JLC01' });
      await expect(insert('branch_id', A.branch!)).resolves.toBeDefined();
    });
  });

  describe('an invoice of company A', () => {
    const invoice = (overrides: Record<string, unknown> = {}, line: Record<string, unknown> = {}) =>
      call(app, 'POST', `/entities/${A.entity}/ar-invoices`, {
        token,
        body: {
          customerId: A.customer, invoiceNumber: `INV-${randomUUID().slice(0, 8)}`, invoiceDate: '2026-12-07', dueDate: '2026-12-31',
          currency: 'USD', arAccountId: A.receivable, taxAccountId: A.vat, idempotencyKey: randomUUID(),
          lines: [{ description: 'Goods', quantity: 1, unitPrice: 100, taxAmount: 11, taxCodeId: A.taxCode, accountId: A.revenue, ...line }],
          ...overrides,
        },
      });

    it("takes A's own accounts and tax code", async () => {
      expect((await invoice()).status).toBe(201);
    });

    it.each([
      ['a line account', {}, { accountId: 'revenue' }, 'Account'],
      ['a line tax code', {}, { taxCodeId: 'taxCode' }, 'Tax code'],
      ['the tax account', { taxAccountId: 'vat' }, {}, 'Account'],
      ['the receivable account', { arAccountId: 'receivable' }, {}, 'Account'],
    ])('refuses %s of company B', async (_what, header: Record<string, string>, line: Record<string, string>, label) => {
      const fromB = (fields: Record<string, string>) => Object.fromEntries(Object.entries(fields).map(([field, key]) => [field, B[key]]));
      const res = await invoice(fromB(header), fromB(line));
      expect(res.status).toBe(400);
      expect(res.body.error).toBe(`${label} ${Object.values(fromB({ ...header, ...line }))[0]} is not one of this company's`);
    });

    it("refuses B's customer", async () => {
      expect((await invoice({ customerId: B.customer })).status).toBe(404);
    });
  });

  it("a cash account of A refuses B's GL account", async () => {
    const res = await call(app, 'POST', `/entities/${A.entity}/cash-accounts`, {
      token, body: { code: 'BANK-X', name: 'Bank', accountType: 'BANK', currency: 'USD', glAccountId: B.cash },
    });
    expect(res.status).toBe(400);
    expect(res.body.error).toBe(`Account ${B.cash} is not one of this company's`);
  });

  describe("company A's address for B's records", () => {
    it('finds none of them, and changes none', async () => {
      const bInvoice = await call(app, 'POST', `/entities/${B.entity}/ar-invoices`, {
        token,
        body: {
          customerId: B.customer, invoiceNumber: 'INV-B-1', invoiceDate: '2026-12-07', dueDate: '2026-12-31', currency: 'USD',
          arAccountId: B.receivable, idempotencyKey: randomUUID(), lines: [{ quantity: 1, unitPrice: 50, accountId: B.revenue }],
        },
      });
      expect(bInvoice.status).toBe(201);
      const a = `/entities/${A.entity}`;
      const probes: Array<[method: 'GET' | 'PATCH' | 'POST' | 'DELETE', url: string, body?: unknown]> = [
        ['GET', `${a}/fiscal-years/${B.calendar}`],
        ['POST', `${a}/fiscal-years/${B.calendar}/close`, {}],
        ['POST', `${a}/fiscal-years/${B.calendar}/lock`, {}],
        ['DELETE', `${a}/fiscal-years/${B.calendar}`],
        ['GET', `${a}/branches/${B.branch}`],
        ['PATCH', `${a}/accounts/${B.revenue}`, { nameEn: 'Taken over' }],
        ['PATCH', `${a}/accounts/${B.cash}/classification`, { classification: 'CURRENT' }],
        ['PATCH', `${a}/tax-codes/${B.taxCode}`, { nameEn: 'Taken over' }],
        ['GET', `${a}/reports/trial-balance/accounts/${B.revenue}/lines?asOf=2026-12-31`],
        ['GET', `${a}/ar-invoices/${bInvoice.body.id}`],
        ['PATCH', `${a}/ar-invoices/${bInvoice.body.id}`, {}],
        ['POST', `${a}/ar-invoices/${bInvoice.body.id}/post`, {}],
        ['DELETE', `${a}/ar-invoices/${bInvoice.body.id}`],
      ];
      const answers = [];
      for (const [method, url, body] of probes) {
        const res = await call(app, method, url, { token, ...(body !== undefined ? { body } : {}) });
        answers.push(`${method} ${url.replace(a, 'A').replace(/[0-9a-f-]{36}/g, ':id')} -> ${res.status}`);
      }
      // Refused (400: the request itself was wrong for A; 404: no such record in A), never done.
      for (const answer of answers) expect(answer).toMatch(/-> (400|404)$/);
      const unchanged = await data.owner.query(
        `SELECT (SELECT name_en FROM account WHERE id = $1) AS account, (SELECT name_en FROM tax_code WHERE id = $2) AS tax,
           (SELECT status FROM ar_invoice WHERE id = $3) AS invoice, (SELECT count(*)::int FROM fiscal_calendar WHERE id = $4) AS calendar`,
        [B.revenue, B.taxCode, bInvoice.body.id, B.calendar]
      );
      expect(unchanged.rows[0]).toEqual({ account: '4000', tax: 'VAT', invoice: 'DRAFT', calendar: 1 });
    });
  });
});
