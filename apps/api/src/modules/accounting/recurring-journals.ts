/**
 * Recurring journals (migration 20261220190000): a manual journal kept as a template with a
 * schedule. On each date due, a DRAFT manual journal is made from it, prepared by the
 * template's owner, and goes through submit / approve / post like any other: someone else
 * approves it. It passes the checks of a journal typed in (journal-drafts.ts); when it cannot
 * be made, the template is paused with the reason and its owner is told.
 */
import { createHash } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { createManualJournal, type JournalDraft, type Pg } from './journal-drafts.js';
import { notify, usersWithPermission, withdraw } from '../notifications/notify.js';
import { refusal, type Refusal } from '../../utils/refusal.js';

export const FREQUENCIES = ['MONTHLY', 'QUARTERLY', 'YEARLY'] as const;
export type Frequency = (typeof FREQUENCIES)[number];
const MONTHS: Record<Frequency, number> = { MONTHLY: 1, QUARTERLY: 3, YEARLY: 12 };

/** The journal a template makes, less its dates (the occurrence's) and idempotency key. */
export type JournalTemplate = Omit<JournalDraft, 'accountingDate' | 'documentDate' | 'attachmentIds' | 'reverseOn'>;

/** The permission whoever prepares the journals must hold. */
export const PREPARE_PERMISSION = 'accounting.journal.create';
/** Catching up after a pause in the worker: at most this many journals per template per run. */
export const CATCH_UP_LIMIT = 12;

const iso = (y: number, m0: number, d: number) => {
  const date = new Date(Date.UTC(y, m0, d));
  return date.toISOString().slice(0, 10);
};
const lastDay = (y: number, m0: number) => new Date(Date.UTC(y, m0 + 1, 0)).getUTCDate();

/** The day of a month a schedule falls on: `day`, or the month's last day if it is shorter. */
export function onDay(year: number, month0: number, day: number): string {
  const y = year + Math.floor(month0 / 12);
  const m = ((month0 % 12) + 12) % 12;
  return iso(y, m, Math.min(day, lastDay(y, m)));
}

/** The first date on the schedule's day on or after `start` (YYYY-MM-DD). */
export function firstOccurrence(start: string, day: number): string {
  const [y, m] = start.split('-').map(Number) as [number, number];
  const same = onDay(y, m - 1, day);
  return same >= start ? same : onDay(y, m, day);
}

/** The date after `previous`: one, three or twelve months on, on the schedule's day. */
export function nextOccurrence(previous: string, frequency: Frequency, day: number): string {
  const [y, m] = previous.split('-').map(Number) as [number, number];
  return onDay(y, m - 1 + MONTHS[frequency], day);
}

/** The next `count` dates from `from` (included), stopping after `end` if there is one. */
export function upcoming(from: string | null, frequency: Frequency, day: number, end: string | null, count: number): string[] {
  const dates: string[] = [];
  let date = from;
  while (date && dates.length < count && (!end || date <= end)) {
    dates.push(date);
    date = nextOccurrence(date, frequency, day);
  }
  return dates;
}

