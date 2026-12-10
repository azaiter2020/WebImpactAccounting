/**
 * The approvals inbox: the journals waiting on this user, and running an
 * action over several of them. The API still checks every action itself.
 */
import { can, type Access } from './access';
import type { Locale } from './i18n';
import type { JournalSummary } from './journals';

export type ReviewQueue = {
  /** Submitted by someone else: this user may approve or reject them. */
  toApprove: JournalSummary[];
  /** Approved and not posted: this user may post them. */
  toPost: JournalSummary[];
  /** Submitted journals this user prepared, submitted or edited: someone else must approve them. */
  mine: JournalSummary[];
};

/** Whether the user prepared, submitted or last edited the journal (then they can't approve it). */
export function isOwnWork(journal: JournalSummary, userId: string | null): boolean {
  return userId !== null && [journal.createdBy, journal.submittedBy, journal.lastEditedBy].includes(userId);
}

/**
 * Sorts the submitted and approved journals into what waits on this user,
 * oldest first (by when submitted, else by date). Without the permission for
 * an action, its list is empty.
 */
export function reviewQueue(submitted: JournalSummary[], approved: JournalSummary[], access: Access | null, userId: string | null): ReviewQueue {
  const oldestFirst = (a: JournalSummary, b: JournalSummary) =>
    (a.submittedAt ?? a.accountingDate).localeCompare(b.submittedAt ?? b.accountingDate) || a.journalNumber.localeCompare(b.journalNumber);
  const pending = submitted.filter((j) => j.status === 'SUBMITTED');
  return {
    toApprove: can(access, 'approveJournal') ? pending.filter((j) => !isOwnWork(j, userId)).sort(oldestFirst) : [],
    toPost: can(access, 'postJournal') ? approved.filter((j) => j.status === 'APPROVED').sort(oldestFirst) : [],
    mine: pending.filter((j) => isOwnWork(j, userId)).sort(oldestFirst),
  };
}

type Unit = 'minute' | 'hour' | 'day';
// Arabic counts: one, two, 3–10 (plural), 11 and more (singular).
const AR_UNITS: Record<Unit, [string, string, string, string]> = {
  minute: ['دقيقة واحدة', 'دقيقتان', 'دقائق', 'دقيقة'],
  hour: ['ساعة واحدة', 'ساعتان', 'ساعات', 'ساعة'],
  day: ['يوم واحد', 'يومان', 'أيام', 'يوماً'],
};
function count(n: number, unit: Unit, locale: Locale): string {
  if (locale === 'en') return `${n} ${unit}${n === 1 ? '' : 's'}`;
  const [one, two, few, many] = AR_UNITS[unit];
  if (n === 1) return one;
  if (n === 2) return two;
  return `${n} ${n <= 10 ? few : many}`;
}

/** How long it has waited: "just now", "25 minutes", "3 hours", "2 days" (or in Arabic). */
export function waitingFor(since: string | null | undefined, now: number, locale: Locale = 'en'): string {
  if (!since) return '—';
  const minutes = Math.floor((now - Date.parse(since)) / 60_000);
  if (Number.isNaN(minutes) || minutes < 1) return locale === 'ar' ? 'الآن' : 'just now';
  if (minutes < 60) return count(minutes, 'minute', locale);
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return count(hours, 'hour', locale);
  return count(Math.floor(hours / 24), 'day', locale);
}

export type BatchResult = { id: string; journalNumber: string; ok: boolean; error?: string };

/** Runs `step` on each journal in turn (not at once: each changes its journal's version), collecting what happened. */
export async function runBatch(journals: JournalSummary[], step: (journal: JournalSummary) => Promise<unknown>): Promise<BatchResult[]> {
  const results: BatchResult[] = [];
  for (const journal of journals) {
    try {
      await step(journal);
      results.push({ id: journal.id, journalNumber: journal.journalNumber, ok: true });
    } catch (e) {
      results.push({ id: journal.id, journalNumber: journal.journalNumber, ok: false, error: e instanceof Error ? e.message : 'Failed' });
    }
  }
  return results;
}

/** "3 journals approved." / "2 journals posted; 1 could not be: JE-000014 (…)." */
export function batchSummary(results: BatchResult[], done: string): string {
  const ok = results.filter((r) => r.ok).length;
  const failed = results.filter((r) => !r.ok);
  const head = ok > 0 ? `${ok} journal${ok === 1 ? '' : 's'} ${done}` : `No journal ${done}`;
  if (failed.length === 0) return `${head}.`;
  return `${head}; ${failed.length} could not be: ${failed.map((f) => `${f.journalNumber} (${f.error})`).join('; ')}.`;
}
