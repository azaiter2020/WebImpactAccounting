import { describe, expect, it, vi } from 'vitest';
import {
  addPeriod, canDelete, createFiscalYear, deleteFiscalYear, describeStates, isLocked, listFiscalYears, lockFiscalYear, lockYearBlocker,
  previewFiscalYear, suggestNextPeriod, suggestNextYear,
  type FiscalYear,
} from './fiscal-years';
import type { Period } from './periods';

const fy = (over: Partial<FiscalYear>): FiscalYear => ({
  id: 'y', name: 'FY2026', year: 2026, startDate: '2026-01-01', endDate: '2026-12-31', isActive: true,
  periodCount: 12, periodStates: { FUTURE: 12 }, ...over,
});
const period = (n: number, startDate: string, endDate: string): Period => ({
  id: `p${n}`, periodNumber: n, name: null, startDate, endDate, state: 'FUTURE', fiscalYear: 2025, calendarName: 'FY2025',
  closedAt: null, lockedAt: null, reopenedAt: null, reopenReason: null, pendingJournals: { draft: 0, submitted: 0, approved: 0 },
});
const reply = (status: number, body?: unknown) =>
  new Response(body === undefined ? null : JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

describe('API calls', () => {
  it('lists, creates and deletes fiscal years, and adds periods', async () => {
    const fetcher = vi.fn().mockImplementation(async (_url: string, init?: Parameters<typeof fetch>[1]) =>
      init?.method === 'DELETE' ? reply(204) : reply(init?.method === 'POST' ? 201 : 200, { fiscalYears: [fy({})], ...fy({}) }));
    expect(await listFiscalYears('tok', 'e1', fetcher)).toHaveLength(1);
    await createFiscalYear('tok', 'e1', { year: 2027, periods: 'MONTHLY' }, fetcher);
    await deleteFiscalYear('tok', 'e1', 'y1', fetcher);
    await addPeriod('tok', 'e1', { fiscalCalendarId: 'y1', periodNumber: 3, startDate: '2025-09-01', endDate: '2025-09-30' }, fetcher);
    expect(fetcher.mock.calls.map((c) => [c[1]?.method ?? 'GET', c[0], c[1]?.body])).toEqual([
      ['GET', '/api/v1/entities/e1/fiscal-years', undefined],
      ['POST', '/api/v1/entities/e1/fiscal-years', '{"year":2027,"periods":"MONTHLY"}'],
      ['DELETE', '/api/v1/entities/e1/fiscal-years/y1', undefined],
      ['POST', '/api/v1/entities/e1/periods', '{"fiscalCalendarId":"y1","periodNumber":3,"startDate":"2025-09-01","endDate":"2025-09-30"}'],
    ]);
  });

  it('locks a fiscal year', async () => {
    const fetcher = vi.fn().mockImplementation(async () => reply(200, { ...fy({ periodStates: { LOCKED: 12 } }), periods: [] }));
    expect(isLocked(await lockFiscalYear('tok', 'e1', 'y1', fetcher))).toBe(true);
    expect(fetcher.mock.calls[0]![0]).toBe('/api/v1/entities/e1/fiscal-years/y1/lock');
    expect(fetcher.mock.calls[0]![1]).toMatchObject({ method: 'POST', headers: { Authorization: 'Bearer tok' } });
    const unclosed = vi.fn().mockImplementation(async () => reply(409, { error: 'FY2026 has not been closed to retained earnings', unclosedAccounts: 2 }));
    await expect(lockFiscalYear('tok', 'e1', 'y1', unclosed)).rejects.toThrow('not been closed to retained earnings');
  });

  it("surfaces the server's reason", async () => {
    const conflict = vi.fn().mockImplementation(async () => reply(409, { error: 'The fiscal year overlaps FY2027 (2027-01-01 to 2027-12-31)' }));
    await expect(createFiscalYear('tok', 'e1', { year: 2028, periods: 'MONTHLY' }, conflict)).rejects.toThrow('overlaps FY2027');
    const invalid = vi.fn().mockImplementation(async () => reply(400, { error: 'Invalid request', issues: [{ path: 'year', message: 'Too small' }] }));
    await expect(createFiscalYear('tok', 'e1', { year: 1, periods: 'MONTHLY' }, invalid)).rejects.toThrow('Too small');
  });
});

describe('previewFiscalYear', () => {
  const existing = [fy({}), fy({ id: 'z', name: 'FY2028', year: 2028, startDate: '2028-01-01', endDate: '2028-12-31' })];
  const form = (over: Partial<{ year: string; startDate: string; endDate: string; plan: 'MONTHLY' | 'NONE' }>) =>
    ({ year: '2027', startDate: '', endDate: '', plan: 'MONTHLY' as const, ...over });

  it('fills a calendar year with twelve months by default', () => {
    const p = previewFiscalYear(form({}), existing);
    expect(p).toMatchObject({ ok: true, startDate: '2027-01-01', endDate: '2027-12-31', warnings: [] });
    if (!p.ok) throw new Error('expected ok');
    expect(p.periods).toHaveLength(12);
    expect(p.periods[0]!.name).toBe('January 2027');
  });

  it('refuses what the server would refuse', () => {
    expect(previewFiscalYear(form({ year: '2026' }), existing)).toEqual({ ok: false, problem: 'FY2026 already uses the year 2026.' });
    expect(previewFiscalYear(form({ startDate: '2026-12-01' }), existing))
      .toEqual({ ok: false, problem: 'These dates overlap FY2026 (2026-01-01 to 2026-12-31).' });
    expect(previewFiscalYear(form({ startDate: '2027-01-01', endDate: '2028-03-31' }), [])).toEqual({ ok: false, problem: 'A fiscal year is at most 13 months long.' });
    expect(previewFiscalYear(form({ year: '27' }), [])).toEqual({ ok: false, problem: 'Enter a year between 1900 and 2999.' });
    expect(previewFiscalYear(form({ startDate: '2027-02-30' }), [])).toEqual({ ok: false, problem: 'Enter a valid start date.' });
  });

  it('warns about gaps either side and about a year without periods', () => {
    const p = previewFiscalYear(form({ startDate: '2027-02-01', endDate: '2027-11-30', plan: 'NONE' }), existing);
    expect(p).toMatchObject({
      ok: true,
      periods: [],
      warnings: [
        'No fiscal year covers 2027-01-01 to 2027-01-31, between FY2026 and this one.',
        'No fiscal year covers 2027-12-01 to 2027-12-31, between this one and FY2028.',
        'The year will have no periods: add them before anything can be posted in it.',
      ],
    });
  });
});

describe('suggestions', () => {
  it('suggests the year after the latest one, or the current calendar year', () => {
    expect(suggestNextYear([fy({}), fy({ year: 2025, startDate: '2025-01-01', endDate: '2025-12-31' })], '2026-12-08'))
      .toEqual({ year: 2027, startDate: '2027-01-01' });
    expect(suggestNextYear([fy({ year: 2027, startDate: '2026-04-06', endDate: '2027-04-05' })], '2026-12-08'))
      .toEqual({ year: 2028, startDate: '2027-04-06' });
    expect(suggestNextYear([], '2026-12-08')).toEqual({ year: 2026, startDate: '2026-01-01' });
  });

  it('suggests the next period after the last one, at most a month, inside the year', () => {
    const year = { startDate: '2025-07-01', endDate: '2025-12-15', periods: [period(1, '2025-07-01', '2025-07-31'), period(2, '2025-08-01', '2025-08-31')] };
    expect(suggestNextPeriod(year)).toEqual({ periodNumber: 3, startDate: '2025-09-01', endDate: '2025-09-30' });
    expect(suggestNextPeriod({ ...year, periods: [] })).toEqual({ periodNumber: 1, startDate: '2025-07-01', endDate: '2025-07-31' });
    expect(suggestNextPeriod({ ...year, periods: [period(1, '2025-07-01', '2025-11-30')] }))
      .toEqual({ periodNumber: 2, startDate: '2025-12-01', endDate: '2025-12-15' });
    expect(suggestNextPeriod({ ...year, periods: [period(1, '2025-07-01', '2025-12-15')] })).toBeNull();
  });
});

describe('helpers', () => {
  it('allows deleting only years whose periods are all future', () => {
    expect(canDelete({ periodStates: { FUTURE: 12 } })).toBe(true);
    expect(canDelete({ periodStates: {} })).toBe(true);
    expect(canDelete({ periodStates: { FUTURE: 11, OPEN: 1 } })).toBe(false);
  });

  it('describes period states in lifecycle order', () => {
    expect(describeStates({ FUTURE: 8, CLOSED: 3, OPEN: 1 })).toBe('1 open, 3 closed, 8 future');
    expect(describeStates({ SOFT_CLOSE: 1, LOCKED: 12 })).toBe('1 soft closed, 12 locked');
    expect(describeStates({})).toBe('No periods');
  });
});

describe('locking a year', () => {
  const y24 = fy({ id: 'a', name: 'FY2024', year: 2024, startDate: '2024-01-01', endDate: '2024-12-31', periodStates: { LOCKED: 12 } });
  const y25 = fy({ id: 'b', name: 'FY2025', year: 2025, startDate: '2025-01-01', endDate: '2025-12-31', periodStates: { CLOSED: 10, LOCKED: 2 } });
  const y26 = fy({ id: 'c', name: 'FY2026', periodStates: { CLOSED: 12 } });
  const years = [y26, y25, y24];

  it('knows a locked year', () => {
    expect(isLocked(y24)).toBe(true);
    expect(isLocked(y25)).toBe(false);
    expect(isLocked(fy({ periodCount: 0, periodStates: {} }))).toBe(false);
  });

  it('allows a year whose periods are closed once earlier years are locked', () => {
    expect(lockYearBlocker(y25, years)).toBeNull();
    expect(lockYearBlocker(y26, years)).toBe('Years lock in order: lock FY2025 first.');
    const y23 = fy({ id: 'z', name: 'FY2023', year: 2023, startDate: '2023-01-01', endDate: '2023-12-31', periodStates: { CLOSED: 12 } });
    expect(lockYearBlocker(y26, [...years, y23])).toBe('Years lock in order: lock FY2023 and 1 other earlier year first.');
  });

  it('says what stops it', () => {
    expect(lockYearBlocker(fy({ periodStates: { OPEN: 1, CLOSED: 10, FUTURE: 1 } }), [])).toBe('Close every period of FY2026 first: 1 open, 1 future.');
    expect(lockYearBlocker(y24, years)).toBe('FY2024 is already locked.');
    expect(lockYearBlocker(fy({ periodCount: 0, periodStates: {} }), [])).toBe('FY2026 has no periods to lock.');
  });
});
