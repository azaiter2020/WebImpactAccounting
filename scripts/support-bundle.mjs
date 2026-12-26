#!/usr/bin/env node
/**
 * Support bundle for an on-premises installation (security verification SB-01..SB-04).
 *
 *   node --env-file=.env scripts/support-bundle.mjs [--out <dir>] [--api-url <url>]
 *        [--containers <name prefix>] [--log <file>]... [--lines <n>]
 *
 * Collects what support needs to see why an installation misbehaves, and nothing
 * that belongs to the customer:
 *   system.json    operating system, memory, disk, Node version
 *   app.json       package versions, git commit, NODE_ENV
 *   env.json       the names of the application's settings (those in .env.example
 *                  or with an application prefix); values only for a short list of
 *                  harmless settings, and database/redis URLs without their user and
 *                  password; the machine's other variables are only counted
 *   docker.txt     the state of the containers whose names start with the prefix
 *                  (default impact-erp), and the last lines of their logs
 *   database.json  server version, size, connections, the migration log, and how
 *                  many tables have row-level security; never a business row
 *   health.json    the API's /health, /health/ready and /health/startup answers
 *   network.json   the network interfaces (no hardware addresses), whether a proxy
 *                  is set (its host only), and for each service the settings name
 *                  (database, redis, S3, SMTP, the API) its DNS answer and whether
 *                  a TCP connection opens; nothing else is contacted
 *   logs/          the last lines of each --log file
 *
 * Every text is redacted before it is written (passwords, tokens, keys, cookies,
 * e-mail addresses, card-like numbers, private keys). The finished bundle is then
 * scanned again with the same detectors; if anything is still found the bundle is
 * deleted and the script fails, naming only the file and the kind of finding.
 * The bundle is then packed with the system's tar, when there is one.
 *
 * It prints file names and counts only, never a collected value.
 */
import { execFileSync } from 'node:child_process';
import dns from 'node:dns/promises';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** Settings whose values are safe to show as they are. */
export const SHOWN_SETTINGS = new Set([
  'NODE_ENV', 'PORT', 'HOST', 'LOG_LEVEL', 'TZ', 'API_URL', 'APP_URL', 'WEB_URL', 'CORS_ORIGIN',
  'STORAGE_DRIVER', 'S3_ENDPOINT', 'S3_REGION', 'S3_BUCKET', 'EXCHANGE_RATE_FEED_PROVIDER',
  'SMTP_HOST', 'SMTP_PORT', 'EMAIL_DRIVER', 'DEPLOYMENT_MODE',
]);

/** Settings holding a connection URL: shown without user and password. */
const URL_SETTINGS = /^(DATABASE(_[A-Z]+)?_URL|REDIS_URL)$/;

/** Whether a run of digits is a payment card number: a card network's prefix and a valid Luhn check digit. */
export function looksLikeCard(text) {
  const digits = text.replace(/[ -]/g, '');
  if (digits.length < 13 || digits.length > 19) return false;
  const prefix = Number(digits.slice(0, 4));
  if (!/^[3-6]/.test(digits) && !(prefix >= 2221 && prefix <= 2720)) return false;
  let sum = 0;
  for (let i = 0; i < digits.length; i++) {
    let d = Number(digits[digits.length - 1 - i]);
    if (i % 2 === 1) d = d * 2 > 9 ? d * 2 - 9 : d * 2;
    sum += d;
  }
  return sum % 10 === 0;
}

/**
 * What must never leave the machine, as [kind, pattern, accept?]. Every pattern is global;
 * accept, when given, says whether a match really is one.
 */
