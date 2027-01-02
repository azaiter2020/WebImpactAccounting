/**
 * Supplier payment runs (API: /api/v1/entities/:entityId/ap-payment-runs): someone who records
 * supplier payments lists the invoices to pay from one cash or bank account on one date, usually
 * those due by a date; someone else with "Release payments" releases the run, which records one
 * posted payment per supplier (numbered <run>-1, <run>-2, ...). All are paid or none. A run in a
 * foreign currency is released at the rate the releaser states.
 */
import { readApiError } from './api-error';
import { amountString, parseAmount, scaledAmount } from './amounts';
import { translate, type Locale } from './i18n';
import { formatIban } from '@impact-erp/domain/bank-account';
import { problemIn, type Problem } from './form-problem';

export type RunStatus = 'DRAFT' | 'RELEASED' | 'CANCELLED';
type Person = { id: string; name: string };
type Supplier = { id: string; code: string; name: string };

export type PaymentRun = {
  id: string; runNumber: string; paymentDate: string; dueBy: string | null;
  cashAccount: { id: string; code: string; name: string };
  currency: string; paymentMethod: string; note: string | null; status: RunStatus;
  total: string; invoiceCount: number; supplierCount: number;
  preparedBy: Person; updatedBy: Person | null; editedByIds?: string[]; releasedBy: Person | null; cancelledBy: Person | null;
  createdAt: string; releasedAt: string | null; cancelledAt: string | null;
  exchangeRate: string | null; version: number;
};

export type RunLine = {
  invoiceId: string; invoiceNumber: string; invoiceDate: string; dueDate: string; supplier: Supplier;
  amount: string; open: string; invoiceStatus: string; payment: { id: string; number: string } | null;
};

export type BankDetails = {
  bankName: string | null; accountName: string | null; accountNumber: string | null; iban: string | null; swiftBic: string | null;
};

/** One supplier of a run: what it is paid and where (a released run: the details it was released with). */
export type Payee = {
  supplier: Supplier; amount: string; invoiceCount: number; bank: BankDetails | null;
  bankChangedAt: string | null; bankChangedBy: Person | null;
  /** A draft run whose supplier's bank details changed in the last 30 days. */
  bankChangedRecently: boolean;
  payment: { id: string; number: string } | null;
  /** The supplier's email address now (older APIs send none). */
  email?: string | null;
  /** The payment advice emailed for this payment, and how that email stands. */
  advice?: PaymentAdvice | null;
};

export type PaymentAdvice = { to: string; at: string; by: Person; language: 'en' | 'ar'; status: string | null };

/** Older APIs send no payees. */
export type PaymentRunDetail = PaymentRun & { lines: RunLine[]; payees?: Payee[] };

export type ProposedInvoice = {
  invoiceId: string; invoiceNumber: string; invoiceDate: string; dueDate: string; supplier: Supplier; total: string; open: string;
};
/** A supplier's payments not all applied and credit notes not used, in the run's currency. */
export type OnAccount = {
  supplier: Supplier; total: string;
  documents: Array<{ type: 'PAYMENT' | 'CREDIT_NOTE'; id: string; number: string; date: string; available: string }>;
};
export type HeldSupplier = { supplier: { id: string; code: string; name: string }; reason: string; invoices: number; open: string };
export type Proposal = { currency: string; invoices: ProposedInvoice[]; inOtherRuns: number; onAccount?: OnAccount[]; /** Suppliers on payment hold, left out. */ held?: HeldSupplier[] };

/** The suppliers with something on account that the run would pay (older APIs send none). */
export function onAccountPaid(proposal: Proposal, form: RunForm): OnAccount[] {
  const paid = new Set(pickedLines(form, proposal.invoices).map((l) => proposal.invoices.find((i) => i.invoiceId === l.invoiceId)?.supplier.id));
  return (proposal.onAccount ?? []).filter((o) => paid.has(o.supplier.id));
}

type Fetch = typeof fetch;
const headers = (token: string, json = false): Record<string, string> => ({
  ...(json ? { 'Content-Type': 'application/json' } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}),
});
const base = (entityId: string) => `/api/v1/entities/${encodeURIComponent(entityId)}/ap-payment-runs`;

