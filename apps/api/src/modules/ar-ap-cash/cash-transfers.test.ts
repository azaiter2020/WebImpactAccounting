import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { TestData, call, integrationEnabled, login, startApp, type TestTenant } from '../../test/fixtures.js';

/**
 * Transfers between the company's own cash and bank accounts. Before this,
 * cash banked or petty cash topped up could only be a manual journal, tied to
 * neither account.
 */
describe.skipIf(!integrationEnabled)('cash transfers', () => {
  let app: FastifyInstance;
  let data: TestData;
  let T: TestTenant;
  let admin: string;
  let adminId: string;
  let cashier: string;
  let clerk: string;
  const gl: Record<string, string> = {};
  const cash: Record<string, string> = {};

  const path = (rest: string) => `/entities/${T.entityId}/${rest}`;
  const transfer = (body: Record<string, unknown>, as = cashier) => call(app, 'POST', path('cash-transfers'), {
    token: as, body: { fromAccountId: cash.till, toAccountId: cash.bank, transferNumber: `TR-${randomUUID().slice(0, 6)}`, transferDate: '2026-12-10',
      amount: 100, idempotencyKey: randomUUID(), ...body },
  });

  beforeAll(async () => {
    app = await startApp();
    data = new TestData();
    T = await data.tenant('cash-xfer');
    const adminUser = await data.user('xfer-admin', { tenant: T, role: 'tenant_admin' });
    adminId = adminUser.id;
    admin = (await login(app, adminUser.email)).accessToken;
    cashier = (await login(app, (await data.user('xfer-cashier', { tenant: T, role: 'cashier' })).email)).accessToken;
    clerk = (await login(app, (await data.user('xfer-clerk', { tenant: T, role: 'ar_clerk' })).email)).accessToken;
    const coa = (await data.owner.query(`INSERT INTO chart_of_accounts (legal_entity_id, name) VALUES ($1, 'Cash') RETURNING id`, [T.entityId])).rows[0].id;
    for (const [key, code] of [['till', '1110'], ['bank', '1120'], ['eurA', '1130'], ['eurB', '1140']] as const) {
      gl[key] = (await data.owner.query(
        `INSERT INTO account (chart_of_accounts_id, code, name_en, name_ar, account_type, normal_balance, active_from)
         VALUES ($1, $2, $2, $2, 'ASSET', 'DEBIT', '2026-01-01') RETURNING id`,
        [coa, code]
      )).rows[0].id;
    }
    await data.owner.query(`INSERT INTO tenant_currency (tenant_id, currency_code) VALUES ($1, 'EUR') ON CONFLICT DO NOTHING`, [T.tenantId]);
    for (const [key, type, currency] of [['till', 'CASH', 'USD'], ['bank', 'BANK', 'USD'], ['eurA', 'BANK', 'EUR'], ['eurB', 'BANK', 'EUR']] as const) {
      const made = await call(app, 'POST', path('cash-accounts'), {
        token: admin, body: { code: key.toUpperCase(), name: key, accountType: type, currency, glAccountId: gl[key] },
      });
      expect(made.status, JSON.stringify(made.body)).toBe(201);
      cash[key] = made.body.id;
    }
  });

  afterAll(async () => {
    await data?.cleanup();
    await app?.close();
  });

  const journalLines = async (journalId: string) => (await data.owner.query(
    `SELECT account_id, debit_txn::text AS debit_txn, credit_txn::text AS credit_txn, debit_func::text AS debit_func, credit_func::text AS credit_func, currency
     FROM journal_line WHERE journal_id = $1 ORDER BY line_number`,
    [journalId]
  )).rows;

  it('moves money from one account to another as one posted journal, once per key', async () => {
    const key = randomUUID();
    const made = await transfer({ transferNumber: 'TR-1', amount: 250.5, reference: 'DEP-7', idempotencyKey: key });
    expect(made.status, JSON.stringify(made.body)).toBe(201);
    expect(made.body.exchangeRate).toBe('1.00000000');
    const header = (await data.owner.query('SELECT status, source FROM journal_header WHERE id = $1', [made.body.journalId])).rows[0];
    expect(header).toEqual({ status: 'POSTED', source: 'CASH_TRANSFER' });
    expect(await journalLines(made.body.journalId)).toEqual([
      { account_id: gl.bank, debit_txn: '250.500000', credit_txn: null, debit_func: '250.5000', credit_func: '0.0000', currency: 'USD' },
      { account_id: gl.till, debit_txn: null, credit_txn: '250.500000', debit_func: '0.0000', credit_func: '250.5000', currency: 'USD' },
    ]);

    const again = await transfer({ transferNumber: 'TR-1', amount: 250.5, idempotencyKey: key });
    expect(again.status).toBe(200);
    expect(again.body.id).toBe(made.body.id);
    expect((await transfer({ transferNumber: 'TR-1' })).body).toMatchObject({ code: 'transfer_number_used', details: { number: 'TR-1' } });

    // Out of the till, into the bank: both accounts show it.
    const till = (await call(app, 'GET', path(`cash-accounts/${cash.till}/activity`), { token: cashier })).body;
    expect(till).toMatchObject({ totalIn: '0', totalOut: '250.5000', closing: '-250.5000' });
    expect(till.entries[0]).toMatchObject({ kind: 'transfer_out', number: 'TR-1', partyName: 'BANK bank', reference: 'DEP-7', journalId: made.body.journalId });
    const bank = (await call(app, 'GET', path(`cash-accounts/${cash.bank}/activity`), { token: cashier })).body;
    expect(bank).toMatchObject({ totalIn: '250.5000', closing: '250.5000' });
    expect(bank.entries[0]).toMatchObject({ kind: 'transfer_in', partyName: 'TILL till' });

    const listed = (await call(app, 'GET', path('cash-transfers'), { token: cashier })).body.transfers;
    expect(listed.find((t: { id: string }) => t.id === made.body.id)).toMatchObject({
      number: 'TR-1', amount: '250.5000', currency: 'USD', from: { code: 'TILL' }, to: { code: 'BANK' }, reference: 'DEP-7',
    });
    // One transfer, for its printed voucher: who recorded it is named.
    const one = await call(app, 'GET', path(`cash-transfers/${made.body.id}`), { token: cashier });
    expect(one.status).toBe(200);
    expect(one.body).toMatchObject({ id: made.body.id, number: 'TR-1', from: { code: 'TILL' }, to: { code: 'BANK' }, journalId: made.body.journalId });
    expect(one.body.createdByName).toMatch(/@/);
    expect((await call(app, 'GET', path(`cash-transfers/${randomUUID()}`), { token: cashier })).status).toBe(404);
    expect((await call(app, 'GET', path(`cash-transfers/${made.body.id}`), { token: clerk })).status).toBe(403);

    // The bank's advice can be attached to the transfer, and stays with it; the register names it by number.
    const advice = (await data.owner.query(
      `INSERT INTO attachment (tenant_id, legal_entity_id, owner_type, owner_id, file_name, file_size, mime_type, storage_key, checksum, uploaded_by)
       VALUES ($1, $2, 'cash_transaction', $3, 'advice.pdf', 10, 'application/pdf', $4, repeat('c', 64), $5) RETURNING id`,
      [T.tenantId, T.entityId, made.body.id, `${T.tenantId}/transfer-test/advice.pdf`, adminId])).rows[0].id;
    expect((await call(app, 'DELETE', path(`attachments/${advice}`), { token: admin })).body).toMatchObject({ code: 'attachment_fixed_kind' });
    expect((await call(app, 'GET', path('attachments/register?ownerType=cash_transaction'), { token: admin })).body.attachments)
      .toEqual([expect.objectContaining({ id: advice, reference: 'TR-1' })]);
    await data.owner.query('DELETE FROM attachment WHERE id = $1', [advice]);
  });

  it('keeps a posted transfer fixed in the database', async () => {
    const posted = (await data.owner.query(
      'SELECT id FROM cash_transaction WHERE legal_entity_id = $1 AND journal_id IS NOT NULL LIMIT 1', [T.entityId])).rows[0];
    expect(posted).toBeDefined();
    const refused = /^Cash transaction .+ is posted: it cannot be changed$/;
    await expect(data.owner.query('UPDATE cash_transaction SET amount = amount + 1 WHERE id = $1', [posted.id])).rejects.toThrow(refused);
    await expect(data.owner.query("UPDATE cash_transaction SET transaction_date = '2026-01-01' WHERE id = $1", [posted.id])).rejects.toThrow(refused);
  });

  it('keeps a foreign-currency transfer at the rate it states, and never picks one', async () => {
    const missing = await transfer({ fromAccountId: cash.eurA, toAccountId: cash.eurB });
    expect(missing.status).toBe(422);
    expect(missing.body).toMatchObject({ code: 'missing_rate', details: { currency: 'EUR', baseCurrency: 'USD' } });
    const made = await transfer({ fromAccountId: cash.eurA, toAccountId: cash.eurB, amount: 40, exchangeRate: 1.1 });
    expect(made.status, JSON.stringify(made.body)).toBe(201);
    const lines = await journalLines(made.body.journalId);
    expect(lines.map((l) => [l.debit_func, l.credit_func, l.currency])).toEqual([['44.0000', '0.0000', 'EUR'], ['0.0000', '44.0000', 'EUR']]);
  });

  it('keeps the recorded rate a transfer names', async () => {
    const rateId = (await data.owner.query(
      `INSERT INTO exchange_rate (tenant_id, from_currency, to_currency, rate_type, rate, effective_at, source)
       VALUES ($1, 'EUR', 'USD', 'SPOT', 1.2, '2026-12-01', 'test') RETURNING id`, [T.tenantId])).rows[0].id as string;
    const made = await transfer({ fromAccountId: cash.eurA, toAccountId: cash.eurB, amount: 10, exchangeRate: 1.2, exchangeRateId: rateId });
    expect(made.status, JSON.stringify(made.body)).toBe(201);
    const refused = await call(app, 'DELETE', `/exchange-rates/${rateId}`, { token: admin });
    expect([refused.status, refused.body?.code]).toEqual([409, 'rate_used']);
  });

  it('refuses what is not a transfer between two active accounts of one currency', async () => {
    expect((await transfer({ toAccountId: cash.till })).body.code).toBe('cash_transfer_same_account');
    expect((await transfer({ toAccountId: cash.eurA, exchangeRate: 1.1 })).body).toMatchObject({
      code: 'cash_transfer_currency', details: { from: 'TILL', fromCurrency: 'USD', to: 'EURA', toCurrency: 'EUR' },
    });
    expect((await transfer({ toAccountId: randomUUID() })).status).toBe(404);
    expect((await transfer({ transferDate: '2019-01-01' })).body.code).toBe('period_missing_on');
    expect((await transfer({}, clerk)).status).toBe(403);
    expect((await call(app, 'GET', path('cash-transfers'), { token: clerk })).status).toBe(403);

    await call(app, 'PATCH', path(`cash-accounts/${cash.bank}`), { token: admin, body: { isActive: false } });
    const retired = await transfer({});
    expect(retired.body).toMatchObject({ code: 'cash_account_inactive', details: { account: 'BANK' } });
    await call(app, 'PATCH', path(`cash-accounts/${cash.bank}`), { token: admin, body: { isActive: true } });
  });
});
