import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { TestData, call, integrationEnabled, login, startApp, type TestTenant } from '../../test/fixtures.js';

const NONE = {
  salesAccountId: null, salesTaxAccountId: null, salesTaxCodeId: null, purchaseAccountId: null, purchaseTaxAccountId: null, purchaseTaxCodeId: null,
  inventoryAccountId: null, cogsAccountId: null,
};

/** The company's default accounts, and the ones an item names in their place. */
describe.skipIf(!integrationEnabled)('default accounts', () => {
  let app: FastifyInstance;
  let data: TestData;
  let T: TestTenant;
  let admin: string;
  const acc: Record<string, string> = {};
  const codes: Record<string, string> = {};
  let other: { account: string; taxCode: string };

  const path = (rest: string) => `/entities/${T.entityId}/${rest}`;
  const save = (body: Record<string, unknown>, token = admin) => call(app, 'PUT', path('default-accounts'), { token, body: { ...NONE, ...body } });
  const read = async () => (await call(app, 'GET', path('default-accounts'), { token: admin })).body;
  const item = async (code: string, body: Record<string, unknown> = {}) => {
    const made = await call(app, 'POST', path('items'), { token: admin, body: { code, name: code, baseUomCode: 'EA', ...body } });
    expect(made.status, JSON.stringify(made.body)).toBe(201);
    return made.body.id as string;
  };
  const itemRow = async (code: string) => (await call(app, 'GET', path('items'), { token: admin })).body.items.find((i: { code: string }) => i.code === code);
  const chart = async (entityId: string, accounts: ReadonlyArray<readonly [string, string, string]>) => {
    const coa = (await data.owner.query(`INSERT INTO chart_of_accounts (legal_entity_id, name) VALUES ($1, 'Main') RETURNING id`, [entityId])).rows[0].id;
    const ids: Record<string, string> = {};
    for (const [key, code, type] of accounts) {
      ids[key] = (await data.owner.query(
        `INSERT INTO account (chart_of_accounts_id, code, name_en, name_ar, account_type, normal_balance, active_from) VALUES ($1, $2, $2, $2, $3, $4, '2026-01-01') RETURNING id`,
        [coa, code, type, ['ASSET', 'EXPENSE'].includes(type) ? 'DEBIT' : 'CREDIT'],
      )).rows[0].id;
    }
    return ids;
  };
  const taxCode = async (entityId: string, code: string, type: string) => (await data.owner.query(
    `INSERT INTO tax_code (legal_entity_id, code, name_en, rate, type, effective_from) VALUES ($1, $2, $2, 11, $3, '2026-01-01') RETURNING id`, [entityId, code, type]
  )).rows[0].id as string;

  beforeAll(async () => {
    app = await startApp();
    data = new TestData();
    T = await data.tenant('defacc');
    admin = (await login(app, (await data.user('defacc-admin', { tenant: T, role: 'tenant_admin' })).email)).accessToken;
    Object.assign(acc, await chart(T.entityId, [
      ['stock', '1300', 'ASSET'], ['vatIn', '1400', 'ASSET'], ['vatOut', '2200', 'LIABILITY'], ['sales', '4000', 'REVENUE'], ['exports', '4100', 'REVENUE'],
      ['cogs', '5000', 'EXPENSE'], ['costs', '6000', 'EXPENSE'], ['old', '4900', 'REVENUE'],
    ]));
    await data.owner.query('UPDATE account SET is_active = false WHERE id = $1', [acc['old']]);
    codes['VAT'] = await taxCode(T.entityId, 'VAT', 'VAT');
    codes['WHT'] = await taxCode(T.entityId, 'WHT', 'WHT');
    const U = await data.tenant('defacc-other');
    other = { account: (await chart(U.entityId, [['sales', '4000', 'REVENUE']]))['sales']!, taxCode: await taxCode(U.entityId, 'VAT', 'VAT') };
  });

  afterAll(async () => {
    await data?.cleanup();
    await app?.close();
  });

  it('has none until someone sets them, and then gives back what was set', async () => {
    expect(await read()).toEqual({ ...NONE, itemsWithoutAccounts: 0 });
    const all = {
      salesAccountId: acc['sales'], salesTaxAccountId: acc['vatOut'], salesTaxCodeId: codes['VAT'], purchaseAccountId: acc['costs'],
      purchaseTaxAccountId: acc['vatIn'], purchaseTaxCodeId: codes['VAT'], inventoryAccountId: acc['stock'], cogsAccountId: acc['cogs'],
    };
    const saved = await save(all);
    expect(saved.status, JSON.stringify(saved.body)).toBe(200);
    expect(saved.body).toEqual({ ...all, itemsWithoutAccounts: 0, itemsFilled: 0 });
    // Saved again with one left out: that one is cleared, the rest stay.
    expect((await save({ ...all, purchaseAccountId: null })).body).toMatchObject({ purchaseAccountId: null, salesAccountId: acc['sales'] });
  });

  it('refuses an account of the wrong type, one not active, and another company\'s', async () => {
    for (const [body, code, setupAccount] of [
      [{ salesAccountId: acc['costs'] }, 'setup_account_type', 'sales'],
      [{ salesTaxAccountId: acc['sales'] }, 'setup_account_type', 'sales_tax'],
      [{ purchaseAccountId: acc['sales'] }, 'setup_account_type', 'purchase'],
      [{ purchaseTaxAccountId: acc['cogs'] }, 'setup_account_type', 'purchase_tax'],
      [{ salesAccountId: acc['old'] }, 'setup_account_inactive', 'sales'],
      [{ salesAccountId: other.account }, 'setup_account_other', 'sales'],
    ] as const) {
      const res = await save(body);
      expect(res.status, JSON.stringify(res.body)).toBe(400);
      expect(res.body).toMatchObject({ code, details: { setupAccount } });
    }
    expect((await save({ salesTaxCodeId: codes['WHT'] })).body).toMatchObject({ code: 'tax_code_not_for_invoices', details: { code: 'WHT' } });
    expect((await save({ purchaseTaxCodeId: other.taxCode })).body).toMatchObject({ code: 'record_other_company' });
  });

  it('is read by who may read the chart and set by who may change it', async () => {
    const withOnly = async (label: string, actions: string[]) => {
      const role = (await data.owner.query(`INSERT INTO role (tenant_id, name, description) VALUES ($1, $2, 'test') RETURNING id`, [T.tenantId, label])).rows[0].id;
      await data.owner.query(
        `INSERT INTO role_permission (role_id, permission_id, scope_type, scope_id)
         SELECT $1, id, 'GLOBAL', '00000000-0000-0000-0000-000000000000' FROM permission WHERE module = 'accounting' AND action = ANY($2)`, [role, actions]
      );
      const user = await data.user(label, { tenant: T });
      await data.owner.query(`INSERT INTO role_assignment (user_id, tenant_id, role_id, scope_type, granted_by) VALUES ($1, $2, $3, 'TENANT', $1)`, [user.id, T.tenantId, role]);
      return (await login(app, user.email)).accessToken;
    };
    const reader = await withOnly('defacc-reader', ['coa.read']);
    expect((await call(app, 'GET', path('default-accounts'), { token: reader })).status).toBe(200);
    expect((await save({}, reader)).status).toBe(403);
    const accountant = await withOnly('defacc-chart', ['coa.read', 'coa.manage']);
    expect((await save({ salesAccountId: acc['sales'] }, accountant)).status).toBe(200);
    expect((await save({ inventoryAccountId: acc['stock'], fillItems: true }, accountant)).body).toMatchObject({ code: 'default_accounts_items_not_allowed' });
  });

  it('gives a new stock item the inventory and cost of sales accounts, and older ones when asked', async () => {
    await save({});
    await item('BEFORE');
    await item('HALF', { inventoryAccountId: acc['stock'] });
    await item('ADVICE', { itemType: 'SERVICE' });
    expect((await read()).itemsWithoutAccounts).toBe(2);
    expect((await save({ inventoryAccountId: acc['stock'], cogsAccountId: acc['cogs'] })).body).toMatchObject({ itemsWithoutAccounts: 2, itemsFilled: 0 });
    await item('AFTER');
    expect(await itemRow('AFTER')).toMatchObject({ inventory_account_id: acc['stock'], cogs_account_id: acc['cogs'], sales_account_id: null });
    expect(await itemRow('BEFORE')).toMatchObject({ inventory_account_id: null, cogs_account_id: null });

    expect((await save({ inventoryAccountId: acc['stock'], cogsAccountId: acc['cogs'], fillItems: true })).body).toMatchObject({ itemsWithoutAccounts: 0, itemsFilled: 2 });
    expect(await itemRow('BEFORE')).toMatchObject({ inventory_account_id: acc['stock'], cogs_account_id: acc['cogs'] });
    expect(await itemRow('ADVICE')).toMatchObject({ inventory_account_id: null, cogs_account_id: null });

    // From a file too.
    const csv = 'code,name,item_type,unit\nFILED,Filed,stock,EA\nHOUR,Hour,service,EA\n';
    const imported = await call(app, 'POST', path('items/import'), { token: admin, body: { fileName: 'items.csv', csv, idempotencyKey: randomUUID() } });
    expect(imported.status, JSON.stringify(imported.body)).toBe(201);
    expect(await itemRow('FILED')).toMatchObject({ inventory_account_id: acc['stock'], cogs_account_id: acc['cogs'] });
    expect(await itemRow('HOUR')).toMatchObject({ inventory_account_id: null, cogs_account_id: null });
  });

  it('lets an item name its own tax, sales and purchase accounts, and go back to the company\'s', async () => {
    const id = await item('EXPORT', { salesAccountId: acc['exports'], salesTaxCodeId: codes['VAT'], salesTaxAccountId: acc['vatOut'] });
    expect(await itemRow('EXPORT')).toMatchObject({ sales_account_id: acc['exports'], sales_tax_code_id: codes['VAT'], sales_tax_account_id: acc['vatOut'], purchase_account_id: null });
    const change = (body: Record<string, unknown>) => call(app, 'PATCH', path(`items/${id}/accounts`), { token: admin, body });
    const changed = await change({ purchaseAccountId: acc['costs'], purchaseTaxCodeId: codes['VAT'], purchaseTaxAccountId: acc['vatIn'], salesTaxCodeId: null });
    expect(changed.status, JSON.stringify(changed.body)).toBe(200);
    expect(changed.body).toMatchObject({ purchase_account_id: acc['costs'], purchase_tax_code_id: codes['VAT'], purchase_tax_account_id: acc['vatIn'], sales_tax_code_id: null, sales_tax_account_id: acc['vatOut'] });
    expect((await change({ salesTaxCodeId: codes['WHT'] })).body).toMatchObject({ code: 'tax_code_not_for_invoices' });
    expect((await change({ salesTaxAccountId: acc['sales'] })).body).toMatchObject({ code: 'setup_account_type', details: { setupAccount: 'sales_tax' } });
  });
});
