import { Buffer } from 'node:buffer';
import type { FastifyInstance } from 'fastify';
/**
 * Email delivery from the email_message outbox (migration 20261208180000).
 *
 * Producers (the period close reminders) add PENDING rows in their own
 * transaction. The email_delivery worker (plugins/queue.ts) claims due rows,
 * sends them through the configured transport and records the outcome: SENT;
 * PENDING again with back-off after a failure; FAILED after MAX_ATTEMPTS; or
 * CANCELLED when the notification it was for is gone or the person no longer
 * belongs to the company.
 */
import { getEnv, type Env } from '../config/index.js';

export interface EmailAttachment {
  filename: string;
  contentType: string;
  contentBase64: string;
}

export interface OutgoingEmail {
  to: string;
  subject: string;
  text: string;
  /** Files sent with it (email_message.attachments), removed from the outbox once sent, or given up on for good (NOT_RETRIABLE_KINDS). */
  attachments?: EmailAttachment[];
}

export interface EmailTransport {
  /** Recorded in email_message.delivered_via. */
  name: string;
  send(email: OutgoingEmail & { from: string }): Promise<void>;
}

export const MAX_ATTEMPTS = 5;

/**
 * Kinds of email that are not about an in-app notification (so having none is
 * no reason to cancel them): a scheduled report run (report-schedules.ts), a
 * password reset link or an invitation (identity/password-reset-link.ts), a
 * payment reminder to a customer (ar-ap-cash/payment-reminders.ts: user_id is
 * whoever sent it, so it is cancelled if they leave before it goes), a payment
 * advice to a supplier (ar-ap-cash/payment-runs.ts, likewise), a sign-in from a
 * new kind of device (identity/routes.ts).
 */
export const STANDALONE_EMAIL_KINDS = ['report_schedule_run', 'password_reset', 'user_invitation', 'payment_reminder', 'payment_advice', 'customer_invoice', 'customer_statement', 'customer_receipt', 'customer_quotation', 'supplier_purchase_order', 'customer_sales_order', 'email_confirmation', 'new_sign_in'];
/** Kinds whose text holds a secret (a link to set a password or confirm an address): it is blanked once the email is sent or given up on. */
export const SECRET_EMAIL_KINDS = ['password_reset', 'user_invitation', 'email_confirmation'];
/** Kinds that cannot be sent again once failed: the link is blanked, or the report is run again instead, so its file is dropped. */
export const NOT_RETRIABLE_KINDS = [...SECRET_EMAIL_KINDS, 'report_schedule_run'];
const BLANKED = '[removed once sent]';
/** Minutes to wait after the nth failed attempt. */
const RETRY_MINUTES = [5, 15, 60, 240];
/** A claimed email not finished by then (the worker stopped) is tried again. */
const CLAIM_MINUTES = 10;
const BATCH = 50;

export function retryDelayMinutes(attempts: number): number {
  return RETRY_MINUTES[Math.min(Math.max(attempts, 1), RETRY_MINUTES.length) - 1]!;
}

/** The transport setting, with its default for the environment. */
export function mailTransportSetting(env: Pick<Env, 'NODE_ENV' | 'MAIL_TRANSPORT'>): 'none' | 'log' | 'smtp' {
  return env.MAIL_TRANSPORT ?? (env.NODE_ENV === 'development' ? 'log' : 'none');
}

/** Where links in emails point. */
export function appUrl(env: Pick<Env, 'APP_URL' | 'CORS_ORIGIN'> = getEnv()): string {
  return (env.APP_URL ?? env.CORS_ORIGIN.split(',')[0]!.trim()).replace(/\/+$/, '');
}

/** Writes each email to the log instead of sending it (development). */
export function logTransport(log: { info: (obj: object, msg: string) => void }): EmailTransport {
  return {
    name: 'log',
    async send(email) {
      // Attachments by name and size only: their content stays out of the log.
      const files = (email.attachments ?? []).map((a) => ({ filename: a.filename, bytes: Buffer.byteLength(a.contentBase64, 'base64') }));
      log.info({ to: email.to, subject: email.subject, text: email.text, ...(files.length ? { attachments: files } : {}) }, 'Email (MAIL_TRANSPORT=log: not sent)');
    },
  };
}

/**
 * Sends through SMTP_URL with nodemailer, loaded only when this transport is chosen.
 * TLS certificates are verified (nodemailer's default; not overridable here).
 */
export async function smtpTransport(smtpUrl: string): Promise<EmailTransport> {
  let nodemailer: typeof import('nodemailer');
  try {
    // Named in the import itself, so the worker's bundle (docker/Dockerfile.worker) carries it.
    nodemailer = await import('nodemailer');
  } catch {
    throw new Error('MAIL_TRANSPORT=smtp needs the nodemailer package: npm install nodemailer -w apps/api');
  }
  const transporter = (nodemailer.default ?? nodemailer).createTransport(smtpUrl);
  return {
    name: 'smtp',
    async send(email) {
      await transporter.sendMail({
        from: email.from, to: email.to, subject: email.subject, text: email.text,
        ...(email.attachments?.length
          ? { attachments: email.attachments.map((a) => ({ filename: a.filename, contentType: a.contentType, content: Buffer.from(a.contentBase64, 'base64') })) }
          : {}),
      });
    },
  };
}

