import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { TestData, call, integrationEnabled, login, startApp, type TestTenant } from '../../test/fixtures.js';
import { configuredRateProvider, registerRateProvider, type FeedResult, type RateProvider } from './rate-feed.js';

// The pair KWD/OMR is used by no other test, so these shared rates meet no one else's.
describe.skipIf(!integrationEnabled)('/platform/exchange-rate-feed', () => {
  let app: FastifyInstance;
  let data: TestData;
  let T: TestTenant;
  let operator: string;
  let admin: string;
  const name = `test-feed-${randomUUID().slice(0, 8)}`;
  const tag = `TEST-FEED-${randomUUID()}`;
  const day = `2032-${String(1 + Math.floor(Math.random() * 12)).padStart(2, '0')}-${String(1 + Math.floor(Math.random() * 28)).padStart(2, '0')}`;
  let answer: () => Promise<FeedResult> = async () => ({ rates: [], effectiveAt: `${day}T16:00:00Z` });
  const provider: RateProvider = { name, source: 'PROVIDER', isOfficial: false, fetchRates: () => answer() };
  let unregister: () => void = () => {};
  const saved = process.env['EXCHANGE_RATE_FEED_PROVIDER'];

  beforeAll(async () => {
    app = await startApp();
    data = new TestData();
    T = await data.tenant('rate-feed');
    operator = (await login(app, (await data.user('rate-feed-operator', { tenant: T, role: 'platform_operator' })).email)).accessToken;
    admin = (await login(app, (await data.user('rate-feed-admin', { tenant: T, role: 'tenant_admin' })).email)).accessToken;
  });

  afterEach(() => {
    unregister();
    if (saved === undefined) delete process.env['EXCHANGE_RATE_FEED_PROVIDER'];
    else process.env['EXCHANGE_RATE_FEED_PROVIDER'] = saved;
  });

  afterAll(async () => {
    await data?.owner.query('DELETE FROM exchange_rate WHERE source_reference = $1', [tag]);
    await data?.owner.query('DELETE FROM exchange_rate_feed_run WHERE provider = $1', [name]);
    await data?.cleanup();
    await app?.close();
  });

  const useProvider = () => {
    unregister = registerRateProvider(provider);
    process.env['EXCHANGE_RATE_FEED_PROVIDER'] = name;
  };
  const feed = (token = operator) => call(app, 'GET', '/platform/exchange-rate-feed', { token });
  const runNow = (token = operator) => call(app, 'POST', '/platform/exchange-rate-feed/runs', { token, body: { rateDate: day } });
  const shared = async () => (await data.owner.query(
    `SELECT trim(from_currency) || '/' || trim(to_currency) AS pair, rate_type, rate::text AS rate, source, is_official
     FROM exchange_rate WHERE tenant_id IS NULL AND source_reference = $1 ORDER BY rate_type, pair`, [tag]
  )).rows;

  it('does nothing until a source is set up, and never takes LBP', async () => {
    delete process.env['EXCHANGE_RATE_FEED_PROVIDER'];
    const res = await feed();
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ provider: null, problem: null, rateTypes: ['SPOT', 'CLOSING'], schedule: '0 18 * * 1-5' });
    expect(res.body.neverFromFeed.map((c: { currency: string }) => c.currency)).toEqual(['LBP']);
    const run = await runNow();
    expect(run.status).toBe(409);
    expect(run.body.error).toMatch(/^No exchange-rate source is set up/);
    expect(configuredRateProvider('none')).toBeNull();
  });

  it('is for platform operators only', async () => {
    expect((await feed(admin)).status).toBe(403);
    expect((await runNow(admin)).status).toBe(403);
  });

  it('says so when the setting names no provider', async () => {
    process.env['EXCHANGE_RATE_FEED_PROVIDER'] = `${name}-missing`;
    expect((await feed()).body.problem).toBe(`EXCHANGE_RATE_FEED_PROVIDER names "${name}-missing", which is not a registered rate provider`);
    expect((await runNow()).status).toBe(409);
  });

  it('loads the day as SPOT and CLOSING, leaving out LBP and currencies not in the catalogue', async () => {
    useProvider();
    answer = async () => ({
      rates: [
        { fromCurrency: 'KWD', toCurrency: 'OMR', rate: '1.2534' },
        { fromCurrency: 'omr', toCurrency: 'kwd', rate: 0.79783, source: 'CALCULATED' },
        { fromCurrency: 'OMR', toCurrency: 'LBP', rate: 232000 },
        { fromCurrency: 'XYZ', toCurrency: 'OMR', rate: 3 },
      ],
      effectiveAt: `${day}T16:00:00Z`,
      sourceReference: tag,
    });
    const run = await runNow();
    expect(run.status).toBe(201);
    expect(run.body).toMatchObject({
      provider: name, rate_date: day, status: 'SUCCEEDED', rates_created: 4, rates_unchanged: 0, skipped_currencies: ['LBP', 'XYZ'],
      error: null, source_reference: tag,
    });
    expect(await shared()).toEqual([
      { pair: 'KWD/OMR', rate_type: 'CLOSING', rate: '1.25340000', source: 'PROVIDER', is_official: false },
      { pair: 'OMR/KWD', rate_type: 'CLOSING', rate: '0.79783000', source: 'CALCULATED', is_official: false },
      { pair: 'KWD/OMR', rate_type: 'SPOT', rate: '1.25340000', source: 'PROVIDER', is_official: false },
      { pair: 'OMR/KWD', rate_type: 'SPOT', rate: '0.79783000', source: 'CALCULATED', is_official: false },
    ]);

    // Again: nothing new.
    expect((await runNow()).body).toMatchObject({ status: 'SUCCEEDED', rates_created: 0, rates_unchanged: 4 });
    const listed = await feed();
    expect(listed.body.provider).toEqual({ name, source: 'PROVIDER', isOfficial: false });
    expect(listed.body.runs.filter((r: { provider: string }) => r.provider === name)).toHaveLength(2);
  });

  it('records a failed run and loads nothing when a rate differs or the provider fails', async () => {
    useProvider();
    answer = async () => ({
      rates: [{ fromCurrency: 'KWD', toCurrency: 'OMR', rate: 1.3 }, { fromCurrency: 'KWD', toCurrency: 'QAR', rate: 12.1 }],
      effectiveAt: `${day}T16:00:00Z`, sourceReference: tag,
    });
    const differs = await runNow();
    expect(differs.body.status).toBe('FAILED');
    expect(differs.body.error).toMatch(/^2 rate\(s\) differ from the shared rates on file; nothing was loaded/);
    expect((await shared()).some((r: { pair: string }) => r.pair === 'KWD/QAR')).toBe(false);

    answer = async () => { throw new Error('service unavailable'); };
    expect((await runNow()).body).toMatchObject({ status: 'FAILED', error: 'The provider did not give the rates: service unavailable' });

    answer = async () => ({ rates: [{ fromCurrency: 'KWD', toCurrency: 'OMR', rate: 0 }], effectiveAt: `${day}T16:00:00Z` });
    expect((await runNow()).body.error).toBe('The provider gave KWD/OMR a rate that is not above zero: 0');

    answer = async () => ({ rates: [{ fromCurrency: 'USD', toCurrency: 'LBP', rate: 89500 }], effectiveAt: `${day}T16:00:00Z` });
    expect((await runNow()).body).toMatchObject({
      status: 'FAILED', skipped_currencies: ['LBP'], error: 'The provider gave no rates for the currencies in the catalogue',
    });
  });
});
