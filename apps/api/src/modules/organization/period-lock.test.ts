import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { TestData, call, integrationEnabled, login, startApp, type TestTenant } from '../../test/fixtures.js';

describe.skipIf(!integrationEnabled)('period lock', () => {
  let app: FastifyInstance;
  let data: TestData;
  let T: TestTenant;
  let U: TestTenant;
  const users: Record<string, { id: string; token: string }> = {};
  const periods: Record<string, string> = {};

  const lock = (who: string, id: string) => call(app, 'POST', `/periods/${id}/lock`, { token: users[who]!.token });
  const period = async (id: string) =>
    (await data.owner.query('SELECT state, locked_at, locked_by FROM period WHERE id = $1', [id])).rows[0];
  const sqlState = (sql: string, params: unknown[]) => data.owner.query(sql, params).then(() => 'ok', (e: { code: string }) => e.code);

  beforeAll(async () => {
    app = await startApp();
    data = new TestData();
    T = await data.tenant('lock');
    U = await data.tenant('lock-other');
    const calendar = (await data.owner.query('SELECT fiscal_calendar_id FROM period WHERE id = $1', [T.periodId])).rows[0].fiscal_calendar_id;
    for (const [name, n] of [['October', 10], ['November', 11]] as const) {
      periods[name] = (await data.owner.query(
        `INSERT INTO period (fiscal_calendar_id, period_number, name, start_date, end_date, state)
         VALUES ($1, $2::int, $3, make_date(2026, $2::int, 1), (make_date(2026, $2::int, 1) + interval '1 month - 1 day')::date, 'CLOSED') RETURNING id`,
        [calendar, n, name]
      )).rows[0].id;
    }
    periods['December'] = T.periodId; // OPEN
    for (const [who, tenant, role] of [
      ['admin', T, 'tenant_admin'], ['director', T, 'finance_director'], ['controller', T, 'chief_accountant'],
      ['cfo', T, 'executive'], ['clerk', T, 'ap_clerk'], ['outsider', U, 'tenant_admin'], ['external', T, null],
    ] as const) {
      const user = await data.user(`lock-${who}`, { tenant, ...(role ? { role } : {}) });
      if (who === 'external') {
        const endDate = new Date(Date.now() + 30 * 86_400_000).toISOString().slice(0, 10);
        expect((await call(app, 'PUT', `/external-auditors/${user.id}`, { token: users['admin']!.token, body: { endDate } })).status).toBe(200);
      }
      users[who] = { id: user.id, token: (await login(app, user.email)).accessToken };
    }
  });

  afterAll(async () => {
    await app?.close();
    await data?.cleanup();
  });

  it('locks closed periods in date order', async () => {
    const outOfOrder = await lock('director', periods['November']!);
    expect(outOfOrder.status).toBe(409);
    expect(outOfOrder.body).toEqual({
      error: 'Periods lock in order: lock October 2026 (now CLOSED) first', unlockedEarlierPeriods: [periods['October']],
      code: 'periods_lock_order', details: { period: 'October 2026', state: 'CLOSED', others: 0 },
    });

    const locked = await lock('director', periods['October']!);
    expect(locked.status).toBe(200);
    expect(locked.body).toMatchObject({ id: periods['October'], state: 'LOCKED' });
    expect(Date.parse(locked.body.lockedAt)).toBeGreaterThan(Date.now() - 60_000);
    expect((await period(periods['October']!)).locked_by).toBe(users['director']!.id);

    expect((await lock('director', periods['October']!)).body.error).toBe('Cannot lock a period that is LOCKED');
    expect((await lock('director', periods['December']!)).body.error).toBe('Cannot lock a period that is OPEN');
  });

  it('waits for a pending reopen request', async () => {
    const request = await call(app, 'POST', `/periods/${periods['November']}/reopen-requests`, {
      token: users['director']!.token, body: { reason: 'Late invoice' },
    });
    expect(request.status).toBe(201);
    const refused = await lock('director', periods['November']!);
    expect(refused.status).toBe(409);
    expect(refused.body).toMatchObject({ reopenRequestId: request.body.id });
    expect((await call(app, 'POST', `/reopen-requests/${request.body.id}/cancel`, { token: users['director']!.token, body: {} })).status).toBe(200);
    expect((await lock('director', periods['November']!)).body.state).toBe('LOCKED');
  });

  it('needs the lock permission, within the tenant', async () => {
    expect((await lock('controller', periods['December']!)).status).toBe(403);
    expect((await lock('clerk', periods['December']!)).status).toBe(403);
    expect((await lock('outsider', periods['October']!)).status).toBe(404);
    expect((await lock('admin', randomUUID())).status).toBe(404);
  });

  it('is held by the database: no other way in or out of LOCKED', async () => {
    const october = periods['October']!;
    expect(await sqlState(`UPDATE period SET state = 'OPEN' WHERE id = $1`, [october])).toBe('23514');
    expect(await sqlState(`UPDATE period SET state = 'CLOSED' WHERE id = $1`, [october])).toBe('23514');
    expect(await sqlState(`UPDATE period SET end_date = end_date - 1 WHERE id = $1`, [october])).toBe('23514');
    expect(await sqlState(
      `UPDATE period SET state = 'LOCKED', locked_at = now(), locked_by = $2 WHERE id = $1`, [periods['December'], users['admin']!.id]
    )).toBe('23514');
    expect(await sqlState(`UPDATE period SET state = 'LOCKED' WHERE id = $1`, [periods['November']])).toBe('ok'); // already locked: no change
    expect((await period(october)).state).toBe('LOCKED');
  });

  it('unlocks to CLOSED only once the CFO and the external auditor approve, and can lock again', async () => {
    const request = await call(app, 'POST', `/periods/${periods['October']}/reopen-requests`, {
      token: users['director']!.token, body: { reason: 'Audit adjustment', evidence: 'Auditor letter 7' },
    });
    expect(request.status).toBe(201);
    expect((await call(app, 'POST', `/reopen-requests/${request.body.id}/approve`, { token: users['cfo']!.token, body: {} })).status).toBe(200);
    // One approval of two: the database still refuses.
    expect(await sqlState(`UPDATE period SET state = 'CLOSED' WHERE id = $1`, [periods['October']])).toBe('23514');
    const approved = await call(app, 'POST', `/reopen-requests/${request.body.id}/approve`, { token: users['external']!.token, body: {} });
    expect(approved.body.status).toBe('APPROVED');
    expect(await period(periods['October']!)).toMatchObject({ state: 'CLOSED', locked_at: null, locked_by: null });

    expect((await lock('admin', periods['October']!)).body.state).toBe('LOCKED');
  });
});
