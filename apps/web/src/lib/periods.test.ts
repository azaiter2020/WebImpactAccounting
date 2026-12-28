import { describe, expect, it, vi } from 'vitest';
import {
  PeriodError, actionLabel, actionsFor, checklistProgress, describePending, fetchChecklist, signOffStep, groupByYear, isOverdue, listPeriods, localToday, lockBlocker, periodAction, periodLabel, periodTitle, stateLabel, stepNote, stepText, unposted,
  type Period,
} from './periods';
import { notificationLink } from './notifications';

const period = (over: Partial<Period>): Period => ({
  id: 'p', periodNumber: 1, name: null, startDate: '2026-01-01', endDate: '2026-01-31', state: 'OPEN',
  fiscalYear: 2026, calendarName: 'FY2026', closedAt: null, lockedAt: null, reopenedAt: null, reopenReason: null,
  pendingJournals: { draft: 0, submitted: 0, approved: 0 }, ...over,
});

const reply = (status: number, body?: unknown) =>
  new Response(body === undefined ? null : JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

describe('API calls', () => {
  it('lists an entity\'s periods', async () => {
    const fetcher = vi.fn().mockImplementation(async () => reply(200, { periods: [period({})] }));
    expect(await listPeriods('tok', 'ent', fetcher)).toHaveLength(1);
    expect(fetcher.mock.calls[0]![0]).toBe('/api/v1/entities/ent/periods');
    expect(fetcher.mock.calls[0]![1]).toMatchObject({ headers: { Authorization: 'Bearer tok' } });
  });

  it('sends force with close, and no body otherwise', async () => {
    const fetcher = vi.fn().mockImplementation(async () => reply(200, period({})));
    await periodAction('tok', 'p1', 'close', { force: true }, fetcher);
    await periodAction('tok', 'p1', 'open', {}, fetcher);
    await periodAction('tok', 'p1', 'soft-close', {}, fetcher);
    await periodAction('tok', 'p1', 'lock', {}, fetcher);
    expect(fetcher.mock.calls.map((c) => [c[0], c[1].body])).toEqual([
      ['/api/v1/periods/p1/close', '{"force":true}'],
      ['/api/v1/periods/p1/open', undefined],
      ['/api/v1/periods/p1/soft-close', undefined],
      ['/api/v1/periods/p1/lock', undefined],
    ]);
    expect(fetcher.mock.calls[0]![1].headers).toMatchObject({ 'Content-Type': 'application/json' });
    expect(fetcher.mock.calls[1]![1].headers).not.toHaveProperty('Content-Type');
  });

  it('carries the unposted journals of a refused close', async () => {
    const pendingJournals = { draft: 2, submitted: 1, approved: 0 };
    const fetcher = vi.fn().mockImplementation(async () => reply(409, { error: '3 journal(s) ...', pendingJournals }));
    const error = await periodAction('tok', 'p1', 'close', {}, fetcher).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(PeriodError);
    expect(error).toMatchObject({ message: '3 journal(s) ...', status: 409, pendingJournals });
  });

  it('carries the earlier periods of a refused lock', async () => {
    const fetcher = vi.fn().mockImplementation(async () => reply(409, { error: 'Periods lock in order: ...', unlockedEarlierPeriods: ['p0'] }));
    const error = await periodAction('tok', 'p1', 'lock', {}, fetcher).catch((e: unknown) => e);
    expect(error).toMatchObject({ message: 'Periods lock in order: ...', status: 409, unlockedEarlierPeriods: ['p0'] });
  });

  it('prefers the first validation issue, then the error, then a fallback', async () => {
    const issue = vi.fn().mockImplementation(async () => reply(400, { error: 'Invalid request', issues: [{ path: 'reason', message: 'A reason is required' }] }));
    await expect(periodAction('tok', 'p1', 'close', {}, issue)).rejects.toThrow('A reason is required');
    await expect(periodAction('tok', 'p1', 'open', {}, vi.fn().mockImplementation(async () => reply(403, { error: 'Insufficient permissions' }))))
      .rejects.toThrow('Insufficient permissions');
    await expect(listPeriods('tok', 'e', vi.fn().mockImplementation(async () => new Response('bad gateway', { status: 502 }))))
      .rejects.toThrow('Unable to load periods');
  });
});

describe('actionsFor', () => {
  it('offers what each state allows', () => {
    expect(actionsFor('FUTURE')).toEqual(['open']);
    expect(actionsFor('OPEN')).toEqual(['soft-close', 'close']);
    expect(actionsFor('SOFT_CLOSE')).toEqual(['close', 'reopen']);
    expect(actionsFor('CLOSED')).toEqual(['lock', 'reopen']);
    expect(actionsFor('LOCKED')).toEqual(['reopen']);
  });
});

describe('helpers', () => {
  it('labels periods', () => {
    expect(periodLabel({ name: 'March', periodNumber: 3 })).toBe('March');
    expect(periodLabel({ name: null, periodNumber: 3 })).toBe('Period 3');
  });

  it('counts and describes unposted journals', () => {
    expect(unposted({ draft: 2, submitted: 1, approved: 1 })).toBe(4);
    expect(describePending({ draft: 1, submitted: 2, approved: 1 })).toBe('1 draft, 2 awaiting approval, 1 approved, not posted');
    expect(describePending({ draft: 3, submitted: 0, approved: 0 })).toBe('3 drafts');
    expect(describePending({ draft: 0, submitted: 0, approved: 0 })).toBe('');
  });

  it('flags ended periods that still take postings', () => {
    expect(isOverdue({ endDate: '2026-11-30', state: 'OPEN' }, '2026-12-08')).toBe(true);
    expect(isOverdue({ endDate: '2026-11-30', state: 'SOFT_CLOSE' }, '2026-12-08')).toBe(true);
    expect(isOverdue({ endDate: '2026-12-08', state: 'OPEN' }, '2026-12-08')).toBe(false); // ends today
    expect(isOverdue({ endDate: '2026-11-30', state: 'CLOSED' }, '2026-12-08')).toBe(false);
  });

  it('groups by fiscal year, newest year first, periods in date order', () => {
    const groups = groupByYear([
      period({ id: 'b', fiscalYear: 2026, startDate: '2026-02-01' }),
      period({ id: 'n', fiscalYear: 2027, startDate: '2027-01-01' }),
      period({ id: 'a', fiscalYear: 2026, startDate: '2026-01-01' }),
    ]);
    expect(groups.map((g) => [g.year, g.periods.map((p) => p.id)])).toEqual([[2027, ['n']], [2026, ['a', 'b']]]);
  });

  it('formats the local date', () => {
    expect(localToday(new Date(2026, 0, 5, 23, 30))).toBe('2026-01-05');
  });
});

describe('lockBlocker', () => {
  const sep = period({ id: 's', name: 'September', startDate: '2026-09-01', endDate: '2026-09-30', state: 'LOCKED' });
  const oct = period({ id: 'o', name: 'October', startDate: '2026-10-01', endDate: '2026-10-31', state: 'CLOSED' });
  const nov = period({ id: 'n', name: 'November', startDate: '2026-11-01', endDate: '2026-11-30', state: 'CLOSED' });
  const dec = period({ id: 'd', name: 'December', startDate: '2026-12-01', endDate: '2026-12-31', state: 'OPEN' });
  const all = [dec, nov, sep, oct];

  it('allows the earliest closed period once everything before it is locked', () => {
    expect(lockBlocker(oct, all, false)).toBeNull();
  });

  it('names the first earlier period to lock', () => {
    expect(lockBlocker(nov, all, false)).toBe('Periods lock in date order: lock October 2026 (closed) first.');
    const jan = period({ id: 'j', name: 'January', fiscalYear: 2027, startDate: '2027-01-01', endDate: '2027-01-31', state: 'CLOSED' });
    expect(lockBlocker(jan, [...all, jan], false)).toBe('Periods lock in date order: lock October 2026 (closed) and 2 other earlier periods first.');
  });

  it('waits for a pending reopen request, and only locks closed periods', () => {
    expect(lockBlocker(oct, all, true)).toBe('A reopen request for this period is pending: approve, reject or cancel it first.');
    expect(lockBlocker(dec, all, false)).toBe('Only a closed period can be locked; this one is open.');
  });
});

describe('notificationLink', () => {
  it('links period close reminders to their period', () => {
    const id = '0b6f3f9e-8f1c-4c55-9d1e-3c2b8f7a6d5e';
    expect(notificationLink({ kind: 'period_close_reminder', data: { periodId: id } }))
      .toEqual({ href: `/periods#period-${id}`, label: 'View period', key: 'notif.link.period' });
    expect(notificationLink({ kind: 'period_close_reminder', data: { periodId: '"><script>' } })).toBeNull();
    expect(notificationLink({ kind: 'other', data: { periodId: id } })).toBeNull();
  });
});

describe('close checklist', () => {
  it('loads the checklist and signs steps off', async () => {
    const checklist = { periodId: 'p1', periodState: 'OPEN', editable: true, complete: false, remaining: 7, steps: [] };
    const fetcher = vi.fn().mockImplementation(async () => reply(200, checklist));
    expect(await fetchChecklist('tok', 'p1', fetcher)).toEqual(checklist);
    await signOffStep('tok', 'p1', 'ACCRUALS', 'DONE', undefined, fetcher);
    await signOffStep('tok', 'p1', 'FX_REVALUATION', 'NOT_APPLICABLE', 'Single currency', fetcher);
    expect(fetcher.mock.calls.map((c) => [c[1].method ?? 'GET', c[0], c[1].body])).toEqual([
      ['GET', '/api/v1/periods/p1/checklist', undefined],
      ['PUT', '/api/v1/periods/p1/checklist/ACCRUALS', '{"status":"DONE"}'],
      ['PUT', '/api/v1/periods/p1/checklist/FX_REVALUATION', '{"status":"NOT_APPLICABLE","note":"Single currency"}'],
    ]);
  });

  it('carries the remaining steps of a refused close', async () => {
    const fetcher = vi.fn().mockImplementation(async () => reply(409, { error: 'The close checklist is not complete', remainingSteps: ['ACCRUALS'] }));
    const error = await periodAction('tok', 'p1', 'close', {}, fetcher).catch((e: unknown) => e);
    expect(error).toMatchObject({ status: 409, remainingSteps: ['ACCRUALS'] });
    expect((error as PeriodError).pendingJournals).toBeUndefined();
  });

  it('describes progress', () => {
    const steps = Array.from({ length: 9 }, () => ({}));
    expect(checklistProgress({ steps: steps as never, remaining: 3 })).toBe('6 of 9 steps complete');
  });
});

describe('periods in Arabic', () => {
  it('names periods, pending journals, blockers and progress in Arabic', () => {
    expect(periodLabel(period({ periodNumber: 3 }), 'ar')).toBe('الفترة 3');
    expect(stateLabel('SOFT_CLOSE', 'ar')).toBe('مقفلة مبدئياً');
    expect(stateLabel('ODD', 'ar')).toBe('ODD');
    expect(actionLabel('reopen', 'ar')).toBe('طلب إعادة فتح');
    expect(describePending({ draft: 2, submitted: 1, approved: 0 }, 'ar')).toBe('مسودات: 2، بانتظار الموافقة: 1');
    expect(lockBlocker(period({ state: 'OPEN' }), [], false, 'ar')).toBe('لا تُغلق نهائياً إلا فترة مقفلة؛ وهذه الفترة مفتوحة.');
    const steps = Array.from({ length: 9 }, () => ({}));
    expect(checklistProgress({ steps: steps as never, remaining: 3 }, 'ar')).toBe('الخطوات المكتملة: 6 من 9');
  });

  it('shows Arabic step text for a known code and the API text otherwise', () => {
    const step = { code: 'BANK_RECONCILIATION', title: 'Bank reconciliation', description: 'Every bank account is reconciled.' };
    expect(stepText(step, 'ar').title).toBe('التسوية المصرفية');
    expect(stepText(step, 'en')).toEqual({ title: step.title, description: step.description });
    expect(stepText({ ...step, code: 'NEW_STEP' }, 'ar').title).toBe('Bank reconciliation');
  });
});

describe('period names', () => {
  it('shows a month-named period in Arabic and keeps other names', () => {
    expect(periodLabel(period({ name: 'January 2026', startDate: '2026-01-01' }), 'ar')).toBe('كانون الثاني 2026');
    expect(periodLabel(period({ name: 'January 2026', startDate: '2026-01-01' }))).toBe('January 2026');
    expect(periodLabel(period({ name: 'Opening', startDate: '2026-01-01' }), 'ar')).toBe('Opening');
  });

  it('adds the fiscal year only when the name lacks it', () => {
    expect(periodTitle(period({ periodNumber: 3 }))).toBe('Period 3 2026');
    expect(periodTitle(period({ name: 'January 2026' }))).toBe('January 2026');
  });
});

describe('the system\'s own checklist notes', () => {
  it('words the depreciation note from its facts, in the locale; a user\'s note stays as written', () => {
    const dep = (depreciation: { hasRun: boolean; runAt: string | null; assetsInService: number }) => ({ code: 'DEPRECIATION', note: 'server words', depreciation });
    expect(stepNote(dep({ hasRun: true, runAt: '2026-12-31T10:00:00Z', assetsInService: 3 }), 'ar')).toBe('احتُسب الاستهلاك لهذه الفترة.');
    expect(stepNote(dep({ hasRun: false, runAt: null, assetsInService: 0 }), 'en')).toBe('No active asset is in service by the end of the period.');
    expect(stepNote(dep({ hasRun: false, runAt: null, assetsInService: 2 }), 'ar')).toBe('أصول فعّالة في الخدمة: 2؛ ولم يُحتسب الاستهلاك لهذه الفترة بعد.');
    expect(stepNote({ code: 'BANK_RECONCILIATION', note: 'All agree' }, 'ar')).toBe('All agree');
    expect(stepNote({ code: 'DEPRECIATION', note: 'from an older server' }, 'ar')).toBe('from an older server');
  });
});
