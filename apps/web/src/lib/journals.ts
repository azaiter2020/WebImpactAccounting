/**
 * Journal entries of a legal entity (API: /api/v1/entities/:entityId/journals and /api/v1/journals/:id).
 * A journal goes DRAFT -> SUBMITTED -> APPROVED -> POSTED; a reviewer can send it back
 * (REJECTED), the preparer can withdraw it before posting (CANCELLED), and a posted
 * journal is undone only by a reversal journal.
 */

import { ApiError, readApiError } from './api-error';
import { can, type Access } from './access';
import { MESSAGES, translate, type Locale, type MessageKey } from './i18n';
import { itemLabel, type TagKind, type TagLists } from './structure';
import { RATE_SCALE, amountString, convert, parseAmount, parseRate, rateString } from './amounts';
import { problemIn, type Problem } from './form-problem';

export const JOURNAL_STATUSES = ['DRAFT', 'SUBMITTED', 'APPROVED', 'POSTED', 'REJECTED', 'CANCELLED', 'REVERSED'] as const;
export type JournalStatus = (typeof JOURNAL_STATUSES)[number];

/** The source of journals the screen can edit; the rest are made by other records (invoices, FX, closing…). */
export const MANUAL_SOURCE = 'MANUAL';
/** Year-end closing journals cannot be reversed: the year is closed again instead. */
export const YEAR_END_CLOSE_SOURCE = 'YEAR_END_CLOSE';
/**
 * The journals the API reverses: entered by hand, or FX revaluations. One an invoice,
 * receipt, payment, stock movement, asset, depreciation or payroll run posted is
 * corrected through its document; a reversal is not reversed again.
 */
export const REVERSIBLE_SOURCES: readonly string[] = [MANUAL_SOURCE, 'FX_REVALUATION'];

/** Why a posted journal from this source can't be reversed, or null when it can. */
export function reverseBlockedBy(source: string): 'reversal' | 'yearEnd' | 'document' | null {
  if (REVERSIBLE_SOURCES.includes(source)) return null;
  if (source === 'REVERSAL') return 'reversal';
  return source === YEAR_END_CLOSE_SOURCE ? 'yearEnd' : 'document';
}

export type JournalSummary = {
  id: string;
  journalNumber: string;
  accountingDate: string;
  documentDate: string;
  status: string;
  source: string;
  description: string;
  transactionCurrency: string;
  /** Decimal strings, exact (gap G-14). */
  exchangeRate: string;
  totalDebitFunc: string;
  totalCreditFunc: string;
  createdAt: string;
  /** Who prepared, submitted and edited it (a reviewer can't approve those), and its version. */
  createdBy?: string;
  createdByEmail?: string | null;
  submittedBy?: string | null;
  submittedAt?: string | null;
  lastEditedBy?: string | null;
  editedByIds?: string[];
  version?: number;
  /** How many files are attached to it (older APIs leave it out). */
  fileCount?: number;
};

export type JournalLine = {
  id: string;
  lineNumber: number;
  accountId: string;
  accountCode: string;
  accountNameEn: string;
  /** Decimal strings, exact (gap G-14). */
  debitTxn: string | null;
  creditTxn: string | null;
  debitFunc: string;
  creditFunc: string;
  currency: string;
  exchangeRate: string;
  /** Null on lines a document posted without one. */
  description: string | null;
  /** The branch, department, cost and profit centre the line is tagged with, if any. */
  branchId?: string | null;
  departmentId?: string | null;
  costCenterId?: string | null;
  profitCenterId?: string | null;
  projectId?: string | null;
  /** The customer or supplier whose balance the line moves, if any. */
  customerId?: string | null;
  supplierId?: string | null;
};

