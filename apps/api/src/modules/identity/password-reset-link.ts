/**
 * "Forgot your password?": a reset link by email (table password_reset_request).
 *
 * - Asking always gets the same answer, whether or not the address is known, so the
 *   form can't be used to find out who has an account.
 * - A link is sent only to an active user who is an active member of an active
 *   company (the email goes through that company's outbox) and who is not a platform
 *   operator (their access is too wide to hand over to a mailbox).
 * - The token is 32 random bytes; only its SHA-256 is stored. It works once, for
 *   RESET_MINUTES, and a newer request supersedes it. At most MAX_PER_HOUR requests
 *   an hour per person are honoured.
 * - Choosing the new password signs the person out everywhere, clears a lockout and
 *   a pending administrator reset. A second factor, if set up, is still asked at sign-in.
 *
 * Invitations: a user added without a password is emailed the same kind of link
 * (purpose 'invite'), working for INVITE_DAYS, to choose one (sendInvitation).
 */
import { createHash, randomBytes } from 'node:crypto';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { isIP } from 'node:net';
import { z } from 'zod';
import argon2 from 'argon2';
import { recordAuthEvent } from '../../services/audit.js';
import { refusal, RefusalSchema } from '../../utils/refusal.js';
import { endSessions } from './sessions.js';
import { GUESSABLE_MESSAGE, guessablePassword } from '../../utils/password-strength.js';
import { appUrl } from '../../services/email.js';

export const RESET_MINUTES = 30;
export const MAX_PER_HOUR = 3;
export const PASSWORD_RESET_EMAIL = 'password_reset';
export const INVITE_DAYS = 7;
export const INVITATION_EMAIL = 'user_invitation';
const PLATFORM_OPERATOR = 'platform_operator';

/** What the person is told after asking, known address or not. */
export const RESET_REQUESTED =
  'If that address belongs to an account, a link to choose a new password is on its way. It works for 30 minutes.';
export const RESET_LINK_INVALID = 'This link is not valid any more. Ask for a new one.';

export function tokenHash(token: string): string {
  return createHash('sha256').update(token, 'utf8').digest('hex');
}

/** Link to the web page; the token is in the fragment, so it isn't sent to any server or in a Referer. */
export function resetLink(base: string, token: string, welcome = false): string {
  return `${base}/reset-password#token=${encodeURIComponent(token)}${welcome ? '&welcome=1' : ''}`;
}

export function invitationEmail(
  language: string | undefined, details: { company: string; inviter: string; email: string; link: string }
): { subject: string; body: string } {
  const { company, inviter, email, link } = details;
  if ((language ?? '').toLowerCase().startsWith('ar')) {
    return {
      subject: `دعوة إلى ${company} على Impact Accounting System`,
      body: [
        `أضافك ${inviter} إلى ${company} على Impact Accounting System.`,
        '',
        `لاختيار كلمة المرور وتسجيل الدخول افتح هذا الرابط خلال ${INVITE_DAYS} أيام:`,
        link,
        '',
        `تسجّل الدخول بهذا البريد: ${email}`,
      ].join('\n'),
    };
  }
  return {
    subject: `You are invited to ${company} on Impact Accounting System`,
    body: [
      `${inviter} added you to ${company} on Impact Accounting System.`,
      '',
      `To choose your password and sign in, open this link within ${INVITE_DAYS} days:`,
      link,
      '',
      `You sign in with this address: ${email}`,
    ].join('\n'),
  };
}

export function resetEmail(language: string | undefined, link: string): { subject: string; body: string } {
  if ((language ?? '').toLowerCase().startsWith('ar')) {
    return {
      subject: 'إعادة تعيين كلمة المرور',
      body: [
        'طلب أحدهم إعادة تعيين كلمة المرور لحسابك في Impact Accounting System.',
        '',
        `لاختيار كلمة مرور جديدة افتح هذا الرابط خلال ${RESET_MINUTES} دقيقة:`,
        link,
        '',
        'إن لم تطلب ذلك فتجاهل هذه الرسالة، وتبقى كلمة المرور كما هي.',
      ].join('\n'),
    };
  }
  return {
    subject: 'Reset your password',
    body: [
      'Someone asked to reset the password for your Impact Accounting System account.',
      '',
      `To choose a new password, open this link within ${RESET_MINUTES} minutes:`,
      link,
      '',
      'If you did not ask, ignore this email; your password stays as it is.',
    ].join('\n'),
  };
}

type Db = FastifyInstance['pg']['system'];

