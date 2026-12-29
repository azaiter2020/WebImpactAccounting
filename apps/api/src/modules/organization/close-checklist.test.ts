import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { TestData, call, integrationEnabled, login, startApp, type TestTenant } from '../../test/fixtures.js';
import { CHECKLIST_STEPS, MANUAL_STEP_CODES, buildChecklist, type SignOff } from './close-checklist.js';

describe('buildChecklist', () => {
  const period = { id: 'p1', state: 'OPEN' };
  const noAssets = { hasRun: false, runAt: null, assetsInService: 0 };
  const signOff = (step_code: string, status: 'DONE' | 'NOT_APPLICABLE', note: string | null = null): SignOff =>
    ({ step_code, status, note, completed_by: 'u1', completed_by_email: 'a@b.c', completed_by_name: 'Ana Admin', completed_at: '2026-12-08T10:00:00Z' });

  it('lists the nine steps of the spec in order, manual ones pending until signed off', () => {
    const list = buildChecklist(period, [], noAssets);
    expect(list.steps.map((s) => [s.number, s.code, s.kind])).toEqual(CHECKLIST_STEPS.map((s, i) => [i + 1, s.code, s.kind]));
    expect(list).toMatchObject({ periodId: 'p1', periodState: 'OPEN', editable: true, complete: false, remaining: 8 });
  });

  it('records who signed a step off, when and why', () => {
    const list = buildChecklist(period, [signOff('BANK_RECONCILIATION', 'DONE', 'All 3 accounts'), signOff('FX_REVALUATION', 'NOT_APPLICABLE', 'USD only')], noAssets);
    expect(list.steps[1]).toMatchObject({
      status: 'DONE', note: 'All 3 accounts', completedBy: { id: 'u1', email: 'a@b.c', name: 'Ana Admin' }, completedAt: '2026-12-08T10:00:00.000Z',
    });
    expect(list.steps[4]).toMatchObject({ status: 'NOT_APPLICABLE', note: 'USD only' });
    expect(list.remaining).toBe(6);
  });

  it('checks depreciation itself', () => {
    const step = (facts: Parameters<typeof buildChecklist>[2]) => buildChecklist(period, [], facts).steps[3]!;
    expect(step(noAssets)).toMatchObject({ status: 'NOT_APPLICABLE', note: 'No active asset is in service by the end of the period.' });
    expect(step({ hasRun: false, runAt: null, assetsInService: 4 }))
      .toMatchObject({ status: 'PENDING', note: '4 active asset(s) in service; no depreciation run for this period yet.' });
    expect(step({ hasRun: true, runAt: '2026-12-01T02:00:00.000Z', assetsInService: 4 }))
      .toMatchObject({ status: 'DONE', completedAt: '2026-12-01T02:00:00.000Z', completedBy: null });
  });

  it('is complete when nothing is pending, and editable only while the period takes postings', () => {
    const all = MANUAL_STEP_CODES.map((code) => signOff(code, 'DONE'));
    expect(buildChecklist(period, all, noAssets)).toMatchObject({ complete: true, remaining: 0 });
    expect(buildChecklist(period, all, { hasRun: false, runAt: null, assetsInService: 1 })).toMatchObject({ complete: false, remaining: 1 });
    expect(buildChecklist({ id: 'p1', state: 'SOFT_CLOSE' }, [], noAssets).editable).toBe(true);
    expect(buildChecklist({ id: 'p1', state: 'CLOSED' }, [], noAssets).editable).toBe(false);
  });
});

