/**
 * Confirming an email address (table email_confirmation, user.email_verified).
 *
 * An address is confirmed once its owner shows they read mail there: by opening a
 * confirmation link they asked for (POST /me/email-confirmation, then POST /email/confirm),
 * or by choosing a password from an invitation or reset link (password-reset-link.ts).
 * A user an administrator adds starts unconfirmed.
 *
 * - The token is 32 random bytes; only its SHA-256 is stored. It works once, for
 *   CONFIRM_HOURS, only while the address is still the one it was sent to, and a newer
 *   request supersedes it. At most MAX_PER_HOUR requests an hour per person.
 * - It confirms the address and nothing else: it cannot set a password or sign anyone in.
 * - The email goes through the company's outbox, like the other account emails.
 */
import { randomBytes } from 'node:crypto';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { recordAuthEvent } from '../../services/audit.js';
import { appUrl } from '../../services/email.js';
import { refusal, RefusalSchema } from '../../utils/refusal.js';
import { tokenHash } from './password-reset-link.js';

export const CONFIRM_HOURS = 24;
export const MAX_PER_HOUR = 3;
export const EMAIL_CONFIRMATION_EMAIL = 'email_confirmation';
export const CONFIRM_LINK_INVALID = 'This link is not valid any more. Ask for a new one from your account page.';

/** Link to the web page; the token is in the fragment, so it isn't sent to any server or in a Referer. */
export function confirmLink(base: string, token: string): string {
  return `${base}/confirm-email#token=${encodeURIComponent(token)}`;
}

export function confirmationEmail(language: string | undefined, link: string, email: string): { subject: string; body: string } {
  if ((language ?? '').toLowerCase().startsWith('ar')) {
    return {
      subject: 'تأكيد بريدك الإلكتروني',
      body: [
        `لتأكيد أن ${email} هو بريدك في Impact Accounting System افتح هذا الرابط خلال ${CONFIRM_HOURS} ساعة:`,
        link,
        '',
        'إن لم تطلب ذلك فتجاهل هذه الرسالة.',
      ].join('\n'),
    };
  }
  return {
    subject: 'Confirm your email address',
    body: [
      `To confirm that ${email} is your address in Impact Accounting System, open this link within ${CONFIRM_HOURS} hours:`,
      link,
      '',
      'If you did not ask, ignore this email.',
    ].join('\n'),
  };
}

type Db = FastifyInstance['pg']['system'];

export type ConfirmationOutcome = 'sent' | 'already_confirmed' | 'too_many' | 'not_found';

/** Queues a confirmation link to the user's address, through `tenantId`'s outbox. */
export async function sendEmailConfirmation(db: Db, userId: string, tenantId: string, base: string = appUrl()): Promise<ConfirmationOutcome> {
  const found = await db.query(
    `SELECT u.email, u.profile, u.email_verified,
       (SELECT count(*)::int FROM email_confirmation c WHERE c.user_id = u.id AND c.created_at > now() - interval '1 hour') AS recent
     FROM "user" u WHERE u.id = $1 AND u.status = 'ACTIVE'`,
    [userId]
  );
  const user = found.rows[0];
  if (!user) return 'not_found';
  if (user.email_verified) return 'already_confirmed';
  if (user.recent >= MAX_PER_HOUR) return 'too_many';

  const token = randomBytes(32).toString('base64url');
  const { subject, body } = confirmationEmail(user.profile?.language, confirmLink(base, token), user.email);
  await db.transaction(async (client) => {
    await client.query(
      `UPDATE email_confirmation SET ended_at = now(), ended_reason = 'superseded' WHERE user_id = $1 AND ended_at IS NULL`,
      [userId]
    );
    await client.query(
      `INSERT INTO email_confirmation (user_id, email, token_hash, expires_at) VALUES ($1, $2, $3, now() + make_interval(hours => $4))`,
      [userId, user.email, tokenHash(token), CONFIRM_HOURS]
    );
    await client.query(
      `INSERT INTO email_message (tenant_id, user_id, kind, to_address, subject, body_text) VALUES ($1, $2, $3, $4, $5, $6)`,
      [tenantId, userId, EMAIL_CONFIRMATION_EMAIL, user.email, subject, body]
    );
  });
  return 'sent';
}

