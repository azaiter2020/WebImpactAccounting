import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { TestData, call, integrationEnabled, login, startApp, type TestTenant } from '../../test/fixtures.js';

/**
 * Fixed asset acquisitions and the register against the ledger. Before this,
 * an acquisition debited whatever account the request named (not its
 * category's asset account), posted only when two optional fields were sent,
 * outside the asset's transaction, and a category took any account of any
 * company; nothing compared the register with the ledger.
 */
describe.skipIf(!integrationEnabled)('fixed asset acquisitions and reconciliation', () => {
  let app: FastifyInstance;
  let data: TestData;
  let T: TestTenant;
  let token: string;
  let userId: string;
  const acc: Record<string, string> = {};
  let categoryId: string;

  const category = (body: Record<string, unknown>) => call(app, 'POST', `/entities/${T.entityId}/asset-categories`, {
    token, body: { code: `C-${randomUUID().slice(0, 6)}`, name: 'Equipment', usefulLifeMonths: 36, ...body },
  });
  const asset = (body: Record<string, unknown>) => call(app, 'POST', `/entities/${T.entityId}/assets`, {
    token,
    body: {
      categoryId, assetNumber: `FA-${randomUUID().slice(0, 6)}`, name: 'Asset', acquisitionDate: '2026-12-01', inServiceDate: '2026-12-01',
      acquisitionCost: 3600, idempotencyKey: randomUUID(), ...body,
    },
  });
  const journalLines = async (journalId: string) => (await data.owner.query(
    `SELECT a.code, l.debit_func::text AS debit, l.credit_func::text AS credit, h.source, trim(l.currency) AS currency
     FROM journal_line l JOIN account a ON a.id = l.account_id JOIN journal_header h ON h.id = l.journal_id
     WHERE l.journal_id = $1 ORDER BY l.line_number`,
    [journalId]
  )).rows;
  const reconcile = async (asOfDate: string) => {
    const res = await call(app, 'GET', `/entities/${T.entityId}/asset-reconciliation?asOfDate=${asOfDate}`, { token });
    expect(res.status).toBe(200);
    return res.body;
  };

  beforeAll(async () => {
    app = await startApp();
    data = new TestData();
    T = await data.tenant('assets-rec');
    const user = await data.user('asset-keeper', { tenant: T, role: 'tenant_admin' });
    userId = user.id;
    token = (await login(app, user.email)).accessToken;
    const calendar = (await data.owner.query('SELECT fiscal_calendar_id FROM period WHERE id = $1', [T.periodId])).rows[0].fiscal_calendar_id;
    await data.owner.query(
      `INSERT INTO period (fiscal_calendar_id, period_number, name, start_date, end_date, state)
       VALUES ($1, 11, 'nov', '2026-11-01', '2026-11-30', 'CLOSED')`, [calendar]
    );
    const coa = (await data.owner.query(`INSERT INTO chart_of_accounts (legal_entity_id, name) VALUES ($1, 'Assets') RETURNING id`, [T.entityId])).rows[0].id;
    for (const [key, code, type, normal] of [
      ['bank', '1000', 'ASSET', 'DEBIT'], ['equipment', '1500', 'ASSET', 'DEBIT'], ['accumulated', '1590', 'ASSET', 'CREDIT'],
      ['payable', '2100', 'LIABILITY', 'CREDIT'], ['depreciation', '6100', 'EXPENSE', 'DEBIT'],
    ] as const) {
      acc[key] = (await data.owner.query(
        `INSERT INTO account (chart_of_accounts_id, code, name_en, name_ar, account_type, normal_balance, active_from)
         VALUES ($1, $2, $2, $2, $3, $4, '2026-01-01') RETURNING id`, [coa, code, type, normal]
      )).rows[0].id;
    }
  });

  afterAll(async () => {
    await data?.cleanup();
    await app?.close();
  });

  it('takes only accounts of the right type on a category', async () => {
    const wrongAsset = await category({ assetAccountId: acc.depreciation });
    expect(wrongAsset.status).toBe(400);
    expect(wrongAsset.body.error).toBe('The asset account 6100 must be an asset account');
    expect(wrongAsset.body).toMatchObject({ code: 'category_account_type', details: { role: 'asset', account: '6100', needed: 'asset' } });
    expect((await category({ depreciationExpenseAccountId: acc.accumulated })).status).toBe(400);
    expect((await category({ assetAccountId: acc.equipment, accumulatedDepreciationAccountId: acc.equipment })).status).toBe(400);
    expect((await category({ assetAccountId: randomUUID() })).body.error).toBe('The asset account is not an account of this company');
    const ok = await category({ assetAccountId: acc.equipment, accumulatedDepreciationAccountId: acc.accumulated, depreciationExpenseAccountId: acc.depreciation });
    expect(ok.status).toBe(201);
    categoryId = ok.body.id;
    const list = await call(app, 'GET', `/entities/${T.entityId}/asset-categories`, { token });
    expect(list.body.categories).toEqual([expect.objectContaining({ id: categoryId, asset_account_id: acc.equipment })]);
  });

  it('refuses a residual above cost, service before acquisition, and debiting another account', async () => {
    expect((await asset({ residualValue: 4000 })).status).toBe(400);
    expect((await asset({ inServiceDate: '2026-11-30' })).status).toBe(400);
    const other = await asset({ acquisitionAccountId: acc.bank, creditAccountId: acc.payable });
    expect(other.status).toBe(400);
    expect(other.body.error).toContain("category's asset account");
    expect((await asset({ creditAccountId: acc.equipment })).status).toBe(400);
    expect((await asset({ creditAccountId: randomUUID() })).status).toBe(400);
  });

  it('debits the category asset account and credits the account given, in the company currency', async () => {
    const res = await asset({ assetNumber: 'FA-1', creditAccountId: acc.bank });
    expect(res.status).toBe(201);
    expect(res.body.journal_id).toBeTruthy();
    expect(await journalLines(res.body.journal_id)).toEqual([
      { code: '1500', debit: '3600.0000', credit: '0.0000', source: 'ASSET_ACQUISITION', currency: 'USD' },
      { code: '1000', debit: '0.0000', credit: '3600.0000', source: 'ASSET_ACQUISITION', currency: 'USD' },
    ]);
    // The older field name still works.
    const legacy = await asset({ assetNumber: 'FA-2', acquisitionCost: 600, cashAccountId: acc.bank, acquisitionDate: '2026-12-03', inServiceDate: '2026-12-03' });
    expect(legacy.status).toBe(201);
    expect(legacy.body.journal_id).toBeTruthy();
  });

  it('registers nothing when the acquisition cannot post', async () => {
    const res = await asset({ assetNumber: 'FA-NOV', acquisitionDate: '2026-11-15', inServiceDate: '2026-11-15', creditAccountId: acc.bank });
    expect(res.status).toBe(409);
    const left = await data.owner.query('SELECT 1 FROM fixed_asset WHERE legal_entity_id = $1 AND asset_number = $2', [T.entityId, 'FA-NOV']);
    expect(left.rows).toHaveLength(0);
  });

  it('registers an asset without a journal when no account to credit is given', async () => {
    const res = await asset({ assetNumber: 'FA-INV', acquisitionCost: 1200, acquisitionDate: '2026-12-05', inServiceDate: '2026-12-05' });
    expect(res.status).toBe(201);
    expect(res.body.journal_id).toBeNull();
  });

  it('reconciles cost and accumulated depreciation to the ledger, as of a date', async () => {
    const run = await call(app, 'POST', `/entities/${T.entityId}/depreciation-runs`, { token, body: { runDate: '2026-12-31', idempotencyKey: randomUUID() } });
    expect(run.status).toBe(201);
    // FA-1 3600/36 = 100, FA-2 600/36 = 16.67, FA-INV 1200/36 = 33.33.
    expect(run.body.totalDepreciation).toBe('150.0000');

    const before = await reconcile('2026-12-02');
    expect(before).toMatchObject({ assetCount: 1, cost: { register: '3600.0000', ledgerBalance: '3600.0000', unexplained: '0.0000' } });
    expect(before.accumulated).toMatchObject({ register: '0.0000', ledgerBalance: '0.0000' });

    // FA-INV is on the register with no journal: the difference says so.
    const now = await reconcile('2026-12-31');
    expect(now.cost).toMatchObject({ register: '5400.0000', ledgerBalance: '4200.0000', difference: '-1200.0000', otherEntriesTotal: '0.0000', unpostedTotal: '1200.0000', unexplained: '0.0000' });
    expect(now.cost.unpostedAssets).toEqual([expect.objectContaining({ assetNumber: 'FA-INV', accountCode: '1500', amount: '1200.0000' })]);
    expect(now.accumulated).toMatchObject({ register: '150.0000', ledgerBalance: '150.0000', difference: '0.0000', unexplained: '0.0000' });
    expect(now.netBookValue).toEqual({ register: '5250.0000', ledger: '4050.0000' });

    // Its supplier invoice, coded to the asset account, brings the ledger to the register.
    const journalId = (await data.owner.query(
      `INSERT INTO journal_header (tenant_id, legal_entity_id, journal_number, source, accounting_date, document_date, period_id,
         transaction_currency, exchange_rate, functional_currency, idempotency_key, created_by, status, description, posted_at, posted_by)
       VALUES ($1, $2, 'AP-FA-INV', 'AP_INVOICE', '2026-12-05', '2026-12-05', $3, 'USD', 1, 'USD', $4, $5, 'POSTED', 'Supplier invoice for FA-INV', NOW(), $5)
       RETURNING id`,
      [T.tenantId, T.entityId, T.periodId, randomUUID(), userId]
    )).rows[0].id;
    await data.owner.query(
      `INSERT INTO journal_line (journal_id, line_number, account_id, debit_func, credit_func, currency, exchange_rate, description)
       VALUES ($1, 1, $2, 1200, 0, 'USD', 1, 'asset'), ($1, 2, $3, 0, 1200, 'USD', 1, 'asset')`,
      [journalId, acc.equipment, acc.payable]
    );
    const after = await reconcile('2026-12-31');
    expect(after.cost).toMatchObject({ ledgerBalance: '5400.0000', difference: '0.0000', otherEntriesTotal: '1200.0000', unpostedTotal: '1200.0000', unexplained: '0.0000' });
    expect(after.cost.otherEntries).toEqual([expect.objectContaining({ journalNumber: 'AP-FA-INV', source: 'AP_INVOICE', accountCode: '1500', amount: '1200.0000' })]);
    expect(after.netBookValue).toEqual({ register: '5250.0000', ledger: '5250.0000' });
  });

  it('shows a depreciation entry made by hand as unexplained by the register', async () => {
    const journalId = (await data.owner.query(
      `INSERT INTO journal_header (tenant_id, legal_entity_id, journal_number, source, accounting_date, document_date, period_id,
         transaction_currency, exchange_rate, functional_currency, idempotency_key, created_by, status, description, posted_at, posted_by)
       VALUES ($1, $2, 'JE-DEP-1', 'MANUAL', '2026-12-31', '2026-12-31', $3, 'USD', 1, 'USD', $4, $5, 'POSTED', 'Extra depreciation', NOW(), $5)
       RETURNING id`,
      [T.tenantId, T.entityId, T.periodId, randomUUID(), userId]
    )).rows[0].id;
    await data.owner.query(
      `INSERT INTO journal_line (journal_id, line_number, account_id, debit_func, credit_func, currency, exchange_rate, description)
       VALUES ($1, 1, $2, 10, 0, 'USD', 1, 'dep'), ($1, 2, $3, 0, 10, 'USD', 1, 'dep')`,
      [journalId, acc.depreciation, acc.accumulated]
    );
    const rec = await reconcile('2026-12-31');
    expect(rec.accumulated).toMatchObject({ register: '150.0000', ledgerBalance: '160.0000', difference: '10.0000', otherEntriesTotal: '10.0000', unexplained: '0.0000' });
    expect(rec.accumulated.otherEntries).toEqual([expect.objectContaining({ journalNumber: 'JE-DEP-1', accountCode: '1590', amount: '10.0000' })]);
  });
});
