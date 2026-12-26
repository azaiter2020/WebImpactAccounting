#!/usr/bin/env node
/**
 * Consumer side of the API contract (T-017, without Pact): every API address the web
 * app builds, and every one its unit tests expect it to call, must be a route the API
 * publishes in apps/api/src/contract/openapi-contract.json (T-016). A route renamed or
 * removed in the API while the web still calls it fails here, before anyone clicks.
 *
 *   node scripts/check-web-api-calls.mjs
 *
 * Addresses are read from the source: '/api/v1/...' strings and `/api/v1/...` templates.
 * A `${...}` part stands for anything; a query string and a trailing `${...}` that does
 * not start a path segment (an optional suffix or query) are left out. Paths are compared,
 * not methods. Addresses built entirely elsewhere (a variable holding the whole path) are
 * not seen.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** The API addresses written in a source file: strings and templates starting with /api/v1/. */
export function addressesIn(source) {
  const found = [];
  let i = 0;
  while ((i = source.indexOf('/api/v1/', i)) !== -1) {
    const quote = source[i - 1];
    const start = i;
    i += 1;
    if (quote === "'" || quote === '"') {
      const end = source.indexOf(quote, start);
      if (end !== -1) found.push({ text: source.slice(start, end), template: false });
      continue;
    }
    if (quote !== '`') continue;
    // A template: read to its closing backtick, skipping over ${ ... } with nested braces and strings.
    let j = start;
    let text = '';
    let ok = false;
    while (j < source.length) {
      const c = source[j];
      if (c === '`') { ok = true; break; }
      if (c === '$' && source[j + 1] === '{') {
        let depth = 1;
        let k = j + 2;
        while (k < source.length && depth > 0) {
          const d = source[k];
          if (d === '{') depth += 1;
          else if (d === '}') depth -= 1;
          else if (d === '`' || d === "'" || d === '"') {
            const close = source.indexOf(d, k + 1);
            if (close === -1) break;
            k = close;
          }
          k += 1;
        }
        text += '\u2026';
        j = k;
        continue;
      }
      text += c;
      j += 1;
    }
    if (ok) found.push({ text, template: true });
  }
  return found;
}

const escape = (s) => s.replace(/[.*+?^$()|[\]\\{}]/g, '\\$&');
const trimSlash = (p) => (p.length > 1 && p.endsWith('/') ? p.slice(0, -1) : p);

/** The path part of an address, query and optional suffix left out. Null when nothing is left to check. */
export function pathOf({ text, template }) {
  let p = text.split('?')[0];
  // A trailing ${...} glued to the previous segment adds a query or an optional part.
  if (template) p = p.replace(/([^/])\u2026$/, '$1');
  p = trimSlash(p);
  return p === '/api/v1' ? null : p;
}

/**
 * Whether an address path can be one of the published routes, or the start of one
 * (a base that the code extends, such as `.../reports`).
 */
export function published(addressPath, routes, template) {
  const routeRe = (r) => new RegExp(`^${r.split(/\{[^}]+\}/).map(escape).join('[^/]+')}$`);
  const matches = (concrete) => {
    const segments = concrete.split('/').length;
    return routes.some((r) => {
      const parts = r.split('/');
      // The whole route, or its first segments when the address is a base.
      return parts.length >= segments && routeRe(parts.slice(0, segments).join('/')).test(concrete);
    });
  };
  if (!template) return matches(addressPath);
  // A ${...} part is one segment or several: either the address with sample segments is a route,
  // or the address read as a pattern covers a route.
  if (matches(addressPath.replace(/\u2026/g, 'x'))) return true;
  const re = new RegExp(`^${addressPath.split('\u2026').map(escape).join('.+')}(/.*)?$`);
  return routes.some((r) => re.test(r.replace(/\{[^}]+\}/g, 'P')));
}

export function routesOf(contract) {
  return [...new Set(Object.keys(contract).map((op) => trimSlash(op.split(' ')[1])))];
}

export function check(files, routes) {
  const problems = [];
  let checked = 0;
  for (const [file, source] of files) {
    for (const address of addressesIn(source)) {
      const p = pathOf(address);
      if (!p) continue;
      checked += 1;
      if (!published(p, routes, address.template)) problems.push(`${file}: ${address.text.replace(/\u2026/g, '${…}')}`);
    }
  }
  return { problems, checked };
}

function sourceFiles(dir) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...sourceFiles(p));
    else if (/\.(ts|tsx)$/.test(entry.name)) out.push(p);
  }
  return out;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const contract = JSON.parse(fs.readFileSync(path.join(ROOT, 'apps/api/src/contract/openapi-contract.json'), 'utf8'));
  const web = path.join(ROOT, 'apps/web/src');
  const files = sourceFiles(web).map((f) => [path.relative(ROOT, f).replace(/\\/g, '/'), fs.readFileSync(f, 'utf8')]);
  const { problems, checked } = check(files, routesOf(contract));
  if (problems.length > 0) {
    console.error(`The web calls ${problems.length} address(es) the API does not publish:`);
    for (const p of problems) console.error(`  ${p}`);
    process.exit(1);
  }
  console.log(`Web API calls OK (${checked} addresses in ${files.length} files match published routes).`);
}
