import type { FastifyInstance } from 'fastify';
/**
 * Period close reminders.
 *
 * Each weekday the queue runs runPeriodCloseReminders. For every period that
 * has ended and is still OPEN or SOFT_CLOSE, each user who may close periods
 * in that tenant gets an in-app notification saying how long ago the period
 * ended and which journals in it are not posted yet.
 *
 * A user has one reminder per period (dedupe_key 'period-close:<periodId>'):
 * later runs update it in place. A reminder the user has read comes back
 * unread once it has been read for a week and the period is still open. When
 * the period is closed, its reminders are removed.
 *
 * Each reminder is also emailed (email_message outbox, sent by the email_delivery
 * worker): when it is first created, then at most weekly while it stays unread.
 */

import { loadChecklist } from '../organization/close-checklist.js';
import { usersWithPermission } from './notify.js';
import { appUrl } from '../../services/email.js';

export const PERIOD_CLOSE_KIND = 'period_close_reminder';
/** Either permission lets a user close periods (organization routes, accounting routes). */
export const CLOSE_PERMISSIONS = ['organization.period.close', 'accounting.period.close'];
const OPEN_STATES = ['OPEN', 'SOFT_CLOSE'];
const REMIND_AGAIN_AFTER_DAYS = 7;
const EMAIL_AGAIN_AFTER_DAYS = 7;

/** What follows the reminder's text in its email. */
export function reminderEmailFooter(baseUrl: string): string {
  return `

Open the Periods screen: ${baseUrl}/periods

`
    + 'You receive this email because you can close periods in this company. It comes again weekly while the reminder stays unread.';
}

export interface PendingJournals {
  draft: number;
  submitted: number;
  approved: number;
}

export interface PeriodCloseReminder {
  tenantId: string;
  entityId: string;
  periodId?: string;
  outcome: 'reminded' | 'no-recipients' | 'failed';
  recipients?: number;
  /** Emails queued by this run (first reminder, or a week unread since the last one). */
  emailed?: number;
  error?: string;
}

/** Whole days from endDate to today (both YYYY-MM-DD). */
export function daysSince(endDate: string, today: string): number {
  return Math.round((Date.parse(`${today}T00:00:00Z`) - Date.parse(`${endDate}T00:00:00Z`)) / 86_400_000);
}

function plural(count: number, one: string, many: string): string {
  return `${count} ${count === 1 ? one : many}`;
}

/** The reminder's title and body. */
export function reminderText(input: {
  periodName: string;
  entityName: string;
  endDate: string;
  state: string;
  daysOverdue: number;
  pending: PendingJournals;
  /** Close checklist steps still pending, when known. */
  checklistRemaining?: number;
}): { title: string; body: string } {
  const { periodName, entityName, endDate, state, daysOverdue, pending, checklistRemaining } = input;
  const ago = daysOverdue === 0 ? 'today' : `${plural(daysOverdue, 'day', 'days')} ago`;
  const parts = [
    pending.draft ? plural(pending.draft, 'draft', 'drafts') : '',
    pending.submitted ? `${pending.submitted} awaiting approval` : '',
    pending.approved ? `${pending.approved} approved but not posted` : '',
  ].filter(Boolean);
  const journals = parts.length
    ? ` Journals not yet posted: ${parts.join(', ')}.`
    : ' All of its journals are posted.';
  const checklist = checklistRemaining === undefined ? ''
    : checklistRemaining === 0 ? ' The close checklist is complete.'
    : ` Close checklist: ${plural(checklistRemaining, 'step', 'steps')} remaining.`;
  return {
    title: `Close ${periodName} for ${entityName}`,
    body: `${periodName} ended on ${endDate} (${ago}) and is still ${state}.${journals}${checklist}`,
  };
}