export type Journal = {
  id: string;
  journalNumber: string;
  accountingDate: string;
  documentDate: string;
  periodId: string;
  transactionCurrency: string;
  exchangeRate: string;
  functionalCurrency: string;
  description: string;
  status: string;
  source: string;
  createdBy: string;
  createdAt: string;
  submittedBy: string | null;
  submittedAt: string | null;
  approvedBy: string | null;
  approvedAt: string | null;
  postedBy: string | null;
  postedAt: string | null;
  reversedAt: string | null;
  reversalJournalId: string | null;
  reversalReason: string | null;
  reversesJournalId: string | null;
  /** An accrual: the day its full reversal is posted by itself, and why that is not done yet when it is due (older replies leave them out). */
  reverseOn?: string | null;
  autoReversalProblem?: { error: string; code?: string; details?: Record<string, unknown> } | null;
  /** The recurring journal it was made from (lib/recurring-journals.ts); absent from older replies. */
  recurringJournal?: { id: string; code: string; occurrence: string } | null;
  journalImport?: { id: string; fileName: string; reference: string } | null;
  rejectedBy: string | null;
  rejectedAt: string | null;
  rejectionReason: string | null;
  cancelledAt: string | null;
  cancellationReason: string | null;
  lastEditedBy: string | null;
  editedByIds?: string[];
  lastEditedAt: string | null;
  version: number;
  /** The name of each person on the journal, by user id (absent from older replies). */
  people?: Record<string, string>;
  lines: JournalLine[];
};

/** files: only journals with attached files, or only those still without. */
export type JournalFilter = {
  status?: string | undefined; from?: string | undefined; to?: string | undefined; files?: 'with' | 'without' | undefined;
  /** Only journals from one source (MANUAL: entered by hand). */
  source?: string | undefined;
};

const DAY = /^\d{4}-\d{2}-\d{2}$/;

/** The journals screen showing a filter, for links from other screens (the close checklist). */
export function journalsHref(filter: JournalFilter): string {
  const q = new globalThis.URLSearchParams();
  if (filter.status) q.set('status', filter.status);
  if (filter.from) q.set('from', filter.from);
  if (filter.to) q.set('to', filter.to);
  if (filter.files) q.set('files', filter.files);
  if (filter.source) q.set('source', filter.source);
  return `/journals${q.size ? `?${q}` : ''}`;
}

/** The filter a journals address asks for (what journalsHref wrote); anything not understood is left out. */
export function filterFromAddress(search: string): JournalFilter {
  const p = new globalThis.URLSearchParams(search);
  const status = p.get('status'); const from = p.get('from'); const to = p.get('to'); const files = p.get('files'); const source = p.get('source');
  return {
    ...(status && (JOURNAL_STATUSES as readonly string[]).includes(status) ? { status } : {}),
    ...(from && DAY.test(from) ? { from } : {}),
    ...(to && DAY.test(to) ? { to } : {}),
    ...(files === 'with' || files === 'without' ? { files } : {}),
    ...(source && /^[A-Z_]{1,40}$/.test(source) ? { source } : {}),
  };
}
export type JournalPage = { journals: JournalSummary[]; nextCursor: string | null };

/** The workflow steps; edit and reverse have their own calls. */
export type WorkflowAction = 'submit' | 'approve' | 'reject' | 'cancel' | 'post';

/** Someone changed the journal since it was loaded: reload it before trying again. */
export class VersionConflictError extends ApiError {
  constructor(message: string, readonly currentVersion: number, details: Record<string, string | number> = {}) {
    super(message, 'journal_changed', details);
    this.name = 'VersionConflictError';
  }
}

type Fetch = typeof fetch;

function headers(token: string, json = false): Record<string, string> {
  return { ...(json ? { 'Content-Type': 'application/json' } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}) };
}

async function failure(response: Response, fallback: string): Promise<Error> {
  let currentVersion: unknown;
  try {
    currentVersion = (await response.clone().json())?.currentVersion;
  } catch {
    // Not JSON: readApiError uses the fallback.
  }
  const error = await readApiError(response, fallback);
  if (response.status === 409 && typeof currentVersion === 'number') {
    return new VersionConflictError(error.message, currentVersion, error.details);
  }
  return error;
}

