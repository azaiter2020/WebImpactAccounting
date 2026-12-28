import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { TestData, call, integrationEnabled, login, startApp, type TestTenant } from '../../test/fixtures.js';
import { isDay, pricesFromCsv, samplePriceCsv } from './price-list-import.js';

describe('price list CSV reading', () => {
  it('reads English or Arabic headers, prices with separators, and names problems by line', () => {
    const ok = pricesFromCsv('رمز_الصنف,اعتبارا_من,السعر\r\nBOX,2027-01-01,"1,250.5"\r\nBOX,2027-07-01,٣\r\n');
    expect(ok.problems).toEqual([{ line: 3, item: 'BOX', code: 'price_import_price', message: expect.any(String), details: { value: '٣' } }]);
    expect(ok.rows).toEqual([{ line: 2, itemCode: 'BOX', validFrom: '2027-01-01', unitPrice: '1250.5' }]);

    const bad = pricesFromCsv([
      'item_code,item_name,valid_from,unit_price',
      ',Box,2027-01-01,1', 'BOX,Box,2027-02-30,1', 'BOX,Box,2027-01-01,-1', 'BOX,Box,2027-01-01,1.12345',
      'BOX,Box,2027-01-01,1', 'box,Box,2027-01-01,2',
    ].join('\n'));
    expect(bad.problems.map((p) => [p.line, p.code])).toEqual([
      [2, 'price_import_required'], [3, 'price_import_date'], [4, 'price_import_price'], [5, 'price_import_price'], [7, 'price_import_repeated'],
    ]);
    expect(bad.rows).toHaveLength(1);
    expect(pricesFromCsv('item_code,price_x\nBOX,1').problems[0]).toMatchObject({ line: 1, code: 'price_import_header' });
    expect(pricesFromCsv('item_code,valid_from,unit_price\n').problems[0]?.code).toBe('price_import_empty');
    expect(pricesFromCsv(samplePriceCsv()).problems).toEqual([]);
    expect([isDay('2028-02-29'), isDay('2027-02-29'), isDay('27-01-01')]).toEqual([true, false, false]);
  });
});

describe.skipIf(!integrationEnabled)('price list CSV import and export', () => {
  let app: FastifyInstance;
  let data: TestData;
  let T: TestTenant;
  let manager: string;
  let clerk: string;
  let listId: string;

  beforeAll(async () => {
    app = await startApp();
    data = new TestData();
    T = await data.tenant('price-csv');
    manager = (await login(app, (await data.user('pc-admin', { tenant: T, role: 'tenant_admin' })).email)).accessToken;
    clerk = (await login(app, (await data.user('pc-ar', { tenant: T, role: 'ar_clerk' })).email)).accessToken;
    const post = async (path: string, body: object) => {
      const res = await call(app, 'POST', `/entities/${T.entityId}/${path}`, { token: manager, body });
      expect(res.status, JSON.stringify(res.body)).toBe(201);
      return res.body.id as string;
    };
    await post('items', { code: 'BOX', name: 'Box', baseUomCode: 'EA' });
    await post('items', { code: 'TAPE', name: 'Tape', baseUomCode: 'EA' });
    const old = await post('items', { code: 'OLD', name: 'Old', baseUomCode: 'EA' });
    expect((await call(app, 'PATCH', `/entities/${T.entityId}/items/${old}`, { token: manager, body: { isActive: false } })).status).toBe(200);
    listId = await post('price-lists', { code: 'RETAIL', name: 'Retail', currency: 'USD' });
  });

  afterAll(async () => {
    await app?.close();
    await data?.cleanup();
  });

  const url = (path: string) => `/entities/${T.entityId}/price-lists/${path}`;
  const send = (csv: string, dryRun: boolean, idempotencyKey: string = randomUUID(), token = manager) =>
    call(app, 'POST', url(`${listId}/import`), { token, body: { fileName: 'prices.csv', csv, dryRun, idempotencyKey } });

  it('checks a file, sets its prices all or none, replaces a price on the same date, and exports them back', async () => {
    const wrong = await send('item_code,valid_from,unit_price\nBOX,2027-01-01,10\nNOPE,2027-01-01,1\nOLD,2027-01-01,1\n', true);
    expect(wrong.status).toBe(200);
    expect(wrong.body.problems.map((p: { line: number; code: string }) => [p.line, p.code])).toEqual([[3, 'price_import_item'], [4, 'item_inactive']]);
    const refused = await send('item_code,valid_from,unit_price\nBOX,2027-01-01,10\nNOPE,2027-01-01,1\n', false);
    expect([refused.status, refused.body.code, refused.body.details]).toEqual([400, 'price_import_problems', { count: 1 }]);
    expect((await call(app, 'GET', url(listId), { token: manager })).body.prices).toEqual([]);

    const file = 'item_code,item_name,valid_from,unit_price\nBOX,Box,2027-01-01,10\nbox,,2027-07-01,12.5\nTAPE,Tape,2027-01-01,2\n';
    expect((await send(file, false, randomUUID(), clerk)).status).toBe(403);
    const key = randomUUID();
    const done = await send(file, false, key);
    expect(done.status).toBe(201);
    expect(done.body.prices.map((p: { itemCode: string; unitPrice: string; replaces: string | null }) => [p.itemCode, p.unitPrice, p.replaces]))
      .toEqual([['BOX', '10', null], ['BOX', '12.5', null], ['TAPE', '2', null]]);
    // The same request again gives the same answer and sets nothing twice.
    const again = await send(file, false, key);
    expect([again.status, again.body.existed, again.body.importId]).toEqual([200, true, done.body.importId]);

    const replace = await send('item_code,valid_from,unit_price\nTAPE,2027-01-01,2.75\n', true);
    expect(replace.body.prices).toEqual([{ itemCode: 'TAPE', itemName: 'Tape', validFrom: '2027-01-01', unitPrice: '2.75', replaces: '2.0000' }]);
    expect((await send('item_code,valid_from,unit_price\nTAPE,2027-01-01,2.75\n', false)).status).toBe(201);

    const exported = await call(app, 'GET', url(`${listId}/export`), { token: clerk });
    expect(exported.status).toBe(200);
    expect(exported.body).toEqual({
      count: 3,
      csv: 'item_code,item_name,valid_from,unit_price\r\nBOX,Box,2027-01-01,10.0000\r\nBOX,Box,2027-07-01,12.5000\r\nTAPE,Tape,2027-01-01,2.7500\r\n',
    });
    // The export reads back in as it is.
    expect((await send(exported.body.csv, true)).body.problems).toEqual([]);
    expect((await call(app, 'GET', url('import/sample'), { token: clerk })).body.csv).toBe(samplePriceCsv());
    expect((await call(app, 'GET', url(`${randomUUID()}/export`), { token: clerk })).status).toBe(404);
  });
});
