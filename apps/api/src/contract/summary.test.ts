import { describe, expect, it } from 'vitest';
import { breakingChanges, contractOf, notJsonSchema, pathParameterMismatches, type OpenApi } from './summary.js';

const spec = (): OpenApi => ({
  paths: {
    '/api/v1/journals/{id}': {
      get: {
        parameters: [{ in: 'path', name: 'id', required: true }, { in: 'query', name: 'expand' }],
        responses: {
          '200': { content: { 'application/json': { schema: {
            type: 'object', required: ['id', 'lines'],
            properties: {
              id: { type: 'string' }, memo: { type: 'string' },
              lines: { type: 'array', items: { type: 'object', required: ['accountId'], properties: { accountId: { type: 'string' }, note: { type: 'string' } } } },
            },
          } } } },
          '404': { content: { 'application/json': { schema: { type: 'object', required: ['error'], properties: { error: { type: 'string' } } } } } },
        },
      },
    },
    '/api/v1/journals': {
      post: {
        requestBody: { required: true, content: { 'application/json': { schema: {
          type: 'object', required: ['date'], properties: { date: { type: 'string' }, memo: { type: 'string' } },
        } } } },
        responses: { '201': { content: { 'application/json': { schema: {
          anyOf: [
            { type: 'object', required: ['id', 'kind'], properties: { id: { type: 'string' }, kind: { type: 'string' } } },
            { type: 'object', required: ['id'], properties: { id: { type: 'string' }, kind: { type: 'string' } } },
          ],
        } } } } },
      },
    },
  },
});

describe('API contract summary', () => {
  it('keeps parameters, request fields and the fields each response always has', () => {
    expect(contractOf(spec())).toEqual({
      'GET /api/v1/journals/{id}': {
        parameters: ['path:id', 'query:expand?'],
        body: null,
        responses: { '200': ['id', 'lines', 'lines[].accountId'], '404': ['error'] },
      },
      'POST /api/v1/journals': {
        parameters: [],
        body: ['date', 'memo?'],
        // `kind` is in one branch of the union only, so it is not always there.
        responses: { '201': ['id'] },
      },
    });
  });

  it('finds no breaking change in the same contract or in additions', () => {
    const before = contractOf(spec());
    const s = spec();
    s.paths['/api/v1/accounts'] = { get: { responses: { '200': {} } } };
    s.paths['/api/v1/journals/{id}']!['get']!.parameters!.push({ in: 'query', name: 'lang' });
    expect(breakingChanges(before, contractOf(spec()))).toEqual([]);
    expect(breakingChanges(before, contractOf(s))).toEqual([]);
  });

  it('reports what would break a client', () => {
    const before = contractOf(spec());
    const s = spec();
    const get = s.paths['/api/v1/journals/{id}']!['get']!;
    get.parameters![1]!.required = true; // optional query parameter now required
    const ok = get.responses!['200']!.content!['application/json']!.schema!;
    ok.required = ['id']; // lines no longer always there
    delete get.responses!['404']; // a status gone
    const post = s.paths['/api/v1/journals']!['post']!;
    const body = post.requestBody!.content!['application/json']!.schema!;
    body.required = ['date', 'currency'];
    body.properties = { date: { type: 'string' }, currency: { type: 'string' } }; // memo removed, currency required
    expect(breakingChanges(before, contractOf(s)).sort()).toEqual([
      'GET /api/v1/journals/{id}: parameter query:expand is now required',
      'GET /api/v1/journals/{id}: response 200 no longer always has lines',
      'GET /api/v1/journals/{id}: response 200 no longer always has lines[].accountId',
      'GET /api/v1/journals/{id}: response 404 removed',
      'POST /api/v1/journals: body field memo removed',
      'POST /api/v1/journals: new required body field currency',
    ]);
    delete s.paths['/api/v1/journals'];
    expect(breakingChanges(before, contractOf(s))).toContain('POST /api/v1/journals: removed');
  });

  it('spots zod objects and wrong path parameters, but not a field called shape', () => {
    const s = spec();
    expect(notJsonSchema(s)).toEqual([]);
    expect(pathParameterMismatches(s)).toEqual([]);
    const body = s.paths['/api/v1/journals']!['post']!.requestBody!.content!['application/json']!.schema!;
    body.properties!['shape'] = { type: 'string' };
    expect(notJsonSchema(s)).toEqual([]);
    (body as Record<string, unknown>)['def'] = { type: 'object', shape: {} };
    expect(notJsonSchema(s)[0]).toBe('#/paths//api/v1/journals/post/requestBody/content/application/json/schema');
    s.paths['/api/v1/journals/{id}']!['get']!.parameters![0]!.name = 'def';
    expect(pathParameterMismatches(s)).toEqual(['GET /api/v1/journals/{id}: has [def], path names [id]']);
  });
});