export const DETECTORS = [
  ['private key', /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g],
  ['json web token', /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g],
  ['bearer token', /\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{8,}/gi],
  ['url password', /\b([a-z][a-z0-9+.-]*:\/\/)[^\s:/@]+:[^\s@/]+@/gi],
  ['secret setting', /\b([A-Za-z0-9_.-]*(?:password|passwd|pwd|secret|token|api[_-]?key|access[_-]?key|private[_-]?key|cookie|authorization|session)[A-Za-z0-9_.-]*)(["']?\s*[:=]\s*["']?)(?!\[redacted\])[^\s"',;&}]{3,}/gi],
  ['e-mail address', /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g],
  ['card number', /\b\d(?:[ -]?\d){12,18}\b/g, looksLikeCard],
  ['bank account number (IBAN)', /\b[A-Z]{2}\d{2}(?: ?[A-Z0-9]{4}){3,7}(?: ?[A-Z0-9]{1,4})?\b/g],
];

/** The text with every finding replaced by a marker that says what was there. */
export function redact(text) {
  let out = String(text);
  for (const [kind, pattern, accept] of DETECTORS) {
    out = out.replace(pattern, (match, ...groups) => {
      if (accept && !accept(match)) return match;
      if (kind === 'url password') return `${groups[0]}[redacted]@`;
      if (kind === 'secret setting') return `${groups[0]}${groups[1]}[redacted]`;
      if (kind === 'bearer token') return `${groups[0]} [redacted]`;
      return `[${kind}]`;
    });
  }
  return out;
}

/** The kinds of finding still in a text (empty when it is clean). */
export function findings(text) {
  const kinds = [];
  for (const [kind, pattern, accept] of DETECTORS) {
    const found = [...String(text).matchAll(pattern)].some((m) => {
      if (accept && !accept(m[0])) return false;
      if (kind === 'url password') return !m[0].endsWith('[redacted]@');
      return true;
    });
    if (found) kinds.push(kind);
  }
  return kinds;
}

/** A connection URL without its user and password: scheme, host, port and database. */
export function urlSummary(value) {
  try {
    const u = new URL(value);
    return `${u.protocol}//${u.hostname}${u.port ? `:${u.port}` : ''}${u.pathname}`;
  } catch {
    return '[not a url]';
  }
}

/** Prefixes of the application's own settings. */
const APP_PREFIXES = /^(DATABASE_|REDIS_|JWT_|S3_|SMTP_|EMAIL_|STORAGE_|EXCHANGE_RATE_|RATE_LIMIT_|APP_|API_|WEB_|SWAGGER_|ENCRYPTION_|BCRYPT_|DEFAULT_PLAN)/;

/** The setting names listed in a .env.example text. */
export function exampleNames(text) {
  return new Set([...String(text).matchAll(/^([A-Z][A-Z0-9_]*)=/gm)].map((m) => m[1]));
}

/**
 * The environment as support may see it: the application's setting names, only harmless
 * values, and how many other variables the machine has.
 */
export function environmentSummary(env, known = new Set()) {
  const out = {};
  let others = 0;
  for (const name of Object.keys(env).sort()) {
    if (!known.has(name) && !SHOWN_SETTINGS.has(name) && !URL_SETTINGS.test(name) && !APP_PREFIXES.test(name)) {
      others++;
      continue;
    }
    if (SHOWN_SETTINGS.has(name)) out[name] = redact(env[name]);
    else if (URL_SETTINGS.test(name)) out[name] = urlSummary(env[name]);
    else out[name] = '[set]';
  }
  out['(other variables, not listed)'] = others;
  return out;
}