export async function runPeriodCloseReminders(
  fastify: FastifyInstance,
  options: { today: string; tenantId?: string; /** Base of links in emails (default: APP_URL). */ appUrl?: string }
): Promise<PeriodCloseReminder[]> {
  const entities = await fastify.pg.system.query(
    `SELECT le.tenant_id, le.id, le.name
     FROM legal_entity le JOIN tenant t ON t.id = le.tenant_id
     WHERE le.status = 'ACTIVE' AND t.status = 'ACTIVE' AND ($1::uuid IS NULL OR le.tenant_id = $1::uuid)
     ORDER BY le.tenant_id, le.id`,
    [options.tenantId ?? null]
  );
  const recipientsByTenant = new Map<string, string[]>();
  const results: PeriodCloseReminder[] = [];

  for (const { tenant_id: tenantId, id: entityId, name: entityName } of entities.rows) {
    try {
      await fastify.pg.asTenant({ tenantId, entityId, correlationId: `period-close-reminder:${options.today}` }, async () => {
        // Reminders for periods that are no longer open have done their job.
        await fastify.pg.query(
          `DELETE FROM notification n
           WHERE n.kind = $1 AND n.legal_entity_id = $2
             AND NOT EXISTS (SELECT 1 FROM period p WHERE p.id::text = n.data->>'periodId' AND p.state = ANY($3::text[]))`,
          [PERIOD_CLOSE_KIND, entityId, OPEN_STATES]
        );

        const due = await fastify.pg.query(
          `SELECT p.id, p.period_number, p.name, p.end_date, p.state,
             count(j.id) FILTER (WHERE j.status IN ('DRAFT', 'REJECTED'))::int AS draft,
             count(j.id) FILTER (WHERE j.status = 'SUBMITTED')::int AS submitted,
             count(j.id) FILTER (WHERE j.status = 'APPROVED')::int AS approved
           FROM period p
           JOIN fiscal_calendar c ON c.id = p.fiscal_calendar_id
           LEFT JOIN journal_header j ON j.period_id = p.id AND j.legal_entity_id = $1
           WHERE c.legal_entity_id = $1 AND c.is_active AND p.end_date < $2::date AND p.state = ANY($3::text[])
           GROUP BY p.id
           ORDER BY p.start_date`,
          [entityId, options.today, OPEN_STATES]
        );
        if (due.rows.length === 0) return;

        if (!recipientsByTenant.has(tenantId)) recipientsByTenant.set(tenantId, await usersWithPermission(fastify, tenantId, CLOSE_PERMISSIONS));
        const users = recipientsByTenant.get(tenantId)!;

        for (const period of due.rows) {
          if (users.length === 0) {
            fastify.log.warn({ tenantId, entityId, periodId: period.id }, 'Period close reminder has no one to go to');
            results.push({ tenantId, entityId, periodId: period.id, outcome: 'no-recipients', recipients: 0 });
            continue;
          }
          const periodName: string = period.name || `Period ${period.period_number}`;
          const daysOverdue = daysSince(period.end_date, options.today);
          const pending: PendingJournals = { draft: period.draft, submitted: period.submitted, approved: period.approved };
          const checklistRemaining = (await loadChecklist(fastify.pg, period.id))?.remaining ?? 0;
          const { title, body } = reminderText({
            periodName, entityName, endDate: period.end_date, state: period.state, daysOverdue, pending, checklistRemaining,
          });
          const data = {
            periodId: period.id, periodName, entityName, endDate: period.end_date, state: period.state, daysOverdue, pendingJournals: pending, checklistRemaining,
          };

          await fastify.pg.query(
            `INSERT INTO notification (tenant_id, user_id, legal_entity_id, kind, title, body, data, dedupe_key)
             SELECT $1, u, $2, $3, $4, $5, $6, $7 FROM unnest($8::uuid[]) AS u
             ON CONFLICT (tenant_id, user_id, dedupe_key) DO UPDATE SET
               title = EXCLUDED.title, body = EXCLUDED.body, data = EXCLUDED.data, updated_at = now(),
               read_at = CASE WHEN notification.read_at < $9::date - make_interval(days => $10) THEN NULL
                              ELSE notification.read_at END`,
            [tenantId, entityId, PERIOD_CLOSE_KIND, title, body, JSON.stringify(data), `period-close:${period.id}`,
              users, options.today, REMIND_AGAIN_AFTER_DAYS]
          );
          // Email it to those not emailed yet, or a week ago and still unread.
          const emailed = await fastify.pg.query(
            `WITH due AS (
               UPDATE notification n SET emailed_at = $4::date
               FROM "user" u
               WHERE n.tenant_id = $1 AND n.dedupe_key = $2 AND n.user_id = ANY($3::uuid[])
                 AND u.id = n.user_id AND u.status = 'ACTIVE'
                 AND (n.emailed_at IS NULL OR (n.read_at IS NULL AND n.emailed_at <= $4::date - make_interval(days => $5)))
               RETURNING n.id, n.user_id, n.title, n.body, u.email
             )
             INSERT INTO email_message (tenant_id, user_id, notification_id, kind, to_address, subject, body_text)
             SELECT $1, user_id, id, $6, email, title, body || $7 FROM due
             RETURNING id`,
            [tenantId, `period-close:${period.id}`, users, options.today, EMAIL_AGAIN_AFTER_DAYS, PERIOD_CLOSE_KIND,
              reminderEmailFooter(options.appUrl ?? appUrl())]
          );
          results.push({ tenantId, entityId, periodId: period.id, outcome: 'reminded', recipients: users.length, emailed: emailed.rows.length });
        }
      });
    } catch (error) {
      fastify.log.error({ err: error, tenantId, entityId }, 'Period close reminders failed');
      results.push({ tenantId, entityId, outcome: 'failed', error: error instanceof Error ? error.message : String(error) });
    }
  }
  return results;
}
