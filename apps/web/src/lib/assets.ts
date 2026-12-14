/**
 * Fixed asset categories, registering an asset, and the register against the
 * general ledger (GET /entities/:entityId/asset-reconciliation).
 */
import type { ReconciliationEntry } from './reconciliation';

type Fetch = typeof fetch;
const base = (entityId: string) => `/api/v1/entities/${encodeURIComponent(entityId)}`;
const headers = (token: string | null, json = false): Record<string, string> => ({
  ...(token ? { Authorization: `Bearer ${token}` } : {}),
  ...(json ? { 'Content-Type': 'application/json' } : {}),
});

async function failure(response: Response, fallback: string): Promise<Error> {
  const body = await response.json().catch(() => null);
  const message = body?.issues?.[0]?.message ?? body?.error;
  return new Error(typeof message === 'string' ? message : fallback);
}

export const DEPRECIATION_METHODS = ['STRAIGHT_LINE', 'DECLINING_BALANCE', 'UNITS_OF_PRODUCTION'] as const;
export type DepreciationMethod = (typeof DEPRECIATION_METHODS)[number];

export type AssetCategory = {
  id: string;
  code: string;
  name: string;
  depreciation_method: DepreciationMethod;
  useful_life_months: number;
  declining_balance_factor: string | null;
  asset_account_id: string | null;
  accumulated_depreciation_account_id: string | null;
  depreciation_expense_account_id: string | null;
  /** Gain or loss on disposal; needed before an asset of the category is disposed of. */
  disposal_account_id: string | null;
  is_active: boolean;
};

/** The account type each category account takes (the API checks the same): accumulated depreciation is a contra-asset. */
export const CATEGORY_ACCOUNT_TYPES = {
  assetAccountId: 'ASSET', accumulatedDepreciationAccountId: 'ASSET', depreciationExpenseAccountId: 'EXPENSE',
} as const;

export type CategoryForm = {
  code: string;
  name: string;
  depreciationMethod: DepreciationMethod;
  usefulLifeMonths: string;
  decliningBalanceFactor: string;
  assetAccountId: string;
  accumulatedDepreciationAccountId: string;
  depreciationExpenseAccountId: string;
  /** Optional: gain or loss on disposal (revenue or expense). */
  disposalAccountId: string;
};

export const blankCategory = (): CategoryForm => ({
  code: '', name: '', depreciationMethod: 'STRAIGHT_LINE', usefulLifeMonths: '', decliningBalanceFactor: '2',
  assetAccountId: '', accumulatedDepreciationAccountId: '', depreciationExpenseAccountId: '', disposalAccountId: '',
});

export type CategoryProblem = 'code' | 'name' | 'life' | 'factor' | 'accounts' | 'sameAccount';

/**
 * The category to send, or the first problem. All three accounts are asked
 * for: without them its assets can neither be acquired nor depreciated.
 */
export function categoryRequest(form: CategoryForm): { body: Record<string, unknown> } | { problem: CategoryProblem } {
  if (!form.code.trim()) return { problem: 'code' };
  if (!form.name.trim()) return { problem: 'name' };
  const life = Number(form.usefulLifeMonths);
  if (!/^\d+$/.test(form.usefulLifeMonths.trim()) || life <= 0) return { problem: 'life' };
  const declining = form.depreciationMethod === 'DECLINING_BALANCE';
  const factor = Number(form.decliningBalanceFactor);
  if (declining && (!(factor > 0) || factor > 10)) return { problem: 'factor' };
  if (!form.assetAccountId || !form.accumulatedDepreciationAccountId || !form.depreciationExpenseAccountId) return { problem: 'accounts' };
  if (form.assetAccountId === form.accumulatedDepreciationAccountId) return { problem: 'sameAccount' };
  return {
    body: {
      code: form.code.trim(), name: form.name.trim(), depreciationMethod: form.depreciationMethod, usefulLifeMonths: life,
      ...(declining ? { decliningBalanceFactor: factor } : {}),
      assetAccountId: form.assetAccountId,
      accumulatedDepreciationAccountId: form.accumulatedDepreciationAccountId,
      depreciationExpenseAccountId: form.depreciationExpenseAccountId,
      ...(form.disposalAccountId ? { disposalAccountId: form.disposalAccountId } : {}),
    },
  };
}

export async function listCategories(token: string | null, entityId: string, fetcher: Fetch = fetch): Promise<AssetCategory[]> {
  const response = await fetcher(`${base(entityId)}/asset-categories`, { headers: headers(token), cache: 'no-store' });
  if (!response.ok) throw await failure(response, 'Unable to load the asset categories');
  return (await response.json()).categories;
}

