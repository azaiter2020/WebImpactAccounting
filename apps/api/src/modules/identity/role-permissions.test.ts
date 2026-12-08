import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { TestData, call, journalAction, decodeJwt, integrationEnabled, login, startApp, type TestTenant } from '../../test/fixtures.js';

describe.skipIf(!integrationEnabled)('system role permissions', () => {
  let app: FastifyInstance;
  let data: TestData;
  let T: TestTenant;
  let grants: Map<string, Set<string>>;

  const tokenFor = async (role: string) => {
    const user = await data.user(`roles-${role}`, { tenant: T, role });
    return (await login(app, user.email)).accessToken;
  };
  const holders = (permission: string) =>
    [...grants].filter(([, perms]) => perms.has(permission)).map(([role]) => role).sort();

  beforeAll(async () => {
    app = await startApp();
    data = new TestData();
    T = await data.tenant('roles');
    const { rows } = await data.owner.query(
      `SELECT r.name, p.module || '.' || p.action AS permission
       FROM role r
       LEFT JOIN role_permission rp ON rp.role_id = r.id
       LEFT JOIN permission p ON p.id = rp.permission_id
       WHERE r.is_system AND r.tenant_id IS NULL`
    );
    grants = new Map();
    for (const { name, permission } of rows) {
      if (!grants.has(name)) grants.set(name, new Set());
      if (permission) grants.get(name)!.add(permission);
    }
  });

  afterAll(async () => {
    await data?.cleanup();
    await app?.close();
  });

  describe('the matrix', () => {
    it('gives every system role some permissions', () => {
      expect([...grants].filter(([, perms]) => perms.size === 0).map(([role]) => role)).toEqual([]);
    });

    it('keeps platform permissions with platform operators, and nothing else', () => {
      const platform = [...grants.get('platform_operator')!];
      expect(platform.length).toBeGreaterThan(0);
      expect(platform.every((p) => p.startsWith('platform.'))).toBe(true);
      for (const p of platform) expect(holders(p)).toEqual(['platform_operator']);
    });

    it('makes the auditor read-only (plus evidence export)', () => {
      const writes = [...grants.get('auditor')!].filter((p) => !/(read|view|export)$/.test(p));
      expect(writes).toEqual([]);
      expect(grants.get('auditor')).toContain('audit.export');
    });

    it('gives the external auditor the auditor\'s reads plus approving an unlock, and nothing else', () => {
      const extra = [...grants.get('external_auditor')!].filter((p) => !grants.get('auditor')!.has(p));
      expect(extra).toEqual(['organization.period.reopen_approve_external_auditor']);
      expect([...grants.get('auditor')!].filter((p) => !grants.get('external_auditor')!.has(p))).toEqual([]);
      expect(holders('organization.period.reopen_approve_external_auditor')).toEqual(['external_auditor']);
    });

    it.each([
      ['accounting.journal.create', 'accounting.journal.approve'],
      ['ap.invoice.create', 'ap.invoice.approve'],
      ['ap.invoice.create', 'ap.payment.release'],
      ['ap.invoice.approve', 'ap.payment.release'],
      ['ar.invoice.create', 'ar.invoice.approve'],
    ])('splits %s and %s across roles (except tenant_admin)', (a, b) => {
      const both = holders(a).filter((role) => holders(b).includes(role));
      expect(both).toEqual(['tenant_admin']);
    });

    it('limits user and role administration to tenant admins', () => {
      for (const p of ['identity.user.create', 'identity.user.update', 'identity.user.reset_password', 'identity.role.assign', 'identity.role.create']) {
        expect(holders(p)).toEqual(['tenant_admin']);
      }
    });
  });

  describe('enforcement through the API', () => {
    it('puts only the role’s permissions in the access token', async () => {
      const claims = decodeJwt(await tokenFor('warehouse_operator'));
      expect(claims['permissions']).toContain('inventory.movement.create');
      expect(claims['permissions']).not.toContain('accounting.journal.post');
      expect(claims['permissions']).not.toContain('identity.user.create');
    });

    it('lets an auditor read journals but not post them or create customers', async () => {
      const token = await tokenFor('auditor');
      const owner = await data.user('roles-owner', { tenant: T, role: 'tenant_admin' });
      const id = await data.journal(T, owner.id, 'APPROVED');
      expect((await call(app, 'GET', `/journals/${id}`, { token })).status).toBe(200);
      expect((await journalAction(app, data, id, 'post', token)).status).toBe(403);
      expect(await data.journalStatus(id)).toBe('APPROVED');
      const customer = await call(app, 'POST', `/entities/${T.entityId}/customers`, {
        token,
        body: { code: 'AUD-X', name: 'Should not exist', currency: 'LBP', paymentTermDays: 30 },
      });
      expect(customer.status).toBe(403);
    });

    it('lets a general accountant prepare but not approve a journal', async () => {
      const token = await tokenFor('general_accountant');
      const owner = await data.user('roles-owner2', { tenant: T, role: 'tenant_admin' });
      const id = await data.journal(T, owner.id, 'SUBMITTED');
      expect((await journalAction(app, data, id, 'approve', token)).status).toBe(403);
      expect(await data.journalStatus(id)).toBe('SUBMITTED');
    });

    it('keeps clerks out of user administration', async () => {
      const token = await tokenFor('ap_clerk');
      expect((await call(app, 'GET', '/users', { token })).status).toBe(403);
      const res = await call(app, 'POST', '/users', {
        token,
        body: { email: data.email('clerk-made'), firstName: 'No', lastName: 'Access' },
      });
      expect(res.status).toBe(403);
    });

    it('gives platform operators platform access but no tenant data', async () => {
      const token = await tokenFor('platform_operator');
      expect((await call(app, 'GET', '/api/v1/platform', { token })).status).toBe(200);
      expect((await call(app, 'GET', `/entities/${T.entityId}/customers`, { token })).status).toBe(403);
      expect((await call(app, 'GET', '/audit', { token })).status).toBe(403);
    });

    it('keeps tenant admins out of platform routes', async () => {
      const token = await tokenFor('tenant_admin');
      expect((await call(app, 'GET', '/api/v1/platform', { token })).status).toBe(403);
    });
  });
});
