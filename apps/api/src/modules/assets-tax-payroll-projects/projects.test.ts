import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { TestData, call, integrationEnabled, login, startApp, type TestTenant } from '../../test/fixtures.js';

describe.skipIf(!integrationEnabled)('projects', () => {
  let app: FastifyInstance;
  let data: TestData;
  let T: TestTenant;
  let U: TestTenant;
  let admin: string;
  let chief: string;
  let outsider: string;
  const url = (path: string, entityId = T.entityId) => `/entities/${entityId}${path}`;

  beforeAll(async () => {
    app = await startApp();
    data = new TestData();
    T = await data.tenant('proj');
    U = await data.tenant('proj-other');
    admin = (await login(app, (await data.user('proj-admin', { tenant: T, role: 'tenant_admin' })).email)).accessToken;
    chief = (await login(app, (await data.user('proj-chief', { tenant: T, role: 'chief_accountant' })).email)).accessToken;
    outsider = (await login(app, (await data.user('proj-outsider', { tenant: U, role: 'tenant_admin' })).email)).accessToken;
  });

  afterAll(async () => {
    await app?.close();
    await data?.cleanup();
  });

  const create = (body: object, token = admin) => call(app, 'POST', url('/projects'), { token, body });
  const cost = (body: object, token = admin) => call(app, 'POST', url('/project-costs'), { token, body });

  it('records a cost sent again with its key once, one after the other or at the same time', async () => {
    const project = (await create({ code: 'P-KEY', name: 'Keys' })).body;
    const body = { projectId: project.id, costDate: '2026-02-01', costType: 'LABOR', amount: '75.5', idempotencyKey: 'cost-1' };
    const first = await cost(body);
    expect(first.status).toBe(201);
    const again = await cost(body);
    expect([again.status, again.body]).toEqual([200, first.body]);
    const together = await Promise.all([1, 2, 3, 4].map(() => cost({ ...body, idempotencyKey: 'cost-2' })));
    expect(together.map((r) => r.status).sort()).toEqual([200, 200, 200, 201]);
    expect(new Set(together.map((r) => r.body.id)).size).toBe(1);
    // Without a key each one counts, as before.
    await cost({ ...body, idempotencyKey: undefined });
    await cost({ ...body, idempotencyKey: undefined });
    expect((await call(app, 'GET', url(`/projects/${project.id}/costs`), { token: chief })).body.costs).toHaveLength(4);
  });

  it('creates a project budgeted in the company currency, once per code', async () => {
    const made = await create({ code: 'P-100', name: 'Fit-out', nameAr: 'تجهيز', startDate: '2026-01-01', endDate: '2026-06-30', budgetAmount: 1000 });
    expect(made.status).toBe(201);
    const base = (await data.owner.query('SELECT base_currency FROM legal_entity WHERE id = $1', [T.entityId])).rows[0].base_currency;
    expect(made.body).toMatchObject({ code: 'P-100', name_ar: 'تجهيز', budget_currency: base, status: 'ACTIVE', start_date: '2026-01-01' });

    const again = await create({ code: 'p-100', name: 'Same code' });
    expect(again.status).toBe(409);
    expect(again.body.code).toBe('project_code_taken');
  });

  it('refuses a project that ends before it starts, and a negative budget', async () => {
    const backwards = await create({ code: 'P-BACK', name: 'Backwards', startDate: '2026-05-01', endDate: '2026-04-30' });
    expect(backwards.status).toBe(422);
    expect(backwards.body.code).toBe('project_dates');
    expect((await create({ code: 'P-NEG', name: 'Negative', budgetAmount: -1 })).status).toBe(400);
  });

  it('records costs against the budget, lists them, and takes none while closed', async () => {
    const project = (await create({ code: 'P-200', name: 'Warehouse', budgetAmount: 500 })).body;
    expect((await cost({ projectId: project.id, costDate: '2026-02-01', costType: 'LABOR', amount: 0 })).status).toBe(400);
    expect((await cost({ projectId: project.id, costDate: '2026-02-01', costType: 'LABOR', amount: 120.5, documentReference: 'TS-1' })).status).toBe(201);
    expect((await cost({ projectId: project.id, costDate: '2026-02-03', costType: 'MATERIAL', amount: 400 })).status).toBe(201);

    const list = await call(app, 'GET', url('/project-costs'), { token: chief });
    expect(list.status).toBe(200);
    const row = list.body.projects.find((p: { id: string }) => p.id === project.id);
    expect(Number(row.actual_cost)).toBe(520.5);
    expect(row.cost_count).toBe(2);

    const costs = await call(app, 'GET', url(`/projects/${project.id}/costs`), { token: chief });
    expect(costs.body.costs.map((c: { cost_date: string; cost_type: string }) => [c.cost_date, c.cost_type])).toEqual([['2026-02-03', 'MATERIAL'], ['2026-02-01', 'LABOR']]);
    expect(costs.body.costs[1]).toMatchObject({ document_reference: 'TS-1' });
    expect(costs.body.costs[1].created_by_name).toBeTruthy();

    const closed = await call(app, 'PATCH', url(`/projects/${project.id}`), { token: admin, body: { status: 'CLOSED' } });
    expect(closed.status).toBe(200);
    expect(closed.body.status).toBe('CLOSED');
    const refused = await cost({ projectId: project.id, costDate: '2026-02-04', costType: 'OTHER', amount: 1 });
    expect(refused.status).toBe(409);
    expect(refused.body).toMatchObject({ code: 'project_closed', details: { code: 'P-200' } });

    expect((await call(app, 'PATCH', url(`/projects/${project.id}`), { token: admin, body: { status: 'ACTIVE', budgetAmount: 800 } })).body)
      .toMatchObject({ status: 'ACTIVE', budget_amount: '800.0000' });
    expect((await cost({ projectId: project.id, costDate: '2026-02-04', costType: 'OTHER', amount: 1 })).status).toBe(201);
  });

  it('keeps a change of dates in order', async () => {
    const project = (await create({ code: 'P-300', name: 'Dated', startDate: '2026-03-01' })).body;
    const early = await call(app, 'PATCH', url(`/projects/${project.id}`), { token: admin, body: { endDate: '2026-02-28' } });
    expect(early.status).toBe(422);
    expect(early.body.code).toBe('project_dates');
    const fine = await call(app, 'PATCH', url(`/projects/${project.id}`), { token: admin, body: { endDate: '2026-12-31', nameAr: null } });
    expect(fine.body).toMatchObject({ start_date: '2026-03-01', end_date: '2026-12-31', name_ar: null });
    expect((await call(app, 'PATCH', url(`/projects/${project.id}`), { token: admin, body: {} })).status).toBe(400);
  });

  it('splits a project into tasks, each with a budget and the costs recorded against it', async () => {
    const project = (await create({ code: 'P-TASKS', name: 'Fit-out', budgetAmount: 1000 })).body;
    const tasks = url(`/projects/${project.id}/tasks`);
    const design = await call(app, 'POST', tasks, { token: admin, body: { code: 'DES', name: 'Design', budgetAmount: '400' } });
    expect(design.status).toBe(201);
    expect(design.body).toMatchObject({ code: 'DES', name: 'Design', budget_amount: '400.0000', status: 'ACTIVE', actual_cost: '0', cost_count: 0 });
    expect((await call(app, 'POST', tasks, { token: admin, body: { code: 'DES', name: 'Again' } })).body.code).toBe('project_task_code_taken');
    expect((await call(app, 'POST', tasks, { token: chief, body: { code: 'X', name: 'Not allowed' } })).status).toBe(403);

    expect((await cost({ projectId: project.id, taskId: design.body.id, costDate: '2026-02-01', costType: 'LABOR', amount: '150' })).status).toBe(201);
    expect((await cost({ projectId: project.id, costDate: '2026-02-02', costType: 'OTHER', amount: '20' })).status).toBe(201);
    const listed = await call(app, 'GET', tasks, { token: chief });
    expect(listed.body.tasks).toEqual([expect.objectContaining({ code: 'DES', actual_cost: '150.0000', cost_count: 1 })]);
    const costs = (await call(app, 'GET', url(`/projects/${project.id}/costs`), { token: chief })).body.costs;
    expect(costs.map((c: { task_code: string | null }) => c.task_code)).toEqual([null, 'DES']);

    const taskUrl = url(`/projects/${project.id}/tasks/${design.body.id}`);
    const closed = await call(app, 'PATCH', taskUrl, { token: admin, body: { status: 'CLOSED', budgetAmount: '450', name: 'Design work' } });
    expect(closed.body).toMatchObject({ status: 'CLOSED', budget_amount: '450.0000', name: 'Design work' });
    const refused = await cost({ projectId: project.id, taskId: design.body.id, costDate: '2026-02-03', costType: 'LABOR', amount: '1' });
    expect(refused.status).toBe(409);
    expect(refused.body).toMatchObject({ code: 'project_task_closed', details: { code: 'DES' } });
    expect((await call(app, 'PATCH', url(`/projects/${project.id}/tasks/${project.id}`), { token: admin, body: { status: 'ACTIVE' } })).status).toBe(404);

    // A closed project takes no new tasks; another company reaches none.
    await call(app, 'PATCH', url(`/projects/${project.id}`), { token: admin, body: { status: 'CLOSED' } });
    expect((await call(app, 'POST', tasks, { token: admin, body: { code: 'LATE', name: 'Late' } })).body.code).toBe('project_closed');
    expect((await call(app, 'GET', tasks, { token: outsider })).status).toBe(404);
    expect((await call(app, 'GET', url(`/projects/${project.id}/tasks`, U.entityId), { token: outsider })).status).toBe(404);
  });

  it('lets only project managers change projects, and only in their own company', async () => {
    const project = (await create({ code: 'P-400', name: 'Guarded' })).body;
    expect((await create({ code: 'P-CHIEF', name: 'Not allowed' }, chief)).status).toBe(403);
    expect((await call(app, 'PATCH', url(`/projects/${project.id}`), { token: chief, body: { status: 'CLOSED' } })).status).toBe(403);
    expect((await cost({ projectId: project.id, costDate: '2026-02-01', costType: 'LABOR', amount: 5 }, chief)).status).toBe(403);
    // Another tenant can reach neither the company nor the project.
    expect((await call(app, 'GET', url(`/projects/${project.id}/costs`), { token: outsider })).status).toBe(404);
    expect((await call(app, 'PATCH', url(`/projects/${project.id}`, U.entityId), { token: outsider, body: { status: 'CLOSED' } })).status).toBe(404);
    expect((await call(app, 'POST', url('/project-costs', U.entityId), { token: outsider, body: { projectId: project.id, costDate: '2026-02-01', costType: 'LABOR', amount: 5 } })).status).toBe(404);
  });
});