export async function createCategory(token: string | null, entityId: string, body: Record<string, unknown>, fetcher: Fetch = fetch): Promise<AssetCategory> {
  const response = await fetcher(`${base(entityId)}/asset-categories`, { method: 'POST', headers: headers(token, true), body: JSON.stringify(body) });
  if (!response.ok) throw await failure(response, 'Unable to add the category');
  return response.json();
}

export type AssetReconciliationSide = {
  register: string;
  ledgerBalance: string;
  difference: string;
  accounts: Array<{ accountId: string; code: string; name: string; register: string; ledger: string; difference: string }>;
  unassigned: string;
  otherEntries: ReconciliationEntry[];
  otherEntriesTotal: string;
  unpostedAssets: Array<{ assetId: string; assetNumber: string; name: string; acquisitionDate: string; accountCode: string | null; amount: string }>;
  unpostedTotal: string;
  unexplained: string;
};

export type AssetReconciliation = {
  asOfDate: string;
  currency: string;
  assetCount: number;
  cost: AssetReconciliationSide;
  accumulated: AssetReconciliationSide;
  netBookValue: { register: string; ledger: string };
};

export async function loadAssetReconciliation(
  token: string | null, entityId: string, asOfDate: string, fetcher: Fetch = fetch
): Promise<AssetReconciliation | null> {
  const response = await fetcher(`${base(entityId)}/asset-reconciliation?asOfDate=${encodeURIComponent(asOfDate)}`, {
    headers: headers(token), cache: 'no-store',
  });
  if (!response.ok) return null;
  return response.json();
}

const isZero = (amount: string) => Number(amount) === 0;

/** Agrees with the ledger; differs only by what is listed; or differs by more than that. */
export function assetSideState(side: AssetReconciliationSide): 'agrees' | 'explained' | 'unexplained' {
  if (!isZero(side.unexplained)) return 'unexplained';
  return isZero(side.difference) ? 'agrees' : 'explained';
}

/** The account types that take a gain or loss on disposal. */
export const DISPOSAL_ACCOUNT_TYPES = ['REVENUE', 'EXPENSE'] as const;

export async function setCategoryDisposalAccount(
  token: string | null, entityId: string, categoryId: string, disposalAccountId: string | null, fetcher: Fetch = fetch
): Promise<AssetCategory> {
  const response = await fetcher(`${base(entityId)}/asset-categories/${encodeURIComponent(categoryId)}`, {
    method: 'PATCH', headers: headers(token, true), body: JSON.stringify({ disposalAccountId }),
  });
  if (!response.ok) throw await failure(response, 'Unable to change the category');
  return response.json();
}

/** Selling (proceeds into an account) or writing off (no proceeds) an asset, as typed. */
export type DisposalForm = { disposalDate: string; proceeds: string; proceedsAccountId: string };

export function disposalRequest(form: DisposalForm): { body: Record<string, unknown> } | { problem: 'date' | 'proceeds' | 'account' } {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(form.disposalDate)) return { problem: 'date' };
  const proceeds = form.proceeds.trim() === '' ? 0 : Number(form.proceeds);
  if (!Number.isFinite(proceeds) || proceeds < 0) return { problem: 'proceeds' };
  if (proceeds > 0 && !form.proceedsAccountId) return { problem: 'account' };
  return { body: { disposalDate: form.disposalDate, proceeds, ...(proceeds > 0 ? { proceedsAccountId: form.proceedsAccountId } : {}) } };
}

/** The gain (positive) or loss (negative) the disposal would show, from the book value now. */
export function disposalGainLoss(bookValue: string | number, proceeds: string): number | null {
  const p = proceeds.trim() === '' ? 0 : Number(proceeds);
  if (!Number.isFinite(p) || p < 0) return null;
  return (Math.round(p * 10000) - Math.round(Number(bookValue) * 10000)) / 10000;
}

export async function disposeAsset(
  token: string | null, entityId: string, assetId: string, body: Record<string, unknown>, fetcher: Fetch = fetch
): Promise<{ status: string; disposal_gain_loss: string; disposal_journal_number: string | null }> {
  const response = await fetcher(`${base(entityId)}/assets/${encodeURIComponent(assetId)}/disposal`, {
    method: 'POST', headers: headers(token, true), body: JSON.stringify(body),
  });
  if (!response.ok) throw await failure(response, 'Unable to dispose of the asset');
  return response.json();
}
