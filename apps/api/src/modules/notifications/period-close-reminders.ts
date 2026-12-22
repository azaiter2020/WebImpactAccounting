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

export type ReminderLanguage = 'en' | 'ar';

/** What follows the reminder's text in its email. */
export function reminderEmailFooter(baseUrl: string, language: ReminderLanguage = 'en'): string {
  if (language === 'ar') {
    return `

افتح شاشة الفترات المحاسبية: ${baseUrl}/periods

`
      + 'تصلك هذه الرسالة لأنك تستطيع إقفال الفترات في هذه الشركة. تتكرر أسبوعياً ما دام التذكير غير مقروء.';
  }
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

// The Arabic words duplicate the web catalogue's (notif.close.*, state.*), as the other emails do.
const AR_STATES: Record<string, string> = { OPEN: 'مفتوحة', SOFT_CLOSE: 'مقفلة مبدئياً' };
/** "منذ 3 أيام": days in Arabic after منذ (one, the oblique dual, 3-10 plural, 11 and more singular). */
function arabicDaysAgo(n: number): string {
  if (n === 0) return 'اليوم';
  if (n === 1) return 'منذ يوم واحد';
  if (n === 2) return 'منذ يومين';
  return `منذ ${n} ${n <= 10 ? 'أيام' : 'يوماً'}`;
}

/** The reminder's title and body, in English unless Arabic is asked for. */
export function reminderText(input: {
  periodName: string;
  entityName: string;
  endDate: string;
  state: string;
  daysOverdue: number;
  pending: PendingJournals;
  /** Close checklist steps still pending, when known. */
  checklistRemaining?: number;
}, language: ReminderLanguage = 'en'): { title: string; body: string } {
  const { periodName, entityName, endDate, state, daysOverdue, pending, checklistRemaining } = input;
  if (language === 'ar') {
    const parts = [
      pending.draft ? `مسودات: ${pending.draft}` : '',
      pending.submitted ? `بانتظار الاعتماد: ${pending.submitted}` : '',
      pending.approved ? `معتمدة غير مرحّلة: ${pending.approved}` : '',
    ].filter(Boolean);
    const journals = parts.length ? ` قيود لم تُرحَّل بعد، ${parts.join('، ')}.` : ' رُحّلت جميع قيودها.';
    const checklist = checklistRemaining === undefined ? ''
      : checklistRemaining === 0 ? ' اكتملت قائمة الإقفال.'
      : ` خطوات متبقية في قائمة الإقفال: ${checklistRemaining}.`;
    return {
      title: `أقفل ${periodName} لـ ${entityName}`,
      body: `انتهت ${periodName} في ${endDate} (${arabicDaysAgo(daysOverdue)}) وما زالت ${AR_STATES[state] ?? state}.${journals}${checklist}`,
    };
  }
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
          const arabicName: string = period.name || `الفترة ${period.period_number}`;
          const daysOverdue = daysSince(period.end_date, options.today);
          const pending: PendingJournals = { draft: period.draft, submitted: period.submitted, approved: period.approved };
          const checklistRemaining = (await loadChecklist(fastify.pg, period.id))?.remaining ?? 0;
          const facts = { entityName, endDate: period.end_date, state: period.state, daysOverdue, pending, checklistRemaining };
          const { title, body } = reminderText({ periodName, ...facts });
          const arabic = reminderText({ periodName: arabicName, ...facts }, 'ar');
          // periodName stays the stored English; periodNumber lets a screen name an unnamed period in its own words.
          const data = {
            periodId: period.id, periodName, periodNumber: period.period_number, periodNamed: Boolean(period.name), entityName, endDate: period.end_date, state: period.state, daysOverdue, pendingJournals: pending, checklistRemaining,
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
          // Email it to those not emailed yet, or a week ago and still unread, each in the language of their profile.
          const base = options.appUrl ?? appUrl();
          const emailed = await fastify.pg.query(
            `WITH due AS (
               UPDATE notification n SET emailed_at = $4::date
               FROM "user" u
               WHERE n.tenant_id = $1 AND n.dedupe_key = $2 AND n.user_id = ANY($3::uuid[])
                 AND u.id = n.user_id AND u.status = 'ACTIVE'
                 AND (n.emailed_at IS NULL OR (n.read_at IS NULL AND n.emailed_at <= $4::date - make_interval(days => $5)))
               RETURNING n.id, n.user_id, n.title, n.body, u.email, lower(COALESCE(u.profile->>'language', '')) LIKE 'ar%' AS arabic
             )
             INSERT INTO email_message (tenant_id, user_id, notification_id, kind, to_address, subject, body_text)
             SELECT $1, user_id, id, $6, email,
                    CASE WHEN arabic THEN $9 ELSE title END,
                    CASE WHEN arabic THEN $10 || $8 ELSE body || $7 END
             FROM due
             RETURNING id`,
            [tenantId, `period-close:${period.id}`, users, options.today, EMAIL_AGAIN_AFTER_DAYS, PERIOD_CLOSE_KIND,
              reminderEmailFooter(base), reminderEmailFooter(base, 'ar'), arabic.title, arabic.body]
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
