/**
 * The approvals inbox: the journals waiting on this user, and running an
 * action over several of them. The API still checks every action itself.
 */
import { can, type Access } from './access';
import type { Locale, Translate } from './i18n';
import type { JournalSummary } from './journals';
import { readApiError } from './api-error';
import type { PeriodState } from './periods';

const PERIOD_STATES: readonly PeriodState[] = ['FUTURE', 'OPEN', 'SOFT_CLOSE', 'CLOSED', 'LOCKED'];

export type ReviewQueue = {
  /** Submitted by someone else: this user may approve or reject them. */
  toApprove: JournalSummary[];
  /** Approved and not posted: this user may post them. */
  toPost: JournalSummary[];
  /** Submitted journals this user prepared, submitted or edited: someone else must approve them. */
  mine: JournalSummary[];
};

/** Whether the user prepared, submitted or edited the journal (then they can't approve it). */
export function isOwnWork(journal: JournalSummary, userId: string | null): boolean {
  return userId !== null && [journal.createdBy, journal.submittedBy, journal.lastEditedBy, ...(journal.editedByIds ?? [])].includes(userId);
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
/** "5 minutes" / "5 دقائق": a count of minutes, hours or days in the reader's language. */
export function unitCount(n: number, unit: Unit, locale: Locale): string {
  return count(n, unit, locale);
}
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

/**
 * Runs `step` on each journal in turn (not at once: each changes its journal's version), collecting what happened.
 * `describe` says why one failed (the screen passes errorText, in the user's language).
 */
export async function runBatch(
  journals: JournalSummary[],
  step: (journal: JournalSummary) => Promise<unknown>,
  describe: (e: unknown) => string = (e) => (e instanceof Error ? e.message : 'Failed'),
): Promise<BatchResult[]> {
  const results: BatchResult[] = [];
  for (const journal of journals) {
    try {
      await step(journal);
      results.push({ id: journal.id, journalNumber: journal.journalNumber, ok: true });
    } catch (e) {
      results.push({ id: journal.id, journalNumber: journal.journalNumber, ok: false, error: describe(e) });
    }
  }
  return results;
}

export type BatchAction = 'approved' | 'approvedPosted' | 'posted' | 'rejected';

/** "3 journals approved." / "2 journals posted; 1 could not be: JE-000014 (…).", in the user's language. */
export function batchSummary(results: BatchResult[], action: BatchAction, t: Translate): string {
  const ok = results.filter((r) => r.ok).length;
  const failed = results.filter((r) => !r.ok);
  const done = t(`apr.done.${action}`);
  const head = ok === 0 ? t('apr.sum.none', { done }) : ok === 1 ? t('apr.sum.one', { done }) : t('apr.sum.many', { count: ok, done });
  if (failed.length === 0) return t('apr.sum.end', { head });
  return t('apr.sum.failed', { head, count: failed.length, list: failed.map((f) => `${f.journalNumber} (${f.error})`).join('; ') });
}

// ---------- Other work waiting: budgets, payroll runs, supplier payment runs, purchase requisitions, prepayment schedules, expense claims ----------

/** The permission that approves each kind, or the permissions of which any one does (GET …/approvals/waiting answers those the user holds). */
export const OTHER_APPROVALS = { budget: 'budget.approve', payroll_run: 'payroll.run.approve', payment_run: 'ap.payment.release', purchase_requisition: 'purchase.requisition.approve', amortization_schedule: 'accounting.amortization.approve', expense_claim: 'ap.claim.approve', employee_advance: 'ap.claim.approve', stock_count: 'inventory.count.post', asset_verification: 'assets.verification.complete', employee_leave: 'payroll.leave.approve', project_time: 'projects.time.approve', ar_invoice: 'ar.invoice.approve', ap_invoice: 'ap.invoice.approve', ar_credit_note: 'ar.invoice.approve', ap_credit_note: 'ap.invoice.approve', opening_balance: 'accounting.journal.approve',
  // A period reopen request: approved in a capacity (controller, finance director, CFO, external auditor), each its own permission.
  period_reopen: ['organization.period.reopen_approve_controller', 'organization.period.reopen_approve_finance_director', 'organization.period.reopen_approve_cfo', 'organization.period.reopen_approve_external_auditor'] } as const;
export type OtherApprovalKind = keyof typeof OTHER_APPROVALS;

/** One piece of work the user may approve and did not prepare; amount null for a budget. */
export type WaitingItem = {
  kind: OtherApprovalKind; id: string; reference: string; detail: string | null; date: string; amount: string | null; currency: string | null;
  preparedBy: { id: string; name: string }; since: string;
  /** A credit note: the invoice it credits, whose screen posts it. A period reopen request: its period. */
  parentId?: string | null;
  /** Files attached where a supporting document is expected (claims, supplier invoices); null otherwise. */
  files?: number | null;
};

/** Whether the user approves any kind of work besides journals. */
export const approvesOtherWork = (access: Access | null): boolean =>
  !!access && Object.values(OTHER_APPROVALS).flat().some((p) => access.permissions.includes(p));

export async function loadWaitingApprovals(token: string | null, entityId: string, fetcher: typeof fetch = fetch): Promise<{ kinds: OtherApprovalKind[]; items: WaitingItem[] }> {
  const response = await fetcher(`/api/v1/entities/${encodeURIComponent(entityId)}/approvals/waiting`, {
    headers: token ? { Authorization: `Bearer ${token}` } : {}, cache: 'no-store',
  });
  if (!response.ok) throw await readApiError(response, 'Unable to load the work waiting for approval');
  return response.json();
}

/** The reference shown in the inbox: a budget with its version, a reopen request with the move it asks for. */
export function waitingReference(item: Pick<WaitingItem, 'kind' | 'reference' | 'detail'>, t: Translate): string {
  if (item.kind === 'budget' && item.detail) return t('approvals.budgetRef', { name: item.reference, version: item.detail });
  const [from, to] = item.kind === 'period_reopen' ? (item.detail ?? '').split(' > ') : [];
  const isState = (s: string | undefined): s is PeriodState => !!s && (PERIOD_STATES as readonly string[]).includes(s);
  if (isState(from) && isState(to)) return t('approvals.reopenRef', { name: item.reference, from: t(`state.${from}`), to: t(`state.${to}`) });
  return item.reference;
}

/** Where the item is approved. */
export function waitingHref(item: Pick<WaitingItem, 'kind' | 'id'> & { date?: string; parentId?: string | null }): string {
  const id = encodeURIComponent(item.id);
  if (item.kind === 'budget') return `/phase4?section=budgets&budget=${id}`;
  if (item.kind === 'payroll_run') return `/phase4?section=payroll&run=${id}`;
  if (item.kind === 'purchase_requisition') return `/ap/requisitions?id=${id}`;
  if (item.kind === 'amortization_schedule') return `/journals/prepayments?id=${id}`;
  if (item.kind === 'opening_balance') return `/journals/opening-balances?id=${id}`;
  if (item.kind === 'expense_claim') return `/ap/expense-claims?id=${id}`;
  if (item.kind === 'employee_advance') return `/ap/employee-advances?id=${id}`;
  if (item.kind === 'stock_count') return `/inventory?count=${id}`;
  if (item.kind === 'asset_verification') return `/phase4?section=assets&count=${id}`;
  if (item.kind === 'employee_leave') return `/phase4?section=payroll&leave=${id}`;
  // Invoices open on their screen; a credit note opens the invoice it credits, where it is posted.
  if (item.kind === 'ar_invoice' || item.kind === 'ap_invoice') return `/${item.kind.slice(0, 2)}/invoices?id=${id}`;
  if (item.kind === 'ar_credit_note' || item.kind === 'ap_credit_note') return `/${item.kind.slice(0, 2)}/invoices${item.parentId ? `?id=${encodeURIComponent(item.parentId)}` : ''}`;
  // A period reopen request opens on the periods screen, at its period (which opens the request).
  if (item.kind === 'period_reopen') return item.parentId ? `/periods#period-${encodeURIComponent(item.parentId)}` : '/periods';
  // Project hours: the project, from the earliest day waiting.
  if (item.kind === 'project_time') return `/phase4?section=projects&time=${id}${item.date ? `&from=${encodeURIComponent(item.date)}` : ''}`;
  return `/ap/payment-runs?id=${id}`;
}
