import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { TestData, call, integrationEnabled, login, startApp, type TestTenant } from '../../test/fixtures.js';

describe.skipIf(!integrationEnabled)('account current / non-current classification', () => {
  let app: FastifyInstance;
  let data: TestData;
  let T: TestTenant;
  let token: string;
  let accountantToken: string;
  let outsiderToken: string;

  beforeAll(async () => {
    app = await startApp();
    data = new TestData();
    T = await data.tenant('classify');
    const other = await data.tenant('classify-other');
    token = (await login(app, (await data.user('cl-admin', { tenant: T, role: 'tenant_admin' })).email)).accessToken;
    // Prepares journals but can't manage the chart of accounts.
    accountantToken = (await login(app, (await data.user('cl-acct', { tenant: T, role: 'general_accountant' })).email)).accessToken;
    outsiderToken = (await login(app, (await data.user('cl-out', { tenant: other, role: 'tenant_admin' })).email)).accessToken;
  });

  afterAll(async () => {
    await data?.cleanup();
    await app?.close();
  });

  const create = (code: string, accountType: string, extra: object = {}, tok = token) =>
    call(app, 'POST', `/entities/${T.entityId}/accounts`, {
      token: tok,
      body: { name: code, nameAr: code, code, accountType, normalBalance: accountType === 'ASSET' ? 'DEBIT' : 'CREDIT', activeFrom: '2026-01-01', ...extra },
    });

  const classify = (accountId: string, balanceSheetClassification: string | null, tok = token, entityId = T.entityId) =>
    call(app, 'PATCH', `/entities/${entityId}/accounts/${accountId}/classification`, { token: tok, body: { balanceSheetClassification } });

  const listed = async (code: string) => {
    const res = await call(app, 'GET', `/entities/${T.entityId}/accounts?limit=100`, { token });
    expect(res.status).toBe(200);
    return res.body.accounts.find((a: { code: string }) => a.code === code);
  };

  it('creates asset and liability accounts with a classification and lists it', async () => {
    const cash = await create('1100', 'ASSET', { balanceSheetClassification: 'CURRENT' });
    expect(cash.status).toBe(201);
    expect(cash.body).toMatchObject({ code: '1100', nameEn: '1100', accountType: 'ASSET', balanceSheetClassification: 'CURRENT' });

    const loan = await create('2600', 'LIABILITY', { balanceSheetClassification: 'NON_CURRENT' });
    expect(loan.body.balanceSheetClassification).toBe('NON_CURRENT');

    expect((await listed('1100')).balanceSheetClassification).toBe('CURRENT');
    expect((await listed('2600')).balanceSheetClassification).toBe('NON_CURRENT');
  });

  it('leaves an account unclassified when none is given', async () => {
    const res = await create('1200', 'ASSET');
    expect(res.status).toBe(201);
    expect(res.body.balanceSheetClassification).toBeNull();
    expect((await listed('1200')).balanceSheetClassification).toBeNull();
  });

  it.each(['EQUITY', 'REVENUE', 'EXPENSE'])('refuses a classification on a %s account', async (type) => {
    const res = await create(`9${type.slice(0, 3)}`, type, { balanceSheetClassification: 'CURRENT' });
    expect(res.status).toBe(400);
    expect(JSON.stringify(res.body)).toContain('Only asset and liability accounts can be current or non-current');
  });

  it('sets, changes and clears the classification of an existing account', async () => {
    const id = (await create('1300', 'ASSET')).body.id as string;

    const set = await classify(id, 'NON_CURRENT');
    expect(set.status).toBe(200);
    expect(set.body).toMatchObject({ id, code: '1300', balanceSheetClassification: 'NON_CURRENT' });
    expect((await listed('1300')).balanceSheetClassification).toBe('NON_CURRENT');

    expect((await classify(id, 'CURRENT')).body.balanceSheetClassification).toBe('CURRENT');
    expect((await classify(id, null)).body.balanceSheetClassification).toBeNull();
    expect((await listed('1300')).balanceSheetClassification).toBeNull();
  });

  it('refuses to classify an equity, revenue or expense account, but allows clearing it', async () => {
    const id = (await create('4100', 'REVENUE')).body.id as string;
    const res = await classify(id, 'CURRENT');
    expect(res.status).toBe(400);
    expect(res.body.error).toBe('Only asset and liability accounts can be current or non-current');
    expect((await classify(id, null)).status).toBe(200);
  });

  it('refuses an unknown classification', async () => {
    const id = (await create('1400', 'ASSET')).body.id as string;
    expect((await classify(id, 'LONG_TERM')).status).toBe(400);
    expect((await create('1401', 'ASSET', { balanceSheetClassification: 'LONG_TERM' })).status).toBe(400);
  });

  it('needs permission to manage the chart of accounts', async () => {
    const id = (await create('1500', 'ASSET')).body.id as string;
    expect((await classify(id, 'CURRENT', accountantToken)).status).toBe(403);
    expect((await listed('1500')).balanceSheetClassification).toBeNull();
  });

  it("can't touch another tenant's account, or an unknown one", async () => {
    const id = (await create('1600', 'ASSET')).body.id as string;
    expect((await classify(id, 'CURRENT', outsiderToken)).status).toBe(404);
    expect((await classify(randomUUID(), 'CURRENT')).status).toBe(404);
    expect((await listed('1600')).balanceSheetClassification).toBeNull();
  });

  it('is enforced by the database too', async () => {
    const id = (await create('3100', 'EQUITY')).body.id as string;
    await expect(
      data.owner.query(`UPDATE account SET balance_sheet_classification = 'CURRENT' WHERE id = $1`, [id])
    ).rejects.toThrow(/account_bs_classification_type/);
    const asset = (await create('1700', 'ASSET')).body.id as string;
    await expect(
      data.owner.query(`UPDATE account SET balance_sheet_classification = 'SHORT' WHERE id = $1`, [asset])
    ).rejects.toThrow(/account_bs_classification_valid/);
  });
});
