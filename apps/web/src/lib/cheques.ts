/**
 * The cheque register (API GET /entities/:id/cheques/received|issued?from=&to=): receipts or payments
 * by cheque whose cheque is drawn for a date in the window, earliest first, with each currency's total.
 */
import { readApiError } from './api-error';
import { amountString, parseAmount } from './amounts';
import type { MessageKey } from './i18n';
import { toCsv } from './reports';

type Fetch = typeof fetch;
export type ChequeKind = 'received' | 'issued';

export type Cheque = {
  documentId: string; documentNumber: string; documentDate: string; dueDate: string; postDated: boolean;
  chequeNumber: string; bank: string | null;
  party: { id: string; code: string; name: string; nameAr: string | null };
  amount: string; currency: string;
  cashAccount: { id: string; code: string; name: string } | null;
  /** A received cheque that came back unpaid: the day (it is left out of the totals). */
  bouncedOn?: string | null;
  /** A received cheque paid into the bank: the deposit (a transfer), its day and the account. */
  deposit?: { id: string; number: string; date: string; account: { id: string; code: string; name: string } } | null;
  /** The date of the bank statement line it was matched to in bank reconciliation (for a deposited cheque, its deposit's). */
  clearedOn?: string | null;
};
export type ChequeRegister = {
  kind: ChequeKind; from: string; to: string; cheques: Cheque[];
  /** Per currency, bounced cheques left out; outstanding: neither cleared nor bounced. */
  totals: Array<{ currency: string; count: number; amount: string; outstandingCount?: number; outstandingAmount?: string }>;
};

/** Neither cleared at the bank nor bounced. */
export const chequeOutstanding = (c: Cheque) => !c.bouncedOn && !c.clearedOn;

export async function getCheques(token: string | null, entityId: string, kind: ChequeKind, from: string, to: string, fetcher: Fetch = fetch): Promise<ChequeRegister> {
  const query = new globalThis.URLSearchParams({ from, to });
  const response = await fetcher(`/api/v1/entities/${encodeURIComponent(entityId)}/cheques/${kind}?${query}`, {
    headers: token ? { Authorization: `Bearer ${token}` } : {}, cache: 'no-store',
  });
  if (!response.ok) throw await readApiError(response, 'Unable to load the cheques');
  return response.json() as Promise<ChequeRegister>;
}

export type ChequeBounce = { date: string; reason: string };
export type BounceDone = { id: string; number: string; receiptId?: string; paymentId?: string; bouncedOn: string; journalId: string; reopened: Array<{ invoiceId: string; invoiceNumber: string; amount: string }> };

/** The words for a customer's bounced cheque (ar) or a cancelled cheque of the company's (ap). */
export const RETURN_WORDS = {
  ar: {
    open: 'chq.bounce', title: 'chq.bounceTitle', text: 'chq.bounceText', date: 'chq.bounceDate', save: 'chq.bounceSave', done: 'chq.bounceDone',
    state: 'chq.bounced', stateOn: 'chq.bouncedOn', needsDate: 'chq.bounceNeedsDate', early: 'chq.bounceEarly', fail: 'fail.bounceCheque',
  },
  ap: {
    open: 'chq.void', title: 'chq.voidTitle', text: 'chq.voidText', date: 'chq.voidDate', save: 'chq.voidSave', done: 'chq.voidDone',
    state: 'chq.voided', stateOn: 'chq.voidedOn', needsDate: 'chq.voidNeedsDate', early: 'chq.voidEarly', fail: 'fail.voidCheque',
  },
} as const satisfies Record<'ar' | 'ap', Record<string, MessageKey>>;

/** What stops a bounce (cancellation) being recorded, or null: a day, not before the document's. */
export function bounceProblem(form: ChequeBounce, documentDate: string, kind: 'ar' | 'ap' = 'ar'): MessageKey | null {
  if (!form.date) return RETURN_WORDS[kind].needsDate;
  if (form.date < documentDate) return RETURN_WORDS[kind].early;
  return null;
}

/**
 * Record that a customer's cheque came back unpaid (ar), or cancel a cheque the company issued (ap):
 * the receipt (payment) is reversed that day and its invoices open again.
 */
export async function bounceCheque(token: string, entityId: string, documentId: string, form: ChequeBounce, idempotencyKey: string, fetcher: Fetch = fetch, kind: 'ar' | 'ap' = 'ar'): Promise<BounceDone> {
  const path = kind === 'ar' ? `ar-receipts/${encodeURIComponent(documentId)}/bounce` : `ap-payments/${encodeURIComponent(documentId)}/void`;
  const response = await fetcher(`/api/v1/entities/${encodeURIComponent(entityId)}/${path}`, {
    method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ date: form.date, ...(form.reason.trim() ? { reason: form.reason.trim() } : {}), idempotencyKey }),
  });
  if (!response.ok) throw await readApiError(response, 'Unable to record the bounced cheque');
  return response.json() as Promise<BounceDone>;
}

