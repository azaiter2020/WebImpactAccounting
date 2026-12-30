import { describe, expect, it, vi } from 'vitest';
import {
  canTakePostings, postableAccounts,
  MissingRatesError, describeJournalStatus, formatAmount, getPolicy, listAccounts, listRuns, policyForm, policyInput, policyProblem,
  revaluableAccounts, revaluablePeriods, runRevaluation, savePolicy, suggestPeriod,
  getRealizedAccounts, profitAndLossAccounts, realizedProblem, saveRealizedAccounts, accountLabel, periodLabel, rateTypeLabel,
  type Account, type Policy, type PolicyForm, type Run,
} from './fx-revaluation';
import type { Period, PeriodState } from './periods';

const reply = (status: number, body?: unknown) =>
  new Response(body === undefined ? null : JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

const policy: Policy = {
  rateType: 'CLOSING', rateSource: 'BDL', officialRatesOnly: true, unrealizedGainAccountId: 'g', unrealizedLossAccountId: 'l',
  accountIds: ['a1'], approvalReference: 'Board minutes 2026-11', updatedBy: 'u', updatedAt: '2026-12-01T00:00:00Z',
};
const run: Run = {
  id: 'r1', periodId: 'p1', revaluationDate: '2026-11-30', journalId: 'j1', journalStatus: 'DRAFT', rateType: 'CLOSING',
  rateSource: null, officialRatesOnly: true, approvalReference: 'ref', totalGain: '10.00', totalLoss: '0', createdBy: 'u',
  createdAt: '2026-12-01T00:00:00Z', lines: [],
};
const period = (id: string, endDate: string, state: PeriodState): Period => ({
  id, periodNumber: 1, name: id, startDate: `${endDate.slice(0, 8)}01`, endDate, state, fiscalYear: 2026, calendarName: 'FY2026',
  closedAt: null, lockedAt: null, reopenedAt: null, reopenReason: null, pendingJournals: { draft: 0, submitted: 0, approved: 0 },
});
const account = (id: string, code: string, accountType: string, isActive = true): Account => ({ id, code, nameEn: id, accountType, isActive });

describe('API calls', () => {
  it('reads the policy, or null when none is recorded', async () => {
    expect(await getPolicy('tok', 'e1', vi.fn().mockResolvedValue(reply(200, policy)))).toEqual(policy);
    expect(await getPolicy('tok', 'e1', vi.fn().mockResolvedValue(reply(404, { error: 'none' })))).toBeNull();
    await expect(getPolicy('tok', 'e1', vi.fn().mockResolvedValue(reply(403, { error: 'Forbidden' })))).rejects.toThrow('Forbidden');
  });

  it('saves the policy with PUT', async () => {
    const fetcher = vi.fn().mockResolvedValue(reply(200, policy));
    const { updatedBy: _u, updatedAt: _a, ...input } = policy;
    await savePolicy('tok', 'e1', input, fetcher);
    expect(fetcher.mock.calls[0]![0]).toBe('/api/v1/entities/e1/fx-revaluation-policy');
    expect(fetcher.mock.calls[0]![1]).toMatchObject({ method: 'PUT', body: JSON.stringify(input) });
    await expect(savePolicy('tok', 'e1', input, vi.fn().mockResolvedValue(reply(400, { error: 'Only asset and liability accounts are revalued: 4000' }))))
      .rejects.toThrow('Only asset and liability accounts');
  });

  it('lists runs', async () => {
    const fetcher = vi.fn().mockResolvedValue(reply(200, { runs: [run] }));
    expect(await listRuns('tok', 'e1', fetcher)).toEqual([run]);
    expect(fetcher.mock.calls[0]![0]).toBe('/api/v1/entities/e1/fx-revaluation-runs');
  });

  it('runs a revaluation: a new run, the same run again, or nothing due', async () => {
    const fetcher = vi.fn().mockResolvedValue(reply(201, { run }));
    expect(await runRevaluation('tok', 'e1', 'p1', 'k1', fetcher)).toEqual({ kind: 'run', run, created: true });
    expect(fetcher.mock.calls[0]![1]).toMatchObject({ method: 'POST', body: '{"periodId":"p1","idempotencyKey":"k1"}' });
    expect(await runRevaluation('tok', 'e1', 'p1', 'k1', vi.fn().mockResolvedValue(reply(200, { run }))))
      .toEqual({ kind: 'run', run, created: false });
    expect(await runRevaluation('tok', 'e1', 'p1', 'k2', vi.fn().mockResolvedValue(reply(200, { run: null, message: 'nothing to revalue' }))))
      .toEqual({ kind: 'nothing', message: 'nothing to revalue' });
  });

  it('reports missing rates and refusals', async () => {
    const missing = vi.fn().mockResolvedValue(reply(422, { error: 'No CLOSING rate', missingRates: ['USD', 'EUR'] }));
    const error = await runRevaluation('tok', 'e1', 'p1', 'k', missing).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(MissingRatesError);
    expect(error).toMatchObject({ message: 'No CLOSING rate', missingRates: ['USD', 'EUR'] });
    await expect(runRevaluation('tok', 'e1', 'p1', 'k', vi.fn().mockResolvedValue(reply(409, { error: 'Revaluation journal FX-1 is not posted' }))))
      .rejects.toThrow('Revaluation journal FX-1 is not posted');
  });

  it('pages through the active accounts of every type', async () => {
    const fetcher = vi.fn()
      .mockResolvedValueOnce(reply(200, { accounts: [account('b', '2000', 'LIABILITY'), account('x', '9', 'ASSET', false)], nextCursor: 'b' }))
      .mockResolvedValueOnce(reply(200, { accounts: [account('a', '1000', 'ASSET'), account('b', '2000', 'LIABILITY')], nextCursor: null }));
    expect((await listAccounts('tok', 'e1', fetcher)).map((a) => a.code)).toEqual(['1000', '2000']);
    expect(fetcher.mock.calls.map((c) => c[0])).toEqual([
      '/api/v1/entities/e1/accounts?limit=100',
      '/api/v1/entities/e1/accounts?limit=100&cursor=b',
    ]);
  });
});

describe('the policy form', () => {
  const filled: PolicyForm = { ...policyForm(policy), approvalReference: 'CFO memo 12' };

  it('starts from the recorded policy, but asks for a new approval reference', () => {
    expect(policyForm(policy)).toMatchObject({ rateType: 'CLOSING', rateSource: 'BDL', accountIds: ['a1'], approvalReference: '' });
    expect(policyForm(null)).toMatchObject({ rateType: 'CLOSING', rateSource: '', officialRatesOnly: true, accountIds: [] });
  });

  it('needs the gain and loss accounts and an approval reference', () => {
    expect(policyProblem(filled)).toBeNull();
    expect(policyProblem({ ...filled, unrealizedGainAccountId: '' })?.text).toMatch(/gain account/);
    expect(policyProblem({ ...filled, unrealizedLossAccountId: '' })?.text).toMatch(/loss account/);
    expect(policyProblem({ ...filled, accountIds: ['a1', 'g'] })?.text).toMatch(/cannot also be revalued/);
    expect(policyProblem({ ...filled, approvalReference: '  x ' })?.text).toMatch(/approval reference/);
    expect(policyProblem({ ...filled, rateSource: 'x'.repeat(51) })?.text).toMatch(/50 characters/);
  });

  it('sends a blank rate source as any source', () => {
    expect(policyInput({ ...filled, rateSource: '  ', approvalReference: ' memo ' })).toMatchObject({ rateSource: null, approvalReference: 'memo' });
  });

  it('offers only asset and liability accounts to revalue', () => {
    const accounts = [account('a', '1', 'ASSET'), account('l', '2', 'LIABILITY'), account('q', '3', 'EQUITY'), account('r', '4', 'REVENUE')];
    expect(revaluableAccounts(accounts).map((a) => a.id)).toEqual(['a', 'l']);
  });
});

describe('periods', () => {
  const periods = [
    period('sep', '2026-09-30', 'CLOSED'), period('oct', '2026-10-31', 'SOFT_CLOSE'), period('nov', '2026-11-30', 'OPEN'),
    period('dec', '2026-12-31', 'OPEN'), period('jan', '2027-01-31', 'FUTURE'),
  ];

  it('lists the open and soft-closed periods, latest first', () => {
    expect(revaluablePeriods(periods).map((p) => p.id)).toEqual(['dec', 'nov', 'oct']);
  });

  it('suggests the oldest ended period, else the latest open one', () => {
    expect(suggestPeriod(periods, '2026-12-08')).toBe('oct');
    expect(suggestPeriod([period('dec', '2026-12-31', 'OPEN')], '2026-12-08')).toBe('dec');
    expect(suggestPeriod([], '2026-12-08')).toBe('');
  });
});

describe('formatting', () => {
  it('formats exact amounts with separators, rounding half away from zero', () => {
    expect(formatAmount('1234567.891')).toBe('1,234,567.89');
    expect(formatAmount('-1234.005')).toBe('-1,234.01');
    expect(formatAmount('0.004')).toBe('0.00');
    expect(formatAmount('-0.004')).toBe('0.00');
    expect(formatAmount('999.995')).toBe('1,000.00');
    expect(formatAmount('89500', 0)).toBe('89,500');
    expect(formatAmount('89500.123456', 6)).toBe('89,500.123456');
    expect(formatAmount('abc')).toBe('abc');
  });

  it('describes journal statuses', () => {
    expect(describeJournalStatus('DRAFT')).toMatch(/submit it/);
    expect(describeJournalStatus(null)).toBe('No journal');
    expect(describeJournalStatus('constructor')).toBe('constructor');
  });
});

describe('realized FX accounts', () => {
  it('reads none as null, and saves the pair', async () => {
    const saved = { gainAccountId: 'g', lossAccountId: 'l', updatedBy: 'u', updatedAt: '2026-12-08T00:00:00Z' };
    const fetcher = vi.fn()
      .mockResolvedValueOnce(reply(404, { error: 'This entity has no realized FX accounts yet' }))
      .mockResolvedValueOnce(reply(200, saved))
      .mockResolvedValueOnce(reply(400, { error: 'The realized FX gain account 1010 must be a revenue or expense account' }));
    expect(await getRealizedAccounts('tok', 'e1', fetcher)).toBeNull();
    expect(await saveRealizedAccounts('tok', 'e1', { gainAccountId: 'g', lossAccountId: 'l' }, fetcher)).toEqual(saved);
    expect(fetcher.mock.calls[1]![0]).toBe('/api/v1/entities/e1/fx-realized-accounts');
    expect(fetcher.mock.calls[1]![1]).toMatchObject({ method: 'PUT', body: '{"gainAccountId":"g","lossAccountId":"l"}' });
    await expect(saveRealizedAccounts('tok', 'e1', { gainAccountId: 'b', lossAccountId: 'l' }, fetcher)).rejects.toThrow(/revenue or expense/);
  });

  it('offers active revenue and expense accounts, and needs both', () => {
    const accounts = [account('a', '1010', 'ASSET'), account('r', '4900', 'REVENUE'), account('x', '5900', 'EXPENSE'), account('o', '5910', 'EXPENSE', false)];
    expect(profitAndLossAccounts(accounts).map((a) => a.code)).toEqual(['4900', '5900']);
    expect(realizedProblem({ gainAccountId: '', lossAccountId: 'x' })?.text).toMatch(/gain/);
    expect(realizedProblem({ gainAccountId: 'r', lossAccountId: '' })?.text).toMatch(/loss/);
    expect(realizedProblem({ gainAccountId: 'r', lossAccountId: 'r' })).toBeNull();
  });
});

describe('in Arabic', () => {
  const account: Account = { id: 'a1', code: '1110', nameEn: 'Cash', nameAr: 'الصندوق', accountType: 'ASSET', isActive: true };

  it('names rate types, journal states and accounts', () => {
    expect(rateTypeLabel('CLOSING')).toBe('Closing rate');
    expect(rateTypeLabel('CLOSING', 'ar')).toBe('سعر الإقفال');
    expect(rateTypeLabel('ODD', 'ar')).toBe('ODD');
    expect(describeJournalStatus('POSTED', 'ar')).toBe('مرحّل');
    expect(describeJournalStatus(null, 'ar')).toBe('لا قيد');
    expect(accountLabel([account], 'a1')).toBe('1110 Cash');
    expect(accountLabel([], 'a1')).toBe('Name not available to you');
    expect(accountLabel([account], 'a1', 'ar')).toBe('1110 الصندوق');
    expect(accountLabel([{ ...account, nameAr: '' }], 'a1', 'ar')).toBe('1110 Cash');
  });

  it('labels a period with its year and end date', () => {
    const period = { name: 'December 2026', periodNumber: 12, fiscalYear: 2026, startDate: '2026-12-01', endDate: '2026-12-31' } as Period;
    expect(periodLabel(period)).toBe('December 2026 (FY2026, ends 2026-12-31)');
    expect(periodLabel(period, 'ar')).toMatch(/^كانون الأول 2026 \(السنة المالية 2026، تنتهي في .*2026-12-31/);
  });

  it('explains form problems', () => {
    expect(policyProblem({ ...policyForm(null), unrealizedGainAccountId: '' }, 'ar')?.text).toBe('اختر حساب الأرباح غير المحققة.');
    expect(realizedProblem({ gainAccountId: 'r', lossAccountId: '' }, 'ar')?.text).toBe('اختر حساب الخسائر المحققة.');
  });
});

describe('accounts a posting form offers', () => {
  const base = { code: '6000', nameEn: 'Rent', accountType: 'EXPENSE', isActive: true, blockedForPosting: false, activeFrom: '2026-01-01', activeTo: null };
  const open = { ...base, id: 'open' };
  const blocked = { ...base, id: 'blocked', blockedForPosting: true };
  const inactive = { ...base, id: 'inactive', isActive: false };
  const ended = { ...base, id: 'ended', activeTo: '2026-06-30' };
  const later = { ...base, id: 'later', activeFrom: '2027-01-01' };
  const chart = [open, blocked, inactive, ended, later];

  it('leaves out blocked and inactive accounts', () => {
    expect(canTakePostings(blocked)).toBe(false);
    expect(canTakePostings(inactive)).toBe(false);
    expect(postableAccounts(chart).map((a) => a.id)).toEqual(['open', 'ended', 'later']);
  });

  it('on a date, leaves out accounts not open for posting then; both ends count', () => {
    expect(postableAccounts(chart, '2026-12-14').map((a) => a.id)).toEqual(['open']);
    expect(postableAccounts(chart, '2026-06-30').map((a) => a.id)).toEqual(['open', 'ended']);
    expect(postableAccounts(chart, '2027-01-01').map((a) => a.id)).toEqual(['open', 'later']);
    expect(canTakePostings(open, '2025-12-31')).toBe(false);
  });

  it('keeps the account already chosen, so the form never shows another', () => {
    expect(postableAccounts(chart, '2026-12-14', 'blocked').map((a) => a.id)).toEqual(['open', 'blocked']);
    expect(postableAccounts(chart, '2026-12-14', '').map((a) => a.id)).toEqual(['open']);
  });

  it('reads timestamps as their day, and accounts without dates as always open', () => {
    expect(canTakePostings({ ...base, id: 'x', activeTo: '2026-06-30T00:00:00.000Z' }, '2026-06-30')).toBe(true);
    expect(canTakePostings({ id: 'y', code: '1', nameEn: 'Old fixture', accountType: 'ASSET', isActive: true }, '2026-06-30')).toBe(true);
  });
});
