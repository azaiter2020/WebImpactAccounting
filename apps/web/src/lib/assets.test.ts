import { describe, expect, it, vi } from 'vitest';
import {
  assetScheduleCsv, assetSideState, blankCategory, loadAssetSchedule, type AssetSchedule, type ScheduleFigures, categoryRequest, disposalGainLoss, impairAsset, impairmentPreview, impairmentRequest, setCategoryImpairmentAccount, type ImpairmentForm, disposalRequest, loadAssetReconciliation, setCategoryDisposalAccount,
  type AssetReconciliationSide, type CategoryForm,
  moveAsset, placementForm, placementParts, placementProblem, placementRequest, type AssetPlacement,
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

describe('impairment', () => {
  const form = (over: Partial<ImpairmentForm> = {}): ImpairmentForm => ({ impairmentDate: '2026-12-31', by: 'recoverable', value: '3150', reason: 'Market fell', ...over });

  it('works out the write-down from a recoverable amount or takes the amount', () => {
    expect(impairmentPreview('3500.0000', form())).toBe(350);
    expect(impairmentPreview('3500', form({ by: 'amount', value: '60' }))).toBe(60);
    expect(impairmentPreview('3500', form({ value: '' }))).toBeNull();
  });

  it('sends one of the two, with the reason and the key, or says what is missing', () => {
    expect(impairmentRequest(form(), '3500', 'k')).toEqual({ body: { impairmentDate: '2026-12-31', recoverableAmount: '3150', reason: 'Market fell', idempotencyKey: 'k' } });
    expect(impairmentRequest(form({ by: 'amount', value: '60' }), '3500', 'k')).toMatchObject({ body: { amount: '60' } });
    expect(impairmentRequest(form({ value: '3500' }), '3500', 'k')).toEqual({ problem: 'notBelow' });
    expect(impairmentRequest(form({ by: 'amount', value: '4000' }), '3500', 'k')).toEqual({ problem: 'value' });
    expect(impairmentRequest(form({ reason: ' ' }), '3500', 'k')).toEqual({ problem: 'reason' });
    expect(impairmentRequest(form({ impairmentDate: '' }), '3500', 'k')).toEqual({ problem: 'date' });
  });

  it('writes back up to a recoverable amount above the book value', () => {
    expect(impairmentPreview('3000', form({ value: '3400' }), true)).toBe(400);
    expect(impairmentRequest(form({ value: '3400' }), '3000', 'k', true)).toEqual({ body: { reversalDate: '2026-12-31', recoverableAmount: '3400', reason: 'Market fell', idempotencyKey: 'k' } });
    expect(impairmentRequest(form({ value: '2900' }), '3000', 'k', true)).toEqual({ problem: 'notAbove' });
    // An amount above the book value is fine to ask for: the API says how much can come back.
    expect(impairmentRequest(form({ by: 'amount', value: '5000' }), '3000', 'k', true)).toMatchObject({ body: { amount: '5000' } });
  });

  it('posts to the asset and sets the category account', async () => {
    const fetcher = vi.fn(async () => new Response(JSON.stringify({ id: 'i1', amount: '350.0000' }), { status: 201 }));
    await impairAsset('t', 'ent', 'a1', { amount: '350' }, fetcher);
    expect(fetcher).toHaveBeenCalledWith('/api/v1/entities/ent/assets/a1/impairments', expect.objectContaining({ method: 'POST' }));
    const patch = vi.fn(async () => new Response(JSON.stringify({ id: 'c1' }), { status: 200 }));
    await setCategoryImpairmentAccount('t', 'ent', 'c1', null, patch);
    expect(patch).toHaveBeenCalledWith('/api/v1/entities/ent/asset-categories/c1', expect.objectContaining({ body: '{"impairmentAccountId":null}' }));
  });
});

describe('asset movement schedule', () => {
  const f = (over: Partial<ScheduleFigures> = {}): ScheduleFigures => ({
    costOpening: '0', additions: '0', costDisposals: '0', costClosing: '0', depreciationOpening: '0', charge: '0', impairment: '0', reversal: '0',
    depreciationDisposals: '0', depreciationClosing: '0', netBookValueOpening: '0', netBookValueClosing: '0', ...over,
  });
  const schedule: AssetSchedule = {
    fromDate: '2026-01-01', toDate: '2026-12-31', currency: 'USD',
    categories: [{ ...f({ additions: '1200', costClosing: '1200', charge: '100', depreciationClosing: '100', netBookValueClosing: '1100' }), categoryId: 'c', code: 'EQ', name: 'Equipment, office', assets: [] }],
    totals: f({ additions: '1200', costClosing: '1200', charge: '100', depreciationClosing: '100', netBookValueClosing: '1100' }),
  };

  it('exports the note: a row per movement, a column per category and the total', () => {
    const rows = assetScheduleCsv(schedule, (key) => key.replace('p4.sch.', ''), 'Total').split('\r\n');
    expect(rows[0]).toBe(',"EQ Equipment, office",Total');
    expect(rows.slice(1, 6)).toEqual(['cost', 'atStart,0,0', 'additions,1200,1200', 'disposals,0,0', 'atEnd,1200,1200']);
    expect(rows).toContain('charge,100,100');
    expect(rows).toContain('impairment,0,0');
    expect(rows.at(-1)).toBe('atEnd,1100,1100');
  });

  it('asks for the window and passes a refusal on', async () => {
    const ok = vi.fn().mockResolvedValue(new Response(JSON.stringify(schedule), { status: 200 }));
    await loadAssetSchedule('tok', 'ent', '2026-01-01', '2026-12-31', ok);
    expect(ok).toHaveBeenCalledWith('/api/v1/entities/ent/asset-schedule?fromDate=2026-01-01&toDate=2026-12-31', expect.objectContaining({ headers: { Authorization: 'Bearer tok' } }));
    const refused = vi.fn().mockResolvedValue(new Response(JSON.stringify({ error: 'The end date must not be before the start date', code: 'dates_reversed' }), { status: 400 }));
    await expect(loadAssetSchedule('tok', 'ent', '2026-12-31', '2026-01-01', refused)).rejects.toMatchObject({ code: 'dates_reversed' });
  });
});

describe('where an asset is', () => {
  const now: AssetPlacement = {
    id: 'p1', effectiveDate: '2026-11-01', note: null, createdAt: '', createdBy: 'Smoke',
    branch: { id: 'b1', name: 'Beirut', nameAr: 'بيروت', code: null }, department: { id: 'd1', name: 'Operations', nameAr: null, code: 'OPS' },
    costCenter: null, custodian: { id: 'e1', number: 'E-1', name: 'Rana Haddad' },
  };

  it('starts a move from where the asset is, and names what stops it', () => {
    const form = placementForm(now, '2026-12-01');
    expect(form).toEqual({ effectiveDate: '2026-12-01', branchId: 'b1', departmentId: 'd1', costCenterId: '', custodianId: 'e1', note: '' });
    expect(placementProblem(form, now)).toBe('unchanged');
    expect(placementProblem({ ...form, branchId: 'b2' }, now)).toBeNull();
    expect(placementProblem({ ...form, branchId: 'b2', effectiveDate: '2026-11-01' }, now)).toBe('afterLast');
    expect(placementProblem({ ...form, effectiveDate: '' }, now)).toBe('date');
    expect(placementProblem(placementForm(null, '2026-12-01'), null)).toBe('unchanged');
    expect(placementRequest({ ...form, custodianId: '', note: ' Moved ' })).toEqual({
      effectiveDate: '2026-12-01', branchId: 'b1', departmentId: 'd1', costCenterId: null, custodianId: null, note: 'Moved',
    });
  });

  it('describes the placement in the reader’s language', () => {
    expect(placementParts(now, 'en')).toEqual({ where: ['Beirut', 'OPS Operations'], custodian: 'Rana Haddad' });
    expect(placementParts(now, 'ar').where[0]).toBe('بيروت');
    expect(placementParts(null, 'en')).toEqual({ where: [], custodian: null });
  });

  it('posts the move', async () => {
    const fetcher = vi.fn(async () => new Response(JSON.stringify({ placements: [now] }), { status: 201 }));
    expect(await moveAsset('tok', 'ent', 'a1', placementRequest(placementForm(now, '2026-12-01')), fetcher as unknown as typeof fetch)).toEqual([now]);
    const [url, init] = (fetcher.mock.calls as unknown as Array<[string, NonNullable<Parameters<typeof fetch>[1]>]>)[0]!;
    expect([url, init.method]).toEqual(['/api/v1/entities/ent/assets/a1/placements', 'POST']);
  });
});