const entityBase = (entityId: string) => `/api/v1/entities/${encodeURIComponent(entityId)}`;
const journalUrl = (id: string) => `/api/v1/journals/${encodeURIComponent(id)}`;

/** One page of the entity's journals, newest first. */
export async function listJournals(
  token: string, entityId: string, filter: JournalFilter = {}, cursor: string | null = null, fetcher: Fetch = fetch
): Promise<JournalPage> {
  const query = new globalThis.URLSearchParams({ limit: '50' });
  if (filter.status) query.set('status', filter.status);
  if (filter.from) query.set('accountingDateFrom', filter.from);
  if (filter.to) query.set('accountingDateTo', filter.to);
  if (filter.files) query.set('files', filter.files);
  if (filter.source) query.set('source', filter.source);
  if (cursor) query.set('cursor', cursor);
  const response = await fetcher(`${entityBase(entityId)}/journals?${query}`, { headers: headers(token), cache: 'no-store' });
  if (!response.ok) throw await failure(response, 'Unable to load the journals');
  return response.json();
}

export async function getJournal(token: string, id: string, fetcher: Fetch = fetch): Promise<Journal> {
  const response = await fetcher(journalUrl(id), { headers: headers(token), cache: 'no-store' });
  if (!response.ok) throw await failure(response, 'Unable to load the journal');
  return response.json();
}

/** What a create or edit returns. */
export type SavedJournal = { id: string; journalNumber: string; status: string; version: number };

/**
 * Creates a manual journal as a DRAFT. Sending the same key again returns the
 * journal already made for it, so a retry after a lost reply makes no duplicate.
 */
export async function createJournal(
  token: string, entityId: string, draft: JournalRequest, idempotencyKey: string, fetcher: Fetch = fetch
): Promise<SavedJournal> {
  const response = await fetcher(`${entityBase(entityId)}/journals`, {
    method: 'POST', headers: headers(token, true), body: JSON.stringify({ ...draft, idempotencyKey }),
  });
  if (!response.ok) throw await failure(response, 'Unable to save the journal');
  return response.json();
}

/** Replaces the header and lines of a DRAFT or REJECTED manual journal. */
export async function updateJournal(
  token: string, id: string, draft: JournalRequest, expectedVersion: number, fetcher: Fetch = fetch
): Promise<SavedJournal> {
  const response = await fetcher(journalUrl(id), {
    method: 'PUT', headers: headers(token, true), body: JSON.stringify({ ...draft, expectedVersion }),
  });
  if (!response.ok) throw await failure(response, 'Unable to save the journal');
  return response.json();
}

const ACTION_FALLBACK: Record<WorkflowAction, string> = {
  submit: 'Unable to submit the journal',
  approve: 'Unable to approve the journal',
  reject: 'Unable to send the journal back',
  cancel: 'Unable to cancel the journal',
  post: 'Unable to post the journal',
};

/** Submits, approves, rejects (with a reason), cancels (reason optional) or posts the journal at the version loaded. */
/** Moves the journal on; returns its new version (null if the answer has none). */
export async function journalAction(
  token: string, id: string, action: WorkflowAction, expectedVersion: number, reason?: string, fetcher: Fetch = fetch
): Promise<number | null> {
  const body: Record<string, unknown> = { expectedVersion };
  if ((action === 'reject' || action === 'cancel') && reason?.trim()) body['reason'] = reason.trim();
  const response = await fetcher(`${journalUrl(id)}/${action}`, { method: 'POST', headers: headers(token, true), body: JSON.stringify(body) });
  if (!response.ok) throw await failure(response, ACTION_FALLBACK[action]);
  const answer: { version?: unknown } = await response.json().catch(() => ({}));
  return typeof answer.version === 'number' ? answer.version : null;
}

/** Drafts a full reversal of a posted journal, dated `reversalDate`. It still needs approval and posting. */
export async function reverseJournal(
  token: string, id: string, reversalDate: string, reversalReason: string, fetcher: Fetch = fetch
): Promise<{ id: string; journalNumber: string }> {
  const response = await fetcher(`${journalUrl(id)}/reverse`, {
    method: 'POST', headers: headers(token, true),
    body: JSON.stringify({ reversalDate, reversalReason: reversalReason.trim(), reversalType: 'FULL' }),
  });
  if (!response.ok) throw await failure(response, 'Unable to reverse the journal');
  return response.json();
}

