import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { TestData, call, integrationEnabled, login, startApp, type TestTenant } from '../../test/fixtures.js';
import { disposalJournalLines, disposalResult } from './asset-disposal.js';

describe('disposal journal lines', () => {
  const accounts = { assetAccountId: 'asset', accumulatedAccountId: 'acc', proceedsAccountId: 'bank', disposalAccountId: 'gl' };

  it('credits a gain when the proceeds exceed book value', () => {
    expect(disposalResult(3600, 200, 3500)).toEqual({ bookValue: '3400.0000', gainLoss: '100.0000' });
    expect(disposalJournalLines({ ...accounts, cost: 3600, accumulated: 200, proceeds: 3500 })).toEqual([
      { accountId: 'acc', side: 'debit', txn: '200.0000', func: '200.0000' },
      { accountId: 'bank', side: 'debit', txn: '3500.0000', func: '3500.0000' },
      { accountId: 'asset', side: 'credit', txn: '3600.0000', func: '3600.0000' },
      { accountId: 'gl', side: 'credit', txn: '100.0000', func: '100.0000' },
    ]);
  });

  it('debits a loss on a write-off, and leaves out zero lines', () => {
    expect(disposalJournalLines({ ...accounts, proceedsAccountId: null, cost: 1200, accumulated: 0, proceeds: 0 })).toEqual([
      { accountId: 'asset', side: 'credit', txn: '1200.0000', func: '1200.0000' },
      { accountId: 'gl', side: 'debit', txn: '1200.0000', func: '1200.0000' },
    ]);
    // Fully depreciated and sold for nothing: no gain or loss.
    expect(disposalJournalLines({ ...accounts, proceedsAccountId: null, cost: 500, accumulated: 500, proceeds: 0 }).map((l) => l.accountId)).toEqual(['acc', 'asset']);
  });
});

/**
 * Disposing of a fixed asset. Before this there was no way to: a sold or
 * scrapped asset stayed in the register, kept being depreciated, and its cost
 * and depreciation stayed on the ledger.
 */
