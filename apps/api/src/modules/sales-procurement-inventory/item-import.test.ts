import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { TestData, call, integrationEnabled, login, startApp, type TestTenant } from '../../test/fixtures.js';
import { itemsFromCsv, sampleItemCsv } from './item-import.js';

describe('reading items from CSV', () => {
  it('reads types and production roles in English or Arabic', () => {
    const { rows, problems } = itemsFromCsv('الرمز,الاسم,الوحدة,النوع,دور_الإنتاج\nA,Flour,kg,مخزني,مادة_أولية\nB,Delivery,EA,Service,\nC,Bread,pcs,,finished good\n');
    expect(problems).toEqual([]);
    expect(rows.map((r) => [r.code, r.itemType, r.productionRole, r.unit])).toEqual([
      ['A', 'STOCK', 'RAW_MATERIAL', 'kg'], ['B', 'SERVICE', null, 'EA'], ['C', 'STOCK', 'FINISHED_GOOD', 'pcs'],
    ]);
  });

  it('says which line is wrong and why', () => {
    const { problems } = itemsFromCsv([
      'code,name,unit,type,production_role',
      'A,One,,stock,',
      'B,Two,EA,goods,',
      'C,Three,EA,stock,byproduct',
      'D,Four,EA,service,raw_material',
      'd,Five,EA,,',
    ].join('\n'));
    expect(problems.map((p) => [p.line, p.code])).toEqual([
      [2, 'item_import_required'], [3, 'item_import_type'], [4, 'item_import_role'], [5, 'item_import_role_stock'], [6, 'item_import_repeated'],
    ]);
    expect(itemsFromCsv('code,name\nA,B\n').problems[0]).toMatchObject({ code: 'item_import_header', details: { missing: 'unit' } });
    expect(itemsFromCsv('code,name,unit,unit\nA,B,C,D\n').problems[0]).toMatchObject({ code: 'item_import_header', details: { unknown: 'unit' } });
  });

  it('offers a sample that reads back cleanly', () => {
    expect(itemsFromCsv(sampleItemCsv()).problems).toEqual([]);
  });
});