/** The buttons a journal shows to this user: what its status allows and their permissions grant. */
export type JournalActions = {
  edit: boolean;
  submit: boolean;
  approve: boolean;
  reject: boolean;
  cancel: boolean;
  post: boolean;
  reverse: boolean;
  /** Why approve is hidden although the user may approve journals, if that is the reason. */
  approveBlocked: string | null;
  /** Why reverse is hidden from someone who may reverse this posted journal: what posted it. */
  reverseBlocked: 'reversal' | 'yearEnd' | 'document' | null;
};

/**
 * What can be done to the journal. `userId` (null when unknown) hides approve on a
 * journal the user created, submitted or edited: the API refuses those
 * (segregation of duties). Unknown access shows everything the status allows.
 */
export function journalActions(journal: Journal, access: Access | null, userId: string | null): JournalActions {
  const status = journal.status;
  const manual = journal.source === MANUAL_SOURCE;
  const ownWork = userId !== null && [journal.createdBy, journal.submittedBy, journal.lastEditedBy, ...(journal.editedByIds ?? [])].includes(userId);
  const mayApprove = status === 'SUBMITTED' && can(access, 'approveJournal');
  const mayReverse = status === 'POSTED' && !journal.reversedAt && !journal.reversalJournalId && can(access, 'reverseJournal');
  const blockedBy = reverseBlockedBy(journal.source);
  return {
    edit: manual && (status === 'DRAFT' || status === 'REJECTED') && can(access, 'editJournal'),
    submit: (status === 'DRAFT' || status === 'REJECTED') && can(access, 'submitJournal'),
    approve: mayApprove && !ownWork,
    reject: (status === 'SUBMITTED' || status === 'APPROVED') && can(access, 'approveJournal'),
    cancel: ['DRAFT', 'SUBMITTED', 'REJECTED'].includes(status) && can(access, 'cancelJournal'),
    post: status === 'APPROVED' && can(access, 'postJournal'),
    reverse: mayReverse && blockedBy === null,
    approveBlocked: mayApprove && ownWork
      ? 'You prepared, submitted or edited this journal, so someone else must approve it.'
      : null,
    reverseBlocked: mayReverse ? blockedBy : null,
  };
}

/** A status in words (the code itself when unknown). */
export function describeStatus(status: string, locale: Locale = 'en'): string {
  const key = `jstatus.${status}`;
  return Object.hasOwn(MESSAGES.en, key) ? translate(locale, key as MessageKey) : status;
}

/** A source as words: known ones by name, others from their code (ASSET_ACQUISITION -> Asset acquisition). */
export function describeSource(source: string, locale: Locale = 'en'): string {
  const key = `jsource.${source}`;
  if (Object.hasOwn(MESSAGES.en, key)) return translate(locale, key as MessageKey);
  const words = source.toLowerCase().replace(/_/g, ' ');
  return words.charAt(0).toUpperCase() + words.slice(1);
}

// ---------- The journal form ----------

/**
 * A line as typed. Lines are in the journal's currency, converted at its rate;
 * `base` puts a line in the entity's own currency instead (rate 1), e.g. for a
 * rounding difference or a cost booked in the entity's currency.
 */
export type LineForm = { key: string; accountId: string; debit: string; credit: string; description: string; base: boolean; dimensions: LineDimensions;
  /** The customer (supplier) the line names, or '': asked for on a receivables (payables) control account. */
  customerId: string; supplierId: string };

/** The customers' and suppliers' control accounts: the accounts each posts to (Party.account_id). */
export type ControlParties = {
  customers: Array<{ id: string; code: string; name: string; account_id: string | null; is_active: boolean }>;
  suppliers: Array<{ id: string; code: string; name: string; account_id: string | null; is_active: boolean }>;
};

