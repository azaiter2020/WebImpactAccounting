import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { TestData, call, integrationEnabled, login, startApp, type TestTenant } from '../test/fixtures.js';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { OWN_MESSAGES, RequestValidationError, orEmptyBody, parseRequest } from './request-validation.js';
import Fastify from 'fastify';
import { serializerCompiler, validatorCompiler } from 'fastify-type-provider-zod';

describe('parseRequest', () => {
  const schema = z.object({ name: z.string().min(1), amount: z.number().min(0).default(0) });

  it('returns the parsed data, defaults applied', () => {
    expect(parseRequest(schema, { name: 'a' })).toEqual({ name: 'a', amount: 0 });
  });

  it('throws a 400 RequestValidationError listing every issue', () => {
    try {
      parseRequest(schema, { name: '', amount: -1 });
      expect.unreachable();
    } catch (error) {
      expect(error).toBeInstanceOf(RequestValidationError);
      const e = error as RequestValidationError;
      expect(e.statusCode).toBe(400);
      expect(e.issues.map((i) => i.path)).toEqual(['name', 'amount']);
      expect(e.message).toMatch(/^name: .+; amount: .+$/);
    }
  });

  it('names the part of the request when the issue has no path', () => {
    expect(() => parseRequest(schema, undefined, 'query')).toThrow(/^query: /);
  });

  const refused = (s: z.ZodType, value: unknown): RequestValidationError => {
    try {
      parseRequest(s, value);
    } catch (error) {
      return error as RequestValidationError;
    }
    throw new Error('accepted');
  };

  it('codes zod\'s own words so the web app can say them in the user\'s language', () => {
    const s = z.object({
      name: z.string().min(1), code: z.string().min(3).max(5), amount: z.number().min(0).max(10), email: z.string().email(),
      kind: z.enum(['A', 'B']), id: z.string().uuid(), lines: z.array(z.string()).min(1), note: z.string(), count: z.number(),
    }).strict();
    const e = refused(s, { name: '', code: 'ab', amount: 11, email: 'x', kind: 'C', id: 'q', lines: [], count: 'one', extra: 1 });
    expect(Object.fromEntries(e.issues.map((i) => [i.path, [i.code, i.details]]))).toEqual({
      name: ['validation_required', undefined],
      code: ['validation_too_short', { minimum: 3 }],
      amount: ['validation_too_high', { maximum: 10 }],
      email: ['validation_email', undefined],
      kind: ['validation_choice', undefined],
      id: ['validation_format', undefined],
      lines: ['validation_too_few', { minimum: 1 }],
      note: ['validation_required', undefined],
      count: ['validation_type', undefined],
      body: ['validation_unknown_field', { names: 'extra' }],
    });
    expect(refused(z.object({ code: z.string().max(2) }), { code: 'abc' }).issues[0]).toMatchObject({ code: 'validation_too_long', details: { maximum: 2 } });
    expect(refused(z.object({ n: z.number().min(5) }), { n: 1 }).issues[0]).toMatchObject({ code: 'validation_too_low', details: { minimum: 5 } });
  });

  it('keeps a schema\'s own message as it is, without a code, when it has none', () => {
    const e = refused(z.object({ name: z.string().min(1, 'Say who it is for') }), { name: '' });
    expect(e.issues[0]).toEqual({ path: 'name', message: 'Say who it is for' });
    expect(e.reply()).toEqual({ error: 'name: Say who it is for', issues: e.issues });
  });

  it('codes the schemas\' own messages, keeping their words', () => {
    const e = refused(z.object({ day: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Invalid date format') }), { day: 'soon' });
    expect(e.issues[0]).toEqual({ path: 'day', message: 'Invalid date format', code: 'validation_date' });
    expect(e.reply()).toMatchObject({ code: 'validation_date', details: { field: 'day' } });
    const nothing = refused(z.object({ a: z.string().optional() }).refine((b) => b.a !== undefined, { message: 'Nothing to change' }), {});
    expect(nothing.reply()).toMatchObject({ code: 'validation_nothing_to_change' });
  });

  it('has a code for every message a schema writes itself', () => {
    const files = (dir: string): string[] => readdirSync(dir).flatMap((name) => {
      const path = join(dir, name);
      if (statSync(path).isDirectory()) return files(path);
      return name.endsWith('.ts') && !name.endsWith('.test.ts') && !path.includes(`${join('src', 'config')}`) ? [path] : [];
    });
    const found = new Set<string>();
    for (const file of files(join(__dirname, '..'))) {
      const text = readFileSync(file, 'utf8');
      // .min(12, 'words') .regex(re, 'words') .refine(fn, 'words'), and { message: 'words' } in refine / addIssue / z.iso.date
      for (const m of text.matchAll(/\.(?:min|max|length|regex|refine)\((?:[^()']|\([^()]*\))*?, '([^']+)'\)/g)) found.add(m[1]!);
      for (const m of text.matchAll(/(?:refine\([^\n]*\{\s*|addIssue\(\{[^}]*|z\.iso\.date\(\{ )message: '([^']+)'/g)) found.add(m[1]!);
      for (const m of text.matchAll(/^\s+message: '([^']+)', path:/gm)) found.add(m[1]!);
      for (const m of text.matchAll(/\}\)\.refine\([^\n]*\{\n\s+message: '([^']+)'/g)) found.add(m[1]!);
    }
    expect(found.size).toBeGreaterThan(20);
    expect([...found].filter((message) => !OWN_MESSAGES[message])).toEqual([]);
  });

  it('puts the first issue\'s code and field at the top of the reply', () => {
    const e = refused(z.object({ code: z.string().min(3) }), { code: 'a' });
    expect(e.reply()).toMatchObject({ code: 'validation_too_short', details: { field: 'code', minimum: 3 } });
  });
});

describe.skipIf(!integrationEnabled)('invalid requests', () => {
  let app: FastifyInstance;
  let data: TestData;
  let T: TestTenant;
  let token: string;

  beforeAll(async () => {
    app = await startApp();
    data = new TestData();
    T = await data.tenant('bad-requests');
    token = (await login(app, (await data.user('bad-admin', { tenant: T, role: 'tenant_admin' })).email)).accessToken;
  });

  afterAll(async () => {
    await data?.cleanup();
    await app?.close();
  });

  // One route of each module that validated with schema.parse and answered 500.
  it.each([
    ['ar-ap-cash', () => `/entities/${T.entityId}/customers`, { name: 42 }],
    ['sales-procurement-inventory', () => `/entities/${T.entityId}/warehouses`, {}],
    ['consolidation-reporting-integrations', () => '/consolidation/groups', { name: '' }],
    ['assets-tax-payroll-projects', () => `/entities/${T.entityId}/asset-categories`, { code: 'X', usefulLifeMonths: -3 }],
  ])('%s answers a bad body with 400 and the issues', async (_module, path, body) => {
    const res = await call(app, 'POST', path(), { token, body });
    expect(res.status).toBe(400);
    expect(typeof res.body.error).toBe('string');
    expect(res.body.issues.length).toBeGreaterThan(0);
    expect(res.body.issues[0]).toEqual({ path: expect.any(String), message: expect.any(String), code: expect.stringMatching(/^validation_/) });
    expect(res.body.code).toBe(res.body.issues[0].code);
    expect(res.body.details.field).toBe(res.body.issues[0].path);
  });

  it('answers a bad query or path with 400', async () => {
    expect((await call(app, 'GET', '/reports/runs?limit=0', { token })).body.issues[0].path).toBe('limit');
    expect((await call(app, 'GET', '/reports/runs/not-a-uuid', { token })).status).toBe(400);
  });
});

describe('a body that may be left out', () => {
  it('reads a missing body (Fastify gives null) as {}, with defaults, and still checks a body sent', async () => {
    const app = Fastify();
    app.setValidatorCompiler(validatorCompiler);
    app.setSerializerCompiler(serializerCompiler);
    app.post('/x', { schema: { body: orEmptyBody(z.object({ note: z.string().default('none'), hold: z.boolean().optional() })) } }, async (request) => ({ body: request.body }));
    expect((await app.inject({ method: 'POST', url: '/x' })).json()).toEqual({ body: { note: 'none' } });
    expect((await app.inject({ method: 'POST', url: '/x', payload: { hold: true } })).json()).toEqual({ body: { note: 'none', hold: true } });
    expect((await app.inject({ method: 'POST', url: '/x', payload: { hold: 'yes' } })).statusCode).toBe(400);
    await app.close();
  });
});

describe('invalidUuidRefusal', () => {
  it('turns Postgres refusing a uuid into a 400 naming the path parameter', async () => {
    const { invalidUuidRefusal } = await import('./request-validation.js');
    const error = Object.assign(new Error('invalid input syntax for type uuid: "abc"'), { code: '22P02' });
    const refusal = invalidUuidRefusal(error, { entityId: '5e22ba88-3685-4682-95e2-46a126e0f3ae', runId: 'abc' });
    expect(refusal?.statusCode).toBe(400);
    expect(refusal?.reply()).toMatchObject({ code: 'validation_format', details: { field: 'runId' } });
    expect(invalidUuidRefusal(error, {})?.issues[0]?.path).toBe('id');
  });

  it('leaves other errors alone', async () => {
    const { invalidUuidRefusal } = await import('./request-validation.js');
    expect(invalidUuidRefusal(Object.assign(new Error('invalid input syntax for type integer: "x"'), { code: '22P02' }), {})).toBeUndefined();
    expect(invalidUuidRefusal(Object.assign(new Error('invalid input syntax for type uuid: "x"'), { code: '23505' }), {})).toBeUndefined();
    expect(invalidUuidRefusal('boom', {})).toBeUndefined();
  });
});

describe('isoDate', () => {
  it('takes real calendar dates only', async () => {
    const { isoDate } = await import('./request-validation.js');
    for (const ok of ['2026-12-26', '2024-02-29', '0001-01-01']) expect(isoDate.safeParse(ok).success).toBe(true);
    for (const bad of ['2026-02-30', '2025-02-29', '2026-13-01', '2026-00-10', '0000-01-01', '26-12-2026', '2026-12-26T00:00']) {
      const result = isoDate.safeParse(bad);
      expect(result.success).toBe(false);
      expect(result.error?.issues[0]?.message).toBe('Invalid date format');
    }
  });
});
