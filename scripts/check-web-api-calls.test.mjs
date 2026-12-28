import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { addressesIn, check, helperAddressesIn, pathOf, routesOf } from './check-web-api-calls.mjs';

const routes = routesOf({
  'GET /api/v1/audit/': {},
  'GET /api/v1/journals/{id}': {},
  'POST /api/v1/entities/{entityId}/recurring-journals/{id}/resume': {},
  'GET /api/v1/entities/{entityId}/reports/trial-balance': {},
  'GET /api/v1/entities/{entityId}/attachments': {},
});

const run = (source) => check([['lib/x.ts', source]], routes);

describe('web API calls against the published routes', () => {
  it('reads strings and templates, with nested templates inside ${...}', () => {
    const found = addressesIn("fetch('/api/v1/audit?limit=5'); fetch(`/api/v1/journals/${encodeURIComponent(id ?? `x`)}${q ? `?${q}` : ''}`);");
    assert.deepEqual(found.map((a) => [a.text, a.template]), [
      ['/api/v1/audit?limit=5', false],
      ['/api/v1/journals/\u2026\u2026', true],
    ]);
    assert.equal(pathOf(found[0]), '/api/v1/audit');
    assert.equal(pathOf(found[1]), '/api/v1/journals/\u2026');
  });

  it('accepts published routes: with ids, trailing slash, queries, test ids and bases', () => {
    const { problems, checked } = run([
      "'/api/v1/audit?x=1'",
      '`/api/v1/journals/${id}`',
      '`/api/v1/entities/${e}/recurring-journals/${id}/resume`',
      '`/api/v1/entities/e-1/recurring-journals/${rent.id}/resume`',
      "'/api/v1/entities/e%201/attachments?ownerId=j%2F1'",
      '`/api/v1/entities/${e}/reports`',
      '`/api/v1/entities/${e}/${path}`',
    ].join(';'));
    assert.deepEqual(problems, []);
    assert.equal(checked, 7);
  });

  it('reports an address the API does not publish', () => {
    const { problems } = run([
      '`/api/v1/entities/${e}/recurring-journals/${id}/restart`',
      "'/api/v1/journal/abc'",
      '`/api/v1/entities/${e}/reports/trial-balanse`',
    ].join(';'));
    assert.deepEqual(problems, [
      'lib/x.ts: /api/v1/entities/${…}/recurring-journals/${…}/restart',
      'lib/x.ts: /api/v1/journal/abc',
      'lib/x.ts: /api/v1/entities/${…}/reports/trial-balanse',
    ]);
  });

  it('reads addresses built on a helper the file defines, and reports a wrong one', () => {
    const source = [
      'const base = (entityId: string) => `/api/v1/entities/${encodeURIComponent(entityId)}`;',
      'fetch(`${base(e)}/recurring-journals/${encodeURIComponent(id)}/resume`);',
      'fetch(`${base(e)}/reports/trial-balance?${q}`);',
      'fetch(`${base(e)}/reports/trial-balanse`);',
      // Not a helper of this file, or not a call at the start: left alone.
      'fetch(`${other(e)}/nowhere`); fetch(`x${base(e)}/nowhere`);',
    ].join('\n');
    assert.deepEqual(helperAddressesIn(source).map((a) => a.text), [
      '/api/v1/entities/\u2026/recurring-journals/\u2026/resume',
      '/api/v1/entities/\u2026/reports/trial-balance?\u2026',
      '/api/v1/entities/\u2026/reports/trial-balanse',
    ]);
    assert.deepEqual(run(source).problems, ['lib/x.ts: /api/v1/entities/${…}/reports/trial-balanse']);
  });

  it('follows a helper built on another, and a constant address', () => {
    const source = [
      "const BASE = '/api/v1/journals';",
      'const base = (entityId: string) => `/api/v1/entities/${entityId}`;',
      'const one = (e: string, id: string) => `${base(e)}/recurring-journals/${id}`;',
      'fetch(`${one(e, id)}/resume`); fetch(`${one(e, id)}/restart`); fetch(`${BASE}/${id}`);',
    ].join('\n');
    assert.deepEqual(run(source).problems, ['lib/x.ts: /api/v1/entities/${…}/recurring-journals/${…}/restart']);
  });
});

