import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { TestData, call, integrationEnabled, login, startApp, type TestTenant } from '../../test/fixtures.js';
import { claimTotal } from './expense-claims.js';
import { accrualFacts } from '../organization/close-accruals.js';

describe('a claim total', () => {
  it('adds the lines at storage precision', () => {
    expect(claimTotal([{ amount: '12.5' }, { amount: '7.25' }, { amount: '0.00004' }])).toBe('19.7500');
  });
});

/**
 * Employee expense claims: prepared, submitted, approved (posted) by someone else, sent back with a
 * reason, and paid back from a cash or bank account, which the account's activity and its bank
 * reconciliation then show like any other money out.
 */
describe.skipIf(!integrationEnabled)('employee expense claims', () => {
  let app: FastifyInstance;
  let data: TestData;
  let T: TestTenant;
  let alice: string; // tenant_admin: prepares
  let bob: string; // chief_accountant: approves and pays
  let reader: string; // auditor
  const acc: Record<string, string> = {};
  let employee: string;
  let leaver: string;
  let project: string;
  let bank: string;
  let euroBank: string;

  const base = () => `/entities/${T.entityId}/expense-claims`;

  beforeAll(async () => {
    app = await startApp();
    data = new TestData();
    T = await data.tenant('claims');
    await data.currencies(T, 'EUR');
    alice = (await login(app, (await data.user('ec-alice', { tenant: T, role: 'tenant_admin' })).email)).accessToken;
    bob = (await login(app, (await data.user('ec-bob', { tenant: T, role: 'chief_accountant' })).email)).accessToken;
    reader = (await login(app, (await data.user('ec-reader', { tenant: T, role: 'auditor' })).email)).accessToken;
    const coa = (await data.owner.query(`INSERT INTO chart_of_accounts (legal_entity_id, name) VALUES ($1, 'Claims test') RETURNING id`, [T.entityId])).rows[0].id;
    for (const [key, code, type, normal] of [
      ['bank', '1110', 'ASSET', 'DEBIT'], ['travel', '6300', 'EXPENSE', 'DEBIT'], ['meals', '6310', 'EXPENSE', 'DEBIT'],
      ['claims', '2150', 'LIABILITY', 'CREDIT'],
    ] as const) {
      acc[key] = (await data.owner.query(
        `INSERT INTO account (chart_of_accounts_id, code, name_en, name_ar, account_type, normal_balance, active_from)
         VALUES ($1, $2, $2, $2, $3, $4, '2026-01-01') RETURNING id`, [coa, code, type, normal]
      )).rows[0].id;
    }
    const person = (number: string, first: string, status = 'ACTIVE') => data.owner.query(
      `INSERT INTO payroll_employee (tenant_id, legal_entity_id, employee_number, first_name, last_name, contract_start_date, employment_status)
       VALUES ($1, $2, $3, $4, 'Haddad', '2026-01-01', $5) RETURNING id`, [T.tenantId, T.entityId, number, first, status]
    ).then((r) => r.rows[0].id as string);
    employee = await person('E-1', 'Rana');
    leaver = await person('E-2', 'Karim', 'TERMINATED');
    project = (await data.owner.query(
      `INSERT INTO project (legal_entity_id, code, name) VALUES ($1, 'PRJ-1', 'Fit-out') RETURNING id`, [T.entityId]
    )).rows[0].id;
    const cash = (code: string, currency: string) => data.owner.query(
      `INSERT INTO cash_account (tenant_id, legal_entity_id, code, name, account_type, currency, gl_account_id)
       VALUES ($1, $2, $3, $3, 'BANK', $4, $5) RETURNING id`, [T.tenantId, T.entityId, code, currency, acc.bank]
    ).then((r) => r.rows[0].id as string);
    bank = await cash('BANK', 'USD');
    euroBank = await cash('EURO', 'EUR');
  });

  afterAll(async () => {
    await data?.cleanup();
    await app?.close();
  });

  const claim = (extra: Record<string, unknown> = {}) => ({
    employeeId: employee, claimDate: '2026-12-10', description: 'Beirut site visit', payableAccountId: acc.claims,
    lines: [
      { expenseDate: '2026-12-05', accountId: acc.travel, description: 'Taxi', amount: '40.5', projectId: project },
      { expenseDate: '2026-12-06', accountId: acc.meals, description: 'Lunch with contractor', amount: '25' },
    ],
    idempotencyKey: randomUUID(), ...extra,
  });
  const lines = (journalId: string) => data.owner.query(
    `SELECT a.code, l.debit_func::text AS debit, l.credit_func::text AS credit, l.employee_id, l.project_id
     FROM journal_line l JOIN account a ON a.id = l.account_id WHERE l.journal_id = $1 ORDER BY l.line_number`, [journalId]
  ).then((r) => r.rows);
  const inbox = async (token: string, id: string) => ((await call(app, 'GET', `/entities/${T.entityId}/approvals/waiting`, { token })).body.items ?? [])
    .filter((i: { id: string }) => i.id === id);

  it('checks the employee, the accounts and the dates', async () => {
    const wrong = await call(app, 'POST', base(), { token: alice, body: claim({ payableAccountId: acc.travel }) });
    expect(wrong.body).toMatchObject({ code: 'expense_claim_account_type', details: { account: '6300', type: 'EXPENSE', expected: 'LIABILITY' } });
    const notExpense = await call(app, 'POST', base(), { token: alice, body: claim({ lines: [{ expenseDate: '2026-12-05', accountId: acc.bank, description: 'x', amount: '1' }] }) });
    expect(notExpense.body).toMatchObject({ code: 'expense_claim_account_type', details: { account: '1110', expected: 'EXPENSE' } });
    const late = await call(app, 'POST', base(), { token: alice, body: claim({ claimDate: '2026-12-05' }) });
    expect(late.body).toMatchObject({ code: 'expense_claim_line_after', details: { day: '2026-12-06', claimDate: '2026-12-05' } });
    expect((await call(app, 'POST', base(), { token: alice, body: claim({ employeeId: leaver }) })).body.code).toBe('expense_claim_employee_inactive');
    expect((await call(app, 'POST', base(), { token: alice, body: claim({ employeeId: randomUUID() }) })).body.code).toBe('record_other_company');
    expect((await call(app, 'POST', base(), { token: reader, body: claim() })).status).toBe(403);
  });

  it('offers the form its choices without anyone’s pay', async () => {
    const choices = (await call(app, 'GET', `${base()}/choices`, { token: reader })).body;
    expect(choices.baseCurrency).toBe('USD');
    expect(choices.employees).toEqual([{ id: employee, number: 'E-1', name: 'Rana Haddad', nameAr: null }]);
    expect(choices.expenseAccounts.map((a: { code: string }) => a.code)).toEqual(['6300', '6310']);
    expect(choices.payableAccounts.map((a: { code: string }) => a.code)).toEqual(['2150']);
    expect(choices.cashAccounts.map((c: { code: string }) => c.code)).toEqual(['BANK']);
    expect(choices.projects).toEqual([{ id: project, code: 'PRJ-1', name: 'Fit-out' }]);
  });

  it('is numbered, submitted, sent back, changed, then approved by someone else, posting the expenses against the employee', async () => {
    const key = randomUUID();
    const created = await call(app, 'POST', base(), { token: alice, body: claim({ idempotencyKey: key }) });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    expect(created.body).toMatchObject({ number: 'EC-000001', status: 'DRAFT', total: '65.5000', employeeName: 'Rana Haddad', version: 1, files: 0 });
    expect(created.body.lines.map((l: { project: string | null }) => l.project)).toEqual(['PRJ-1 Fit-out', null]);
    // The same request again is the same claim.
    const again = await call(app, 'POST', base(), { token: alice, body: claim({ idempotencyKey: key }) });
    expect([again.status, again.body.id]).toEqual([200, created.body.id]);
    const id = created.body.id as string;

    // Not approvable before it is submitted.
    expect((await call(app, 'POST', `${base()}/${id}/approve`, { token: bob, body: { expectedVersion: 1 } })).body.code).toBe('expense_claim_not_submitted');
    const submitted = await call(app, 'POST', `${base()}/${id}/submit`, { token: alice, body: { expectedVersion: 1 } });
    expect(submitted.body).toMatchObject({ status: 'SUBMITTED', version: 2 });
    expect(await inbox(bob, id)).toMatchObject([{ kind: 'expense_claim', reference: 'EC-000001', detail: 'Rana Haddad: Beirut site visit', amount: '65.5000', currency: 'USD', files: 0 }]);
    // The approver sees whether receipts are attached.
    const by = (await data.owner.query('SELECT created_by FROM expense_claim WHERE id = $1', [id])).rows[0].created_by;
    await data.owner.query(
      `INSERT INTO attachment (tenant_id, legal_entity_id, owner_type, owner_id, file_name, file_size, mime_type, storage_key, checksum, uploaded_by)
       VALUES ($1, $2, 'expense_claim', $3, 'taxi.pdf', 10, 'application/pdf', $4, repeat('a', 64), $5)`,
      [T.tenantId, T.entityId, id, `${T.tenantId}/ec/taxi.pdf`, by]);
    expect(await inbox(bob, id)).toMatchObject([{ files: 1 }]);
    await data.owner.query(`DELETE FROM attachment WHERE owner_type = 'expense_claim' AND owner_id = $1`, [id]);
    expect(await inbox(alice, id)).toEqual([]);
    expect((await call(app, 'PUT', `${base()}/${id}`, { token: alice, body: { ...claim(), expectedVersion: 2 } })).body.code).toBe('expense_claim_not_editable');
    const own = await call(app, 'POST', `${base()}/${id}/approve`, { token: alice, body: { expectedVersion: 2 } });
    expect([own.status, own.body.code]).toEqual([403, 'sod_own_expense_claim']);

    const sentBack = await call(app, 'POST', `${base()}/${id}/reject`, { token: bob, body: { expectedVersion: 2, reason: 'Attach the taxi receipt' } });
    expect(sentBack.body).toMatchObject({ status: 'REJECTED', rejectionReason: 'Attach the taxi receipt', version: 3 });
    expect(await inbox(bob, id)).toEqual([]);
    // Its preparer hears why, until it goes in again.
    const notice = () => data.owner.query(`SELECT user_id, kind, data FROM notification WHERE dedupe_key = $1`, [`expense-claim-sent-back:${id}`]).then((q) => q.rows);
    expect(await notice()).toMatchObject([{ kind: 'expense_claim_sent_back', data: { number: 'EC-000001', employee: 'Rana Haddad', reason: 'Attach the taxi receipt' } }]);
    const edited = await call(app, 'PUT', `${base()}/${id}`, {
      token: alice, body: { ...claim(), lines: [{ expenseDate: '2026-12-05', accountId: acc.travel, description: 'Taxi', amount: '40.5', projectId: project }], expectedVersion: 3 },
    });
    expect(edited.status, JSON.stringify(edited.body)).toBe(200);
    expect(edited.body).toMatchObject({ total: '40.5000', status: 'REJECTED', version: 4 });
    expect((await call(app, 'PUT', `${base()}/${id}`, { token: alice, body: { ...claim(), expectedVersion: 3 } })).body.code).toBe('expense_claim_changed');
    expect((await call(app, 'POST', `${base()}/${id}/submit`, { token: alice, body: { expectedVersion: 4 } })).body.status).toBe('SUBMITTED');
    expect(await notice()).toEqual([]);

    // The database holds segregation of duties too.
    await expect(data.owner.query(`UPDATE expense_claim SET approved_by = created_by WHERE id = $1`, [id])).rejects.toThrow(/expense_claim_approver/);

    const approved = await call(app, 'POST', `${base()}/${id}/approve`, { token: bob, body: { expectedVersion: 5 } });
    expect(approved.status, JSON.stringify(approved.body)).toBe(200);
    expect(approved.body).toMatchObject({ status: 'APPROVED', approvedBy: { name: expect.any(String) } });
    expect(await lines(approved.body.journalId)).toEqual([
      { code: '6300', debit: '40.5000', credit: '0.0000', employee_id: null, project_id: project },
      { code: '2150', debit: '0.0000', credit: '40.5000', employee_id: employee, project_id: null },
    ]);
    const journal = (await data.owner.query(`SELECT source, status, accounting_date::text AS date FROM journal_header WHERE id = $1`, [approved.body.journalId])).rows[0];
    expect(journal).toEqual({ source: 'EXPENSE_CLAIM', status: 'POSTED', date: '2026-12-10' });
    expect((await call(app, 'POST', `${base()}/${id}/cancel`, { token: alice, body: { expectedVersion: approved.body.version } })).body.code).toBe('expense_claim_not_cancellable');
    expect((await call(app, 'GET', `${base()}?status=APPROVED`, { token: reader })).body.claims.map((c: { number: string }) => c.number)).toEqual(['EC-000001']);

    // Booked in December with no receipt behind it (what the close checklist counts), until one is attached.
    const unbacked = async (range: string) => (await call(app, 'GET', `${base()}?booked=true&files=without&${range}`, { token: reader })).body.claims.map((c: { number: string }) => c.number);
    expect(await unbacked('from=2026-12-01&to=2026-12-31')).toEqual(['EC-000001']);
    expect(await unbacked('from=2026-11-01&to=2026-11-30')).toEqual([]);
    await data.owner.query(
      `INSERT INTO attachment (tenant_id, legal_entity_id, owner_type, owner_id, file_name, file_size, mime_type, storage_key, checksum, uploaded_by)
       VALUES ($1, $2, 'expense_claim', $3, 'taxi.jpg', 10, 'image/jpeg', $4, repeat('c', 64), $5)`,
      [T.tenantId, T.entityId, id, `${T.tenantId}/claims/taxi.jpg`, (await data.owner.query('SELECT created_by FROM expense_claim WHERE id = $1', [id])).rows[0].created_by]);
    expect(await unbacked('from=2026-12-01&to=2026-12-31')).toEqual([]);
    expect((await call(app, 'GET', `${base()}?booked=true&files=with&from=2026-12-10&to=2026-12-10`, { token: reader })).body.claims.map((c: { number: string; files: number }) => [c.number, c.files])).toEqual([['EC-000001', 1]]);
    await data.owner.query('DELETE FROM attachment WHERE owner_id = $1', [id]);
    expect((await call(app, 'GET', `${base()}?from=12/01/2026`, { token: reader })).status).toBe(400);
  });

  it('is paid back once from an account in the company currency, and shows in the activity and the bank reconciliation', async () => {
    const draft = (await call(app, 'POST', base(), { token: alice, body: claim() })).body;
    expect(draft.number).toBe('EC-000002');
    await call(app, 'POST', `${base()}/${draft.id}/submit`, { token: alice, body: { expectedVersion: 1 } });
    const approved = (await call(app, 'POST', `${base()}/${draft.id}/approve`, { token: bob, body: { expectedVersion: 2 } })).body;
    const pay = (extra: Record<string, unknown> = {}, as = bob) => call(app, 'POST', `${base()}/${draft.id}/pay`, {
      token: as, body: { expectedVersion: approved.version, cashAccountId: bank, date: '2026-12-12', paymentNumber: 'EC-PAY-1', idempotencyKey: randomUUID(), ...extra },
    });
    expect((await pay({ cashAccountId: euroBank })).body).toMatchObject({ code: 'cash_account_currency', details: { account: 'EURO', accountCurrency: 'EUR', currency: 'USD' } });
    expect((await pay({ date: '2026-12-09' })).body.code).toBe('claim_payment_too_early');
    expect((await pay({ expectedVersion: 1 })).body.code).toBe('expense_claim_changed');
    expect((await pay({}, reader)).status).toBe(403);

    const key = randomUUID();
    const paid = await pay({ idempotencyKey: key });
    expect(paid.status, JSON.stringify(paid.body)).toBe(201);
    expect(paid.body).toMatchObject({ status: 'PAID', payment: { number: 'EC-PAY-1', date: '2026-12-12', cashAccount: 'BANK BANK' } });
    expect((await pay({ idempotencyKey: key })).status).toBe(200);
    expect((await pay()).body.code).toBe('expense_claim_not_approved');
    expect(await lines(paid.body.payment.journalId)).toEqual([
      { code: '2150', debit: '65.5000', credit: '0.0000', employee_id: employee, project_id: null },
      { code: '1110', debit: '0.0000', credit: '65.5000', employee_id: null, project_id: null },
    ]);
    // Another claim cannot reuse a cash movement number.
    const third = (await call(app, 'POST', base(), { token: alice, body: claim() })).body;
    await call(app, 'POST', `${base()}/${third.id}/submit`, { token: alice, body: { expectedVersion: 1 } });
    const thirdApproved = (await call(app, 'POST', `${base()}/${third.id}/approve`, { token: bob, body: { expectedVersion: 2 } })).body;
    const reused = await call(app, 'POST', `${base()}/${third.id}/pay`, {
      token: bob, body: { expectedVersion: thirdApproved.version, cashAccountId: bank, date: '2026-12-12', paymentNumber: 'EC-PAY-1', idempotencyKey: randomUUID() },
    });
    expect([reused.status, reused.body.code]).toEqual([409, 'claim_payment_number_used']);

    // Approved and not yet paid back: EC-000001 (40.50) and this one (65.50), expected now in the cash forecast.
    const forecast = (await call(app, 'GET', `/entities/${T.entityId}/reports/cash-forecast?asOf=2026-12-20&weeks=2`, { token: alice })).body;
    expect(forecast.buckets[0]).toMatchObject({ kind: 'overdue', claims: '106.0000', payments: '106.0000' });

    const activity = await call(app, 'GET', `/entities/${T.entityId}/cash-accounts/${bank}/activity`, { token: alice });
    expect(activity.body.entries).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: 'claim_out', number: 'EC-PAY-1', paymentMethod: 'CLAIM', partyName: 'Rana Haddad' }),
    ]));
    expect(activity.body.totalOut).toBe('65.5000');

    const statement = await call(app, 'POST', `/entities/${T.entityId}/bank-statements`, {
      token: alice, body: { cashAccountId: bank, statementDate: '2026-12-15', openingBalance: 0, closingBalance: -65.5, idempotencyKey: randomUUID(),
        lines: [{ date: '2026-12-12', description: 'Rana Haddad', amount: -65.5 }] },
    });
    expect(statement.status, JSON.stringify(statement.body)).toBe(201);
    const read = (await call(app, 'GET', `/entities/${T.entityId}/bank-statements/${statement.body.id}`, { token: alice })).body;
    expect(read.unmatchedBook).toMatchObject([{ kind: 'claim_out', number: 'EC-PAY-1', amount: '-65.5000', partyName: 'Rana Haddad' }]);
    const matched = await call(app, 'POST', `/entities/${T.entityId}/bank-statement-lines/${read.lines[0].id}/match`, {
      token: alice, body: { kind: 'claim_out', id: paid.body.payment.id },
    });
    expect(matched.body, JSON.stringify(matched.body)).toMatchObject({ status: 'MATCHED', match: { kind: 'claim_out', number: 'EC-PAY-1' } });
  });

  it('can be cancelled while a draft', async () => {
    const draft = (await call(app, 'POST', base(), { token: alice, body: claim() })).body;
    // Its expenses are not in the books yet: the close checklist says so for a period it falls in, not before.
    expect(await accrualFacts(data.owner, T.entityId, '2026-12-31')).toMatchObject({ claimsNotPosted: 1, claimsNotPostedValue: '65.5000' });
    expect(await accrualFacts(data.owner, T.entityId, '2026-11-30')).toMatchObject({ claimsNotPosted: 0, claimsNotPostedValue: '0.0000' });
    const cancelled = await call(app, 'POST', `${base()}/${draft.id}/cancel`, { token: alice, body: { expectedVersion: 1 } });
    expect(cancelled.body).toMatchObject({ status: 'CANCELLED', cancelledBy: { id: expect.any(String) } });
    expect((await call(app, 'POST', `${base()}/${draft.id}/submit`, { token: alice, body: { expectedVersion: 2 } })).body.code).toBe('expense_claim_not_editable');
  });

  it('keeps an approved claim and its lines fixed in the database', async () => {
    const claim = (await data.owner.query('SELECT id FROM expense_claim WHERE legal_entity_id = $1 AND journal_id IS NOT NULL LIMIT 1', [T.entityId])).rows[0];
    expect(claim).toBeDefined();
    const refused = /^Expense claim .+ is posted: it cannot be changed$/;
    await expect(data.owner.query('UPDATE expense_claim SET total = total + 1 WHERE id = $1', [claim.id])).rejects.toThrow(refused);
    await expect(data.owner.query('UPDATE expense_claim_line SET amount = amount + 1 WHERE claim_id = $1', [claim.id])).rejects.toThrow(refused);
    await expect(data.owner.query('DELETE FROM expense_claim_line WHERE claim_id = $1', [claim.id])).rejects.toThrow(refused);
    // Paying it still moves it on.
    expect((await data.owner.query('UPDATE expense_claim SET version = version WHERE id = $1', [claim.id])).rowCount).toBe(1);
  });

  it('is not approved by anyone who changed it, even when someone else saved it last', async () => {
    const token = async (label: string, role: string) => (await login(app, (await data.user(label, { tenant: T, role })).email)).accessToken;
    const [dina, chief] = [await token('ec-dina', 'tenant_admin'), await token('ec-chief', 'chief_accountant')];
    const { id } = (await call(app, 'POST', base(), { token: alice, body: claim() })).body as { id: string };
    const { idempotencyKey: _key, ...draft } = claim();
    expect((await call(app, 'PUT', `${base()}/${id}`, { token: dina, body: { ...draft, expectedVersion: 1 } })).status).toBe(200);
    expect((await call(app, 'PUT', `${base()}/${id}`, { token: alice, body: { ...draft, expectedVersion: 2 } })).body.editedByIds).toHaveLength(2);
    expect((await call(app, 'POST', `${base()}/${id}/submit`, { token: alice, body: { expectedVersion: 3 } })).body.status).toBe('SUBMITTED');
    const waiting = async (who: string) => ((await call(app, 'GET', `/entities/${T.entityId}/approvals/waiting`, { token: who })).body.items as Array<{ id: string }>).some((i) => i.id === id);
    expect([await waiting(dina), await waiting(chief)]).toEqual([false, true]);
    expect((await call(app, 'POST', `${base()}/${id}/approve`, { token: dina, body: { expectedVersion: 4 } })).body.code).toBe('sod_own_expense_claim');
    expect((await call(app, 'POST', `${base()}/${id}/approve`, { token: chief, body: { expectedVersion: 4 } })).body.status).toBe('APPROVED');
  });
});
