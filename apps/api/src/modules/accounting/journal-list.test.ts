import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { TestData, call, integrationEnabled, login, startApp, type TestTenant } from '../../test/fixtures.js';

describe.skipIf(!integrationEnabled)('GET /entities/:entityId/journals', () => {
  let app: FastifyInstance;
  let data: TestData;
  let T: TestTenant;
  let token: string;
  let cash: string;
  let bank: string;
  let revenue: string;
  let preparer: { id: string; email: string };
  let reviewerToken: string;

  beforeAll(async () => {
    app = await startApp();
    data = new TestData();
    T = await data.tenant('jlist');
    const u = await data.user('jl-preparer', { tenant: T, role: 'general_accountant' });
    preparer = u;
    token = (await login(app, u.email)).accessToken;
    reviewerToken = (await login(app, (await data.user('jl-reviewer', { tenant: T, role: 'chief_accountant' })).email)).accessToken;
    const coa = (await data.owner.query(
      `INSERT INTO chart_of_accounts (legal_entity_id, name) VALUES ($1, 'List test') RETURNING id`,
      [T.entityId]
    )).rows[0].id;
    const account = async (code: string, type: string, normal: string) => (await data.owner.query(
      `INSERT INTO account (chart_of_accounts_id, code, name_en, name_ar, account_type, normal_balance, active_from)
       VALUES ($1, $2, $2, $2, $3, $4, '2026-01-01') RETURNING id`,
      [coa, code, type, normal]
    )).rows[0].id as string;
    cash = await account('1000', 'ASSET', 'DEBIT');
    bank = await account('1010', 'ASSET', 'DEBIT');
    revenue = await account('4000', 'REVENUE', 'CREDIT');
  });

  afterAll(async () => {
    await data?.cleanup();
    await app?.close();
  });

  const create = async (accountingDate: string, debitAccount: string, amount: number) => {
    const res = await call(app, 'POST', `/entities/${T.entityId}/journals`, {
      token,
      body: {
        accountingDate, transactionCurrency: 'USD', exchangeRate: 1, description: `on ${accountingDate}`, idempotencyKey: randomUUID(),
        lines: [
          { accountId: debitAccount, debitFunc: amount, currency: 'USD', exchangeRate: 1, description: 'dr' },
          { accountId: revenue, creditFunc: amount, currency: 'USD', exchangeRate: 1, description: 'cr' },
        ],
      },
    });
    expect(res.status).toBe(201);
    return res.body.journalNumber as string;
  };

  it('lists newest first and pages without gaps or repeats', async () => {
    const a = await create('2026-12-01', cash, 10);
    const b = await create('2026-12-09', cash, 20);
    const c = await create('2026-12-05', cash, 30);
    const d = await create('2026-12-09', bank, 40);

    const seen: string[] = [];
    let cursor: string | null = null;
    do {
      const res = await call(app, 'GET', `/entities/${T.entityId}/journals?limit=3${cursor ? `&cursor=${cursor}` : ''}`, { token });
      expect(res.status).toBe(200);
      seen.push(...res.body.journals.map((j: { journalNumber: string }) => j.journalNumber));
      cursor = res.body.nextCursor;
    } while (cursor);
    // Same date: the higher number first.
    expect(seen).toEqual([d, b, c, a]);

    const first = await call(app, 'GET', `/entities/${T.entityId}/journals?limit=1`, { token });
    expect(first.body.journals[0]).toMatchObject({ journalNumber: d, source: 'MANUAL', status: 'DRAFT', description: 'on 2026-12-09' });
  });

  it('filters by account but totals every line of the journal', async () => {
    const res = await call(app, 'GET', `/entities/${T.entityId}/journals?accountId=${bank}`, { token });
    expect(res.status).toBe(200);
    expect(res.body.journals).toHaveLength(1);
    expect(res.body.journals[0]).toMatchObject({ totalDebitFunc: "40.0000", totalCreditFunc: "40.0000" });
  });

  it("counts each journal's attached files, and lists those with or without", async () => {
    const all = (await call(app, 'GET', `/entities/${T.entityId}/journals?limit=100`, { token })).body.journals as Array<{ id: string; fileCount: number }>;
    expect(all.every((j) => j.fileCount === 0)).toBe(true);
    const backed = all[0]!.id;
    await data.owner.query(
      `INSERT INTO attachment (tenant_id, legal_entity_id, owner_type, owner_id, file_name, file_size, mime_type, storage_key, checksum, uploaded_by)
       VALUES ($1, $2, 'journal', $3, 'advice.pdf', 10, 'application/pdf', $4, repeat('e', 64), $5)`,
      [T.tenantId, T.entityId, backed, `${T.tenantId}/jlist/advice.pdf`, preparer.id]);
    const withFiles = (await call(app, 'GET', `/entities/${T.entityId}/journals?files=with`, { token })).body.journals;
    expect(withFiles.map((j: { id: string; fileCount: number }) => [j.id, j.fileCount])).toEqual([[backed, 1]]);
    const without = (await call(app, 'GET', `/entities/${T.entityId}/journals?files=without&limit=100`, { token })).body.journals;
    expect(without.map((j: { id: string }) => j.id)).toEqual(all.slice(1).map((j) => j.id));
    // By source too: these were all entered by hand.
    expect((await call(app, 'GET', `/entities/${T.entityId}/journals?source=MANUAL&limit=100`, { token })).body.journals).toHaveLength(all.length);
    expect((await call(app, 'GET', `/entities/${T.entityId}/journals?source=AR_INVOICE`, { token })).body.journals).toEqual([]);
    expect((await call(app, 'GET', `/entities/${T.entityId}/journals?source=bad;`, { token })).status).toBe(400);
    await data.owner.query('DELETE FROM attachment WHERE owner_id = $1', [backed]);
  });

  it('gives the source in the detail', async () => {
    const list = await call(app, 'GET', `/entities/${T.entityId}/journals?limit=1`, { token });
    const detail = await call(app, 'GET', `/journals/${list.body.journals[0].id}`, { token });
    expect(detail.body).toMatchObject({ source: 'MANUAL', version: 1 });
  });

  it('says who prepared and submitted each journal, and its version, to another user too', async () => {
    const number = await create('2026-12-10', cash, 50);
    const mine = (await call(app, 'GET', `/entities/${T.entityId}/journals?limit=50`, { token })).body.journals.find((j: { journalNumber: string }) => j.journalNumber === number);
    expect(mine).toMatchObject({ createdBy: preparer.id, createdByEmail: preparer.email, submittedBy: null, submittedAt: null, lastEditedBy: null, version: 1 });
    const submit = await call(app, 'POST', `/journals/${mine.id}/submit`, { token, body: { expectedVersion: 1 } });
    expect(submit.status).toBe(200);
    const seen = (await call(app, 'GET', `/entities/${T.entityId}/journals?status=SUBMITTED`, { token: reviewerToken })).body.journals.find((j: { id: string }) => j.id === mine.id);
    expect(seen).toMatchObject({ createdBy: preparer.id, createdByEmail: preparer.email, submittedBy: preparer.id, version: submit.body.version });
    expect(seen.submittedAt).toEqual(expect.any(String));
  });
});
