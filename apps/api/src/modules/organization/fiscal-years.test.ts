import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { TestData, call, integrationEnabled, login, startApp, type TestTenant } from '../../test/fixtures.js';
import { constraintConflict } from './calendar-conflicts.js';
import { addMonths, defaultEndDate, fiscalYearDatesProblem, monthlyPeriods } from './fiscal-years.js';

describe('calendar arithmetic', () => {
  it('adds months, keeping the day or the month end', () => {
    expect(addMonths('2026-01-15', 1)).toBe('2026-02-15');
    expect(addMonths('2026-01-31', 1)).toBe('2026-02-28');
    expect(addMonths('2028-01-31', 1)).toBe('2028-02-29');
    expect(addMonths('2026-11-30', 2)).toBe('2027-01-30');
  });

  it('ends a default fiscal year twelve months later, less a day', () => {
    expect(defaultEndDate('2026-01-01')).toBe('2026-12-31');
    expect(defaultEndDate('2026-04-06')).toBe('2027-04-05');
    expect(defaultEndDate('2027-03-01')).toBe('2028-02-29');
  });

  it('plans calendar months, named after the month', () => {
    const periods = monthlyPeriods('2026-01-01', '2026-12-31');
    expect(periods).toHaveLength(12);
    expect(periods[0]).toEqual({ periodNumber: 1, name: 'January 2026', startDate: '2026-01-01', endDate: '2026-01-31' });
    expect(periods[1]).toEqual({ periodNumber: 2, name: 'February 2026', startDate: '2026-02-01', endDate: '2026-02-28' });
    expect(periods[11]).toEqual({ periodNumber: 12, name: 'December 2026', startDate: '2026-12-01', endDate: '2026-12-31' });
  });

  it('plans months from an odd start day, unnamed, and a short last period', () => {
    const periods = monthlyPeriods('2026-04-06', '2027-04-05');
    expect(periods).toHaveLength(12);
    expect(periods[0]).toEqual({ periodNumber: 1, name: null, startDate: '2026-04-06', endDate: '2026-05-05' });
    expect(periods[11]).toEqual({ periodNumber: 12, name: null, startDate: '2027-03-06', endDate: '2027-04-05' });
    expect(monthlyPeriods('2026-07-01', '2026-09-15').map((p) => [p.startDate, p.endDate, p.name])).toEqual([
      ['2026-07-01', '2026-07-31', 'July 2026'], ['2026-08-01', '2026-08-31', 'August 2026'], ['2026-09-01', '2026-09-15', null],
    ]);
  });

  it('leaves no gap and no overlap from a month-end start', () => {
    const periods = monthlyPeriods('2026-01-31', '2027-01-30');
    for (let i = 1; i < periods.length; i++) {
      const prevEnd = new Date(`${periods[i - 1]!.endDate}T00:00:00Z`);
      prevEnd.setUTCDate(prevEnd.getUTCDate() + 1);
      expect(prevEnd.toISOString().slice(0, 10)).toBe(periods[i]!.startDate);
    }
    expect(periods.at(-1)!.endDate).toBe('2027-01-30');
  });

  it('limits a fiscal year to 13 months', () => {
    expect(fiscalYearDatesProblem('2026-01-01', '2027-01-31')).toBeNull();
    expect(fiscalYearDatesProblem('2026-01-01', '2027-02-01')).toBe('A fiscal year is at most 13 months long');
    expect(fiscalYearDatesProblem('2026-01-02', '2026-01-01')).toBe('endDate must not be before startDate');
  });

  it('names database conflicts', () => {
    expect(constraintConflict({ code: '23P01', constraint: 'fiscal_calendar_no_overlap' })).toMatch(/overlaps another fiscal year/);
    expect(constraintConflict({ code: '23P01', constraint: 'period_no_overlap' })).toMatch(/overlaps another period/);
    expect(constraintConflict({ code: '23505', constraint: 'period_fiscal_calendar_id_period_number_key' })).toMatch(/period number/);
    expect(constraintConflict({ code: '23505', constraint: 'fiscal_calendar_legal_entity_id_year_key' })).toMatch(/already has a fiscal year/);
    expect(constraintConflict({ code: '23514', constraint: 'period_within_fiscal_year' })).toMatch(/outside its fiscal year/);
    expect(constraintConflict({ code: '42P01' })).toBeNull();
    expect(constraintConflict(new Error('x'))).toBeNull();
  });
});

