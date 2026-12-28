import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { TestData, call, integrationEnabled, login, startApp, type TestTenant } from '../../test/fixtures.js';
import { processManagementReportRun, reportRunProblem, resumeInterruptedRuns, statementTarget, type DefinitionSnapshot } from './management-report-run.js';

describe('statementTarget', () => {
  it('reads the statement a STATEMENT report runs', () => {
    expect(statementTarget({ statement: 'balance-sheet' })).toEqual({ statement: 'balance-sheet' });
    expect(statementTarget({ statementLayoutCode: 'BS-MGMT' })).toEqual({ layoutCode: 'BS-MGMT' });
    expect(statementTarget({ statement: 'trial-balance' })).toBeNull();
    expect(statementTarget({ statement: 'balance-sheet', extra: 1 })).toBeNull();
    expect(statementTarget({})).toBeNull();
  });
});

describe('reportRunProblem', () => {
  const snapshot = (over: Partial<DefinitionSnapshot> = {}): DefinitionSnapshot => ({
    id: 'd', code: 'R1', name: 'R1', reportType: 'STATEMENT', legalEntityId: null, parametersSchema: {},
    layout: { statement: 'balance-sheet' }, updatedAt: '2026-12-07T00:00:00.000Z', ...over,
  });
  const entity = randomUUID();
  const exists = async (id: string) => id === entity;

  it('passes a sound run, and any run of a report type with no engine', async () => {
    expect(await reportRunProblem(snapshot(), { legalEntityId: entity, accountingDate: '2026-12-31' }, exists)).toBeNull();
    expect(await reportRunProblem(snapshot({ legalEntityId: entity }), {}, exists)).toBeNull();
    expect(await reportRunProblem(snapshot({ reportType: 'DASHBOARD', layout: {} }), { anything: true }, exists)).toBeNull();
    expect(await reportRunProblem(snapshot({ reportType: 'KPI', layout: {} }), { legalEntityId: entity, periodId: entity }, exists)).toBeNull();
    expect(await reportRunProblem(snapshot({ reportType: 'KPI', layout: { kpis: ['net_margin'] }, legalEntityId: entity }), {}, exists)).toBeNull();
  });

  it('says what is wrong', async () => {
    expect((await reportRunProblem(snapshot({ layout: {} }), {}, exists))?.error).toBe('Report R1 names no statement to run');
    expect((await reportRunProblem(snapshot(), { legalEntityId: entity, colour: 'red' }, exists))?.error)
      .toBe("Invalid run parameters: (parameters): Unrecognized key: \"colour\"");
    expect((await reportRunProblem(snapshot(), {}, exists))?.error)
      .toBe('A STATEMENT report needs a legal entity: on its definition, or legalEntityId in the run parameters');
    expect((await reportRunProblem(snapshot({ legalEntityId: entity }), { legalEntityId: randomUUID() }, exists))?.error)
      .toBe(`Report R1 is for legal entity ${entity}`);
    expect((await reportRunProblem(snapshot(), { legalEntityId: randomUUID() }, exists))?.error).toBe('Legal entity not found');
    expect(await reportRunProblem(snapshot({ layout: {} }), {}, exists)).toMatchObject({ code: 'report_no_statement', details: { report: 'R1' } });
    // A KPI report: ratios that exist, the window options of a flow statement, an entity.
    expect(await reportRunProblem(snapshot({ reportType: 'KPI', layout: { kpis: ['ebitda'] } }), { legalEntityId: entity }, exists))
      .toMatchObject({ code: 'report_kpi_layout', details: { report: 'R1' } });
    expect((await reportRunProblem(snapshot({ reportType: 'KPI', layout: {} }), { legalEntityId: entity, compareTo: 'PREVIOUS_YEAR' }, exists))?.code)
      .toBe('report_parameters_invalid');
    expect(await reportRunProblem(snapshot({ reportType: 'KPI', layout: {} }), {}, exists))
      .toMatchObject({ code: 'report_entity_needed', error: 'A KPI report needs a legal entity: on its definition, or legalEntityId in the run parameters' });
  });
});

