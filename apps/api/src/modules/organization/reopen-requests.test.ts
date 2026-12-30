import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { TestData, call, integrationEnabled, login, startApp, type TestTenant } from '../../test/fixtures.js';
import { REOPEN_RULES, chooseCapacity, outstanding } from './reopen-requests.js';

describe('reopen rules', () => {
  it('follow the spec', () => {
    expect(REOPEN_RULES).toEqual({
      SOFT_CLOSE: { to: 'OPEN', approvals: ['CONTROLLER'], evidence: false },
      CLOSED: { to: 'OPEN', approvals: ['FINANCE_DIRECTOR', 'CONTROLLER'], evidence: false },
      LOCKED: { to: 'CLOSED', approvals: ['CFO', 'EXTERNAL_AUDITOR'], evidence: true },
    });
    expect(outstanding(['FINANCE_DIRECTOR', 'CONTROLLER'], ['CONTROLLER'])).toEqual(['FINANCE_DIRECTOR']);
  });

  it('pick the capacity an approver acts in', () => {
    expect(chooseCapacity(['FINANCE_DIRECTOR', 'CONTROLLER'], ['CONTROLLER'])).toEqual({ capacity: 'CONTROLLER' });
    expect(chooseCapacity(['FINANCE_DIRECTOR', 'CONTROLLER'], ['CONTROLLER', 'FINANCE_DIRECTOR'])).toMatchObject({ status: 400 });
    expect(chooseCapacity(['FINANCE_DIRECTOR', 'CONTROLLER'], ['CONTROLLER', 'FINANCE_DIRECTOR'], 'FINANCE_DIRECTOR')).toEqual({ capacity: 'FINANCE_DIRECTOR' });
    expect(chooseCapacity(['CONTROLLER'], ['FINANCE_DIRECTOR'])).toEqual({ status: 403, error: 'You cannot give any of the approvals this request still needs', code: 'reopen_no_capacity' });
    expect(chooseCapacity(['CONTROLLER'], ['FINANCE_DIRECTOR'], 'FINANCE_DIRECTOR')).toMatchObject({ status: 409 });
    expect(chooseCapacity(['CFO'], ['CONTROLLER'], 'CFO')).toEqual({ status: 403, error: 'You cannot approve as CFO', code: 'reopen_capacity_not_held', details: { capacity: 'CFO' } });
  });
});

