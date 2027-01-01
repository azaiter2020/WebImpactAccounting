import { CronExpressionParser } from 'cron-parser';
import type { FastifyInstance } from 'fastify';
import { usersWithPermission } from '../notifications/notify.js';
import { Buffer } from 'node:buffer';
import { appUrl, type EmailAttachment } from '../../services/email.js';
import { statementCsv, statementCsvName } from './statement-csv.js';
import { kpiCsv } from './kpis.js';
import { failureReason, type ReportLanguage } from './report-words.js';
import { reportRunProblem, type DefinitionSnapshot } from './management-report-run.js';
import { refusal, type Refusal as RefusalBody } from '../../utils/refusal.js';

/**
 * Report schedules (migration 20261215180000): each minute the worker queues a
 * run of every schedule that is due, as the person who set it up, through the
 * same path as a run asked for by hand (management-report-run.ts). A schedule
 * runs at most once an hour. Missed times (the worker was down) are not made
 * up: the schedule runs once and moves to its next time after now.
 *
 * A run with no dates in its parameters reports as of the day it runs, which
 * is what a recurring report usually wants.
 */

/** The shortest time allowed between two runs of a schedule. */
export const MIN_INTERVAL_MS = 60 * 60 * 1000;
/** How many coming runs are checked against that. */
const LOOK_AHEAD = 60;
const RUN_PERMISSION = 'report.run.create';
/** Recipients must be members who may read reports (the permission GET /reports/runs needs). */
export const READ_PERMISSION = 'accounting.report.view';
/** One of STANDALONE_EMAIL_KINDS (services/email.ts): it has no in-app notification. */
export const SCHEDULED_RUN_EMAIL = 'report_schedule_run';

/** Recipient addresses, trimmed, lower case, each once. */
export const normalRecipients = (emails: string[]) => [...new Set(emails.map((e) => e.trim().toLowerCase()))];

/**
 * Of these addresses, the members of the company who may read reports now, by
 * address. Reports go only to them: a schedule can't send the company's figures
 * (or news of them) to anyone outside it.
 */
export async function reportReaders(fastify: FastifyInstance, tenantId: string, emails: string[]): Promise<Map<string, string>> {
  const wanted = normalRecipients(emails);
  if (wanted.length === 0) return new Map();
  const readers = await usersWithPermission(fastify, tenantId, [READ_PERMISSION]);
  const found = await fastify.pg.system.query(
    'SELECT id, lower(email) AS email FROM "user" WHERE id = ANY($1::uuid[]) AND lower(email) = ANY($2::text[])',
    [readers, wanted]
  );
  return new Map(found.rows.map((r: { id: string; email: string }) => [r.email, r.id]));
}

/** Why these recipients can't be on a schedule, or null. */
export async function recipientProblem(fastify: FastifyInstance, tenantId: string, emails: string[]): Promise<RefusalBody | null> {
  const readers = await reportReaders(fastify, tenantId, emails);
  const outside = normalRecipients(emails).filter((e) => !readers.has(e));
  if (outside.length === 0) return null;
  return refusal('schedule_recipients_not_readers', `Reports are emailed only to members of this company who may read reports: ${outside.join(', ')} ${outside.length === 1 ? 'is' : 'are'} not`, { emails: outside.join(', ') });
}

/** What a scheduled run's email says. */
export type ScheduledRunFacts = {
  ok: boolean; schedule: string; report: string; at: string; error: string | null; link: string;
  /** The CSV file's name, 'too_large' when it was left in the app, or null when none was asked for. */
  attachment: string | 'too_large' | null;
};

