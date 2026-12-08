#!/usr/bin/env node
// Architecture boundary check (T-009). Fails when source code crosses a layer:
//
//   1. packages/* never import from apps/* (by path or by package name).
//   2. @impact-erp/domain is pure: no other workspace package and no
//      infrastructure (database, HTTP, UI frameworks).
//   3. apps/web never reaches the database layer or the API's source.
//   4. Workspace packages don't depend on each other in a cycle.
//   5. Every @impact-erp/* import is declared in the importing workspace's
//      package.json, so the dependency graph above is the real one.
//
// Usage: node scripts/check-boundaries.mjs   (exit 1 on any violation)

import { readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const SKIP_DIRS = new Set(['node_modules', 'dist', '.next', 'coverage', '.turbo']);
const SOURCE = /\.(ts|tsx|js|jsx|mjs|cjs)$/;

const workspaces = ['apps', 'packages'].flatMap((group) =>
  readdirSync(join(root, group))
    .map((name) => join(root, group, name))
    .filter((dir) => statSync(dir).isDirectory() && safeJson(join(dir, 'package.json')))
    .map((dir) => {
      const pkg = safeJson(join(dir, 'package.json'));
      return {
        dir,
        name: pkg.name,
        group,
        deps: Object.keys({ ...pkg.dependencies, ...pkg.devDependencies, ...pkg.peerDependencies })
          .filter((d) => d.startsWith('@impact-erp/')),
      };
    })
);
const byName = new Map(workspaces.map((w) => [w.name, w]));

const DOMAIN_FORBIDDEN = /^(pg|pg-.*|fastify|@fastify\/.*|next|next\/.*|react|react-dom|ioredis|pg-boss|argon2|jose)$/;
const WEB_FORBIDDEN = /^(pg|pg-boss|ioredis|argon2|fastify|@fastify\/.*|@impact-erp\/db)$/;

const violations = [];
const report = (file, message) => violations.push(`${relative(root, file).split(sep).join('/')}: ${message}`);

for (const ws of workspaces) {
  for (const file of sourceFiles(ws.dir)) {
    for (const spec of importsOf(readFileSync(file, 'utf8'))) {
      const pkgName = packageName(spec);

      // 1. packages/* -> apps/*
      if (ws.group === 'packages') {
        const target = spec.startsWith('.') ? resolve(dirname(file), spec) : null;
        const intoApps = target?.startsWith(join(root, 'apps') + sep);
        const appPackage = pkgName && byName.get(pkgName)?.group === 'apps';
        if (intoApps || appPackage) report(file, `package imports app code "${spec}"`);
      }

      // 2. domain stays pure
      if (ws.name === '@impact-erp/domain' && pkgName) {
        if (pkgName.startsWith('@impact-erp/') || DOMAIN_FORBIDDEN.test(pkgName)) {
          report(file, `domain must not import "${spec}"`);
        }
      }

      // 3. web stays away from the database and the API's internals
      if (ws.name === '@impact-erp/web') {
        if (pkgName && WEB_FORBIDDEN.test(pkgName)) report(file, `web must not import "${spec}"`);
        if (pkgName === '@impact-erp/api') report(file, `web must not import the API package`);
        if (spec.startsWith('.') && resolve(dirname(file), spec).startsWith(join(root, 'apps', 'api') + sep)) {
          report(file, `web must not import API source "${spec}"`);
        }
      }

      // 5. declared dependency
      if (pkgName?.startsWith('@impact-erp/') && pkgName !== ws.name && !ws.deps.includes(pkgName)) {
        report(file, `imports "${pkgName}" without declaring it in ${ws.name}'s package.json`);
      }
    }
  }
}

// 4. cycles in the declared workspace graph
const state = new Map();
const stack = [];
function visit(name) {
  if (state.get(name) === 'done') return;
  if (state.get(name) === 'active') {
    violations.push(`dependency cycle: ${[...stack.slice(stack.indexOf(name)), name].join(' -> ')}`);
    return;
  }
  state.set(name, 'active');
  stack.push(name);
  for (const dep of byName.get(name)?.deps ?? []) if (byName.has(dep)) visit(dep);
  stack.pop();
  state.set(name, 'done');
}
for (const ws of workspaces) visit(ws.name);

if (violations.length > 0) {
  console.error(`Architecture boundary violations (${violations.length}):`);
  for (const v of violations) console.error(`  - ${v}`);
  process.exit(1);
}
console.log(`Architecture boundaries OK (${workspaces.length} workspaces checked).`);

function safeJson(path) {
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    return null;
  }
}

function* sourceFiles(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (!SKIP_DIRS.has(entry.name)) yield* sourceFiles(join(dir, entry.name));
    } else if (SOURCE.test(entry.name) && !entry.name.endsWith('.d.ts')) {
      yield join(dir, entry.name);
    }
  }
}

/** Module specifiers from import/export-from statements, dynamic import() and require(). */
function importsOf(code) {
  const specs = [];
  const patterns = [
    /\b(?:import|export)\s+(?:type\s+)?(?:[\w*{}\s,]+?\s+from\s+)?['"]([^'"]+)['"]/g,
    /\bimport\(\s*['"]([^'"]+)['"]\s*\)/g,
    /\brequire\(\s*['"]([^'"]+)['"]\s*\)/g,
  ];
  for (const re of patterns) for (const m of code.matchAll(re)) specs.push(m[1]);
  return specs;
}

function packageName(spec) {
  if (spec.startsWith('.') || spec.startsWith('/') || spec.startsWith('node:')) return null;
  const parts = spec.split('/');
  return spec.startsWith('@') ? parts.slice(0, 2).join('/') : parts[0];
}
