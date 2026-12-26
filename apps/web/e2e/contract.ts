import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * The API's published contract (T-016, apps/api/src/contract/openapi-contract.json),
 * read as method + path patterns. The browser tests answer the API from fixtures; each
 * call a screen makes is also checked here, so a screen that calls a route the API does
 * not publish, or uses the wrong method on it, fails even though a fixture answered it
 * (T-017 with methods, for the screens and flows the browser tests open).
 */
const contract = JSON.parse(readFileSync(join(__dirname, '..', '..', 'api', 'src', 'contract', 'openapi-contract.json'), 'utf8')) as Record<string, unknown>;

const escape = (s: string) => s.replace(/[.*+?^$()|[\]\\]/g, '\\$&');
const trimSlash = (p: string) => (p.length > 1 && p.endsWith('/') ? p.slice(0, -1) : p);

const operations = Object.keys(contract).map((key) => {
  const [method = '', route = ''] = key.split(' ');
  const pattern = trimSlash(route).split(/\{[^}]+\}/).map(escape).join('[^/]+');
  return { method, re: new RegExp(`^${pattern}$`) };
});

/** Null when the API publishes this method on this path; otherwise why not. */
export function unpublished(method: string, pathname: string): string | null {
  const path = trimSlash(pathname);
  const routes = operations.filter((op) => op.re.test(path));
  if (routes.some((op) => op.method === method)) return null;
  if (routes.length === 0) return `${method} ${pathname}: no such route`;
  return `${method} ${pathname}: the route takes ${[...new Set(routes.map((op) => op.method))].join(', ')}`;
}
