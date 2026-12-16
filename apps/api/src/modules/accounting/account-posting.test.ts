import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { TestData, call, journalAction, integrationEnabled, login, startApp, type TestTenant } from '../../test/fixtures.js';

/**
 * An account takes postings only while active, not blocked, within its dates and in its
 * currency, whichever path posts: checked on manual journals, and by the database
 * (migration 20261214210000) for every journal that becomes POSTED.
 */
describe.skipIf(!integrationEnabled)('posting only to accounts that can take it', () => {
  let app: FastifyInstance;
  let data: TestData;
  let T: TestTenant;
  let alice: string;
  let bob: string;
  let cash: string;
  let expense: string;
  let revenue: string;
  let periodId: string;
  let aliceId: string;

  beforeAll(async () => {
    app = await startApp();
    data = new TestData();
    T = await data.tenant('acct-posting');
    const token = async (label: string) => {
      const user = await data.user(label, { tenant: T, role: 'tenant_admin' });
      if (label === 'ap-alice') aliceId = user.id;
      return (await login(app, user.email)).accessToken;
    };
    alice = await token('ap-alice');
    bob = await token('ap-bob');
    const coa = (await data.owner.query(
      `INSERT INTO chart_of_accounts (legal_entity_id, name) VALUES ($1, 'Account posting test') RETURNING id`, [T.entityId]
    )).rows[0].id;
    const account = async (code: string, type: string, normal: string) => (await data.owner.query(
      `INSERT INTO account (chart_of_accounts_id, code, name_en, name_ar, account_type, normal_balance, active_from)
       VALUES ($1, $2, $2, $2, $3, $4, '2026-01-01') RETURNING id`,
      [coa, code, type, normal]
    )).rows[0].id as string;
    cash = await account('1000', 'ASSET', 'DEBIT');
    expense = await account('6000', 'EXPENSE', 'DEBIT');
    revenue = await account('4000', 'REVENUE', 'CREDIT');
    periodId = (await data.owner.query(
      `SELECT p.id FROM period p JOIN fiscal_calendar c ON c.id = p.fiscal_calendar_id
       WHERE c.legal_entity_id = $1 AND '2026-12-10' BETWEEN p.start_date AND p.end_date`, [T.entityId]
    )).rows[0].id;
  });

  afterAll(async () => {
    await data?.cleanup();
    await app?.close();
  });

  const reset = () => data.owner.query(
    `UPDATE account SET is_active = true, blocked_for_posting = false, active_to = NULL, currency_restriction = NULL WHERE id = ANY($1)`,
    [[cash, expense, revenue]]
  );
  const setAccount = (id: string, change: string) => data.owner.query(`UPDATE account SET ${change} WHERE id = $1`, [id]);

  /** A draft: DR expense 100, CR cash 100 (in USD). */
  const draft = (accountingDate = '2026-12-10') => call(app, 'POST', `/entities/${T.entityId}/journals`, {
    token: alice,
    body: {
      accountingDate, transactionCurrency: 'USD', exchangeRate: 1, description: 'posting test', idempotencyKey: randomUUID(),
      lines: [[expense, 100, 0], [cash, 0, 100]].map(([accountId, debitFunc, creditFunc]) => ({
        accountId, debitFunc, creditFunc, currency: 'USD', exchangeRate: 1, description: 'line',
      })),
    },
  });
  const submitAndApprove = async (id: string) => {
    expect((await journalAction(app, data, id, 'submit', alice)).status).toBe(200);
    expect((await journalAction(app, data, id, 'approve', bob)).status).toBe(200);
  };

  it('names the account by code when a manual journal is refused', async () => {
    await reset();
    await setAccount(expense, 'is_active = false');
    expect((await draft()).body.error).toBe('Account 6000 is inactive');
    await reset();
    await setAccount(expense, 'blocked_for_posting = true');
    expect((await draft()).body).toEqual({ error: 'Account 6000 is blocked for posting', code: 'account_blocked', details: { account: '6000' } });
    await reset();
    await setAccount(cash, `currency_restriction = 'LBP'`);
    expect((await draft()).body).toMatchObject({ code: 'account_currency', details: { account: '1000', allowed: 'LBP', currency: 'USD' } });
    expect((await draft()).body.error).toBe('Account 1000 takes only LBP, not USD');
  });

  it('takes the last active day and refuses the day after', async () => {
    await reset();
    await setAccount(expense, `active_to = '2026-12-10'`);
    expect((await draft('2026-12-10')).status).toBe(201);
    const late = await draft('2026-12-11');
    expect(late.status).toBe(400);
    expect(late.body.error).toBe('Account 6000 is open for posting from 2026-01-01 to 2026-12-10, not on 2026-12-11');
  });

  it('refuses to post a draft whose account was blocked after it was entered', async () => {
    await reset();
    const created = await draft();
    expect(created.status).toBe(201);
    await submitAndApprove(created.body.id);
    await setAccount(expense, 'blocked_for_posting = true');
    const posted = await journalAction(app, data, created.body.id, 'post', alice);
    expect(posted.status).toBe(409);
    expect(posted.body).toEqual({
      error: 'Journal line 1: account 6000 is blocked for posting', code: 'line_account_blocked', details: { line: '1', account: '6000' },
    });
    expect((await data.owner.query('SELECT status FROM journal_header WHERE id = $1', [created.body.id])).rows[0].status).toBe('APPROVED');

    await reset();
    expect((await journalAction(app, data, created.body.id, 'post', alice)).status).toBe(200);
  });

  /** A journal written already POSTED with its lines, as the invoice, stock, asset and payroll posters do. */
  const documentJournal = async (source: string, accountId: string) => {
    const client = await data.owner.connect();
    try {
      await client.query('BEGIN');
      const header = (await client.query(
        `INSERT INTO journal_header (tenant_id, legal_entity_id, journal_number, source, accounting_date, document_date, period_id,
           transaction_currency, exchange_rate, functional_currency, description, status, created_by, posted_by, posted_at, idempotency_key)
         VALUES ($1, $2, $3, $4, '2026-12-10', '2026-12-10', $5, 'USD', 1, 'USD', 'document', 'POSTED', $6, $6, NOW(), $3)
         RETURNING id`,
        [T.tenantId, T.entityId, `DOC-${randomUUID()}`, source, periodId, aliceId]
      )).rows[0].id;
      for (const [n, account, debit, credit] of [[1, accountId, 100, 0], [2, cash, 0, 100]] as const) {
        await client.query(
          `INSERT INTO journal_line (journal_id, line_number, account_id, debit_func, credit_func, currency, exchange_rate)
           VALUES ($1, $2, $3, $4, $5, 'USD', 1)`,
          [header, n, account, debit, credit]
        );
      }
      await client.query('COMMIT');
      return { ok: true as const };
    } catch (error) {
      await client.query('ROLLBACK');
      return { ok: false as const, code: (error as { code?: string }).code, message: (error as Error).message };
    } finally {
      client.release();
    }
  };

  it('holds for journals a document posts, except the year-end close', async () => {
    await reset();
    await setAccount(expense, 'blocked_for_posting = true');
    expect(await documentJournal('AP_INVOICE', expense)).toEqual({
      ok: false, code: 'JAP01', message: 'Journal line 1: account 6000 is blocked for posting',
    });
    await setAccount(revenue, 'is_active = false');
    expect(await documentJournal('INVENTORY', revenue)).toMatchObject({ ok: false, message: 'Journal line 1: account 4000 is inactive' });
    // The closing journal clears what a blocked account holds.
    expect(await documentJournal('YEAR_END_CLOSE', expense)).toEqual({ ok: true });
  });

  it('refuses a reversal into an account blocked since', async () => {
    await reset();
    const created = await draft();
    await submitAndApprove(created.body.id);
    expect((await journalAction(app, data, created.body.id, 'post', alice)).status).toBe(200);
    const reversal = await call(app, 'POST', `/journals/${created.body.id}/reverse`, {
      token: alice, body: { reversalDate: '2026-12-11', reversalReason: 'test', reversalType: 'FULL' },
    });
    expect(reversal.status).toBe(201);
    await submitAndApprove(reversal.body.id);
    await setAccount(expense, `active_to = '2026-12-10'`);
    const posted = await journalAction(app, data, reversal.body.id, 'post', alice);
    expect(posted.status).toBe(409);
    expect(posted.body.error).toBe('Journal line 1: account 6000 is open for posting from 2026-01-01 to 2026-12-10, not on 2026-12-11');
  });
});
