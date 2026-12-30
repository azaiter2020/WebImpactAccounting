/**
 * Paying back what is left on a customer's account (unapplied cash, or a credit
 * note's credit), or getting back what is left on a supplier's, through one of the
 * company's cash or bank accounts in the credit's currency.
 * API: GET/POST /entities/:id/ar-refunds|ap-refunds.
 */
import { apiErrorOf } from './api-error';
import { amountString, formatAmount, parseAmount } from './amounts';
import { rateProblem, statedRate, noRate, type CashAccount, type Kind, type RateField } from './ar-ap';
import { translate, type Locale } from './i18n';
import { problemIn, type Problem } from './form-problem';

type Fetch = typeof fetch;

/** What a refund is paid from: a receipt's (payment's) unapplied cash or a credit note's credit, and what it has left. */
export type RefundSource = { type: 'SETTLEMENT' | 'CREDIT_NOTE'; id: string; number: string; date: string; currency: string; available: string };

export type Refund = {
  id: string; number: string; date: string; amount: string; currency: string; exchangeRate: string | null;
  creditFunc: string; realizedFx: string; reference: string | null; journalId: string | null;
  partyId: string; partyName: string; cashAccount: string;
  sourceType: 'SETTLEMENT' | 'CREDIT_NOTE'; sourceId: string; sourceNumber: string;
};

export type RefundForm = { cashAccountId: string; refundNumber: string; date: string; amount: string; rate: RateField; reference: string };

const base = (entityId: string, kind: Kind) => `/api/v1/entities/${encodeURIComponent(entityId)}/${kind}-refunds`;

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

export async function listRefunds(token: string, entityId: string, kind: Kind, sourceId: string, fetcher: Fetch = fetch): Promise<Refund[]> {
  const response = await fetcher(`${base(entityId, kind)}?sourceId=${encodeURIComponent(sourceId)}`, {
    headers: { Authorization: `Bearer ${token}` }, cache: 'no-store',
  });
  if (!response.ok) throw await failure(response, 'Unable to load the refunds');
  return (await response.json()).refunds;
}

/** One refund as GET ar-refunds|ap-refunds/:id gives it, for its printed voucher. */
export type RefundDetail = Omit<Refund, 'journalId' | 'partyId' | 'partyName'> & {
  journalNumber: string | null; party: { id: string; code: string; name: string; nameAr: string | null };
  createdByName: string | null; createdAt: string;
};

export async function getRefund(token: string, entityId: string, kind: Kind, id: string, fetcher: Fetch = fetch): Promise<RefundDetail> {
  const response = await fetcher(`${base(entityId, kind)}/${encodeURIComponent(id)}`, { headers: { Authorization: `Bearer ${token}` }, cache: 'no-store' });
  if (!response.ok) throw await failure(response, 'Unable to load the refund');
  return response.json() as Promise<RefundDetail>;
}

export async function createRefund(token: string, entityId: string, kind: Kind, body: ReturnType<typeof refundRequest>, fetcher: Fetch = fetch) {
  const response = await fetcher(base(entityId, kind), {
    method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  if (!response.ok) throw await failure(response, 'Unable to record the refund');
  return response.json() as Promise<{ id: string; number?: string; refunded: string; realizedFx: string; journalId: string; exchangeRate: string }>;
}

/** The cash and bank accounts a refund of `source` can go through: active, in its currency. */
export const refundAccounts = (source: RefundSource, accounts: CashAccount[]) =>
  accounts.filter((a) => a.isActive && a.currency === source.currency);

/** A new refund of all that is left, today (or the source's date if later), through the only account that fits if there is one. */
export function newRefundForm(source: RefundSource, accounts: CashAccount[], today: string): RefundForm {
  const fits = refundAccounts(source, accounts);
  return {
    cashAccountId: fits.length === 1 ? fits[0]!.id : '', refundNumber: '', date: today > source.date ? today : source.date,
    amount: amountString(parseAmount(source.available) ?? BigInt(0)), rate: noRate(), reference: '',
  };
}

/** What stops the refund being sent, in the reader's language; checked before the API sees it. */
export function refundProblem(form: RefundForm, source: RefundSource, accounts: CashAccount[], baseCurrency: string, locale: Locale = 'en', /** The company numbers these left empty. */ numbered = false): Problem | null {
  const T = (key: Parameters<typeof translate>[1], vars: Record<string, string | number> = {}) => translate(locale, key, vars);
  if (!refundAccounts(source, accounts).some((a) => a.id === form.cashAccountId)) return problemIn('cash', T('refund.needAccount', { currency: source.currency }));
  if (!form.refundNumber.trim() && !numbered) return problemIn('number', T('refund.needNumber'));
  if (!/^\d{4}-\d{2}-\d{2}$/.test(form.date)) return problemIn('date', T('refund.needDate'));
  if (form.date < source.date) return problemIn('date', T('err.refund_too_early', { number: source.number, date: source.date }));
  const amount = parseAmount(form.amount);
  if (amount === null || amount <= BigInt(0)) return problemIn('amount', T('refund.needAmount'));
  if (amount > (parseAmount(source.available) ?? BigInt(0))) {
    return problemIn('amount', T('err.refund_exceeds_available', { number: source.number, available: formatAmount(source.available) }));
  }
  return rateProblem(form.rate, source.currency, baseCurrency, true, locale);
}

export function refundRequest(form: RefundForm, source: RefundSource, baseCurrency: string, idempotencyKey: string) {
  return {
    sourceType: source.type, sourceId: source.id, cashAccountId: form.cashAccountId, refundNumber: form.refundNumber.trim(),
    date: form.date, amount: amountString(parseAmount(form.amount) ?? BigInt(0)), ...statedRate(form.rate, source.currency, baseCurrency),
    ...(form.reference.trim() ? { reference: form.reference.trim() } : {}), idempotencyKey,
  };
}