/** Confirms the address the token was sent to, if it is live and still the user's. Returns the user's id, or null. */
export async function confirmWithToken(db: Db, token: string): Promise<string | null> {
  return db.transaction(async (client) => {
    const taken = await client.query(
      `UPDATE email_confirmation c SET ended_at = now(), ended_reason = 'used'
       FROM "user" u
       WHERE c.token_hash = $1 AND c.ended_at IS NULL AND c.expires_at > now()
         AND u.id = c.user_id AND u.status = 'ACTIVE' AND lower(u.email) = lower(c.email)
       RETURNING c.user_id`,
      [tokenHash(token)]
    );
    const userId: string | undefined = taken.rows[0]?.user_id;
    if (!userId) return null;
    await client.query(`UPDATE "user" SET email_verified = true, updated_at = now() WHERE id = $1`, [userId]);
    return userId;
  });
}

const ConfirmSchema = z.object({ token: z.string().min(20).max(200) });

/** Open to anyone holding a link: POST /email/confirm. */
export async function emailConfirmationPublicRoutes(fastify: FastifyInstance): Promise<void> {
  fastify.post('/email/confirm', {
    config: { rateLimit: { max: 10, timeWindow: 15 * 60 * 1000 } },
    schema: {
      body: ConfirmSchema,
      response: { 200: z.object({ confirmed: z.literal(true) }), 400: RefusalSchema },
      tags: ['Auth'],
    },
  }, async (request: FastifyRequest<{ Body: z.infer<typeof ConfirmSchema> }>, reply) => {
    const userId = await confirmWithToken(fastify.pg.system, request.body.token);
    if (!userId) {
      reply.code(400).send(refusal('confirm_link_invalid', CONFIRM_LINK_INVALID));
      return;
    }
    await recordAuthEvent(fastify, request, { action: 'auth.email_confirmed', userId, result: 'SUCCESS' });
    reply.send({ confirmed: true });
  });
}

/** For the signed-in user (inside the authenticated scope): POST /me/email-confirmation. */
export async function emailConfirmationRoutes(fastify: FastifyInstance): Promise<void> {
  fastify.post('/me/email-confirmation', {
    schema: {
      response: { 202: z.object({ sent: z.literal(true), hours: z.number() }), 404: RefusalSchema, 409: RefusalSchema, 429: RefusalSchema },
      tags: ['Users'],
      security: [{ bearerAuth: [] }],
    },
  }, async (request: FastifyRequest, reply) => {
    const { userId, tenantId } = request.tenantContext!;
    const outcome = await sendEmailConfirmation(fastify.pg.system, userId, tenantId);
    if (outcome === 'already_confirmed') {
      reply.code(409).send(refusal('email_already_confirmed', 'Your email address is already confirmed'));
      return;
    }
    if (outcome === 'too_many') {
      reply.code(429).send(refusal('email_confirmation_too_many', `At most ${MAX_PER_HOUR} confirmation links an hour: use the latest one`, { limit: MAX_PER_HOUR }));
      return;
    }
    if (outcome === 'not_found') {
      reply.code(404).send(refusal('user_not_found', 'User not found'));
      return;
    }
    // Sent now rather than at the next five-minute delivery round.
    if (fastify.queue) await fastify.queue.send('email_delivery', {});
    await recordAuthEvent(fastify, request, { action: 'auth.email_confirmation_requested', userId, result: 'SUCCESS' });
    reply.code(202).send({ sent: true, hours: CONFIRM_HOURS });
  });
}
