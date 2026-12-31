import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { TestData, call, integrationEnabled, login, startApp, type TestTenant } from '../../test/fixtures.js';

/**
 * Employee advances: approved by someone else, paid out of a bank account, then set against the
 * employee's expense claims when those are paid, the rest of a claim paid in cash.
 */
describe.skipIf(!integrationEnabled)('employee advances', () => {
  let app: FastifyInstance;
  let data: TestData;
  let T: TestTenant;
  let alice: string; // tenant_admin: prepares
  let bob: string; // chief_accountant: approves and pays
  const acc: Record<string, string> = {};
  let rana: string;
  let karim: string;
  let bank: string;

  const path = (p: string) => `/entities/${T.entityId}/${p}`;

  beforeAll(async () => {
    app = await startApp();
    data = new TestData();
    T = await data.tenant('advances');
    alice = (await login(app, (await data.user('ea-alice', { tenant: T, role: 'tenant_admin' })).email)).accessToken;
    bob = (await login(app, (await data.user('ea-bob', { tenant: T, role: 'chief_accountant' })).email)).accessToken;
    const coa = (await data.owner.query(`INSERT INTO chart_of_accounts (legal_entity_id, name) VALUES ($1, 'Advances test') RETURNING id`, [T.entityId])).rows[0].id;
    for (const [key, code, type, normal] of [
      ['bank', '1110', 'ASSET', 'DEBIT'], ['advances', '1450', 'ASSET', 'DEBIT'], ['travel', '6300', 'EXPENSE', 'DEBIT'], ['claims', '2150', 'LIABILITY', 'CREDIT'],
    ] as const) {
      acc[key] = (await data.owner.query(
        `INSERT INTO account (chart_of_accounts_id, code, name_en, name_ar, account_type, normal_balance, active_from)
         VALUES ($1, $2, $2, $2, $3, $4, '2026-01-01') RETURNING id`, [coa, code, type, normal]
      )).rows[0].id;
    }
    const person = (number: string, first: string) => data.owner.query(
      `INSERT INTO payroll_employee (tenant_id, legal_entity_id, employee_number, first_name, last_name, contract_start_date)
       VALUES ($1, $2, $3, $4, 'Haddad', '2026-01-01') RETURNING id`, [T.tenantId, T.entityId, number, first]
    ).then((r) => r.rows[0].id as string);
    rana = await person('E-1', 'Rana');
    karim = await person('E-2', 'Karim');
    bank = (await data.owner.query(
      `INSERT INTO cash_account (tenant_id, legal_entity_id, code, name, account_type, currency, gl_account_id)
       VALUES ($1, $2, 'BANK', 'BANK', 'BANK', 'USD', $3) RETURNING id`, [T.tenantId, T.entityId, acc.bank]
    )).rows[0].id;
  });

  afterAll(async () => {
    await data?.cleanup();
    await app?.close();
  });

  const advance = (extra: Record<string, unknown> = {}) => ({
    employeeId: rana, advanceDate: '2026-12-01', description: 'Site trip float', advanceAccountId: acc.advances, amount: '300', idempotencyKey: randomUUID(), ...extra,
  });
  const lines = (journalId: string) => data.owner.query(
    `SELECT a.code, l.debit_func::text AS debit, l.credit_func::text AS credit, l.employee_id
     FROM journal_line l JOIN account a ON a.id = l.account_id WHERE l.journal_id = $1 ORDER BY l.line_number`, [journalId]
  ).then((r) => r.rows);
  /** A claim for the employee, submitted by alice and approved by bob: its version, ready to pay. */
  const approvedClaim = async (amount: string, employeeId = rana) => {
    const created = (await call(app, 'POST', path('expense-claims'), {
      token: alice,
      body: {
        employeeId, claimDate: '2026-12-10', description: 'Trip', payableAccountId: acc.claims, idempotencyKey: randomUUID(),
        lines: [{ expenseDate: '2026-12-05', accountId: acc.travel, description: 'Hotel', amount }],
      },
    })).body;
    await call(app, 'POST', path(`expense-claims/${created.id}/submit`), { token: alice, body: { expectedVersion: 1 } });
    const approved = await call(app, 'POST', path(`expense-claims/${created.id}/approve`), { token: bob, body: { expectedVersion: 2 } });
    expect(approved.status, JSON.stringify(approved.body)).toBe(200);
    return approved.body as { id: string; version: number; journalId: string };
  };

  let ea: { id: string; version: number };

  it('is approved by someone else and paid out of the bank to the employee', async () => {
    const wrong = await call(app, 'POST', path('employee-advances'), { token: alice, body: advance({ advanceAccountId: acc.claims }) });
    expect(wrong.body).toMatchObject({ code: 'employee_advance_account_type', details: { account: '2150', type: 'LIABILITY' } });

    const created = await call(app, 'POST', path('employee-advances'), { token: alice, body: advance() });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    expect(created.body).toMatchObject({ number: 'EA-000001', status: 'DRAFT', amount: '300.0000', open: '300.0000', employeeName: 'Rana Haddad' });
    const id = created.body.id as string;
    const inbox = async (token: string) => ((await call(app, 'GET', path('approvals/waiting'), { token })).body.items ?? []).filter((i: { id: string }) => i.id === id);
    expect(await inbox(bob)).toMatchObject([{ kind: 'employee_advance', reference: 'EA-000001', amount: '300.0000' }]);
    expect(await inbox(alice)).toEqual([]);
    expect((await call(app, 'POST', path(`employee-advances/${id}/approve`), { token: alice, body: { expectedVersion: 1 } })).body.code).toBe('sod_own_employee_advance');
    await expect(data.owner.query(`UPDATE employee_advance SET status = 'APPROVED', approved_by = created_by WHERE id = $1`, [id])).rejects.toThrow(/employee_advance_approver/);
    expect((await call(app, 'POST', path(`employee-advances/${id}/pay`), {
      token: bob, body: { expectedVersion: 1, cashAccountId: bank, date: '2026-12-01', paymentNumber: 'ADV-1', idempotencyKey: randomUUID() },
    })).body.code).toBe('employee_advance_not_approved');
    const approved = (await call(app, 'POST', path(`employee-advances/${id}/approve`), { token: bob, body: { expectedVersion: 1 } })).body;
    expect(approved.status).toBe('APPROVED');

    // Approved and not paid: due out on its date.
    const forecast = (await call(app, 'GET', path('reports/cash-forecast?asOf=2026-11-28&weeks=1'), { token: alice })).body;
    expect(forecast.buckets[1]).toMatchObject({ claims: '300.0000' });

    const key = randomUUID();
    const pay = () => call(app, 'POST', path(`employee-advances/${id}/pay`), {
      token: bob, body: { expectedVersion: approved.version, cashAccountId: bank, date: '2026-12-01', paymentNumber: 'ADV-1', idempotencyKey: key },
    });
    const paid = await pay();
    expect(paid.status, JSON.stringify(paid.body)).toBe(201);
    expect(paid.body).toMatchObject({ status: 'PAID', payment: { number: 'ADV-1', date: '2026-12-01' } });
    expect((await pay()).status).toBe(200);
    expect(await lines(paid.body.payment.journalId)).toEqual([
      { code: '1450', debit: '300.0000', credit: '0.0000', employee_id: rana },
      { code: '1110', debit: '0.0000', credit: '300.0000', employee_id: null },
    ]);
    const activity = (await call(app, 'GET', path(`cash-accounts/${bank}/activity`), { token: alice })).body;
    expect(activity.entries).toEqual([expect.objectContaining({ kind: 'advance_out', number: 'ADV-1', paymentMethod: 'ADVANCE', partyName: 'Rana Haddad' })]);
    expect((await call(app, 'GET', path(`employee-advances?employeeId=${rana}&open=true`), { token: alice })).body.advances.map((a: { number: string }) => a.number)).toEqual(['EA-000001']);
    ea = paid.body;
  });

  it('is set against the employee’s claims: first wholly, then with the rest of a claim paid in cash', async () => {
    const small = await approvedClaim('65.5');
    const pay = (claimId: string, version: number, body: Record<string, unknown>) => call(app, 'POST', path(`expense-claims/${claimId}/pay`), {
      token: bob, body: { expectedVersion: version, date: '2026-12-12', idempotencyKey: randomUUID(), ...body },
    });
    expect((await pay(small.id, small.version, { advances: [{ advanceId: ea.id, amount: '400' }] })).body)
      .toMatchObject({ code: 'expense_claim_advance_exceeds', details: { number: 'EA-000001', open: '300.0000' } });
    expect((await pay(small.id, small.version, { advances: [{ advanceId: ea.id, amount: '100' }] })).body.code).toBe('expense_claim_advances_exceed');
    expect((await pay(small.id, small.version, { advances: [{ advanceId: ea.id, amount: '60' }] })).body)
      .toMatchObject({ code: 'claim_payment_cash_needed', details: { amount: '5.5000' } });
    const karimClaim = await approvedClaim('10', karim);
    expect((await pay(karimClaim.id, karimClaim.version, { advances: [{ advanceId: ea.id, amount: '10' }] })).body.code).toBe('expense_claim_advance_not_open');

    const covered = await pay(small.id, small.version, { advances: [{ advanceId: ea.id, amount: '65.5' }] });
    expect(covered.status, JSON.stringify(covered.body)).toBe(201);
    expect(covered.body).toMatchObject({ status: 'PAID', payment: null, paidDate: '2026-12-12', advanceApplied: '65.5000', advances: [{ number: 'EA-000001', amount: '65.5000' }] });
    expect(await lines(covered.body.settlementJournalId)).toEqual([
      { code: '2150', debit: '65.5000', credit: '0.0000', employee_id: rana },
      { code: '1450', debit: '0.0000', credit: '65.5000', employee_id: rana },
    ]);
    expect((await call(app, 'GET', path(`employee-advances/${ea.id}`), { token: alice })).body)
      .toMatchObject({ status: 'PAID', settled: '65.5000', open: '234.5000', claims: [{ number: 'EC-000001', amount: '65.5000' }] });

    // A larger claim uses what is left of the advance, and the rest goes out of the bank.
    const big = await approvedClaim('300');
    // Its forecast nets the claim against the advance still open: 300 - 234.50.
    const forecast = (await call(app, 'GET', path('reports/cash-forecast?asOf=2026-12-20&weeks=1'), { token: alice })).body;
    expect(forecast.buckets[0]).toMatchObject({ claims: '75.5000' });
    const mixed = await pay(big.id, big.version, { advances: [{ advanceId: ea.id, amount: '234.5' }], cashAccountId: bank, paymentNumber: 'EC-PAY-1' });
    expect(mixed.status, JSON.stringify(mixed.body)).toBe(201);
    expect(mixed.body).toMatchObject({ status: 'PAID', advanceApplied: '234.5000', payment: { number: 'EC-PAY-1' } });
    expect(await lines(mixed.body.settlementJournalId)).toEqual([
      { code: '2150', debit: '300.0000', credit: '0.0000', employee_id: rana },
      { code: '1450', debit: '0.0000', credit: '234.5000', employee_id: rana },
      { code: '1110', debit: '0.0000', credit: '65.5000', employee_id: null },
    ]);
    expect((await data.owner.query('SELECT amount::text FROM cash_transaction WHERE id = $1', [mixed.body.payment.id])).rows[0].amount).toBe('65.5000');
    expect((await call(app, 'GET', path(`employee-advances/${ea.id}`), { token: alice })).body).toMatchObject({ status: 'SETTLED', open: '0.0000' });
    expect((await call(app, 'GET', path(`employee-advances?open=true`), { token: alice })).body.advances).toEqual([]);
  });

  it('takes back in cash what the employee did not spend, part of it used by a claim', async () => {
    const created = (await call(app, 'POST', path('employee-advances'), { token: alice, body: advance({ amount: '100', advanceDate: '2026-12-02' }) })).body;
    const approved = (await call(app, 'POST', path(`employee-advances/${created.id}/approve`), { token: bob, body: { expectedVersion: 1 } })).body;
    const paid = (await call(app, 'POST', path(`employee-advances/${created.id}/pay`), {
      token: bob, body: { expectedVersion: approved.version, cashAccountId: bank, date: '2026-12-02', paymentNumber: 'ADV-2', idempotencyKey: randomUUID() },
    })).body;
    const claim = await approvedClaim('60');
    const used = await call(app, 'POST', path(`expense-claims/${claim.id}/pay`), {
      token: bob, body: { expectedVersion: claim.version, date: '2026-12-12', idempotencyKey: randomUUID(), advances: [{ advanceId: created.id, amount: '60' }] },
    });
    expect(used.status, JSON.stringify(used.body)).toBe(201);
    const version = (await call(app, 'GET', path(`employee-advances/${created.id}`), { token: alice })).body.version as number;
    const back = (body: Record<string, unknown>) => call(app, 'POST', path(`employee-advances/${created.id}/return`), {
      token: bob, body: { expectedVersion: version, cashAccountId: bank, date: '2026-12-15', receiptNumber: 'ADV-BACK-1', idempotencyKey: randomUUID(), ...body },
    });
    expect((await back({ amount: '40.01' })).body).toMatchObject({ code: 'employee_advance_return_exceeds', details: { number: 'EA-000002', open: '40.0000' } });
    expect((await back({ amount: '10', date: '2026-12-01' })).body).toMatchObject({ code: 'employee_advance_returned_early', details: { date: '2026-12-02' } });
    expect((await back({ amount: '10', receiptNumber: 'ADV-2' })).body.code).toBe('claim_payment_number_used');

    const key = randomUUID();
    const first = await back({ amount: '15', idempotencyKey: key });
    expect(first.status, JSON.stringify(first.body)).toBe(201);
    expect(first.body).toMatchObject({ status: 'PAID', settled: '60.0000', returned: '15.0000', open: '25.0000', returns: [{ number: 'ADV-BACK-1', amount: '15.0000' }] });
    expect((await back({ amount: '15', idempotencyKey: key })).status).toBe(200);
    expect(await lines(first.body.returns[0].journalId)).toEqual([
      { code: '1110', debit: '15.0000', credit: '0.0000', employee_id: null },
      { code: '1450', debit: '0.0000', credit: '15.0000', employee_id: rana },
    ]);
    expect((await back({ amount: '25' })).body.code).toBe('employee_advance_changed');
    const rest = await call(app, 'POST', path(`employee-advances/${created.id}/return`), {
      token: bob, body: { expectedVersion: first.body.version, cashAccountId: bank, date: '2026-12-16', receiptNumber: 'ADV-BACK-2', amount: '25', idempotencyKey: randomUUID() },
    });
    expect(rest.body).toMatchObject({ status: 'SETTLED', returned: '40.0000', open: '0.0000' });
    expect((await back({ amount: '1' })).body.code).toBe('employee_advance_not_open');

    const activity = (await call(app, 'GET', path(`cash-accounts/${bank}/activity?from=2026-12-15`), { token: alice })).body;
    expect(activity.entries.filter((e: { kind: string }) => e.kind === 'advance_in')).toEqual([
      expect.objectContaining({ number: 'ADV-BACK-2', amount: '25.0000' }),
      expect.objectContaining({ number: 'ADV-BACK-1', paymentMethod: 'ADVANCE_RETURN', partyName: 'Rana Haddad', amount: '15.0000' }),
    ]);
    void paid;
  });

  it('can be cancelled before it is paid', async () => {
    const draft = (await call(app, 'POST', path('employee-advances'), { token: alice, body: advance() })).body;
    const cancelled = await call(app, 'POST', path(`employee-advances/${draft.id}/cancel`), { token: alice, body: { expectedVersion: 1 } });
    expect(cancelled.body).toMatchObject({ status: 'CANCELLED' });
    expect((await call(app, 'POST', path(`employee-advances/${ea.id}/cancel`), { token: alice, body: { expectedVersion: 99 } })).body.code).toBe('employee_advance_not_cancellable');
  });

  it('shows what each employee owes and is owed, from the ledger, with a statement', async () => {
    // A journal and its reversal cancel out for Karim, here and in his clearance below.
    await data.reversedPair(T, '2026-12-20', [[acc.advances!, 70, 0, karim], [acc.bank!, 0, 70]]);
    // Rana's advances are all used or handed back and her claims paid; Karim's claim is approved and unpaid.
    const now = (await call(app, 'GET', path('employee-balances'), { token: alice })).body;
    expect(now.employees).toEqual([expect.objectContaining({ name: 'Karim Haddad', owes: '0.0000', owed: '10.0000', net: '-10.0000' })]);
    expect(now.totals).toEqual({ owes: '0.0000', owed: '10.0000', net: '-10.0000' });
    // On the day the first advance went out, Rana owed all of it.
    const then = (await call(app, 'GET', path('employee-balances?asOf=2026-12-01'), { token: alice })).body;
    expect(then.employees).toEqual([expect.objectContaining({ name: 'Rana Haddad', owes: '300.0000', owed: '0.0000', net: '300.0000' })]);

    const statement = (await call(app, 'GET', path(`employee-balances/${rana}?from=2026-12-02`), { token: alice })).body;
    expect(statement).toMatchObject({ employee: { name: 'Rana Haddad' }, broughtForward: '300.0000', closing: '0.0000' });
    expect(statement.lines[0]).toMatchObject({ date: '2026-12-02', source: 'EMPLOYEE_ADVANCE', debit: '100.0000', balance: '400.0000', account: { code: '1450' } });
    expect(statement.lines.at(-1).balance).toBe('0.0000');
    expect((await call(app, 'GET', path(`employee-balances/${rana}?from=2026-12-10&to=2026-12-01`), { token: alice })).body.code).toBe('validation_date_range');
    expect((await call(app, 'GET', path(`employee-balances/${randomUUID()}`), { token: alice })).status).toBe(404);
  });
  it('carries an instalment agreed while it is a draft, never more than the advance', async () => {
    const over = await call(app, 'POST', path('employee-advances'), { token: alice, body: advance({ instalment: '301' }) });
    expect(over.body).toMatchObject({ code: 'employee_advance_instalment_exceeds', details: { instalment: '301', amount: '300' } });
    const draft = await call(app, 'POST', path('employee-advances'), { token: alice, body: advance({ instalment: '100' }) });
    expect(draft.status, JSON.stringify(draft.body)).toBe(201);
    expect(draft.body.instalment).toBe('100.0000');
    const listed = (await call(app, 'GET', path(`employee-advances?employeeId=${rana}`), { token: alice })).body.advances.find((a: { id: string }) => a.id === draft.body.id);
    expect(listed.instalment).toBe('100.0000');
    const { idempotencyKey: _key, ...body } = advance();
    const cleared = await call(app, 'PUT', path(`employee-advances/${draft.body.id}`), { token: alice, body: { ...body, instalment: null, expectedVersion: 1 } });
    expect(cleared.body).toMatchObject({ instalment: null, version: 2 });
    await expect(data.owner.query('UPDATE employee_advance SET instalment = 0 WHERE id = $1', [draft.body.id])).rejects.toThrow(/employee_advance_instalment_range/);
    await call(app, 'POST', path(`employee-advances/${draft.body.id}/cancel`), { token: alice, body: { expectedVersion: 2 } });
  });
  it('lists what is outstanding with an employee before they leave', async () => {
    const clearance = (id: string) => call(app, 'GET', path(`payroll-employees/${id}/clearance`), { token: alice });
    // Karim's claim is approved and not paid back: owed to him.
    const karimNow = (await clearance(karim)).body;
    expect(karimNow).toMatchObject({ assets: [], advances: [], balance: { owes: '0.0000', owed: '10.0000' }, clear: false });
    expect(karimNow.claims).toEqual([expect.objectContaining({ status: 'APPROVED', amount: '10.0000' })]);
    // Rana's advances are used up or handed back, her claims paid: nothing left.
    expect((await clearance(rana)).body).toMatchObject({ assets: [], advances: [], claims: [], clear: true });
    // An advance waiting for approval is outstanding too.
    const draft = (await call(app, 'POST', path('employee-advances'), { token: alice, body: advance() })).body;
    expect((await clearance(rana)).body).toMatchObject({ advances: [{ number: draft.number, status: 'DRAFT', open: '300.0000' }], clear: false });
    await call(app, 'POST', path(`employee-advances/${draft.id}/cancel`), { token: alice, body: { expectedVersion: 1 } });
    expect((await clearance(randomUUID())).status).toBe(404);
  });

  it('numbers employee cash from the company\'s series when the number is left empty', async () => {
    const created = (await call(app, 'POST', path('employee-advances'), { token: alice, body: advance({ employeeId: karim, amount: '50', advanceDate: '2026-12-03' }) })).body;
    const approved = (await call(app, 'POST', path(`employee-advances/${created.id}/approve`), { token: bob, body: { expectedVersion: 1 } })).body;
    const pay = (key = randomUUID()) => call(app, 'POST', path(`employee-advances/${created.id}/pay`), {
      token: bob, body: { expectedVersion: approved.version, cashAccountId: bank, date: '2026-12-03', idempotencyKey: key },
    });
    await call(app, 'DELETE', `/entities/${T.entityId}/document-series/EMPLOYEE_CASH`, { token: alice });
    expect((await pay()).body.code).toBe('payment_number_needed');
    const set = await call(app, 'PUT', path('document-series/EMPLOYEE_CASH'), { token: alice, body: { prefix: 'EP-', nextNumber: 1, digits: 3 } });
    expect(set.status, JSON.stringify(set.body)).toBe(200);
    const key = randomUUID();
    const paid = await pay(key);
    expect(paid.status, JSON.stringify(paid.body)).toBe(201);
    expect(paid.body.payment.number).toBe('EP-001');
    expect((await pay(key)).body.payment.number).toBe('EP-001');

    const back = await call(app, 'POST', path(`employee-advances/${created.id}/return`), {
      token: bob, body: { expectedVersion: paid.body.version, cashAccountId: bank, date: '2026-12-04', amount: '20', idempotencyKey: randomUUID() },
    });
    expect(back.status, JSON.stringify(back.body)).toBe(201);
    expect(back.body.returns).toEqual([expect.objectContaining({ number: 'EP-002', amount: '20.0000' })]);

    const claim = await approvedClaim('12', karim);
    const settled = await call(app, 'POST', path(`expense-claims/${claim.id}/pay`), {
      token: bob, body: { expectedVersion: claim.version, date: '2026-12-12', cashAccountId: bank, idempotencyKey: randomUUID() },
    });
    expect(settled.status, JSON.stringify(settled.body)).toBe(201);
    expect(settled.body.payment.number).toBe('EP-003');
  });

  it('is not approved by anyone who changed it, even when someone else saved it last', async () => {
    const dina = (await login(app, (await data.user('ea-dina', { tenant: T, role: 'tenant_admin' })).email)).accessToken;
    const { idempotencyKey, ...draft } = advance({ description: 'Shared draft' });
    const { id } = (await call(app, 'POST', path('employee-advances'), { token: alice, body: { ...draft, idempotencyKey } })).body as { id: string };
    expect((await call(app, 'PUT', path(`employee-advances/${id}`), { token: dina, body: { ...draft, expectedVersion: 1 } })).status).toBe(200);
    expect((await call(app, 'PUT', path(`employee-advances/${id}`), { token: alice, body: { ...draft, expectedVersion: 2 } })).body.editedByIds).toHaveLength(2);
    const waiting = async (token: string) => ((await call(app, 'GET', path('approvals/waiting'), { token })).body.items as Array<{ id: string }>).some((i) => i.id === id);
    expect([await waiting(dina), await waiting(bob)]).toEqual([false, true]);
    expect((await call(app, 'POST', path(`employee-advances/${id}/approve`), { token: dina, body: { expectedVersion: 3 } })).body.code).toBe('sod_own_employee_advance');
    expect((await call(app, 'POST', path(`employee-advances/${id}/approve`), { token: bob, body: { expectedVersion: 3 } })).body.status).toBe('APPROVED');
    expect((await call(app, 'POST', path(`employee-advances/${id}/cancel`), { token: alice, body: { expectedVersion: 4 } })).body.status).toBe('CANCELLED');
  });
});