describe.skipIf(!integrationEnabled)('item import', () => {
  let app: FastifyInstance;
  let data: TestData;
  let T: TestTenant;
  let manager: string;
  let auditor: string;
  const accounts: Record<string, string> = {};
  let glass: string;

  beforeAll(async () => {
    app = await startApp();
    data = new TestData();
    T = await data.tenant('item-import');
    manager = (await login(app, (await data.user('ii-admin', { tenant: T, role: 'tenant_admin' })).email)).accessToken;
    auditor = (await login(app, (await data.user('ii-auditor', { tenant: T, role: 'auditor' })).email)).accessToken;
    const coa = (await data.owner.query(`INSERT INTO chart_of_accounts (legal_entity_id, name) VALUES ($1, 'Items') RETURNING id`, [T.entityId])).rows[0].id;
    for (const [code, type, active, blocked] of [
      ['1300', 'ASSET', true, false], ['1390', 'ASSET', false, false], ['13', 'ASSET', true, true], ['5000', 'EXPENSE', true, false], ['4000', 'REVENUE', true, false],
    ] as const) {
      accounts[code] = (await data.owner.query(
        `INSERT INTO account (chart_of_accounts_id, code, name_en, name_ar, account_type, normal_balance, active_from, is_active, blocked_for_posting)
         VALUES ($1, $2, $2, $2, $3, 'DEBIT', '2026-01-01', $4, $5) RETURNING id`, [coa, code, type, active, blocked]
      )).rows[0].id;
    }
    expect((await call(app, 'POST', `/entities/${T.entityId}/items`, { token: manager, body: { code: 'OLD', name: 'Existing', baseUomCode: 'BOX' } })).status).toBe(201);
    glass = (await data.owner.query(`INSERT INTO item_category (tenant_id, legal_entity_id, code, name) VALUES ($1, $2, 'GLASS', 'Glassware') RETURNING id`, [T.tenantId, T.entityId])).rows[0].id;
    await data.owner.query(`INSERT INTO item_category (tenant_id, legal_entity_id, code, name, is_active) VALUES ($1, $2, 'GONE', 'Retired', false)`, [T.tenantId, T.entityId]);
  });

  afterAll(async () => {
    await data?.cleanup();
    await app?.close();
  });

  const send = (csv: string, extra: object = {}, token = manager) =>
    call(app, 'POST', `/entities/${T.entityId}/items/import`, { token, body: { fileName: 'items.csv', csv, idempotencyKey: randomUUID(), ...extra } });

  it('checks codes and accounts against the company, adding nothing while any row is wrong', async () => {
    const refused = await send([
      'code,name,unit,inventory_account,cogs_account,sales_account,category',
      'NEW,Fine,KG,1300,5000,4000,glass',
      'old,Taken,EA,,,',
      'X1,Unknown,EA,9999,,',
      'X2,Inactive,EA,1390,,',
      'X3,Heading,EA,13,,',
      'X4,Wrong type,EA,,4000,',
      'X5,No such category,EA,,,,NOPE',
      'X6,Retired category,EA,,,,GONE',
    ].join('\n'));
    expect(refused.status).toBe(400);
    expect(refused.body.code).toBe('item_import_problems');
    expect(refused.body.problems.map((p: { item: string; code: string }) => [p.item, p.code])).toEqual([
      ['old', 'item_code_taken'], ['X1', 'item_import_account'], ['X2', 'setup_account_inactive'], ['X3', 'account_blocked'], ['X4', 'setup_account_type'],
      ['X5', 'item_import_category'], ['X6', 'item_category_inactive'],
    ]);
    expect(refused.body.problems[5].details).toEqual({ category: 'NOPE' });
    expect(refused.body.problems[4].details).toMatchObject({ setupAccount: 'cogs', needed: 'expense' });
    const none = await data.owner.query(`SELECT count(*)::int AS n FROM item WHERE legal_entity_id = $1 AND code = 'NEW'`, [T.entityId]);
    expect(none.rows[0].n).toBe(0);
  });

  it('previews, then adds every item with its unit and accounts, once', async () => {
    const csv = 'code,name,name_ar,unit,type,production_role,inventory_account,cogs_account,sales_account,الفئة\nRM-1,Flour,طحين,box,stock,raw_material,1300,5000,,Glass\nSV-1,Delivery,,TRIP,service,,,,4000,\n';
    const checked = await send(csv, { dryRun: true });
    expect(checked.status).toBe(200);
    expect(checked.body).toMatchObject({ dryRun: true, problems: [], items: [{ code: 'RM-1', newUnit: false }, { code: 'SV-1', newUnit: true }] });

    const key = randomUUID();
    const added = await send(csv, { idempotencyKey: key });
    expect(added.status).toBe(201);
    const rows = await data.owner.query(
      `SELECT i.code, i.name_ar, i.item_type, i.production_role, i.valuation_method, u.code AS unit,
              i.inventory_account_id, i.cogs_account_id, i.sales_account_id, i.category_id
       FROM item i JOIN uom u ON u.id = i.base_uom_id WHERE i.legal_entity_id = $1 AND i.code IN ('RM-1', 'SV-1') ORDER BY i.code`, [T.entityId]
    );
    expect(rows.rows).toEqual([
      { code: 'RM-1', name_ar: 'طحين', item_type: 'STOCK', production_role: 'RAW_MATERIAL', valuation_method: 'WEIGHTED_AVERAGE', unit: 'BOX',
        inventory_account_id: accounts['1300'], cogs_account_id: accounts['5000'], sales_account_id: null, category_id: glass },
      { code: 'SV-1', name_ar: null, item_type: 'SERVICE', production_role: null, valuation_method: 'WEIGHTED_AVERAGE', unit: 'TRIP',
        inventory_account_id: null, cogs_account_id: null, sales_account_id: accounts['4000'], category_id: null },
    ]);
    const again = await send(csv, { idempotencyKey: key });
    expect(again.status).toBe(200);
    expect(again.body).toMatchObject({ existed: true, importId: added.body.importId });
  });

  it('exports the items in the import columns', async () => {
    const exported = await call(app, 'GET', `/entities/${T.entityId}/items/export`, { token: auditor });
    expect(exported.status).toBe(200);
    expect(exported.body.csv.split('\r\n')).toEqual([
      'code,name,name_ar,barcode,type,unit,production_role,inventory_account,cogs_account,sales_account,category',
      'OLD,Existing,,,stock,BOX,,,,,',
      'RM-1,Flour,طحين,,stock,BOX,raw_material,1300,5000,,GLASS',
      'SV-1,Delivery,,,service,TRIP,,,,4000,',
      '',
    ]);
    const back = itemsFromCsv(exported.body.csv);
    expect(back.problems).toEqual([]);
    expect(back.rows[1]).toMatchObject({ itemType: 'STOCK', productionRole: 'RAW_MATERIAL', inventoryAccount: '1300', category: 'GLASS' });
  });

  it('lets only those who add items import them', async () => {
    expect((await send('code,name,unit\nZ,Z,EA\n', { dryRun: true }, auditor)).status).toBe(403);
    const sample = await call(app, 'GET', `/entities/${T.entityId}/items/import/sample`, { token: auditor });
    expect(sample.status).toBe(200);
    expect(sample.body.csv).toContain('production_role');
  });
});
