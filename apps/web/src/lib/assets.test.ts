import { describe, expect, it, vi } from 'vitest';
import {
  assetSideState, blankCategory, categoryRequest, disposalGainLoss, disposalRequest, loadAssetReconciliation, setCategoryDisposalAccount,
  type AssetReconciliationSide, type CategoryForm,
} from './assets';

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

describe('asset disposals', () => {
  it('sends a sale with its account, a write-off without one', () => {
    expect(disposalRequest({ disposalDate: '2026-12-31', proceeds: '3500', proceedsAccountId: 'bank' }))
      .toEqual({ body: { disposalDate: '2026-12-31', proceeds: '3500', proceedsAccountId: 'bank' } });
    expect(disposalRequest({ disposalDate: '2026-12-31', proceeds: '', proceedsAccountId: 'bank' }))
      .toEqual({ body: { disposalDate: '2026-12-31', proceeds: '0' } });
    expect(disposalRequest({ disposalDate: '2026-12-31', proceeds: '10', proceedsAccountId: '' })).toEqual({ problem: 'account' });
    expect(disposalRequest({ disposalDate: '2026-12-31', proceeds: '-1', proceedsAccountId: 'b' })).toEqual({ problem: 'proceeds' });
    expect(disposalRequest({ disposalDate: '', proceeds: '', proceedsAccountId: '' })).toEqual({ problem: 'date' });
  });

  it('shows the gain or loss against book value', () => {
    expect(disposalGainLoss('3400.0000', '3500')).toBe(100);
    expect(disposalGainLoss('1133.3300', '')).toBe(-1133.33);
    expect(disposalGainLoss('10', 'x')).toBeNull();
  });

  it('sends the category disposal account as a PATCH', async () => {
    const fetcher = vi.fn(async () => new Response(JSON.stringify({ id: 'c1', disposal_account_id: 'gl' }), { status: 200 }));
    await setCategoryDisposalAccount('t', 'ent', 'c1', 'gl', fetcher);
    expect(fetcher).toHaveBeenCalledWith('/api/v1/entities/ent/asset-categories/c1', expect.objectContaining({ method: 'PATCH', body: '{"disposalAccountId":"gl"}' }));
  });
});