async function send<T>(fetcher: Fetch, url: string, init: NonNullable<Parameters<Fetch>[1]>, fallback: string): Promise<T> {
  const response = await fetcher(url, { cache: 'no-store', ...init });
  if (!response.ok) throw await readApiError(response, fallback);
  return response.json() as Promise<T>;
}

export const listPaymentRuns = async (token: string, entityId: string, fetcher: Fetch = fetch) =>
  (await send<{ runs: PaymentRun[] }>(fetcher, base(entityId), { headers: headers(token) }, 'Unable to load the payment runs')).runs;

export const getPaymentRun = (token: string, entityId: string, id: string, fetcher: Fetch = fetch) =>
  send<PaymentRunDetail>(fetcher, `${base(entityId)}/${encodeURIComponent(id)}`, { headers: headers(token) }, 'Unable to load the payment run');

export const getProposal = (token: string, entityId: string, cashAccountId: string, dueBy: string, fetcher: Fetch = fetch) =>
  send<Proposal>(fetcher, `${base(entityId)}/proposal?cashAccountId=${encodeURIComponent(cashAccountId)}&dueBy=${encodeURIComponent(dueBy)}`, { headers: headers(token) },
    'Unable to load the invoices due');

export type RunRequest = {
  runNumber: string; paymentDate: string; dueBy: string; cashAccountId: string; paymentMethod: string; note?: string;
  lines: Array<{ invoiceId: string; amount: string }>; idempotencyKey: string;
};

export const createPaymentRun = (token: string, entityId: string, body: RunRequest, fetcher: Fetch = fetch) =>
  send<PaymentRunDetail>(fetcher, base(entityId), { method: 'POST', headers: headers(token, true), body: JSON.stringify(body) }, 'Unable to save the payment run');

/** Changes a draft run: its date, method, note or the amounts to pay (a line left out is dropped). */
export const updatePaymentRun = (
  token: string, entityId: string, run: PaymentRun,
  change: { paymentDate?: string; paymentMethod?: string; note?: string | null; lines?: Array<{ invoiceId: string; amount: string }> },
  fetcher: Fetch = fetch,
) => send<PaymentRunDetail>(fetcher, `${base(entityId)}/${encodeURIComponent(run.id)}`,
  { method: 'PATCH', headers: headers(token, true), body: JSON.stringify({ expectedVersion: run.version, ...change }) }, 'Unable to save the payment run');

export const releasePaymentRun = (token: string, entityId: string, run: PaymentRun, rate: { exchangeRate?: string; exchangeRateId?: string }, fetcher: Fetch = fetch) =>
  send<PaymentRunDetail>(fetcher, `${base(entityId)}/${encodeURIComponent(run.id)}/release`,
    { method: 'POST', headers: headers(token, true), body: JSON.stringify({ expectedVersion: run.version, ...rate }) }, 'Unable to release the payment run');

export type AdviceResult = { run: PaymentRunDetail; queued: number; alreadySent: number; noAddress: string[] };

/**
 * Emails a payment advice to each supplier a released run paid that has an email address
 * (the invoices settled, the amount, and the account paid into). Suppliers already advised are skipped.
 */
export const emailPaymentAdvice = (token: string, entityId: string, run: PaymentRun, language: 'en' | 'ar', fetcher: Fetch = fetch) =>
  send<AdviceResult>(fetcher, `${base(entityId)}/${encodeURIComponent(run.id)}/advice-emails`,
    { method: 'POST', headers: headers(token, true), body: JSON.stringify({ language }) }, 'Unable to email the payment advice');

export const cancelPaymentRun = (token: string, entityId: string, run: PaymentRun, fetcher: Fetch = fetch) =>
  send<PaymentRunDetail>(fetcher, `${base(entityId)}/${encodeURIComponent(run.id)}/cancel`,
    { method: 'POST', headers: headers(token, true), body: JSON.stringify({ expectedVersion: run.version }) }, 'Unable to cancel the payment run');

