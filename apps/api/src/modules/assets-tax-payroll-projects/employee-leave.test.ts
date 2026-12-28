import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { TestData, call, integrationEnabled, login, startApp, type TestTenant } from '../../test/fixtures.js';
import { calendarDays, leaveDatesProblem } from './employee-leave.js';

describe('leave dates', () => {
  it('counts calendar days and refuses leave ending first, crossing the year or longer than its days', () => {
    expect(calendarDays('2026-03-01', '2026-03-01')).toBe(1);
    expect(calendarDays('2026-02-27', '2026-03-02')).toBe(4);
    expect(leaveDatesProblem({ startDate: '2026-03-01', endDate: '2026-03-05', days: '5' })).toBeNull();
    expect(leaveDatesProblem({ startDate: '2026-03-01', endDate: '2026-03-05', days: '3.5' })).toBeNull();
    expect(leaveDatesProblem({ startDate: '2026-03-05', endDate: '2026-03-01', days: '1' })?.body.code).toBe('employee_leave_dates');
    expect(leaveDatesProblem({ startDate: '2026-12-30', endDate: '2027-01-02', days: '2' })?.body.code).toBe('employee_leave_year');
    expect(leaveDatesProblem({ startDate: '2026-03-01', endDate: '2026-03-02', days: '3' })?.body.code).toBe('employee_leave_days');
  });
});

