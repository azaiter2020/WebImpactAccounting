import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { TestData, call, integrationEnabled, login, startApp, type TestTenant } from '../../test/fixtures.js';

/**
 * Invoice lines tagged with a project. Before this, only manual journals could
 * carry a project, so a project's profit left out its sales and purchases.
 */
describe.skipIf(!integrationEnabled)('invoice lines tagged with a project', () => {
  let app: FastifyInstance;
  let data: TestData;
  let T: TestTenant;
  let clerk: string;
  let director: string;
  const accounts: Record<string, string> = {};
  let customerId: string;
  let supplierId: string;
  let project: string;
  let foreignProject: string;
  let saleId: string;

  const path = (p: string) => `/entities/${T.entityId}/${p}`;
  const draft = (kind: 'ar' | 'ap', lines: Array<Record<string, unknown>>) => call(app, 'POST', path(`${kind}-invoices`), {
    token: clerk,
    body: {
      ...(kind === 'ar' ? { customerId, arAccountId: accounts['1100'] } : { supplierId, apAccountId: accounts['2100'] }),
      invoiceNumber: `PJ-${randomUUID().slice(0, 8)}`, invoiceDate: '2026-12-10', dueDate: '2027-01-09', currency: 'USD',
      lines, idempotencyKey: randomUUID(),
    },
  });
  const projectLines = async (journalId: string) => (await data.owner.query(
    `SELECT a.code, l.debit_func::text AS debit, l.credit_func::text AS credit, l.project_id
     FROM journal_line l JOIN account a ON a.id = l.account_id WHERE l.journal_id = $1 ORDER BY l.line_number`, [journalId]
  )).rows;

  beforeAll(async () => {
    app = await startApp();
    data = new TestData();
    T = await data.tenant('invoice-projects');
    const other = await data.tenant('invoice-projects-other');
    clerk = (await login(app, (await data.user('ip-clerk', { tenant: T, role: 'tenant_admin' })).email)).accessToken;
    director = (await login(app, (await data.user('ip-director', { tenant: T, role: 'finance_director' })).email)).accessToken;
    const coa = (await data.owner.query(`INSERT INTO chart_of_accounts (legal_entity_id, name) VALUES ($1, 'Projects') RETURNING id`, [T.entityId])).rows[0].id;
    for (const [code, type, balance] of [
      ['1100', 'ASSET', 'DEBIT'], ['2100', 'LIABILITY', 'CREDIT'], ['4000', 'REVENUE', 'CREDIT'], ['6000', 'EXPENSE', 'DEBIT'],
    ] as const) {
      accounts[code] = (await data.owner.query(
        `INSERT INTO account (chart_of_accounts_id, code, name_en, name_ar, account_type, normal_balance, active_from)
         VALUES ($1, $2, $2, $2, $3, $4, '2026-01-01') RETURNING id`, [coa, code, type, balance]
      )).rows[0].id;
    }
    customerId = (await call(app, 'POST', path('customers'), { token: clerk, body: { code: 'C1', name: 'Customer', accountId: accounts['1100'] } })).body.id;
    supplierId = (await call(app, 'POST', path('suppliers'), { token: clerk, body: { code: 'S1', name: 'Supplier', accountId: accounts['2100'] } })).body.id;
    project = (await data.owner.query(`INSERT INTO project (legal_entity_id, code, name) VALUES ($1, 'P1', 'Fit-out') RETURNING id`, [T.entityId])).rows[0].id;
    foreignProject = (await data.owner.query(`INSERT INTO project (legal_entity_id, code, name) VALUES ($1, 'X1', 'Elsewhere') RETURNING id`, [other.entityId])).rows[0].id;
  });

  afterAll(async () => {
    await data?.cleanup();
    await app?.close();
  });

  it('keeps the project on the line, and posting carries it to the income and cost lines only', async () => {
    const sale = await draft('ar', [
      { unitPrice: 1000, accountId: accounts['4000'], projectId: project },
      { unitPrice: 200, accountId: accounts['4000'] },
    ]);
    expect(sale.status).toBe(201);
    saleId = sale.body.id;
    const read = await call(app, 'GET', path(`ar-invoices/${sale.body.id}`), { token: clerk });
    expect(read.body.lines.map((l: { projectId?: string }) => l.projectId ?? null)).toEqual([project, null]);
    const posted = await call(app, 'POST', path(`ar-invoices/${sale.body.id}/post`), { token: director, body: {} });
    expect(posted.status).toBe(200);
    const journalId = (await data.owner.query('SELECT journal_id FROM ar_invoice WHERE id = $1', [sale.body.id])).rows[0].journal_id;
    expect(await projectLines(journalId)).toEqual([
      { code: '1100', debit: '1200.0000', credit: '0.0000', project_id: null },
      { code: '4000', debit: '0.0000', credit: '1000.0000', project_id: project },
      { code: '4000', debit: '0.0000', credit: '200.0000', project_id: null },
    ]);

    const purchase = await draft('ap', [{ unitPrice: 300, accountId: accounts['6000'], projectId: project }]);
    expect(purchase.status).toBe(201);
    expect((await call(app, 'POST', path(`ap-invoices/${purchase.body.id}/post`), { token: director, body: {} })).status).toBe(200);
  });

  it("makes the project's profit: its sales less its purchases", async () => {
    const pl = await call(app, 'GET', path(`reports/profit-and-loss?periodId=${T.periodId}&projectId=${project}`), { token: clerk });
    expect(pl.status).toBe(200);
    expect(Number(pl.body.netProfit)).toBe(700);
    const whole = await call(app, 'GET', path(`reports/profit-and-loss?periodId=${T.periodId}`), { token: clerk });
    expect(Number(whole.body.netProfit)).toBe(900);
  });

  it("takes a credit note's line off its project, not the receivable or the whole company", async () => {
    const credit = (lines: Array<Record<string, unknown>>) => call(app, 'POST', path('ar-credit-notes'), {
      token: clerk,
      body: { invoiceId: saleId, creditNumber: `PC-${randomUUID().slice(0, 8)}`, creditDate: '2026-12-11', reason: 'Price agreed down', lines, idempotencyKey: randomUUID() },
    });
    const refused = await credit([{ unitPrice: 10, accountId: accounts['4000'], projectId: foreignProject }]);
    expect(refused.status).toBe(400);
    expect(refused.body.error).toMatch(/project/i);

    const note = await credit([{ unitPrice: 100, accountId: accounts['4000'], projectId: project }, { unitPrice: 20, accountId: accounts['4000'] }]);
    expect(note.status).toBe(201);
    const read = await call(app, 'GET', path(`ar-credit-notes/${note.body.id}`), { token: clerk });
    expect(read.body.lines.map((l: { projectId?: string }) => l.projectId ?? null)).toEqual([project, null]);
    const posted = await call(app, 'POST', path(`ar-credit-notes/${note.body.id}/post`), { token: director, body: {} });
    expect(posted.status).toBe(200);
    expect(await projectLines(posted.body.journalId)).toEqual([
      { code: '4000', debit: '100.0000', credit: '0.0000', project_id: project },
      { code: '4000', debit: '20.0000', credit: '0.0000', project_id: null },
      { code: '1100', debit: '0.0000', credit: '120.0000', project_id: null },
    ]);
    const pl = await call(app, 'GET', path(`reports/profit-and-loss?periodId=${T.periodId}&projectId=${project}`), { token: clerk });
    expect(Number(pl.body.netProfit)).toBe(600);
  });

  it('keeps a recurring template line on its project, and each invoice it makes carries it', async () => {
    const template = (projectId: string) => ({
      code: `PRJ${randomUUID().slice(0, 4)}`, name: 'Monthly fit-out support', partyId: customerId, frequency: 'MONTHLY', dayOfMonth: 10, dueDays: 30,
      startDate: '2026-12-01', template: { currency: 'USD', arAccountId: accounts['1100'], lines: [{ unitPrice: 50, accountId: accounts['4000'], projectId }] },
    });
    const refused = await call(app, 'POST', path('recurring-invoices'), { token: clerk, body: template(foreignProject) });
    expect(refused.status).toBe(400);
    const created = await call(app, 'POST', path('recurring-invoices'), { token: clerk, body: template(project) });
    expect(created.status).toBe(201);
    expect(created.body.template.lines[0].projectId).toBe(project);
    const run = await call(app, 'POST', path(`recurring-invoices/${created.body.id}/run`), { token: clerk, body: { expectedVersion: created.body.version } });
    expect(run.status).toBe(200);
    const made = (await call(app, 'GET', path(`recurring-invoices/${created.body.id}`), { token: clerk })).body.occurrences[0].invoice.id;
    const invoice = await call(app, 'GET', path(`ar-invoices/${made}`), { token: clerk });
    expect(invoice.body.lines[0].projectId).toBe(project);
  });

  it("sums each project's posted income and costs over the dates, with its budget left", async () => {
    const report = async (fromDate: string, toDate: string) => call(app, 'GET', path(`project-profit?fromDate=${fromDate}&toDate=${toDate}`), { token: clerk });
    const december = await report('2026-12-01', '2026-12-31');
    expect(december.status).toBe(200);
    // Sale 1000 less the 100 credited back; the 300 purchase; the recurring invoice is still a draft.
    expect(december.body.projects.find((p: { code: string }) => p.code === 'P1')).toMatchObject({
      income: '900.0000', costs: '300.0000', profit: '600.0000', budget: '0.0000', costsToDate: '300.0000', budgetLeft: '-300.0000',
    });
    expect(december.body.totals).toEqual({ income: '900.0000', costs: '300.0000', profit: '600.0000' });
    // From the 11th only the credit note falls in; the costs to date still count from the start.
    expect((await report('2026-12-11', '2026-12-31')).body.projects[0]).toMatchObject({ income: '-100.0000', costs: '0.0000', costsToDate: '300.0000' });
    expect((await report('2026-12-31', '2026-12-01')).body.code).toBe('dates_reversed');

    // Its drill-down: the posted lines that make the profit, each naming its journal.
    const lines = await call(app, 'GET', path(`project-profit/${project}/lines?fromDate=2026-12-01&toDate=2026-12-31`), { token: clerk });
    expect(lines.status).toBe(200);
    expect(lines.body).toMatchObject({ count: 3, project: { code: 'P1' } });
    expect(lines.body.lines.map((l: { accountCode: string; debit: string; credit: string; journalNumber: string }) => [l.accountCode, l.debit, l.credit, !!l.journalNumber]).sort()).toEqual([
      ['4000', '0.0000', '1000.0000', true], ['4000', '100.0000', '0.0000', true], ['6000', '300.0000', '0.0000', true],
    ]);
    expect((await call(app, 'GET', path(`project-profit/${foreignProject}/lines?fromDate=2026-12-01&toDate=2026-12-31`), { token: clerk })).status).toBe(404);
  });

  it("refuses another company's project", async () => {
    const res = await draft('ar', [{ unitPrice: 50, accountId: accounts['4000'], projectId: foreignProject }]);
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/project/i);
  });
});