export function parseArgs(argv) {
  const options = { out: null, apiUrl: 'http://localhost:3001', containers: 'impact-erp', logs: [], lines: 500 };
  for (let i = 0; i < argv.length; i++) {
    const flag = argv[i];
    const value = () => {
      const v = argv[++i];
      if (v === undefined || v.startsWith('--')) throw new Error(`${flag} needs a value`);
      return v;
    };
    if (flag === '--out') options.out = value();
    else if (flag === '--api-url') options.apiUrl = value();
    else if (flag === '--containers') options.containers = value();
    else if (flag === '--log') options.logs.push(value());
    else if (flag === '--lines') {
      const n = Number(value());
      if (!Number.isInteger(n) || n < 1 || n > 100000) throw new Error('--lines takes a whole number from 1 to 100000');
      options.lines = n;
    } else throw new Error(`Unknown option ${flag}`);
  }
  if (!/^[A-Za-z0-9_.-]+$/.test(options.containers)) throw new Error('--containers takes a container name prefix');
  if (!/^https?:\/\/[^\s]+$/.test(options.apiUrl)) throw new Error('--api-url takes an http(s) address');
  return options;
}

/** The last n lines of a text. */
export function lastLines(text, n) {
  const lines = String(text).split(/\r?\n/);
  if (lines.at(-1) === '') lines.pop();
  return lines.slice(-n).join('\n');
}

function run(command, args, cwd = undefined) {
  try {
    return { ok: true, output: execFileSync(command, args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 30000, maxBuffer: 64 * 1024 * 1024 }) };
  } catch (error) {
    return { ok: false, output: `${command} failed: ${String(error.stderr || error.message).split('\n')[0]}` };
  }
}

function systemInfo() {
  let disk = null;
  try {
    const s = fs.statfsSync(ROOT);
    disk = { totalGb: +(s.blocks * s.bsize / 2 ** 30).toFixed(1), freeGb: +(s.bavail * s.bsize / 2 ** 30).toFixed(1) };
  } catch { /* not available on this platform */ }
  return {
    platform: os.platform(), release: os.release(), arch: os.arch(), cpus: os.cpus().length,
    memoryGb: { total: +(os.totalmem() / 2 ** 30).toFixed(1), free: +(os.freemem() / 2 ** 30).toFixed(1) },
    uptimeHours: +(os.uptime() / 3600).toFixed(1), loadAverage: os.loadavg(), node: process.version, disk,
  };
}

function appInfo(env) {
  const versions = {};
  for (const dir of ['.', 'apps/api', 'apps/web', 'packages/db', 'packages/domain']) {
    try {
      const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, dir, 'package.json'), 'utf8'));
      versions[pkg.name ?? dir] = pkg.version ?? null;
    } catch { /* not part of this installation */ }
  }
  const commit = run('git', ['-C', ROOT, 'rev-parse', '--short', 'HEAD']);
  return { versions, commit: commit.ok ? commit.output.trim() : null, nodeEnv: env.NODE_ENV ?? null, collectedAt: new Date().toISOString() };
}

function dockerInfo(prefix, lines) {
  const list = run('docker', ['ps', '-a', '--filter', `name=^${prefix}`, '--format', '{{.Names}}\t{{.Image}}\t{{.Status}}']);
  if (!list.ok) return `${list.output}\n`;
  const parts = [`# Containers named ${prefix}*\n${list.output}`];
  for (const name of list.output.split('\n').map((l) => l.split('\t')[0]).filter(Boolean)) {
    if (!name.startsWith(prefix)) continue;
    const logs = run('docker', ['logs', '--tail', String(lines), name]);
    parts.push(`# Last ${lines} log lines of ${name}\n${logs.output}`);
  }
  return parts.join('\n');
}

