import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { TestData, integrationEnabled, login, startApp, type TestTenant } from '../test/fixtures.js';

/**
 * Every GET route in the API description, called by a tenant administrator with ids
 * that name nothing (and then with ids that are not ids at all), must answer as a
 * refusal or an empty result: a 4xx or a 2xx, never a 5xx. A 500 here is a route that
 * trusts its input or its data too much.
 */
describe.skipIf(!integrationEnabled)('GET routes never answer a server error', () => {
  let app: FastifyInstance;
  let data: TestData;
  let T: TestTenant;
  let token: string;
  let admin: string;
  let paths: string[];

  beforeAll(async () => {
    app = await startApp();
    data = new TestData();
    T = await data.tenant('probe');
    admin = (await data.user('probe-admin', { tenant: T, role: 'tenant_admin' })).email;
    token = (await login(app, admin)).accessToken;
    await app.ready();
    const spec = app.swagger() as { paths: Record<string, Record<string, unknown>> };
    paths = Object.entries(spec.paths).filter(([, ops]) => 'get' in ops).map(([path]) => path);
  }, 60_000);

  afterAll(async () => {
    await app?.close();
    await data?.cleanup();
  });

  const sweep = async (idFor: (name: string) => string) => {
    const failures: string[] = [];
    for (const path of paths) {
      const url = path.replace(/\{(\w+)\}/g, (_, name: string) => encodeURIComponent(idFor(name)));
      const res = await app.inject({ method: 'GET', url, headers: { authorization: `Bearer ${token}` } });
      if (res.statusCode >= 500) failures.push(`${res.statusCode} GET ${url} ${res.body.slice(0, 160)}`);
    }
    return failures;
  };

  it('with ids that name nothing', async () => {
    expect(paths.length).toBeGreaterThan(100);
    expect(await sweep((name) => (name === 'entityId' ? T.entityId : randomUUID()))).toEqual([]);
  }, 300_000);

  it('with ids that are not ids', async () => {
    expect(await sweep((name) => (name === 'entityId' ? T.entityId : 'not-an-id'))).toEqual([]);
  }, 300_000);

  it('with a company id that is not one', async () => {
    expect(await sweep(() => 'not-an-id')).toEqual([]);
  }, 300_000);

  // Each query parameter a GET publishes, given a value of the wrong kind (all at once,
  // then a random uuid for the ones named like ids), with ids that name nothing in the path.
  it('with query values of the wrong kind', async () => {
    const spec = app.swagger() as { paths: Record<string, Record<string, { parameters?: Array<{ in: string; name: string }> }>> };
    const failures: string[] = [];
    for (const [path, ops] of Object.entries(spec.paths)) {
      const names = (ops['get']?.parameters ?? []).filter((p) => p.in === 'query').map((p) => p.name);
      if (names.length === 0) continue;
      const base = path.replace(/\{(\w+)\}/g, (_, name: string) => (name === 'entityId' ? T.entityId : randomUUID()));
      for (const value of ['zz-not-valid', '-1', '99999999999999999999', '2026-02-30']) {
        const query = names.map((name) => `${encodeURIComponent(name)}=${encodeURIComponent(value)}`).join('&');
        const res = await app.inject({ method: 'GET', url: `${base}?${query}`, headers: { authorization: `Bearer ${token}` } });
        if (res.statusCode >= 500) failures.push(`${res.statusCode} GET ${path}?${query} ${res.body.slice(0, 160)}`);
      }
    }
    expect(failures).toEqual([]);
  }, 300_000);

  // Every write that publishes a body, given one with each top-level field set to a value
  // of the wrong kind or out of range. Ids in the path name nothing (or the test company).
  // Some calls may succeed and write to the test tenant, which is removed afterwards; a call
  // that signs the test user out is followed by a fresh sign-in.
  it('with body values of the wrong kind or out of range', async () => {
    type Op = { requestBody?: { content?: Record<string, { schema?: { properties?: Record<string, unknown> } }> } };
    const spec = app.swagger() as { paths: Record<string, Record<string, Op>> };
    const failures: string[] = [];
    const values: unknown[] = ['zz-not-valid', -1, 1e20, '2026-02-30', '99999999999999999999.9999', '1e400', 'x'.repeat(5000)];
    for (const [path, ops] of Object.entries(spec.paths)) {
      if (/\/(logout|me|sessions|password|mfa|auth)\b/.test(path)) continue;
      for (const method of ['post', 'put', 'patch'] as const) {
        const props = ops[method]?.requestBody?.content?.['application/json']?.schema?.properties;
        if (!props || Object.keys(props).length === 0) continue;
        const url = path.replace(/\{(\w+)\}/g, (_, name: string) => (name === 'entityId' ? T.entityId : randomUUID()));
        for (const value of values) {
          // An array of objects (lines) gets one item with each of its fields set to the value.
          const fill = (schema: unknown): unknown => {
            const item = (schema as { type?: string; items?: { properties?: Record<string, unknown> } });
            return item?.type === 'array' && item.items?.properties
              ? [Object.fromEntries(Object.keys(item.items.properties).map((key) => [key, value]))]
              : value;
          };
          const body = Object.fromEntries(Object.entries(props).map(([key, schema]) => [key, fill(schema)]));
          const send = () => app.inject({
            method: method.toUpperCase() as 'POST', url, headers: { authorization: `Bearer ${token}` }, payload: body,
          });
          let res = await send();
          if (res.statusCode === 401) {
            token = (await login(app, admin)).accessToken;
            res = await send();
          }
          // 501 is an answer, not a failure: the route says it does nothing.
          if (res.statusCode >= 500 && res.statusCode !== 501) failures.push(`${res.statusCode} ${method.toUpperCase()} ${path} ${JSON.stringify(value).slice(0, 30)} ${res.body.slice(0, 160)}`);
        }
      }
    }
    expect(failures).toEqual([]);
  }, 600_000);

  // Writes too, with an empty body, but only on routes naming a record besides the company:
  // given ids that are not ids, or that name nothing, they find nothing to change.
  const writeSweep = async (idFor: () => string) => {
    const spec = app.swagger() as { paths: Record<string, Record<string, unknown>> };
    const failures: string[] = [];
    for (const [path, ops] of Object.entries(spec.paths)) {
      if (!/\{(?!entityId\})\w+\}/.test(path)) continue;
      const url = path.replace(/\{(\w+)\}/g, (_, name: string) => (name === 'entityId' ? T.entityId : idFor()));
      for (const method of ['post', 'put', 'patch', 'delete'] as const) {
        if (!(method in ops)) continue;
        const res = await app.inject({
          method: method.toUpperCase() as 'POST', url,
          headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, payload: '{}',
        });
        if (res.statusCode >= 500) failures.push(`${res.statusCode} ${method.toUpperCase()} ${url} ${res.body.slice(0, 160)}`);
      }
    }
    return failures;
  };

  it('writes to records whose ids are not ids', async () => {
    expect(await writeSweep(() => 'not-an-id')).toEqual([]);
  }, 300_000);

  it('writes to records that do not exist', async () => {
    expect(await writeSweep(() => randomUUID())).toEqual([]);
  }, 300_000);

  // Numbers a column cannot hold (NUMERIC(19,4) amounts, NUMERIC(19,8) rates), in otherwise
  // valid requests: refused as 400, and a rate too small to keep is not stored as zero.
  it('refuses numbers too large or too small for their column', async () => {
    await data.currencies(T, 'EUR');
    const post = (url: string, payload: object) => app.inject({ method: 'POST', url, headers: { authorization: `Bearer ${token}` }, payload });
    const customer = (creditLimit: number) => post(`/api/v1/entities/${T.entityId}/customers`, { code: `P${randomUUID().slice(0, 8)}`, name: 'Probe', creditLimit });
    const rate = (value: number) => post('/api/v1/exchange-rates', {
      fromCurrency: 'EUR', toCurrency: 'USD', rateType: 'SPOT', rate: value, source: 'MANUAL',
      effectiveAt: `20${String(10 + Math.floor(Math.random() * 80))}-0${1 + Math.floor(Math.random() * 9)}-1${Math.floor(Math.random() * 9)}T00:00:00Z`,
    });
    const seen = {
      creditLimitHuge: (await customer(1e20)).statusCode,
      creditLimitMax: (await customer(999_999_999_999_999)).statusCode,
      rateHuge: (await rate(1e20)).statusCode,
      rateOk: (await rate(1.2345)).statusCode,
      rateTiny: (await rate(1e-12)).statusCode,
    };
    expect(seen).toEqual({ creditLimitHuge: 400, creditLimitMax: 201, rateHuge: 400, rateOk: 201, rateTiny: 400 });
  });
});
