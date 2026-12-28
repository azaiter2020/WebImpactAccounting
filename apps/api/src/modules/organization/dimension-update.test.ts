import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { TestData, call, integrationEnabled, journalAction, login, startApp, type TestTenant } from '../../test/fixtures.js';

/**
 * Changing and retiring branches, departments, cost and profit centres (T-012): codes stay
 * unique and required where they were, a department never sits under itself, and a retired
 * one takes no new postings (JDI01) while lines already posted keep it.
 */
describe.skipIf(!integrationEnabled)('updating and retiring dimensions', () => {
  let app: FastifyInstance;
  let data: TestData;
  let T: TestTenant;
  let admin: string;
  let other: string;
  let clerk: string;
  let cash: string;
  let expense: string;

  beforeAll(async () => {
    app = await startApp();
    data = new TestData();
    T = await data.tenant('dimupd');
    admin = (await login(app, (await data.user('du-admin', { tenant: T, role: 'tenant_admin' })).email)).accessToken;
    other = (await login(app, (await data.user('du-other', { tenant: T, role: 'tenant_admin' })).email)).accessToken;
    clerk = (await login(app, (await data.user('du-clerk', { tenant: T, role: 'ap_clerk' })).email)).accessToken;
    const coa = (await data.owner.query(
      `INSERT INTO chart_of_accounts (legal_entity_id, name) VALUES ($1, 'Dimension test') RETURNING id`, [T.entityId]
    )).rows[0].id;
    const account = async (code: string, type: string, normal: string) => (await data.owner.query(
      `INSERT INTO account (chart_of_accounts_id, code, name_en, name_ar, account_type, normal_balance, active_from)
       VALUES ($1, $2, $2, $2, $3, $4, '2026-01-01') RETURNING id`, [coa, code, type, normal]
    )).rows[0].id as string;
    cash = await account('1000', 'ASSET', 'DEBIT');
    expense = await account('6000', 'EXPENSE', 'DEBIT');
  });

  afterAll(async () => {
    await data?.cleanup();
    await app?.close();
  });

  const path = (p: string) => `/entities/${T.entityId}/${p}`;
  const create = async (kind: string, body: object) => {
    const res = await call(app, 'POST', path(kind), { token: admin, body });
    expect(res.status).toBe(201);
    return res.body.id as string;
  };
  const patch = (kind: string, id: string, body: object, token = admin) => call(app, 'PATCH', path(`${kind}/${id}`), { token, body });
  const journal = (line: object) => call(app, 'POST', path('journals'), {
    token: admin,
    body: {
      accountingDate: '2026-12-10', transactionCurrency: 'USD', exchangeRate: 1, description: 'dimension test', idempotencyKey: randomUUID(),
      lines: [
        { accountId: expense, debitFunc: 100, creditFunc: 0, currency: 'USD', exchangeRate: 1, description: 'cost', ...line },
        { accountId: cash, debitFunc: 0, creditFunc: 100, currency: 'USD', exchangeRate: 1, description: 'paid' },
      ],
    },
  });

  it('renames, recodes and moves dimensions, keeping codes unique and required', async () => {
    const finance = await create('departments', { name: 'Finance', code: 'FIN' });
    const ops = await create('departments', { name: 'Operations', code: 'OPS' });
    const cc = await create('cost_centers', { name: 'Desk', code: 'CC-1', departmentId: finance });

    const moved = await patch('cost_centers', cc, { name: 'Front desk', nameAr: 'المكتب الأمامي', code: 'CC-10', departmentId: ops });
    expect(moved).toMatchObject({ status: 200, body: { name: 'Front desk', nameAr: 'المكتب الأمامي', code: 'CC-10', departmentId: ops, isActive: true } });
    expect((await call(app, 'GET', path(`cost_centers/${cc}`), { token: admin })).body).toMatchObject({ code: 'CC-10', departmentId: ops });
    const listed = (await call(app, 'GET', path('cost_centers'), { token: admin })).body.items;
    expect(listed.find((i: { id: string }) => i.id === cc)).toMatchObject({ departmentId: ops });

    await create('cost_centers', { name: 'Other', code: 'CC-2' });
    expect(await patch('cost_centers', cc, { code: 'CC-2' })).toMatchObject({ status: 409, body: { error: 'Cost centre code CC-2 is already used' } });
    expect(await patch('cost_centers', cc, { code: null })).toMatchObject({ status: 400, body: { error: 'A cost centre needs a code' } });
    expect((await patch('cost_centers', cc, { code: 'CC-10' })).status).toBe(200);

    const pc = await create('profit_centers', { name: 'Retail', code: 'PC-1' });
    expect(await patch('profit_centers', pc, { departmentId: finance })).toMatchObject({ status: 400, body: { error: 'Profit centres have no department' } });
    expect((await patch('profit_centers', pc, { name: 'Retail stores' })).body.departmentId).toBeNull();

    expect((await patch('cost_centers', randomUUID(), { name: 'x' })).status).toBe(404);
    expect((await patch('cost_centers', cc, {})).status).toBe(400);
    expect((await patch('cost_centers', cc, { name: 'x' }, clerk)).status).toBe(403);
  });

  it('keeps a department from sitting under itself or its own sub-departments', async () => {
    const top = await create('departments', { name: 'Group', code: 'GRP' });
    const middle = await create('departments', { name: 'Treasury', code: 'TRS', departmentId: top });
    const bottom = await create('departments', { name: 'Payments', code: 'PAY', departmentId: middle });
    const refusal = { status: 400, body: { error: 'A department cannot sit under itself or one of its own sub-departments' } };
    expect(await patch('departments', top, { departmentId: top })).toMatchObject(refusal);
    expect(await patch('departments', top, { departmentId: bottom })).toMatchObject(refusal);
    expect((await patch('departments', bottom, { departmentId: top })).status).toBe(200);
    expect((await patch('departments', bottom, { departmentId: null })).body.departmentId).toBeNull();

    const otherCompany = await data.tenant('dimupd-other');
    const theirs = (await data.owner.query(`INSERT INTO department (legal_entity_id, name, code) VALUES ($1, 'Theirs', 'TH') RETURNING id`, [otherCompany.entityId])).rows[0].id;
    expect(await patch('departments', bottom, { departmentId: theirs })).toMatchObject({ status: 400, body: { error: "The department is not one of this company's departments" } });
  });

  it('retires a dimension: no new postings name it, posted lines keep it, and it can come back', async () => {
    const cc = await create('cost_centers', { name: 'Fleet', code: 'CC-FLEET' });
    const branch = (await call(app, 'POST', path('branches'), { token: admin, body: { name: 'Tripoli' } })).body.id as string;

    const posted = await journal({ costCenterId: cc, branchId: branch });
    expect(posted.status).toBe(201);
    expect((await journalAction(app, data, posted.body.id, 'submit', admin)).status).toBe(200);
    expect((await journalAction(app, data, posted.body.id, 'approve', other)).status).toBe(200);
    expect((await journalAction(app, data, posted.body.id, 'post', admin)).status).toBe(200);
    const waiting = await journal({ costCenterId: cc });
    expect(waiting.status).toBe(201);
    expect((await journalAction(app, data, waiting.body.id, 'submit', admin)).status).toBe(200);
    expect((await journalAction(app, data, waiting.body.id, 'approve', other)).status).toBe(200);

    expect((await patch('cost_centers', cc, { isActive: false })).body.isActive).toBe(false);
    const refused = await journal({ costCenterId: cc });
    expect(refused).toMatchObject({ status: 409, body: { error: 'Journal line 1: cost centre CC-FLEET is inactive' } });
    expect(await journalAction(app, data, waiting.body.id, 'post', admin)).toMatchObject({ status: 409, body: { error: 'Journal line 1: cost centre CC-FLEET is inactive' } });
    expect((await data.owner.query('SELECT status FROM journal_header WHERE id = $1', [posted.body.id])).rows[0].status).toBe('POSTED');

    expect((await call(app, 'PATCH', path(`branches/${branch}`), { token: admin, body: { isActive: false, name: 'Tripoli (closed)' } })).body)
      .toMatchObject({ name: 'Tripoli (closed)', isActive: false });
    expect(await journal({ branchId: branch })).toMatchObject({ status: 409, body: { error: 'Journal line 1: branch Tripoli (closed) is inactive' } });

    expect((await patch('cost_centers', cc, { isActive: true })).body.isActive).toBe(true);
    expect((await journalAction(app, data, waiting.body.id, 'post', admin)).status).toBe(200);
    expect((await call(app, 'PATCH', path(`branches/${randomUUID()}`), { token: admin, body: { name: 'x' } })).status).toBe(404);
    expect((await call(app, 'PATCH', path(`branches/${branch}`), { token: clerk, body: { name: 'x' } })).status).toBe(403);
  });
});