/**
 * Which party a line on the account must name: a customer, a supplier, either ('party', an account
 * both post to), or null when it is no control account. The API refuses the line without it.
 */
export function controlKind(accountId: string, parties: ControlParties | null | undefined): 'customer' | 'supplier' | 'party' | null {
  if (!accountId || !parties) return null;
  const receivable = parties.customers.some((p) => p.account_id === accountId);
  const payable = parties.suppliers.some((p) => p.account_id === accountId);
  return receivable && payable ? 'party' : receivable ? 'customer' : payable ? 'supplier' : null;
}

/** The dimensions a line can be tagged with, in the order the form shows them, and the structure list each comes from. */
export const LINE_DIMENSIONS = [
  { field: 'branchId', kind: 'branches' },
  { field: 'departmentId', kind: 'departments' },
  { field: 'costCenterId', kind: 'cost_centers' },
  { field: 'profitCenterId', kind: 'profit_centers' },
  { field: 'projectId', kind: 'projects' },
] as const satisfies ReadonlyArray<{ field: string; kind: TagKind }>;
export type DimensionField = (typeof LINE_DIMENSIONS)[number]['field'];
/** A line's dimensions as chosen: an id, or '' for none. */
export type LineDimensions = Record<DimensionField, string>;
export const noDimensions = (): LineDimensions => ({ branchId: '', departmentId: '', costCenterId: '', profitCenterId: '', projectId: '' });

/** The dimensions a stored line carries, as the form holds them. */
export function lineDimensions(line: Pick<JournalLine, DimensionField>): LineDimensions {
  return { branchId: line.branchId ?? '', departmentId: line.departmentId ?? '', costCenterId: line.costCenterId ?? '', profitCenterId: line.profitCenterId ?? '', projectId: line.projectId ?? '' };
}

/**
 * "Branch: Beirut · Cost centre: CC-100 Finance desk" for the tags given ('' when none), naming each
 * from the lists (… for one not loaded). `label` names a kind, e.g. t(`jr.dim.${kind}`).
 */
export function describeTags(
  tags: Partial<Record<DimensionField, string | null | undefined>>, lists: TagLists | null, locale: Locale, label: (kind: TagKind) => string,
): string {
  return LINE_DIMENSIONS.flatMap(({ field, kind }) => {
    const id = tags[field];
    if (!id) return [];
    const found = lists?.[kind]?.find((i) => i.id === id);
    return [`${label(kind)}: ${found ? itemLabel(found, locale) : '…'}`];
  }).join(' · ');
}

/** Whether any line of the journal is tagged with a dimension. */
export const hasDimensions = (lines: Array<Pick<JournalLine, DimensionField>>) =>
  lines.some((l) => LINE_DIMENSIONS.some(({ field }) => Boolean(l[field])));

/** The journal as typed. `currency` is the journal's currency; `rate` is ignored when it is the entity's own. */
export type JournalForm = { accountingDate: string; description: string; currency: string; rate: string; lines: LineForm[];
  /** An accrual: the day it reverses itself ('' or absent: never). */
  reverseOn?: string };

/** The body of a create or edit. */
export type JournalRequest = {
  accountingDate: string;
  transactionCurrency: string;
  /** Amounts and rates go as decimal strings, so large LBP amounts keep every digit. */
  exchangeRate: string;
  description: string;
  reverseOn?: string;
  lines: Array<{
    accountId: string;
    debitTxn?: string;
    creditTxn?: string;
    debitFunc?: string;
    creditFunc?: string;
    currency: string;
    exchangeRate: string;
    description: string;
    branchId?: string;
    departmentId?: string;
    costCenterId?: string;
    profitCenterId?: string;
    projectId?: string;
    customerId?: string;
    supplierId?: string;
  }>;
};

let lineKey = 0;
export function emptyLine(base = false): LineForm {
  lineKey += 1;
  return { key: `line-${lineKey}`, accountId: '', debit: '', credit: '', description: '', base, dimensions: noDimensions(), customerId: '', supplierId: '' };
}