/** A scheduled run's email in English or Arabic (the recipient's profile language). */
export function scheduledRunEmail(facts: ScheduledRunFacts, language: 'en' | 'ar' = 'en'): { subject: string; body: string } {
  const { ok, schedule, report, at, error, link, attachment } = facts;
  if (language === 'ar') {
    return {
      subject: ok ? `التقرير جاهز: ${report}` : `تعذّر تشغيل التقرير: ${report}`,
      body: [
        ok
          ? `شُغّل التقرير المجدول «${schedule}» (${report}) في ${at} بالتوقيت العالمي.`
          : `تعذّر تشغيل التقرير المجدول «${schedule}» (${report}) في ${at} بالتوقيت العالمي: ${error ?? 'لم يُسجَّل سبب'}.`,
        '',
        ok ? `افتحه في Impact Accounting System: ${link}` : 'راجع الجدولة وتقريرها في Impact Accounting System.',
        ...(attachment === null ? [] : attachment === 'too_large'
          ? ['', 'الأرقام أكبر من أن تُرفق: افتح التشغيل في Impact Accounting System.']
          : ['', `الأرقام مرفقة في ملف CSV (${attachment}).`]),
        '',
        'تصلك هذه الرسالة لأنك ضمن قائمة مستلمي الجدولة.',
      ].join('\n'),
    };
  }
  return {
    subject: ok ? `Report ready: ${report}` : `Report failed: ${report}`,
    body: [
      ok
        ? `The scheduled report "${schedule}" (${report}) ran at ${at} UTC.`
        : `The scheduled report "${schedule}" (${report}) could not run at ${at} UTC: ${error ?? 'no reason was recorded'}.`,
      '',
      ok ? `Open it in Impact Accounting System: ${link}` : 'Check the schedule and its report in Impact Accounting System.',
      ...(attachment === null ? [] : attachment === 'too_large'
        ? ['', 'The figures are too large to attach: open the run in Impact Accounting System.']
        : ['', `The figures are attached as a CSV file (${attachment}).`]),
      '',
      'You get this email because you are on the schedule\'s recipient list.',
    ].join('\n'),
  };
}

/**
 * Emails a finished scheduled run to its schedule's recipients (those still
 * allowed to read reports): that it is ready, with a link to the saved runs, or
 * why it failed. The figures stay in the app unless the schedule asks for them as
 * a CSV file (attach_csv), built from the run's saved statement (or, for key
 * ratios, from the run's own output). Once per run: returns how many
 * emails were queued (0 for a run not from a schedule, or one already emailed).
 */