// ---------- The new-run form ----------

export type RunForm = {
  runNumber: string; paymentDate: string; dueBy: string; cashAccountId: string; paymentMethod: string; note: string;
  /** Amount to pay per invoice id, as typed; an invoice not here (or blank) is not paid. */
  picks: Record<string, string>;
};

export const newRunForm = (today: string): RunForm => ({
  runNumber: `PR-${today}`, paymentDate: today, dueBy: today, cashAccountId: '', paymentMethod: 'BANK_TRANSFER', note: '', picks: {},
});

/** Every proposed invoice picked, for what is open on it. */
export const pickAll = (invoices: ProposedInvoice[]): Record<string, string> =>
  Object.fromEntries(invoices.map((i) => [i.invoiceId, amountString(scaledAmount(i.open))]));

/** The picked invoices with a positive amount, in the proposal's order. */
export function pickedLines(form: RunForm, invoices: ProposedInvoice[]): Array<{ invoiceId: string; amount: string }> {
  return invoices
    .map((i) => ({ invoiceId: i.invoiceId, amount: parseAmount(form.picks[i.invoiceId] ?? '') }))
    .filter((l): l is { invoiceId: string; amount: bigint } => l.amount !== null && l.amount > BigInt(0))
    .map((l) => ({ invoiceId: l.invoiceId, amount: amountString(l.amount) }));
}

/** The total picked and how many suppliers it pays. */
export function pickedTotals(form: RunForm, invoices: ProposedInvoice[]): { total: string; invoices: number; suppliers: number } {
  const lines = pickedLines(form, invoices);
  const supplierOf = new Map(invoices.map((i) => [i.invoiceId, i.supplier.id]));
  return {
    total: amountString(lines.reduce((sum, l) => sum + scaledAmount(l.amount), BigInt(0))),
    invoices: lines.length,
    suppliers: new Set(lines.map((l) => supplierOf.get(l.invoiceId))).size,
  };
}

/** What stops the run being saved, in words; null when it can be. */
export function runFormProblem(form: RunForm, invoices: ProposedInvoice[] | null, locale: Locale = 'en', /** The company numbers these left empty. */ numbered = false): Problem | null {
  const tr = (key: Parameters<typeof translate>[1], values?: Record<string, string | number>) => translate(locale, key, values);
  if (!form.runNumber.trim() && !numbered) return problemIn('number', tr('prun.problem.number'));
  if (!form.cashAccountId) return problemIn('account', tr('prun.problem.account'));
  if (!form.paymentDate) return problemIn('date', tr('prun.problem.date'));
  if (!invoices) return { text: tr('prun.problem.list') };
  for (const invoice of invoices) {
    const typed = (form.picks[invoice.invoiceId] ?? '').trim();
    if (!typed) continue;
    const amount = parseAmount(typed);
    if (amount === null || amount < BigInt(0)) return problemIn(`pay-${invoice.invoiceId}`, tr('prun.problem.amount', { invoice: invoice.invoiceNumber }));
    if (amount > scaledAmount(invoice.open)) return problemIn(`pay-${invoice.invoiceId}`, tr('prun.problem.overOpen', { invoice: invoice.invoiceNumber }));
  }
  if (pickedLines(form, invoices).length === 0) return { text: tr('prun.problem.none') };
  return null;
}

export function runRequest(form: RunForm, invoices: ProposedInvoice[], idempotencyKey: string): RunRequest {
  return {
    runNumber: form.runNumber.trim(), paymentDate: form.paymentDate, dueBy: form.dueBy, cashAccountId: form.cashAccountId,
    paymentMethod: form.paymentMethod, ...(form.note.trim() ? { note: form.note.trim() } : {}),
    lines: pickedLines(form, invoices), idempotencyKey,
  };
}

// ---------- Changing a draft run ----------

export type ChangeForm = { paymentDate: string; paymentMethod: string; note: string; amounts: Record<string, string> };

