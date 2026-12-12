/**
 * Inventory against the general ledger (GET /entities/:entityId/inventory-reconciliation)
 * and the accounts stock movements post to (GET/PUT /entities/:entityId/inventory-accounts).
 * Stock is valued at moving weighted average; a receipt credits the company's
 * goods-received-not-invoiced account, adjustments and counts its stock
 * adjustment account.
 */
import type { ReconciliationEntry } from './reconciliation';

export type InventoryReconciliation = {
  asOfDate: string;
  currency: string;
  onHandQuantity: string;
  stockValue: string;
  ledgerBalance: string;
  difference: string;
  accounts: Array<{ accountId: string; code: string; name: string; stockValue: string; ledger: string; difference: string }>;
  unassignedStockValue: string;
  otherEntries: ReconciliationEntry[];
  otherEntriesTotal: string;
  unexplained: string;
};

export type InventoryAccountsInput = { grniAccountId: string; adjustmentAccountId: string };
export type InventoryAccounts = InventoryAccountsInput & { updatedBy: string; updatedAt: string };

/** The account types each setting takes (the API checks the same). */
export const GRNI_ACCOUNT_TYPES: readonly string[] = ['LIABILITY'];
export const ADJUSTMENT_ACCOUNT_TYPES: readonly string[] = ['EXPENSE', 'REVENUE'];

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

export async function loadInventoryReconciliation(
  token: string | null, entityId: string, asOfDate: string, fetcher: Fetch = fetch
): Promise<InventoryReconciliation | null> {
  const response = await fetcher(
    `${base(entityId)}/inventory-reconciliation?asOfDate=${encodeURIComponent(asOfDate)}`,
    { headers: headers(token), cache: 'no-store' }
  );
  if (!response.ok) return null;
  return (await response.json()) as InventoryReconciliation;
}

/** The company's inventory accounts, or null when none are set yet. */
export async function getInventoryAccounts(token: string | null, entityId: string, fetcher: Fetch = fetch): Promise<InventoryAccounts | null> {
  const response = await fetcher(`${base(entityId)}/inventory-accounts`, { headers: headers(token), cache: 'no-store' });
  if (response.status === 404) return null;
  if (!response.ok) throw await failure(response, 'Unable to load the inventory accounts');
  return response.json();
}

export async function saveInventoryAccounts(
  token: string | null, entityId: string, input: InventoryAccountsInput, fetcher: Fetch = fetch
): Promise<InventoryAccounts> {
  const response = await fetcher(`${base(entityId)}/inventory-accounts`, {
    method: 'PUT', headers: headers(token, true), body: JSON.stringify(input),
  });
  if (!response.ok) throw await failure(response, 'Unable to save the inventory accounts');
  return response.json();
}

const isZero = (amount: string) => Number(amount) === 0;

/** Agrees with the ledger; differs only by entries no movement made (listed); or differs by more. */
export function inventoryState(r: InventoryReconciliation): 'agrees' | 'explained' | 'unexplained' {
  if (!isZero(r.unexplained)) return 'unexplained';
  return isZero(r.difference) ? 'agrees' : 'explained';
}