/** A received cheque that can be paid into the bank today: not bounced, not deposited, and due. */
export const depositable = (c: Cheque, today: string) => !c.bouncedOn && !c.deposit && !!c.cashAccount && chequeDue(c, today);

/** Cheques chosen for one deposit: held in one account and currency (that account and currency), or null when mixed or none. */
export function depositHolding(cheques: Cheque[]): { accountId: string; currency: string; total: string } | null {
  const first = cheques[0];
  if (!first?.cashAccount) return null;
  if (cheques.some((c) => c.cashAccount?.id !== first.cashAccount!.id || c.currency !== first.currency)) return null;
  const total = cheques.reduce((sum, c) => sum + (parseAmount(c.amount) ?? BigInt(0)), BigInt(0));
  return { accountId: first.cashAccount.id, currency: first.currency, total: amountString(total) };
}

export type ChequeDeposit = { toAccountId: string; depositNumber: string; date: string; reference: string };

/** What stops a deposit being made, or null. */
export function depositFormProblem(form: ChequeDeposit, cheques: Cheque[], /** The company numbers these left empty. */ numbered = false): MessageKey | null {
  if (!form.toAccountId) return 'chq.depositNeedsAccount';
  if (!form.depositNumber.trim() && !numbered) return 'chq.depositNeedsNumber';
  if (!form.date) return 'chq.depositNeedsDate';
  if (cheques.some((c) => c.dueDate > form.date)) return 'chq.depositNotDue';
  return null;
}

/** Pay the chosen received cheques into a bank account as one transfer. */
export async function depositCheques(token: string, entityId: string, receiptIds: string[], form: ChequeDeposit, idempotencyKey: string, fetcher: Fetch = fetch) {
  const response = await fetcher(`/api/v1/entities/${encodeURIComponent(entityId)}/cheques/deposit`, {
    method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      receiptIds, toAccountId: form.toAccountId, depositNumber: form.depositNumber.trim(), date: form.date,
      ...(form.reference.trim() ? { reference: form.reference.trim() } : {}), idempotencyKey,
    }),
  });
  if (!response.ok) throw await readApiError(response, 'Unable to deposit the cheques');
  return response.json() as Promise<{ id: string; journalId: string; amount: string; currency: string; count: number }>;
}

/** A cheque in words: "No. 100234, Bank Audi, dated 2027-01-15". */
export function chequeText(cheque: { number: string; bank: string | null; dueDate: string | null }, t: (key: MessageKey, vars?: Record<string, string>) => string): string {
  return [t('chq.no', { number: cheque.number }), cheque.bank, cheque.dueDate ? t('chq.dated', { date: cheque.dueDate }) : null].filter(Boolean).join(t('chq.sep'));
}

/** The window the register opens on: the first of this month to the end of the next. */
export function chequeWindow(today: string): { from: string; to: string } {
  const [y, m] = today.split('-').map(Number) as [number, number];
  const end = new Date(Date.UTC(y, m + 1, 0)); // day 0 of the month after next = last day of next month
  return { from: `${today.slice(0, 7)}-01`, to: end.toISOString().slice(0, 10) };
}

/** Whether a cheque's date has come by the given day (it can be banked). */
export const chequeDue = (cheque: Pick<Cheque, 'dueDate'>, today: string) => cheque.dueDate <= today;

const asText = (v: string) => (/^[=+\-@\t\r]/.test(v) ? `'${v}` : v);

export function chequesCsv(register: ChequeRegister, headings: {
  dueDate: string; chequeNumber: string; bank: string; party: string; document: string; date: string; amount: string; currency: string; account: string; bounced: string; deposited: string; cleared: string;
}, arabic = false): string {
  return toCsv([
    [headings.dueDate, headings.chequeNumber, headings.bank, headings.party, headings.document, headings.date, headings.amount, headings.currency, headings.account, headings.bounced, headings.deposited, headings.cleared],
    ...register.cheques.map((c) => [
      c.dueDate, asText(c.chequeNumber), asText(c.bank ?? ''), asText(`${c.party.code} ${arabic && c.party.nameAr ? c.party.nameAr : c.party.name}`),
      asText(c.documentNumber), c.documentDate, c.amount, c.currency, asText(c.cashAccount ? `${c.cashAccount.code} ${c.cashAccount.name}` : ''), c.bouncedOn ?? '',
      c.deposit ? asText(`${c.deposit.date} ${c.deposit.account.code} ${c.deposit.number}`) : '',
      c.clearedOn ?? '',
    ]),
  ]);
}
