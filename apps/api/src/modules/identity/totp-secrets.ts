import { Buffer } from 'node:buffer';
import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { getEnv } from '../../config/index.js';

/**
 * Authenticator (TOTP) secrets as "user".mfa_methods keeps them: encrypted with a key made from
 * ENCRYPTION_KEK (AES-256-GCM), so a copy of the database alone cannot make sign-in codes. Each is
 * tied to its user: moved to another user's row it does not open. Without the key they are lost:
 * those users sign in with a recovery code or security key and set their authenticator up again.
 */
const PREFIX = 'enc:v1:';
const IV_BYTES = 12;
const TAG_BYTES = 16;

const keyFrom = (kek: string) => Buffer.from(hkdfSync('sha256', kek, '', 'impact-erp:totp-secret:v1', 32));

export const isSealed = (stored: string) => stored.startsWith(PREFIX);

export function sealTotpSecret(secret: string, userId: string, kek = getEnv().ENCRYPTION_KEK): string {
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv('aes-256-gcm', keyFrom(kek), iv);
  cipher.setAAD(Buffer.from(userId));
  const body = Buffer.concat([cipher.update(secret, 'utf8'), cipher.final()]);
  return PREFIX + Buffer.concat([iv, cipher.getAuthTag(), body]).toString('base64');
}

/** The secret itself. One stored before they were encrypted is returned as it is. Throws when the key is not the one it was sealed with. */
export function openTotpSecret(stored: string, userId: string, kek = getEnv().ENCRYPTION_KEK): string {
  if (!isSealed(stored)) return stored;
  const bytes = Buffer.from(stored.slice(PREFIX.length), 'base64');
  const decipher = createDecipheriv('aes-256-gcm', keyFrom(kek), bytes.subarray(0, IV_BYTES), { authTagLength: TAG_BYTES });
  decipher.setAAD(Buffer.from(userId));
  decipher.setAuthTag(bytes.subarray(IV_BYTES, IV_BYTES + TAG_BYTES));
  return Buffer.concat([decipher.update(bytes.subarray(IV_BYTES + TAG_BYTES)), decipher.final()]).toString('utf8');
}

type StoredMethod = { type?: unknown; secret?: unknown };

/**
 * Encrypts the secrets stored before they were encrypted; run as the API starts. A user whose
 * methods change meanwhile is left for the next start. Also says when ENCRYPTION_KEK does not open
 * what is stored: it was changed or lost.
 */
export async function sealStoredTotpSecrets(fastify: Pick<FastifyInstance, 'pg' | 'log'>): Promise<{ sealed: number; unreadable: number }> {
  const users = (await fastify.pg.system.query(
    `SELECT id, mfa_methods FROM "user" WHERE mfa_methods @> '[{"type": "totp"}]'::jsonb`
  )).rows as Array<{ id: string; mfa_methods: StoredMethod[] }>;
  let sealed = 0;
  let unreadable = 0;
  for (const user of users) {
    const plain = (m: StoredMethod): m is { type: 'totp'; secret: string } => m.type === 'totp' && typeof m.secret === 'string' && !isSealed(m.secret);
    if (user.mfa_methods.some(plain)) {
      const methods = user.mfa_methods.map((m) => (plain(m) ? { ...m, secret: sealTotpSecret(m.secret, user.id) } : m));
      const done = await fastify.pg.system.query(
        'UPDATE "user" SET mfa_methods = $1::jsonb WHERE id = $2 AND mfa_methods = $3::jsonb',
        [JSON.stringify(methods), user.id, JSON.stringify(user.mfa_methods)]
      );
      sealed += done.rowCount ?? 0;
    }
    for (const m of user.mfa_methods) {
      if (m.type !== 'totp' || typeof m.secret !== 'string') continue;
      try {
        openTotpSecret(m.secret, user.id);
      } catch {
        unreadable += 1;
      }
    }
  }
  if (sealed > 0) fastify.log.info({ users: sealed }, 'Encrypted stored authenticator secrets');
  if (unreadable > 0) fastify.log.error({ secrets: unreadable }, 'ENCRYPTION_KEK does not open stored authenticator secrets: put back the key they were saved with');
  return { sealed, unreadable };
}
