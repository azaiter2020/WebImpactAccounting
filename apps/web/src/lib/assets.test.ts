import { describe, expect, it, vi } from 'vitest';
import { assetSideState, blankCategory, categoryRequest, loadAssetReconciliation, type AssetReconciliationSide, type CategoryForm } from './assets';

const side = (over: Partial<AssetReconciliationSide>): AssetReconciliationSide => ({
  register: '0', ledgerBalance: '0', difference: '0.0000', accounts: [], unassigned: '0', otherEntries: [], otherEntriesTotal: '0',
  unpostedAssets: [], unpostedTotal: '0', unexplained: '0.0000', ...over,
});

describe('asset categories', () => {
  const form = (over: Partial<CategoryForm> = {}): CategoryForm => ({
    ...blankCategory(), code: ' EQ ', name: 'Equipment', usefulLifeMonths: '36',
    assetAccountId: 'a', accumulatedDepreciationAccountId: 'b', depreciationExpenseAccountId: 'c', ...over,
  });

  it('sends a straight-line category with its three accounts', () => {
    expect(categoryRequest(form())).toEqual({
      body: { code: 'EQ', name: 'Equipment', depreciationMethod: 'STRAIGHT_LINE', usefulLifeMonths: 36, assetAccountId: 'a', accumulatedDepreciationAccountId: 'b', depreciationExpenseAccountId: 'c' },
    });
  });

  it('sends the factor for declining balance only', () => {
    expect(categoryRequest(form({ depreciationMethod: 'DECLINING_BALANCE', decliningBalanceFactor: '1.5' })))
      .toEqual({ body: expect.objectContaining({ decliningBalanceFactor: 1.5 }) });
    expect(categoryRequest(form({ depreciationMethod: 'DECLINING_BALANCE', decliningBalanceFactor: '11' }))).toEqual({ problem: 'factor' });
  });

  it('asks for a whole number of months and all three accounts, two of them different', () => {
    expect(categoryRequest(form({ usefulLifeMonths: '2.5' }))).toEqual({ problem: 'life' });
    expect(categoryRequest(form({ usefulLifeMonths: '0' }))).toEqual({ problem: 'life' });
    expect(categoryRequest(form({ depreciationExpenseAccountId: '' }))).toEqual({ problem: 'accounts' });
    expect(categoryRequest(form({ accumulatedDepreciationAccountId: 'a' }))).toEqual({ problem: 'sameAccount' });
  });
});

describe('asset reconciliation', () => {
  it('says how each side stands', () => {
    expect(assetSideState(side({}))).toBe('agrees');
    expect(assetSideState(side({ difference: '-1200.0000', unpostedTotal: '1200.0000' }))).toBe('explained');
    expect(assetSideState(side({ difference: '5.0000', unexplained: '5.0000' }))).toBe('unexplained');
  });

  it('asks for the register as of the date', async () => {
    const fetcher = vi.fn(async () => new Response(JSON.stringify({ asOfDate: '2026-12-31' }), { status: 200 }));
    await loadAssetReconciliation('t', 'e', '2026-12-31', fetcher as unknown as typeof fetch);
    expect(fetcher).toHaveBeenCalledWith('/api/v1/entities/e/asset-reconciliation?asOfDate=2026-12-31', expect.anything());
  });
});