/** Queues a reset link if the address may have one. Returns whether an email was queued (never shown to the caller). */
export async function requestPasswordReset(
  db: Db, email: string, ip: string | null, base: string = appUrl()
): Promise<{ queued: boolean; userId?: string; reason?: string }> {
  const found = await db.query(
    `SELECT u.id, u.email, u.profile,
       EXISTS (SELECT 1 FROM role_assignment ra JOIN role r ON r.id = ra.role_id
               WHERE ra.user_id = u.id AND r.name = $2 AND r.tenant_id IS NULL) AS platform_operator,
       (SELECT m.tenant_id FROM membership m JOIN tenant t ON t.id = m.tenant_id
         WHERE m.user_id = u.id AND m.status = 'ACTIVE' AND t.status = 'ACTIVE'
           AND (m.expires_at IS NULL OR m.expires_at > now())
         ORDER BY m.created_at LIMIT 1) AS tenant_id,
       (SELECT count(*)::int FROM password_reset_request p
         WHERE p.user_id = u.id AND p.purpose = 'reset' AND p.created_at > now() - interval '1 hour') AS recent
     FROM "user" u
     WHERE u.email = $1 AND u.status = 'ACTIVE'`,
    [email.trim().toLowerCase(), PLATFORM_OPERATOR]
  );
  const user = found.rows[0];
  if (!user) return { queued: false, reason: 'unknown' };
  if (user.platform_operator) return { queued: false, userId: user.id, reason: 'platform_operator' };
  if (!user.tenant_id) return { queued: false, userId: user.id, reason: 'no_company' };
  if (user.recent >= MAX_PER_HOUR) return { queued: false, userId: user.id, reason: 'too_many' };

  const token = randomBytes(32).toString('base64url');
  const { subject, body } = resetEmail(user.profile?.language, resetLink(base, token));
  await db.transaction(async (client) => {
    await client.query(
      `UPDATE password_reset_request SET ended_at = now(), ended_reason = 'superseded'
       WHERE user_id = $1 AND ended_at IS NULL`,
      [user.id]
    );
    await client.query(
      `INSERT INTO password_reset_request (user_id, token_hash, expires_at, requested_ip)
       VALUES ($1, $2, now() + make_interval(mins => $3), $4::inet)`,
      [user.id, tokenHash(token), RESET_MINUTES, ip && isIP(ip) ? ip : null]
    );
    await client.query(
      `INSERT INTO email_message (tenant_id, user_id, kind, to_address, subject, body_text)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [user.tenant_id, user.id, PASSWORD_RESET_EMAIL, user.email, subject, body]
    );
  });
  return { queued: true, userId: user.id };
}

/**
 * Emails a user added without a password a link to choose one, as `inviterId` of
 * `tenantId`. Earlier links stop working. False (nothing sent) once they have a password.
 */
export async function sendInvitation(
  db: Db, userId: string, tenantId: string, inviterId: string, base: string = appUrl()
): Promise<boolean> {
  const found = await db.query(
    `SELECT u.email, u.profile, u.password_hash IS NOT NULL AS has_password,
       (SELECT name FROM tenant WHERE id = $2) AS company,
       (SELECT coalesce(nullif(trim(concat(i.profile ->> 'firstName', ' ', i.profile ->> 'lastName')), ''), i.email::text)
          FROM "user" i WHERE i.id = $3) AS inviter
     FROM "user" u WHERE u.id = $1 AND u.status = 'ACTIVE'`,
    [userId, tenantId, inviterId]
  );
  const user = found.rows[0];
  if (!user || user.has_password) return false;

  const token = randomBytes(32).toString('base64url');
  const { subject, body } = invitationEmail(user.profile?.language, {
    company: user.company ?? 'Impact Accounting System', inviter: user.inviter ?? 'Your administrator', email: user.email, link: resetLink(base, token, true),
  });
  await db.transaction(async (client) => {
    await client.query(
      `UPDATE password_reset_request SET ended_at = now(), ended_reason = 'superseded' WHERE user_id = $1 AND ended_at IS NULL`,
      [userId]
    );
    await client.query(
      `INSERT INTO password_reset_request (user_id, token_hash, expires_at, purpose)
       VALUES ($1, $2, now() + make_interval(days => $3), 'invite')`,
      [userId, tokenHash(token), INVITE_DAYS]
    );
    await client.query(
      `INSERT INTO email_message (tenant_id, user_id, kind, to_address, subject, body_text) VALUES ($1, $2, $3, $4, $5, $6)`,
      [tenantId, userId, INVITATION_EMAIL, user.email, subject, body]
    );
  });
  return true;
}

/** The address a live reset or invitation link belongs to, or null; the link is not used up. */
export async function resetLinkEmail(db: Db, token: string): Promise<string | null> {
  const row = (await db.query(
    `SELECT u.email FROM password_reset_request p JOIN "user" u ON u.id = p.user_id
     WHERE p.token_hash = $1 AND p.ended_at IS NULL AND p.expires_at > now() AND u.status = 'ACTIVE'`,
    [tokenHash(token)]
  )).rows[0];
  return row ? String(row.email) : null;
}

/** Sets the new password if the token is live. Returns the user's id, or null for a bad, used or expired token. */
export async function resetWithToken(db: Db, token: string, newPassword: string): Promise<string | null> {
  const hash = await argon2.hash(newPassword);
  return db.transaction(async (client) => {
    // Taking the token and changing the password happen together, so a token is used at most once.
    const taken = await client.query(
      `UPDATE password_reset_request p SET ended_at = now(), ended_reason = 'used'
       FROM "user" u
       WHERE p.token_hash = $1 AND p.ended_at IS NULL AND p.expires_at > now()
         AND u.id = p.user_id AND u.status = 'ACTIVE'
       RETURNING p.user_id`,
      [tokenHash(token)]
    );
    const userId: string | undefined = taken.rows[0]?.user_id;
    if (!userId) return null;
    await client.query(
      // The link went to their address, so using it confirms the address too.
      `UPDATE "user" SET password_hash = $2, password_change_required = false, email_verified = true,
         failed_login_attempts = 0, locked_until = NULL, updated_at = now()
       WHERE id = $1`,
      [userId, hash]
    );
    // Signed out everywhere: each device signs in with the new password.
    await endSessions(client, userId, 'password_reset');
    await client.query(
      `UPDATE password_reset_request SET ended_at = now(), ended_reason = 'superseded'
       WHERE user_id = $1 AND ended_at IS NULL`,
      [userId]
    );
    return userId;
  });
}

const ForgotSchema = z.object({ email: z.string().trim().max(255) });
const ResetSchema = z.object({
  token: z.string().min(20).max(200),
  newPassword: z.string().min(12, 'Use at least 12 characters').max(200),
});

/** Public routes (no sign-in): POST /password/forgot and POST /password/reset. */
export async function passwordResetLinkRoutes(fastify: FastifyInstance): Promise<void> {
  // Tighter than the API-wide limit: these are open to anyone.
  const limited = { rateLimit: { max: 10, timeWindow: 15 * 60 * 1000 } };

  fastify.post('/password/forgot', {
    config: limited,
    schema: {
      body: ForgotSchema,
      response: { 202: z.object({ message: z.string() }) },
      tags: ['Auth'],
    },
  }, async (request: FastifyRequest<{ Body: z.infer<typeof ForgotSchema> }>, reply) => {
    const ip = request.ip;
    // Answered before the work is done, so the time taken says nothing about the address.
    void requestPasswordReset(fastify.pg.system, request.body.email, ip)
      .then(async (outcome) => {
        // Sent now rather than at the next five-minute delivery round: the link lasts 30 minutes.
        if (outcome.queued && fastify.queue) await fastify.queue.send('email_delivery', {});
        if (outcome.userId) {
          await recordAuthEvent(fastify, request, {
            action: 'auth.password_reset_requested', userId: outcome.userId,
            result: outcome.queued ? 'SUCCESS' : 'DENIED',
            ...(outcome.queued || !outcome.reason ? {} : { errorCode: outcome.reason.toUpperCase() }),
          });
        }
      })
      .catch((error: unknown) => fastify.log.error({ err: error }, 'Password reset request failed'));
    reply.code(202).send({ message: RESET_REQUESTED });
  });

  fastify.post('/password/reset', {
    config: limited,
    schema: {
      body: ResetSchema,
      response: { 200: z.object({ message: z.string() }), 400: RefusalSchema },
      tags: ['Auth'],
    },
  }, async (request: FastifyRequest<{ Body: z.infer<typeof ResetSchema> }>, reply) => {
    // An easy-to-guess password is refused before the link is used, so the person can choose again.
    const email = await resetLinkEmail(fastify.pg.system, request.body.token);
    const guessable = email ? guessablePassword(request.body.newPassword, email) : null;
    if (guessable) {
      reply.code(400).send(refusal(guessable, GUESSABLE_MESSAGE[guessable]));
      return;
    }
    const userId = await resetWithToken(fastify.pg.system, request.body.token, request.body.newPassword);
    if (!userId) {
      reply.code(400).send(refusal('reset_link_invalid', RESET_LINK_INVALID));
      return;
    }
    await recordAuthEvent(fastify, request, { action: 'auth.password_reset_by_link', userId, result: 'SUCCESS' });
    reply.send({ message: 'Your password has been changed. Sign in with it.' });
  });
}
