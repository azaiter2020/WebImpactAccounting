#!/usr/bin/env node
/**
 * Makes a local development user that can sign in to the web app as tenant admin.
 *
 *   npm run dev:user                                  # smoke@impact.local, password prompted
 *   npm run dev:user -- --email me@impact.local --tenant <tenant id> --first Ada --last Lovelace
 *   DEV_USER_PASSWORD=... npm run dev:user            # no prompt
 *
 * It creates the user (or updates an existing one): sets the password, makes the
 * account active and unlocked, adds an active membership in the tenant and the
 * tenant_admin role there. The password comes from DEV_USER_PASSWORD or a hidden
 * prompt and is never printed. The tenant is --tenant, else the user's only
 * tenant, else the only tenant, else the smoke tenant (scripts/smoke-seed.sql).
 *
 * Development only: it refuses NODE_ENV=production and a database that is not on
 * this machine (pass --allow-remote-database to override the second).
 * Uses DATABASE_URL (the owner connection) from .env.
 */
import argon2 from 'argon2';
import pg from 'pg';
import { pathToFileURL } from 'node:url';

export const SMOKE_TENANT_ID = '11111111-1111-4111-a111-111111111111';
export const DEFAULT_EMAIL = 'smoke@impact.local';
export const MIN_PASSWORD_LENGTH = 12;
const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '[::1]', 'host.docker.internal']);

export function parseArgs(argv) {
  const options = { email: DEFAULT_EMAIL, tenant: null, first: null, last: null, allowRemoteDatabase: false };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const value = () => {
      const next = argv[++i];
      if (next === undefined || next.startsWith('--')) throw new Error(`${arg} needs a value`);
      return next;
    };
    if (arg === '--email') options.email = value().trim().toLowerCase();
    else if (arg === '--tenant') options.tenant = value().trim();
    else if (arg === '--first') options.first = value().trim();
    else if (arg === '--last') options.last = value().trim();
    else if (arg === '--allow-remote-database') options.allowRemoteDatabase = true;
    else if (arg === '--help' || arg === '-h') options.help = true;
    else throw new Error(`Unknown option ${arg} (see --help)`);
  }
  if (!/^[^\s@]+@[^\s@]+$/.test(options.email)) throw new Error(`Not an email address: ${options.email}`);
  if (options.tenant && !/^[0-9a-f-]{36}$/i.test(options.tenant)) throw new Error(`Not a tenant id: ${options.tenant}`);
  return options;
}

/** Why this must not run here, or null. */
export function safetyProblem(env, allowRemoteDatabase) {
  if (env.NODE_ENV === 'production') return 'NODE_ENV is production: this script is for development databases only';
  if (!env.DATABASE_URL) return 'DATABASE_URL is not set (run it through npm run dev:user, which loads .env)';
  let host;
  try {
    host = new URL(env.DATABASE_URL).hostname;
  } catch {
    return 'DATABASE_URL is not a valid connection URL';
  }
  if (!LOCAL_HOSTS.has(host) && !allowRemoteDatabase) {
    return 'DATABASE_URL points to another machine; pass --allow-remote-database if it really is a development database';
  }
  return null;
}

export function passwordProblem(password) {
  if (!password) return 'No password given';
  if (password.length < MIN_PASSWORD_LENGTH) return `The password must be at least ${MIN_PASSWORD_LENGTH} characters`;
  return null;
}

/** An RFC 9562 UUID (version 1-8, variant 10xx): the API refuses other ids, such as 11111111-1111-1111-1111-111111111111. */
export function isRfcUuid(id) {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id);
}

/**
 * The tenant to use: the one asked for, else the user's only tenant, else the only
 * tenant, else the smoke tenant if it exists. Tenants whose id the API refuses
 * (not an RFC 9562 UUID) are left out. Returns { id } or { error }.
 */
export function chooseTenant({ requested, memberships: allMemberships, tenants: allTenants }) {
  if (requested && !isRfcUuid(requested)) {
    return { error: `The API refuses the tenant id ${requested} (not an RFC 9562 UUID); use a tenant created by the API or by scripts/smoke-seed.sql` };
  }
  const tenants = allTenants.filter((t) => isRfcUuid(t.id));
  const memberships = allMemberships.filter(isRfcUuid);
  const known = new Map(tenants.map((t) => [t.id, t]));
  if (requested) return known.has(requested) ? { id: requested } : { error: `No tenant has the id ${requested}` };
  if (memberships.length === 1) return { id: memberships[0] };
  if (tenants.length === 1) return { id: tenants[0].id };
  if (known.has(SMOKE_TENANT_ID)) return { id: SMOKE_TENANT_ID };
  if (tenants.length === 0) return { error: 'There is no tenant yet: load scripts/smoke-seed.sql or create one first' };
  return { error: `Choose a tenant with --tenant: ${tenants.map((t) => `${t.id} (${t.name})`).join(', ')}` };
}

/** Reads a line from the terminal without echoing it. */
export async function promptHidden(question, variable = 'DEV_USER_PASSWORD') {
  const { stdin, stdout } = process;
  if (!stdin.isTTY) throw new Error(`No terminal to ask for the password: set ${variable} instead`);
  stdout.write(question);
  stdin.setRawMode(true);
  stdin.resume();
  stdin.setEncoding('utf8');
  return new Promise((resolve, reject) => {
    let input = '';
    const done = (error) => {
      stdin.setRawMode(false);
      stdin.pause();
      stdin.removeListener('data', onData);
      stdout.write('\n');
      if (error) reject(error); else resolve(input);
    };
    const onData = (chunk) => {
      for (const char of chunk) {
        if (char === '\r' || char === '\n') return done();
        if (char === '\u0003') return done(new Error('Cancelled'));
        if (char === '\u007f' || char === '\b') input = input.slice(0, -1);
        else input += char;
      }
    };
    stdin.on('data', onData);
  });
}