describe.skipIf(!integrationEnabled)('period close checklist', () => {
  let app: FastifyInstance;
  let data: TestData;
  let T: TestTenant;
  let U: TestTenant;
  let admin: string;
  let adminEmail: string;
  let clerk: string;
  let outsider: string;
  let author: string;
  let director: string;
  let controller: string;

  const checklist = (token = admin) => call(app, 'GET', `/periods/${T.periodId}/checklist`, { token });
  const sign = (step: string, body: object, token = admin) => call(app, 'PUT', `/periods/${T.periodId}/checklist/${step}`, { token, body });

  beforeAll(async () => {
    app = await startApp();
    data = new TestData();
    T = await data.tenant('checklist');
    U = await data.tenant('checklist-other');
    const user = await data.user('checklist-admin', { tenant: T, role: 'tenant_admin' });
    author = user.id;
    adminEmail = user.email;
    admin = (await login(app, user.email)).accessToken;
    clerk = (await login(app, (await data.user('checklist-clerk', { tenant: T, role: 'ap_clerk' })).email)).accessToken;
    outsider = (await login(app, (await data.user('checklist-outsider', { tenant: U, role: 'tenant_admin' })).email)).accessToken;
    director = (await login(app, (await data.user('checklist-director', { tenant: T, role: 'finance_director' })).email)).accessToken;
    controller = (await login(app, (await data.user('checklist-controller', { tenant: T, role: 'chief_accountant' })).email)).accessToken;
  });

  afterAll(async () => {
    await app?.close();
    await data?.cleanup();
  });

  it('starts with every manual step pending', async () => {
    const res = await checklist();
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ periodId: T.periodId, periodState: 'OPEN', editable: true, complete: false, remaining: 8 });
    expect(res.body.steps).toHaveLength(9);
    expect(res.body.steps[3]).toMatchObject({ code: 'DEPRECIATION', kind: 'AUTOMATIC', status: 'NOT_APPLICABLE' , depreciation: { hasRun: false, runAt: null, assetsInService: 0 } });
  });

  it('signs steps off, needs a reason for not applicable, and takes sign-offs back', async () => {
    const done = await sign('BANK_RECONCILIATION', { status: 'DONE', note: 'Both accounts agree to statements' });
    expect(done.status).toBe(200);
    expect(done.body.steps[1]).toMatchObject({
      status: 'DONE', note: 'Both accounts agree to statements', completedBy: { id: author, email: adminEmail, name: expect.any(String) },
    });
    expect(done.body.remaining).toBe(7);

    const noReason = await sign('FX_REVALUATION', { status: 'NOT_APPLICABLE', note: '  ' });
    expect(noReason.status).toBe(400);
    expect(noReason.body.issues[0].message).toBe('Say why the step does not apply');
    expect((await sign('FX_REVALUATION', { status: 'NOT_APPLICABLE', note: 'Single currency' })).body.remaining).toBe(6);

    expect((await sign('BANK_RECONCILIATION', { status: 'PENDING' })).body.steps[1]).toMatchObject({ status: 'PENDING', completedBy: null });
    expect((await sign('DEPRECIATION', { status: 'DONE' })).status).toBe(400); // the system checks it
    expect((await sign('NO_SUCH_STEP', { status: 'DONE' })).status).toBe(400);
  });

  it('signs bank reconciliation off only when every bank account has a reconciled statement in the period', async () => {
    const coa = (await data.owner.query(`INSERT INTO chart_of_accounts (legal_entity_id, name) VALUES ($1, 'CL') RETURNING id`, [T.entityId])).rows[0].id;
    const gl = (await data.owner.query(
      `INSERT INTO account (chart_of_accounts_id, code, name_en, name_ar, account_type, normal_balance, active_from)
       VALUES ($1, '1120', 'Bank', 'Bank', 'ASSET', 'DEBIT', '2026-01-01') RETURNING id`, [coa])).rows[0].id;
    const bank = (await data.owner.query(
      `INSERT INTO cash_account (tenant_id, legal_entity_id, code, name, account_type, currency, gl_account_id)
       VALUES ($1, $2, 'CLB', 'Checklist bank', 'BANK', 'USD', $3) RETURNING id`, [T.tenantId, T.entityId, gl])).rows[0].id;
    // A till is not a bank account: it is not asked for.
    await data.owner.query(
      `INSERT INTO cash_account (tenant_id, legal_entity_id, code, name, account_type, currency, gl_account_id)
       VALUES ($1, $2, 'CLT', 'Till', 'CASH', 'USD', $3)`, [T.tenantId, T.entityId, gl]);
    const statement = (date: string, closing: number) => data.owner.query(
      `INSERT INTO bank_statement (tenant_id, legal_entity_id, cash_account_id, statement_date, opening_balance, closing_balance, import_format)
       VALUES ($1, $2, $3, $4, 0, $5, 'MANUAL') RETURNING id`, [T.tenantId, T.entityId, bank, date, closing]);
    const step = async () => (await checklist()).body.steps[1];

    // No statement in the period yet.
    expect((await step()).bankAccounts).toEqual([
      { accountId: bank, code: 'CLB', name: 'Checklist bank', statementId: null, statementDate: null, unmatchedLines: 0, difference: null, reconciled: false, files: 0 },
    ]);
    const refused = await sign('BANK_RECONCILIATION', { status: 'DONE' });
    expect(refused.status).toBe(409);
    expect(refused.body).toMatchObject({ code: 'bank_not_reconciled', details: { accounts: 'CLB' } });
    // November's statement is not this period's.
    await statement('2026-11-30', 0);
    expect((await sign('BANK_RECONCILIATION', { status: 'DONE' })).status).toBe(409);

    // A December statement that agrees with the (empty) ledger.
    const agrees = (await statement('2026-12-31', 0)).rows[0].id;
    expect((await step()).bankAccounts[0]).toMatchObject({ statementId: agrees, statementDate: '2026-12-31', difference: '0.0000', reconciled: true, files: 0 });
    // The bank's own copy attached to the statement is counted.
    await data.owner.query(
      `INSERT INTO attachment (tenant_id, legal_entity_id, owner_type, owner_id, file_name, file_size, mime_type, storage_key, checksum, uploaded_by)
       VALUES ($1, $2, 'bank_statement', $3, 'dec.pdf', 10, 'application/pdf', $4, repeat('a', 64), $5)`,
      [T.tenantId, T.entityId, agrees, `${T.tenantId}/close/dec.pdf`, author]);
    expect((await step()).bankAccounts[0]).toMatchObject({ files: 1 });
    await data.owner.query(`DELETE FROM attachment WHERE owner_type = 'bank_statement' AND owner_id = $1`, [agrees]);
    expect((await sign('BANK_RECONCILIATION', { status: 'DONE' })).body.steps[1]).toMatchObject({ status: 'DONE' });
    expect((await sign('BANK_RECONCILIATION', { status: 'PENDING' })).status).toBe(200);

    // The latest statement of the period counts: one the ledger does not explain is refused again.
    await data.owner.query(`UPDATE bank_statement SET closing_balance = 50 WHERE id = $1`, [agrees]);
    expect((await step()).bankAccounts[0]).toMatchObject({ difference: '-50.0000', reconciled: false });
    expect((await sign('BANK_RECONCILIATION', { status: 'DONE' })).status).toBe(409);
    // Not applicable stays open, with the reason.
    expect((await sign('BANK_RECONCILIATION', { status: 'NOT_APPLICABLE', note: 'Account opened this month, first statement in January' })).status).toBe(200);

    await sign('BANK_RECONCILIATION', { status: 'PENDING' });
    await data.owner.query('DELETE FROM bank_statement WHERE cash_account_id = $1', [bank]);
    await data.owner.query('UPDATE cash_account SET is_active = false WHERE legal_entity_id = $1', [T.entityId]);
  });

  it('signs subledger reconciliation off only when every subledger agrees with its journals', async () => {
    const step = async () => (await checklist()).body.steps[0];
    expect((await step()).subledgers.map((x: { key: string }) => x.key)).toEqual(['ar', 'ap', 'inventory', 'grni', 'asset_cost', 'asset_depreciation', 'payroll']);
    expect((await step()).subledgers.every((x: { agrees: boolean }) => x.agrees)).toBe(true);

    // A journal that says it is a customer invoice, on the customers' control account, with no invoice behind it.
    const coa = (await data.owner.query(`INSERT INTO chart_of_accounts (legal_entity_id, name) VALUES ($1, 'SL') RETURNING id`, [T.entityId])).rows[0].id;
    const [receivable, sales] = await Promise.all([['1200', 'ASSET', 'DEBIT'], ['4000', 'REVENUE', 'CREDIT']].map(async ([code, type, normal]) => (await data.owner.query(
      `INSERT INTO account (chart_of_accounts_id, code, name_en, name_ar, account_type, normal_balance, active_from)
       VALUES ($1, $2, $2, $2, $3, $4, '2026-01-01') RETURNING id`, [coa, code, type, normal])).rows[0].id));
    await data.owner.query(`INSERT INTO customer (tenant_id, legal_entity_id, code, name, account_id) VALUES ($1, $2, 'SL-C', 'Subledger shop', $3)`, [T.tenantId, T.entityId, receivable]);
    const journal = await data.journal(T, author, 'POSTED');
    await data.owner.query(`UPDATE journal_header SET source = 'AR_INVOICE', posted_at = now() WHERE id = $1`, [journal]);
    await data.owner.query(
      `INSERT INTO journal_line (journal_id, line_number, account_id, debit_func, credit_func, currency, exchange_rate)
       VALUES ($1, 1, $2, 100, 0, 'USD', 1), ($1, 2, $3, 0, 100, 'USD', 1)`, [journal, receivable, sales]);

    expect((await step()).subledgers[0]).toEqual({
      key: 'ar', subledger: '0.0000', ledger: '100.0000', difference: '100.0000', otherEntries: '0.0000', unexplained: '100.0000', agrees: false,
    });
    const refused = await sign('SUBLEDGER_RECONCILIATION', { status: 'DONE' });
    expect(refused.status).toBe(409);
    expect(refused.body).toMatchObject({ code: 'subledger_not_reconciled', details: { subledgers: 'ar' } });

    // Posted by hand instead, it is an entry the reviewer sees, and explains the difference.
    await data.owner.query(`UPDATE journal_header SET source = 'MANUAL' WHERE id = $1`, [journal]);
    expect((await step()).subledgers[0]).toMatchObject({ difference: '100.0000', otherEntries: '100.0000', unexplained: '0.0000', agrees: true });
    expect((await sign('SUBLEDGER_RECONCILIATION', { status: 'DONE' })).body.steps[0]).toMatchObject({ status: 'DONE' });
    expect((await sign('SUBLEDGER_RECONCILIATION', { status: 'PENDING' })).status).toBe(200);
  });

  it('signs FX revaluation off only when foreign balances are revalued and the journal posted', async () => {
    const step = async () => (await checklist()).body.steps[4];
    expect((await step())).toMatchObject({ code: 'FX_REVALUATION', fx: { hasPolicy: false, currencies: [], run: null, pending: false, settled: true } });

    // A euro balance on an account that is neither marked for revaluation nor a customer's, supplier's or bank account.
    const coa = (await data.owner.query(`INSERT INTO chart_of_accounts (legal_entity_id, name) VALUES ($1, 'FX') RETURNING id`, [T.entityId])).rows[0].id;
    const [euros, equity] = await Promise.all([['1130', 'ASSET', 'DEBIT', false], ['3000', 'EQUITY', 'CREDIT', false]].map(async ([code, type, normal, fx]) => (await data.owner.query(
      `INSERT INTO account (chart_of_accounts_id, code, name_en, name_ar, account_type, normal_balance, active_from, fx_revaluation)
       VALUES ($1, $2, $2, $2, $3, $4, '2026-01-01', $5) RETURNING id`, [coa, code, type, normal, fx])).rows[0].id));
    const posted = await data.journal(T, author, 'POSTED');
    await data.owner.query(`UPDATE journal_header SET posted_at = now() WHERE id = $1`, [posted]);
    await data.transaction(async (db) => {
      await db.query(
        `INSERT INTO journal_line (journal_id, line_number, account_id, debit_txn, debit_func, credit_func, currency, exchange_rate)
         VALUES ($1, 1, $2, 100, 110, 0, 'EUR', 1.1)`, [posted, euros]);
      await db.query(
        `INSERT INTO journal_line (journal_id, line_number, account_id, debit_func, credit_func, currency, exchange_rate)
         VALUES ($1, 2, $2, 0, 110, 'USD', 1)`, [posted, equity]);
    });
    expect((await step()).fx).toMatchObject({ hasPolicy: false, currencies: [], settled: true });
    // With no policy nothing is marked, but a bank account in euros still has to be revalued.
    const bank = (await data.owner.query(
      `INSERT INTO cash_account (tenant_id, legal_entity_id, code, name, account_type, currency, gl_account_id) VALUES ($1, $2, 'FX-EUR', 'Euro bank', 'BANK', 'EUR', $3) RETURNING id`,
      [T.tenantId, T.entityId, euros])).rows[0].id;
    expect((await step()).fx).toMatchObject({ hasPolicy: false, currencies: ['EUR'], run: null, settled: false });
    expect((await sign('FX_REVALUATION', { status: 'DONE' })).body.code).toBe('fx_not_revalued');
    // Once there is a policy, only the accounts it marks count.
    const policy = (await data.owner.query(
      `INSERT INTO fx_revaluation_policy (tenant_id, legal_entity_id, rate_type, unrealized_gain_account_id, unrealized_loss_account_id, approval_reference, updated_by)
       VALUES ($1, $2, 'CLOSING', $3, $3, 'Board 2026-01', $4) RETURNING legal_entity_id`, [T.tenantId, T.entityId, equity, author])).rows[0].legal_entity_id;
    expect((await step()).fx).toMatchObject({ hasPolicy: true, currencies: [], settled: true });
    await data.owner.query('DELETE FROM fx_revaluation_policy WHERE legal_entity_id = $1', [policy]);
    await data.owner.query('DELETE FROM cash_account WHERE id = $1', [bank]);
    await data.owner.query('UPDATE account SET fx_revaluation = true WHERE id = $1', [euros]);
    expect((await step()).fx).toMatchObject({ currencies: ['EUR'], run: null, settled: false });
    expect((await sign('FX_REVALUATION', { status: 'DONE' })).body).toMatchObject({ code: 'fx_not_revalued', details: { currencies: 'EUR' } });

    const run = async (journalStatus: string) => {
      const journal = await data.journal(T, author, journalStatus);
      const number = (await data.owner.query('SELECT journal_number FROM journal_header WHERE id = $1', [journal])).rows[0].journal_number;
      await data.owner.query(
        `INSERT INTO fx_revaluation_run (tenant_id, legal_entity_id, period_id, revaluation_date, journal_id, rate_type, official_rates_only,
           approval_reference, total_gain, idempotency_key, created_by)
         VALUES ($1, $2, $3, '2026-12-31', $4, 'CLOSING', false, 'Board 2026-01', 5, $5, $6)`,
        [T.tenantId, T.entityId, T.periodId, journal, randomUUID(), author]);
      return number as string;
    };
    // Run, but its journal not posted yet.
    const draft = await run('DRAFT');
    expect((await step()).fx).toMatchObject({ pending: true, settled: false, run: { journalNumber: draft, journalStatus: 'DRAFT', totalGain: '5.0000' } });
    expect((await sign('FX_REVALUATION', { status: 'DONE' })).body).toMatchObject({ code: 'fx_revaluation_unposted', details: { journal: draft } });

    // A later run, posted: done.
    await new Promise((r) => setTimeout(r, 20));
    const done = await run('POSTED');
    expect((await step()).fx).toMatchObject({ pending: false, settled: true, run: { journalNumber: done, journalStatus: 'POSTED' } });
    expect((await sign('FX_REVALUATION', { status: 'DONE' })).body.steps[4]).toMatchObject({ status: 'DONE' });
    // Back to how the earlier test left it.
    expect((await sign('FX_REVALUATION', { status: 'NOT_APPLICABLE', note: 'Single currency' })).status).toBe(200);
    await data.owner.query('DELETE FROM fx_revaluation_run WHERE legal_entity_id = $1', [T.entityId]);
    await data.owner.query(`UPDATE journal_header SET status = 'CANCELLED' WHERE journal_number = $1`, [draft]);
  });

  it('shows the trial balance reviewer the totals, unposted journals and unusual balances; signs off only a balanced ledger', async () => {
    const step = async () => (await checklist()).body.steps[7];
    // The earlier tests left a customer invoice (1200/4000, 100) and a euro balance (1130/3000, 110) posted.
    const before = (await step()).trialBalance;
    expect(before).toMatchObject({ debits: '210.0000', credits: '210.0000', balanced: true, unusual: [], unusualCount: 0 });
    const accounts = Object.fromEntries((await data.owner.query(
      `SELECT a.code, a.id FROM account a JOIN chart_of_accounts c ON c.id = a.chart_of_accounts_id WHERE c.legal_entity_id = $1`, [T.entityId])).rows
      .map((r: { code: string; id: string }) => [r.code, r.id]));
    const line = (journal: string, n: number, account: string, debit: number, credit: number, db: { query: typeof data.owner.query } = data.owner) => db.query(
      `INSERT INTO journal_line (journal_id, line_number, account_id, debit_func, credit_func, currency, exchange_rate)
       VALUES ($1, $2, $3, $4, $5, 'USD', 1)`, [journal, n, account, debit, credit]);

    // More credited to the receivable than was owed: the customer is in credit, sales in debit.
    const refund = await data.journal(T, author, 'POSTED');
    await data.owner.query(`UPDATE journal_header SET posted_at = now() WHERE id = $1`, [refund]);
    await data.transaction(async (db) => {
      await line(refund, 1, accounts['4000'], 150, 0, db);
      await line(refund, 2, accounts['1200'], 0, 150, db);
    });
    // And a journal of the period still a draft.
    const draft = await data.journal(T, author, 'DRAFT');
    const facts = (await step()).trialBalance;
    expect(facts).toMatchObject({ debits: '160.0000', credits: '160.0000', balanced: true, unusualCount: 2 });
    expect(facts.unusual).toEqual([
      { code: '1200', nameEn: '1200', nameAr: '1200', side: 'CREDIT', amount: '50.0000' },
      { code: '4000', nameEn: '4000', nameAr: '4000', side: 'DEBIT', amount: '50.0000' },
    ]);
    expect(facts.pendingJournals.draft).toBe(before.pendingJournals.draft + 1);
    // The posted manual journal has no file to back it, until one is attached.
    expect(facts.manualWithoutFiles).toMatchObject({ count: before.manualWithoutFiles.count + 1, from: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/) });
    await data.owner.query(
      `INSERT INTO attachment (tenant_id, legal_entity_id, owner_type, owner_id, file_name, file_size, mime_type, storage_key, checksum, uploaded_by)
       VALUES ($1, $2, 'journal', $3, 'refund.pdf', 10, 'application/pdf', $4, repeat('a', 64), $5)`,
      [T.tenantId, T.entityId, refund, `${T.tenantId}/close/refund.pdf`, author]);
    expect((await step()).trialBalance.manualWithoutFiles.count).toBe(before.manualWithoutFiles.count);
    await data.owner.query('DELETE FROM attachment WHERE owner_id = $1', [refund]);
    // A supplier invoice booked in the period with none of the supplier's paper behind it (no value, so no subledger moves).
    expect(facts.supplierInvoicesWithoutFiles).toEqual({ count: 0 });
    expect(facts.claimsWithoutFiles).toEqual({ count: 0 });
    const payable = accounts['1200']!;
    const supplier = (await data.owner.query(
      `INSERT INTO supplier (tenant_id, legal_entity_id, code, name, account_id) VALUES ($1, $2, 'TB-S', 'Paper supplier', $3) RETURNING id`,
      [T.tenantId, T.entityId, payable])).rows[0].id;
    const bill = (await data.owner.query(
      `INSERT INTO ap_invoice (tenant_id, legal_entity_id, supplier_id, invoice_number, invoice_date, due_date, currency, total_amount, status, idempotency_key, created_by)
       VALUES ($1, $2, $3, 'TB-BILL-1', $4::date, $4::date, 'USD', 0, 'POSTED', 'tb-bill-1', $5) RETURNING id`,
      [T.tenantId, T.entityId, supplier, facts.manualWithoutFiles.to, author])).rows[0].id;
    const draftBill = (await data.owner.query(
      `INSERT INTO ap_invoice (tenant_id, legal_entity_id, supplier_id, invoice_number, invoice_date, due_date, currency, total_amount, idempotency_key, created_by)
       VALUES ($1, $2, $3, 'TB-BILL-2', $4::date, $4::date, 'USD', 0, 'tb-bill-2', $5) RETURNING id`,
      [T.tenantId, T.entityId, supplier, facts.manualWithoutFiles.from, author])).rows[0].id;
    expect((await step()).trialBalance.supplierInvoicesWithoutFiles).toEqual({ count: 1 });
    await data.owner.query(
      `INSERT INTO attachment (tenant_id, legal_entity_id, owner_type, owner_id, file_name, file_size, mime_type, storage_key, checksum, uploaded_by)
       VALUES ($1, $2, 'ap_invoice', $3, 'bill.pdf', 10, 'application/pdf', $4, repeat('a', 64), $5)`,
      [T.tenantId, T.entityId, bill, `${T.tenantId}/close/bill.pdf`, author]);
    expect((await step()).trialBalance.supplierInvoicesWithoutFiles).toEqual({ count: 0 });
    await data.owner.query('DELETE FROM attachment WHERE owner_id = $1', [bill]);
    await data.owner.query('DELETE FROM ap_invoice WHERE id = ANY($1)', [[bill, draftBill]]);
    await data.owner.query('DELETE FROM supplier WHERE id = $1', [supplier]);
    // Those are for the reviewer to judge: the step can be signed off.
    expect((await sign('TRIAL_BALANCE_REVIEW', { status: 'DONE', note: 'Refund to be invoiced in January' })).body.steps[7]).toMatchObject({ status: 'DONE' });
    await sign('TRIAL_BALANCE_REVIEW', { status: 'PENDING' });

    // A ledger out of balance cannot be signed off.
    const broken = await data.journal(T, author, 'POSTED');
    await data.owner.query(`UPDATE journal_header SET posted_at = now() WHERE id = $1`, [broken]);
    // Faked past the database check that a posted journal balances, as data from before it might be.
    await data.withoutGuard('journal_line', 'posted_journal_balances',
      `INSERT INTO journal_line (journal_id, line_number, account_id, debit_func, credit_func, currency, exchange_rate)
       VALUES ($1, 1, $2, 1, 0, 'USD', 1)`, [broken, accounts['3000']]);
    expect((await step()).trialBalance).toMatchObject({ debits: '160.0000', credits: '159.0000', balanced: false });
    const refused = await sign('TRIAL_BALANCE_REVIEW', { status: 'DONE' });
    expect(refused.status).toBe(409);
    expect(refused.body).toMatchObject({ code: 'trial_balance_unbalanced', details: { debits: '160.0000', credits: '159.0000' } });

    // Back in balance, and the draft cancelled, for the close test.
    await line(broken, 2, accounts['3000'], 0, 1);
    await data.owner.query(`UPDATE journal_header SET status = 'CANCELLED' WHERE id = $1`, [draft]);
    expect((await step()).trialBalance.balanced).toBe(true);
  });

  it('previews the statements: the balance sheet must balance, accounts not placed yet are shown', async () => {
    const step = async () => (await checklist()).body.steps[8];
    // Left by the earlier tests: euros 110 and the receivable -50 (assets 60), equity 110 less the 50 loss on sales.
    expect((await step()).statements).toEqual({
      assets: '60.0000', liabilitiesAndEquity: '60.0000', difference: '0.0000', balanced: true, netProfit: '-50.0000',
      unclassifiedBalanceSheet: ['1130', '1200'], unclassifiedExpenses: [],
    });
    expect((await sign('STATEMENT_PREVIEW', { status: 'DONE' })).body.steps[8]).toMatchObject({ status: 'DONE' });
    await sign('STATEMENT_PREVIEW', { status: 'PENDING' });

    // Classified, an account leaves the list; an expense with no P&L function joins the other.
    await data.owner.query(
      `UPDATE account SET balance_sheet_classification = 'CURRENT' WHERE code = '1130' AND chart_of_accounts_id IN
         (SELECT id FROM chart_of_accounts WHERE legal_entity_id = $1)`, [T.entityId]);
    const accounts = Object.fromEntries((await data.owner.query(
      `SELECT a.code, a.id, a.chart_of_accounts_id FROM account a JOIN chart_of_accounts c ON c.id = a.chart_of_accounts_id WHERE c.legal_entity_id = $1`, [T.entityId])).rows
      .map((r: { code: string; id: string; chart_of_accounts_id: string }) => [r.code, r]));
    const rent = (await data.owner.query(
      `INSERT INTO account (chart_of_accounts_id, code, name_en, name_ar, account_type, normal_balance, active_from)
       VALUES ($1, '6100', 'Rent', 'Rent', 'EXPENSE', 'DEBIT', '2026-01-01') RETURNING id`, [accounts['1130'].chart_of_accounts_id])).rows[0].id;
    const journal = await data.journal(T, author, 'POSTED');
    await data.owner.query(`UPDATE journal_header SET posted_at = now() WHERE id = $1`, [journal]);
    const line = (n: number, account: string, debit: number, credit: number, db: { query: typeof data.owner.query } = data.owner) => db.query(
      `INSERT INTO journal_line (journal_id, line_number, account_id, debit_func, credit_func, currency, exchange_rate)
       VALUES ($1, $2, $3, $4, $5, 'USD', 1)`, [journal, n, account, debit, credit]);
    await data.transaction(async (db) => {
      await line(1, rent, 10, 0, db);
      await line(2, accounts['1130'].id, 0, 10, db);
    });
    expect((await step()).statements).toMatchObject({
      assets: '50.0000', liabilitiesAndEquity: '50.0000', balanced: true, netProfit: '-60.0000', unclassifiedBalanceSheet: ['1200'], unclassifiedExpenses: ['6100'],
    });

    // A ledger out of balance gives a balance sheet out of balance: not signed off.
    await data.withoutGuard('journal_line', 'posted_journal_balances',
      `INSERT INTO journal_line (journal_id, line_number, account_id, debit_func, credit_func, currency, exchange_rate)
       VALUES ($1, 3, $2, 1, 0, 'USD', 1)`, [journal, accounts['1130'].id]);
    expect((await step()).statements).toMatchObject({ assets: '51.0000', liabilitiesAndEquity: '50.0000', difference: '1.0000', balanced: false });
    const refused = await sign('STATEMENT_PREVIEW', { status: 'DONE' });
    expect(refused.status).toBe(409);
    expect(refused.body).toMatchObject({ code: 'statement_unbalanced', details: { assets: '51.0000', liabilitiesAndEquity: '50.0000' } });
    await line(4, accounts['3000'].id, 0, 1);
    expect((await step()).statements.balanced).toBe(true);
  });

  it('values inventory against its accounts and shows the period\'s counts', async () => {
    const step = async () => (await checklist()).body.steps[2];
    expect((await step()).inventory).toEqual({
      itemsInStock: 0, stockValue: '0.0000', unexplained: '0.0000', posted: true,
      counts: 0, countsWithDifference: 0, countValueChange: '0', notCounted: [], notCountedCount: 0,
      slowDays: 90, slowMoving: [], slowMovingCount: 0, slowMovingValue: '0.0000', writeDowns: 0, writeDownValue: '0.0000',
    });

    const chart = (await data.owner.query(`SELECT id FROM chart_of_accounts WHERE legal_entity_id = $1 LIMIT 1`, [T.entityId])).rows[0].id;
    const equity = (await data.owner.query(
      `SELECT a.id FROM account a JOIN chart_of_accounts c ON c.id = a.chart_of_accounts_id WHERE c.legal_entity_id = $1 AND a.code = '3000'`, [T.entityId])).rows[0].id;
    const stockAccount = (await data.owner.query(
      `INSERT INTO account (chart_of_accounts_id, code, name_en, name_ar, account_type, normal_balance, active_from)
       VALUES ($1, '1300', 'Stock', 'Stock', 'ASSET', 'DEBIT', '2026-01-01') RETURNING id`, [chart])).rows[0].id;
    const uom = (await data.owner.query(`INSERT INTO uom (tenant_id, legal_entity_id, code, name) VALUES ($1, $2, 'EA', 'Each') RETURNING id`, [T.tenantId, T.entityId])).rows[0].id;
    const warehouse = (await data.owner.query(
      `INSERT INTO warehouse (tenant_id, legal_entity_id, code, name) VALUES ($1, $2, 'CL-W', 'Checklist store') RETURNING id`, [T.tenantId, T.entityId])).rows[0].id;
    const item = async (code: string) => (await data.owner.query(
      `INSERT INTO item (tenant_id, legal_entity_id, code, name, base_uom_id, inventory_account_id) VALUES ($1, $2, $3, $3, $4, $5) RETURNING id`,
      [T.tenantId, T.entityId, code, uom, stockAccount])).rows[0].id;
    const [a, b] = [await item('CL-A'), await item('CL-B')];
    // A stock journal: the stock account against equity, by `amount` (negative: stock goes down).
    const booked = async (amount: number) => {
      const journal = await data.journal(T, author, 'POSTED');
      await data.owner.query(`UPDATE journal_header SET source = 'INVENTORY', posted_at = now() WHERE id = $1`, [journal]);
      await data.owner.query(
        `INSERT INTO journal_line (journal_id, line_number, account_id, debit_func, credit_func, currency, exchange_rate)
         VALUES ($1, 1, $2, $4, $5, 'USD', 1), ($1, 2, $3, $5, $4, 'USD', 1)`,
        [journal, stockAccount, equity, Math.max(amount, 0), Math.max(-amount, 0)]);
      return journal;
    };
    const movement = (itemId: string, type: string, quantity: number, quantityChange: number, value: number, journal: string | null) => data.owner.query(
      `INSERT INTO inventory_movement (tenant_id, legal_entity_id, movement_number, movement_date, movement_type, to_warehouse_id, item_id,
         quantity, unit_cost, quantity_change, value_change, journal_id, idempotency_key, created_by)
       VALUES ($1, $2, $3, '2026-12-10', $4, $5, $6, $7, 5, $8, $9, $10, $3, $11)`,
      [T.tenantId, T.entityId, `CL-M-${randomUUID().slice(0, 8)}`, type, warehouse, itemId, quantity, quantityChange, value, journal, author]);

    // Item A found in stock and booked; item B found too, but its journal is missing.
    await movement(a, 'ADJUSTMENT', 10, 10, 50, await booked(50));
    await movement(b, 'ADJUSTMENT', 2, 2, 20, null);
    expect((await step()).inventory).toMatchObject({
      itemsInStock: 2, stockValue: '70.0000', unexplained: '-20.0000', posted: false, counts: 0, notCounted: ['CL-A', 'CL-B'], notCountedCount: 2,
    });
    const refused = await sign('INVENTORY_VALUATION', { status: 'DONE' });
    expect(refused.status).toBe(409);
    expect(refused.body).toMatchObject({ code: 'inventory_not_posted', details: { amount: '-20.0000' } });

    // B booked; A counted at 9: one short.
    await booked(20);
    await movement(a, 'COUNT', 9, -1, -5, await booked(-5));
    expect((await step()).inventory).toEqual({
      itemsInStock: 2, stockValue: '65.0000', unexplained: '0.0000', posted: true,
      counts: 1, countsWithDifference: 1, countValueChange: '-5.0000', notCounted: ['CL-B'], notCountedCount: 1,
      slowDays: 90, slowMoving: [], slowMovingCount: 0, slowMovingValue: '0.0000', writeDowns: 0, writeDownValue: '0.0000',
    });
    // Counting B is the company's call: the step can be signed off.
    expect((await sign('INVENTORY_VALUATION', { status: 'DONE', note: 'B is counted quarterly' })).body.steps[2]).toMatchObject({ status: 'DONE' });
    await sign('INVENTORY_VALUATION', { status: 'PENDING' });

    // C came in back in August and none went out: slow-moving by the end of December. A written down in the period.
    const c = await item('CL-C');
    await data.owner.query(
      `INSERT INTO inventory_movement (tenant_id, legal_entity_id, movement_number, movement_date, movement_type, to_warehouse_id, item_id,
         quantity, unit_cost, quantity_change, value_change, journal_id, idempotency_key, created_by)
       VALUES ($1, $2, $3, '2026-08-01', 'ADJUSTMENT', $4, $5, 3, 0, 3, 0, NULL, $3, $6)`,
      [T.tenantId, T.entityId, `CL-M-${randomUUID().slice(0, 8)}`, warehouse, c, author]);
    await movement(a, 'WRITE_DOWN', 9, 0, -9, await booked(-9));
    expect((await step()).inventory).toMatchObject({
      slowMoving: ['CL-C'], slowMovingCount: 1, slowMovingValue: '0.0000', writeDowns: 1, writeDownValue: '-9.0000', unexplained: '0.0000',
    });
  });

  it('shows the accruals cut-off: goods delivered and received but not invoiced', async () => {
    const step = async () => (await checklist()).body.steps[5];
    expect((await step()).accruals).toEqual({
      receivedNotInvoiced: 0, receivedValue: '0.0000', deliveredNotInvoiced: 0, deliveredValue: '0.0000', deliveredOrders: [], deliveredOrderCount: 0,
      amortizationMonthsDue: 0, amortizationSchedules: [], amortizationAwaitingApproval: 0, reversalsWaiting: 0, reversalJournals: [], claimsNotPosted: 0, claimsNotPostedValue: '0.0000',
    });
    const customer = (await data.owner.query(`SELECT id FROM customer WHERE legal_entity_id = $1 AND code = 'SL-C'`, [T.entityId])).rows[0].id;
    const item = (await data.owner.query(`SELECT id FROM item WHERE legal_entity_id = $1 AND code = 'CL-A'`, [T.entityId])).rows[0].id;
    const order = (await data.owner.query(
      `INSERT INTO sales_order (tenant_id, legal_entity_id, customer_id, order_number, order_date, currency, idempotency_key, created_by)
       VALUES ($1, $2, $3, 'SO-CL-1', '2026-12-05', 'USD', 'SO-CL-1', $4) RETURNING id`, [T.tenantId, T.entityId, customer, author])).rows[0].id;
    const line = (await data.owner.query(
      `INSERT INTO sales_order_line (order_id, line_number, item_id, quantity, unit_price, line_total) VALUES ($1, 1, $2, 5, 12.5, 62.5) RETURNING id`,
      [order, item])).rows[0].id;
    // Three delivered in December (no value moved: this test is about the order, not the stock); one in January does not count.
    const issue = (date: string, quantity: number) => data.owner.query(
      `INSERT INTO inventory_movement (tenant_id, legal_entity_id, movement_number, movement_date, movement_type, item_id, quantity,
         reference_type, reference_id, idempotency_key, created_by)
       VALUES ($1, $2, $3, $4, 'ISSUE', $5, $6, 'sales_order_line', $7, $3, $8)`,
      [T.tenantId, T.entityId, `CL-D-${randomUUID().slice(0, 8)}`, date, item, quantity, line, author]);
    await issue('2026-12-12', 3);
    await issue('2027-01-03', 1);
    expect((await step()).accruals).toMatchObject({ deliveredNotInvoiced: 1, deliveredValue: '37.5000', deliveredOrders: ['SO-CL-1'], deliveredOrderCount: 1 });

    // Two billed by an invoice of the period (paid, so the receivables stay as they were); a draft bills nothing yet.
    const invoice = async (number: string, status: string, quantity: number) => {
      const id = (await data.owner.query(
        `INSERT INTO ar_invoice (tenant_id, legal_entity_id, customer_id, invoice_number, invoice_date, due_date, currency, total_amount, paid_amount, status, idempotency_key, created_by)
         VALUES ($1, $2, $3, $4, '2026-12-20', '2026-12-31', 'USD', $5, $6, $7, $4, $8) RETURNING id`,
        [T.tenantId, T.entityId, customer, number, quantity * 12.5, status === 'PAID' ? quantity * 12.5 : 0, status, author])).rows[0].id;
      await data.owner.query(
        `INSERT INTO ar_invoice_line (invoice_id, line_number, quantity, unit_price, line_total, revenue_account_id, sales_order_line_id)
         VALUES ($1, 1, $2, 12.5, $3, (SELECT a.id FROM account a JOIN chart_of_accounts c ON c.id = a.chart_of_accounts_id
                                       WHERE c.legal_entity_id = $4 AND a.code = '4000'), $5)`,
        [id, quantity, quantity * 12.5, T.entityId, line]);
    };
    await invoice('INV-CL-1', 'PAID', 2);
    await invoice('INV-CL-2', 'DRAFT', 1);
    expect((await step()).accruals).toMatchObject({ deliveredNotInvoiced: 1, deliveredValue: '12.5000' });
    // For the accountant to judge: the step is signed off as before.
    expect((await sign('ACCRUALS', { status: 'DONE' })).body.steps[5]).toMatchObject({ status: 'DONE' });
    await sign('ACCRUALS', { status: 'PENDING' });
  });

  it('gives the tax reviewer the invoices\' tax, the tax accounts and the recorded tax transactions', async () => {
    const step = async () => (await checklist()).body.steps[6];
    expect((await step()).tax).toEqual({ outputTax: '0.0000', inputTax: '0.0000', net: '0.0000', invoices: 0, accounts: [], transactions: [] });

    const chart = (await data.owner.query(`SELECT id FROM chart_of_accounts WHERE legal_entity_id = $1 LIMIT 1`, [T.entityId])).rows[0].id;
    const vat = (await data.owner.query(
      `INSERT INTO account (chart_of_accounts_id, code, name_en, name_ar, account_type, normal_balance, active_from)
       VALUES ($1, '2200', 'VAT payable', 'ضريبة مستحقة', 'LIABILITY', 'CREDIT', '2026-01-01') RETURNING id`, [chart])).rows[0].id;
    // The paid invoice of the accruals test carried 2.5 of tax, booked to the VAT account; a draft's tax does not count.
    await data.owner.query(`UPDATE ar_invoice SET tax_amount = 2.5, tax_account_id = $2 WHERE legal_entity_id = $1 AND invoice_number = 'INV-CL-1'`, [T.entityId, vat]);
    await data.owner.query(`UPDATE ar_invoice SET tax_amount = 9, tax_account_id = $2 WHERE legal_entity_id = $1 AND invoice_number = 'INV-CL-2'`, [T.entityId, vat]);
    const journal = await data.journal(T, author, 'POSTED');
    await data.owner.query(`UPDATE journal_header SET posted_at = now() WHERE id = $1`, [journal]);
    await data.owner.query(
      `INSERT INTO journal_line (journal_id, line_number, account_id, debit_func, credit_func, currency, exchange_rate)
       VALUES ($1, 1, (SELECT a.id FROM account a JOIN chart_of_accounts c ON c.id = a.chart_of_accounts_id WHERE c.legal_entity_id = $3 AND a.code = '3000'), 2.5, 0, 'USD', 1),
              ($1, 2, $2, 0, 2.5, 'USD', 1)`, [journal, vat, T.entityId]);
    const code = (await data.owner.query(
      `INSERT INTO tax_code (legal_entity_id, code, name_en, rate, type, effective_from) VALUES ($1, 'VAT-CL', 'VAT', 11, 'VAT', '2026-01-01') RETURNING id`, [T.entityId])).rows[0].id;
    await data.owner.query(
      `INSERT INTO tax_transaction (tenant_id, legal_entity_id, tax_code_id, transaction_date, document_type, taxable_amount, tax_amount, direction, idempotency_key, created_by)
       VALUES ($1, $2, $3, '2026-12-20', 'SALE', 25, 2.5, 'OUTPUT', $4, $5)`, [T.tenantId, T.entityId, code, randomUUID(), author]);

    expect((await step()).tax).toEqual({
      outputTax: '2.5000', inputTax: '0.0000', net: '2.5000', invoices: 1,
      accounts: [{ code: '2200', nameEn: 'VAT payable', nameAr: 'ضريبة مستحقة', movement: '2.5000', balance: '2.5000' }],
      transactions: [{ direction: 'OUTPUT', count: 1, tax: '2.5000' }],
    });
    // The liability is the tax reviewer's to judge: signed off as before.
    expect((await sign('TAX_REVIEW', { status: 'DONE' })).body.steps[6]).toMatchObject({ status: 'DONE' });
    await sign('TAX_REVIEW', { status: 'PENDING' });
  });

  it('follows depreciation on its own', async () => {
    const category = (await data.owner.query(
      `INSERT INTO asset_category (tenant_id, legal_entity_id, code, name, useful_life_months) VALUES ($1, $2, 'CL', 'Checklist', 36) RETURNING id`,
      [T.tenantId, T.entityId]
    )).rows[0].id;
    await data.owner.query(
      `INSERT INTO fixed_asset (tenant_id, legal_entity_id, category_id, asset_number, name, acquisition_date, in_service_date,
         acquisition_cost, current_book_value, idempotency_key, created_by)
       VALUES ($1, $2, $3, 'CL-1', 'Laptop', '2026-11-01', '2026-11-01', 3600, 3600, $4, $5)`,
      [T.tenantId, T.entityId, category, randomUUID(), author]
    );
    expect((await checklist()).body.steps[3]).toMatchObject({ status: 'PENDING', note: '1 active asset(s) in service; no depreciation run for this period yet.' });
    await data.owner.query(
      `INSERT INTO depreciation_run (tenant_id, legal_entity_id, period_id, run_date, idempotency_key, created_by)
       VALUES ($1, $2, $3, '2026-12-31', $4, $5)`,
      [T.tenantId, T.entityId, T.periodId, randomUUID(), author]
    );
    expect((await checklist()).body.steps[3]).toMatchObject({ status: 'DONE' });
  });

  it('keeps the period open until the checklist is complete, then freezes it; reopening starts it again', async () => {
    const early = await call(app, 'POST', `/periods/${T.periodId}/close`, { token: admin, body: { force: true } });
    expect(early.status).toBe(409);
    expect(early.body.remainingSteps).toEqual(['SUBLEDGER_RECONCILIATION', 'BANK_RECONCILIATION', 'INVENTORY_VALUATION', 'ACCRUALS', 'TAX_REVIEW', 'TRIAL_BALANCE_REVIEW', 'STATEMENT_PREVIEW']);

    for (const step of ['SUBLEDGER_RECONCILIATION', 'BANK_RECONCILIATION', 'INVENTORY_VALUATION', 'ACCRUALS', 'TAX_REVIEW', 'TRIAL_BALANCE_REVIEW', 'STATEMENT_PREVIEW']) {
      expect((await sign(step, { status: 'DONE' })).status).toBe(200);
    }
    expect((await checklist()).body).toMatchObject({ complete: true, remaining: 0 });
    const closed = await call(app, 'POST', `/periods/${T.periodId}/close`, { token: admin, body: {} });
    expect(closed.body.state).toBe('CLOSED');

    const frozen = await sign('ACCRUALS', { status: 'PENDING' });
    expect([frozen.status, frozen.body.error]).toEqual([409, 'The checklist of a CLOSED period cannot change']);
    expect((await checklist()).body.editable).toBe(false);

    const asked = await call(app, 'POST', `/periods/${T.periodId}/reopen-requests`, { token: admin, body: { reason: 'Late invoice' } });
    expect((await call(app, 'POST', `/reopen-requests/${asked.body.id}/approve`, { token: director, body: {} })).status).toBe(200);
    expect((await call(app, 'POST', `/reopen-requests/${asked.body.id}/approve`, { token: controller, body: {} })).body.status).toBe('APPROVED');
    // Depreciation stays done (its run still exists); every sign-off is cleared.
    expect((await checklist()).body).toMatchObject({ complete: false, remaining: 8 });
  });

  it('needs the checklist permission to sign off, and hides other tenants\' periods', async () => {
    expect((await checklist(clerk)).status).toBe(200);
    expect((await sign('ACCRUALS', { status: 'DONE' }, clerk)).status).toBe(403);
    expect((await checklist(outsider)).status).toBe(404);
    expect((await sign('ACCRUALS', { status: 'DONE' }, outsider)).status).toBe(404);
  });
});