/** The same key for the same template and date, so a journal is never made twice for one date. */
export function occurrenceKey(templateId: string, date: string, kind = 'recurring-journal'): string {
  const hex = createHash('sha256').update(`${kind}:${templateId}:${date}`).digest('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-5${hex.slice(13, 16)}-${(8 | (parseInt(hex[16]!, 16) & 3)).toString(16)}${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

export type RecurringRow = {
  id: string; tenant_id: string; legal_entity_id: string; code: string; name: string;
  frequency: Frequency; day_of_month: number; start_date: string; end_date: string | null; next_date: string | null;
  template: JournalTemplate; status: 'ACTIVE' | 'PAUSED' | 'ENDED'; last_error: Refusal | null;
  owner_id: string; version: number;
};

export type OccurrenceOutcome =
  | { outcome: 'created'; date: string; journalId: string; journalNumber: string }
  | { outcome: 'failed'; date: string; error: Refusal };

/**
 * Makes the journal for the template's next date, prepared by `userId`, then moves the
 * template on (ENDED after its last date). A journal that cannot be made pauses the template
 * with the reason. `pg` is scoped to the template's tenant and company.
 */
export async function makeNextJournal(pg: Pg, t: RecurringRow, userId: string, options: { pauseOnFailure?: boolean } = {}): Promise<OccurrenceOutcome | null> {
  const date = t.next_date;
  if (!date) return null;
  const draft: JournalDraft = { ...t.template, accountingDate: date, documentDate: date };
  const made = await createManualJournal(pg, {
    tenantId: t.tenant_id, entityId: t.legal_entity_id, userId, draft, idempotencyKey: occurrenceKey(t.id, date),
    documentReference: { type: 'RECURRING_JOURNAL', recurringJournalId: t.id, code: t.code, occurrence: date },
  });
  if ('error' in made) {
    const error = { error: made.error, ...(made.code ? { code: made.code } : {}), ...(made.details ? { details: made.details } : {}) };
    // Asked for by someone now: they see why; the template is left as it is.
    if (options.pauseOnFailure === false) return { outcome: 'failed', date, error };
    await pg.transaction(async (client) => {
      await client.query(
        `INSERT INTO recurring_journal_occurrence (tenant_id, recurring_journal_id, occurrence_date, outcome, error, made_by)
         VALUES ($1, $2, $3, 'FAILED', $4, $5)`,
        [t.tenant_id, t.id, date, JSON.stringify(error), userId]
      );
      await client.query(
        `UPDATE recurring_journal SET status = 'PAUSED', last_error = $2, updated_at = now(), version = version + 1
         WHERE id = $1 AND status = 'ACTIVE'`,
        [t.id, JSON.stringify(error)]
      );
    });
    return { outcome: 'failed', date, error };
  }
  const following = nextOccurrence(date, t.frequency, t.day_of_month);
  const ended = t.end_date !== null && following > t.end_date;
  await pg.transaction(async (client) => {
    await client.query(
      `INSERT INTO recurring_journal_occurrence (tenant_id, recurring_journal_id, occurrence_date, journal_id, outcome, made_by)
       VALUES ($1, $2, $3, $4, 'CREATED', $5)
       ON CONFLICT (recurring_journal_id, occurrence_date) WHERE outcome = 'CREATED' DO NOTHING`,
      [t.tenant_id, t.id, date, made.id, userId]
    );
    // Moved on only from this date: a second worker that made the same journal finds it done.
    await client.query(
      `UPDATE recurring_journal
         SET next_date = $3, status = CASE WHEN $4 THEN 'ENDED' ELSE status END, last_error = NULL,
             updated_at = now(), version = version + 1
       WHERE id = $1 AND next_date = $2`,
      [t.id, date, ended ? null : following, ended]
    );
  });
  return { outcome: 'created', date, journalId: made.id, journalNumber: made.journal_number };
}

/** Tells the owner a template was paused, with why (and takes it back once resumed). */
export async function tellPaused(pg: Pg, t: RecurringRow, error: Refusal): Promise<void> {
  await notify(pg, {
    tenantId: t.tenant_id, entityId: t.legal_entity_id, userIds: [t.owner_id], kind: 'recurring_journal_paused',
    title: `Recurring journal ${t.code} is paused`,
    body: `No journal could be made for ${t.next_date}: ${error.error}`,
    // The facts the reader's screen words the notice from: the template's code, the date, and the refusal (its own code and details).
    data: { recurringJournalId: t.id, code: t.code, date: t.next_date, error: error.error, ...(error.code ? { errorCode: error.code } : {}), ...(error.details ? { errorDetails: error.details } : {}) },
    dedupeKey: `recurring-journal-paused:${t.id}`,
  });
}

export const withdrawPaused = (pg: Pg, templateId: string) => withdraw(pg, `recurring-journal-paused:${templateId}`);

export type DueOutcome = { recurringJournalId: string; tenantId: string; made: number; paused?: string };

/**
 * Makes every journal due by `today` (worker, each day): for each active template of an active
 * tenant and company, the dates up to today in turn (at most CATCH_UP_LIMIT a run), as its
 * owner, while the owner may still prepare journals; otherwise it is paused.
 */
export async function runDueRecurringJournals(fastify: FastifyInstance, options: { today: string; tenantId?: string }): Promise<DueOutcome[]> {
  const due = (await fastify.pg.system.query(
    `SELECT r.id, r.tenant_id, r.legal_entity_id, r.owner_id
     FROM recurring_journal r
     JOIN tenant t ON t.id = r.tenant_id AND t.status = 'ACTIVE'
     JOIN legal_entity e ON e.id = r.legal_entity_id AND e.status = 'ACTIVE'
     WHERE r.status = 'ACTIVE' AND r.next_date <= $1::date AND ($2::uuid IS NULL OR r.tenant_id = $2::uuid)
     ORDER BY r.next_date, r.id
     LIMIT 500`,
    [options.today, options.tenantId ?? null]
  )).rows as Array<{ id: string; tenant_id: string; legal_entity_id: string; owner_id: string }>;

  const results: DueOutcome[] = [];
  for (const d of due) {
    const result: DueOutcome = { recurringJournalId: d.id, tenantId: d.tenant_id, made: 0 };
    try {
      const mayPrepare = (await usersWithPermission(fastify, d.tenant_id, [PREPARE_PERMISSION])).includes(d.owner_id);
      await fastify.pg.asTenant(
        { tenantId: d.tenant_id, entityId: d.legal_entity_id, userId: d.owner_id, correlationId: `recurring-journal:${d.id}:${options.today}` },
        async () => {
          const pg = fastify.pg as unknown as Pg;
          const read = async () => (await pg.query('SELECT * FROM recurring_journal WHERE id = $1', [d.id])).rows[0] as RecurringRow;
          let t = normalise(await read());
          if (!mayPrepare) {
            const error = refusal('recurring_owner_cannot_prepare', 'Its owner may no longer prepare journals: someone who may has to resume it');
            await pg.query(
              `UPDATE recurring_journal SET status = 'PAUSED', last_error = $2, updated_at = now(), version = version + 1 WHERE id = $1 AND status = 'ACTIVE'`,
              [t.id, JSON.stringify(error)]
            );
            await tellPaused(pg, t, error);
            result.paused = error.code ?? "recurring_owner_cannot_prepare";
            return;
          }
          while (t.status === 'ACTIVE' && t.next_date && t.next_date <= options.today && result.made < CATCH_UP_LIMIT) {
            const outcome = await makeNextJournal(pg, t, t.owner_id);
            if (!outcome) break;
            if (outcome.outcome === 'failed') {
              await tellPaused(pg, t, outcome.error);
              result.paused = outcome.error.code ?? 'failed';
              break;
            }
            result.made += 1;
            t = normalise(await read());
          }
        }
      );
    } catch (err) {
      fastify.log.error({ err, recurringJournalId: d.id }, 'Recurring journal failed');
      result.paused = 'unexpected';
    }
    results.push(result);
  }
  return results;
}

/** Dates from the database as YYYY-MM-DD text. */
export function normalise(row: RecurringRow): RecurringRow {
  const day = (v: unknown) => (v === null || v === undefined ? null : v instanceof Date ? v.toISOString().slice(0, 10) : String(v).slice(0, 10));
  return { ...row, start_date: day(row.start_date)!, end_date: day(row.end_date), next_date: day(row.next_date) };
}
