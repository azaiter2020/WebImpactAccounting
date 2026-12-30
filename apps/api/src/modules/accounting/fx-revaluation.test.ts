import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { TestData, call, integrationEnabled, login, startApp, type TestTenant } from '../../test/fixtures.js';
import { SYSTEM_ACTOR_ID } from '../assets-tax-payroll-projects/depreciation.js';
import { revaluationJournal, revalue, runScheduledFxRevaluation } from './fx-revaluation.js';

describe('revalue', () => {
  it('values each balance at the closing rate and books the difference to the carrying amount', () => {
    const { lines, missingRates } = revalue([
      { accountId: 'bank', currency: 'EUR', balanceTxn: '1000', carryingFunc: '1100' },
      { accountId: 'payable', currency: 'LBP', balanceTxn: '-8950000', carryingFunc: '-100' },
      { accountId: 'other', currency: 'GBP', balanceTxn: '10', carryingFunc: '12' },
    ], [{ id: 'r-eur', currency: 'EUR', rate: '1.15' }, { id: 'r-lbp', currency: 'LBP', rate: '0.00001111' }], 2);
    expect(missingRates).toEqual(['GBP']);
    expect(lines.map((l) => [l.accountId, l.revaluedFunc, l.difference])).toEqual([
      ['bank', '1150.0000', '50.0000'],
      ['payable', '-99.4300', '0.5700'], // 8,950,000 x 0.00001111 = 99.4345, rounded to cents
    ]);
    expect(lines[0]).toMatchObject({ exchangeRateId: 'r-eur', rate: '1.15000000', balanceTxn: '1000.000000' });
  });

  it('divides by a rate recorded the other way round, without rounding it first', () => {
    const { lines, missingRates } = revalue([
      { accountId: 'customers', currency: 'LBP', balanceTxn: '49672500', carryingFunc: '554.84' },
      { accountId: 'other', currency: 'XXX', balanceTxn: '10', carryingFunc: '12' },
    ], [{ id: 'usd-lbp', currency: 'LBP', rate: '89500', inverse: true }, { id: 'huge', currency: 'XXX', rate: '99999999999', inverse: true }], 2);
    expect(lines).toEqual([expect.objectContaining({ exchangeRateId: 'usd-lbp', rate: '0.0000111731843575', revaluedFunc: '555.0000', difference: '0.1600' })]);
    expect(missingRates).toEqual(['XXX']);
  });

  it('drafts the journal against the gain and loss accounts, netted when they are one account', () => {
    const lines = revalue([
      { accountId: 'bank', currency: 'EUR', balanceTxn: '1000', carryingFunc: '1100' },
      { accountId: 'loan', currency: 'EUR', balanceTxn: '-500', carryingFunc: '-550' },
      { accountId: 'cash', currency: 'EUR', balanceTxn: '10', carryingFunc: '11.50' },
    ], [{ id: 'r', currency: 'EUR', rate: '1.15' }], 2).lines;
    // bank +50 (gain), loan -575 vs -550: -25 (loss), cash 11.50 vs 11.50: unchanged.
    const split = revaluationJournal(lines, 'gain', 'loss', 'USD');
    expect(split.totalGain).toBe('50.0000');
    expect(split.totalLoss).toBe('25.0000');
    expect(split.lines.map((l) => [l.accountId, l.currency, l.debit, l.credit])).toEqual([
      ['bank', 'EUR', '50.0000', '0'],
      ['loan', 'EUR', '0', '25.0000'],
      ['gain', 'USD', '0', '50.0000'],
      ['loss', 'USD', '25.0000', '0'],
    ]);
    const net = revaluationJournal(lines, 'fx', 'fx', 'USD');
    expect(net.lines.at(-1)).toMatchObject({ accountId: 'fx', debit: '0', credit: '25.0000' });
    expect(revaluationJournal(lines.filter((l) => l.accountId === 'cash'), 'g', 'l', 'USD').lines).toEqual([]);
  });
});