/** The usual day an accrual reverses: the first day of the month after `date` (YYYY-MM-DD). */
export function firstOfNextMonth(date: string): string {
  const [y, m] = date.split('-').map(Number) as [number, number];
  return m === 12 ? `${y + 1}-01-01` : `${y}-${String(m + 1).padStart(2, '0')}-01`;
}

export function newJournalForm(today: string, functionalCurrency: string): JournalForm {
  return { accountingDate: today, description: '', currency: functionalCurrency, rate: '', lines: [emptyLine(), emptyLine()] };
}

/** A stored decimal string as typed text: no trailing zeros. */
function numberText(value: string): string {
  const text = value.trim();
  return text.includes('.') ? text.replace(/0+$/, '').replace(/\.$/, '') : text;
}

/** A stored amount, or null when it is missing or zero. */
const nonZero = (value: string | null | undefined) => (value && /[1-9]/.test(value) ? value : null);

/**
 * Whether the screen can edit the journal: every line either in the journal's
 * currency at the journal's rate, or in the entity's currency at 1. Journals
 * made some other way through the API are edited there.
 */
export function editableHere(journal: Journal): boolean {
  const foreign = journal.transactionCurrency !== journal.functionalCurrency;
  return journal.lines.every((l) =>
    (l.currency === journal.functionalCurrency && parseRate(l.exchangeRate) === parseRate('1'))
    || (foreign && l.currency === journal.transactionCurrency && parseRate(l.exchangeRate) === parseRate(journal.exchangeRate)));
}

/** The form for editing a journal (one editableHere accepts): its amounts as typed in each line's currency. */
export function journalForm(journal: Journal): JournalForm {
  const foreign = journal.transactionCurrency !== journal.functionalCurrency;
  return {
    accountingDate: journal.accountingDate.slice(0, 10),
    description: journal.description,
    currency: journal.transactionCurrency,
    rate: foreign ? numberText(journal.exchangeRate) : '',
    reverseOn: journal.reverseOn ?? '',
    lines: journal.lines.map((l) => {
      const base = foreign && l.currency === journal.functionalCurrency;
      const inJournalCurrency = foreign && !base;
      const debit = nonZero(inJournalCurrency ? l.debitTxn : l.debitFunc);
      const credit = nonZero(inJournalCurrency ? l.creditTxn : l.creditFunc);
      return {
        ...emptyLine(base),
        accountId: l.accountId,
        debit: debit ? numberText(debit) : '',
        credit: credit ? numberText(credit) : '',
        description: l.description ?? '',
        dimensions: lineDimensions(l),
        customerId: l.customerId ?? '',
        supplierId: l.supplierId ?? '',
      };
    }),
  };
}

/** The journal's rate (hundred-millionths): 1 in the entity's own currency, null when not a valid rate. */
export function formRate(form: JournalForm, functionalCurrency: string): bigint | null {
  return form.currency === functionalCurrency ? parseRate('1') : parseRate(form.rate);
}

/** A line's amounts: as typed (in its currency) and in the entity's currency. Unreadable amounts count as zero. */
export type LineAmounts = { debit: bigint; credit: bigint; debitFunc: bigint; creditFunc: bigint; foreign: boolean };

export function lineAmounts(line: LineForm, form: JournalForm, functionalCurrency: string): LineAmounts {
  const debit = parseAmount(line.debit) ?? BigInt(0);
  const credit = parseAmount(line.credit) ?? BigInt(0);
  const foreign = form.currency !== functionalCurrency && !line.base;
  if (!foreign) return { debit, credit, debitFunc: debit, creditFunc: credit, foreign };
  const rate = formRate(form, functionalCurrency) ?? BigInt(0);
  return { debit, credit, debitFunc: convert(debit, rate), creditFunc: convert(credit, rate), foreign };
}

