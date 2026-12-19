/**
 * Using what is left on a customer's or supplier's account (a receipt's or payment's
 * unapplied cash, or a credit note's credit) against one of their open invoices later.
 * API: GET/POST /entities/:id/ar-applications|ap-applications.
 */
import { apiErrorOf } from './api-error';
import { amountString, formatAmount, parseAmount } from './amounts';
import type { Kind } from './ar-ap';
import type { MessageKey } from './i18n';

type Fetch = typeof fetch;

export type AvailableCredit = {
  type: 'RECEIPT' | 'PAYMENT' | 'CREDIT_NOTE';
  id: string;
  number: string;
  date: string;
  currency: string;
  rate: string;
  available: string;
};

export type ApplicationForm = { creditId: string; amount: string; date: string };

const base = (entityId: string, kind: Kind) => `/api/v1/entities/${encodeURIComponent(entityId)}/${kind}-applications`;

async function failure(response: Response, fallback: string): Promise<Error> {
  try {
    const body = await response.json();
    const message = body?.issues?.[0]?.message ?? body?.error;
    if (typeof message === 'string') return apiErrorOf(body, message);
  } catch {
    // Not JSON: use the fallback.
  }
  return new Error(fallback);
}

export async function listAvailableCredits(token: string, entityId: string, kind: Kind, invoiceId: string, fetcher: Fetch = fetch): Promise<AvailableCredit[]> {
  const response = await fetcher(`${base(entityId, kind)}/available?invoiceId=${encodeURIComponent(invoiceId)}`, {
    headers: { Authorization: `Bearer ${token}` }, cache: 'no-store',
  });
  if (!response.ok) throw await failure(response, 'Unable to load the credits');
  return (await response.json()).credits;
}

export async function applyCredit(token: string, entityId: string, kind: Kind, body: ReturnType<typeof applicationRequest>, fetcher: Fetch = fetch) {
  const response = await fetcher(base(entityId, kind), {
    method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  if (!response.ok) throw await failure(response, 'Unable to apply the credit');
  return response.json() as Promise<{ applied: string; realizedFx: string; journalId: string | null }>;
}

/** The later of two ISO days. */
const later = (a: string, b: string) => (a > b ? a : b);

/** A new application of `credit`: as much as both allow, today or the later document's date if that is later. */
export function newApplicationForm(credit: AvailableCredit, invoice: { open: string; invoiceDate: string }, today: string): ApplicationForm {
  const available = parseAmount(credit.available) ?? BigInt(0);
  const open = parseAmount(invoice.open) ?? BigInt(0);
  return { creditId: credit.id, amount: amountString(available < open ? available : open), date: later(today, later(credit.date, invoice.invoiceDate)) };
}

/** What stops the application being sent, checked before the API sees it. */
export function applicationProblem(form: ApplicationForm, credit: AvailableCredit | undefined, invoice: { open: string; invoiceDate: string }):
  { key: MessageKey; params?: Record<string, string> } | null {
  if (!credit) return { key: 'apl.needCredit' };
  const amount = parseAmount(form.amount);
  if (amount === null || amount <= BigInt(0)) return { key: 'apl.needAmount' };
  if (amount > (parseAmount(credit.available) ?? BigInt(0))) {
    return { key: 'err.application_exceeds_available', params: { number: credit.number, available: formatAmount(credit.available) } };
  }
  if (amount > (parseAmount(invoice.open) ?? BigInt(0))) return { key: 'apl.overOpen', params: { open: formatAmount(invoice.open) } };
  const earliest = later(credit.date, invoice.invoiceDate);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(form.date)) return { key: 'apl.needDate' };
  if (form.date < earliest) return { key: 'err.application_too_early', params: { date: earliest } };
  return null;
}

export function applicationRequest(form: ApplicationForm, credit: AvailableCredit, invoiceId: string, idempotencyKey: string) {
  return {
    sourceType: credit.type === 'CREDIT_NOTE' ? 'CREDIT_NOTE' as const : 'SETTLEMENT' as const,
    sourceId: credit.id, invoiceId, amount: amountString(parseAmount(form.amount) ?? BigInt(0)), date: form.date, idempotencyKey,
  };
}