/** Leave: recorded by the payroll officer, decided by someone else, counted against the year's entitlement. */
describe.skipIf(!integrationEnabled)('employee leave', () => {
  let app: FastifyInstance;
  let data: TestData;
  let T: TestTenant;
  let admin: string;
  let officer: string;
  let chief: string;
  let rana: string;
  let sami: string;
  const path = (rest = '') => `/entities/${T.entityId}/employee-leave${rest}`;
  const record = (body: Record<string, unknown>, token = officer) =>
    call(app, 'POST', path(), { token, body: { employeeId: rana, leaveType: 'ANNUAL', idempotencyKey: randomUUID(), ...body } });
  const decide = (id: string, step: 'approve' | 'reject' | 'cancel', token = chief) => call(app, 'POST', path(`/${id}/${step}`), { token, body: {} });
  const balances = async (year = 2026) => {
    const r = await call(app, 'GET', path(`/balances?year=${year}`), { token: chief });
    return r.body.balances as Array<Record<string, unknown> & { employee: { number: string } }>;
  };

  beforeAll(async () => {
    app = await startApp();
    data = new TestData();
    T = await data.tenant('employee-leave');
    admin = (await login(app, (await data.user('lv-admin', { tenant: T, role: 'tenant_admin' })).email)).accessToken;
    officer = (await login(app, (await data.user('lv-officer', { tenant: T, role: 'payroll_officer' })).email)).accessToken;
    chief = (await login(app, (await data.user('lv-chief', { tenant: T, role: 'chief_accountant' })).email)).accessToken;
    const employee = async (number: string, first: string, start: string, end: string | null) => (await data.owner.query(
      `INSERT INTO payroll_employee (tenant_id, legal_entity_id, employee_number, first_name, last_name, contract_start_date, contract_end_date)
       VALUES ($1, $2, $3, $4, 'Haddad', $5, $6) RETURNING id`, [T.tenantId, T.entityId, number, first, start, end]
    )).rows[0].id as string;
    rana = await employee('E-1', 'Rana', '2025-01-01', null);
    sami = await employee('E-2', 'Sami', '2026-03-01', '2026-10-31');
  });

  afterAll(async () => {
    await data?.cleanup();
    await app?.close();
  });

  it('sets an entitlement only for those who manage leave', async () => {
    const set = (days: unknown, token = officer, id = rana) => call(app, 'PUT', `/entities/${T.entityId}/payroll-employees/${id}/leave-entitlement`, { token, body: { annualLeaveDays: days } });
    expect((await set('15')).body).toEqual({ employeeId: rana, annualLeaveDays: '15.00' });
    expect((await set('15', chief)).status).toBe(403);
    expect((await set('400')).body.code).toBe('employee_leave_entitlement');
    expect((await set(null, officer, sami)).body.annualLeaveDays).toBeNull();
  });

  it('refuses leave outside the contract, over another request, or from someone without the right', async () => {
    expect((await record({ employeeId: sami, startDate: '2026-02-20', endDate: '2026-03-02', days: '5' })).body).toMatchObject({ code: 'employee_leave_outside_contract', details: { employee: 'E-2', from: '2026-03-01', to: '2026-10-31' } });
    expect((await record({ startDate: '2026-12-30', endDate: '2027-01-02', days: '2' })).body.code).toBe('employee_leave_year');
    const first = await record({ startDate: '2026-04-06', endDate: '2026-04-10', days: '5' });
    expect(first.status, JSON.stringify(first.body)).toBe(201);
    expect(first.body).toMatchObject({ employee: { number: 'E-1', name: 'Rana Haddad' }, leaveType: 'ANNUAL', days: '5.00', status: 'DRAFT' });
    expect((await record({ startDate: '2026-04-10', endDate: '2026-04-14', days: '3' })).body).toMatchObject({ code: 'employee_leave_overlaps', details: { from: '2026-04-06', to: '2026-04-10' } });
    expect((await record({ startDate: '2026-05-04', endDate: '2026-05-04', days: '1' }, chief)).status).toBe(403);
    // The same key twice: the first request back.
    const key = randomUUID();
    const once = await record({ startDate: '2026-06-01', endDate: '2026-06-01', days: '0.5', idempotencyKey: key });
    const twice = await record({ startDate: '2026-06-01', endDate: '2026-06-01', days: '0.5', idempotencyKey: key });
    expect([once.status, twice.status, twice.body.id]).toEqual([201, 200, once.body.id]);
    expect((await decide(once.body.id, 'cancel', officer)).body.status).toBe('CANCELLED');
  });

  it('is decided by someone who neither recorded nor changed it, and counts against the year', async () => {
    const leave = (await record({ startDate: '2026-07-06', endDate: '2026-07-10', days: '5', note: 'Summer' })).body;
    expect((await decide(leave.id, 'approve', officer)).status).toBe(403);
    // The admin changes it, so cannot approve it either; the chief can.
    const changed = await call(app, 'PUT', path(`/${leave.id}`), { token: admin, body: { leaveType: 'ANNUAL', startDate: '2026-07-06', endDate: '2026-07-09', days: '4', note: 'Summer' } });
    expect(changed.body).toMatchObject({ days: '4.00', lastEditedBy: expect.any(String) });
    expect((await decide(leave.id, 'approve', admin)).body.code).toBe('sod_own_employee_leave');
    const inbox = async (token: string) => ((await call(app, 'GET', `/entities/${T.entityId}/approvals/waiting`, { token })).body.items ?? [])
      .filter((i: { kind: string }) => i.kind === 'employee_leave').map((i: { id: string }) => i.id);
    expect(await inbox(chief)).toContain(leave.id);
    expect(await inbox(admin)).not.toContain(leave.id);
    // The officer saves it again last: the admin still changed it.
    expect((await call(app, 'PUT', path(`/${leave.id}`), { token: officer, body: { leaveType: 'ANNUAL', startDate: '2026-07-06', endDate: '2026-07-09', days: '4', note: 'Summer' } })).status).toBe(200);
    expect((await decide(leave.id, 'approve', admin)).body.code).toBe('sod_own_employee_leave');
    expect(await inbox(admin)).not.toContain(leave.id);
    const approved = await decide(leave.id, 'approve');
    expect(approved.body).toMatchObject({ status: 'APPROVED', decidedBy: expect.any(String) });
    expect((await decide(leave.id, 'reject')).body.code).toBe('employee_leave_status');
    expect(await inbox(chief)).not.toContain(leave.id);

    const sick = (await record({ leaveType: 'SICK', startDate: '2026-08-03', endDate: '2026-08-04', days: '2' })).body;
    await decide(sick.id, 'approve');
    const refused = (await record({ leaveType: 'UNPAID', startDate: '2026-09-01', endDate: '2026-09-03', days: '3' })).body;
    expect((await decide(refused.id, 'reject')).body.status).toBe('REJECTED');
    // Maternity is its own type, counted apart.
    const maternity = (await record({ leaveType: 'MATERNITY', startDate: '2026-10-01', endDate: '2026-12-09', days: '70' })).body;
    expect(maternity.leaveType).toBe('MATERNITY');
    await decide(maternity.id, 'approve');
    const rows = await balances();
    // April's request is still waiting; July's is approved.
    expect(rows.find((b) => b.employee.number === 'E-1')).toMatchObject({ entitlement: '15.00', annualTaken: '4.00', annualWaiting: '5.00', annualLeft: '11.00', sick: '2.00', unpaid: '0', maternity: '70.00', other: '0' });
    expect(rows.find((b) => b.employee.number === 'E-2')).toMatchObject({ entitlement: null, annualLeft: null });
    // Sami's contract ended in 2026: not listed for 2027.
    expect((await balances(2027)).map((b) => b.employee.number)).toEqual(['E-1']);
    // Approved leave not taken after all: cancelled, and no longer counted.
    expect((await decide(leave.id, 'cancel', officer)).body.status).toBe('CANCELLED');
    expect((await balances()).find((b) => b.employee.number === 'E-1')).toMatchObject({ annualTaken: '0', annualLeft: '15.00' });
    const listed = (await call(app, 'GET', path(`?year=2026&employeeId=${rana}`), { token: chief })).body.leave;
    expect(listed.map((l: { status: string }) => l.status)).toEqual(['APPROVED', 'REJECTED', 'APPROVED', 'CANCELLED', 'CANCELLED', 'DRAFT']);
  });

  it('shows in the clearance: requests waiting, and annual leave left in the year the contract ends', async () => {
    const clearance = async (id: string) => (await call(app, 'GET', `/entities/${T.entityId}/payroll-employees/${id}/clearance`, { token: chief })).body;
    // Rana's April request still waits for a decision.
    const rana1 = await clearance(rana);
    expect(rana1.clear).toBe(false);
    expect(rana1.waitingLeave).toEqual([expect.objectContaining({ leaveType: 'ANNUAL', startDate: '2026-04-06', endDate: '2026-04-10', days: '5.00' })]);
    // Sami has no entitlement: nothing about annual leave.
    expect(await clearance(sami)).toMatchObject({ leave: null, waitingLeave: [], clear: true });
    await call(app, 'PUT', `/entities/${T.entityId}/payroll-employees/${sami}/leave-entitlement`, { token: officer, body: { annualLeaveDays: '10' } });
    const taken = (await record({ employeeId: sami, startDate: '2026-05-04', endDate: '2026-05-06', days: '3' })).body;
    await decide(taken.id, 'approve');
    expect(await clearance(sami)).toMatchObject({ leave: { year: 2026, entitlement: '10.00', taken: '3.00', left: '7.00' }, clear: false });
  });
});
