/**
 * Receivables and payables reconciled to the general ledger
 * (GET /entities/:entityId/ar-ap-reconciliation): the subledger left by the
 * posted documents against the control accounts, as of a date, in the
 * company's currency.
 */

export type ReconciliationEntry = {
  journalId: string;
  journalNumber: string;
  accountingDate: string;
  source: string;
  description: string | null;
  accountCode: string;
  amount: string;
};

export type ReconciliationSide = {
  invoiceCount: number;
  openBalance: string;
  ledgerBalance: string;
  difference: string;
  accounts: Array<{ accountId: string; code: string; name: string; subledger: string; ledger: string; difference: string }>;
  otherEntries: ReconciliationEntry[];
  otherEntriesTotal: string;
  unexplained: string;
};

export type Reconciliation = { asOfDate: string; currency: string; ar: ReconciliationSide; ap: ReconciliationSide };

const isZero = (amount: string) => Number(amount) === 0;

/**
 * How a side stands: it agrees with the ledger; or differs only by entries
 * posted without a document (listed); or differs by more than those explain,
 * meaning a document and its journal disagree.
 */
export function reconciliationState(side: ReconciliationSide): 'agrees' | 'explained' | 'unexplained' {
  if (!isZero(side.unexplained)) return 'unexplained';
  return isZero(side.difference) ? 'agrees' : 'explained';
}

/** Today in the browser's time zone, as YYYY-MM-DD. */
export function today(now = new Date()): string {
  const local = new Date(now.getTime() - now.getTimezoneOffset() * 60_000);
  return local.toISOString().slice(0, 10);
}

export async function loadReconciliation(
  token: string | null, entityId: string, asOfDate: string, fetcher: typeof fetch = fetch
): Promise<Reconciliation | null> {
  const response = await fetcher(
    `/api/v1/entities/${encodeURIComponent(entityId)}/ar-ap-reconciliation?asOfDate=${encodeURIComponent(asOfDate)}`,
    { headers: token ? { Authorization: `Bearer ${token}` } : {}, cache: 'no-store' }
  );
  if (!response.ok) return null;
  return (await response.json()) as Reconciliation;
}
