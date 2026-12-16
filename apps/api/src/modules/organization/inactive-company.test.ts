import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { TestData, call, integrationEnabled, journalAction, login, startApp, type TestTenant } from '../../test/fixtures.js';

/**
 * An INACTIVE company is read-only (T-011): the API refuses changes under its
 * /entities/:entityId routes with 409 until it is reactivated, report runs excepted,
 * and the database refuses to post in it on any path (JEI01).
 */
describe.skipIf(!integrationEnabled)('an inactive company', () => {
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
    T = await data.tenant('inactive');
    const aliceUser = await data.user('ia-alice', { tenant: T, role: 'tenant_admin' });
    aliceId = aliceUser.id;
    alice = (await login(app, aliceUser.email)).accessToken;
    bob = (await login(app, (await data.user('ia-bob', { tenant: T, role: 'tenant_admin' })).email)).accessToken;
    const coa = (await data.owner.query(
      `INSERT INTO chart_of_accounts (legal_entity_id, name) VALUES ($1, 'Inactive company test') RETURNING id`, [T.entityId]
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

  const setStatus = (status: string) => call(app, 'PATCH', `/entities/${T.entityId}`, { token: alice, body: { status } });
  const draft = () => call(app, 'POST', `/entities/${T.entityId}/journals`, {
    token: alice,
    body: {
      accountingDate: '2026-12-10', transactionCurrency: 'USD', exchangeRate: 1, description: 'inactive test', idempotencyKey: randomUUID(),
      lines: [[expense, 100, 0], [cash, 0, 100]].map(([accountId, debitFunc, creditFunc]) => ({
        accountId, debitFunc, creditFunc, currency: 'USD', exchangeRate: 1, description: 'line',
      })),
    },
  });

  it('refuses changes while inactive, keeps reading, and takes them again once reactivated', async () => {
    const before = await draft();
    expect(before.status).toBe(201);

    expect((await setStatus('INACTIVE')).status).toBe(200);
    const refused = await draft();
    expect(refused.status).toBe(409);
    expect(refused.body.error).toMatch(/is inactive: reactivate it to make changes/);
    expect((await journalAction(app, data, before.body.id, 'submit', alice)).status).toBe(409);
    const branch = await call(app, 'POST', `/entities/${T.entityId}/branches`, { token: alice, body: { code: 'B1', name: 'Branch' } });
    expect(branch.status).toBe(409);
    expect(branch.body).toMatchObject({ code: 'entity_inactive_changes', details: { company: expect.any(String) } });
    // A route that declares its 409 reply keeps the code too (the reply schema lets it through).
    const centre = await call(app, 'PATCH', `/entities/${T.entityId}/cost_centers/${randomUUID()}`, { token: alice, body: { name: 'x' } });
    expect(centre).toMatchObject({ status: 409, body: { code: 'entity_inactive_changes' } });

    expect((await call(app, 'GET', `/entities/${T.entityId}/journals`, { token: alice })).status).toBe(200);
    expect((await call(app, 'GET', `/entities/${T.entityId}`, { token: alice })).body.status).toBe('INACTIVE');
    const run = await call(app, 'POST', `/entities/${T.entityId}/reports/balance-sheet/runs`, { token: alice, body: {} });
    expect(run.body?.error ?? '').not.toMatch(/inactive/);

    expect((await setStatus('ACTIVE')).status).toBe(200);
    expect((await draft()).status).toBe(201);
    expect((await journalAction(app, data, before.body.id, 'submit', alice)).status).toBe(200);
  });

  it('refuses posting in an inactive company in the database too', async () => {
    const created = await draft();
    expect((await journalAction(app, data, created.body.id, 'submit', alice)).status).toBe(200);
    expect((await journalAction(app, data, created.body.id, 'approve', bob)).status).toBe(200);
    await data.owner.query(`UPDATE legal_entity SET status = 'INACTIVE' WHERE id = $1`, [T.entityId]);
    try {
      await expect(data.owner.query(`UPDATE journal_header SET status = 'POSTED', posted_by = $2, posted_at = NOW() WHERE id = $1`, [created.body.id, aliceId]))
        .rejects.toMatchObject({ code: 'JEI01' });
      await expect(data.owner.query(`UPDATE legal_entity SET status = 'CLOSED' WHERE id = $1`, [T.entityId]))
        .rejects.toMatchObject({ code: '23514' });
    } finally {
      await data.owner.query(`UPDATE legal_entity SET status = 'ACTIVE' WHERE id = $1`, [T.entityId]);
    }
    const posted = await journalAction(app, data, created.body.id, 'post', alice);
    expect(posted.status).toBe(200);
  });
});