export type FormTotals = {
  /** In the entity's currency: what must balance. */
  debit: bigint; credit: bigint; difference: bigint;
  /** In the journal's currency, over its lines (zero for a journal in the entity's currency). */
  foreignDebit: bigint; foreignCredit: bigint;
};

export function formTotals(form: JournalForm, functionalCurrency: string): FormTotals {
  const totals = { debit: BigInt(0), credit: BigInt(0), difference: BigInt(0), foreignDebit: BigInt(0), foreignCredit: BigInt(0) };
  for (const line of form.lines) {
    const a = lineAmounts(line, form, functionalCurrency);
    totals.debit += a.debitFunc;
    totals.credit += a.creditFunc;
    if (a.foreign) {
      totals.foreignDebit += a.debit;
      totals.foreignCredit += a.credit;
    }
  }
  totals.difference = totals.debit - totals.credit;
  return totals;
}

const abs = (n: bigint) => (n < BigInt(0) ? -n : n);

/** What stops the form being saved (the API checks the same and more), or null. */
export function journalFormProblem(form: JournalForm, functionalCurrency: string, locale: Locale = 'en', parties?: ControlParties | null): Problem | null {
  const T = (key: MessageKey, vars: Record<string, string | number> = {}) => translate(locale, key, { base: functionalCurrency, currency: form.currency, ...vars });
  if (!/^\d{4}-\d{2}-\d{2}$/.test(form.accountingDate)) return problemIn('date', T('jf.date'));
  if (form.reverseOn && !/^\d{4}-\d{2}-\d{2}$/.test(form.reverseOn)) return problemIn('reverse-on', T('jf.reverseOn'));
  if (form.reverseOn && form.reverseOn <= form.accountingDate) return problemIn('reverse-on', T('jf.reverseOnAfter'));
  if (!form.description.trim()) return problemIn('description', T('jf.description'));
  if (form.description.trim().length > 500) return problemIn('description', T('jf.descriptionLong'));
  if (!/^[A-Z]{3}$/.test(form.currency)) return problemIn('currency', T('jf.currency'));
  const foreign = form.currency !== functionalCurrency;
  if (foreign && formRate(form, functionalCurrency) === null) return problemIn('rate', T('jf.rate'));
  if (form.lines.length < 2) return { text: T('jf.twoLines') };
  for (const [index, line] of form.lines.entries()) {
    const n = index + 1;
    if (!line.accountId) return problemIn(`line-${n}-account`, T('jf.lineAccount', { n }));
    const debit = parseAmount(line.debit);
    const credit = parseAmount(line.credit);
    if (debit === null || credit === null) return problemIn(`line-${n}-debit`, T('jf.lineAmounts', { n }));
    if (debit > BigInt(0) && credit > BigInt(0)) return problemIn(`line-${n}-debit`, T('jf.lineBoth', { n }));
    if (debit === BigInt(0) && credit === BigInt(0)) return problemIn(`line-${n}-debit`, T('jf.lineNone', { n }));
    const a = lineAmounts(line, form, functionalCurrency);
    if (a.foreign && a.debitFunc === BigInt(0) && a.creditFunc === BigInt(0)) return problemIn(`line-${n}-debit`, T('jf.lineTiny', { n }));
    if (line.description.trim().length > 500) return problemIn(`line-${n}-description`, T('jf.lineDescriptionLong', { n }));
    const kind = controlKind(line.accountId, parties);
    const named = (kind === 'customer' && line.customerId) || (kind === 'supplier' && line.supplierId)
      || (kind === 'party' && (line.customerId || line.supplierId));
    if (kind && !named) return problemIn(`line-${n}-${kind === 'supplier' ? 'supplier' : 'customer'}`, T(`jf.line_${kind}`, { n }));
  }
  const totals = formTotals(form, functionalCurrency);
  if (totals.difference !== BigInt(0)) {
    const hasBaseLine = form.lines.some((l) => l.base);
    const foreignOnly = foreign && !hasBaseLine;
    const amount = amountString(abs(totals.difference));
    if (foreignOnly && totals.foreignDebit === totals.foreignCredit) return { text: T('jf.rounding', { amount }) };
    return { text: T('jf.unbalanced', { amount }) };
  }
  return null;
}