async function databaseInfo(url) {
  if (!url) return { skipped: 'DATABASE_URL is not set' };
  let pg;
  try {
    pg = (await import('pg')).default;
  } catch {
    return { skipped: 'the pg package is not installed here' };
  }
  const client = new pg.Client({ connectionString: url, statement_timeout: 15000 });
  try {
    await client.connect();
    const one = async (sql) => (await client.query(sql)).rows;
    return {
      server: (await one('SHOW server_version'))[0].server_version,
      databaseSizeMb: Number((await one('SELECT pg_database_size(current_database()) / 1048576 AS mb'))[0].mb),
      connections: await one(`SELECT state, count(*)::int AS n FROM pg_stat_activity WHERE datname = current_database() GROUP BY state ORDER BY state`),
      longRunningQueries: (await one(`SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = current_database() AND state = 'active' AND now() - query_start > interval '5 minutes'`))[0].n,
      migrations: {
        applied: (await one('SELECT count(*)::int AS n FROM schema_migrations WHERE success'))[0].n,
        failed: (await one('SELECT count(*)::int AS n FROM schema_migrations WHERE NOT success'))[0].n,
        latest: await one(`SELECT version, name, applied_at FROM schema_migrations ORDER BY version DESC LIMIT 5`),
      },
      tables: (await one(`SELECT count(*)::int AS total, count(*) FILTER (WHERE c.relrowsecurity)::int AS with_rls
        FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace AND n.nspname = 'public' WHERE c.relkind IN ('r', 'p')`))[0],
    };
  } catch (error) {
    return { error: String(error.message).split('\n')[0] };
  } finally {
    await client.end().catch(() => {});
  }
}

async function healthInfo(apiUrl) {
  const out = {};
  for (const route of ['/health', '/health/ready', '/health/startup']) {
    try {
      const res = await globalThis.fetch(new URL(route, apiUrl), { signal: globalThis.AbortSignal.timeout(10000) });
      out[route] = { status: res.status, body: (await res.text()).slice(0, 2000) };
    } catch (error) {
      out[route] = { error: String(error.cause?.code ?? error.message) };
    }
  }
  return out;
}

/** Every file under dir, relative to it. */
/** Default ports by URL scheme, for settings that leave the port out. */
const DEFAULT_PORTS = { 'postgres:': 5432, 'postgresql:': 5432, 'redis:': 6379, 'rediss:': 6379, 'http:': 80, 'https:': 443 };

/**
 * The services the settings point at: one entry per host and port, naming the
 * settings that use it. Only these are contacted by the network check.
 */
export function serviceTargets(env, apiUrl) {
  const found = new Map();
  const add = (setting, host, port) => {
    if (!host || !Number.isInteger(port) || port < 1 || port > 65535) return;
    const key = `${host}:${port}`;
    const entry = found.get(key) ?? { host, port, settings: [] };
    entry.settings.push(setting);
    found.set(key, entry);
  };
  const fromUrl = (setting, value) => {
    try {
      const u = new URL(value);
      add(setting, u.hostname.replace(/^\[|\]$/g, ''), u.port ? Number(u.port) : DEFAULT_PORTS[u.protocol]);
    } catch { /* not a URL: nothing to check */ }
  };
  for (const name of Object.keys(env).sort()) {
    if (URL_SETTINGS.test(name) || name === 'S3_ENDPOINT') fromUrl(name, env[name]);
  }
  if (env.SMTP_HOST) add('SMTP_HOST', env.SMTP_HOST, Number(env.SMTP_PORT || 587));
  if (apiUrl) fromUrl('--api-url', apiUrl);
  return [...found.values()];
}

/** Whether a TCP connection to host:port opens within the time allowed. */
export function tcpCheck(host, port, timeoutMs = 5000) {
  return new Promise((resolve) => {
    const started = Date.now();
    const socket = net.connect({ host, port });
    const done = (result) => {
      socket.destroy();
      resolve({ ...result, ms: Date.now() - started });
    };
    socket.setTimeout(timeoutMs, () => done({ open: false, error: 'TIMEOUT' }));
    socket.once('connect', () => done({ open: true }));
    socket.once('error', (error) => done({ open: false, error: error.code ?? 'ERROR' }));
  });
}

