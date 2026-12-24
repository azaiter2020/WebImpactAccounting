import { describe, expect, it } from 'vitest';
import { clearingAccounts, landedCostForm, landedCostRequest, listLandedReceipts, postLandedCost, type LandedReceipt } from './landed-costs';

const receipt = (id: string, movementDate: string): LandedReceipt => ({
  id, movementNumber: id, movementDate, itemCode: 'I', itemName: 'Item', itemNameAr: null, warehouseCode: 'MAIN', quantity: '1', value: '10', landed: '0',
});
const receipts = [receipt('r1', '2026-12-20'), receipt('r2', '2026-12-21')];
const filled = { ...landedCostForm('2026-12-22'), landedCostNumber: ' LC-1 ', description: ' Freight ', amount: '50.5', clearingAccountId: 'acc', receiptIds: ['r1', 'r2'] };

describe('landed cost form', () => {
  it('builds the request, trimmed, with dryRun only when previewing', () => {
    expect(landedCostRequest(filled, receipts, 'k', true)).toEqual({
      body: { landedCostNumber: 'LC-1', landedCostDate: '2026-12-22', description: 'Freight', amount: '50.5', method: 'VALUE',
        clearingAccountId: 'acc', receiptIds: ['r1', 'r2'], idempotencyKey: 'k', dryRun: true },
    });
    expect(landedCostRequest(filled, receipts, 'k', false)).not.toHaveProperty('body.dryRun');
  });

  it('names the first thing wrong', () => {
    const problem = (f: Partial<typeof filled>) => landedCostRequest({ ...filled, ...f }, receipts, 'k', false);
    expect(problem({ landedCostNumber: ' ' })).toEqual({ problem: 'number' });
    // A preview needs no number; with a series a posting needs none either.
    expect(landedCostRequest({ ...filled, landedCostNumber: '' }, receipts, 'k', true)).toHaveProperty('body');
    expect(landedCostRequest({ ...filled, landedCostNumber: '' }, receipts, 'k', false, true)).toHaveProperty('body.landedCostNumber', '');
    expect(problem({ landedCostDate: '' })).toEqual({ problem: 'date' });
    expect(problem({ description: '' })).toEqual({ problem: 'description' });
    expect(problem({ amount: '0' })).toEqual({ problem: 'amount' });
    expect(problem({ amount: '1.23456' })).toEqual({ problem: 'amount' });
    expect(problem({ amount: '-5' })).toEqual({ problem: 'amount' });
    expect(problem({ clearingAccountId: '' })).toEqual({ problem: 'account' });
    expect(problem({ receiptIds: [] })).toEqual({ problem: 'receipts' });
    expect(problem({ landedCostDate: '2026-12-20' })).toEqual({ problem: 'beforeReceipt' });
    expect(problem({ landedCostDate: '2026-12-20', receiptIds: ['r1'] })).toHaveProperty('body');
  });

  it('offers liability and expense accounts that are not control accounts', () => {
    const account = (id: string, accountType: string, more = {}) => ({ id, code: id, nameEn: id, accountType, isActive: true, ...more });
    const accounts = [account('l', 'LIABILITY'), account('e', 'EXPENSE'), account('a', 'ASSET'), account('c', 'LIABILITY', { isControlAccount: true }),
      account('b', 'LIABILITY', { blockedForPosting: true })];
    expect(clearingAccounts(accounts, '2026-12-22').map((a) => a.id)).toEqual(['l', 'e']);
    expect(clearingAccounts(accounts, '2026-12-22', 'b').map((a) => a.id)).toEqual(['l', 'e', 'b']);
  });
});

describe('landed cost requests', () => {
  it('asks for receipts between dates and posts the body', async () => {
    const calls: Array<[string, Parameters<typeof fetch>[1] | undefined]> = [];
    const fetcher = (async (url: string, init?: Parameters<typeof fetch>[1]) => {
      calls.push([url, init]);
      return new Response(JSON.stringify(url.includes('receipts') ? { receipts: [] } : { landedCostNumber: 'LC-1' }), { status: 200 });
    }) as unknown as typeof fetch;
    await listLandedReceipts('t', 'e 1', '2026-12-01', '', fetcher);
    expect(calls[0]![0]).toBe('/api/v1/entities/e%201/landed-costs/receipts?fromDate=2026-12-01');
    await postLandedCost('t', 'e', { dryRun: true }, fetcher);
    expect(calls[1]![1]).toMatchObject({ method: 'POST', body: '{"dryRun":true}' });
  });

  it('throws the refusal', async () => {
    const fetcher = (async () => new Response(JSON.stringify({ error: 'No', code: 'landed_cost_no_basis' }), { status: 400 })) as unknown as typeof fetch;
    await expect(postLandedCost('t', 'e', {}, fetcher)).rejects.toMatchObject({ code: 'landed_cost_no_basis' });
  });
});
