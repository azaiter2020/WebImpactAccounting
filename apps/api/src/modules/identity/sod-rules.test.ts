import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { TestData, call, integrationEnabled, login, startApp, type TestTenant } from '../../test/fixtures.js';

const PREPARE = 'ap.invoice.create';
const PAY = 'ap.payment.release';

describe.skipIf(!integrationEnabled)('segregation-of-duties rules', () => {
  let app: FastifyInstance;
  let data: TestData;
  let T: TestTenant;
  let U: TestTenant;
  const users: Record<string, { id: string; email: string; token: string }> = {};
  const roles: Record<string, string> = {};

  const as = (who: string, method: string, path: string, body?: object) =>
    call(app, method, path, { token: users[who]!.token, ...(body ? { body } : {}) });
  const setRoles = (userId: string, names: string[]) =>
    as('admin', 'PATCH', `/users/${userId}`, { roles: names.map((n) => roles[n]!) });
  const heldRoles = async (userId: string) =>
    (await data.owner.query(
      `SELECT r.name FROM role_assignment ra JOIN role r ON r.id = ra.role_id WHERE ra.user_id = $1 ORDER BY r.name`, [userId]
    )).rows.map((r: { name: string }) => r.name);

  beforeAll(async () => {
    app = await startApp();
    data = new TestData();
    T = await data.tenant('sod-rules');
    U = await data.tenant('sod-rules-other');
    for (const [who, tenant, role] of [
      ['admin', T, 'tenant_admin'], ['auditor', T, 'auditor'], ['director', T, 'finance_director'],
      ['clerk', T, 'ap_clerk'], ['outsider', U, 'tenant_admin'],
    ] as const) {
      const user = await data.user(`sod-${who}`, { tenant, role, profile: { firstName: 'Sod', lastName: who } });
      users[who] = { ...user, token: (await login(app, user.email)).accessToken };
    }
    const result = await data.owner.query(`SELECT id, name FROM role WHERE tenant_id IS NULL`);
    for (const r of result.rows) roles[r.name] = r.id;
  });

  afterAll(async () => {
    await app?.close();
    await data?.cleanup();
  });

  let ruleId = '';

  it('makes a rule and names who already holds the combination', async () => {
    const res = await as('admin', 'POST', '/sod-rules', {
      name: 'AP prepare and pay', description: 'Who enters a supplier invoice does not pay it',
      permissions: [PAY, PREPARE, PAY], severity: 'ERROR', appliesTo: 'USER',
    });
    expect(res.status).toBe(201);
    ruleId = res.body.id;
    expect(res.body).toMatchObject({
      name: 'AP prepare and pay', permissions: [PREPARE, PAY], severity: 'ERROR', appliesTo: 'USER', isActive: true,
      conflicts: { roles: [] },
    });
    // The tenant admin holds every permission: they are reported, not stripped.
    expect(res.body.conflicts.users.map((u: { id: string }) => u.id)).toEqual([users['admin']!.id]);
    expect(await heldRoles(users['admin']!.id)).toEqual(['tenant_admin']);

    const list = await as('auditor', 'GET', '/sod-rules');
    expect(list.status).toBe(200);
    expect(list.body.rules).toHaveLength(1);
    expect((await as('outsider', 'GET', '/sod-rules')).body.rules).toEqual([]);
  });

  it('refuses a role that would complete the combination, in the database', async () => {
    const refused = await setRoles(users['clerk']!.id, ['ap_clerk', 'cashier']);
    expect(refused.status).toBe(409);
    expect(refused.body).toMatchObject({ code: 'sod_rule_user', details: { rule: 'AP prepare and pay', permissions: `${PREPARE}, ${PAY}` } });
    expect(await heldRoles(users['clerk']!.id)).toEqual(['ap_clerk']);

    // Swapping one duty for the other is fine.
    expect((await setRoles(users['clerk']!.id, ['cashier'])).status).toBe(200);
    expect(await heldRoles(users['clerk']!.id)).toEqual(['cashier']);

    // Even writing the assignment directly is refused.
    await expect(data.owner.query(
      `INSERT INTO role_assignment (user_id, tenant_id, role_id, scope_type, granted_by) VALUES ($1, $2, $3, 'TENANT', $1)`,
      [users['clerk']!.id, T.tenantId, roles['ap_clerk']]
    )).rejects.toMatchObject({ code: 'SOD02' });
  });

  it('only reports while a warning or inactive, and keeps existing conflicts when tightened', async () => {
    const warning = await as('admin', 'PATCH', `/sod-rules/${ruleId}`, { severity: 'WARNING' });
    expect(warning.status).toBe(200);
    expect((await setRoles(users['clerk']!.id, ['cashier', 'ap_clerk'])).status).toBe(200);
    const reported = await as('admin', 'GET', '/sod-rules');
    expect(reported.body.rules[0].conflicts.users.map((u: { id: string }) => u.id).sort())
      .toEqual([users['admin']!.id, users['clerk']!.id].sort());

    // Back to ERROR: allowed, the clerk is still listed, and nothing new may complete it.
    const tightened = await as('admin', 'PATCH', `/sod-rules/${ruleId}`, { severity: 'ERROR' });
    expect(tightened.status).toBe(200);
    expect(tightened.body.conflicts.users).toHaveLength(2);
    expect((await setRoles(users['director']!.id, ['finance_director', 'tenant_admin'])).status).toBe(409);

    // An inactive rule blocks nothing.
    expect((await as('admin', 'PATCH', `/sod-rules/${ruleId}`, { isActive: false })).body.isActive).toBe(false);
    expect((await setRoles(users['director']!.id, ['finance_director', 'cashier', 'ap_clerk'])).status).toBe(200);
    expect((await as('admin', 'PATCH', `/sod-rules/${ruleId}`, { isActive: true })).status).toBe(200);
    expect((await setRoles(users['clerk']!.id, ['ap_clerk'])).status).toBe(200);
    expect((await setRoles(users['director']!.id, ['finance_director'])).status).toBe(200);
  });

  it('checks roles for ROLE and BOTH rules, including permissions added to a tenant role', async () => {
    const both = await as('admin', 'POST', '/sod-rules', {
      name: 'Approve and pay', permissions: ['ap.invoice.approve', PAY], severity: 'WARNING', appliesTo: 'BOTH',
    });
    expect(both.status).toBe(201);
    expect(both.body.conflicts.roles.map((r: { name: string }) => r.name)).toEqual(['tenant_admin']);

    const roleRule = await as('admin', 'POST', '/sod-rules', {
      name: 'Prepare and approve in one role', permissions: [PREPARE, 'ap.invoice.approve'], severity: 'ERROR', appliesTo: 'ROLE',
    });
    expect(roleRule.body.conflicts).toMatchObject({ users: [], roles: [{ name: 'tenant_admin', isSystem: true }] });

    const custom = await as('admin', 'POST', '/roles', { name: `AP lead ${randomUUID().slice(0, 6)}` });
    expect(custom.status).toBe(201);
    const grant = (permission: string) => data.owner.query(
      `INSERT INTO role_permission (role_id, permission_id, scope_type, scope_id, granted_by)
       SELECT $1, p.id, 'GLOBAL', '00000000-0000-0000-0000-000000000000', $1 FROM permission p WHERE p.module || '.' || p.action = $2`,
      [custom.body.id, permission]
    );
    await grant(PREPARE);
    await expect(grant('ap.invoice.approve')).rejects.toMatchObject({ code: 'SOD02', message: expect.stringContaining('one role cannot hold all') });

    // A permission added to a role checks everyone holding it against USER rules too.
    expect((await as('admin', 'PATCH', `/users/${users['clerk']!.id}`, { roles: [custom.body.id] })).status).toBe(200);
    await expect(grant(PAY)).rejects.toMatchObject({ code: 'SOD02', message: expect.stringContaining('one person cannot hold all') });
    expect((await setRoles(users['clerk']!.id, ['ap_clerk'])).status).toBe(200);
  });

  it('refuses bad rules, other tenants and people without the permission', async () => {
    const bad = async (body: object) => (await as('admin', 'POST', '/sod-rules', { name: 'x', ...body })).body;
    expect(await bad({ permissions: [PAY, 'ap.nothing'] })).toMatchObject({ code: 'sod_permission_unknown', details: { permission: 'ap.nothing' } });
    expect(await bad({ permissions: [PAY, PAY] })).toMatchObject({ code: 'sod_permissions_too_few' });
    expect((await as('admin', 'POST', '/sod-rules', { name: 'x', permissions: [PAY] })).status).toBe(400);
    expect((await as('admin', 'POST', '/sod-rules', { name: 'x', permissions: [PAY, PREPARE], severity: 'BLOCK' })).status).toBe(400);
    const taken = await as('admin', 'POST', '/sod-rules', { name: 'ap PREPARE and pay', permissions: [PAY, PREPARE] });
    expect(taken.status).toBe(409);
    expect(taken.body.code).toBe('sod_rule_name_taken');

    expect((await as('outsider', 'PATCH', `/sod-rules/${ruleId}`, { isActive: false })).status).toBe(404);
    expect((await as('outsider', 'DELETE', `/sod-rules/${ruleId}`)).status).toBe(404);
    expect((await as('director', 'GET', '/sod-rules')).status).toBe(403);
    expect((await as('auditor', 'POST', '/sod-rules', { name: 'y', permissions: [PAY, PREPARE] })).status).toBe(403);
    expect((await as('auditor', 'PATCH', `/sod-rules/${ruleId}`, { isActive: false })).status).toBe(403);
    expect((await as('admin', 'PATCH', `/sod-rules/${randomUUID()}`, { isActive: false })).body.code).toBe('sod_rule_not_found');
  });

  it('says which rules a set of roles would break, for the Users screen', async () => {
    const check = (who: string, names: string[]) => as(who, 'POST', '/sod-rules/check', { roleIds: names.map((n) => roles[n]!) });
    const both = await check('admin', ['ap_clerk', 'cashier', 'finance_director']);
    expect(both.status).toBe(200);
    // Person-level rules only: the blocking one first, then the warning; the ROLE-only rule is left out.
    expect(both.body.conflicts.map((c: { name: string; severity: string }) => [c.name, c.severity]))
      .toEqual([['AP prepare and pay', 'ERROR'], ['Approve and pay', 'WARNING']]);
    expect(both.body.conflicts[0].permissions).toEqual([PREPARE, PAY]);
    expect((await check('admin', ['ap_clerk'])).body.conflicts).toEqual([]);
    expect((await check('admin', [])).body.conflicts).toEqual([]);
    expect((await as('admin', 'POST', '/sod-rules/check', { roleIds: [randomUUID()] })).body.code).toBe('role_unknown');
    expect((await check('auditor', ['ap_clerk'])).status).toBe(403);
    expect((await check('outsider', ['ap_clerk', 'cashier'])).body.conflicts).toEqual([]);
  });

  it('deletes a rule, after which the combination may be granted', async () => {
    for (const rule of (await as('admin', 'GET', '/sod-rules')).body.rules) {
      expect((await as('admin', 'DELETE', `/sod-rules/${rule.id}`)).status).toBe(204);
    }
    expect((await as('admin', 'GET', '/sod-rules')).body.rules).toEqual([]);
    expect((await setRoles(users['clerk']!.id, ['ap_clerk', 'cashier'])).status).toBe(200);
  });
});