/** The network as the services see it, contacting only the hosts the settings name. */
export async function networkInfo(env, apiUrl, timeoutMs = 5000) {
  const interfaces = {};
  for (const [name, addresses] of Object.entries(os.networkInterfaces())) {
    interfaces[name] = (addresses ?? []).map((a) => ({ family: a.family, cidr: a.cidr, internal: a.internal }));
  }
  const proxies = {};
  for (const name of ['HTTP_PROXY', 'HTTPS_PROXY', 'NO_PROXY', 'http_proxy', 'https_proxy', 'no_proxy']) {
    if (env[name] !== undefined) proxies[name] = /no_proxy/i.test(name) ? env[name] : urlSummary(env[name]);
  }
  const services = [];
  for (const target of serviceTargets(env, apiUrl)) {
    let resolved;
    try {
      resolved = (await dns.lookup(target.host, { all: true })).map((a) => a.address);
    } catch (error) {
      resolved = { error: error.code ?? 'ERROR' };
    }
    services.push({ ...target, resolved, tcp: Array.isArray(resolved) ? await tcpCheck(target.host, target.port, timeoutMs) : null });
  }
  return { interfaces, proxies, services };
}

function filesUnder(dir) {
  return fs.readdirSync(dir, { withFileTypes: true, recursive: true })
    .filter((e) => e.isFile())
    .map((e) => path.relative(dir, path.join(e.parentPath ?? e.path, e.name)));
}

/** The files of the bundle that still hold something sensitive, with the kinds found. */
export function scanBundle(dir) {
  const problems = [];
  for (const file of filesUnder(dir)) {
    const kinds = findings(fs.readFileSync(path.join(dir, file), 'utf8'));
    if (kinds.length) problems.push({ file, kinds });
  }
  return problems;
}

export async function main(argv = process.argv.slice(2), env = process.env) {
  const options = parseArgs(argv);
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const dir = path.resolve(options.out ?? ROOT, `support-bundle-${stamp}`);
  fs.mkdirSync(path.join(dir, 'logs'), { recursive: true });
  const write = (name, content) =>
    fs.writeFileSync(path.join(dir, name), redact(typeof content === 'string' ? content : JSON.stringify(content, null, 2)));

  write('system.json', systemInfo());
  write('app.json', appInfo(env));
  let known = new Set();
  try {
    known = exampleNames(fs.readFileSync(path.join(ROOT, '.env.example'), 'utf8'));
  } catch { /* no example file in this installation */ }
  write('env.json', environmentSummary(env, known));
  write('docker.txt', dockerInfo(options.containers, options.lines));
  write('database.json', await databaseInfo(env.DATABASE_URL));
  write('health.json', await healthInfo(options.apiUrl));
  write('network.json', await networkInfo(env, options.apiUrl));
  for (const file of options.logs) {
    const name = path.join('logs', `${path.basename(file).replace(/[^A-Za-z0-9_.-]/g, '_')}.txt`);
    try {
      write(name, lastLines(fs.readFileSync(file, 'utf8'), options.lines));
    } catch (error) {
      write(name, `Could not read the file: ${error.code ?? 'error'}`);
    }
  }

  const problems = scanBundle(dir);
  if (problems.length) {
    fs.rmSync(dir, { recursive: true, force: true });
    for (const p of problems) console.error(`Still sensitive after redaction: ${p.file} (${p.kinds.join(', ')})`);
    console.error('The bundle was deleted. Report the file names above (not their contents) so the redaction can be fixed.');
    return 1;
  }

  const files = filesUnder(dir);
  const archive = `${dir}.tar.gz`;
  // Relative names, run from the bundle's folder: GNU tar reads "C:\\..." as a remote host.
  const packed = run('tar', ['-czf', path.basename(archive), path.basename(dir)], path.dirname(dir));
  if (packed.ok) {
    fs.rmSync(dir, { recursive: true, force: true });
    console.log(`Support bundle written: ${archive} (${files.length} files, checked for secrets and personal data)`);
  } else {
    console.log(`Support bundle written: ${dir} (${files.length} files, checked for secrets and personal data; tar was not available)`);
  }
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().then((code) => process.exit(code), (error) => {
    console.error(error.message);
    process.exit(1);
  });
}