describe.skipIf(!integrationEnabled)('period reopen approvals', () => {
  let app: FastifyInstance;
  let data: TestData;
  let T: TestTenant;
  let U: TestTenant;
  const users: Record<string, { id: string; token: string }> = {};
  const periods: Record<string, string> = {};

  const ask = (who: string, periodId: string, body: object) => call(app, 'POST', `/periods/${periodId}/reopen-requests`, { token: users[who]!.token, body });
  const decide = (who: string, id: string, action: 'approve' | 'reject' | 'cancel', body: object = {}) =>
    call(app, 'POST', `/reopen-requests/${id}/${action}`, { token: users[who]!.token, body });
  const state = async (periodId: string) => (await data.owner.query('SELECT state FROM period WHERE id = $1', [periodId])).rows[0].state;
  const engage = (userId: string) => call(app, 'PUT', `/external-auditors/${userId}`, {
    token: users['admin']!.token, body: { endDate: new Date(Date.now() + 90 * 86_400_000).toISOString().slice(0, 10) },
  });
  const waiting = async (who: string) => {
    const res = await call(app, 'GET', `/entities/${T.entityId}/approvals/waiting`, { token: users[who]!.token });
    return (res.body.items ?? []).filter((i: { kind: string }) => i.kind === 'period_reopen');
  };
  const inbox = async (who: string) => (await data.owner.query(
    'SELECT kind, title, body, data FROM notification WHERE user_id = $1 ORDER BY updated_at', [users[who]!.id]
  )).rows;

  beforeAll(async () => {
    app = await startApp();
    data = new TestData();
    T = await data.tenant('reopen');
    U = await data.tenant('reopen-other');
    const calendar = (await data.owner.query('SELECT fiscal_calendar_id FROM period WHERE id = $1', [T.periodId])).rows[0].fiscal_calendar_id;
    for (const [name, n, state] of [['September', 9, 'LOCKED'], ['October', 10, 'SOFT_CLOSE'], ['November', 11, 'CLOSED']] as const) {
      periods[name] = (await data.owner.query(
        `INSERT INTO period (fiscal_calendar_id, period_number, name, start_date, end_date, state)
         VALUES ($1, $2, $3, make_date(2026, $5, 1), (make_date(2026, $5, 1) + interval '1 month - 1 day')::date, $4) RETURNING id`,
        [calendar, n, name, state, n]
      )).rows[0].id;
    }
    periods['December'] = T.periodId;

    for (const [who, tenant, role] of [
      ['admin', T, 'tenant_admin'], ['director', T, 'finance_director'], ['controller', T, 'chief_accountant'],
      ['cfo', T, 'executive'], ['clerk', T, 'ap_clerk'], ['outsider', U, 'tenant_admin'], ['external', T, null],
    ] as const) {
      const user = await data.user(`reopen-${who}`, { tenant, ...(role ? { role } : {}) });
      // The external auditor is assigned by the tenant admin (signed in first), for the engagement.
      if (who === 'external') expect((await engage(user.id)).status).toBe(200);
      users[who] = { id: user.id, token: (await login(app, user.email)).accessToken };
    }
  });

  afterAll(async () => {
    await app?.close();
    await data?.cleanup();
  });

  it('reopens a closed period once a finance director and a controller approve, never the requester', async () => {
    await data.owner.query(
      `INSERT INTO period_close_task (tenant_id, legal_entity_id, period_id, step_code, status, completed_by)
       VALUES ($1, $2, $3, 'ACCRUALS', 'DONE', $4)`,
      [T.tenantId, T.entityId, periods['November'], users['director']!.id]
    );
    const created = await ask('director', periods['November']!, { reason: 'Late supplier invoice' });
    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({
      periodId: periods['November'], periodName: 'November', fiscalYear: 2026, fromState: 'CLOSED', toState: 'OPEN',
      reason: 'Late supplier invoice', status: 'PENDING', requiredCapacities: ['FINANCE_DIRECTOR', 'CONTROLLER'],
      outstandingCapacities: ['FINANCE_DIRECTOR', 'CONTROLLER'], approvals: [], requestedBy: { id: users['director']!.id }, resolvedBy: null,
    });
    const id = created.body.id;

    // Whoever can approve is told; the requester and the clerk are not.
    expect((await inbox('controller')).map((n: { kind: string; data: { requestId: string } }) => [n.kind, n.data.requestId])).toEqual([['period_reopen_request', id]]);
    expect((await inbox('admin'))[0].body).toMatch(/asks to move November 2026 from CLOSED to OPEN: Late supplier invoice Still needed: finance director and controller approval\./);
    expect((await inbox('controller'))[0].data).toMatchObject({ periodName: 'November', fiscalYear: 2026, fromState: 'CLOSED', toState: 'OPEN', reason: 'Late supplier invoice', outstanding: ['FINANCE_DIRECTOR', 'CONTROLLER'] });
    expect(await inbox('director')).toEqual([]);
    expect(await inbox('clerk')).toEqual([]);
    // The approvals inbox lists the request for each approver, never for the requester.
    expect(await waiting('controller')).toMatchObject([{ id, reference: 'November', detail: 'CLOSED > OPEN', parentId: periods['November'], preparedBy: { id: users['director']!.id } }]);
    expect((await waiting('admin')).map((i: { id: string }) => i.id)).toEqual([id]);
    expect(await waiting('director')).toEqual([]);

    expect((await ask('admin', periods['November']!, { reason: 'Again' })).body.error).toBe('This period already has a pending reopen request');
    expect((await decide('director', id, 'approve')).body.error).toBe('Segregation of duties: you cannot approve your own reopen request');
    expect((await decide('clerk', id, 'approve')).status).toBe(403);
    expect((await decide('admin', id, 'approve')).body.error).toMatch(/^Say which approval you give: FINANCE_DIRECTOR \(finance director\) or CONTROLLER/);

    const first = await decide('admin', id, 'approve', { capacity: 'FINANCE_DIRECTOR', note: 'Agreed' });
    expect(first.status).toBe(200);
    expect(first.body).toMatchObject({ status: 'PENDING', outstandingCapacities: ['CONTROLLER'] });
    expect(first.body.approvals).toMatchObject([{ capacity: 'FINANCE_DIRECTOR', approver: { id: users['admin']!.id }, note: 'Agreed' }]);
    expect(await state(periods['November']!)).toBe('CLOSED');
    expect(await waiting('admin')).toEqual([]);
    expect((await waiting('controller')).map((i: { id: string }) => i.id)).toEqual([id]);
    expect((await decide('admin', id, 'approve', { capacity: 'CONTROLLER' })).body.error).toBe('You have already approved this request');

    const last = await decide('controller', id, 'approve');
    expect(last.body).toMatchObject({ status: 'APPROVED', outstandingCapacities: [], resolvedBy: { id: users['controller']!.id } });
    const period = (await data.owner.query('SELECT state, reopened_by, reopen_reason, closed_at FROM period WHERE id = $1', [periods['November']])).rows[0];
    expect(period).toMatchObject({ state: 'OPEN', reopened_by: users['director']!.id, reopen_reason: 'Late supplier invoice', closed_at: null });
    expect((await data.owner.query('SELECT count(*)::int AS n FROM period_close_task WHERE period_id = $1', [periods['November']])).rows[0].n).toBe(0);

    // The approvers' notifications are gone; the requester hears the outcome.
    expect(await inbox('controller')).toEqual([]);
    expect(await inbox('admin')).toEqual([]);
    expect((await inbox('director')).map((n: { kind: string; body: string }) => [n.kind, n.body])).toEqual([
      ['period_reopen_decision', 'Your request to reopen November 2026 was approved: November 2026 is now OPEN.'],
    ]);
    expect((await inbox('director'))[0].data).toMatchObject({ periodName: 'November', fiscalYear: 2026, status: 'APPROVED', toState: 'OPEN' });
    expect((await decide('controller', id, 'approve')).body.error).toBe('The reopen request is already approved');
  });

  it('needs only a controller for a soft-closed period', async () => {
    const created = await ask('admin', periods['October']!, { reason: 'Missed accrual' });
    expect(created.body.requiredCapacities).toEqual(['CONTROLLER']);
    expect((await decide('controller', created.body.id, 'approve')).body.status).toBe('APPROVED');
    expect(await state(periods['October']!)).toBe('OPEN');
  });

  it('lets an approver reject, with a reason, and the requester cancel', async () => {
    await data.owner.query(`UPDATE period SET state = 'CLOSED' WHERE id = $1`, [periods['December']]);
    const id = (await ask('director', periods['December']!, { reason: 'Reclass' })).body.id;
    expect((await decide('clerk', id, 'reject', { note: 'No' })).body.error).toBe('Only an approver of this request can reject it');
    expect((await decide('director', id, 'reject', { note: 'No' })).body.error).toBe('Cancel your own request instead of rejecting it');
    expect((await decide('controller', id, 'reject', { note: ' ' })).status).toBe(400);
    const rejected = await decide('controller', id, 'reject', { note: 'Post it in January instead' });
    expect(rejected.body).toMatchObject({ status: 'REJECTED', resolutionNote: 'Post it in January instead', resolvedBy: { id: users['controller']!.id } });
    expect(await state(periods['December']!)).toBe('CLOSED');
    expect((await inbox('director')).at(-1).body).toMatch(/was rejected by reopen-controller-.*: Post it in January instead$/);

    const again = (await ask('director', periods['December']!, { reason: 'Reclass, take two' })).body.id;
    expect((await decide('admin', again, 'cancel')).body.error).toBe('Only the user who asked can cancel a reopen request');
    expect((await decide('director', again, 'cancel')).body).toMatchObject({ status: 'CANCELLED', resolutionNote: 'Cancelled by the requester' });
    expect((await inbox('controller')).filter((n: { data: { requestId: string } }) => n.data.requestId === again)).toEqual([]);
  });

  it('cancels a request the period has moved past', async () => {
    const id = (await ask('director', periods['December']!, { reason: 'Stale' })).body.id;
    await data.owner.query(`UPDATE period SET state = 'OPEN' WHERE id = $1`, [periods['December']]);
    const res = await decide('controller', id, 'approve');
    expect([res.status, res.body.error]).toEqual([409, 'The period is now OPEN; the request no longer applies and was cancelled']);
    const listed = await call(app, 'GET', `/periods/${periods['December']}/reopen-requests`, { token: users['clerk']!.token });
    expect(listed.body.requests[0]).toMatchObject({ id, status: 'CANCELLED', resolutionNote: 'The period is now OPEN' });
  });

  it('unlocks a locked period to CLOSED with evidence, a CFO and an external auditor', async () => {
    expect((await ask('admin', periods['September']!, { reason: 'Audit adjustment' })).body.error).toBe('Unlocking a locked period needs evidence');
    const created = await ask('admin', periods['September']!, { reason: 'Audit adjustment', evidence: 'Auditor letter ref. 2026/114' });
    expect(created.body).toMatchObject({ fromState: 'LOCKED', toState: 'CLOSED', requiredCapacities: ['CFO', 'EXTERNAL_AUDITOR'] });
    const id = created.body.id;
    expect((await decide('cfo', id, 'approve')).body.outstandingCapacities).toEqual(['EXTERNAL_AUDITOR']);
    // A tenant admin cannot stand in for the external auditor.
    expect((await decide('director', id, 'approve')).body.error).toBe('You cannot give any of the approvals this request still needs');
    // An auditor whose engagement was withdrawn cannot approve, even with a token issued before.
    expect((await call(app, 'DELETE', `/external-auditors/${users['external']!.id}`, { token: users['admin']!.token })).status).toBe(204);
    expect((await decide('external', id, 'approve')).status).toBe(403);
    expect((await engage(users['external']!.id)).status).toBe(200);
    expect((await decide('external', id, 'approve')).body.status).toBe('APPROVED');
    expect(await state(periods['September']!)).toBe('CLOSED');
  });

  it('lists requests, keeps other tenants out, and is enforced by the database', async () => {
    const pending = (await ask('director', periods['September']!, { reason: 'Second look' }));
    expect(pending.status).toBe(201);
    const list = await call(app, 'GET', `/entities/${T.entityId}/reopen-requests?status=PENDING`, { token: users['clerk']!.token });
    expect(list.body.requests.map((r: { id: string }) => r.id)).toEqual([pending.body.id]);
    expect((await call(app, 'GET', `/entities/${T.entityId}/reopen-requests`, { token: users['clerk']!.token })).body.requests.length).toBeGreaterThan(5);

    expect((await call(app, 'GET', `/entities/${T.entityId}/reopen-requests`, { token: users['outsider']!.token })).status).toBe(404);
    expect((await decide('outsider', pending.body.id, 'approve')).status).toBe(404);
    expect((await ask('outsider', periods['September']!, { reason: 'x' })).status).toBe(404);
    expect((await decide('admin', randomUUID(), 'approve')).status).toBe(404);
    expect((await ask('clerk', periods['November']!, { reason: 'x' })).status).toBe(403);

    const sqlState = (sql: string, params: unknown[]) => data.owner.query(sql, params).then(() => 'ok', (e: { code: string }) => e.code);
    expect(await sqlState(
      `INSERT INTO period_reopen_approval (tenant_id, request_id, capacity, approver_id) VALUES ($1, $2, 'FINANCE_DIRECTOR', $3)`,
      [T.tenantId, pending.body.id, users['director']!.id]
    )).toBe('SOD01'); // the requester
    expect(pending.body.requiredCapacities).toEqual(['FINANCE_DIRECTOR', 'CONTROLLER']); // September is CLOSED now
    expect(await sqlState(
      `INSERT INTO period_reopen_approval (tenant_id, request_id, capacity, approver_id) VALUES ($1, $2, 'CFO', $3)`,
      [T.tenantId, pending.body.id, users['controller']!.id]
    )).toBe('23514'); // a capacity the request does not need
  });
});
