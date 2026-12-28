import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { TestData, call, integrationEnabled, login, startApp, type TestTenant } from '../../test/fixtures.js';

describe.skipIf(!integrationEnabled)('sales price lists', () => {
  let app: FastifyInstance;
  let data: TestData;
  let T: TestTenant;
  let manager: string;
  let clerk: string;
  let buyer: string;
  let customer: string;
  let other: string;
  let box: string;
  let tape: string;

  beforeAll(async () => {
    app = await startApp();
    data = new TestData();
    T = await data.tenant('prices');
    manager = (await login(app, (await data.user('pl-admin', { tenant: T, role: 'tenant_admin' })).email)).accessToken;
    clerk = (await login(app, (await data.user('pl-ar', { tenant: T, role: 'ar_clerk' })).email)).accessToken;
    buyer = (await login(app, (await data.user('pl-po', { tenant: T, role: 'procurement_officer' })).email)).accessToken;
    const post = async (path: string, body: object) => {
      const res = await call(app, 'POST', `/entities/${T.entityId}/${path}`, { token: manager, body });
      expect(res.status, JSON.stringify(res.body)).toBe(201);
      return res.body.id as string;
    };
    customer = await post('customers', { code: 'C-1', name: 'Cedar Foods', currency: 'USD', paymentTermDays: 30 });
    other = await post('customers', { code: 'C-2', name: 'Olive Market', currency: 'USD', paymentTermDays: 30 });
    box = await post('items', { code: 'BOX', name: 'Box', baseUomCode: 'EA' });
    tape = await post('items', { code: 'TAPE', name: 'Tape', baseUomCode: 'EA' });
  });

  afterAll(async () => {
    await app?.close();
    await data?.cleanup();
  });

  const base = () => `/entities/${T.entityId}/price-lists`;
  const lookup = (customerId: string, date: string, currency = 'USD', token = clerk) =>
    call(app, 'GET', `/entities/${T.entityId}/price-lookup?customerId=${customerId}&date=${date}&currency=${currency}`, { token });

  it('prices items from a date on, and a customer on the list gets the price of the day', async () => {
    const made = await call(app, 'POST', base(), { token: manager, body: { code: 'RETAIL', name: 'Retail', currency: 'usd' } });
    expect(made.status).toBe(201);
    expect(made.body).toMatchObject({ code: 'RETAIL', currency: 'USD', is_active: true });
    const id = made.body.id as string;
    expect((await call(app, 'POST', base(), { token: manager, body: { code: 'RETAIL', name: 'Again', currency: 'USD' } })).body.code).toBe('price_list_code_taken');
    expect((await call(app, 'POST', base(), { token: clerk, body: { code: 'X', name: 'X', currency: 'USD' } })).status).toBe(403);

    const set = await call(app, 'POST', `${base()}/${id}/prices`, { token: manager, body: { prices: [
      { itemId: box, validFrom: '2026-01-01', unitPrice: '10' },
      { itemId: box, validFrom: '2026-07-01', unitPrice: '12.5' },
      { itemId: tape, validFrom: '2026-03-01', unitPrice: '2' },
    ] } });
    expect(set.body).toEqual({ saved: 3 });
    // Same item and date twice in one request: refused, nothing saved.
    const twice = await call(app, 'POST', `${base()}/${id}/prices`, { token: manager, body: { prices: [
      { itemId: tape, validFrom: '2026-09-01', unitPrice: '3' }, { itemId: tape, validFrom: '2026-09-01', unitPrice: '4' }] } });
    expect([twice.status, twice.body.code, twice.body.details]).toEqual([400, 'price_given_twice', { row: 2 }]);
    // Setting the same date again replaces the price.
    await call(app, 'POST', `${base()}/${id}/prices`, { token: manager, body: { prices: [{ itemId: box, validFrom: '2026-07-01', unitPrice: '13' }] } });

    expect((await lookup(customer, '2026-08-01')).body).toEqual({ priceList: null, applies: 'none', prices: [] });
    expect((await call(app, 'POST', `${base()}/${id}/customers`, { token: manager, body: { customerId: customer } })).status).toBe(200);

    const august = (await lookup(customer, '2026-08-01')).body;
    expect(august).toMatchObject({ priceList: { id, code: 'RETAIL', currency: 'USD' }, applies: 'yes' });
    expect(Object.fromEntries(august.prices.map((p: { itemId: string; unitPrice: string }) => [p.itemId, p.unitPrice]))).toEqual({ [box]: '13.0000', [tape]: '2.0000' });
    const february = (await lookup(customer, '2026-02-01')).body;
    expect(february.prices).toEqual([{ itemId: box, unitPrice: '10.0000', validFrom: '2026-01-01' }]);
    expect((await lookup(customer, '2026-08-01', 'EUR')).body).toMatchObject({ applies: 'currency', prices: [] });
    expect((await lookup(other, '2026-08-01')).body.applies).toBe('none');
    expect((await lookup(customer, '2026-08-01', 'USD', buyer)).status).toBe(403);

    const one = (await call(app, 'GET', `${base()}/${id}?date=2026-08-01`, { token: clerk })).body;
    expect(one.customers.map((c: { code: string }) => c.code)).toEqual(['C-1']);
    expect(one.prices.map((p: { item_code: string; valid_from: string; current: boolean }) => [p.item_code, p.valid_from, p.current]))
      .toEqual([['BOX', '2026-07-01', true], ['BOX', '2026-01-01', false], ['TAPE', '2026-03-01', true]]);
    // The printed list names each item in Arabic too and gives its unit.
    expect(Object.keys(one.prices[0])).toEqual(expect.arrayContaining(['item_name_ar', 'uom']));
    const listed = (await call(app, 'GET', base(), { token: clerk })).body.priceLists.find((l: { id: string }) => l.id === id);
    expect(listed).toMatchObject({ item_count: 2, customer_count: 1 });

    // A list no longer used gives no prices; its customers stay on it.
    await call(app, 'PATCH', `${base()}/${id}`, { token: manager, body: { isActive: false } });
    expect((await lookup(customer, '2026-08-01')).body).toMatchObject({ applies: 'inactive', prices: [] });
    await call(app, 'PATCH', `${base()}/${id}`, { token: manager, body: { isActive: true, name: 'Retail 2026' } });

    // A price removed falls back to the one before it.
    const july = one.prices.find((p: { valid_from: string }) => p.valid_from === '2026-07-01').id;
    expect((await call(app, 'DELETE', `${base()}/${id}/prices/${july}`, { token: manager })).status).toBe(204);
    expect((await lookup(customer, '2026-08-01')).body.prices.find((p: { itemId: string }) => p.itemId === box).unitPrice).toBe('10.0000');

    expect((await call(app, 'DELETE', `${base()}/${id}/customers/${other}`, { token: manager })).body.code).toBe('customer_not_on_price_list');
    expect((await call(app, 'DELETE', `${base()}/${id}/customers/${customer}`, { token: manager })).status).toBe(204);
    expect((await lookup(customer, '2026-08-01')).body.applies).toBe('none');
  });

  it('refuses a currency not in use, an unknown item and an unknown list', async () => {
    expect((await call(app, 'POST', base(), { token: manager, body: { code: 'ZZ', name: 'Z', currency: 'XAU' } })).body.code).toBe('currency_not_used');
    const id = (await call(app, 'POST', base(), { token: manager, body: { code: 'WHOLE', name: 'Wholesale', currency: 'USD' } })).body.id as string;
    const unknown = await call(app, 'POST', `${base()}/${id}/prices`, { token: manager,
      body: { prices: [{ itemId: '00000000-0000-4000-8000-000000000000', validFrom: '2026-01-01', unitPrice: '1' }] } });
    expect(unknown.body.code).toBe('item_not_found');
    expect((await call(app, 'GET', `${base()}/00000000-0000-4000-8000-000000000000`, { token: clerk })).body.code).toBe('price_list_not_found');
    expect((await call(app, 'POST', `${base()}/${id}/prices`, { token: manager, body: { prices: [{ itemId: box, validFrom: '2026-01-01', unitPrice: '-1' }] } })).status).toBe(400);
  });
});
