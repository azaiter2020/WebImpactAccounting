import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { TestData, call, integrationEnabled, login, startApp, type TestTenant } from '../../test/fixtures.js';
import { nextRunAt, runDueSchedules, scheduleProblem } from './report-schedules.js';

describe('schedule timing', () => {
  const now = new Date('2026-12-15T00:00:00Z');

  it('reads the cron expression in the schedule\'s time zone', () => {
    // Beirut is UTC+2 in December.
    expect(nextRunAt('0 7 * * *', 'Asia/Beirut', now).toISOString()).toBe('2026-12-15T05:00:00.000Z');
    expect(nextRunAt('0 7 * * *', 'UTC', now).toISOString()).toBe('2026-12-15T07:00:00.000Z');
    expect(nextRunAt('0 6 1 * *', 'Asia/Beirut', now).toISOString()).toBe('2027-01-01T04:00:00.000Z');
  });

  it('accepts a sound schedule and says what is wrong with others', () => {
    expect(scheduleProblem('0 7 * * 1', 'Asia/Beirut', now)).toBeNull();
    expect(scheduleProblem('0 * * * *', 'UTC', now)).toBeNull();
    expect(scheduleProblem('0 7 * * 1', 'Mars/Olympus', now)).toMatch(/^Unknown time zone Mars\/Olympus/);
    expect(scheduleProblem('every monday', 'UTC', now)).toMatch(/^Invalid cron expression "every monday"/);
    expect(scheduleProblem('* * * * *', 'UTC', now)).toBe('A report schedule runs at most once an hour');
    expect(scheduleProblem('0,30 * * * *', 'UTC', now)).toBe('A report schedule runs at most once an hour');
    expect(scheduleProblem('0 7 30 2 *', 'UTC', now)).not.toBeNull();
  });
});

