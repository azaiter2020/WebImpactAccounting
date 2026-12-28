import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { TestData, call, integrationEnabled, login, startApp, type TestTenant } from '../../test/fixtures.js';
import { openByAge, requiredAllowance } from './credit-loss.js';

describe('expected credit loss allowance', () => {
  it('takes each age of open receivable at its rate, in the company currency at the invoice rate', () => {
    const open = openByAge([
      { dueDate: '2027-01-10', open: '200', exchangeRate: '1' },
      { dueDate: '2026-12-20', open: '100', exchangeRate: '10' },
      { dueDate: '2026-08-01', open: '500', exchangeRate: '1' },
      { dueDate: '2026-11-15', open: '33.33', exchangeRate: '1' },
    ], '2026-12-31');
    expect(open).toEqual({ current: '200.0000', days1to30: '1000.0000', days31to60: '33.3300', days61to90: '0.0000', over90: '500.0000' });
    expect(requiredAllowance(open, { current: '1', days1to30: '5', days31to60: '10', days61to90: '20', over90: '50' })).toEqual({
      byAge: { current: '2.0000', days1to30: '50.0000', days31to60: '3.3330', days61to90: '0.0000', over90: '250.0000' },
      total: '305.3330',
    });
  });
});

describe.skipIf(!integrationEnabled)('credit loss allowance runs', () => {
  let app: FastifyInstance;
  let data: TestData;
  let T: TestTenant;
  let clerk: string;
  let chief: string;
  let director: string;
  const accounts: Record<string, string> = {};
  let customerId: string;
  const invoices: string[] = [];

  const path = (p: string) => `/entities/${T.entityId}/${p}`;
  const invoice = async (invoiceDate: string, dueDate: string, amount: number) => {
    const res = await call(app, 'POST', path('ar-invoices'), {
      token: clerk,
      body: {
        customerId, invoiceNumber: `ECL-${randomUUID().slice(0, 8)}`, invoiceDate, dueDate, currency: 'USD',
        arAccountId: accounts['1100'], lines: [{ unitPrice: amount, accountId: accounts['4000'] }], idempotencyKey: randomUUID(),
      },
    });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect((await call(app, 'POST', path(`ar-invoices/${res.body.id}/post`), { token: director, body: {} })).status).toBe(200);
    invoices.push(res.body.id as string);
  };
  const rates = (over90 = '50') => ({ current: '1', days1to30: '5', days31to60: '10', days61to90: '20', over90 });
  const run = (body: Record<string, unknown>, token = chief) => call(app, 'POST', path('credit-loss-runs'), {
    token,
    body: { asOfDate: '2026-12-31', rates: rates(), allowanceAccountId: accounts['1190'], expenseAccountId: accounts['6500'], idempotencyKey: randomUUID(), ...body },
  });
  const journalLines = async (journalId: string) => (await data.owner.query(
    `SELECT a.code, l.debit_func::text AS debit, l.credit_func::text AS credit
     FROM journal_line l JOIN account a ON a.id = l.account_id WHERE l.journal_id = $1 ORDER BY l.line_number`, [journalId]
  )).rows;

  beforeAll(async () => {
    app = await startApp();
    data = new TestData();
    T = await data.tenant('credit-loss');
    const user = async (label: string, role: string) => data.user(label, { tenant: T, role });
    clerk = (await login(app, (await user('ecl-clerk', 'ar_clerk')).email)).accessToken;
    chief = (await login(app, (await user('ecl-chief', 'chief_accountant')).email)).accessToken;
    director = (await login(app, (await user('ecl-director', 'finance_director')).email)).accessToken;
    const calendar = (await data.owner.query('SELECT fiscal_calendar_id FROM period WHERE id = $1', [T.periodId])).rows[0].fiscal_calendar_id;
    await data.owner.query(
      `INSERT INTO period (fiscal_calendar_id, period_number, start_date, end_date, state) VALUES ($1, 8, '2026-08-01', '2026-08-31', 'OPEN')`, [calendar]);

    const coa = (await data.owner.query(
      `INSERT INTO chart_of_accounts (legal_entity_id, name) VALUES ($1, 'Credit loss test') RETURNING id`, [T.entityId]
    )).rows[0].id;
    for (const [code, type, balance, control] of [
      ['1100', 'ASSET', 'DEBIT', false], ['1150', 'ASSET', 'DEBIT', true], ['1190', 'ASSET', 'CREDIT', false],
      ['4000', 'REVENUE', 'CREDIT', false], ['6500', 'EXPENSE', 'DEBIT', false],
    ] as const) {
      accounts[code] = (await data.owner.query(
        `INSERT INTO account (chart_of_accounts_id, code, name_en, name_ar, account_type, normal_balance, active_from, is_control_account)
         VALUES ($1, $2, $2, $2, $3, $4, '2026-01-01', $5) RETURNING id`, [coa, code, type, balance, control]
      )).rows[0].id;
    }
    customerId = (await call(app, 'POST', path('customers'), {
      token: (await login(app, (await user('ecl-admin', 'tenant_admin')).email)).accessToken, body: { code: 'ECL', name: 'Customer ECL', accountId: accounts['1100'] },
    })).body.id as string;

    await invoice('2026-12-15', '2027-01-30', 200); // not yet due on 31 December
    await invoice('2026-12-01', '2026-12-20', 1000); // 11 days late
    await invoice('2026-08-01', '2026-09-01', 500); // 121 days late
  });

  afterAll(async () => {
    await data?.cleanup();
    await app?.close();
  });

  it('previews, then posts the allowance the ageing needs, then only the change', async () => {
    const preview = await run({ dryRun: true });
    expect(preview.status).toBe(200);
    expect(preview.body).toMatchObject({
      id: null, journalId: null,
      open: { current: '200.0000', days1to30: '1000.0000', days31to60: '0.0000', days61to90: '0.0000', over90: '500.0000' },
      allowance: { current: '2.0000', days1to30: '50.0000', over90: '250.0000' },
      requiredAllowance: '302.0000', previousAllowance: '0.0000', adjustment: '302.0000',
      allowanceAccount: { code: '1190' }, expenseAccount: { code: '6500' },
    });
    expect((await data.owner.query('SELECT count(*)::int AS n FROM credit_loss_run WHERE legal_entity_id = $1', [T.entityId])).rows[0].n).toBe(0);

    const key = randomUUID();
    const first = await run({ idempotencyKey: key, note: 'Rates from 2024-2026 losses' });
    expect(first.status).toBe(201);
    expect(first.body).toMatchObject({ requiredAllowance: '302.0000', previousAllowance: '0.0000', adjustment: '302.0000', note: 'Rates from 2024-2026 losses' });
    expect(await journalLines(first.body.journalId)).toEqual([
      { code: '6500', debit: '302.0000', credit: '0.0000' },
      { code: '1190', debit: '0.0000', credit: '302.0000' },
    ]);
    const again = await run({ idempotencyKey: key });
    expect(again.status).toBe(200);
    expect(again.body.id).toBe(first.body.id);

    // Less is needed: the difference comes back off the expense.
    const less = await run({ rates: rates('40') });
    expect(less.body).toMatchObject({ requiredAllowance: '252.0000', previousAllowance: '302.0000', adjustment: '-50.0000' });
    expect(await journalLines(less.body.journalId)).toEqual([
      { code: '1190', debit: '50.0000', credit: '0.0000' },
      { code: '6500', debit: '0.0000', credit: '50.0000' },
    ]);
    // Nothing changes: kept, with no journal.
    const same = await run({ rates: rates('40') });
    expect(same.status).toBe(201);
    expect(same.body).toMatchObject({ adjustment: '0.0000', journalId: null });

    expect((await run({ asOfDate: '2026-12-30' })).body).toMatchObject({ code: 'credit_loss_run_out_of_order', details: { day: '2026-12-31' } });
    const listed = await call(app, 'GET', path('credit-loss-runs'), { token: clerk });
    expect(listed.status).toBe(200);
    expect(listed.body.runs).toHaveLength(3);
    expect(listed.body.runs[2]).toMatchObject({ id: first.body.id, journalNumber: expect.any(String) });
  });

  it('refuses wrong accounts, rates out of range, and people who may not set it', async () => {
    expect((await run({ expenseAccountId: accounts['1190'] })).body.code).toBe('credit_loss_same_account');
    expect((await run({ allowanceAccountId: accounts['1150'] })).body).toMatchObject({ code: 'credit_loss_allowance_account', details: { account: '1150' } });
    expect((await run({ allowanceAccountId: accounts['6500'], expenseAccountId: accounts['4000'] })).body.code).toBe('credit_loss_allowance_account');
    expect((await run({ expenseAccountId: accounts['4000'] })).body).toMatchObject({ code: 'credit_loss_expense_account', details: { account: '4000' } });
    const tooHigh = await run({ rates: { ...rates(), over90: '100.5' } });
    expect(tooHigh.status).toBe(400);
    expect(tooHigh.body.code).toBe('validation_loss_rate');
    expect((await run({}, clerk)).status).toBe(403);
  });

  it('writes off a bad debt against the allowance: drafted by one person, posted by another, never more than is open', async () => {
    const late = invoices[2]!; // 500, 121 days late
    const writeOff = (body: Record<string, unknown>, token = chief, invoiceId = late) => call(app, 'POST', path(`ar-invoices/${invoiceId}/write-off`), {
      token, body: { writeOffDate: '2026-12-31', accountId: accounts['1190'], reason: 'Customer insolvent', idempotencyKey: randomUUID(), ...body },
    });
    expect((await writeOff({ amount: '500.01' })).body).toMatchObject({ code: 'write_off_exceeds_open', details: { open: '500.0000' } });
    expect((await writeOff({ accountId: accounts['4000'] })).body).toMatchObject({ code: 'write_off_account', details: { account: '4000' } });
    expect((await writeOff({ accountId: accounts['1150'] })).body.code).toBe('write_off_account');
    expect((await writeOff({}, clerk)).status).toBe(403);

    const key = randomUUID();
    const drafted = await writeOff({ idempotencyKey: key });
    expect(drafted.status).toBe(201);
    expect(drafted.body).toMatchObject({ creditNumber: expect.stringMatching(/^WO-ECL-/), status: 'DRAFT', writeOff: true });
    expect((await writeOff({ idempotencyKey: key })).status).toBe(200);
    expect((await writeOff({})).body.code).toBe('write_off_draft_waiting');

    const post = (token: string) => call(app, 'POST', path(`ar-credit-notes/${drafted.body.id}/post`), { token, body: {} });
    expect((await post(chief)).status).toBe(403);
    expect((await post(director)).status).toBe(200);
    const note = (await call(app, 'GET', path(`ar-credit-notes/${drafted.body.id}`), { token: clerk })).body;
    expect(note).toMatchObject({ writeOff: true, total: '500.0000', taxAmount: '0.0000', applied: '500.0000', leftOnAccount: '0.0000', status: 'POSTED' });
    const journal = (await data.owner.query('SELECT source FROM journal_header WHERE id = $1', [note.journalId])).rows[0];
    expect(journal.source).toBe('AR_WRITE_OFF');
    expect(await journalLines(note.journalId)).toEqual([
      { code: '1190', debit: '500.0000', credit: '0.0000' },
      { code: '1100', debit: '0.0000', credit: '500.0000' },
    ]);
    expect((await data.owner.query('SELECT status, paid_amount::text AS paid FROM ar_invoice WHERE id = $1', [late])).rows[0]).toEqual({ status: 'PAID', paid: '500.0000' });
    expect((await writeOff({})).body.code).toBe('write_off_nothing_open');

    // The receivables still agree with the ledger, and the next allowance run starts from what the write-off used.
    const recon = await call(app, 'GET', path('ar-ap-reconciliation?asOfDate=2026-12-31'), { token: director });
    expect(recon.status).toBe(200);
    expect(recon.body.ar).toMatchObject({ difference: '0.0000' });
    const next = await run({ rates: rates('40') });
    expect(next.body).toMatchObject({ open: { over90: '0.0000' }, requiredAllowance: '52.0000', previousAllowance: '-248.0000', adjustment: '300.0000' });
  });
});