export async function emailScheduledRun(fastify: FastifyInstance, runId: string, tenantId: string, link = appUrl()): Promise<number> {
  // Claiming the run and queuing its emails commit together: a second caller waits
  // for the first, and a failure in between does not leave the run marked emailed with no email.
  return fastify.pg.system.transaction(async (client) => {
    const claimed = await client.query(
      `UPDATE report_run r SET emailed_at = NOW()
       FROM report_schedule s
       WHERE r.id = $1 AND r.tenant_id = $2 AND s.id = r.schedule_id AND r.emailed_at IS NULL
         AND r.status IN ('COMPLETED', 'FAILED') AND jsonb_array_length(s.recipients) > 0
       RETURNING r.status, r.error_message, r.error_code, r.error_details, r.completed_at, r.definition_snapshot->>'name' AS report, s.name AS schedule, s.recipients,
                 s.attach_csv, r.statement_run_id, r.definition_snapshot->>'reportType' AS report_type`,
      [runId, tenantId]
    );
    const run = claimed.rows[0] as {
      status: string; error_message: string | null; error_code: string | null; error_details: Record<string, unknown> | null; completed_at: Date | null; report: string | null; schedule: string; recipients: string[];
      attach_csv: boolean; statement_run_id: string | null; report_type: string | null;
    } | undefined;
    if (!run) return 0;
    const readers = await reportReaders(fastify, tenantId, run.recipients);
    if (readers.size === 0) return 0;
    const report = run.report ?? run.schedule;
    const at = (run.completed_at ? new Date(run.completed_at) : new Date()).toISOString().slice(0, 16).replace('T', ' ');
    const ok = run.status === 'COMPLETED';
    const isKpi = run.report_type === 'KPI';
    // The figures and the reason, each in English and in Arabic: every recipient gets their own language's.
    const attach = async (language: ReportLanguage) => !ok || !run.attach_csv ? null
      : isKpi ? await kpiAttachment(fastify, runId, tenantId, report, language)
      : run.statement_run_id ? await statementAttachment(fastify, run.statement_run_id, tenantId, report, language)
      : null;
    const attachments = { en: await attach('en'), ar: await attach('ar') };
    const factsIn = (language: ReportLanguage): ScheduledRunFacts => {
      const attachment = attachments[language];
      return {
        ok, schedule: run.schedule, report, at, error: failureReason(language, run.error_message, run.error_code, run.error_details),
        link: `${link.replace(/\/+$/, '')}${isKpi ? '/reports/kpis' : '/reports/custom'}`,
        attachment: attachment === null || attachment === 'too_large' ? attachment : attachment.filename,
      };
    };
    const english = scheduledRunEmail(factsIn('en'));
    const arabic = scheduledRunEmail(factsIn('ar'), 'ar');
    const file = (language: ReportLanguage) => {
      const a = attachments[language];
      return a && a !== 'too_large' ? JSON.stringify([a]) : null;
    };
    // Each recipient in the language of their profile, as the sign-in emails are.
    const queued = await client.query(
      `INSERT INTO email_message (tenant_id, user_id, kind, to_address, subject, body_text, attachments)
       SELECT $1, u.id, $2, u.email,
              CASE WHEN lower(COALESCE(u.profile->>'language', '')) LIKE 'ar%' THEN $7 ELSE $3 END,
              CASE WHEN lower(COALESCE(u.profile->>'language', '')) LIKE 'ar%' THEN $8 ELSE $4 END,
              CASE WHEN lower(COALESCE(u.profile->>'language', '')) LIKE 'ar%' THEN $9::jsonb ELSE $6::jsonb END
       FROM "user" u WHERE u.id = ANY($5::uuid[])
       RETURNING id`,
      [tenantId, SCHEDULED_RUN_EMAIL, english.subject, english.body, [...readers.values()],
        file('en'), arabic.subject, arabic.body, file('ar')]
    );
    return queued.rows.length;
  });
}

/** Largest CSV attached to a scheduled report email; a bigger one is left in the app. */
export const MAX_ATTACHMENT_BYTES = 2_000_000;

/** The run's saved statement as a CSV attachment in the language, 'too_large', or null when the statement is gone. */
async function statementAttachment(
  fastify: FastifyInstance, statementRunId: string, tenantId: string, report: string, language: ReportLanguage
): Promise<EmailAttachment | 'too_large' | null> {
  const found = await fastify.pg.system.query(
    `SELECT sr.output, sr.currency, le.name AS company
       FROM statement_run sr JOIN legal_entity le ON le.id = sr.legal_entity_id
      WHERE sr.id = $1 AND sr.tenant_id = $2`,
    [statementRunId, tenantId]
  );
  const row = found.rows[0] as { output: Record<string, unknown>; currency: string; company: string } | undefined;
  if (!row) return null;
  const csv = statementCsv(row.output, { report, company: row.company, currency: row.currency }, language);
  if (Buffer.byteLength(csv, 'utf8') > MAX_ATTACHMENT_BYTES) return 'too_large';
  return { filename: statementCsvName(report, row.output), contentType: 'text/csv; charset=utf-8', contentBase64: Buffer.from(csv, 'utf8').toString('base64') };
}

/** A KPI run's saved output as a CSV attachment in the language, 'too_large', or null when it kept none. */
async function kpiAttachment(
  fastify: FastifyInstance, runId: string, tenantId: string, report: string, language: ReportLanguage
): Promise<EmailAttachment | 'too_large' | null> {
  const found = await fastify.pg.system.query(
    `SELECT r.output, le.name AS company
       FROM report_run r LEFT JOIN legal_entity le ON le.id = (r.output->>'legalEntityId')::uuid AND le.tenant_id = r.tenant_id
      WHERE r.id = $1 AND r.tenant_id = $2 AND r.output IS NOT NULL`,
    [runId, tenantId]
  );
  const row = found.rows[0] as { output: Record<string, unknown>; company: string | null } | undefined;
  if (!row) return null;
  const csv = kpiCsv(row.output, { report, company: row.company ?? '' }, language);
  if (Buffer.byteLength(csv, 'utf8') > MAX_ATTACHMENT_BYTES) return 'too_large';
  const date = String(row.output['toDate'] ?? '').slice(0, 10);
  return { filename: statementCsvName(report, { toDate: date }), contentType: 'text/csv; charset=utf-8', contentBase64: Buffer.from(csv, 'utf8').toString('base64') };
}