describe.skipIf(!integrationEnabled)('FX revaluation', () => {
  let app: FastifyInstance;
  let data: TestData;
  let T: TestTenant;
  let november: string;
  let director: { id: string; token: string };
  let clerkToken: string;
  let controller: string;
  const accounts: Record<string, string> = {};
  const source = `TEST-${randomUUID().slice(0, 8)}`;
  const rateIds: string[] = [];

  const policyBody = () => ({
    rateType: 'CLOSING', rateSource: source, officialRatesOnly: false,
    unrealizedGainAccountId: accounts['7100'], unrealizedLossAccountId: accounts['7200'],
    accountIds: [accounts['1100'], accounts['2100']], approvalReference: 'FX policy memo 2026-07 (signed by FX expert)',
  });
  const run = (periodId: string, token = director.token, extra: object = {}) =>
    call(app, 'POST', `/entities/${T.entityId}/fx-revaluation-runs`, { token, body: { periodId, ...extra } });
  const rate = async (currency: string, value: string, at: string, type = 'CLOSING') => {
    rateIds.push((await data.owner.query(
      `INSERT INTO exchange_rate (from_currency, to_currency, rate_type, rate, effective_at, source) VALUES ($1, 'USD', $2, $3, $4, $5) RETURNING id`,
      [currency, type, value, at, source]
    )).rows[0].id);
  };
  async function posted(date: string, periodId: string, lines: Array<[string, string, number, number, number, number]>) {
    const number = `FX-${randomUUID().slice(0, 8)}`;
    const id = (await data.owner.query(
      `INSERT INTO journal_header (tenant_id, legal_entity_id, journal_number, source, accounting_date, document_date, period_id,
         transaction_currency, exchange_rate, functional_currency, idempotency_key, created_by, status, posted_at)
       VALUES ($1, $2, $3, 'MANUAL', $4, $4, $5, 'USD', 1, 'USD', $3, $6, 'POSTED', NOW()) RETURNING id`,
      [T.tenantId, T.entityId, number, date, periodId, randomUUID()]
    )).rows[0].id;
    let n = 0;
    await data.transaction(async (db) => {
      for (const [code, currency, debitTxn, creditTxn, debitFunc, creditFunc] of lines) {
        await db.query(
        `INSERT INTO journal_line (journal_id, line_number, account_id, debit_txn, credit_txn, debit_func, credit_func, currency, exchange_rate)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 1)`,
        [id, ++n, accounts[code], debitTxn, creditTxn, debitFunc, creditFunc, currency]
        );
      }
    });
  }
  /** Submits (as the director), approves and posts (as the controller) through the legal status steps. */
  async function post(journalId: string) {
    const approver = controller;
    await data.owner.query(`UPDATE journal_header SET status = 'SUBMITTED', submitted_by = $2, submitted_at = now() WHERE id = $1`, [journalId, director.id]);
    await data.owner.query(`UPDATE journal_header SET status = 'APPROVED', approved_by = $2, approved_at = now() WHERE id = $1`, [journalId, approver]);
    await data.owner.query(`UPDATE journal_header SET status = 'POSTED', posted_by = $2, posted_at = now() WHERE id = $1`, [journalId, approver]);
  }

  beforeAll(async () => {
    app = await startApp();
    data = new TestData();
    T = await data.tenant('fxreval');
    const d = await data.user('fx-director', { tenant: T, role: 'finance_director' });
    director = { id: d.id, token: (await login(app, d.email)).accessToken };
    controller = (await data.user('fx-controller', { tenant: T, role: 'chief_accountant' })).id;
    clerkToken = (await login(app, (await data.user('fx-clerk', { tenant: T, role: 'ap_clerk' })).email)).accessToken;

    const coa = (await data.owner.query(`INSERT INTO chart_of_accounts (legal_entity_id, name) VALUES ($1, 'FX test') RETURNING id`, [T.entityId])).rows[0].id;
    for (const [code, type, normal] of [
      ['1100', 'ASSET', 'DEBIT'], ['1200', 'ASSET', 'DEBIT'], ['2100', 'LIABILITY', 'CREDIT'], ['3000', 'EQUITY', 'CREDIT'],
      ['6000', 'EXPENSE', 'DEBIT'], ['7100', 'REVENUE', 'CREDIT'], ['7200', 'EXPENSE', 'DEBIT'],
    ]) {
      accounts[code!] = (await data.owner.query(
        `INSERT INTO account (chart_of_accounts_id, code, name_en, name_ar, account_type, normal_balance, active_from)
         VALUES ($1, $2, $2, $2, $3, $4, '2026-01-01') RETURNING id`,
        [coa, code, type, normal]
      )).rows[0].id;
    }
    const calendar = (await data.owner.query('SELECT fiscal_calendar_id FROM period WHERE id = $1', [T.periodId])).rows[0].fiscal_calendar_id;
    november = (await data.owner.query(
      `INSERT INTO period (fiscal_calendar_id, period_number, start_date, end_date, state) VALUES ($1, 11, '2026-11-01', '2026-11-30', 'OPEN') RETURNING id`,
      [calendar]
    )).rows[0].id;

    // November: EUR 1,000 into the bank at 1.10 (USD 1,100).
    await posted('2026-11-15', november, [['1100', 'EUR', 1000, 0, 1100, 0], ['3000', 'USD', 0, 1100, 0, 1100]]);
    // December: an LBP 8,950,000 payable at 89,500 (USD 100); and EUR goods not revalued (inventory).
    await posted('2026-12-10', T.periodId, [['6000', 'USD', 100, 0, 100, 0], ['2100', 'LBP', 0, 8950000, 0, 100]]);
    await posted('2026-12-11', T.periodId, [['1200', 'EUR', 100, 0, 110, 0], ['3000', 'USD', 0, 110, 0, 110]]);

    await rate('EUR', '1.12', '2026-11-30T16:00:00Z');
    await rate('EUR', '1.15', '2026-12-31T16:00:00Z');
    await rate('EUR', '1.40', '2026-12-31T16:00:00Z', 'SPOT'); // another rate type: ignored
    await rate('EUR', '1.50', '2027-01-01T08:00:00Z');         // after the period: ignored
  });

  afterAll(async () => {
    await app?.close();
    await data?.cleanup();
    // Rates are global: remove ours (the runs referencing them went with the tenant).
    const { Client } = await import('pg');
    const owner = new Client({ connectionString: process.env['DATABASE_URL'] });
    await owner.connect();
    await owner.query('DELETE FROM exchange_rate WHERE id = ANY($1::uuid[])', [rateIds]);
    await owner.end();
  });

  it('does nothing without an approved policy', async () => {
    const res = await run(T.periodId);
    expect(res.status).toBe(409);
    expect(res.body.error).toMatch(/no FX revaluation policy/);
    expect(await runScheduledFxRevaluation(app, { today: '2026-12-05', tenantId: T.tenantId, actorId: SYSTEM_ACTOR_ID })).toEqual([]);
    expect((await call(app, 'GET', `/entities/${T.entityId}/fx-revaluation-policy`, { token: director.token })).status).toBe(404);
  });

  it('records the policy with its sign-off, and checks the accounts', async () => {
    const put = (body: object, token = director.token) => call(app, 'PUT', `/entities/${T.entityId}/fx-revaluation-policy`, { token, body });
    expect((await put({ ...policyBody(), approvalReference: '' })).status).toBe(400);
    expect((await put({ ...policyBody(), accountIds: [accounts['6000']] })).body.error).toMatch(/Only asset and liability accounts.*6000/);
    expect((await put({ ...policyBody(), accountIds: [randomUUID()] })).body.error).toMatch(/Not an account of this entity/);
    expect((await put({ ...policyBody(), unrealizedGainAccountId: accounts['1100'] })).body.error).toMatch(/cannot also be revalued/);
    expect((await put(policyBody(), clerkToken)).status).toBe(403);

    const res = await put(policyBody());
    expect(res.status).toBe(200);
    // The revalued accounts come back in account-code order.
    expect(res.body).toMatchObject({ ...policyBody(), accountIds: [accounts['1100'], accounts['2100']], updatedBy: director.id });
  });

  it('drafts the oldest ended period each night, as the system', async () => {
    const results = await runScheduledFxRevaluation(app, { today: '2026-12-05', tenantId: T.tenantId, actorId: SYSTEM_ACTOR_ID });
    expect(results).toEqual([expect.objectContaining({ entityId: T.entityId, periodId: november, outcome: 'created' })]);

    const runs = (await call(app, 'GET', `/entities/${T.entityId}/fx-revaluation-runs`, { token: director.token })).body.runs;
    expect(runs).toHaveLength(1);
    expect(runs[0]).toMatchObject({
      periodId: november, revaluationDate: '2026-11-30', journalStatus: 'DRAFT', rateType: 'CLOSING', rateSource: source,
      totalGain: '20.0000', totalLoss: '0.0000', createdBy: SYSTEM_ACTOR_ID,
      approvalReference: 'FX policy memo 2026-07 (signed by FX expert)',
    });
    // Only the revalued account: not the EUR inventory, which is posted in December anyway.
    expect(runs[0].lines).toEqual([expect.objectContaining({
      accountId: accounts['1100'], currency: 'EUR', balanceTxn: '1000.000000', carryingFunc: '1100.0000', rate: '1.12000000',
      revaluedFunc: '1120.0000', difference: '20.0000',
    })]);
    // A second night does not draft it again.
    expect(await runScheduledFxRevaluation(app, { today: '2026-12-06', tenantId: T.tenantId, actorId: SYSTEM_ACTOR_ID })).toEqual([]);
  });

  it('waits for the pending journal before revaluing again', async () => {
    const res = await run(T.periodId);
    expect(res.status).toBe(409);
    expect(res.body.error).toMatch(/^Revaluation journal FXR-2026-11-.* is not posted or cancelled yet/);
  });

  it('names the currencies without a rate under the policy', async () => {
    const novemberRun = (await call(app, 'GET', `/entities/${T.entityId}/fx-revaluation-runs?periodId=${november}`, { token: director.token })).body.runs[0];
    await post(novemberRun.journalId);

    const res = await run(T.periodId);
    expect(res.status).toBe(422);
    expect(res.body).toEqual({
      error: `No CLOSING (source ${source}) rate to USD on or before 2026-12-31 for LBP`, missingRates: ['LBP'],
      code: 'fx_rates_missing',
      details: { rateType: `CLOSING (source ${source})`, currency: 'USD', day: '2026-12-31', currencies: 'LBP' },
    });
  });

  it('books only what changed since the last revaluation, with the rate used on each line', async () => {
    // Dollars to pounds, as Lebanese rates are published, and newer than the one the other way round.
    await rate('LBP', '0.00001220', '2026-12-01T16:00:00Z');
    rateIds.push((await data.owner.query(
      `INSERT INTO exchange_rate (from_currency, to_currency, rate_type, rate, effective_at, source) VALUES ('USD', 'LBP', 'CLOSING', 90009, '2026-12-31T16:00:00Z', $1) RETURNING id`,
      [source]
    )).rows[0].id);
    // Asked for three times at the same moment: one drafts it, the others find it pending.
    const all = await Promise.all([1, 2, 3].map((n) => run(T.periodId, director.token, { idempotencyKey: `december-${n}` })));
    expect(all.map((a) => a.status).sort()).toEqual([201, 409, 409]);
    const won = all.findIndex((a) => a.status === 201);
    const [res, key] = [all[won]!, `december-${won + 1}`];
    const { run: december } = res.body;
    expect(december).toMatchObject({ revaluationDate: '2026-12-31', journalStatus: 'DRAFT', totalGain: '30.5700', totalLoss: '0.0000' });
    expect(december.lines.map((l: { currency: string; carryingFunc: string; revaluedFunc: string; difference: string }) => [l.currency, l.carryingFunc, l.revaluedFunc, l.difference])).toEqual([
      ['EUR', '1120.0000', '1150.0000', '30.0000'], // November's 20 is already in the carrying amount
      ['LBP', '-100.0000', '-99.4300', '0.5700'],
    ]);

    const journal = (await data.owner.query(
      `SELECT j.source, j.status, j.accounting_date::text, j.period_id, j.created_by,
         (SELECT json_agg(json_build_object('account', l.account_id, 'currency', l.currency, 'dt', l.debit_txn, 'ct', l.credit_txn,
            'd', l.debit_func, 'c', l.credit_func, 'ref', l.source_line_reference) ORDER BY l.line_number)
          FROM journal_line l WHERE l.journal_id = j.id) AS lines
       FROM journal_header j WHERE j.id = $1`,
      [december.journalId]
    )).rows[0];
    expect(journal).toMatchObject({ source: 'FX_REVALUATION', status: 'DRAFT', accounting_date: '2026-12-31', period_id: T.periodId, created_by: director.id });
    expect(journal.lines).toEqual([
      { account: accounts['1100'], currency: 'EUR', dt: 0, ct: 0, d: 30, c: 0, ref: `exchange_rate:${december.lines[0].exchangeRateId}` },
      { account: accounts['2100'], currency: 'LBP', dt: 0, ct: 0, d: 0.57, c: 0, ref: `exchange_rate:${december.lines[1].exchangeRateId}` },
      { account: accounts['7100'], currency: 'USD', dt: 0, ct: 30.57, d: 0, c: 30.57, ref: null },
    ]);

    // The same key gives the same run back.
    const again = await run(T.periodId, director.token, { idempotencyKey: key });
    expect(again.status).toBe(200);
    expect(again.body.run.id).toBe(december.id);
    const single = (await call(app, 'GET', `/entities/${T.entityId}/fx-revaluation-runs/${december.id}`, { token: director.token })).body;
    expect(single.id).toBe(december.id);
    // The printable working paper names who ran it and the journal drafted.
    const journalNumber = (await data.owner.query('SELECT journal_number FROM journal_header WHERE id = $1', [december.journalId])).rows[0].journal_number;
    expect(single).toMatchObject({ journalNumber, createdByName: expect.any(String) });

    // Once posted, a new run finds nothing left to book.
    await post(december.journalId);
    const nothing = await run(T.periodId);
    expect(nothing.status).toBe(200);
    expect(nothing.body).toEqual({ run: null, message: 'The balances are already carried at the closing rates: nothing to revalue' });
  });

  it('refuses closed periods and users without the permission', async () => {
    expect((await run(T.periodId, clerkToken)).status).toBe(403);
    await data.owner.query(`UPDATE period SET state = 'CLOSED' WHERE id = $1`, [november]);
    expect((await run(november)).body.error).toMatch(/is CLOSED: revaluation journals cannot be posted to it/);
    expect((await run(randomUUID())).status).toBe(404);
  });
});
