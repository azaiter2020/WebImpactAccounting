import { readApiError } from './api-error';
import { parseAmount } from './amounts';
import { canTakePostings, type Account } from './fx-revaluation';

/**
 * Landed costs (IAS 2.10-11): freight, duties and other costs of bringing goods
 * in, spread over goods receipts by value or quantity. The share for goods still
 * in stock raises their cost; the share for goods already gone is cost of sales.
 * API: /entities/:id/landed-costs.
 */

export type LandedReceipt = {
  id: string; movementNumber: string; movementDate: string; itemCode: string; itemName: string; itemNameAr: string | null;
  warehouseCode: string; quantity: string; value: string; landed: string;
};

export type LandedCostLine = {
  receiptId: string; movementNumber: string; movementDate: string; itemCode: string; itemName: string | null; itemNameAr: string | null;
  warehouseCode: string; allocated: string; toStock: string; toCostOfSales: string;
};

export type LandedCost = {
  id: string | null; landedCostNumber: string; landedCostDate: string; method: 'VALUE' | 'QUANTITY';
  amount: string; toStock: string; toCostOfSales: string; description: string;
  clearingAccount: { id: string; code: string; name: string; nameAr: string | null };
  journalId: string | null; journalNumber: string | null; receipts: LandedCostLine[];
};

export type LandedCostForm = {
  landedCostNumber: string; landedCostDate: string; description: string; amount: string;
  method: 'VALUE' | 'QUANTITY'; clearingAccountId: string; receiptIds: string[];
};
export type LandedCostProblem = 'number' | 'date' | 'description' | 'amount' | 'account' | 'receipts' | 'beforeReceipt';

export function landedCostForm(today: string): LandedCostForm {
  return { landedCostNumber: '', landedCostDate: today, description: '', amount: '', method: 'VALUE', clearingAccountId: '', receiptIds: [] };
}

/** The request to send, or the first thing missing or wrong. Never dated before a chosen receipt. */
export function landedCostRequest(form: LandedCostForm, receipts: LandedReceipt[], idempotencyKey: string, dryRun: boolean, /** The company numbers these left empty. */ numbered = false):
  { body: Record<string, unknown> } | { problem: LandedCostProblem } {
  if (!form.landedCostNumber.trim() && !numbered && !dryRun) return { problem: 'number' };
  if (!/^\d{4}-\d{2}-\d{2}$/.test(form.landedCostDate)) return { problem: 'date' };
  if (!form.description.trim()) return { problem: 'description' };
  const amount = form.amount.trim();
  const scaled = /^\d+(\.\d{1,4})?$/.test(amount) ? parseAmount(amount) : null;
  if (scaled === null || scaled <= BigInt(0)) return { problem: 'amount' };
  if (!form.clearingAccountId) return { problem: 'account' };
  if (form.receiptIds.length === 0) return { problem: 'receipts' };
  if (receipts.some((r) => form.receiptIds.includes(r.id) && r.movementDate > form.landedCostDate)) return { problem: 'beforeReceipt' };
  return {
    body: {
      landedCostNumber: form.landedCostNumber.trim(), landedCostDate: form.landedCostDate, description: form.description.trim(), amount,
      method: form.method, clearingAccountId: form.clearingAccountId, receiptIds: form.receiptIds, idempotencyKey,
      ...(dryRun ? { dryRun: true } : {}),
    },
  };
}

type AccountChoice = Account & { isControlAccount?: boolean };

/**
 * Accounts the charge may come off: where the freight or duty invoice was booked, a liability
 * (a clearing or accrual account) or an expense, never a control account, open on the date.
 */
export function clearingAccounts<A extends AccountChoice>(accounts: A[], onDate: string, keepId?: string): A[] {
  return accounts.filter((a) => (['LIABILITY', 'EXPENSE'].includes(a.accountType) && !a.isControlAccount && canTakePostings(a, onDate))
    || (Boolean(keepId) && a.id === keepId));
}

type Fetch = typeof fetch;
const base = (entityId: string) => `/api/v1/entities/${encodeURIComponent(entityId)}/landed-costs`;
const headers = (token: string | null, json = false): Record<string, string> =>
  ({ ...(json ? { 'Content-Type': 'application/json' } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}) });

export async function listLandedCosts(token: string | null, entityId: string, fetcher: Fetch = fetch): Promise<LandedCost[]> {
  const response = await fetcher(base(entityId), { headers: headers(token), cache: 'no-store' });
  if (!response.ok) throw await readApiError(response, 'Unable to load the landed costs');
  return ((await response.json()) as { landedCosts: LandedCost[] }).landedCosts;
}

/** Goods receipts dated between the two days (either may be blank), newest first. */
export async function listLandedReceipts(token: string | null, entityId: string, fromDate: string, toDate: string, fetcher: Fetch = fetch): Promise<LandedReceipt[]> {
  const q = new globalThis.URLSearchParams();
  if (fromDate) q.set('fromDate', fromDate);
  if (toDate) q.set('toDate', toDate);
  const response = await fetcher(`${base(entityId)}/receipts${q.size ? `?${q.toString()}` : ''}`, { headers: headers(token), cache: 'no-store' });
  if (!response.ok) throw await readApiError(response, 'Unable to load the goods receipts');
  return ((await response.json()) as { receipts: LandedReceipt[] }).receipts;
}

/** Works the split out (dryRun) or posts the landed cost. */
export async function postLandedCost(token: string | null, entityId: string, body: Record<string, unknown>, fetcher: Fetch = fetch): Promise<LandedCost> {
  const response = await fetcher(base(entityId), { method: 'POST', headers: headers(token, true), body: JSON.stringify(body) });
  if (!response.ok) throw await readApiError(response, body['dryRun'] ? 'Unable to work out the landed cost' : 'Unable to post the landed cost');
  return (await response.json()) as LandedCost;
}