describe.skipIf(!integrationEnabled)('fiscal years', () => {
  let app: FastifyInstance;
  let data: TestData;
  let T: TestTenant;
  let U: TestTenant;
  let admin: string;
  let clerk: string;
  let outsider: string;
  let author: string;
  const ids: Record<string, string> = {};

  const create = (body: object, token = admin) => call(app, 'POST', `/entities/${T.entityId}/fiscal-years`, { token, body });
  const addPeriod = (body: object) => call(app, 'POST', `/entities/${T.entityId}/periods`, { token: admin, body });

  beforeAll(async () => {
    app = await startApp();
    data = new TestData();
    T = await data.tenant('fy');
    U = await data.tenant('fy-other');
    const adminUser = await data.user('fy-admin', { tenant: T, role: 'tenant_admin' });
    author = adminUser.id;
    admin = (await login(app, adminUser.email)).accessToken;
    clerk = (await login(app, (await data.user('fy-clerk', { tenant: T, role: 'ap_clerk' })).email)).accessToken;
    outsider = (await login(app, (await data.user('fy-outsider', { tenant: U, role: 'tenant_admin' })).email)).accessToken;
    ids['2026'] = (await data.owner.query('SELECT fiscal_calendar_id FROM period WHERE id = $1', [T.periodId])).rows[0].fiscal_calendar_id;
  });

  afterAll(async () => {
    await app?.close();
    await data?.cleanup();
  });

  it('creates a calendar year with twelve monthly periods, all future', async () => {
    const res = await create({ year: 2027 });
    expect(res.status).toBe(201);
    ids['2027'] = res.body.id;
    expect(res.body).toMatchObject({
      name: 'FY2027', year: 2027, startDate: '2027-01-01', endDate: '2027-12-31', isActive: true, periodCount: 12, periodStates: { FUTURE: 12 },
    });
    expect(res.body.periods.map((p: any) => [p.periodNumber, p.name, p.startDate, p.endDate, p.state])[1])
      .toEqual([2, 'February 2027', '2027-02-01', '2027-02-28', 'FUTURE']);
    expect(res.body.periods.at(-1)).toMatchObject({ periodNumber: 12, name: 'December 2027', endDate: '2027-12-31', fiscalYear: 2027 });
  });

  it('creates a year with its own start, name and no periods', async () => {
    const odd = await create({ year: 2029, name: 'Year to April 2029', startDate: '2028-04-06' });
    expect(odd.status).toBe(201);
    ids['2029'] = odd.body.id;
    expect(odd.body).toMatchObject({ name: 'Year to April 2029', startDate: '2028-04-06', endDate: '2029-04-05', periodCount: 12 });
    expect(odd.body.periods[0]).toMatchObject({ name: null, startDate: '2028-04-06', endDate: '2028-05-05' });

    const empty = await create({ year: 2025, startDate: '2025-07-01', endDate: '2025-12-31', periods: 'NONE' });
    expect(empty.status).toBe(201);
    ids['2025'] = empty.body.id;
    expect(empty.body).toMatchObject({ periodCount: 0, periodStates: {}, periods: [] });
  });

  it('refuses a duplicate year, an overlap, bad dates and a year over 13 months', async () => {
    const duplicate = await create({ year: 2027, startDate: '2030-01-01' });
    expect(duplicate.status).toBe(409);
    expect(duplicate.body.error).toBe('This entity already has a fiscal year for 2027 (FY2027)');
    const overlap = await create({ year: 2028, startDate: '2027-12-01' });
    expect(overlap.status).toBe(409);
    expect(overlap.body.error).toBe('The fiscal year overlaps FY2027 (2027-01-01 to 2027-12-31)');
    expect((await create({ year: 2031, startDate: '2031-01-01', endDate: '2032-03-31' })).body.error).toBe('A fiscal year is at most 13 months long');
    expect((await create({ year: 2031, startDate: '2031-02-30' })).status).toBe(400);
    expect((await create({ year: 2031, periods: 'WEEKLY' })).status).toBe(400);
  });

  it('adds periods one by one only inside the year, without overlap or a reused number', async () => {
    const july = await addPeriod({ fiscalCalendarId: ids['2025'], periodNumber: 1, name: 'July 2025', startDate: '2025-07-01', endDate: '2025-07-31' });
    expect(july.status).toBe(201);
    const cases: [object, number, string][] = [
      [{ periodNumber: 2, startDate: '2025-07-15', endDate: '2025-08-14' }, 409, 'The period overlaps period 1 (2025-07-01 to 2025-07-31)'],
      [{ periodNumber: 1, startDate: '2025-08-01', endDate: '2025-08-31' }, 409, 'Period 1 already exists in FY2025'],
      [{ periodNumber: 2, startDate: '2025-12-01', endDate: '2026-01-31' }, 409, 'The period must lie within FY2025 (2025-07-01 to 2025-12-31)'],
      [{ periodNumber: 2, startDate: '2025-08-31', endDate: '2025-08-01' }, 400, 'endDate must not be before startDate'],
    ];
    for (const [body, status, error] of cases) {
      const res = await addPeriod({ fiscalCalendarId: ids['2025'], ...body });
      expect([res.status, res.body.error]).toEqual([status, error]);
    }
    expect((await addPeriod({ fiscalCalendarId: ids['2025'], periodNumber: 2, startDate: '2025-08-01', endDate: '2025-08-31' })).status).toBe(201);
  });

  it('lists the years newest first and shows one with its periods', async () => {
    const list = await call(app, 'GET', `/entities/${T.entityId}/fiscal-years`, { token: clerk });
    expect(list.status).toBe(200);
    expect(list.body.fiscalYears.map((y: any) => [y.year, y.periodCount, y.periodStates])).toEqual([
      [2029, 12, { FUTURE: 12 }], [2027, 12, { FUTURE: 12 }], [2026, 1, { OPEN: 1 }], [2025, 2, { FUTURE: 2 }],
    ]);
    const one = await call(app, 'GET', `/entities/${T.entityId}/fiscal-years/${ids['2025']}`, { token: clerk });
    expect(one.body.periods.map((p: any) => p.name)).toEqual(['July 2025', null]);
  });

  it('deletes a year only while nothing has happened in it', async () => {
    const del = (key: string, token = admin) => call(app, 'DELETE', `/entities/${T.entityId}/fiscal-years/${ids[key]}`, { token });

    expect((await del('2026')).body.error).toBe('1 period(s) of this fiscal year have been opened; it can no longer be deleted');

    const first2029 = (await data.owner.query('SELECT id FROM period WHERE fiscal_calendar_id = $1 AND period_number = 1', [ids['2029']])).rows[0].id;
    await data.owner.query(
      `INSERT INTO journal_header (tenant_id, legal_entity_id, journal_number, source, accounting_date, document_date, period_id,
         transaction_currency, exchange_rate, functional_currency, idempotency_key, created_by, status, description)
       VALUES ($1, $2, 'JE-FY-1', 'MANUAL', '2028-04-10', '2028-04-10', $3, 'USD', 1, 'USD', 'JE-FY-1', $4, 'DRAFT', 'early draft')`,
      [T.tenantId, T.entityId, first2029, author]
    );
    const withJournal = await del('2029');
    expect([withJournal.status, withJournal.body.error]).toEqual([409, '1 journal(s) are dated in this fiscal year; it can no longer be deleted']);

    expect((await del('2027', clerk)).status).toBe(403);
    expect((await del('2027')).status).toBe(204);
    expect((await call(app, 'GET', `/entities/${T.entityId}/fiscal-years/${ids['2027']}`, { token: admin })).status).toBe(404);
    expect((await data.owner.query('SELECT count(*)::int AS n FROM period WHERE fiscal_calendar_id = $1', [ids['2027']])).rows[0].n).toBe(0);
    // Its dates are free again.
    expect((await create({ year: 2027 })).status).toBe(201);
  });

  it('keeps other tenants out', async () => {
    expect((await call(app, 'GET', `/entities/${T.entityId}/fiscal-years`, { token: outsider })).status).toBe(404);
    expect((await call(app, 'GET', `/entities/${U.entityId}/fiscal-years/${ids['2025']}`, { token: outsider })).status).toBe(404);
    expect((await call(app, 'DELETE', `/entities/${U.entityId}/fiscal-years/${ids['2025']}`, { token: outsider })).status).toBe(404);
    expect((await call(app, 'POST', `/entities/${U.entityId}/periods`, {
      token: outsider, body: { fiscalCalendarId: ids['2025'], periodNumber: 5, startDate: '2025-11-01', endDate: '2025-11-30' },
    })).status).toBe(404);
  });

  it('is enforced by the database too', async () => {
    const sqlState = (sql: string, params: unknown[]) => data.owner.query(sql, params).then(() => 'ok', (e: { code: string }) => e.code);
    expect(await sqlState(
      `INSERT INTO fiscal_calendar (legal_entity_id, name, year, start_date, end_date) VALUES ($1, 'X', 2040, '2026-06-01', '2027-05-31')`, [T.entityId]
    )).toBe('23P01');
    expect(await sqlState(
      `INSERT INTO period (fiscal_calendar_id, period_number, start_date, end_date) VALUES ($1, 9, '2025-08-15', '2025-09-15')`, [ids['2025']]
    )).toBe('23P01');
    expect(await sqlState(
      `INSERT INTO period (fiscal_calendar_id, period_number, start_date, end_date) VALUES ($1, 9, '2025-12-01', '2026-01-15')`, [ids['2025']]
    )).toBe('23514');
    expect(await sqlState(`UPDATE fiscal_calendar SET end_date = '2025-07-15' WHERE id = $1`, [ids['2025']])).toBe('23514');
    expect(await sqlState(
      `INSERT INTO period (fiscal_calendar_id, period_number, start_date, end_date) VALUES ($1, 14, '2025-10-01', '2025-10-31')`, [ids['2025']]
    )).toBe('23514');
  });
});
