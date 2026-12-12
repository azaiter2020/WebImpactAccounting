import { describe, expect, it, vi } from 'vitest';
import {
  getInventoryAccounts, inventoryState, loadInventoryReconciliation, saveInventoryAccounts, type InventoryReconciliation,
} from './inventory';

const report = (over: Partial<InventoryReconciliation>): InventoryReconciliation => ({
  asOfDate: '2026-12-31', currency: 'USD', onHandQuantity: '0', stockValue: '0', ledgerBalance: '0', difference: '0.0000',
  accounts: [], unassignedStockValue: '0', otherEntries: [], otherEntriesTotal: '0.0000', unexplained: '0.0000', ...over,
});

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

describe('inventory reconciliation', () => {
  it('says whether the stock agrees with the ledger', () => {
    expect(inventoryState(report({}))).toBe('agrees');
    expect(inventoryState(report({ difference: '5.0000', otherEntriesTotal: '5.0000' }))).toBe('explained');
    expect(inventoryState(report({ difference: '5.0000', unexplained: '5.0000' }))).toBe('unexplained');
  });

  it('asks for the stock as of the date', async () => {
    const fetcher = vi.fn(async () => json(200, report({ stockValue: '264.0000' })));
    const loaded = await loadInventoryReconciliation('tok', 'e 1', '2026-12-31', fetcher as unknown as typeof fetch);
    expect(loaded?.stockValue).toBe('264.0000');
    expect(fetcher).toHaveBeenCalledWith('/api/v1/entities/e%201/inventory-reconciliation?asOfDate=2026-12-31', expect.anything());
  });

  it('reads no accounts as null and passes on the reason a save failed', async () => {
    expect(await getInventoryAccounts('tok', 'e', (async () => json(404, { error: 'none' })) as unknown as typeof fetch)).toBeNull();
    await expect(saveInventoryAccounts('tok', 'e', { grniAccountId: 'a', adjustmentAccountId: 'b' },
      (async () => json(400, { error: 'The goods received not invoiced account 5000 must be a liability account' })) as unknown as typeof fetch))
      .rejects.toThrow('must be a liability account');
  });
});
