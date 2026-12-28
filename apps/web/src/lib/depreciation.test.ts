import { describe, expect, it, vi } from 'vitest';
import { listDepreciationRuns, periodsToDepreciate, runDepreciation } from './depreciation';
import type { Period } from './periods';

const period = (over: Partial<Period>): Period => ({
  id: 'p', periodNumber: 1, name: null, startDate: '2026-01-01', endDate: '2026-01-31', state: 'OPEN',
  fiscalYear: 2026, calendarName: 'FY2026', closedAt: null, lockedAt: null, reopenedAt: null, reopenReason: null,
  pendingJournals: { draft: 0, submitted: 0, approved: 0 }, ...over,
});

const reply = (status: number, body?: unknown) =>
  new Response(body === undefined ? null : JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

describe('periodsToDepreciate', () => {
  const periods = [
    period({ id: 'mar', endDate: '2026-03-31', state: 'OPEN' }),
    period({ id: 'jan', endDate: '2026-01-31', state: 'CLOSED' }),
    period({ id: 'feb', endDate: '2026-02-28', state: 'SOFT_CLOSE' }),
    period({ id: 'apr', endDate: '2026-04-30', state: 'OPEN' }),
    period({ id: 'may', endDate: '2026-05-31', state: 'FUTURE' }),
  ];

  it('offers ended periods that take postings and have no run, oldest first', () => {
    expect(periodsToDepreciate(periods, [], '2026-04-15').map((p) => p.id)).toEqual(['feb', 'mar']);
  });

  it('counts a period as ended on its last day', () => {
    expect(periodsToDepreciate(periods, [], '2026-04-30').map((p) => p.id)).toEqual(['feb', 'mar', 'apr']);
  });

  it('leaves out periods already run', () => {
    expect(periodsToDepreciate(periods, [{ periodId: 'feb' }, { periodId: null }], '2026-04-15').map((p) => p.id)).toEqual(['mar']);
  });

});

describe('API calls', () => {
  it('lists the runs', async () => {
    const fetcher = vi.fn().mockImplementation(async () => reply(200, { runs: [{ id: 'r1' }] }));
    expect(await listDepreciationRuns('tok', 'ent', fetcher)).toEqual([{ id: 'r1' }]);
    expect(fetcher.mock.calls[0]![0]).toBe('/api/v1/entities/ent/depreciation-runs');
  });

  it('runs a period dated its last day, with the key given', async () => {
    const fetcher = vi.fn().mockImplementation(async () => reply(201, { id: 'r1', totalDepreciation: '10.0000', lines: [], skipped: [] }));
    await runDepreciation('tok', 'ent', { id: 'p1', endDate: '2026-02-28' }, 'key-1', fetcher);
    const [, init] = fetcher.mock.calls[0]!;
    expect(init).toMatchObject({ method: 'POST' });
    expect(JSON.parse(init.body)).toEqual({ runDate: '2026-02-28', periodId: 'p1', idempotencyKey: 'key-1' });
  });

  it('answers nothing due as skipped assets only', async () => {
    const fetcher = vi.fn().mockImplementation(async () => reply(201, { skipped: [{ assetId: 'a', assetNumber: 'FA-1', reason: 'No accounts' }] }));
    const outcome = await runDepreciation('tok', 'ent', { id: 'p1', endDate: '2026-02-28' }, 'k', fetcher);
    expect(outcome.id).toBeUndefined();
    expect(outcome.skipped).toHaveLength(1);
  });

  it('carries the refusal code', async () => {
    const fetcher = vi.fn().mockImplementation(async () => reply(409, { error: 'Depreciation has already been run for this period', code: 'depreciation_already_run' }));
    await expect(runDepreciation('tok', 'ent', { id: 'p1', endDate: '2026-02-28' }, 'k', fetcher)).rejects.toMatchObject({ code: 'depreciation_already_run' });
  });
});
