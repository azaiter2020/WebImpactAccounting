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
 * not seen, except through a helper the same file defines as an arrow function returning an
 * /api/v1/ template (helperAddressesIn).
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** Where the ${ ... } opened at i closes (just past its brace), skipping nested braces and strings. */
function exprEnd(source, i) {
  let depth = 1;
  let k = i + 2;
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
  return k;
}

/**
 * A template literal from start (its first character after the backtick) to its closing backtick:
 * its text with each ${...} as …, the source of each ${...}, and where it ends. Null if it never closes.
 */
function readTemplate(source, start) {
  let j = start;
  let text = '';
  const exprs = [];
  while (j < source.length) {
    const c = source[j];
    if (c === '`') return { text, exprs, end: j };
    if (c === '$' && source[j + 1] === '{') {
      const k = exprEnd(source, j);
      exprs.push({ at: text.length, code: source.slice(j + 2, k - 1).trim() });
      text += '\u2026';
      j = k;
      continue;
    }
    text += c;
    j += 1;
  }
  return null;
}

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
    const t = readTemplate(source, start);
    if (t) found.push({ text: t.text, template: true });
  }
  return found;
}

/** A name at the very start of a template: `${name}` or a call `${name(...)}`. */
function leadingName(t) {
  const first = t.exprs[0];
  if (!first || first.at !== 0) return null;
  const m = /^([A-Za-z_$][\w$]*)(\s*\(.*\))?$/s.exec(first.code);
  return m ? { name: m[1], call: Boolean(m[2]) } : null;
}

/**
 * Addresses built on a helper the same file defines: an arrow function returning an /api/v1/
 * template, such as `const base = (entityId: string) => \`/api/v1/entities/${…}\``, or a constant
 * holding one (`const BASE = '/api/v1/sod-rules'`). A helper may itself start with another
 * (`const one = (e, id) => \`${base(e)}/${id}\``). Each template that starts with `${base(...)}` or
 * `${BASE}` is read as the helper's address followed by the rest of it.
 */
export function helperAddressesIn(source) {
  const defs = [];
  const fn = /(?:const|let)\s+([A-Za-z_$][\w$]*)\s*=\s*\([^()]*\)\s*(?::\s*string\s*)?=>\s*`/g;
  const constant = /(?:const|let)\s+([A-Za-z_$][\w$]*)\s*=\s*(['"`])/g;
  let m;
  while ((m = fn.exec(source)) !== null) {
    const t = readTemplate(source, m.index + m[0].length);
    if (t) defs.push({ name: m[1], call: true, t });
  }
  while ((m = constant.exec(source)) !== null) {
    const start = m.index + m[0].length;
    if (m[2] === '`') {
      const t = readTemplate(source, start);
      if (t) defs.push({ name: m[1], call: false, t });
    } else {
      const end = source.indexOf(m[2], start);
      if (end !== -1) defs.push({ name: m[1], call: false, t: { text: source.slice(start, end), exprs: [], end } });
    }
  }
  // Helpers whose address is known: written out, or (pass by pass) starting with one already known.
  const helpers = new Map();
  for (let changed = true; changed;) {
    changed = false;
    for (const d of defs) {
      if (helpers.has(d.name)) continue;
      if (d.t.text.startsWith('/api/v1/')) { helpers.set(d.name, { call: d.call, text: d.t.text }); changed = true; continue; }
      const lead = leadingName(d.t);
      const known = lead && helpers.get(lead.name);
      if (known && known.call === lead.call) { helpers.set(d.name, { call: d.call, text: known.text + d.t.text.slice(1) }); changed = true; }
    }
  }
  if (helpers.size === 0) return [];
  const found = [];
  for (let i = source.indexOf('`'); i !== -1; i = source.indexOf('`', i + 1)) {
    if (source[i + 1] !== '$' || source[i + 2] !== '{') continue;
    const t = readTemplate(source, i + 1);
    if (!t) continue;
    const lead = leadingName(t);
    const known = lead && helpers.get(lead.name);
    if (known && known.call === lead.call) found.push({ text: known.text + t.text.slice(1), template: true });
    i = t.end;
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
    for (const address of [...addressesIn(source), ...helperAddressesIn(source)]) {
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