describe.skipIf(!integrationEnabled)('report schedules', () => {
  let app: FastifyInstance;
  let data: TestData;
  let T: TestTenant;
  let other: TestTenant;
  let adminToken: string;
  let deputy: { id: string; token: string };
  let otherToken: string;
  let definitionId: string;

  beforeAll(async () => {
    app = await startApp();
    data = new TestData();
    T = await data.tenant('rsched');
    other = await data.tenant('rsched-other');
    adminToken = (await login(app, (await data.user('rsched-admin', { tenant: T, role: 'tenant_admin' })).email)).accessToken;
    const deputyUser = await data.user('rsched-deputy', { tenant: T, role: 'tenant_admin' });
    deputy = { id: deputyUser.id, token: (await login(app, deputyUser.email)).accessToken };
    otherToken = (await login(app, (await data.user('rsched-other', { tenant: other, role: 'tenant_admin' })).email)).accessToken;
    const definition = await call(app, 'POST', '/reports/definitions', { token: adminToken, body: {
      code: 'BS-DAILY', name: 'Daily balance sheet', reportType: 'STATEMENT', legalEntityId: T.entityId, layout: { statement: 'balance-sheet' },
    } });
    expect(definition.status).toBe(201);
    definitionId = definition.body.id;
  });

  afterAll(async () => {
    await data?.cleanup();
    await app?.close();
  });

  const schedule = (body: object, token = adminToken) =>
    call(app, 'POST', '/reports/schedules', { token, body: { reportDefinitionId: definitionId, name: 'Morning BS', ...body } });
  type Schedule = { id: string; isActive: boolean; lastRunAt: string | null; nextRunAt: string; lastError: string | null };
  const schedules = async () => (await call(app, 'GET', '/reports/schedules', { token: adminToken })).body.schedules as Schedule[];
  async function finished(runId: string) {
    for (let i = 0; i < 100; i++) {
      const res = await call(app, 'GET', `/reports/runs/${runId}`, { token: adminToken });
      if (res.body.status === 'COMPLETED' || res.body.status === 'FAILED') return res.body;
      await new Promise((r) => setTimeout(r, 200));
    }
    throw new Error(`report run ${runId} did not finish`);
  }

  it('refuses schedules that cannot run', async () => {
    expect((await schedule({ cronExpression: '* * * * *' })).body.error).toBe('A report schedule runs at most once an hour');
    expect((await schedule({ cronExpression: '0 7 * * *', timezone: 'Nowhere/City' })).status).toBe(400);
    expect((await schedule({ cronExpression: '0 7 * * *', parameters: { colour: 'red' } })).status).toBe(400);
    // Another tenant's report definition is not there to schedule.
    expect((await schedule({ cronExpression: '0 7 * * *' }, otherToken)).status).toBe(404);
  });

  it('runs a due schedule once, as its creator, and moves it to its next time', async () => {
    const made = await schedule({ cronExpression: '0 7 * * *', timezone: 'Asia/Beirut' });
    expect(made.status).toBe(201);
    expect(made.body).toMatchObject({ isActive: true, timezone: 'Asia/Beirut', lastRunAt: null, lastError: null });
    const due = new Date(made.body.nextRunAt);
    expect(due.getUTCHours()).toBe(5);

    // Not due yet: nothing.
    expect(await runDueSchedules(app, new Date(due.getTime() - 1000), T.tenantId)).toEqual([]);

    const at = new Date(due.getTime() + 30_000);
    const results = await runDueSchedules(app, at, T.tenantId);
    expect(results).toEqual([{ scheduleId: made.body.id, tenantId: T.tenantId, outcome: 'queued', runId: expect.any(String) }]);
    // The same minute again finds it moved on.
    expect(await runDueSchedules(app, at, T.tenantId)).toEqual([]);

    const after = (await schedules()).find((s) => s.id === made.body.id)!;
    expect(after.lastRunAt).toBe(at.toISOString());
    expect(new Date(after.nextRunAt).getTime() - due.getTime()).toBe(24 * 60 * 60 * 1000);

    const run = await finished(results[0]!.runId!);
    expect(run).toMatchObject({ status: 'COMPLETED', scheduleId: made.body.id, reportDefinitionId: definitionId, statementRun: { legalEntityId: T.entityId } });
  });

  it('stops a schedule whose creator may no longer run reports, until someone switches it on again', async () => {
    const made = await schedule({ cronExpression: '30 6 * * 1', timezone: 'UTC' }, deputy.token);
    expect(made.status).toBe(201);
    await data.owner.query('DELETE FROM role_assignment WHERE user_id = $1 AND tenant_id = $2', [deputy.id, T.tenantId]);

    const results = await runDueSchedules(app, new Date(new Date(made.body.nextRunAt).getTime() + 1000), T.tenantId);
    // (Other schedules of the tenant due by then run too.)
    expect(results.find((r) => r.scheduleId === made.body.id)).toMatchObject({ outcome: 'stopped', reason: 'The person who set it up may no longer run reports' });
    const stopped = (await schedules()).find((s) => s.id === made.body.id)!;
    expect(stopped).toMatchObject({ isActive: false, lastError: 'The person who set it up may no longer run reports' });
    const runs = await call(app, 'GET', `/reports/runs?reportDefinitionId=${definitionId}`, { token: adminToken });
    expect(runs.body.runs.filter((r: { scheduleId: string | null }) => r.scheduleId === made.body.id)).toEqual([]);

    // Switched on again by an admin: it now runs as them, from now on.
    const on = await call(app, 'PATCH', `/reports/schedules/${made.body.id}`, { token: adminToken, body: { isActive: true } });
    expect(on.status).toBe(200);
    expect(on.body).toMatchObject({ isActive: true, lastError: null });
    expect(on.body.createdBy).not.toBe(deputy.id);
    expect(new Date(on.body.nextRunAt).getTime()).toBeGreaterThan(Date.now());
  });

  it('changes a schedule, and keeps the hourly limit on a change', async () => {
    const made = await schedule({ cronExpression: '0 8 * * *' });
    expect((await call(app, 'PATCH', `/reports/schedules/${made.body.id}`, { token: adminToken, body: { cronExpression: '*/5 * * * *' } })).status).toBe(400);
    const moved = await call(app, 'PATCH', `/reports/schedules/${made.body.id}`, { token: adminToken, body: { cronExpression: '0 18 * * 5', name: 'Friday BS' } });
    expect(moved.body).toMatchObject({ name: 'Friday BS', cronExpression: '0 18 * * 5' });
    expect(new Date(moved.body.nextRunAt).getUTCDay()).toBe(5);
    const off = await call(app, 'PATCH', `/reports/schedules/${made.body.id}`, { token: adminToken, body: { isActive: false } });
    expect(off.body.isActive).toBe(false);
    expect((await call(app, 'PATCH', `/reports/schedules/${randomUUID()}`, { token: adminToken, body: { isActive: false } })).status).toBe(404);
    // Another tenant neither sees nor changes it.
    expect((await call(app, 'PATCH', `/reports/schedules/${made.body.id}`, { token: otherToken, body: { isActive: true } })).status).toBe(404);
    expect((await call(app, 'GET', '/reports/schedules', { token: otherToken })).body.schedules).toEqual([]);
  });
});
