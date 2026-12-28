import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { TestData, call, integrationEnabled, login, startApp, type TestTenant } from '../../test/fixtures.js';
import { rangeProblem } from './project-time.js';

describe('project hours range', () => {
  it('takes a range in order of a year at most', () => {
    expect(rangeProblem('2026-01-01', '2026-12-31')).toBeNull();
    expect(rangeProblem('2026-02-01', '2026-01-31')?.body.code).toBe('report_period_invalid');
    expect(rangeProblem('2026-01-01', '2027-01-03')?.body.code).toBe('report_period_too_long');
  });
});

describe.skipIf(!integrationEnabled)('project hours', () => {
  let app: FastifyInstance;
  let data: TestData;
  let T: TestTenant;
  let officer: string;
  let chief: string;
  let auditor: string;
  let admin: string;
  let rana: string;
  let sami: string;
  let project: string;
  let closed: string;
  let task: string;
  const path = (rest = '') => `/entities/${T.entityId}/project-time${rest}`;
  const record = (body: Record<string, unknown>, token = officer) =>
    call(app, 'POST', path(), { token, body: { projectId: project, employeeId: rana, workDate: '2026-06-01', hours: '4', idempotencyKey: randomUUID(), ...body } });

  beforeAll(async () => {
    app = await startApp();
    data = new TestData();
    T = await data.tenant('project-time');
    officer = (await login(app, (await data.user('pt-officer', { tenant: T, role: 'general_accountant' })).email)).accessToken;
    chief = (await login(app, (await data.user('pt-chief', { tenant: T, role: 'chief_accountant' })).email)).accessToken;
    auditor = (await login(app, (await data.user('pt-auditor', { tenant: T, role: 'auditor' })).email)).accessToken;
    admin = (await login(app, (await data.user('pt-admin', { tenant: T, role: 'tenant_admin' })).email)).accessToken;
    const employee = async (number: string, first: string, start: string, end: string | null) => (await data.owner.query(
      `INSERT INTO payroll_employee (tenant_id, legal_entity_id, employee_number, first_name, last_name, contract_start_date, contract_end_date)
       VALUES ($1, $2, $3, $4, 'Haddad', $5, $6) RETURNING id`, [T.tenantId, T.entityId, number, first, start, end]
    )).rows[0].id as string;
    rana = await employee('E-1', 'Rana', '2025-01-01', null);
    sami = await employee('E-2', 'Sami', '2026-03-01', '2026-06-30');
    const newProject = async (code: string, status: string) => (await data.owner.query(
      `INSERT INTO project (legal_entity_id, code, name, status) VALUES ($1, $2, $3, $4) RETURNING id`, [T.entityId, code, `Project ${code}`, status]
    )).rows[0].id as string;
    project = await newProject('P-1', 'ACTIVE');
    closed = await newProject('P-2', 'CLOSED');
    task = (await data.owner.query(`INSERT INTO project_task (tenant_id, project_id, code, name) VALUES ($1, $2, 'DES', 'Design') RETURNING id`, [T.tenantId, project])).rows[0].id;
  });

  afterAll(async () => {
    await data?.cleanup();
    await app?.close();
  });

  it('records hours on an open project for someone employed that day, never more than 24 a day', async () => {
    const first = await record({ taskId: task, hours: '7.5', note: 'Drawings' });
    expect(first.status, JSON.stringify(first.body)).toBe(201);
    expect(first.body).toMatchObject({ project: { code: 'P-1' }, task: { code: 'DES' }, employee: { number: 'E-1', name: 'Rana Haddad' }, hours: '7.50', status: 'DRAFT', note: 'Drawings' });
    expect((await record({ hours: '17' })).body).toMatchObject({ code: 'project_time_day_full', details: { employee: 'E-1', date: '2026-06-01', hours: '7.50' } });
    expect((await record({ hours: '16.5' })).status).toBe(201);
    expect((await record({ projectId: closed })).body.code).toBe('project_closed');
    expect((await record({ employeeId: sami, workDate: '2026-07-01' })).body).toMatchObject({ code: 'project_time_not_employed', details: { employee: 'E-2', date: '2026-07-01' } });
    expect((await record({ hours: '0' })).status).toBe(400);
    expect((await record({}, chief)).status).toBe(403);
    // The same key twice: the first entry back.
    const key = randomUUID();
    const once = await record({ employeeId: sami, workDate: '2026-06-02', idempotencyKey: key });
    const twice = await record({ employeeId: sami, workDate: '2026-06-02', idempotencyKey: key });
    expect([once.status, twice.status, twice.body.id]).toEqual([201, 200, once.body.id]);
  });

  it('is approved by someone who neither recorded nor changed it, all or none, and counted by project', async () => {
    const list = async (q = '?from=2026-06-01&to=2026-06-30', token = auditor) => (await call(app, 'GET', path(q), { token, })).body.entries as Array<{ id: string; status: string; employee: { number: string }; hours: string }>;
    const entries = await list();
    expect(entries).toHaveLength(3);
    const samis = entries.find((e) => e.employee.number === 'E-2')!;
    const ranas = entries.filter((e) => e.employee.number === 'E-1');
    // The officer recorded them all, so cannot approve them.
    expect((await call(app, 'POST', path('/approve'), { token: officer, body: { ids: [samis.id] } })).status).toBe(403);
    // The admin changes Sami's: approving it with one of Rana's is refused, and neither is approved.
    const changed = await call(app, 'PUT', path(`/${samis.id}`), { token: admin, body: { projectId: project, employeeId: sami, workDate: '2026-06-02', hours: '6' } });
    expect(changed.body).toMatchObject({ hours: '6.00', edited: true });
    expect((await call(app, 'POST', path('/approve'), { token: admin, body: { ids: [ranas[0]!.id, samis.id] } })).body)
      .toMatchObject({ code: 'sod_own_project_time', details: { employee: 'E-2', date: '2026-06-02' } });
    expect((await list()).every((e) => e.status === 'DRAFT')).toBe(true);
    // The officer saves Sami's again last: the admin still changed it, so neither approves nor refuses it.
    const again = await call(app, 'PUT', path(`/${samis.id}`), { token: officer, body: { projectId: project, employeeId: sami, workDate: '2026-06-02', hours: '6' } });
    expect(again.body.editedByIds).toHaveLength(2);
    expect((await call(app, 'POST', path('/approve'), { token: admin, body: { ids: [samis.id] } })).body.code).toBe('sod_own_project_time');
    expect((await call(app, 'POST', path(`/${samis.id}/reject`), { token: admin, body: { note: 'No' } })).body.code).toBe('sod_own_project_time');
    // The approvals inbox: one item for the project, with the hours each reader may approve.
    const inbox = async (token: string) => ((await call(app, 'GET', `/entities/${T.entityId}/approvals/waiting`, { token })).body.items ?? [])
      .filter((i: { kind: string }) => i.kind === 'project_time') as Array<{ id: string; reference: string; detail: string; date: string; amount: string }>;
    const sum = (rows: Array<{ hours: string }>) => rows.reduce((s, e) => s + Number(e.hours), 0);
    const forChief = await inbox(chief);
    expect(forChief).toHaveLength(1);
    expect(forChief[0]).toMatchObject({ id: project, reference: 'P-1', detail: 'Project P-1', date: '2026-06-01' });
    expect(Number(forChief[0]!.amount)).toBe(sum(await list()));
    const forAdmin = await inbox(admin);
    expect(Number(forAdmin[0]!.amount)).toBe(sum(ranas));
    // The chief neither recorded nor changed any of them.
    const both = await call(app, 'POST', path('/approve'), { token: chief, body: { ids: [ranas[0]!.id, ranas[1]!.id, samis.id] } });
    expect(both.body).toEqual({ approved: 3 });
    expect((await call(app, 'POST', path('/approve'), { token: chief, body: { ids: [samis.id] } })).body.code).toBe('project_time_status');
    expect((await call(app, 'DELETE', path(`/${samis.id}`), { token: officer })).body.code).toBe('project_time_status');

    const late = (await record({ workDate: '2026-06-03', hours: '2' })).body;
    expect((await call(app, 'POST', path(`/${late.id}/reject`), { token: chief, body: { note: '' } })).status).toBe(400);
    const refused = await call(app, 'POST', path(`/${late.id}/reject`), { token: chief, body: { note: 'Wrong week' } });
    expect(refused.body).toMatchObject({ status: 'REJECTED', decisionNote: 'Wrong week', decidedBy: expect.any(String) });
    const waiting = (await record({ workDate: '2026-06-04', hours: '3' })).body;

    const summary = (await call(app, 'GET', path('/summary?from=2026-06-01&to=2026-06-30'), { token: auditor })).body.rows;
    expect(summary.map((r: { task: { code: string } | null; employee: { number: string }; approved: string; waiting: string }) =>
      [r.task?.code ?? null, r.employee.number, r.approved, r.waiting])).toEqual([
      [null, 'E-1', '16.50', '3.00'],
      [null, 'E-2', '6.00', '0'],
      ['DES', 'E-1', '7.50', '0'],
    ]);
    expect((await list('?from=2026-06-01&to=2026-06-30&employeeId=' + sami)).map((e) => e.hours)).toEqual(['6.00']);
    expect((await call(app, 'GET', path('?from=2026-07-01&to=2026-06-01'), { token: auditor })).body.code).toBe('report_period_invalid');
    expect((await call(app, 'DELETE', path(`/${waiting.id}`), { token: officer })).status).toBe(204);
    // The people hours are recorded for: no pay shown; not for those who only read projects.
    const people = (await call(app, 'GET', path('/people'), { token: officer })).body.people;
    expect(people).toEqual([
      { id: rana, number: 'E-1', name: 'Rana Haddad', nameAr: null, start: '2025-01-01', end: null },
      { id: sami, number: 'E-2', name: 'Sami Haddad', nameAr: null, start: '2026-03-01', end: '2026-06-30' },
    ]);
    expect((await call(app, 'GET', path('/people'), { token: auditor })).status).toBe(403);
  });
});