/** The draft run as it stands, to change. */
export const changeForm = (run: PaymentRunDetail): ChangeForm => ({
  paymentDate: run.paymentDate, paymentMethod: run.paymentMethod, note: run.note ?? '',
  amounts: Object.fromEntries(run.lines.map((l) => [l.invoiceId, amountString(scaledAmount(l.amount))])),
});

const keptLines = (form: ChangeForm, run: PaymentRunDetail) => run.lines
  .map((l) => ({ line: l, amount: parseAmount(form.amounts[l.invoiceId] ?? '') }))
  .filter((k): k is { line: RunLine; amount: bigint } => k.amount !== null && k.amount > BigInt(0));

/** What stops the change being saved, in words; null when it can be. A blank or zero amount drops the invoice. */
export function changeProblem(form: ChangeForm, run: PaymentRunDetail, locale: Locale = 'en'): Problem | null {
  if (!form.paymentDate) return problemIn('change-date', translate(locale, 'prun.problem.date'));
  for (const line of run.lines) {
    const typed = (form.amounts[line.invoiceId] ?? '').trim();
    if (!typed) continue;
    const amount = parseAmount(typed);
    if (amount === null || amount < BigInt(0)) return problemIn(`change-pay-${line.invoiceId}`, translate(locale, 'prun.problem.amount', { invoice: line.invoiceNumber }));
    if (amount > scaledAmount(line.open)) return problemIn(`change-pay-${line.invoiceId}`, translate(locale, 'prun.problem.overOpen', { invoice: line.invoiceNumber }));
  }
  if (keptLines(form, run).length === 0) return { text: translate(locale, 'prun.problem.keepOne') };
  return null;
}

/** The PATCH body: only what changed, the lines whenever an amount did. */
export function changeRequest(form: ChangeForm, run: PaymentRunDetail) {
  const lines = keptLines(form, run).map((k) => ({ invoiceId: k.line.invoiceId, amount: amountString(k.amount) }));
  const linesChanged = lines.length !== run.lines.length
    || lines.some((l) => scaledAmount(l.amount) !== scaledAmount(run.lines.find((r) => r.invoiceId === l.invoiceId)?.amount));
  const note = form.note.trim() || null;
  return {
    ...(form.paymentDate !== run.paymentDate ? { paymentDate: form.paymentDate } : {}),
    ...(form.paymentMethod !== run.paymentMethod ? { paymentMethod: form.paymentMethod } : {}),
    ...(note !== (run.note ?? null) ? { note } : {}),
    ...(linesChanged ? { lines } : {}),
  };
}

// ---------- A run's view ----------

/** The run's lines by supplier, each with its total: one payment per supplier when released. */
export function bySupplier(lines: RunLine[]): Array<{ supplier: Supplier; lines: RunLine[]; total: string; payment: RunLine['payment'] }> {
  const groups = new Map<string, { supplier: Supplier; lines: RunLine[] }>();
  for (const line of lines) {
    const group = groups.get(line.supplier.id) ?? { supplier: line.supplier, lines: [] };
    group.lines.push(line);
    groups.set(line.supplier.id, group);
  }
  return [...groups.values()].map((g) => ({
    ...g,
    total: amountString(g.lines.reduce((sum, l) => sum + scaledAmount(l.amount), BigInt(0))),
    payment: g.lines[0]?.payment ?? null,
  }));
}

export type RunAction = 'release' | 'change' | 'cancel';

/**
 * What the signed-in user may do with a run, and why release is held back when it is
 * (the preparer or an editor never releases; the API refuses it too).
 */
