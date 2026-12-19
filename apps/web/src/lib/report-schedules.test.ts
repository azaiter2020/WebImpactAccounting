import { describe, expect, it, vi } from 'vitest';
import {
  cronFor, definitionCode, definitionFor, definitionStatement, describeTiming, parseRecipients, timingOf, updateSchedule, type ReportDefinition,
} from './report-schedules';

const reply = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

describe('timings', () => {
  it('turns daily, weekly and monthly times into cron and back', () => {
    for (const timing of [
      { every: 'day', hour: 7, minute: 0 },
      { every: 'week', weekday: 1, hour: 18, minute: 30 },
      { every: 'month', day: 1, hour: 6, minute: 5 },
    ] as const) {
      expect(timingOf(cronFor(timing))).toEqual(timing);
    }
    expect(cronFor({ every: 'week', weekday: 5, hour: 9, minute: 15 })).toBe('15 9 * * 5');
  });

  it('has no words for other expressions, and shows them as they are', () => {
    expect(timingOf('0 7 * * 1-5')).toBeNull();
    expect(timingOf('0 7 1 1 *')).toBeNull();
    expect(timingOf('0 24 * * *')).toBeNull();
    expect(timingOf('0 7 * *')).toBeNull();
    expect(describeTiming('0 7 * * 1-5')).toBe('0 7 * * 1-5');
  });

  it('describes a timing in English and Arabic', () => {
    expect(describeTiming('0 7 * * *')).toBe('Every day at 07:00');
    expect(describeTiming('30 18 * * 1')).toBe('Every Monday at 18:30');
    expect(describeTiming('5 6 1 * *')).toBe('On day 1 of every month at 06:05');
    expect(describeTiming('30 18 * * 1', 'ar')).toBe('كل يوم الاثنين الساعة 18:30');
    expect(describeTiming('0 7 * * *', 'ar')).toBe('كل يوم الساعة 07:00');
  });
});

describe('recipients', () => {
  it('splits a typed list, lower case, each once', () => {
    expect(parseRecipients(' A@x.com, b@x.com;a@x.com\nc@x.com  ')).toEqual(['a@x.com', 'b@x.com', 'c@x.com']);
    expect(parseRecipients('  ')).toEqual([]);
  });
});

describe('report definitions', () => {
  const def = (over: Partial<ReportDefinition>): ReportDefinition => ({
    id: 'd1', code: 'X', name: 'X', reportType: 'STATEMENT', legalEntityId: 'e1', layout: { statement: 'balance-sheet' }, isActive: true, ...over,
  });

  it('knows which statement a definition runs', () => {
    expect(definitionStatement(def({}))).toBe('balance-sheet');
    expect(definitionStatement(def({ layout: { statementLayoutCode: 'MY' } }))).toBeNull();
    expect(definitionStatement(def({ reportType: 'KPI', layout: {} }))).toBe('kpis');
    expect(definitionStatement(def({ reportType: 'KPI', layout: { kpis: ['current_ratio'] } }))).toBeNull();
    expect(definitionStatement(def({ reportType: 'DASHBOARD' }))).toBeNull();
    expect(definitionCode('kpis', '22222222-2222-4222-a222-222222222222')).toBe('SCHED-KPIS-22222222');
    expect(definitionCode('profit-and-loss', '22222222-2222-4222-a222-222222222222')).toBe('SCHED-PROFIT-AND-LOSS-22222222');
  });

  it('reuses the company\'s active definition, else makes one', async () => {
    const fetcher = vi.fn(async () => reply(201, { id: 'new' })) as unknown as typeof fetch;
    expect(await definitionFor('tok', 'e1', 'balance-sheet', 'BS', [def({})], fetcher)).toBe('d1');
    expect(fetcher).not.toHaveBeenCalled();
    const others = [def({ isActive: false }), def({ legalEntityId: 'e2' }), def({ layout: { statement: 'cash-flow' } })];
    expect(await definitionFor('tok', 'e1', 'balance-sheet', 'Balance sheet', others, fetcher)).toBe('new');
    const [url, init] = (fetcher as unknown as ReturnType<typeof vi.fn>).mock.calls[0] as [string, { method: string; body: string }];
    expect(url).toBe('/api/v1/reports/definitions');
    expect(JSON.parse(init.body)).toEqual({
      code: 'SCHED-BALANCE-SHEET-e1', name: 'Balance sheet', reportType: 'STATEMENT', legalEntityId: 'e1', layout: { statement: 'balance-sheet' },
    });
    expect(await definitionFor('tok', 'e1', 'kpis', 'Key ratios', [def({})], fetcher)).toBe('new');
    const [, kpiInit] = (fetcher as unknown as ReturnType<typeof vi.fn>).mock.calls[1] as [string, { body: string }];
    expect(JSON.parse(kpiInit.body)).toEqual({ code: 'SCHED-KPIS-e1', name: 'Key ratios', legalEntityId: 'e1', reportType: 'KPI', layout: {} });
  });

  it('sends whether to attach the figures as a CSV file', async () => {
    const fetcher = vi.fn().mockImplementation(async () => reply(200, { id: 's1', attachCsv: true }));
    await updateSchedule('tok', 's1', { attachCsv: true }, fetcher as unknown as typeof fetch);
    const [url, init] = fetcher.mock.calls[0] as [string, { method: string; body: string }];
    expect(url).toBe('/api/v1/reports/schedules/s1');
    expect(init.method).toBe('PATCH');
    expect(JSON.parse(init.body)).toEqual({ attachCsv: true });
  });

  it('passes on the API refusal', async () => {
    const fetcher = (async () => reply(400, { error: 'Reports are emailed only to members of this company who may read reports: x@y.z is not' })) as unknown as typeof fetch;
    await expect(updateSchedule('tok', 's1', { recipients: ['x@y.z'] }, fetcher)).rejects.toThrow('x@y.z is not');
  });
});
