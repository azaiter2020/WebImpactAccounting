#!/usr/bin/env node
/**
 * Makes a platform operator: the person who adds companies and invites each one's first
 * administrator. A new server has nobody who can sign in, so the first one is made here.
 *
 *   npm run operator:create -- --email ada@example.com --first Ada --last Lovelace
 *
 * - An email nobody uses: the user is created, active, as a platform operator.
 * - An operator's own email: they get a new password, are unlocked and are signed out everywhere
 *   (the reset link is not sent to operators, so this is how a forgotten one is replaced).
 * - Anyone else's email is refused: an operator does not also work in a company's books.
 *
 * The password comes from OPERATOR_PASSWORD or a hidden prompt and is never printed.
 * Uses DATABASE_URL (the owner connection), so only whoever runs the server can do this.
 */
import argon2 from 'argon2';
import pg from 'pg';
import { pathToFileURL } from 'node:url';
import { passwordProblem, promptHidden } from './dev-user.mjs';

/** The company operators belong to: every user has one. It keeps no books. */
export const OPERATORS_COMPANY = 'Platform operations';

export function parseArgs(argv) {
  const options = { email: null, first: null, last: null, help: false };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const value = () => {
      const next = argv[++i];
      if (next === undefined || next.startsWith('--')) throw new Error(`${arg} needs a value`);
      return next.trim();
    };
    if (arg === '--email') options.email = value().toLowerCase();
    else if (arg === '--first') options.first = value();
    else if (arg === '--last') options.last = value();
    else if (arg === '--help' || arg === '-h') options.help = true;
    else throw new Error(`Unknown option ${arg} (see --help)`);
  }
  if (options.help) return options;
  if (!options.email) throw new Error('Say who: --email <their email>');
  if (!/^[^\s@]+@[^\s@]+$/.test(options.email)) throw new Error(`Not an email address: ${options.email}`);
  return options;
}

const IS_OPERATOR = `EXISTS (SELECT 1 FROM role_assignment ra JOIN role r ON r.id = ra.role_id
  WHERE ra.user_id = u.id AND r.name = 'platform_operator' AND r.tenant_id IS NULL AND (ra.expires_at IS NULL OR ra.expires_at > now()))`;

/** 'new', 'operator' (they get a new password), or throws when the email is someone else's. */
export async function whoIs(client, email) {
  const user = (await client.query(`SELECT ${IS_OPERATOR} AS operator FROM "user" u WHERE u.email = $1`, [email])).rows[0];
  if (!user) return 'new';
  if (!user.operator) throw new Error(`${email} is already a user and not a platform operator: use another email for the operator`);
  return 'operator';
}

export async function saveOperator(client, { email, first, last, passwordHash }) {
  await client.query('BEGIN');
  try {
    // One at a time: two runs at once would each make the operators' company.
    await client.query("SELECT pg_advisory_xact_lock(hashtext('create-operator'))");
    const who = await whoIs(client, email);
    if (who === 'operator') {
      const { id } = (await client.query(
        `UPDATE "user" SET password_hash = $2, status = 'ACTIVE', failed_login_attempts = 0, locked_until = NULL,
           password_change_required = false, updated_at = now()
         WHERE email = $1 RETURNING id`, [email, passwordHash]
      )).rows[0];
      await client.query("UPDATE user_session SET ended_at = now(), ended_reason = 'password_reset' WHERE user_id = $1 AND ended_at IS NULL", [id]);
    } else {
      const role = (await client.query("SELECT id FROM role WHERE name = 'platform_operator' AND is_system AND tenant_id IS NULL")).rows[0];
      if (!role) throw new Error('The platform_operator role is missing: run the migrations first');
      const tenantId = (await client.query(
        `SELECT m.tenant_id FROM membership m JOIN "user" u ON u.id = m.user_id JOIN tenant t ON t.id = m.tenant_id
         WHERE m.status = 'ACTIVE' AND t.status = 'ACTIVE' AND ${IS_OPERATOR} ORDER BY m.accepted_at LIMIT 1`
      )).rows[0]?.tenant_id
        ?? (await client.query("INSERT INTO tenant (name, status) VALUES ($1, 'ACTIVE') RETURNING id", [OPERATORS_COMPANY])).rows[0].id;
      const { id } = (await client.query(
        `INSERT INTO "user" (email, email_verified, password_hash, status, profile) VALUES ($1, true, $2, 'ACTIVE', $3) RETURNING id`,
        [email, passwordHash, JSON.stringify({ firstName: first ?? 'Platform', lastName: last ?? 'Operator' })]
      )).rows[0];
      await client.query("INSERT INTO membership (user_id, tenant_id, status, accepted_at) VALUES ($1, $2, 'ACTIVE', now())", [id, tenantId]);
      await client.query(
        "INSERT INTO role_assignment (user_id, tenant_id, role_id, scope_type, granted_by) VALUES ($1, $2, $3, 'TENANT', $1)", [id, tenantId, role.id]
      );
    }
    await client.query('COMMIT');
    return who;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  }
}

async function readPassword() {
  if (process.env.OPERATOR_PASSWORD) return process.env.OPERATOR_PASSWORD;
  const password = await promptHidden('Password for the operator: ', 'OPERATOR_PASSWORD');
  if (password !== await promptHidden('Repeat it: ', 'OPERATOR_PASSWORD')) throw new Error('The passwords do not match');
  return password;
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  if (options.help) {
    console.info('Usage: npm run operator:create -- --email <email> [--first <name>] [--last <name>]');
    console.info('The password comes from OPERATOR_PASSWORD or a hidden prompt.');
    return;
  }
  if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is not set: give the owner connection, as for the migrations');
  const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
  await client.connect();
  try {
    await whoIs(client, options.email);
    const password = await readPassword();
    const weak = passwordProblem(password);
    if (weak) throw new Error(weak);
    const who = await saveOperator(client, { ...options, passwordHash: await argon2.hash(password) });
    console.info(who === 'new'
      ? `Created ${options.email} as a platform operator. Sign in, then add the company and invite its first administrator.`
      : `New password set for ${options.email}, who is signed out everywhere.`);
  } finally {
    await client.end();
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  main().catch((error) => {
    console.error(`operator:create: ${error.message}`);
    process.exitCode = 1;
  });
}