describe.skipIf(!integrationEnabled)('management report runs', () => {
  let app: FastifyInstance;
  let data: TestData;
  let T: TestTenant;
  let token: string;
  const accounts: Record<string, string> = {};

  // 5 Dec 2026: DR cash 1000 / CR capital 1000; 10 Dec: DR cash 300 / CR sales 300.
  beforeAll(async () => {
    app = await startApp();
    data = new TestData();
    T = await data.tenant('mgmt-runs');
    token = (await login(app, (await data.user('mgmt-admin', { tenant: T, role: 'tenant_admin' })).email)).accessToken;
    const coa = (await data.owner.query(`INSERT INTO chart_of_accounts (legal_entity_id, name) VALUES ($1, 'Mgmt') RETURNING id`, [T.entityId])).rows[0].id;
    for (const [code, type, normal] of [['1000', 'ASSET', 'DEBIT'], ['3000', 'EQUITY', 'CREDIT'], ['4000', 'REVENUE', 'CREDIT']]) {
      accounts[code!] = (await data.owner.query(
        `INSERT INTO account (chart_of_accounts_id, code, name_en, name_ar, account_type, normal_balance, active_from)
         VALUES ($1, $2, $2, $2, $3, $4, '2026-01-01') RETURNING id`, [coa, code, type, normal]
      )).rows[0].id;
    }
    await journal('2026-12-05', '1000', '3000', 1000);
    await journal('2026-12-10', '1000', '4000', 300);
  });

  afterAll(async () => {
    await data?.cleanup();
    await app?.close();
  });

  async function journal(date: string, dr: string, cr: string, amount: number) {
    const number = `MR-${randomUUID().slice(0, 8)}`;
    const id = (await data.owner.query(
      `INSERT INTO journal_header (tenant_id, legal_entity_id, journal_number, source, accounting_date, document_date,
         period_id, transaction_currency, exchange_rate, functional_currency, idempotency_key, created_by, status, posted_at)
       VALUES ($1, $2, $3, 'MANUAL', $4, $4, $5, 'USD', 1, 'USD', $3, $6, 'POSTED', NOW()) RETURNING id`,
      [T.tenantId, T.entityId, number, date, T.periodId, randomUUID()]
    )).rows[0].id;
    await data.owner.query(
      `INSERT INTO journal_line (journal_id, line_number, account_id, debit_func, credit_func, currency, exchange_rate)
       VALUES ($1, 1, $2, $4, 0, 'USD', 1), ($1, 2, $3, 0, $4, 'USD', 1)`,
      [id, accounts[dr], accounts[cr], amount]
    );
  }

  const define = (body: object) => call(app, 'POST', '/reports/definitions', { token, body });
  const runReport = (definitionId: string, parameters: object) => call(app, 'POST', `/reports/${definitionId}/run`, { token, body: { parameters } });
  /** Waits for the queue worker to finish a run. */
  async function finished(runId: string) {
    for (let i = 0; i < 100; i++) {
      const res = await call(app, 'GET', `/reports/runs/${runId}`, { token });
      if (res.body.status === 'COMPLETED' || res.body.status === 'FAILED') return res.body;
      await new Promise((r) => setTimeout(r, 200));
    }
    throw new Error(`report run ${runId} did not finish`);
  }

  it('runs a STATEMENT report and saves what it produced', async () => {
    const definition = await define({ code: 'BS-MONTHLY', name: 'Monthly balance sheet', reportType: 'STATEMENT', legalEntityId: T.entityId, layout: { statement: 'balance-sheet' } });
    expect(definition.status).toBe(201);
    const queued = await runReport(definition.body.id, { accountingDate: '2026-12-31' });
    expect(queued.status).toBe(202);
    expect(queued.body.status).toBe('QUEUED');

    const run = await finished(queued.body.id);
    expect(run).toMatchObject({
      status: 'COMPLETED', errorMessage: null, reportDefinitionId: definition.body.id, parameters: { accountingDate: '2026-12-31' },
      definition: { id: definition.body.id, code: 'BS-MONTHLY', reportType: 'STATEMENT', legalEntityId: T.entityId, layout: { statement: 'balance-sheet' } },
      statementRun: { legalEntityId: T.entityId },
    });
    expect(run.startedAt).not.toBeNull();
    const live = await call(app, 'GET', `/entities/${T.entityId}/reports/balance-sheet?accountingDate=2026-12-31`, { token });
    expect(run.report).toEqual(live.body);

    // The statement run it saved: the same output, reproducible.
    const saved = await call(app, 'GET', `/entities/${T.entityId}/statement-runs/${run.statementRun.id}`, { token });
    expect(saved.body.run).toMatchObject({ statement: 'BALANCE_SHEET', outputHash: run.statementRun.outputHash, parameters: { window: { toDate: '2026-12-31' } } });
    const again = await call(app, 'POST', `/entities/${T.entityId}/statement-runs/${run.statementRun.id}/reproduce`, { token });
    expect(again.body.matches).toBe(true);

    // A job delivered twice does nothing the second time.
    await processManagementReportRun(app, queued.body.id, T.tenantId);
    expect((await call(app, 'GET', `/reports/runs/${queued.body.id}`, { token })).body.statementRun.id).toBe(run.statementRun.id);
  });

  it('runs a statement layout for the entity the run names', async () => {
    const layout = await call(app, 'POST', `/entities/${T.entityId}/statement-layouts`, { token, body: {
      code: 'PL-SHORT', statement: 'PROFIT_AND_LOSS', name: 'Short P&L', lines: [
        { code: 'SALES', label: 'Sales', kind: 'ACCOUNTS', balance: 'CREDIT', accountRanges: [{ from: '4000', to: '4999' }] },
      ],
    } });
    expect(layout.status).toBe(201);
    const definition = await define({ code: 'PL-SHORT-R', name: 'Short P&L', reportType: 'STATEMENT', layout: { statementLayoutCode: 'PL-SHORT' } });
    const queued = await runReport(definition.body.id, { legalEntityId: T.entityId, periodId: T.periodId });
    const run = await finished(queued.body.id);
    expect(run.status).toBe('COMPLETED');
    expect(run.report).toMatchObject({ layout: { code: 'PL-SHORT', version: 1 }, lines: [{ code: 'SALES', amount: '300.0000' }] });

    const list = await call(app, 'GET', `/reports/runs?reportDefinitionId=${definition.body.id}`, { token });
    expect(list.body.runs).toHaveLength(1);
    expect(list.body.runs[0]).not.toHaveProperty('report');
    expect((await call(app, 'GET', '/reports/runs?status=COMPLETED', { token })).body.runs).toHaveLength(2);
  });

  it('fails a run of a report type with no engine, saying so', async () => {
    const definition = await define({ code: 'DASH-1', name: 'Dashboard', reportType: 'DASHBOARD' });
    const run = await finished((await runReport(definition.body.id, {})).body.id);
    expect(run).toMatchObject({ status: 'FAILED', errorMessage: 'Report type DASHBOARD has no report engine yet; only STATEMENT and KPI reports run', statementRun: null, report: null,
      errorCode: 'report_no_engine', errorDetails: { type: 'DASHBOARD' } });
  });

  it('works out key ratios now, and runs a KPI report that keeps them', async () => {
    // Cash is current; a current loan of 200 (15 Dec); 120 of cost of sales paid in cash (20 Dec).
    const coa = (await data.owner.query(`SELECT chart_of_accounts_id AS id FROM account WHERE id = $1`, [accounts['1000']])).rows[0].id;
    await data.owner.query(`UPDATE account SET balance_sheet_classification = 'CURRENT' WHERE id = $1`, [accounts['1000']]);
    accounts['2000'] = (await data.owner.query(
      `INSERT INTO account (chart_of_accounts_id, code, name_en, name_ar, account_type, normal_balance, active_from, balance_sheet_classification)
       VALUES ($1, '2000', 'Loan', 'Loan', 'LIABILITY', 'CREDIT', '2026-01-01', 'CURRENT') RETURNING id`, [coa])).rows[0].id;
    accounts['5000'] = (await data.owner.query(
      `INSERT INTO account (chart_of_accounts_id, code, name_en, name_ar, account_type, normal_balance, active_from, pl_classification)
       VALUES ($1, '5000', 'Cost of sales', 'Cost of sales', 'EXPENSE', 'DEBIT', '2026-01-01', 'COST_OF_SALES') RETURNING id`, [coa])).rows[0].id;
    await journal('2026-12-15', '1000', '2000', 200);
    await journal('2026-12-20', '5000', '1000', 120);

    const live = await call(app, 'GET', `/entities/${T.entityId}/reports/kpis?periodId=${T.periodId}`, { token });
    expect(live.status).toBe(200);
    expect(live.body).toMatchObject({ legalEntityId: T.entityId, fromDate: '2026-12-01', toDate: '2026-12-31', currency: 'USD', unclassified: [] });
    expect(live.body.inputs).toMatchObject({ currentAssets: '1380.0000', currentLiabilities: '200.0000', revenue: '300.0000', costOfSales: '120.0000', days: 31 });
    const value = (code: string) => live.body.kpis.find((k: { code: string }) => k.code === code).value;
    expect([value('current_ratio'), value('working_capital'), value('gross_margin'), value('net_margin'), value('debt_to_equity')])
      .toEqual(['6.9000', '1180.0000', '60.0000', '60.0000', '0.1695']);
    expect((await call(app, 'GET', `/entities/${T.entityId}/reports/kpis?periodId=${T.periodId}&kpis=net_margin,current_ratio`, { token })).body.kpis
      .map((k: { code: string }) => k.code)).toEqual(['current_ratio', 'net_margin']);
    expect((await call(app, 'GET', `/entities/${T.entityId}/reports/kpis?kpis=ebitda`, { token })).body).toMatchObject({ code: 'kpi_unknown', details: { kpis: 'ebitda' } });

    // Saved as a report: the same figures, kept on the run with their hash.
    expect((await define({ code: 'KPI-BAD', name: 'KPIs', reportType: 'KPI', layout: { kpis: ['ebitda'] } })).body.code).toBe('report_kpi_layout');
    const definition = await define({ code: 'KPI-1', name: 'Key ratios', reportType: 'KPI', legalEntityId: T.entityId, layout: { kpis: ['current_ratio', 'net_margin'] } });
    expect(definition.status).toBe(201);
    const run = await finished((await runReport(definition.body.id, { periodId: T.periodId })).body.id);
    expect(run).toMatchObject({ status: 'COMPLETED', errorMessage: null, statementRun: null, outputHash: expect.stringMatching(/^[0-9a-f]{64}$/) });
    expect(run.report.kpis).toEqual(live.body.kpis.filter((k: { code: string }) => ['current_ratio', 'net_margin'].includes(k.code)));
    expect((await call(app, 'GET', `/reports/runs?reportDefinitionId=${definition.body.id}`, { token })).body.runs[0]).toMatchObject({ outputHash: run.outputHash });

    // A window the ledger cannot answer fails, saying why.
    const failed = await finished((await runReport(definition.body.id, { periodId: randomUUID() })).body.id);
    expect(failed).toMatchObject({ status: 'FAILED', errorMessage: 'Period not found for this entity', errorCode: 'period_not_found', report: null, outputHash: null });
  });

  it('fails a run that the ledger cannot answer, saying why', async () => {
    const definition = await define({ code: 'BS-NOPERIOD', name: 'BS', reportType: 'STATEMENT', legalEntityId: T.entityId, layout: { statement: 'balance-sheet' } });
    const run = await finished((await runReport(definition.body.id, { periodId: randomUUID() })).body.id);
    expect(run).toMatchObject({ status: 'FAILED', errorMessage: 'Period not found for this entity', errorCode: 'period_not_found', statementRun: null });
  });

  it('refuses definitions and runs that cannot work', async () => {
    const bad = await define({ code: 'BAD', name: 'Bad', reportType: 'STATEMENT', layout: { statement: 'trial-balance' } });
    expect(bad.status).toBe(400);
    expect(bad.body.error).toMatch(/^A STATEMENT report's layout names the statement it runs/);
    expect((await define({ code: 'BAD2', name: 'Bad', reportType: 'KPI', legalEntityId: randomUUID() })).body.error).toBe('Legal entity not found');

    const definition = await define({ code: 'BS-ANY', name: 'BS', reportType: 'STATEMENT', layout: { statement: 'balance-sheet' } });
    const noEntity = await runReport(definition.body.id, { accountingDate: '2026-12-31' });
    expect(noEntity.status).toBe(400);
    expect(noEntity.body.error).toBe('A STATEMENT report needs a legal entity: on its definition, or legalEntityId in the run parameters');
    expect((await runReport(definition.body.id, { legalEntityId: T.entityId, colour: 'red' })).status).toBe(400);
    expect((await runReport(randomUUID(), {})).status).toBe(404);
    expect((await call(app, 'GET', `/reports/runs/${randomUUID()}`, { token })).status).toBe(404);
  });

  it('finishes a run its worker left behind, and gives up on an old one', async () => {
    const definition = await define({ code: 'BS-STOPPED', name: 'Interrupted', reportType: 'STATEMENT', legalEntityId: T.entityId, layout: { statement: 'balance-sheet' } });
    const [recent, old, running] = await Promise.all([1, 2, 3].map(async () => (await runReport(definition.body.id, { accountingDate: '2026-12-31' })).body.id as string));
    for (const id of [recent, old, running]) await finished(id!);
    const leave = (id: string, started: string, created: string) => data.owner.query(
      `UPDATE report_run SET status = 'PROCESSING', completed_at = NULL, started_at = NOW() - $2::interval, created_at = NOW() - $3::interval WHERE id = $1`, [id, started, created]
    );
    await leave(recent!, '11 minutes', '12 minutes');
    await leave(old!, '2 days', '2 days');
    await leave(running!, '1 minute', '2 minutes');
    await resumeInterruptedRuns(app);
    expect(await finished(recent!)).toMatchObject({ status: 'COMPLETED' });
    expect(await finished(old!)).toMatchObject({ status: 'FAILED', errorMessage: 'The report was interrupted and did not finish: run it again' });
    // One still being worked on is left alone.
    expect((await call(app, 'GET', `/reports/runs/${running}`, { token })).body.status).toBe('PROCESSING');
  });
});
