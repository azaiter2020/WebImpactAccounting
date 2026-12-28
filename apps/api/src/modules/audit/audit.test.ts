import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import pg from 'pg';
import type { FastifyInstance } from 'fastify';
import { requiredPermissionNames } from '../../middleware/auth.js';
import { PASSWORD, TestData, call, journalAction, integrationEnabled, login, startApp, type TestTenant } from '../../test/fixtures.js';

describe.skipIf(!integrationEnabled)('audit trail', () => {
  let app: FastifyInstance;
  let data: TestData;
  let A: TestTenant;
  let B: TestTenant;
  let admin: { id: string; email: string };
  let adminToken: string;
  let tokenB: string;

  /** Audit rows of a tenant, newest first, read as the owner. */
  const events = async (tenantId: string, where = 'true', params: unknown[] = []) =>
    (await data.owner.query(
      `SELECT * FROM audit_event WHERE tenant_id = $1 AND (${where}) ORDER BY seq DESC`,
      [tenantId, ...params]
    )).rows;

  beforeAll(async () => {
    app = await startApp();
    data = new TestData();
    A = await data.tenant('audit-a');
    B = await data.tenant('audit-b');
    admin = await data.user('audit-admin', { tenant: A, role: 'tenant_admin' });
    const b = await data.user('audit-b', { tenant: B, role: 'tenant_admin' });
    adminToken = (await login(app, admin.email)).accessToken;
    tokenB = (await login(app, b.email)).accessToken;
  });

  afterAll(async () => {
    await data?.cleanup();
    await app?.close();
  });

  describe('row changes are recorded', () => {
    it('records an API insert with actor, request id, entity and state', async () => {
      const code = `AUD-C-${Date.now()}`;
      const res = await call(app, 'POST', `/entities/${A.entityId}/customers`, {
        token: adminToken,
        body: { code, name: 'Audit Customer', currency: 'USD', paymentTermDays: 30 },
      });
      expect(res.status).toBe(201);

      const [event] = await events(A.tenantId, "action = 'customer.insert' AND subject_id = $2", [res.body.id]);
      expect(event).toMatchObject({
        actor_type: 'USER',
        actor_id: admin.id,
        correlation_id: res.headers['x-request-id'],
        legal_entity_id: A.entityId,
        subject_type: 'customer',
        result: 'SUCCESS',
        before_state: null,
      });
      expect(event.after_state).toMatchObject({ code, name: 'Audit Customer' });
      expect(event.actor_ip).not.toBeNull();
    });

    it('records a journal posting as a status change', async () => {
      const id = await data.journal(A, admin.id, 'APPROVED');
      const res = await journalAction(app, data, id, 'post', adminToken);
      expect(res.status).toBe(200);

      const [event] = await events(A.tenantId, "action = 'journal_header.update' AND subject_id = $2", [id]);
      expect(event.actor_id).toBe(admin.id);
      expect(event.metadata.changed).toContain('status');
      expect(event.before_state.status).toBe('APPROVED');
      expect(event.after_state.status).toBe('POSTED');
    });

    it('records a password change without the password hash', async () => {
      const user = await data.user('audit-pw', { tenant: A, role: 'general_accountant' });
      const { accessToken } = await login(app, user.email);
      const res = await call(app, 'POST', '/me/password', {
        token: accessToken,
        body: { currentPassword: PASSWORD, newPassword: 'Another-Horse-67890' },
      });
      expect(res.status).toBe(200);

      const [event] = await events(A.tenantId, "action = 'user.update' AND subject_id = $2", [user.id]);
      expect(event.metadata.changed).toContain('password_hash');
      expect(event.before_state.password_hash).toBe('[REDACTED]');
      expect(event.after_state.password_hash).toBe('[REDACTED]');
      expect(JSON.stringify(event)).not.toContain('$argon2');
    });

    it('attributes owner-pool writes made for a user (user creation)', async () => {
      const res = await call(app, 'POST', '/users', {
        token: adminToken,
        body: { email: data.email('audit-created'), password: PASSWORD, firstName: 'Audit', lastName: 'Created' },
      });
      expect(res.status).toBe(201);
      data.trackUser(res.body.id);

      const [event] = await events(A.tenantId, "action = 'membership.insert' AND after_state->>'user_id' = $2", [res.body.id]);
      expect(event.actor_id).toBe(admin.id);
      expect(event.correlation_id).toBe(res.headers['x-request-id']);
    });
  });

  describe('authentication events', () => {
    it('records failed and successful logins in the user’s tenant', async () => {
      const user = await data.user('audit-login', { tenant: A, role: 'general_accountant' });
      const bad = await call(app, 'POST', '/login', { body: { email: user.email, password: 'wrong-password-123' } });
      expect(bad.status).toBe(401);
      await login(app, user.email);

      const rows = await events(A.tenantId, "action = 'auth.login' AND actor_id = $2", [user.id]);
      expect(rows.map((r) => [r.result, r.error_code])).toEqual([
        ['SUCCESS', null],
        ['FAILURE', 'INVALID_PASSWORD'],
      ]);
    });

    it('records logout', async () => {
      const user = await data.user('audit-logout', { tenant: A, role: 'general_accountant' });
      const { accessToken } = await login(app, user.email);
      expect((await call(app, 'POST', '/logout', { token: accessToken })).status).toBe(200);
      expect(await events(A.tenantId, "action = 'auth.logout' AND actor_id = $2", [user.id])).toHaveLength(1);
    });
  });

  describe('audit API', () => {
    it('lists, pages and shows events of the caller’s tenant only', async () => {
      const page1 = await call(app, 'GET', '/audit?limit=2', { token: adminToken });
      expect(page1.status).toBe(200);
      expect(page1.body.events).toHaveLength(2);
      expect(page1.body.events.every((e: { tenantId: string }) => e.tenantId === A.tenantId)).toBe(true);

      const page2 = await call(app, 'GET', `/audit?limit=2&cursor=${page1.body.nextCursor}`, { token: adminToken });
      expect(page2.status).toBe(200);
      expect(page2.body.events[0].sequence).toBeLessThan(page1.body.events[1].sequence);

      const id = page1.body.events[0].id;
      const detail = await call(app, 'GET', `/audit/${id}`, { token: adminToken });
      expect(detail.status).toBe(200);
      expect(detail.body.rowHash).toMatch(/^[0-9a-f]{64}$/);

      expect((await call(app, 'GET', `/audit/${id}`, { token: tokenB })).status).toBe(404);
    });

    it('names the person who acted and narrows by kind of change', async () => {
      const added = await call(app, 'GET', '/audit?actionKind=insert&limit=20', { token: adminToken });
      expect(added.status).toBe(200);
      expect(added.body.events.length).toBeGreaterThan(0);
      expect(added.body.events.every((e: { action: string }) => e.action.endsWith('.insert'))).toBe(true);
      const mine = added.body.events.find((e: { actorId: string | null }) => e.actorId === admin.id);
      expect(mine).toMatchObject({ actorEmail: admin.email });

      const signIns = await call(app, 'GET', `/audit?actionKind=auth&actorId=${admin.id}`, { token: adminToken });
      expect(signIns.body.events.length).toBeGreaterThan(0);
      expect(signIns.body.events.every((e: { action: string }) => e.action.startsWith('auth.'))).toBe(true);
      const detail = await call(app, 'GET', `/audit/${signIns.body.events[0].id}`, { token: adminToken });
      expect(detail.body.actorEmail).toBe(admin.email);
      expect((await call(app, 'GET', '/audit?actionKind=drop', { token: adminToken })).status).toBe(400);
    });

    it('exports events as CSV', async () => {
      const res = await call(app, 'GET', '/audit/export?fromDate=2020-01-01T00:00:00Z&toDate=2100-01-01T00:00:00Z', { token: adminToken });
      expect(res.status).toBe(200);
      const [header, ...lines] = res.body.data.split('\n');
      expect(header).toContain('rowHash');
      expect(lines.length).toBeGreaterThan(0);
    });

    it('verifies the hash chain', async () => {
      const res = await call(app, 'GET', '/audit/verify', { token: adminToken });
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({ valid: true, firstInvalidId: null });
      expect(res.body.checked).toBeGreaterThan(0);
    });
  });

  describe('integrity', () => {
    it('keeps the chain intact under concurrent writes', async () => {
      const results = await Promise.all(
        Array.from({ length: 20 }, (_, i) =>
          call(app, 'POST', `/entities/${A.entityId}/customers`, {
            token: adminToken,
            body: { code: `AUD-P-${Date.now()}-${i}`, name: `Parallel ${i}`, currency: 'USD', paymentTermDays: 30 },
          })
        )
      );
      expect(results.every((r) => r.status === 201)).toBe(true);
      const { rows } = await data.owner.query('SELECT checked, first_invalid_id FROM verify_audit_chain($1)', [A.tenantId]);
      expect(rows[0].first_invalid_id).toBeNull();
    });

    it('detects a tampered event', async () => {
      const client = await data.owner.connect();
      try {
        await client.query('BEGIN');
        // Superuser only: skip triggers for this transaction, which is rolled back.
        await client.query("SET LOCAL session_replication_role = 'replica'");
        const [target] = (await client.query(
          "SELECT id FROM audit_event WHERE tenant_id = $1 AND action = 'customer.insert' ORDER BY seq LIMIT 1",
          [A.tenantId]
        )).rows;
        await client.query(`UPDATE audit_event SET after_state = after_state || '{"name":"forged"}' WHERE id = $1`, [target.id]);
        const { rows } = await client.query('SELECT first_invalid_id FROM verify_audit_chain($1)', [A.tenantId]);
        expect(rows[0].first_invalid_id).toBe(target.id);
      } finally {
        await client.query('ROLLBACK');
        client.release();
      }
    });

    it('refuses updates and deletes, even by the owner', async () => {
      const [event] = await events(A.tenantId);
      await expect(data.owner.query("UPDATE audit_event SET action = 'x' WHERE id = $1", [event.id])).rejects.toThrow(/append-only/);
      await expect(data.owner.query('DELETE FROM audit_event WHERE id = $1', [event.id])).rejects.toThrow(/append-only/);
    });

    it('gives the app role read-only access', async () => {
      const appDb = new pg.Client({ connectionString: process.env['DATABASE_APP_URL'] });
      await appDb.connect();
      try {
        await appDb.query("SELECT set_config('app.current_tenant_id', $1, false)", [A.tenantId]);
        expect((await appDb.query('SELECT count(*)::int AS n FROM audit_event')).rows[0].n).toBeGreaterThan(0);
        await expect(appDb.query("SELECT set_config('app.audit_purge', 'on', false); DELETE FROM audit_event")).rejects.toThrow(/permission denied/);
        await expect(appDb.query(
          `INSERT INTO audit_event (actor_type, action, subject_type, tenant_id, result, row_hash)
           VALUES ('SYSTEM', 'forged', 'x', $1, 'SUCCESS', '\\x00')`,
          [A.tenantId]
        )).rejects.toThrow(/permission denied/);
      } finally {
        await appDb.end();
      }
    });

    it('has the audit trigger on every business table', async () => {
      const { rows } = await data.owner.query(
        `SELECT tablename FROM pg_tables t
         WHERE schemaname = 'public'
           AND tablename NOT IN ('audit_event', 'outbox_event', 'webhook_delivery', 'schema_migrations')
           AND NOT EXISTS (
             SELECT 1 FROM pg_trigger g
             WHERE g.tgrelid = format('public.%I', t.tablename)::regclass AND g.tgname = 'audit_row_change')`
      );
      expect(rows.map((r) => r.tablename)).toEqual([]);
    });
  });

  describe('seeded permissions', () => {
    it.each([
      ['accounts', () => `/entities/${A.entityId}/accounts`],
      ['branches', () => `/entities/${A.entityId}/branches`],
    ])('lets a tenant admin list %s', async (_name, url) => {
      expect((await call(app, 'GET', url(), { token: adminToken })).status).toBe(200);
    });

    it('lets a tenant admin list periods', async () => {
      const res = await call(app, 'GET', `/entities/${A.entityId}/periods`, { token: adminToken });
      expect(res.status).toBe(200);
      expect(res.body.periods.map((p: { id: string }) => p.id)).toContain(A.periodId);
    });

    it('defines every permission a route requires', async () => {
      const { rows } = await data.owner.query(
        `SELECT p FROM unnest($1::text[]) AS p
         WHERE NOT EXISTS (SELECT 1 FROM permission WHERE module || '.' || action = p)`,
        [await routePermissions()]
      );
      expect(rows.map((r) => r.p)).toEqual([]);
    });

    it('defines every permission a route asks for, however its name is built', async () => {
      // The source search above sees only literal names; this list is what the routes asked
      // for when the app registered them, names built from templates or tables included.
      const asked = requiredPermissionNames();
      expect(asked.length).toBeGreaterThan(100);
      const { rows } = await data.owner.query(
        `SELECT p FROM unnest($1::text[]) AS p
         WHERE NOT EXISTS (SELECT 1 FROM permission WHERE module || '.' || action = p)`,
        [asked]
      );
      expect(rows.map((r) => r.p)).toEqual([]);
    });
  });
});

/** Every permission named in requirePermission('...') across the API source. */
async function routePermissions(): Promise<string[]> {
  const { readFile, readdir } = await import('node:fs/promises');
  const { join } = await import('node:path');
  const { fileURLToPath } = await import('node:url');
  const root = join(fileURLToPath(new URL('.', import.meta.url)), '..', '..');
  const found = new Set<string>();
  const walk = async (dir: string): Promise<void> => {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) await walk(path);
      else if (entry.name.endsWith('.ts') && !entry.name.endsWith('.test.ts')) {
        for (const m of (await readFile(path, 'utf8')).matchAll(/requirePermission\('([^']+)'\)/g)) found.add(m[1]!);
      }
    }
  };
  await walk(root);
  return [...found];
}
