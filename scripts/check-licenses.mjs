#!/usr/bin/env node
/**
 * Dependency licence check (security verification: License). Reads the licence of
 * every package in package-lock.json (no install, no outside service) and fails
 * when one is not on the allowed list below and not a reviewed exception.
 *
 *   node scripts/check-licenses.mjs            # check
 *   node scripts/check-licenses.mjs --summary  # also count packages per licence
 *
 * Allowed: permissive licences, which ask for the notice to be kept and nothing more.
 * Anything else (GPL, AGPL, SSPL, LGPL, a missing or unknown licence) needs a reviewed
 * exception: the package, the licence found and why it is acceptable. A new package
 * that needs one fails the check until someone reviews it.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export const ALLOWED = new Set([
  'MIT', 'MIT-0', 'ISC', '0BSD', 'BSD-2-Clause', 'BSD-3-Clause', 'Apache-2.0',
  'BlueOak-1.0.0', 'CC0-1.0', 'Unlicense', 'Python-2.0',
  // Data, not code: the browser support tables (caniuse-lite).
  'CC-BY-4.0',
]);

/** Reviewed packages whose licence is not on the list. Name (as in node_modules) → licence found and why. */
export const EXCEPTIONS = {
  // sharp's prebuilt image library (libvips), used by Next.js for image resizing. Optional
  // platform downloads, loaded as a separate shared library and not modified: LGPL allows that.
  '@img/sharp-libvips-*': { license: 'LGPL-3.0-or-later', reason: 'libvips shared library, dynamically linked, unmodified (Next.js image optimisation)' },
  '@img/sharp-win32-*': { license: 'Apache-2.0 AND LGPL-3.0-or-later', reason: 'sharp with libvips bundled as a shared library, unmodified' },
  '@img/sharp-wasm32': { license: 'Apache-2.0 AND LGPL-3.0-or-later AND MIT', reason: 'sharp with libvips compiled to WebAssembly, unmodified' },
  // No licence field in package.json; the LICENSE file is the MIT text. Development tools only.
  'spawn-command': { license: '(none)', reason: 'LICENSE file is MIT (dev dependency of concurrently)' },
  'spawndamnit': { license: 'SEE LICENSE IN LICENSE', reason: 'LICENSE file is MIT (dev dependency of @changesets/cli)' },
};

/** Whether an SPDX expression is acceptable: every part of an AND, any part of an OR. */
export function allowed(expression) {
  const text = expression.trim().replace(/^\((.*)\)$/, '$1').trim();
  if (/\s+OR\s+/.test(text)) return text.split(/\s+OR\s+/).some(allowed);
  if (/\s+AND\s+/.test(text)) return text.split(/\s+AND\s+/).every(allowed);
  return ALLOWED.has(text);
}

const nameOf = (lockPath) => lockPath.slice(lockPath.lastIndexOf('node_modules/') + 'node_modules/'.length);

function exceptionFor(name) {
  for (const [pattern, exception] of Object.entries(EXCEPTIONS)) {
    const matches = pattern.endsWith('*') ? name.startsWith(pattern.slice(0, -1)) : name === pattern;
    if (matches) return exception;
  }
  return null;
}

/**
 * Checks a lockfile's packages. Returns the problems (a licence neither allowed nor
 * reviewed, or a reviewed package whose licence has since changed) and the count per licence.
 */
export function checkLock(lock) {
  const problems = [];
  const counts = new Map();
  for (const [lockPath, entry] of Object.entries(lock.packages ?? {})) {
    // The repository's own workspaces, and links to them, are not third-party code.
    if (!lockPath.includes('node_modules/') || entry.link) continue;
    const name = nameOf(lockPath);
    const license = typeof entry.license === 'string' ? entry.license : '(none)';
    counts.set(license, (counts.get(license) ?? 0) + 1);
    if (allowed(license)) continue;
    const exception = exceptionFor(name);
    if (!exception) problems.push(`${name}@${entry.version}: ${license} is not an allowed licence (review it and add an exception, or drop the package)`);
    else if (exception.license !== license) problems.push(`${name}@${entry.version}: licence is now ${license}, reviewed as ${exception.license}`);
  }
  return { problems, counts };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const lock = JSON.parse(fs.readFileSync(path.join(ROOT, 'package-lock.json'), 'utf8'));
  const { problems, counts } = checkLock(lock);
  if (process.argv.includes('--summary')) {
    for (const [license, n] of [...counts].sort((a, b) => b[1] - a[1])) console.log(`${String(n).padStart(5)}  ${license}`);
  }
  if (problems.length > 0) {
    console.error(`Licence check failed (${problems.length}):`);
    for (const p of problems) console.error(`  ${p}`);
    process.exit(1);
  }
  const total = [...counts.values()].reduce((a, b) => a + b, 0);
  console.log(`Licences OK (${total} packages).`);
}
