import { describe, expect, it, vi } from 'vitest';
import type { Access } from './access';
import type { Account } from './fx-revaluation';
import { clearingAccounts, deleteOpening, lastMonthEnd, loadOpening, openingActions, openingSample } from './opening-balances';

const access = (...permissions: string[]) => ({ permissions, roles: [], modulesOff: [] }) as unknown as Access;
const file = { fileName: 'a.csv', csv: 'x', idempotencyKey: 'k' };
const answer = (body: unknown, status = 200) => vi.fn(async () => new globalThis.Response(status === 204 ? null : JSON.stringify(body), { status })) as unknown as typeof fetch;

describe('opening balances', () => {
  it('suggests the last day of the month before', () => {
    expect(lastMonthEnd('2027-01-15')).toBe('2026-12-31');
    expect(lastMonthEnd('2028-03-01')).toBe('2028-02-29');
  });

  it('offers balance sheet accounts open on the date', () => {
    const account = (code: string, accountType: string, extra: object = {}) => ({ id: code, code, nameEn: code, accountType, isActive: true, ...extra }) as Account;
    const list = [account('1000', 'ASSET'), account('3900', 'EQUITY'), account('4000', 'REVENUE'), account('3901', 'EQUITY', { blockedForPosting: true }), account('3902', 'EQUITY', { activeFrom: '2027-01-01' })];
    expect(clearingAccounts(list, '2026-12-31').map((a) => a.code)).toEqual(['1000', '3900']);
  });

  it('lets someone else post, and whoever loads delete, a draft only', () => {
    const draft = { status: 'DRAFT' as const, createdBy: { id: 'u1', name: null } };
    const both = access('accounting.journal.create', 'accounting.journal.approve');
    expect(openingActions(draft, both, 'u1')).toEqual(['delete']);
    expect(openingActions(draft, both, 'u2')).toEqual(['post', 'delete']);
    expect(openingActions(draft, access('accounting.journal.read'), 'u2')).toEqual([]);
    expect(openingActions({ ...draft, status: 'POSTED' }, both, 'u2')).toEqual([]);
  });

  it('asks for the date and account before sending anything', async () => {
    const fetcher = answer({});
    await expect(loadOpening('t', 'e', { kind: 'STOCK', openingDate: '2026-12-31', clearingAccountId: '' }, file, true, 'choose first', fetcher)).rejects.toThrow('choose first');
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('sends the file with its kind, date and account, and lists the problems', async () => {
    const fetcher = answer({ rows: [], problems: [{ line: 2, subject: 'FLOUR', code: 'opening_no_item', message: 'No item', details: { value: 'FLOUR' } }], existed: false });
    const outcome = await loadOpening('t', 'e 1', { kind: 'STOCK', openingDate: '2026-12-31', clearingAccountId: 'a' }, file, true, '', fetcher);
    expect(outcome.problems).toEqual([{ line: 2, subject: 'FLOUR', code: 'opening_no_item', message: 'No item', details: { value: 'FLOUR' } }]);
    const [url, init] = (fetcher as unknown as { mock: { calls: Array<[string, { body: string }]> } }).mock.calls[0]!;
    expect(url).toBe('/api/v1/entities/e%201/opening-balances');
    expect(JSON.parse(init.body)).toEqual({ ...file, kind: 'STOCK', openingDate: '2026-12-31', clearingAccountId: 'a', dryRun: true });
  });

  it('loads a sample per kind, and reports a refused deletion', async () => {
    expect(await openingSample('t', 'e', 'ASSETS', answer({ csv: 'a,b' }))).toBe('a,b');
    await expect(deleteOpening('t', 'e', 'b', answer(null, 204))).resolves.toBeUndefined();
    await expect(deleteOpening('t', 'e', 'b', answer({ error: 'posted', code: 'opening_posted', details: { file: 'a.csv' } }, 409))).rejects.toMatchObject({ code: 'opening_posted' });
  });
});