/** The API body for a form that passed journalFormProblem. Lines without a description take the journal's. */
export function journalRequest(form: JournalForm, functionalCurrency: string): JournalRequest {
  const description = form.description.trim();
  const rate = formRate(form, functionalCurrency) ?? parseRate('1')!;
  const foreignJournal = form.currency !== functionalCurrency;
  return {
    accountingDate: form.accountingDate,
    transactionCurrency: form.currency,
    exchangeRate: rateString(rate),
    description,
    ...(form.reverseOn ? { reverseOn: form.reverseOn } : {}),
    lines: form.lines.map((line) => {
      const a = lineAmounts(line, form, functionalCurrency);
      const side = a.debit > BigInt(0) ? 'debit' : 'credit';
      const typed = side === 'debit' ? a.debit : a.credit;
      const func = side === 'debit' ? a.debitFunc : a.creditFunc;
      const amounts = side === 'debit'
        ? { ...(a.foreign ? { debitTxn: amountString(typed) } : {}), debitFunc: amountString(func) }
        : { ...(a.foreign ? { creditTxn: amountString(typed) } : {}), creditFunc: amountString(func) };
      return {
        accountId: line.accountId,
        ...amounts,
        currency: a.foreign ? form.currency : functionalCurrency,
        exchangeRate: a.foreign && foreignJournal ? rateString(rate) : '1',
        description: line.description.trim() || description,
        ...Object.fromEntries(LINE_DIMENSIONS.filter(({ field }) => line.dimensions[field]).map(({ field }) => [field, line.dimensions[field]])),
        ...(line.customerId ? { customerId: line.customerId } : {}),
        ...(line.supplierId ? { supplierId: line.supplierId } : {}),
      };
    }),
  };
}

// ---------- Rates ----------
//
// The currencies a journal can be in: listCurrencies in ./currencies.

/** A recorded rate offered for the journal. */
export type SuggestedRate = {
  id?: string; rate: number; rateType: string; effectiveAt: string; source: string;
  /** The rate as recorded, when that is the other way round (1 USD = 89,500 LBP): `rate` is then 1 over it. */
  inverseOf?: number;
};

/** The rate the other way round as the API works it out (inverseRateText): 12 significant digits, at least 8 decimals. */
export function inverseOfRate(rate: number): number {
  const value = 1 / rate;
  const exponent = Number(value.toExponential().split('e')[1]);
  return Number(value.toFixed(Math.min(RATE_SCALE, Math.max(8, 11 - exponent))));
}

/**
 * The latest recorded rate from `from` to `to` on or before the date: a spot
 * rate if there is one, else a rate of any type. A rate recorded the other way
 * round counts too, as the API counts it. Null when none is recorded.
 */
export async function suggestRate(
  token: string, from: string, to: string, date: string, fetcher: Fetch = fetch
): Promise<SuggestedRate | null> {
  const latest = async (fromCurrency: string, toCurrency: string, rateType: string | null): Promise<SuggestedRate | undefined> => {
    const query = new globalThis.URLSearchParams({ fromCurrency, toCurrency, effectiveTo: `${date}T23:59:59.999Z`, limit: '1' });
    if (rateType) query.set('rateType', rateType);
    const response = await fetcher(`/api/v1/exchange-rates?${query}`, { headers: headers(token), cache: 'no-store' });
    if (!response.ok) throw await failure(response, 'Unable to load the exchange rates');
    return (await response.json()).rates[0];
  };
  for (const rateType of ['SPOT', null]) {
    const [direct, other] = await Promise.all([latest(from, to, rateType), latest(to, from, rateType)]);
    const rate = other ? inverseOfRate(other.rate) : 0;
    if (other && rate > 0 && (!direct || Date.parse(other.effectiveAt) > Date.parse(direct.effectiveAt))) return { ...other, rate, inverseOf: other.rate };
    if (direct) return direct;
  }
  return null;
}
