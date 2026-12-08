/**
 * Journal entries of a legal entity (API: /api/v1/entities/:entityId/journals and /api/v1/journals/:id).
 * A journal goes DRAFT -> SUBMITTED -> APPROVED -> POSTED; a reviewer can send it back
 * (REJECTED), the preparer can withdraw it before posting (CANCELLED), and a posted
 * journal is undone only by a reversal journal.
 */

import { can, type Access } from './access';
import { RATE_SCALE, SCALE, amountString, convert, parseAmount, parseRate, rateString } from './amounts';

export const JOURNAL_STATUSES = ['DRAFT', 'SUBMITTED', 'APPROVED', 'POSTED', 'REJECTED', 'CANCELLED', 'REVERSED'] as const;
export type JournalStatus = (typeof JOURNAL_STATUSES)[number];

/** The source of journals the screen can edit; the rest are made by other records (invoices, FX, closing…). */
export const MANUAL_SOURCE = 'MANUAL';
/** Year-end closing journals cannot be reversed: the year is closed again instead. */
export const YEAR_END_CLOSE_SOURCE = 'YEAR_END_CLOSE';

export type JournalSummary = {
  id: string;
  journalNumber: string;
  accountingDate: string;
  documentDate: string;
  status: string;
  source: string;
  description: string;
  transactionCurrency: string;
  exchangeRate: number;
  totalDebitFunc: number;
  totalCreditFunc: number;
  createdAt: string;
};

export type JournalLine = {
  id: string;
  lineNumber: number;
  accountId: string;
  accountCode: string;
  accountNameEn: string;
  debitTxn: number | null;
  creditTxn: number | null;
  debitFunc: number;
  creditFunc: number;
  currency: string;
  exchangeRate: number;
  description: string;
};

export type Journal = {
  id: string;
  journalNumber: string;
  accountingDate: string;
  documentDate: string;
  periodId: string;
  transactionCurrency: string;
  exchangeRate: number;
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
  rejectedBy: string | null;
  rejectedAt: string | null;
  rejectionReason: string | null;
  cancelledAt: string | null;
  cancellationReason: string | null;
  lastEditedBy: string | null;
  lastEditedAt: string | null;
  version: number;
  lines: JournalLine[];
};

export type JournalFilter = { status?: string | undefined; from?: string | undefined; to?: string | undefined };
export type JournalPage = { journals: JournalSummary[]; nextCursor: string | null };

/** The workflow steps; edit and reverse have their own calls. */
export type WorkflowAction = 'submit' | 'approve' | 'reject' | 'cancel' | 'post';

/** Someone changed the journal since it was loaded: reload it before trying again. */
export class VersionConflictError extends Error {
  constructor(message: string, readonly currentVersion: number) {
    super(message);
    this.name = 'VersionConflictError';
  }
}

type Fetch = typeof fetch;

function headers(token: string, json = false): Record<string, string> {
  return { ...(json ? { 'Content-Type': 'application/json' } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}) };
}

