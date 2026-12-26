import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { TestData, callReadingAmounts as call, integrationEnabled, login, startApp, type TestTenant } from '../../test/fixtures.js';
import { dimensionConditions } from './dimension-filter.js';

describe('dimensionConditions', () => {
  it('adds a condition per dimension given, numbering placeholders after the ones already used', () => {
    const params: unknown[] = ['entity', 'from'];
    const sql = dimensionConditions({ branchId: 'b', costCenterId: 'c' }, params);
    expect(sql).toBe(' AND jl.branch_id = $3::uuid AND jl.cost_center_id = $4::uuid');
    expect(params).toEqual(['entity', 'from', 'b', 'c']);
    expect(dimensionConditions(undefined, params)).toBe('');
    expect(dimensionConditions({}, params)).toBe('');
  });

  it('takes in the departments under a department', () => {
    expect(dimensionConditions({ departmentId: 'd' }, [])).toMatch(/WITH RECURSIVE tree[\s\S]*parent_id = tree\.id/);
  });
});

describe.skipIf(!integrationEnabled)('reports narrowed to a branch, department, centre or project', () => {
  let app: FastifyInstance;
  let data: TestData;
  let T: TestTenant;
  let token: string;
  let foreignBranch: string;
  let foreignProject: string;
  const accounts: Record<string, string> = {};
  const dims: Record<string, string> = {};

  // December, all posted:
  //   rent 100 (branch B1, department TRS, which sits under FIN) / cash
  //   rent  40 (department FIN, cost centre CC1, project P1)      / cash
  //   cash 500 / sales 500 (branch B1 and project P1 on the sales line)
  beforeAll(async () => {
    app = await startApp();
    data = new TestData();
    T = await data.tenant('rdim');
    const other = await data.tenant('rdim-other');
    token = (await login(app, (await data.user('rdim-user', { tenant: T, role: 'tenant_admin' })).email)).accessToken;
    foreignBranch = (await data.owner.query(
      `INSERT INTO branch (legal_entity_id, name) VALUES ($1, 'Elsewhere') RETURNING id`, [other.entityId]
    )).rows[0].id;
    foreignProject = (await data.owner.query(
      `INSERT INTO project (legal_entity_id, code, name) VALUES ($1, 'X1', 'Elsewhere') RETURNING id`, [other.entityId]
    )).rows[0].id;

    const coa = (await data.owner.query(
      `INSERT INTO chart_of_accounts (legal_entity_id, name) VALUES ($1, 'Dimensions test') RETURNING id`, [T.entityId]
    )).rows[0].id;
    for (const [code, type, normal] of [['1000', 'ASSET', 'DEBIT'], ['4000', 'REVENUE', 'CREDIT'], ['6000', 'EXPENSE', 'DEBIT']]) {
      accounts[code!] = (await data.owner.query(
        `INSERT INTO account (chart_of_accounts_id, code, name_en, name_ar, account_type, normal_balance, active_from)
         VALUES ($1, $2, $2, $2, $3, $4, '2026-01-01') RETURNING id`,
        [coa, code, type, normal]
      )).rows[0].id;
    }
    const insert = (sql: string, params: unknown[]) => data.owner.query(sql, params).then((r) => r.rows[0].id as string);
    dims['B1'] = await insert(`INSERT INTO branch (legal_entity_id, name) VALUES ($1, 'B1') RETURNING id`, [T.entityId]);
    dims['FIN'] = await insert(`INSERT INTO department (legal_entity_id, name, code) VALUES ($1, 'Finance', 'FIN') RETURNING id`, [T.entityId]);
    dims['TRS'] = await insert(`INSERT INTO department (legal_entity_id, name, code, parent_id) VALUES ($1, 'Treasury', 'TRS', $2) RETURNING id`, [T.entityId, dims['FIN']]);
    dims['P1'] = await insert(`INSERT INTO project (legal_entity_id, code, name) VALUES ($1, 'P1', 'Fit-out') RETURNING id`, [T.entityId]);
    dims['CC1'] = await insert(`INSERT INTO cost_center (legal_entity_id, name, code) VALUES ($1, 'Desk', 'CC1') RETURNING id`, [T.entityId]);

    await journal('6000', '1000', 100, { branch_id: dims['B1']!, department_id: dims['TRS']! });
    await journal('6000', '1000', 40, { department_id: dims['FIN']!, cost_center_id: dims['CC1']!, project_id: dims['P1']! });
    await journal('1000', '4000', 500, {}, { branch_id: dims['B1']!, project_id: dims['P1']! });
  });

  afterAll(async () => {
    await data?.cleanup();
    await app?.close();
  });

  /** A posted journal in the test period; `drTags` / `crTags` tag the debit or credit line. */
  async function journal(dr: string, cr: string, amount: number, drTags: Record<string, string>, crTags: Record<string, string> = {}) {
    const number = `RD-${randomUUID().slice(0, 8)}`;
    const id = (await data.owner.query(
      `INSERT INTO journal_header (tenant_id, legal_entity_id, journal_number, source, accounting_date, document_date,
         period_id, transaction_currency, exchange_rate, functional_currency, idempotency_key, created_by, status, posted_at)
       SELECT $1, $2, $3, 'MANUAL', p.start_date + 4, p.start_date + 4, p.id, 'USD', 1, 'USD', $3, $4, 'POSTED', NOW()
       FROM period p WHERE p.id = $5
       RETURNING id`,
      [T.tenantId, T.entityId, number, randomUUID(), T.periodId]
    )).rows[0].id;
    const line = async (db: { query: typeof data.owner.query }, n: number, account: string, debit: number, credit: number, tags: Record<string, string>) => {
      const columns = Object.keys(tags);
      await db.query(
        `INSERT INTO journal_line (journal_id, line_number, account_id, debit_func, credit_func, currency, exchange_rate, description${columns.map((c) => `, ${c}`).join('')})
         VALUES ($1, $2, $3, $4, $5, 'USD', 1, 'line'${columns.map((_, i) => `, $${6 + i}`).join('')})`,
        [id, n, accounts[account], debit, credit, ...Object.values(tags)]
      );
    };
    await data.transaction(async (db) => {
      await line(db, 1, dr, amount, 0, drTags);
      await line(db, 2, cr, 0, amount, crTags);
    });
  }

  const get = (path: string) => call(app, 'GET', `/entities/${T.entityId}/reports/${path}`, { token });
  type Row = { accountCode: string; periodDebit: number; periodCredit: number };
  const period = (body: { accounts: Row[] }) => Object.fromEntries(body.accounts.map((a) => [a.accountCode, [a.periodDebit, a.periodCredit]]));

  it('narrows the trial balance to the lines tagged with a branch', async () => {
    const res = await get(`trial-balance?periodId=${T.periodId}&branchId=${dims['B1']}`);
    expect(res.status).toBe(200);
    expect(period(res.body)).toEqual({ 4000: [0, 500], 6000: [100, 0] });
  });

  it('takes in the departments under the one asked for, and needs every dimension given to match', async () => {
    expect(period((await get(`trial-balance?periodId=${T.periodId}&departmentId=${dims['FIN']}`)).body)).toEqual({ 6000: [140, 0] });
    expect(period((await get(`trial-balance?periodId=${T.periodId}&departmentId=${dims['TRS']}`)).body)).toEqual({ 6000: [100, 0] });
    const both = await get(`trial-balance?periodId=${T.periodId}&departmentId=${dims['FIN']}&costCenterId=${dims['CC1']}`);
    expect(period(both.body)).toEqual({ 6000: [40, 0] });
    // Untagged, the whole ledger as before.
    expect(period((await get(`trial-balance?periodId=${T.periodId}`)).body)).toEqual({ 1000: [500, 140], 4000: [0, 500], 6000: [140, 0] });
  });

  it('drills down to the same lines', async () => {
    const res = await get(`trial-balance/accounts/${accounts['6000']}/lines?periodId=${T.periodId}&departmentId=${dims['TRS']}`);
    expect(res.status).toBe(200);
    expect((res.body.lines as Array<{ debit: number }>).map((l) => l.debit)).toEqual([100]);
    expect(res.body.period).toEqual({ debit: 100, credit: 0 });
    expect(res.body.pagination.total).toBe(1);
  });

  it('narrows the profit and loss statement, comparison included', async () => {
    const branch = await get(`profit-and-loss?periodId=${T.periodId}&branchId=${dims['B1']}`);
    expect(branch.status).toBe(200);
    expect(branch.body.netProfit).toBe(400);
    const desk = await get(`profit-and-loss?periodId=${T.periodId}&costCenterId=${dims['CC1']}&compareTo=PREVIOUS_YEAR`);
    expect(desk.status).toBe(200);
    expect(desk.body.netProfit).toBe(-40);
    expect(desk.body.comparative.netProfit).toBe(0);
    expect((await get(`profit-and-loss?periodId=${T.periodId}`)).body.netProfit).toBe(360);
  });

  it("narrows to a project: its income and costs make its profit", async () => {
    const project = await get(`profit-and-loss?periodId=${T.periodId}&projectId=${dims['P1']}`);
    expect(project.status).toBe(200);
    expect(project.body.netProfit).toBe(460);
    expect(period((await get(`trial-balance?periodId=${T.periodId}&projectId=${dims['P1']}`)).body)).toEqual({ 4000: [0, 500], 6000: [40, 0] });
    const ledger = await get(`general-ledger?periodId=${T.periodId}&projectId=${dims['P1']}`);
    expect(ledger.body.lineCount).toBe(2);
    expect((await get(`balance-sheet?periodId=${T.periodId}&projectId=${dims['P1']}`)).status).toBe(400);
  });

  it('refuses to narrow the statements that must cover the whole company', async () => {
    for (const path of ['balance-sheet', 'cash-flow', 'changes-in-equity']) {
      const res = await get(`${path}?periodId=${T.periodId}&branchId=${dims['B1']}`);
      expect(res.status, path).toBe(400);
      expect(res.body.error).toMatch(/covers the whole company/);
    }
  });

  it('refuses another company\'s branch', async () => {
    for (const path of ['trial-balance', 'profit-and-loss']) {
      const res = await get(`${path}?periodId=${T.periodId}&branchId=${foreignBranch}`);
      expect(res.status, path).toBe(400);
      expect(res.body.error).toMatch(/not one of this company's/);
      expect((await get(`${path}?periodId=${T.periodId}&projectId=${foreignProject}`)).status, path).toBe(400);
    }
  });
});