/** The configured transport, or null when emails stay queued (MAIL_TRANSPORT=none). */
export async function createEmailTransport(
  env: Pick<Env, 'NODE_ENV' | 'MAIL_TRANSPORT' | 'SMTP_URL'>,
  log: { info: (obj: object, msg: string) => void }
): Promise<EmailTransport | null> {
  const setting = mailTransportSetting(env);
  if (setting === 'none') return null;
  if (setting === 'log') return logTransport(log);
  if (!env.SMTP_URL) throw new Error('MAIL_TRANSPORT=smtp needs SMTP_URL');
  return smtpTransport(env.SMTP_URL);
}

export interface DeliveryResult {
  sent: number;
  retrying: number;
  failed: number;
  cancelled: number;
}

/**
 * Sends the emails that are due. Runs on the owner connection (all tenants);
 * `tenantId` limits it to one (tests). Safe to run concurrently: rows are claimed
 * with SKIP LOCKED and a claim lasts CLAIM_MINUTES.
 */
export async function deliverPendingEmails(
  fastify: FastifyInstance, transport: EmailTransport, options: { tenantId?: string; from?: string; limit?: number } = {}
): Promise<DeliveryResult> {
  const result: DeliveryResult = { sent: 0, retrying: 0, failed: 0, cancelled: 0 };
  const from = options.from ?? getEnv().MAIL_FROM;
  const db = fastify.pg.system;

  // No longer worth sending: the person is no longer an active member, or the
  // notification it was about is gone (period closed).
  const cancelled = await db.query(
    `WITH gone AS (
       SELECT e.id, NOT EXISTS (
         SELECT 1 FROM membership m JOIN "user" u ON u.id = m.user_id
         WHERE m.user_id = e.user_id AND m.tenant_id = e.tenant_id AND m.status = 'ACTIVE' AND u.status = 'ACTIVE') AS left_company
       FROM email_message e
       WHERE e.status = 'PENDING' AND ($1::uuid IS NULL OR e.tenant_id = $1::uuid)
     )
     UPDATE email_message e SET status = 'CANCELLED', updated_at = now(),
       last_error = CASE WHEN gone.left_company THEN 'The recipient is no longer an active member'
                         ELSE 'The notification no longer exists' END
     FROM gone
     WHERE e.id = gone.id
       AND (gone.left_company OR (e.notification_id IS NULL AND e.kind <> ALL($2::text[])))
     RETURNING e.id`,
    [options.tenantId ?? null, STANDALONE_EMAIL_KINDS]
  );
  result.cancelled = cancelled.rows.length;

  const claimed = await db.query(
    `WITH due AS (
       SELECT id FROM email_message
       WHERE status = 'PENDING' AND next_attempt_at <= now() AND ($1::uuid IS NULL OR tenant_id = $1::uuid)
       ORDER BY next_attempt_at
       LIMIT $2
       FOR UPDATE SKIP LOCKED
     )
     UPDATE email_message e SET attempts = e.attempts + 1, next_attempt_at = now() + make_interval(mins => $3), updated_at = now()
     FROM due WHERE e.id = due.id
     RETURNING e.id, e.to_address, e.subject, e.body_text, e.attachments, e.attempts`,
    [options.tenantId ?? null, options.limit ?? BATCH, CLAIM_MINUTES]
  );

  for (const email of claimed.rows) {
    try {
      await transport.send({
        from, to: email.to_address, subject: email.subject, text: email.body_text,
        ...(Array.isArray(email.attachments) && email.attachments.length ? { attachments: email.attachments } : {}),
      });
      await db.query(
        `UPDATE email_message SET status = 'SENT', sent_at = now(), delivered_via = $2, last_error = NULL, updated_at = now(),
           attachments = NULL,
           body_text = CASE WHEN kind = ANY($3::text[]) THEN $4 ELSE body_text END
         WHERE id = $1`,
        [email.id, transport.name, SECRET_EMAIL_KINDS, BLANKED]
      );
      result.sent++;
    } catch (error) {
      const message = (error instanceof Error ? error.message : String(error)).slice(0, 1000);
      const giveUp = email.attempts >= MAX_ATTEMPTS;
      await db.query(
        `UPDATE email_message SET status = $2::text, last_error = $3, updated_at = now(),
           next_attempt_at = now() + make_interval(mins => $4),
           body_text = CASE WHEN $2::text = 'FAILED' AND kind = ANY($5::text[]) THEN $6 ELSE body_text END,
           attachments = CASE WHEN $2::text = 'FAILED' AND kind = ANY($7::text[]) THEN NULL ELSE attachments END
         WHERE id = $1`,
        [email.id, giveUp ? 'FAILED' : 'PENDING', message, retryDelayMinutes(email.attempts), SECRET_EMAIL_KINDS, BLANKED, NOT_RETRIABLE_KINDS]
      );
      fastify.log.warn({ emailId: email.id, attempts: email.attempts, giveUp, error: message }, 'Email delivery failed');
      if (giveUp) result.failed++; else result.retrying++;
    }
  }
  return result;
}
