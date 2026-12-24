/**
 * Transfers between the company's own cash and bank accounts: cash banked, a
 * bank topping up petty cash. Both accounts are in one currency; in a foreign
 * currency the transfer states its rate (offered, never filled in).
 */
import { readApiError } from './api-error';
import { amountString, parseAmount } from './amounts';
import { noRate, statedRate, type CashAccount, type RateField, type StatedRate } from './ar-ap';

type Fetch = typeof fetch;

export type CashTransfer = {
  id: string; number: string; date: string; amount: string; currency: string; exchangeRate: string;
  reference: string | null; description: string | null; journalId: string | null;
  from: { id: string; code: string; name: string }; to: { id: string; code: string; name: string };
  createdBy: string; createdAt: string;
  /** Who recorded it, by name (absent from older replies). */
  createdByName?: string | null;
  /** A cheque deposit (GET of one transfer): the customers' cheques paid in. Empty for any other transfer. */
  cheques?: DepositedCheque[];
};

export type DepositedCheque = {
  receiptId: string; receiptNumber: string; receiptDate: string; chequeNumber: string; bank: string | null; dueDate: string; amount: string;
  /** The day it came back unpaid, after the deposit. */
  bouncedOn: string | null;
  customer: { id: string; code: string; name: string; nameAr: string | null };
};

export type TransferForm = {
  fromAccountId: string; toAccountId: string; transferNumber: string; transferDate: string;
  amount: string; reference: string; rate: RateField;
};

export type TransferProblem = 'from' | 'to' | 'same' | 'currency' | 'number' | 'amount' | 'date' | 'rate';

export const newTransferForm = (today: string): TransferForm => ({
  fromAccountId: '', toAccountId: '', transferNumber: '', transferDate: today, amount: '', reference: '', rate: noRate(),
});

/** The currency a transfer moves in: the sending account's ('' until one is chosen). */
export const transferCurrency = (form: TransferForm, accounts: CashAccount[]) =>
  accounts.find((a) => a.id === form.fromAccountId)?.currency ?? '';

/** What stops the form being sent, checked in the order the fields appear. */
export function transferProblem(form: TransferForm, accounts: CashAccount[], baseCurrency: string, /** The company numbers transfers left empty. */ numbered = false): TransferProblem | null {
  const from = accounts.find((a) => a.id === form.fromAccountId);
  const to = accounts.find((a) => a.id === form.toAccountId);
  if (!from) return 'from';
  if (!to) return 'to';
  if (from.id === to.id) return 'same';
  if (from.currency !== to.currency) return 'currency';
  if (!form.transferNumber.trim() && !numbered) return 'number';
  if (!/^\d{4}-\d{2}-\d{2}$/.test(form.transferDate)) return 'date';
  const amount = parseAmount(form.amount);
  if (amount === null || amount <= BigInt(0)) return 'amount';
  if (from.currency !== baseCurrency && !statedRate(form.rate, from.currency, baseCurrency).exchangeRate) return 'rate';
  return null;
}

/** The request body for a checked form. */
export function transferRequest(form: TransferForm, accounts: CashAccount[], baseCurrency: string, idempotencyKey: string) {
  const reference = form.reference.trim();
  const rate: StatedRate = statedRate(form.rate, transferCurrency(form, accounts), baseCurrency);
  return {
    fromAccountId: form.fromAccountId,
    toAccountId: form.toAccountId,
    transferNumber: form.transferNumber.trim(),
    transferDate: form.transferDate,
    amount: amountString(parseAmount(form.amount)!),
    ...rate,
    ...(reference ? { reference } : {}),
    idempotencyKey,
  };
}

const base = (entityId: string) => `/api/v1/entities/${encodeURIComponent(entityId)}`;
const headers = (token: string, json = false): Record<string, string> =>
  ({ ...(json ? { 'Content-Type': 'application/json' } : {}), Authorization: `Bearer ${token}` });

export async function createTransfer(
  token: string, entityId: string, body: ReturnType<typeof transferRequest>, fetcher: Fetch = fetch,
): Promise<{ id: string; number?: string; journalId: string; exchangeRate: string }> {
  const response = await fetcher(`${base(entityId)}/cash-transfers`, { method: 'POST', headers: headers(token, true), body: JSON.stringify(body) });
  if (!response.ok) throw await readApiError(response, 'Unable to record the transfer');
  return response.json();
}

export async function listTransfers(token: string, entityId: string, fetcher: Fetch = fetch): Promise<CashTransfer[]> {
  const response = await fetcher(`${base(entityId)}/cash-transfers?limit=20`, { headers: headers(token), cache: 'no-store' });
  if (!response.ok) throw await readApiError(response, 'Unable to load the transfers');
  return ((await response.json()) as { transfers: CashTransfer[] }).transfers;
}

export async function getTransfer(token: string, entityId: string, id: string, fetcher: Fetch = fetch): Promise<CashTransfer> {
  const response = await fetcher(`${base(entityId)}/cash-transfers/${encodeURIComponent(id)}`, { headers: headers(token), cache: 'no-store' });
  if (!response.ok) throw await readApiError(response, 'Unable to load the transfer');
  return response.json();
}