async function failure(response: Response, fallback: string): Promise<Error> {
  try {
    const body = await response.json();
    const message = body?.issues?.[0]?.message ?? body?.error;
    if (response.status === 409 && typeof body?.currentVersion === 'number') {
      return new VersionConflictError(typeof message === 'string' ? message : fallback, body.currentVersion);
    }
    if (typeof message === 'string') return new Error(message);
  } catch {
    // Not JSON: use the fallback.
  }
  return new Error(fallback);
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
export async function journalAction(
  token: string, id: string, action: WorkflowAction, expectedVersion: number, reason?: string, fetcher: Fetch = fetch
): Promise<void> {
  const body: Record<string, unknown> = { expectedVersion };
  if ((action === 'reject' || action === 'cancel') && reason?.trim()) body['reason'] = reason.trim();
  const response = await fetcher(`${journalUrl(id)}/${action}`, { method: 'POST', headers: headers(token, true), body: JSON.stringify(body) });
  if (!response.ok) throw await failure(response, ACTION_FALLBACK[action]);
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
};

/**
 * What can be done to the journal. `userId` (null when unknown) hides approve on a
 * journal the user created, submitted or last edited: the API refuses those
 * (segregation of duties). Unknown access shows everything the status allows.
 */
export function journalActions(journal: Journal, access: Access | null, userId: string | null): JournalActions {
  const status = journal.status;
  const manual = journal.source === MANUAL_SOURCE;
  const ownWork = userId !== null && [journal.createdBy, journal.submittedBy, journal.lastEditedBy].includes(userId);
  const mayApprove = status === 'SUBMITTED' && can(access, 'approveJournal');
  return {
    edit: manual && (status === 'DRAFT' || status === 'REJECTED') && can(access, 'editJournal'),
    submit: (status === 'DRAFT' || status === 'REJECTED') && can(access, 'submitJournal'),
    approve: mayApprove && !ownWork,
    reject: (status === 'SUBMITTED' || status === 'APPROVED') && can(access, 'approveJournal'),
    cancel: ['DRAFT', 'SUBMITTED', 'REJECTED'].includes(status) && can(access, 'cancelJournal'),
    post: status === 'APPROVED' && can(access, 'postJournal'),
    reverse: status === 'POSTED' && !journal.reversedAt && !journal.reversalJournalId
      && journal.source !== YEAR_END_CLOSE_SOURCE && can(access, 'reverseJournal'),
    approveBlocked: mayApprove && ownWork
      ? 'You prepared, submitted or edited this journal, so someone else must approve it.'
      : null,
  };
}

const STATUS_TEXT: Record<string, string> = {
  DRAFT: 'Draft',
  SUBMITTED: 'Waiting for approval',
  APPROVED: 'Approved, not posted',
  POSTED: 'Posted',
  REJECTED: 'Sent back',
  CANCELLED: 'Cancelled',
  REVERSED: 'Reversed',
};

export function describeStatus(status: string): string {
  return Object.hasOwn(STATUS_TEXT, status) ? STATUS_TEXT[status]! : status;
}

const SOURCE_TEXT: Record<string, string> = {
  MANUAL: 'Manual',
  REVERSAL: 'Reversal',
  FX_REVALUATION: 'FX revaluation',
  YEAR_END_CLOSE: 'Year-end close',
  DEPRECIATION: 'Depreciation',
  AR_INVOICE: 'Customer invoice',
  AR_RECEIPT: 'Customer receipt',
  AP_INVOICE: 'Supplier invoice',
  AP_PAYMENT: 'Supplier payment',
};

/** A source as words: known ones by name, others from their code (ASSET_ACQUISITION -> Asset acquisition). */
export function describeSource(source: string): string {
  if (Object.hasOwn(SOURCE_TEXT, source)) return SOURCE_TEXT[source]!;
  const words = source.toLowerCase().replace(/_/g, ' ');
  return words.charAt(0).toUpperCase() + words.slice(1);
}

// ---------- The journal form ----------

/**
 * A line as typed. Lines are in the journal's currency, converted at its rate;
 * `base` puts a line in the entity's own currency instead (rate 1), e.g. for a
 * rounding difference or a cost booked in the entity's currency.
 */
export type LineForm = { key: string; accountId: string; debit: string; credit: string; description: string; base: boolean };

/** The journal as typed. `currency` is the journal's currency; `rate` is ignored when it is the entity's own. */
export type JournalForm = { accountingDate: string; description: string; currency: string; rate: string; lines: LineForm[] };

/** The body of a create or edit. */
export type JournalRequest = {
  accountingDate: string;
  transactionCurrency: string;
  exchangeRate: number;
  description: string;
  lines: Array<{
    accountId: string;
    debitTxn?: number;
    creditTxn?: number;
    debitFunc?: number;
    creditFunc?: number;
    currency: string;
    exchangeRate: number;
    description: string;
  }>;
};

let lineKey = 0;
export function emptyLine(base = false): LineForm {
  lineKey += 1;
  return { key: `line-${lineKey}`, accountId: '', debit: '', credit: '', description: '', base };
}

export function newJournalForm(today: string, functionalCurrency: string): JournalForm {
  return { accountingDate: today, description: '', currency: functionalCurrency, rate: '', lines: [emptyLine(), emptyLine()] };
}

/** A stored number (at most `places` decimals) as typed text. */
function numberText(value: number, places: number): string {
  return value.toFixed(places).replace(/\.?0+$/, '');
}

/**
 * Whether the screen can edit the journal: every line either in the journal's
 * currency at the journal's rate, or in the entity's currency at 1. Journals
 * made some other way through the API are edited there.
 */
export function editableHere(journal: Journal): boolean {
  const foreign = journal.transactionCurrency !== journal.functionalCurrency;
  return journal.lines.every((l) =>
    (l.currency === journal.functionalCurrency && l.exchangeRate === 1)
    || (foreign && l.currency === journal.transactionCurrency && l.exchangeRate === journal.exchangeRate));
}

/** The form for editing a journal (one editableHere accepts): its amounts as typed in each line's currency. */
export function journalForm(journal: Journal): JournalForm {
  const foreign = journal.transactionCurrency !== journal.functionalCurrency;
  return {
    accountingDate: journal.accountingDate.slice(0, 10),
    description: journal.description,
    currency: journal.transactionCurrency,
    rate: foreign ? numberText(journal.exchangeRate, RATE_SCALE) : '',
    lines: journal.lines.map((l) => {
      const base = foreign && l.currency === journal.functionalCurrency;
      const inJournalCurrency = foreign && !base;
      const debit = inJournalCurrency ? (l.debitTxn ?? 0) : l.debitFunc;
      const credit = inJournalCurrency ? (l.creditTxn ?? 0) : l.creditFunc;
      return {
        ...emptyLine(base),
        accountId: l.accountId,
        debit: debit ? numberText(debit, SCALE) : '',
        credit: credit ? numberText(credit, SCALE) : '',
        description: l.description,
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
export function journalFormProblem(form: JournalForm, functionalCurrency: string): string | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(form.accountingDate)) return 'Give the accounting date.';
  if (!form.description.trim()) return 'Give the journal a description.';
  if (form.description.trim().length > 500) return 'The description is at most 500 characters.';
  if (!/^[A-Z]{3}$/.test(form.currency)) return 'Choose the journal currency.';
  const foreign = form.currency !== functionalCurrency;
  if (foreign && formRate(form, functionalCurrency) === null) {
    return `Give the rate: how many ${functionalCurrency} one ${form.currency} is worth (at most eight decimals).`;
  }
  if (form.lines.length < 2) return 'A journal needs at least two lines.';
  for (const [index, line] of form.lines.entries()) {
    const n = index + 1;
    if (!line.accountId) return `Line ${n}: choose an account.`;
    const debit = parseAmount(line.debit);
    const credit = parseAmount(line.credit);
    if (debit === null || credit === null) return `Line ${n}: amounts are positive numbers with at most four decimals.`;
    if (debit > BigInt(0) && credit > BigInt(0)) return `Line ${n}: give a debit or a credit, not both.`;
    if (debit === BigInt(0) && credit === BigInt(0)) return `Line ${n}: give a debit or a credit amount.`;
    const a = lineAmounts(line, form, functionalCurrency);
    if (a.foreign && a.debitFunc === BigInt(0) && a.creditFunc === BigInt(0)) {
      return `Line ${n}: the amount is less than 0.0001 ${functionalCurrency} at this rate.`;
    }
    if (line.description.trim().length > 500) return `Line ${n}: the description is at most 500 characters.`;
  }
  const totals = formTotals(form, functionalCurrency);
  if (totals.difference !== BigInt(0)) {
    const hasBaseLine = form.lines.some((l) => l.base);
    const foreignOnly = foreign && !hasBaseLine;
    if (foreignOnly && totals.foreignDebit === totals.foreignCredit) {
      return `The ${form.currency} amounts balance, but rounding to ${functionalCurrency} leaves ${amountString(abs(totals.difference))} `
        + `${functionalCurrency}: add a ${functionalCurrency} line for it.`;
    }
    return `Debits and credits differ by ${amountString(abs(totals.difference))} ${functionalCurrency}.`;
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
    exchangeRate: Number(rateString(rate)),
    description,
    lines: form.lines.map((line) => {
      const a = lineAmounts(line, form, functionalCurrency);
      const side = a.debit > BigInt(0) ? 'debit' : 'credit';
      const typed = side === 'debit' ? a.debit : a.credit;
      const func = side === 'debit' ? a.debitFunc : a.creditFunc;
      const amounts = side === 'debit'
        ? { ...(a.foreign ? { debitTxn: Number(amountString(typed)) } : {}), debitFunc: Number(amountString(func)) }
        : { ...(a.foreign ? { creditTxn: Number(amountString(typed)) } : {}), creditFunc: Number(amountString(func)) };
      return {
        accountId: line.accountId,
        ...amounts,
        currency: a.foreign ? form.currency : functionalCurrency,
        exchangeRate: a.foreign && foreignJournal ? Number(rateString(rate)) : 1,
        description: line.description.trim() || description,
      };
    }),
  };
}

// ---------- Currencies and rates ----------

export type Currency = { code: string; nameEn: string; isActive: boolean };

/** The active currencies, by code. */
export async function listCurrencies(token: string, fetcher: Fetch = fetch): Promise<Currency[]> {
  const currencies = new Map<string, Currency>();
  let cursor: string | null = null;
  do {
    const query: string = `?limit=100${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`;
    const response = await fetcher(`/api/v1/currencies${query}`, { headers: headers(token), cache: 'no-store' });
    if (!response.ok) throw await failure(response, 'Unable to load the currencies');
    const page: { currencies: Currency[]; nextCursor: string | null } = await response.json();
    for (const c of page.currencies) currencies.set(c.code, c);
    cursor = page.nextCursor;
  } while (cursor);
  return [...currencies.values()].filter((c) => c.isActive).sort((a, b) => a.code.localeCompare(b.code));
}

/** A recorded rate offered for the journal. */
export type SuggestedRate = { rate: number; rateType: string; effectiveAt: string; source: string };

/**
 * The latest recorded rate from `from` to `to` on or before the date: a spot
 * rate if there is one, else a rate of any type. Null when none is recorded.
 */
export async function suggestRate(
  token: string, from: string, to: string, date: string, fetcher: Fetch = fetch
): Promise<SuggestedRate | null> {
  for (const rateType of ['SPOT', null]) {
    const query = new globalThis.URLSearchParams({ fromCurrency: from, toCurrency: to, effectiveTo: `${date}T23:59:59.999Z`, limit: '1' });
    if (rateType) query.set('rateType', rateType);
    const response = await fetcher(`/api/v1/exchange-rates?${query}`, { headers: headers(token), cache: 'no-store' });
    if (!response.ok) throw await failure(response, 'Unable to load the exchange rates');
    const found: SuggestedRate | undefined = (await response.json()).rates[0];
    if (found) return found;
  }
  return null;
}
