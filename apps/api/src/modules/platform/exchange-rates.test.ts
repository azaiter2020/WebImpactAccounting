import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { TestData, call, integrationEnabled, login, startApp, type TestTenant } from '../../test/fixtures.js';

describe.skipIf(!integrationEnabled)('/platform/exchange-rates', () => {
  let app: FastifyInstance;
  let data: TestData;
  let T: TestTenant;
  let operator: string;
  let admin: string;
  // Shared rows outlive the test tenants: tag them to delete them afterwards, and
  // date them on a random day of 2031 so parallel runs never meet on the unique key.
  const tag = `TEST-${randomUUID()}`;
  const day = `2031-${String(1 + Math.floor(Math.random() * 12)).padStart(2, '0')}-${String(1 + Math.floor(Math.random() * 28)).padStart(2, '0')}`;
  const at = (hour: number) => `${day}T${String(hour).padStart(2, '0')}:${String(Math.floor(Math.random() * 60)).padStart(2, '0')}:00.000Z`;
  const t1 = at(1);
  const t2 = at(2);

  beforeAll(async () => {
    app = await startApp();
    data = new TestData();
    T = await data.tenant('xr-platform');
    await data.currencies(T, 'EUR');
    operator = (await login(app, (await data.user('xr-operator', { tenant: T, role: 'platform_operator' })).email)).accessToken;
    admin = (await login(app, (await data.user('xr-admin', { tenant: T, role: 'tenant_admin' })).email)).accessToken;
  });

  afterAll(async () => {
    await data?.owner.query('DELETE FROM exchange_rate WHERE source_reference = $1', [tag]);
    await data?.cleanup();
    await app?.close();
  });

  const load = (rates: object[], token = operator, extra: object = {}) => call(app, 'POST', '/platform/exchange-rates', {
    token, body: { rates, source: 'CENTRAL_BANK', sourceReference: tag, isOfficial: true, ...extra },
  });
  const rate = (over: object = {}) => ({ fromCurrency: 'EUR', toCurrency: 'USD', rateType: 'CLOSING', rate: 1.0821, effectiveAt: t1, ...over });

  it('loads shared rates that every company reads and none can change', async () => {
    const res = await load([rate(), rate({ fromCurrency: 'gbp', rate: 1.2633 }), rate({ effectiveAt: t2, rate: 1.0825 })]);
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ created: 3, unchanged: 0 });
    expect(res.body.rates[1]).toMatchObject({ fromCurrency: 'GBP', toCurrency: 'USD', rate: 1.2633, source: 'CENTRAL_BANK', isOfficial: true, sourceReference: tag });
    const rows = (await data.owner.query('SELECT tenant_id FROM exchange_rate WHERE source_reference = $1', [tag])).rows;
    expect(rows.map((r) => r.tenant_id)).toEqual([null, null, null]);

    // A company sees them as shared, and cannot delete them.
    const seen = await call(app, 'GET', `/exchange-rates?fromCurrency=EUR&toCurrency=USD&rateType=CLOSING&limit=100`, { token: admin });
    const mine = seen.body.rates.filter((r: { sourceReference: string }) => r.sourceReference === tag);
    expect(mine.map((r: { rate: number; shared: boolean }) => [r.rate, r.shared])).toEqual([[1.0825, true], [1.0821, true]]);
    expect((await call(app, 'DELETE', `/exchange-rates/${mine[0].id}`, { token: admin })).status).toBe(403);
  });

  it('loads the same file again without change, and refuses a different value for a rate on file', async () => {
    const again = await load([rate(), rate({ effectiveAt: t2, rate: 1.0825 })]);
    expect(again.status).toBe(201);
    expect(again.body).toMatchObject({ created: 0, unchanged: 2 });

    const changed = await load([rate({ fromCurrency: 'CHF', rate: 1.13 }), rate({ rate: 1.09 })]);
    expect(changed.status).toBe(409);
    expect(changed.body.problems).toEqual([{ index: 1, error: `A shared CLOSING rate EUR/USD at ${t1} is already 1.0821, not 1.09` }]);
    // All or none: the CHF rate of the refused load is not there either.
    expect((await data.owner.query(`SELECT 1 FROM exchange_rate WHERE source_reference = $1 AND from_currency = 'CHF'`, [tag])).rowCount).toBe(0);
  });

  it('checks every row before loading any, and says which', async () => {
    const res = await load([rate({ fromCurrency: 'JPY' }), rate({ toCurrency: 'EUR' }), rate({ fromCurrency: 'ZZZ' }), rate({ fromCurrency: 'JPY' })]);
    expect(res.status).toBe(400);
    expect(res.body.problems).toEqual([
      { index: 1, error: 'A rate is between two different currencies' },
      { index: 2, error: 'Not an active currency: ZZZ' },
      { index: 3, error: 'The same rate as row 1 of this load' },
    ]);
    expect((await data.owner.query(`SELECT 1 FROM exchange_rate WHERE source_reference = $1 AND from_currency = 'JPY'`, [tag])).rowCount).toBe(0);
  });

  it('lists the shared rates, latest first, page by page', async () => {
    const seen: number[] = [];
    let cursor: string | null = null;
    do {
      const res = await call(app, 'GET', `/platform/exchange-rates?fromCurrency=EUR&toCurrency=USD&rateType=CLOSING&limit=1${cursor ? `&cursor=${cursor}` : ''}`, { token: operator });
      expect(res.status).toBe(200);
      seen.push(...res.body.rates.filter((r: { sourceReference: string }) => r.sourceReference === tag).map((r: { rate: number }) => r.rate));
      cursor = res.body.nextCursor;
    } while (cursor && seen.length < 2);
    expect(seen).toEqual([1.0825, 1.0821]);
  });

  it('deletes a shared rate nothing used', async () => {
    const id = (await data.owner.query(`SELECT id FROM exchange_rate WHERE source_reference = $1 AND from_currency = 'GBP'`, [tag])).rows[0].id;
    expect((await call(app, 'DELETE', `/platform/exchange-rates/${id}`, { token: operator })).status).toBe(204);
    expect((await call(app, 'DELETE', `/platform/exchange-rates/${id}`, { token: operator })).status).toBe(404);
    // A company's own rate is not the platform's to delete.
    const own = await call(app, 'POST', '/exchange-rates', {
      token: admin, body: { fromCurrency: 'EUR', toCurrency: 'USD', rateType: 'SPOT', rate: 1.1, effectiveAt: t1, source: 'MANUAL' },
    });
    expect(own.status).toBe(201);
    expect((await call(app, 'DELETE', `/platform/exchange-rates/${own.body.id}`, { token: operator })).status).toBe(404);
  });

  it('is for platform operators only', async () => {
    expect((await load([rate({ effectiveAt: at(3) })], admin)).status).toBe(403);
    expect((await call(app, 'GET', '/platform/exchange-rates', { token: admin })).status).toBe(403);
  });
});