export function runActions(
  run: PaymentRun & { payees?: Payee[] }, userId: string | null, mayPrepare: boolean, mayRelease: boolean,
): { actions: RunAction[]; releaseBlocked: 'own' | 'edited' | 'bank' | null; bankSupplier?: string } {
  if (run.status !== 'DRAFT') return { actions: [], releaseBlocked: null };
  const actions: RunAction[] = [];
  let releaseBlocked: 'own' | 'edited' | 'bank' | null = null;
  // Whoever last changed where a supplier is paid does not release its payment.
  const ownBank = userId ? run.payees?.find((p) => p.bankChangedBy?.id === userId) : undefined;
  if (mayRelease) {
    if (userId && run.preparedBy.id === userId) releaseBlocked = 'own';
    else if (userId && (run.updatedBy?.id === userId || run.editedByIds?.includes(userId))) releaseBlocked = 'edited';
    else if (ownBank) releaseBlocked = 'bank';
    else actions.push('release');
  }
  if (mayPrepare) actions.push('change');
  if (mayPrepare || mayRelease) actions.push('cancel');
  return releaseBlocked === 'bank' && ownBank ? { actions, releaseBlocked, bankSupplier: ownBank.supplier.name } : { actions, releaseBlocked };
}

/** Days past due on a date (0 when not yet due). */
export function daysOverdue(dueDate: string, on: string): number {
  const days = Math.round((Date.parse(`${on}T00:00:00Z`) - Date.parse(`${dueDate}T00:00:00Z`)) / 86_400_000);
  return Number.isFinite(days) && days > 0 ? days : 0;
}

// ---------- The bank transfer list ----------

/** Suppliers the run pays that have no bank details, and those whose details changed lately. */
export function payeeWarnings(run: PaymentRunDetail, /** Whether the reader may see bank details. */ seesBank = true): { noBank: Payee[]; recent: Payee[] } {
  const payees = run.payees ?? [];
  return {
    noBank: run.status === 'CANCELLED' || !seesBank ? [] : payees.filter((p) => !p.bank?.iban && !p.bank?.accountNumber),
    recent: payees.filter((p) => p.bankChangedRecently),
  };
}

/** A cell a spreadsheet would read as a formula (=, +, -, @, tab, return first) is written with an apostrophe before it. */
const guard = (text: string) => (/^[=+\-@\t\r]/.test(text) ? `'${text}` : text);

/**
 * The run as a bank transfer list (CSV, one row per supplier), in the language: who is paid, where,
 * how much, and the reference to quote; a total row last.
 */
export function transferListCsv(run: PaymentRunDetail, locale: Locale = 'en'): string {
  const t = (key: Parameters<typeof translate>[1]) => translate(locale, key);
  const cell = (value: string | null | undefined) => {
    const text = guard(value ?? '');
    return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
  };
  const rows: Array<Array<string | null>> = [[
    t('prun.tl.code'), t('prun.tl.supplier'), t('prun.tl.holder'), t('prun.tl.bank'), t('prun.tl.iban'), t('prun.tl.number'), t('prun.tl.swift'),
    t('prun.tl.amount'), t('prun.tl.currency'), t('prun.tl.reference'),
  ]];
  for (const p of run.payees ?? []) {
    rows.push([
      p.supplier.code, p.supplier.name, p.bank?.accountName ?? '', p.bank?.bankName ?? '', p.bank?.iban ? formatIban(p.bank.iban) : '',
      p.bank?.accountNumber ?? '', p.bank?.swiftBic ?? '', p.amount, run.currency, p.payment?.number ?? run.runNumber,
    ]);
  }
  rows.push(['', t('prun.tl.total'), '', '', '', '', '', run.total, run.currency, run.runNumber]);
  return rows.map((r) => r.map(cell).join(',')).join('\r\n');
}

// ---------- Payment advice ----------

/** Whether a payee's advice is on its way or delivered (one that failed or was cancelled may be sent again). */
const advised = (p: Payee) => !!p.advice && (p.advice.status === 'PENDING' || p.advice.status === 'SENT');

/**
 * The payees of a released run by payment advice: those an advice would go to now, those already
 * advised, and those with no email address. Nothing for a run that is not released.
 */
export function adviceState(run: PaymentRunDetail): { ready: Payee[]; advised: Payee[]; noAddress: Payee[] } {
  const paid = run.status === 'RELEASED' ? (run.payees ?? []).filter((p) => p.payment) : [];
  return {
    ready: paid.filter((p) => !advised(p) && !!p.email?.trim()),
    advised: paid.filter(advised),
    noAddress: paid.filter((p) => !advised(p) && !p.email?.trim()),
  };
}
