/**
 * The cheque register (API GET /entities/:id/cheques/received|issued?from=&to=): receipts or payments
 * by cheque whose cheque is drawn for a date in the window, earliest first, with each currency's total.
 */
import { readApiError } from './api-error';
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
};
export type ChequeRegister = { kind: ChequeKind; from: string; to: string; cheques: Cheque[]; totals: Array<{ currency: string; count: number; amount: string }> };

export async function getCheques(token: string | null, entityId: string, kind: ChequeKind, from: string, to: string, fetcher: Fetch = fetch): Promise<ChequeRegister> {
  const query = new globalThis.URLSearchParams({ from, to });
  const response = await fetcher(`/api/v1/entities/${encodeURIComponent(entityId)}/cheques/${kind}?${query}`, {
    headers: token ? { Authorization: `Bearer ${token}` } : {}, cache: 'no-store',
  });
  if (!response.ok) throw await readApiError(response, 'Unable to load the cheques');
  return response.json() as Promise<ChequeRegister>;
}

export type ChequeBounce = { date: string; reason: string };
export type BounceDone = { id: string; number: string; receiptId: string; bouncedOn: string; journalId: string; reopened: Array<{ invoiceId: string; invoiceNumber: string; amount: string }> };

/** What stops a bounce being recorded, or null: a day, not before the receipt's. */
export function bounceProblem(form: ChequeBounce, receiptDate: string): MessageKey | null {
  if (!form.date) return 'chq.bounceNeedsDate';
  if (form.date < receiptDate) return 'chq.bounceEarly';
  return null;
}

/** Record that a customer's cheque came back unpaid: the receipt is reversed that day and its invoices open again. */
export async function bounceCheque(token: string, entityId: string, receiptId: string, form: ChequeBounce, idempotencyKey: string, fetcher: Fetch = fetch): Promise<BounceDone> {
  const response = await fetcher(`/api/v1/entities/${encodeURIComponent(entityId)}/ar-receipts/${encodeURIComponent(receiptId)}/bounce`, {
    method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ date: form.date, ...(form.reason.trim() ? { reason: form.reason.trim() } : {}), idempotencyKey }),
  });
  if (!response.ok) throw await readApiError(response, 'Unable to record the bounced cheque');
  return response.json() as Promise<BounceDone>;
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
  dueDate: string; chequeNumber: string; bank: string; party: string; document: string; date: string; amount: string; currency: string; account: string; bounced: string;
}, arabic = false): string {
  return toCsv([
    [headings.dueDate, headings.chequeNumber, headings.bank, headings.party, headings.document, headings.date, headings.amount, headings.currency, headings.account, headings.bounced],
    ...register.cheques.map((c) => [
      c.dueDate, asText(c.chequeNumber), asText(c.bank ?? ''), asText(`${c.party.code} ${arabic && c.party.nameAr ? c.party.nameAr : c.party.name}`),
      asText(c.documentNumber), c.documentDate, c.amount, c.currency, asText(c.cashAccount ? `${c.cashAccount.code} ${c.cashAccount.name}` : ''), c.bouncedOn ?? '',
    ]),
  ]);
}
