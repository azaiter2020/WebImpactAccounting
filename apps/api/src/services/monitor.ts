/**
 * What the monitor (src/monitor.ts) decides: when a check that fails has failed long enough to tell
 * someone, when it is over, and what the email says. No clock, network or email here.
 */

export interface CheckResult {
  /** Shown in the email, e.g. "API". */
  name: string;
  /** Null when it is fine, else what is wrong in a few words. */
  problem: string | null;
}

export interface CheckState {
  failures: number;
  since: number;
  /** When someone was last told; null while they have not been. */
  toldAt: number | null;
}

export type MonitorState = Map<string, CheckState>;

export interface Alert {
  subject: string;
  text: string;
  /** The state once this alert is sent. Not sent: keep the old one, and it is tried again next round. */
  sent: () => void;
}

/** One failed check can be a restart or an update; this many in a row (a minute apart) is a stop. */
export const FAILURES_BEFORE_ALERT = 3;
const REMIND_AFTER_MS = 24 * 60 * 60_000;

const at = (ms: number) => `${new Date(ms).toISOString().slice(0, 16).replace('T', ' ')} UTC`;

/** Records a round of checks and returns the one email it calls for, or null. */
export function assess(state: MonitorState, results: CheckResult[], now: number, site: string): Alert | null {
  const down: string[] = [];
  const over: string[] = [];
  const afterwards: Array<() => void> = [];
  let isNew = false;

  for (const { name, problem } of results) {
    const known = state.get(name);
    if (problem === null) {
      if (!known) continue;
      if (known.toldAt === null) { state.delete(name); continue; }
      over.push(`${name}: working again (it stopped at ${at(known.since)})`);
      afterwards.push(() => { state.delete(name); });
      continue;
    }
    const current: CheckState = known ?? { failures: 0, since: now, toldAt: null };
    current.failures += 1;
    state.set(name, current);
    if (current.failures < FAILURES_BEFORE_ALERT) continue;
    down.push(`${name}: ${problem} (since ${at(current.since)})`);
    if (current.toldAt === null || now - current.toldAt >= REMIND_AFTER_MS) isNew = true;
    afterwards.push(() => { current.toldAt = now; });
  }

  if (!isNew && over.length === 0) return null;
  const names = (lines: string[]) => lines.map((line) => line.slice(0, line.indexOf(':'))).join(', ');
  return {
    subject: down.length > 0 ? `Impact Accounting System: problem with ${names(down)}` : `Impact Accounting System: working again: ${names(over)}`,
    text: [
      `Server: ${site}`,
      ...(down.length > 0 ? ['', 'Not working:', ...down.map((line) => `- ${line}`)] : []),
      ...(over.length > 0 ? ['', 'Over:', ...over.map((line) => `- ${line}`)] : []),
      ...(down.length > 0 ? ['', 'On the server, "docker compose -f docker/docker-compose.yml ps" shows what is running, and "logs <name>" why it stopped. docs/SERVER_SETUP.md has more.'] : []),
    ].join('\n'),
    sent: () => { for (const step of afterwards) step(); },
  };
}

/** Is a check past its alert threshold? The outside heartbeat stops while one is. */
export const anythingDown = (state: MonitorState) => [...state.values()].some((s) => s.failures >= FAILURES_BEFORE_ALERT);

/** A daily backup, plus two hours for it to run. */
const BACKUP_MAX_AGE_S = 26 * 60 * 60;
/** The first backup of a new server may take a while. */
const FIRST_BACKUP_GRACE_S = 60 * 60;

/** What is wrong with the backups, from the time (Unix seconds) of the last good one. */
export function backupProblem(lastSuccess: string | null, nowMs: number, startedMs: number): string | null {
  const last = Number(lastSuccess?.trim());
  const now = nowMs / 1000;
  if (!lastSuccess?.trim() || !Number.isFinite(last)) return now - startedMs / 1000 > FIRST_BACKUP_GRACE_S ? 'no backup has been made yet' : null;
  return now - last > BACKUP_MAX_AGE_S ? `the last good backup is from ${at(last * 1000)}` : null;
}

const LEAST_FREE_PERCENT = 10;

export function diskProblem(freeBlocks: number, blocks: number): string | null {
  const free = blocks > 0 ? Math.floor((freeBlocks / blocks) * 100) : 100;
  return free < LEAST_FREE_PERCENT ? `only ${free}% of the disk is free` : null;
}
