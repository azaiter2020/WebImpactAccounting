import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * The API's published contract (T-016, apps/api/src/contract/openapi-contract.json).
 * The browser tests answer the API from fixtures and fakes; every call a screen makes is
 * checked here against what the API publishes (T-017 without Pact, for the screens and
 * flows the browser tests open):
 *  - the method and path are a published operation;
 *  - each query parameter the screen sends is one the operation takes;
 *  - the body has every required field and no field the operation does not take;
 *  - the fixture's answer has every field the API always returns for that status, so a
 *    fixture cannot drift away from the real API.
 */
type Operation = { parameters: string[]; body: string[] | null; responses: Record<string, string[]> };

const contract = JSON.parse(readFileSync(join(__dirname, '..', '..', 'api', 'src', 'contract', 'openapi-contract.json'), 'utf8')) as Record<string, Operation>;

const escape = (s: string) => s.replace(/[.*+?^$()|[\]\\]/g, '\\$&');
const trimSlash = (p: string) => (p.length > 1 && p.endsWith('/') ? p.slice(0, -1) : p);

const operations = Object.entries(contract).map(([key, operation]) => {
  const [method = '', route = ''] = key.split(' ');
  const pattern = trimSlash(route).split(/\{[^}]+\}/).map(escape).join('[^/]+');
  return { key, method, re: new RegExp(`^${pattern}$`), operation, params: route.split('/').filter((s) => s.startsWith('{')).length };
});

function find(method: string, pathname: string) {
  const path = trimSlash(pathname);
  const routes = operations.filter((op) => op.re.test(path));
  // A literal segment wins over a parameter (`/journals/import` over `/journals/{id}`).
  const op = routes.filter((r) => r.method === method).sort((a, b) => a.params - b.params)[0];
  return { routes, op };
}

/** Null when the API publishes this method on this path; otherwise why not. */
export function unpublished(method: string, pathname: string): string | null {
  const { routes, op } = find(method, pathname);
  if (op) return null;
  if (routes.length === 0) return `${method} ${pathname}: no such route`;
  return `${method} ${pathname}: the route takes ${[...new Set(routes.map((r) => r.method))].join(', ')}`;
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** The values at a contract field path such as `lines[].accountId`, one per array element. */
function valuesAt(value: unknown, path: string): { found: boolean; where: string }[] {
  let current: { value: unknown; where: string }[] = [{ value, where: '' }];
  for (const part of path.split('.')) {
    const name = part.replace(/(\[\])+$/, '');
    const arrays = (part.length - name.length) / 2;
    const next: { value: unknown; where: string }[] = [];
    for (const c of current) {
      if (!isObject(c.value)) continue;
      if (!(name in c.value)) return [{ found: false, where: `${c.where}${c.where ? '.' : ''}${name}` }];
      let items: { value: unknown; where: string }[] = [{ value: c.value[name], where: `${c.where}${c.where ? '.' : ''}${name}` }];
      for (let i = 0; i < arrays; i += 1) {
        items = items.flatMap((it) => (Array.isArray(it.value) ? it.value.map((v, n) => ({ value: v, where: `${it.where}[${n}]` })) : []));
      }
      next.push(...items);
    }
    current = next;
  }
  return current.map((c) => ({ found: true, where: c.where }));
}

/** Fields the value lacks among those the list says are always there (no `?`). */
function missing(list: string[], value: unknown): string[] {
  return list
    .filter((f) => !f.endsWith('?') && f !== '(body)')
    .flatMap((f) => valuesAt(value, f).filter((v) => !v.found).map((v) => v.where));
}

/** Fields in the value that the list does not name, nested fields dotted. */
function unknown(list: string[], value: unknown, prefix = ''): string[] {
  const names = new Set(list.map((f) => f.replace(/\?$/, '')));
  if (Array.isArray(value)) return value.flatMap((v) => unknown(list, v, `${prefix}[]`));
  if (!isObject(value)) return [];
  return Object.entries(value).flatMap(([k, v]) => {
    const field = `${prefix}${prefix ? '.' : ''}${k}`;
    if (!names.has(field)) return [field];
    // A field whose own fields the contract does not list (free-form JSON) is not looked into.
    const hasChildren = [...names].some((n) => n.startsWith(`${field}.`) || n.startsWith(`${field}[]`));
    return hasChildren ? unknown(list, v, field) : [];
  });
}

export type Call = { method: string; url: URL; body?: unknown; status?: number | undefined; answer?: unknown };

/** What in a call does not fit the published contract; empty when all of it does. */
export function callProblems({ method, url, body, status, answer }: Call): string[] {
  const where = `${method} ${url.pathname}`;
  const problem = unpublished(method, url.pathname);
  if (problem) return [problem];
  const { operation } = find(method, url.pathname).op!;
  const out: string[] = [];
  // Many routes read their query or body inside the handler and publish no schema for it;
  // those are checked only where the operation publishes one.
  const queries = new Set(operation.parameters.filter((p) => p.startsWith('query:')).map((p) => p.slice(6).replace(/\?$/, '')));
  if (queries.size > 0) {
    for (const name of new Set(url.searchParams.keys())) {
      if (!queries.has(name)) out.push(`${where}: query parameter ${name} is not one the API takes`);
    }
  }
  if (body !== undefined && body !== null && operation.body) {
    for (const f of missing(operation.body, body)) out.push(`${where}: body lacks required ${f}`);
    for (const f of unknown(operation.body, body)) out.push(`${where}: body field ${f} is not one the API takes`);
  }
  const fields = status === undefined ? undefined : operation.responses[String(status)];
  if (fields && answer !== undefined) {
    for (const f of missing(fields, answer)) out.push(`${where}: the ${status} answer lacks ${f}, which the API always returns`);
  }
  return out;
}
