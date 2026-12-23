import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { Money } from '@impact-erp/domain';
import { TestData, call, integrationEnabled, login, startApp, type TestTenant } from '../../test/fixtures.js';
import { depreciationJournalLines } from './depreciation.js';

describe('depreciation lines by placement', () => {
  it('keeps one pair of lines per account pair and placement, each tagged', () => {
    const lines = depreciationJournalLines([
      { amount: Money.of(100), expenseAccountId: 'e', accumulatedAccountId: 'a', branchId: 'b1', departmentId: 'd1', costCenterId: null },
      { amount: Money.of(40), expenseAccountId: 'e', accumulatedAccountId: 'a' },
      { amount: Money.of(25), expenseAccountId: 'e', accumulatedAccountId: 'a', branchId: 'b1', departmentId: 'd1', costCenterId: null },
    ]);
    expect(lines.map((l) => [l.accountId, Money.toString(l.debit, 2), Money.toString(l.credit, 2), l.branchId, l.departmentId])).toEqual([
      ['e', '40.00', '0.00', null, null], ['a', '0.00', '40.00', null, null],
      ['e', '125.00', '0.00', 'b1', 'd1'], ['a', '0.00', '125.00', 'b1', 'd1'],
    ]);
  });
});

/** Where a fixed asset sits and who holds it, moved over time; depreciation lands on the placement of its run date. */
describe.skipIf(!integrationEnabled)('fixed asset placement', () => {
  let app: FastifyInstance;
  let data: TestData;
  let T: TestTenant;
  let token: string;
  let clerk: string;
  const acc: Record<string, string> = {};
  const dim: Record<string, string> = {};
  const assets: Record<string, string> = {};

  const path = (assetId: string) => `/entities/${T.entityId}/assets/${assetId}/placements`;
  const move = (assetId: string, body: Record<string, unknown>, as = token) => call(app, 'POST', path(assetId), { token: as, body });

  beforeAll(async () => {
    app = await startApp();
    data = new TestData();
    T = await data.tenant('asset-placement');
    token = (await login(app, (await data.user('placer', { tenant: T, role: 'tenant_admin' })).email)).accessToken;
    clerk = (await login(app, (await data.user('placement-clerk', { tenant: T, role: 'general_accountant' })).email)).accessToken;
    const calendar = (await data.owner.query('SELECT fiscal_calendar_id FROM period WHERE id = $1', [T.periodId])).rows[0].fiscal_calendar_id;
    await data.owner.query(
      `INSERT INTO period (fiscal_calendar_id, period_number, name, start_date, end_date, state) VALUES ($1, 11, 'nov', '2026-11-01', '2026-11-30', 'OPEN')`, [calendar]
    );
    const coa = (await data.owner.query(`INSERT INTO chart_of_accounts (legal_entity_id, name) VALUES ($1, 'Placement') RETURNING id`, [T.entityId])).rows[0].id;
    for (const [key, code, type, normal] of [
      ['bank', '1000', 'ASSET', 'DEBIT'], ['equipment', '1500', 'ASSET', 'DEBIT'], ['accumulated', '1590', 'ASSET', 'CREDIT'], ['depreciation', '6100', 'EXPENSE', 'DEBIT'], ['gainLoss', '7100', 'REVENUE', 'CREDIT'],
    ] as const) {
      acc[key] = (await data.owner.query(
        `INSERT INTO account (chart_of_accounts_id, code, name_en, name_ar, account_type, normal_balance, active_from)
         VALUES ($1, $2, $2, $2, $3, $4, '2026-01-01') RETURNING id`, [coa, code, type, normal]
      )).rows[0].id;
    }
    const one = async (sql: string, params: unknown[]) => (await data.owner.query(sql, params)).rows[0].id as string;
    dim.beirut = await one(`INSERT INTO branch (legal_entity_id, name, name_ar) VALUES ($1, 'Beirut', 'بيروت') RETURNING id`, [T.entityId]);
    dim.tripoli = await one(`INSERT INTO branch (legal_entity_id, name) VALUES ($1, 'Tripoli') RETURNING id`, [T.entityId]);
    dim.closed = await one(`INSERT INTO branch (legal_entity_id, name, is_active) VALUES ($1, 'Sidon', false) RETURNING id`, [T.entityId]);
    dim.ops = await one(`INSERT INTO department (legal_entity_id, code, name) VALUES ($1, 'OPS', 'Operations') RETURNING id`, [T.entityId]);
    dim.cc = await one(`INSERT INTO cost_center (legal_entity_id, code, name) VALUES ($1, 'CC1', 'Workshop') RETURNING id`, [T.entityId]);
    dim.rana = await one(
      `INSERT INTO payroll_employee (tenant_id, legal_entity_id, employee_number, first_name, last_name, contract_start_date)
       VALUES ($1, $2, 'E-1', 'Rana', 'Haddad', '2026-01-01') RETURNING id`, [T.tenantId, T.entityId]
    );
    const category = await call(app, 'POST', `/entities/${T.entityId}/asset-categories`, {
      token, body: { code: 'EQ', name: 'Equipment', usefulLifeMonths: 36, assetAccountId: acc.equipment, accumulatedDepreciationAccountId: acc.accumulated, depreciationExpenseAccountId: acc.depreciation, disposalAccountId: acc.gainLoss },
    });
    for (const [key, number] of [['placed', 'FA-1'], ['loose', 'FA-2']] as const) {
      const made = await call(app, 'POST', `/entities/${T.entityId}/assets`, {
        token, body: { categoryId: category.body.id, assetNumber: number, name: 'Press', acquisitionDate: '2026-11-01', inServiceDate: '2026-11-01', acquisitionCost: 3600, creditAccountId: acc.bank, idempotencyKey: randomUUID() },
      });
      expect(made.status, JSON.stringify(made.body)).toBe(201);
      assets[key] = made.body.id;
    }
  });

  afterAll(async () => {
    await data?.cleanup();
    await app?.close();
  });

  it('places an asset in a branch, department and cost centre with a custodian, and refuses what does not hold', async () => {
    const placed = assets.placed!;
    expect((await move(placed, { effectiveDate: '2026-11-01', branchId: dim.beirut }, clerk)).status).toBe(403);
    expect((await move(placed, { effectiveDate: '2026-10-31', branchId: dim.beirut })).body).toMatchObject({ code: 'asset_placement_before_acquired', details: { date: '2026-11-01' } });
    expect((await move(placed, { effectiveDate: '2026-11-01', branchId: dim.closed })).body).toMatchObject({ code: 'asset_placement_inactive', details: { record: 'branch', name: 'Sidon' } });
    expect((await move(placed, { effectiveDate: '2026-11-01', branchId: randomUUID() })).body.code).toBe('record_other_company');
    expect((await move(placed, { effectiveDate: '2026-11-01' })).body.code).toBe('asset_placement_unchanged');

    const first = await move(placed, { effectiveDate: '2026-11-01', branchId: dim.beirut, departmentId: dim.ops, costCenterId: dim.cc, custodianId: dim.rana, note: 'Delivered' });
    expect(first.status, JSON.stringify(first.body)).toBe(201);
    expect(first.body.placements).toEqual([expect.objectContaining({
      effectiveDate: '2026-11-01', note: 'Delivered',
      branch: { id: dim.beirut, name: 'Beirut', nameAr: 'بيروت', code: null },
      department: expect.objectContaining({ code: 'OPS', name: 'Operations' }),
      costCenter: expect.objectContaining({ code: 'CC1' }),
      custodian: { id: dim.rana, number: 'E-1', name: 'Rana Haddad' },
    })]);
    expect((await move(placed, { effectiveDate: '2026-11-01', branchId: dim.tripoli })).body.code).toBe('asset_placement_before_last');
    const listed = (await call(app, 'GET', `/entities/${T.entityId}/assets`, { token: clerk })).body.assets;
    expect(listed.find((a: { id: string }) => a.id === placed).placement).toMatchObject({ branch: { name: 'Beirut' }, custodian: { name: 'Rana Haddad' } });
    expect(listed.find((a: { id: string }) => a.id === assets.loose).placement).toBeNull();
    const held = (await call(app, 'GET', `/entities/${T.entityId}/payroll-employees/${dim.rana}/clearance`, { token })).body;
    expect(held).toMatchObject({ assets: [{ id: placed, number: 'FA-1', since: '2026-11-01' }], clear: false });
  });

  it('charges depreciation to where each asset is on the run date, and no move goes back before it', async () => {
    const run = await call(app, 'POST', `/entities/${T.entityId}/depreciation-runs`, { token, body: { runDate: '2026-11-30', idempotencyKey: randomUUID() } });
    expect(run.status, JSON.stringify(run.body)).toBe(201);
    const lines = (await data.owner.query(
      `SELECT a.code, l.debit_func::text AS debit, l.credit_func::text AS credit, l.branch_id, l.department_id, l.cost_center_id
       FROM journal_line l JOIN account a ON a.id = l.account_id WHERE l.journal_id = $1 ORDER BY l.line_number`, [run.body.journalId]
    )).rows;
    expect(lines).toEqual([
      { code: '6100', debit: '100.0000', credit: '0.0000', branch_id: null, department_id: null, cost_center_id: null },
      { code: '1590', debit: '0.0000', credit: '100.0000', branch_id: null, department_id: null, cost_center_id: null },
      { code: '6100', debit: '100.0000', credit: '0.0000', branch_id: dim.beirut, department_id: dim.ops, cost_center_id: dim.cc },
      { code: '1590', debit: '0.0000', credit: '100.0000', branch_id: dim.beirut, department_id: dim.ops, cost_center_id: dim.cc },
    ]);
    // Depreciation charged up to 30 November: a move dated then or before would contradict the posted lines.
    expect((await move(assets.placed!, { effectiveDate: '2026-11-30', branchId: dim.tripoli })).body).toMatchObject({ code: 'asset_placement_depreciated', details: { date: '2026-11-30' } });

    // Moved to Tripoli with nobody holding it from 1 December: December's charge goes there.
    expect((await move(assets.placed!, { effectiveDate: '2026-12-01', branchId: dim.tripoli, departmentId: dim.ops })).status).toBe(201);
    const december = await call(app, 'POST', `/entities/${T.entityId}/depreciation-runs`, { token, body: { runDate: '2026-12-31', idempotencyKey: randomUUID() } });
    const tagged = (await data.owner.query(
      `SELECT DISTINCT l.branch_id, l.cost_center_id FROM journal_line l WHERE l.journal_id = $1 AND l.branch_id IS NOT NULL`, [december.body.journalId]
    )).rows;
    expect(tagged).toEqual([{ branch_id: dim.tripoli, cost_center_id: null }]);
    const history = (await call(app, 'GET', path(assets.placed!), { token: clerk })).body.placements;
    expect(history.map((p: { effectiveDate: string; custodian: unknown }) => [p.effectiveDate, p.custodian])).toEqual([['2026-12-01', null], ['2026-11-01', expect.objectContaining({ name: 'Rana Haddad' })]]);
  });

  it('posts impairments and disposals to where the asset is on their date, and then refuses moving it', async () => {
    const tagsOf = async (journalId: string) => (await data.owner.query(
      'SELECT DISTINCT branch_id, department_id FROM journal_line WHERE journal_id = $1', [journalId]
    )).rows;
    const impaired = await call(app, 'POST', `/entities/${T.entityId}/assets/${assets.placed}/impairments`, {
      token, body: { impairmentDate: '2026-12-31', amount: 50, reason: 'Damaged', idempotencyKey: randomUUID() },
    });
    expect(impaired.status, JSON.stringify(impaired.body)).toBe(201);
    expect(await tagsOf(impaired.body.journal_id)).toEqual([{ branch_id: dim.tripoli, department_id: dim.ops }]);
    const disposed = await call(app, 'POST', `/entities/${T.entityId}/assets/${assets.placed}/disposal`, { token, body: { disposalDate: '2026-12-31' } });
    expect(disposed.status, JSON.stringify(disposed.body)).toBe(201);
    const journal = (await data.owner.query('SELECT disposal_journal_id AS id FROM fixed_asset WHERE id = $1', [assets.placed])).rows[0].id;
    expect(await tagsOf(journal)).toEqual([{ branch_id: dim.tripoli, department_id: dim.ops }]);
    expect((await move(assets.placed!, { effectiveDate: '2027-01-01', branchId: dim.beirut })).body.code).toBe('asset_placement_disposed');
  });

  it('refuses moving a disposed asset or one of another company', async () => {
    const disposal = await call(app, 'POST', `/entities/${T.entityId}/assets/${assets.loose}/disposal`, { token, body: { disposalDate: '2026-12-31' } });
    expect(disposal.status, JSON.stringify(disposal.body)).toBe(201);
    expect((await move(assets.loose!, { effectiveDate: '2027-01-01', branchId: dim.beirut })).body.code).toBe('asset_placement_disposed');
    expect((await call(app, 'GET', path(randomUUID()), { token })).status).toBe(404);
  });
});