async function readPassword() {
  if (process.env.DEV_USER_PASSWORD) return process.env.DEV_USER_PASSWORD;
  const password = await promptHidden('Password for the dev user: ');
  const again = await promptHidden('Repeat it: ');
  if (password !== again) throw new Error('The passwords do not match');
  return password;
}

export async function makeDevUser(client, { email, tenantId, passwordHash, first, last }) {
  await client.query('BEGIN');
  try {
    const existing = (await client.query('SELECT id, profile FROM "user" WHERE email = $1 FOR UPDATE', [email])).rows[0];
    const profile = {
      ...(existing?.profile ?? {}),
      firstName: first ?? existing?.profile?.firstName ?? 'Dev',
      lastName: last ?? existing?.profile?.lastName ?? 'Admin',
    };
    const userId = existing
      ? (await client.query(
        `UPDATE "user" SET password_hash = $2, status = 'ACTIVE', email_verified = true, profile = $3,
           failed_login_attempts = 0, locked_until = NULL, updated_at = now()
         WHERE id = $1 RETURNING id`,
        [existing.id, passwordHash, JSON.stringify(profile)]
      )).rows[0].id
      : (await client.query(
        `INSERT INTO "user" (email, email_verified, password_hash, status, profile) VALUES ($1, true, $2, 'ACTIVE', $3) RETURNING id`,
        [email, passwordHash, JSON.stringify(profile)]
      )).rows[0].id;

    // The password changed: whoever is signed in with the old one signs in again.
    await client.query(`UPDATE user_session SET ended_at = now(), ended_reason = 'password_reset' WHERE user_id = $1 AND ended_at IS NULL`, [userId]);
    await client.query(
      `INSERT INTO membership (user_id, tenant_id, status, accepted_at) VALUES ($1, $2, 'ACTIVE', now())
       ON CONFLICT (user_id, tenant_id) DO UPDATE SET status = 'ACTIVE', expires_at = NULL`,
      [userId, tenantId]
    );
    const admin = (await client.query(`SELECT id FROM role WHERE name = 'tenant_admin' AND is_system AND tenant_id IS NULL`)).rows[0];
    if (!admin) throw new Error('The tenant_admin role is missing: run the migrations first');
    const held = await client.query(
      `SELECT 1 FROM role_assignment WHERE user_id = $1 AND tenant_id = $2 AND role_id = $3 AND scope_type = 'TENANT'
         AND (expires_at IS NULL OR expires_at > now())`,
      [userId, tenantId, admin.id]
    );
    if (held.rows.length === 0) {
      // A tenant admin holds no external auditor engagement (it must stay independent).
      await client.query(
        `DELETE FROM role_assignment WHERE user_id = $1 AND tenant_id = $2 AND role_id IN (SELECT id FROM role WHERE name = 'external_auditor' AND tenant_id IS NULL)`,
        [userId, tenantId]
      );
      await client.query(
        `INSERT INTO role_assignment (user_id, tenant_id, role_id, scope_type, granted_by) VALUES ($1, $2, $3, 'TENANT', $1)`,
        [userId, tenantId, admin.id]
      );
    }
    await client.query('COMMIT');
    return { userId, created: !existing };
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  }
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  if (options.help) {
    console.info('Usage: npm run dev:user -- [--email <email>] [--tenant <tenant id>] [--first <name>] [--last <name>] [--allow-remote-database]');
    console.info('The password comes from DEV_USER_PASSWORD or a hidden prompt.');
    return;
  }
  const unsafe = safetyProblem(process.env, options.allowRemoteDatabase);
  if (unsafe) throw new Error(unsafe);

  const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
  await client.connect();
  try {
    const tenants = (await client.query(`SELECT id, name FROM tenant WHERE status = 'ACTIVE' ORDER BY created_at`)).rows;
    const memberships = (await client.query(
      `SELECT m.tenant_id FROM membership m JOIN "user" u ON u.id = m.user_id JOIN tenant t ON t.id = m.tenant_id
       WHERE u.email = $1 AND t.status = 'ACTIVE'`,
      [options.email]
    )).rows.map((r) => r.tenant_id);
    const tenant = chooseTenant({ requested: options.tenant, memberships, tenants });
    if (tenant.error) throw new Error(tenant.error);

    const password = await readPassword();
    const weak = passwordProblem(password);
    if (weak) throw new Error(weak);

    const { created } = await makeDevUser(client, {
      email: options.email, tenantId: tenant.id, passwordHash: await argon2.hash(password), first: options.first, last: options.last,
    });
    const entities = (await client.query(`SELECT count(*)::int AS n FROM legal_entity WHERE tenant_id = $1 AND status = 'ACTIVE'`, [tenant.id])).rows[0].n;
    const tenantName = tenants.find((t) => t.id === tenant.id)?.name ?? tenant.id;

    console.info(`${created ? 'Created' : 'Updated'} ${options.email}: tenant admin of ${tenantName}, password set.`);
    if (entities === 0) console.warn('That tenant has no active legal entity yet: the screens need one (scripts/smoke-seed.sql adds "Smoke Entity").');
    console.info('Sign in at http://localhost:3000/sign-in (npm run dev starts the web app and the API).');
  } finally {
    await client.end();
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  main().catch((error) => {
    console.error(`dev:user: ${error.message}`);
    process.exitCode = 1;
  });
}
