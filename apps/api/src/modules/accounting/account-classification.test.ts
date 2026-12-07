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

  const classify2 = (accountId: string, body: object) =>
    call(app, 'PATCH', `/entities/${T.entityId}/accounts/${accountId}/classification`, { token, body });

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

  describe('P&L classification', () => {
    const PL_ERROR = 'Revenue accounts take REVENUE, OTHER_INCOME or FINANCE_INCOME; expense accounts COST_OF_SALES, DISTRIBUTION, ADMINISTRATIVE, OTHER_EXPENSES, FINANCE_COSTS or INCOME_TAX; other accounts none';

    it('creates revenue and expense accounts with a P&L classification and lists it', async () => {
      const cogs = await create('5100', 'EXPENSE', { plClassification: 'COST_OF_SALES' });
      expect(cogs.status).toBe(201);
      expect(cogs.body).toMatchObject({ accountType: 'EXPENSE', plClassification: 'COST_OF_SALES', balanceSheetClassification: null });
      const interest = await create('4510', 'REVENUE', { plClassification: 'FINANCE_INCOME' });
      expect(interest.body.plClassification).toBe('FINANCE_INCOME');
      expect((await listed('5100')).plClassification).toBe('COST_OF_SALES');
      expect((await listed('4510')).plClassification).toBe('FINANCE_INCOME');
      expect((await create('6010', 'EXPENSE')).body.plClassification).toBeNull();
    });

    it.each([
      ['ASSET', 'COST_OF_SALES'], ['EQUITY', 'REVENUE'], ['REVENUE', 'COST_OF_SALES'], ['EXPENSE', 'OTHER_INCOME'],
    ])('refuses a %s account classified %s', async (type, plClassification) => {
      const res = await create(`8${type.slice(0, 2)}${plClassification.slice(0, 2)}`, type, { plClassification });
      expect(res.status).toBe(400);
      expect(JSON.stringify(res.body)).toContain(PL_ERROR);
    });

    it('sets each classification without touching the other', async () => {
      const expense = (await create('6020', 'EXPENSE')).body.id as string;
      const set = await classify2(expense, { plClassification: 'DISTRIBUTION' });
      expect(set.status).toBe(200);
      expect(set.body).toMatchObject({ plClassification: 'DISTRIBUTION', balanceSheetClassification: null });
      expect((await classify2(expense, { plClassification: null })).body.plClassification).toBeNull();

      const asset = (await create('1800', 'ASSET', { balanceSheetClassification: 'NON_CURRENT' })).body.id as string;
      // Clearing a P&L classification that was never set leaves the balance sheet one alone.
      expect((await classify2(asset, { plClassification: null })).body).toMatchObject({ balanceSheetClassification: 'NON_CURRENT', plClassification: null });
      // And the reverse: classifying current/non-current leaves the P&L one alone.
      const cogs = (await create('5200', 'EXPENSE', { plClassification: 'COST_OF_SALES' })).body.id as string;
      expect((await classify2(cogs, { balanceSheetClassification: null })).body.plClassification).toBe('COST_OF_SALES');
    });

    it('refuses a P&L classification that does not fit, or an empty request', async () => {
      const revenue = (await create('4520', 'REVENUE')).body.id as string;
      const res = await classify2(revenue, { plClassification: 'ADMINISTRATIVE' });
      expect(res.status).toBe(400);
      expect(res.body.error).toBe(PL_ERROR);
      expect((await classify2(revenue, {})).status).toBe(400);
      expect((await classify2(revenue, { plClassification: 'SELLING' })).status).toBe(400);
      expect((await listed('4520')).plClassification).toBeNull();
    });

    it('is enforced by the database too', async () => {
      const revenue = (await create('4530', 'REVENUE')).body.id as string;
      await expect(
        data.owner.query(`UPDATE account SET pl_classification = 'COST_OF_SALES' WHERE id = $1`, [revenue])
      ).rejects.toThrow(/account_pl_classification_type/);
      const asset = (await create('1900', 'ASSET')).body.id as string;
      await expect(
        data.owner.query(`UPDATE account SET pl_classification = 'REVENUE' WHERE id = $1`, [asset])
      ).rejects.toThrow(/account_pl_classification_type/);
    });
  });

  describe('cash flow classification', () => {
    it('marks an asset as cash, and any account with its activity', async () => {
      const bank = await create('1050', 'ASSET', { cashFlowClassification: 'CASH' });
      expect(bank.status).toBe(201);
      expect(bank.body.cashFlowClassification).toBe('CASH');
      expect((await listed('1050')).cashFlowClassification).toBe('CASH');
      const loan = await create('2700', 'LIABILITY', { cashFlowClassification: 'FINANCING' });
      expect(loan.body.cashFlowClassification).toBe('FINANCING');
      expect((await create('1060', 'ASSET')).body.cashFlowClassification).toBeNull();
    });

    it.each(['LIABILITY', 'EQUITY', 'REVENUE', 'EXPENSE'])('refuses CASH on a %s account', async (type) => {
      const res = await create(`7${type.slice(0, 3)}`, type, { cashFlowClassification: 'CASH' });
      expect(res.status).toBe(400);
      expect(JSON.stringify(res.body)).toContain('Only asset accounts can be CASH');
    });

    it('sets and clears it without touching the other classifications', async () => {
      const id = (await create('1070', 'ASSET', { balanceSheetClassification: 'CURRENT' })).body.id as string;
      const set = await classify2(id, { cashFlowClassification: 'CASH' });
      expect(set.status).toBe(200);
      expect(set.body).toMatchObject({ cashFlowClassification: 'CASH', balanceSheetClassification: 'CURRENT' });
      expect((await classify2(id, { balanceSheetClassification: null })).body.cashFlowClassification).toBe('CASH');
      expect((await classify2(id, { cashFlowClassification: null })).body.cashFlowClassification).toBeNull();

      const loan = (await create('2710', 'LIABILITY')).body.id as string;
      const res = await classify2(loan, { cashFlowClassification: 'CASH' });
      expect(res.status).toBe(400);
      expect(res.body.error).toBe('Only asset accounts can be CASH');
      expect((await classify2(loan, { cashFlowClassification: 'SAVINGS' })).status).toBe(400);
    });

    it('is enforced by the database too', async () => {
      const loan = (await create('2720', 'LIABILITY')).body.id as string;
      await expect(
        data.owner.query(`UPDATE account SET cash_flow_classification = 'CASH' WHERE id = $1`, [loan])
      ).rejects.toThrow(/account_cash_flow_classification_valid/);
      await expect(
        data.owner.query(`UPDATE account SET cash_flow_classification = 'OTHER' WHERE id = $1`, [loan])
      ).rejects.toThrow(/account_cash_flow_classification_valid/);
    });
  });

  describe('OCI classification', () => {
    const OCI_ERROR = 'Only equity accounts (OCI reserves) can have an OCI classification';

    it('marks an equity reserve as OCI, set on create or later, and lists it', async () => {
      const reval = await create('3410', 'EQUITY', { ociClassification: 'NOT_RECLASSIFIED' });
      expect(reval.status).toBe(201);
      expect(reval.body.ociClassification).toBe('NOT_RECLASSIFIED');
      expect((await listed('3410')).ociClassification).toBe('NOT_RECLASSIFIED');

      const hedge = (await create('3510', 'EQUITY')).body.id as string;
      const set = await classify2(hedge, { ociClassification: 'MAY_BE_RECLASSIFIED', cashFlowClassification: 'FINANCING' });
      expect(set.status).toBe(200);
      expect(set.body).toMatchObject({ ociClassification: 'MAY_BE_RECLASSIFIED', cashFlowClassification: 'FINANCING' });
      expect((await classify2(hedge, { cashFlowClassification: null })).body.ociClassification).toBe('MAY_BE_RECLASSIFIED');
      expect((await classify2(hedge, { ociClassification: null })).body.ociClassification).toBeNull();
    });

    it.each(['ASSET', 'LIABILITY', 'REVENUE', 'EXPENSE'])('refuses it on a %s account', async (type) => {
      const res = await create(`5${type.slice(0, 3)}`, type, { ociClassification: 'NOT_RECLASSIFIED' });
      expect(res.status).toBe(400);
      expect(JSON.stringify(res.body)).toContain(OCI_ERROR);
      const id = (await create(`6${type.slice(0, 3)}`, type)).body.id as string;
      const patched = await classify2(id, { ociClassification: 'MAY_BE_RECLASSIFIED' });
      expect(patched.status).toBe(400);
      expect(patched.body.error).toBe(OCI_ERROR);
    });

    it('is enforced by the database too', async () => {
      const revenue = (await create('4540', 'REVENUE')).body.id as string;
      await expect(
        data.owner.query(`UPDATE account SET oci_classification = 'NOT_RECLASSIFIED' WHERE id = $1`, [revenue])
      ).rejects.toThrow(/account_oci_classification_valid/);
      const equity = (await create('3420', 'EQUITY')).body.id as string;
      await expect(
        data.owner.query(`UPDATE account SET oci_classification = 'RECYCLED' WHERE id = $1`, [equity])
      ).rejects.toThrow(/account_oci_classification_valid/);
    });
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