describe.skipIf(!integrationEnabled)('fixed asset disposals', () => {
  let app: FastifyInstance;
  let data: TestData;
  let T: TestTenant;
  let token: string;
  let accountantToken: string;
  const acc: Record<string, string> = {};
  let categoryId: string;
  const assets: Record<string, string> = {};

  const dispose = (asset: string, body: Record<string, unknown>, as = token) =>
    call(app, 'POST', `/entities/${T.entityId}/assets/${assets[asset] ?? asset}/disposal`, { token: as, body });
  const journalLines = async (journalId: string) => (await data.owner.query(
    `SELECT a.code, l.debit_func::text AS debit, l.credit_func::text AS credit, h.source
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
    T = await data.tenant('asset-disposal');
    token = (await login(app, (await data.user('disposer', { tenant: T, role: 'tenant_admin' })).email)).accessToken;
    accountantToken = (await login(app, (await data.user('disposal-clerk', { tenant: T, role: 'general_accountant' })).email)).accessToken;
    const calendar = (await data.owner.query('SELECT fiscal_calendar_id FROM period WHERE id = $1', [T.periodId])).rows[0].fiscal_calendar_id;
    await data.owner.query(
      `INSERT INTO period (fiscal_calendar_id, period_number, name, start_date, end_date, state)
       VALUES ($1, 11, 'nov', '2026-11-01', '2026-11-30', 'OPEN')`, [calendar]
    );
    const coa = (await data.owner.query(`INSERT INTO chart_of_accounts (legal_entity_id, name) VALUES ($1, 'Disposals') RETURNING id`, [T.entityId])).rows[0].id;
    for (const [key, code, type, normal] of [
      ['bank', '1000', 'ASSET', 'DEBIT'], ['receivable', '1150', 'ASSET', 'DEBIT'], ['equipment', '1500', 'ASSET', 'DEBIT'],
      ['accumulated', '1590', 'ASSET', 'CREDIT'], ['depreciation', '6100', 'EXPENSE', 'DEBIT'], ['gainLoss', '7100', 'REVENUE', 'CREDIT'],
    ] as const) {
      acc[key] = (await data.owner.query(
        `INSERT INTO account (chart_of_accounts_id, code, name_en, name_ar, account_type, normal_balance, active_from)
         VALUES ($1, $2, $2, $2, $3, $4, '2026-01-01') RETURNING id`, [coa, code, type, normal]
      )).rows[0].id;
    }
    const category = await call(app, 'POST', `/entities/${T.entityId}/asset-categories`, {
      token,
      body: { code: 'EQ', name: 'Equipment', usefulLifeMonths: 36, assetAccountId: acc.equipment, accumulatedDepreciationAccountId: acc.accumulated, depreciationExpenseAccountId: acc.depreciation },
    });
    expect(category.status).toBe(201);
    categoryId = category.body.id;
    for (const [number, cost] of [['FA-A', 3600], ['FA-B', 1200]] as const) {
      const res = await call(app, 'POST', `/entities/${T.entityId}/assets`, {
        token,
        body: { categoryId, assetNumber: number, name: number, acquisitionDate: '2026-11-01', inServiceDate: '2026-11-01', acquisitionCost: cost, creditAccountId: acc.bank, idempotencyKey: randomUUID() },
      });
      expect(res.status).toBe(201);
      assets[number] = res.body.id;
    }
    for (const runDate of ['2026-11-30', '2026-12-31']) {
      const run = await call(app, 'POST', `/entities/${T.entityId}/depreciation-runs`, { token, body: { runDate, idempotencyKey: randomUUID() } });
      expect(run.status).toBe(201);
    }
  });

  afterAll(async () => {
    await data?.cleanup();
    await app?.close();
  });

  it('needs the category gain or loss account, a revenue or expense one, and the permission', async () => {
    expect((await dispose('FA-A', { disposalDate: '2026-12-31' }, accountantToken)).status).toBe(403);
    const none = await dispose('FA-A', { disposalDate: '2026-12-31' });
    expect(none.status).toBe(422);
    expect(none.body.missingCategoryAccount).toBe('disposal');
    expect(none.body.code).toBe('category_no_disposal_account');
    const patch = (disposalAccountId: string) => call(app, 'PATCH', `/entities/${T.entityId}/asset-categories/${categoryId}`, { token, body: { disposalAccountId } });
    expect((await patch(acc.bank)).body.error).toBe('The gain or loss on disposal account 1000 must be a revenue or expense account');
    expect((await patch(randomUUID())).status).toBe(400);
    const ok = await patch(acc.gainLoss);
    expect(ok.status).toBe(200);
    expect(ok.body.disposal_account_id).toBe(acc.gainLoss);
  });

  it('refuses a disposal before the last depreciation, before acquisition, or with proceeds going nowhere', async () => {
    const early = await dispose('FA-A', { disposalDate: '2026-12-15' });
    expect(early.status).toBe(409);
    expect(early.body.error).toContain('depreciated up to 2026-12-31');
    expect(early.body).toMatchObject({ code: 'asset_depreciated_after', details: { asset: 'FA-A', day: '2026-12-31' } });
    expect((await dispose('FA-A', { disposalDate: '2026-10-31' })).status).toBe(400);
    expect((await dispose('FA-A', { disposalDate: '2026-12-31', proceeds: 10 })).status).toBe(400);
    expect((await dispose('FA-A', { disposalDate: '2026-12-31', proceeds: 10, proceedsAccountId: acc.equipment })).status).toBe(400);
    expect((await dispose('FA-A', { disposalDate: '2026-12-31', proceeds: 10, proceedsAccountId: acc.gainLoss })).status).toBe(400);
    expect((await dispose(randomUUID(), { disposalDate: '2026-12-31' })).status).toBe(404);
  });

  it('sells an asset at a gain, once', async () => {
    const before = await reconcile('2026-12-31');
    expect(before.cost).toMatchObject({ register: '4800.0000', ledgerBalance: '4800.0000', unexplained: '0.0000' });
    expect(before.accumulated).toMatchObject({ register: '266.6700', ledgerBalance: '266.6700', unexplained: '0.0000' });

    const sold = await dispose('FA-A', { disposalDate: '2026-12-31', proceeds: 3500, proceedsAccountId: acc.receivable });
    expect(sold.status).toBe(201);
    expect(sold.body).toMatchObject({
      status: 'DISPOSED', disposal_date: '2026-12-31', disposal_proceeds: '3500.0000', disposal_gain_loss: '100.0000',
      disposal_accumulated_depreciation: '200.0000', current_book_value: '0.0000',
    });
    expect(await journalLines(sold.body.disposal_journal_id)).toEqual([
      { code: '1590', debit: '200.0000', credit: '0.0000', source: 'ASSET_DISPOSAL' },
      { code: '1150', debit: '3500.0000', credit: '0.0000', source: 'ASSET_DISPOSAL' },
      { code: '1500', debit: '0.0000', credit: '3600.0000', source: 'ASSET_DISPOSAL' },
      { code: '7100', debit: '0.0000', credit: '100.0000', source: 'ASSET_DISPOSAL' },
    ]);
    const again = await dispose('FA-A', { disposalDate: '2026-12-31', proceeds: 3500, proceedsAccountId: acc.receivable });
    expect(again.status).toBe(200);
    expect(again.body.disposal_journal_id).toBe(sold.body.disposal_journal_id);
    expect((await dispose('FA-A', { disposalDate: '2026-12-31', proceeds: 3000, proceedsAccountId: acc.receivable })).status).toBe(409);

    // The asset card: category, every month's depreciation and the disposal.
    const card = await call(app, 'GET', `/entities/${T.entityId}/assets/${assets['FA-A']}`, { token: accountantToken });
    expect(card.status, JSON.stringify(card.body)).toBe(200);
    expect(card.body).toMatchObject({
      number: 'FA-A', status: 'DISPOSED', acquisitionDate: '2026-11-01', cost: '3600.0000', bookValue: '0.0000',
      category: { code: 'EQ', method: 'STRAIGHT_LINE', usefulLifeMonths: 36 },
      disposal: { date: '2026-12-31', proceeds: '3500.0000', gainLoss: '100.0000', journalNumber: expect.any(String) },
      createdByName: expect.any(String),
    });
    expect(card.body.depreciation.map((d: { periodEnd: string; amount: string; opening: string; closing: string }) => [d.periodEnd, d.amount, d.opening, d.closing])).toEqual([
      ['2026-11-30', '100.0000', '3600.0000', '3500.0000'],
      ['2026-12-31', '100.0000', '3500.0000', '3400.0000'],
    ]);
    expect((await call(app, 'GET', `/entities/${T.entityId}/assets/${randomUUID()}`, { token })).body.code).toBe('asset_not_found');
  });

  it('writes an asset off at a loss, leaving nothing to depreciate', async () => {
    const off = await dispose('FA-B', { disposalDate: '2026-12-31' });
    expect(off.status).toBe(201);
    expect(off.body).toMatchObject({ disposal_gain_loss: '-1133.3300', disposal_accumulated_depreciation: '66.6700' });
    expect(await journalLines(off.body.disposal_journal_id)).toEqual([
      { code: '1590', debit: '66.6700', credit: '0.0000', source: 'ASSET_DISPOSAL' },
      { code: '1500', debit: '0.0000', credit: '1200.0000', source: 'ASSET_DISPOSAL' },
      { code: '7100', debit: '1133.3300', credit: '0.0000', source: 'ASSET_DISPOSAL' },
    ]);
    // A depreciation run takes ACTIVE assets only.
    const left = await data.owner.query("SELECT count(*)::int AS n FROM fixed_asset WHERE legal_entity_id = $1 AND status = 'ACTIVE'", [T.entityId]);
    expect(left.rows[0].n).toBe(0);
  });

  it('takes disposed assets out of the register from their disposal date', async () => {
    const before = await reconcile('2026-12-30');
    expect(before.assetCount).toBe(2);
    expect(before.cost).toMatchObject({ register: '4800.0000', ledgerBalance: '4800.0000', unexplained: '0.0000' });
    const after = await reconcile('2026-12-31');
    expect(after.assetCount).toBe(0);
    expect(after.cost).toMatchObject({ register: '0.0000', ledgerBalance: '0.0000', otherEntriesTotal: '0.0000', unexplained: '0.0000' });
    expect(after.accumulated).toMatchObject({ register: '0.0000', ledgerBalance: '0.0000', otherEntriesTotal: '0.0000', unexplained: '0.0000' });
    const list = await call(app, 'GET', `/entities/${T.entityId}/assets`, { token });
    expect(list.body.assets).toEqual(expect.arrayContaining([
      expect.objectContaining({ asset_number: 'FA-A', status: 'DISPOSED', disposal_date: '2026-12-31', disposal_gain_loss: '100.0000' }),
    ]));
  });

  it('matches assets bought and sold through the bank to lines of its statement', async () => {
    const path = (rest: string) => `/entities/${T.entityId}/${rest}`;
    const currency = (await data.owner.query('SELECT TRIM(base_currency) AS code FROM legal_entity WHERE id = $1', [T.entityId])).rows[0].code;
    const bought = await call(app, 'POST', path('assets'), { token, body: {
      categoryId, assetNumber: 'FA-C', name: 'Van', acquisitionDate: '2026-12-31', inServiceDate: '2026-12-31', acquisitionCost: 900, creditAccountId: acc.bank, idempotencyKey: randomUUID() } });
    expect(bought.status, JSON.stringify(bought.body)).toBe(201);
    assets['FA-C'] = bought.body.id;
    const sold = await dispose('FA-C', { disposalDate: '2026-12-31', proceeds: 950, proceedsAccountId: acc.bank });
    expect(sold.status, JSON.stringify(sold.body)).toBe(201);

    const bank = (await call(app, 'POST', path('cash-accounts'), { token, body: { code: 'FA-BANK', name: 'Bank', accountType: 'BANK', currency, glAccountId: acc.bank } })).body.id;
    const made = await call(app, 'POST', path('bank-statements'), { token, body: {
      cashAccountId: bank, statementDate: '2026-12-31', openingBalance: 0, closingBalance: -4750, idempotencyKey: randomUUID(),
      lines: [-3600, -1200, -900, 950].map((amount) => ({ date: '2026-12-31', amount })) } });
    expect(made.status, JSON.stringify(made.body)).toBe(201);
    const read = async () => (await call(app, 'GET', path(`bank-statements/${made.body.id}`), { token })).body;
    const open = await read();
    const entry = (kind: string, number: string, amount: string) => expect.objectContaining({ kind, number, amount });
    expect(open.unmatchedBook).toHaveLength(4);
    expect(open.unmatchedBook).toEqual(expect.arrayContaining([
      entry('asset_out', 'FA-A', '-3600.0000'), entry('asset_out', 'FA-B', '-1200.0000'), entry('asset_out', 'FA-C', '-900.0000'), entry('asset_in', 'FA-C', '950.0000'),
    ]));
    for (const line of open.lines) {
      const book = open.unmatchedBook.find((m: { amount: string }) => m.amount === line.amount);
      expect((await call(app, 'POST', path(`bank-statement-lines/${line.id}/match`), { token, body: { kind: book.kind, id: book.id } })).status).toBe(200);
    }
    expect(await read()).toMatchObject({ unmatchedBook: [], reconciliation: { difference: '0.0000', reconciled: true } });
  });
});
