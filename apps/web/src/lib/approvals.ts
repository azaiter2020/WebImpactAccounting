/**
 * The approvals inbox: the journals waiting on this user, and running an
 * action over several of them. The API still checks every action itself.
 */
import { can, type Access } from './access';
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

/** How long it has waited: "just now", "25 minutes", "3 hours", "2 days". */
export function waitingFor(since: string | null | undefined, now: number): string {
  if (!since) return '—';
  const minutes = Math.floor((now - Date.parse(since)) / 60_000);
  if (Number.isNaN(minutes) || minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes} minute${minutes === 1 ? '' : 's'}`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} hour${hours === 1 ? '' : 's'}`;
  const days = Math.floor(hours / 24);
  return `${days} day${days === 1 ? '' : 's'}`;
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
