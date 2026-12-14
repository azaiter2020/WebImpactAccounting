import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { TestData, call, journalAction, integrationEnabled, login, startApp, type TestTenant } from '../../test/fixtures.js';

/**
 * A manual journal is entered and posted only in an OPEN or SOFT_CLOSE period: refused in a
 * FUTURE, CLOSED or LOCKED one, both when it is created and when it is posted (T-035).
 */
describe.skipIf(!integrationEnabled)('journals and the state of their period', () => {
  let app: FastifyInstance;
  let data: TestData;
  let T: TestTenant;
  let alice: string;
  let aliceId: string;
  let bob: string;
  let cash: string;
  let expense: string;

  beforeAll(async () => {
    app = await startApp();
    data = new TestData();
    T = await data.tenant('jperiod');
    const aliceUser = await data.user('jp-alice', { tenant: T, role: 'tenant_admin' });
    aliceId = aliceUser.id;
    alice = (await login(app, aliceUser.email)).accessToken;
    bob = (await login(app, (await data.user('jp-bob', { tenant: T, role: 'tenant_admin' })).email)).accessToken;
    const coa = (await data.owner.query(
      `INSERT INTO chart_of_accounts (legal_entity_id, name) VALUES ($1, 'Journal period test') RETURNING id`, [T.entityId]
    )).rows[0].id;
    const account = async (code: string, type: string, normal: string) => (await data.owner.query(
      `INSERT INTO account (chart_of_accounts_id, code, name_en, name_ar, account_type, normal_balance, active_from)
       VALUES ($1, $2, $2, $2, $3, $4, '2026-01-01') RETURNING id`, [coa, code, type, normal]
    )).rows[0].id as string;
    cash = await account('1000', 'ASSET', 'DEBIT');
    expense = await account('6000', 'EXPENSE', 'DEBIT');
  });

  afterAll(async () => {
    await data?.cleanup();
    await app?.close();
  });

  const setState = (state: string) => data.owner.query('UPDATE period SET state = $1 WHERE id = $2', [state, T.periodId]);
  /** A draft dated in the test company's December 2026 period: DR expense 100, CR cash 100. */
  const draft = () => call(app, 'POST', `/entities/${T.entityId}/journals`, {
    token: alice,
    body: {
      accountingDate: '2026-12-10', transactionCurrency: 'USD', exchangeRate: 1, description: 'period test', idempotencyKey: randomUUID(),
      lines: [[expense, 100, 0], [cash, 0, 100]].map(([accountId, debitFunc, creditFunc]) => ({
        accountId, debitFunc, creditFunc, currency: 'USD', exchangeRate: 1, description: 'line',
      })),
    },
  });
  const approved = async () => {
    const created = await draft();
    expect(created.status).toBe(201);
    expect((await journalAction(app, data, created.body.id, 'submit', alice)).status).toBe(200);
    expect((await journalAction(app, data, created.body.id, 'approve', bob)).status).toBe(200);
    return created.body.id as string;
  };
  const status = async (id: string) => (await data.owner.query('SELECT status FROM journal_header WHERE id = $1', [id])).rows[0].status;

  it('enters and posts journals in an open or soft-closed period', async () => {
    for (const state of ['OPEN', 'SOFT_CLOSE']) {
      await setState(state);
      const id = await approved();
      expect((await journalAction(app, data, id, 'post', alice)).status, state).toBe(200);
      expect(await status(id)).toBe('POSTED');
    }
  });

  it('refuses a new journal in a future or closed period, naming the state', async () => {
    for (const state of ['FUTURE', 'CLOSED']) {
      await setState(state);
      const res = await draft();
      expect(res.status, state).toBe(400);
      expect(res.body.error).toBe(`Period is ${state}, cannot post`);
    }
    await setState('OPEN');
  });

  it('refuses to post an approved journal once its period has closed, and posts it after a reopen', async () => {
    await setState('OPEN');
    const id = await approved();
    await setState('CLOSED');
    const refused = await journalAction(app, data, id, 'post', alice);
    expect(refused.status).toBe(400);
    expect(refused.body.error).toBe('Period is CLOSED, cannot post');
    expect(await status(id)).toBe('APPROVED');

    await setState('OPEN');
    expect((await journalAction(app, data, id, 'post', alice)).status).toBe(200);
    expect(await status(id)).toBe('POSTED');
  });

  it('refuses both in a locked period', async () => {
    await setState('OPEN');
    const id = await approved();
    // Only a closed period can be locked (the database refuses otherwise).
    await setState('CLOSED');
    // Locking records who and when.
    await data.owner.query("UPDATE period SET state = 'LOCKED', locked_by = $1, locked_at = NOW() WHERE id = $2", [aliceId, T.periodId]);
    const created = await draft();
    expect([created.status, created.body.error]).toEqual([400, 'Period is LOCKED, cannot post']);
    const posted = await journalAction(app, data, id, 'post', alice);
    expect([posted.status, posted.body.error]).toEqual([400, 'Period is LOCKED, cannot post']);
    expect(await status(id)).toBe('APPROVED');
  });
});
