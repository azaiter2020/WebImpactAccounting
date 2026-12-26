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
  let paths: string[];

  beforeAll(async () => {
    app = await startApp();
    data = new TestData();
    T = await data.tenant('probe');
    token = (await login(app, (await data.user('probe-admin', { tenant: T, role: 'tenant_admin' })).email)).accessToken;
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
});
