import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { integrationEnabled, startApp } from '../test/fixtures.js';
import { PUBLIC_ROUTES } from '../middleware/public-routes.js';
import { breakingChanges, contractOf, notJsonSchema, pathParameterMismatches, type Contract, type OpenApi } from './summary.js';

/**
 * API contract (T-016). `openapi-contract.json` is the published contract: what each
 * operation takes and always returns, made from the OpenAPI description at /docs/json.
 * A change that would break a client (an operation, response status or always-present
 * response field gone; a request field or parameter removed or newly required) fails
 * here. Any other change fails until the file is brought up to date, so it shows in
 * review:
 *
 *   UPDATE_API_CONTRACT=1 npx vitest run src/contract
 *
 * A deliberate breaking change is published the same way, after its clients are changed.
 */
const FILE = fileURLToPath(new URL('./openapi-contract.json', import.meta.url));
const UPDATE = process.env['UPDATE_API_CONTRACT'] === '1';

describe.skipIf(!integrationEnabled)('API contract (OpenAPI)', () => {
  let app: FastifyInstance;
  let spec: OpenApi;
  let current: Contract;
  beforeAll(async () => {
    app = await startApp();
    spec = (app as unknown as { swagger(): OpenApi }).swagger();
    current = contractOf(spec);
    if (UPDATE) writeFileSync(FILE, `${JSON.stringify(current, null, 1)}\n`);
  });
  afterAll(async () => { await app?.close(); });

  it('describes every schema as JSON Schema, not as zod objects', () => {
    expect(notJsonSchema(spec)).toEqual([]);
  });

  it('names each path parameter as the path does', () => {
    expect(pathParameterMismatches(spec)).toEqual([]);
  });

  it('marks the public routes, and only those, as needing no token', () => {
    const open = Object.entries(spec.paths).flatMap(([path, item]) => Object.entries(item)
      .filter(([, op]) => Array.isArray((op as { security?: unknown[] }).security) && (op as { security: unknown[] }).security.length === 0)
      .map(([method]) => `${method.toUpperCase()} ${path}`));
    const described = (route: string) => route.replace(/:(\w+)/g, '{$1}');
    const listed = PUBLIC_ROUTES.map(described).filter((route) => route.split(' ')[1]! in spec.paths);
    expect(open.sort()).toEqual(listed.sort());
    expect(listed).toContain('POST /api/v1/login');
  });

  it('makes no change that would break a client of the published contract', () => {
    const published = JSON.parse(readFileSync(FILE, 'utf8')) as Contract;
    expect(breakingChanges(published, current)).toEqual([]);
  });

  it('publishes the contract as it is (run with UPDATE_API_CONTRACT=1 after a deliberate change)', () => {
    const published = JSON.parse(readFileSync(FILE, 'utf8')) as Contract;
    const added = Object.keys(current).filter((op) => !(op in published));
    const changed = Object.keys(current).filter((op) => op in published && JSON.stringify(published[op]) !== JSON.stringify(current[op]));
    expect({ added, changed }).toEqual({ added: [], changed: [] });
  });
});