export function validTimeZone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat('en', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

/** The next time the schedule runs after `after`. Throws when the expression never runs. */
export function nextRunAt(cron: string, timezone: string, after: Date): Date {
  return CronExpressionParser.parse(cron, { currentDate: after, tz: timezone }).next().toDate();
}

/** Why the cron expression and time zone can't be a schedule, or null. */
export function scheduleProblem(cron: string, timezone: string, now = new Date()): RefusalBody | null {
  if (!validTimeZone(timezone)) return refusal('schedule_timezone_unknown', `Unknown time zone ${timezone}: use an IANA name such as Asia/Beirut or UTC`, { timezone });
  let times: Date[];
  try {
    const expression = CronExpressionParser.parse(cron, { currentDate: now, tz: timezone });
    times = expression.take(LOOK_AHEAD).map((d) => d.toDate());
  } catch (err) {
    return refusal('schedule_cron_invalid', `Invalid cron expression "${cron}": ${err instanceof Error ? err.message : 'it cannot be read'}`, { cron });
  }
  if (times.length === 0) return refusal('schedule_cron_never', `The cron expression "${cron}" never runs`, { cron });
  for (let i = 1; i < times.length; i++) {
    if (times[i]!.getTime() - times[i - 1]!.getTime() < MIN_INTERVAL_MS) {
      return refusal('schedule_too_often', 'A report schedule runs at most once an hour');
    }
  }
  return null;
}

export type ScheduleOutcome = {
  scheduleId: string;
  tenantId: string;
  outcome: 'queued' | 'failed' | 'stopped' | 'skipped';
  runId?: string;
  reason?: string;
};

type DueSchedule = {
  id: string; tenant_id: string; report_definition_id: string; cron_expression: string; timezone: string;
  parameters: Record<string, unknown>; created_by: string; next_run_at: Date;
};

/** Queues a run of every schedule due at `now` (one tenant's only, when given). */
export async function runDueSchedules(fastify: FastifyInstance, now = new Date(), tenantId?: string): Promise<ScheduleOutcome[]> {
  const due = (await fastify.pg.system.query(
    `SELECT s.id, s.tenant_id, s.report_definition_id, s.cron_expression, s.timezone, s.parameters, s.created_by, s.next_run_at
     FROM report_schedule s JOIN tenant t ON t.id = s.tenant_id
     WHERE s.is_active AND s.next_run_at <= $1 AND t.status = 'ACTIVE' AND ($2::uuid IS NULL OR s.tenant_id = $2::uuid)
     ORDER BY s.next_run_at
     LIMIT 200`,
    [now, tenantId ?? null]
  )).rows as DueSchedule[];

  const results: ScheduleOutcome[] = [];
  for (const schedule of due) {
    try {
      results.push(await runSchedule(fastify, schedule, now));
    } catch (err) {
      fastify.log.error({ err, scheduleId: schedule.id }, 'Report schedule failed');
      results.push({ scheduleId: schedule.id, tenantId: schedule.tenant_id, outcome: 'failed', reason: 'unexpected error' });
    }
  }
  return results;
}

async function runSchedule(fastify: FastifyInstance, s: DueSchedule, now: Date): Promise<ScheduleOutcome> {
  const base = { scheduleId: s.id, tenantId: s.tenant_id };
  // The reason in English, with its code and facts so a screen can word it in the reader's language.
  const stop = async (code: string, reason: string, details?: Record<string, string>): Promise<ScheduleOutcome> => {
    await fastify.pg.system.query(
      `UPDATE report_schedule SET is_active = false, last_error = $2, last_error_code = $3, last_error_details = $4, updated_at = NOW() WHERE id = $1`,
      [s.id, reason, code, details ? JSON.stringify(details) : null]
    );
    fastify.log.warn({ scheduleId: s.id, tenantId: s.tenant_id, reason }, 'Report schedule stopped');
    return { ...base, outcome: 'stopped', reason };
  };

  let next: Date;
  try {
    next = nextRunAt(s.cron_expression, s.timezone, now);
  } catch {
    return stop('schedule_cron_stopped', `Its cron expression "${s.cron_expression}" no longer runs`, { cron: s.cron_expression });
  }
  // Claim this time: a second worker, or a job delivered twice, finds it moved on.
  const claimed = await fastify.pg.system.query(
    `UPDATE report_schedule SET last_run_at = $3, next_run_at = $4, last_error = NULL, last_error_code = NULL, last_error_details = NULL, updated_at = NOW()
     WHERE id = $1 AND is_active AND next_run_at = $2 RETURNING id`,
    [s.id, s.next_run_at, now, next]
  );
  if (claimed.rows.length === 0) return { ...base, outcome: 'skipped' };

  // A schedule runs as the person who set it up, and only while they may run reports.
  if (!(await usersWithPermission(fastify, s.tenant_id, [RUN_PERMISSION])).includes(s.created_by)) {
    return stop('schedule_owner_cannot_run', 'The person who set it up may no longer run reports');
  }
  const found = await fastify.pg.system.query(
    `SELECT id, code, name, report_type, legal_entity_id, parameters_schema, layout, updated_at, is_active
     FROM management_report_definition WHERE id = $1 AND tenant_id = $2`,
    [s.report_definition_id, s.tenant_id]
  );
  const d = found.rows[0] as {
    id: string; code: string; name: string; report_type: string; legal_entity_id: string | null;
    parameters_schema: Record<string, unknown>; layout: Record<string, unknown>; updated_at: Date; is_active: boolean;
  } | undefined;
  if (!d || !d.is_active) return stop('report_definition_inactive', 'Its report definition is no longer active');
  const snapshot: DefinitionSnapshot = {
    id: d.id, code: d.code, name: d.name, reportType: d.report_type, legalEntityId: d.legal_entity_id,
    parametersSchema: d.parameters_schema, layout: d.layout, updatedAt: new Date(d.updated_at).toISOString(),
  };
  const problem = (await reportRunProblem(snapshot, s.parameters, async (id) =>
    (await fastify.pg.system.query(`SELECT 1 FROM legal_entity WHERE id = $1 AND tenant_id = $2 AND status = 'ACTIVE'`, [id, s.tenant_id])).rows.length > 0));

  // Written as that person, like a run they asked for (the audit trail names them).
  const runId = await fastify.pg.asTenant({ tenantId: s.tenant_id, userId: s.created_by, correlationId: `report-schedule:${s.id}` }, async () =>
    (await fastify.pg.query(
      `INSERT INTO report_run (tenant_id, report_definition_id, schedule_id, parameters, definition_snapshot, status, error_message, completed_at, created_by,
                               error_code, error_details)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) RETURNING id`,
      [s.tenant_id, d.id, s.id, JSON.stringify(s.parameters), JSON.stringify(snapshot),
        problem ? 'FAILED' : 'QUEUED', problem?.error ?? null, problem ? now : null, s.created_by,
        problem?.code ?? null, problem?.details ? JSON.stringify(problem.details) : null]
    )).rows[0].id as string);
  if (problem) {
    await emailScheduledRun(fastify, runId, s.tenant_id);
    return { ...base, outcome: 'failed', runId, reason: problem.error };
  }
  if (fastify.queue) await fastify.queue.send('report_run', { reportRunId: runId, tenantId: s.tenant_id });
  return { ...base, outcome: 'queued', runId };
}
