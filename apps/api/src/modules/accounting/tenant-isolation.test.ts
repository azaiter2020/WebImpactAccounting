import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import pg from 'pg';
import type { FastifyInstance } from 'fastify';
import { TestData, call, journalAction, integrationEnabled, login, startApp, type TestTenant } from '../../test/fixtures.js';

describe.skipIf(!integrationEnabled)('tenant isolation', () => {
  let app: FastifyInstance;
  let data: TestData;
  let A: TestTenant;
  let B: TestTenant;
  let tokenA: string;
  let tokenB: string;
  let userA: { id: string };
  let userB: { id: string };

  beforeAll(async () => {
    app = await startApp();
    data = new TestData();
    A = await data.tenant('iso-a');
    B = await data.tenant('iso-b');
    // tenant_admin holds every tenant permission, so any denial below can only
    // come from tenant isolation, not from a missing permission.
    const a = await data.user('iso-a', { tenant: A, role: 'tenant_admin' });
    const b = await data.user('iso-b', { tenant: B, role: 'tenant_admin' });
    userA = a;
    userB = b;
    tokenA = (await login(app, a.email)).accessToken;
    tokenB = (await login(app, b.email)).accessToken;
  });

  afterAll(async () => {
    await data?.cleanup();
    await app?.close();
  });

  describe("journals: tenant A acting on tenant B's ids", () => {
    it('cannot read', async () => {
      const id = await data.journal(B, userB.id, 'DRAFT');
      expect((await call(app, 'GET', `/journals/${id}`, { token: tokenA })).status).toBe(404);
    });

    it.each([
      ['submit', 'DRAFT'],
      ['approve', 'SUBMITTED'],
      ['reject', 'SUBMITTED'],
      ['cancel', 'DRAFT'],
      ['post', 'APPROVED'],
    ] as const)('cannot %s', async (action, status) => {
      const id = await data.journal(B, userB.id, status);
      // A valid request (current version, a reason), so the 404 comes from the tenant check.
      expect((await journalAction(app, data, id, action, tokenA, { reason: 'x' })).status).toBe(404);
      expect(await data.journalStatus(id)).toBe(status);
    });

    it('cannot reverse', async () => {
      const id = await data.journal(B, userB.id, 'POSTED');
      const res = await call(app, 'POST', `/journals/${id}/reverse`, {
        token: tokenA,
        body: { reversalDate: '2026-12-07', reversalReason: 'x', reversalType: 'FULL' },
      });
      expect(res.status).toBe(404);
      expect(await data.journalStatus(id)).toBe('POSTED');
    });

    it("cannot use B's legal entity", async () => {
      expect((await call(app, 'GET', `/entities/${B.entityId}/journals`, { token: tokenA })).status).toBe(404);
    });
  });

  describe('journals: own tenant', () => {
    it('reads a journal with camelCase fields and an unshifted accounting date', async () => {
      const id = await data.journal(A, userA.id, 'DRAFT');
      const res = await call(app, 'GET', `/journals/${id}`, { token: tokenA });
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({ id, status: 'DRAFT', accountingDate: '2026-12-07', functionalCurrency: 'USD' });
      expect(Date.parse(res.body.createdAt)).not.toBeNaN();
    });

    it('submits, approves and posts, recording the outbox event under RLS', async () => {
      // Preparer and reviewer are different people with the roles meant for each step.
      const preparer = await data.user('iso-preparer', { tenant: A, role: 'general_accountant' });
      const reviewer = await data.user('iso-reviewer', { tenant: A, role: 'chief_accountant' });
      const preparerToken = (await login(app, preparer.email)).accessToken;
      const reviewerToken = (await login(app, reviewer.email)).accessToken;

      const id = await data.journal(A, preparer.id, 'DRAFT');
      const submit = await journalAction(app, data, id, 'submit', preparerToken);
      expect(submit.status).toBe(200);
      expect(submit.body).toMatchObject({ id, status: 'SUBMITTED' });
      expect((await journalAction(app, data, id, 'approve', reviewerToken)).body).toMatchObject({ status: 'APPROVED' });
      const posted = await journalAction(app, data, id, 'post', reviewerToken);
      expect(posted.status).toBe(200);
      expect(posted.body).toMatchObject({ id, status: 'POSTED' });

      const outbox = await data.owner.query('SELECT tenant_id FROM outbox_event WHERE aggregate_id = $1', [id]);
      expect(outbox.rows).toEqual([{ tenant_id: A.tenantId }]);
    });
  });

  it('pooled connections never carry a tenant into another request', async () => {
    const own = { A: await data.journal(A, userA.id, 'DRAFT'), B: await data.journal(B, userB.id, 'DRAFT') };
    const results = await Promise.all(
      Array.from({ length: 40 }, (_, i) => {
        const [token, mine, theirs] = i % 2 ? [tokenA, own.A, own.B] : [tokenB, own.B, own.A];
        return Promise.all([
          call(app, 'GET', `/journals/${mine}`, { token }),
          call(app, 'GET', `/journals/${theirs}`, { token }),
        ]).then(([m, t]) => [m.status, t.status]);
      })
    );
    expect(results.every(([m, t]) => m === 200 && t === 404)).toBe(true);
  });

  describe('row-level security, as the API database role', () => {
    let db: pg.Client;
    beforeAll(async () => {
      db = new pg.Client({ connectionString: process.env['DATABASE_APP_URL'] });
      await db.connect();
    });
    afterAll(async () => {
      await db?.end();
    });

    const setTenant = (tenantId: string) => db.query("SELECT set_config('app.current_tenant_id', $1, false)", [tenantId]);

    it('the role cannot bypass RLS', async () => {
      const row = (await db.query('SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user')).rows[0];
      expect(row).toEqual({ rolsuper: false, rolbypassrls: false });
    });

    it('sees no tenant rows without a tenant (fail closed), and only its own with one', async () => {
      const ids = [await data.journal(A, userA.id, 'DRAFT'), await data.journal(B, userB.id, 'DRAFT')];
      await setTenant('');
      expect((await db.query('SELECT id FROM journal_header WHERE id = ANY($1::uuid[])', [ids])).rows).toHaveLength(0);
      await setTenant(A.tenantId);
      const rows = (await db.query('SELECT tenant_id FROM journal_header WHERE id = ANY($1::uuid[])', [ids])).rows;
      expect(rows).toEqual([{ tenant_id: A.tenantId }]);
    });

    it("cannot update another tenant's rows or move rows into another tenant", async () => {
      const theirs = await data.journal(B, userB.id, 'DRAFT');
      const mine = await data.journal(A, userA.id, 'DRAFT');
      await setTenant(A.tenantId);
      expect((await db.query(`UPDATE journal_header SET description = 'x' WHERE id = $1`, [theirs])).rowCount).toBe(0);
      await expect(db.query('UPDATE journal_header SET tenant_id = $1 WHERE id = $2', [B.tenantId, mine])).rejects.toThrow(/row-level security/);
    });

    /**
     * Tables without row-level security, and why. Every other table must have it, with at
     * least one policy. A new table lands here only with a reason and with the API role
     * kept to what the reason allows.
     */
    const WITHOUT_RLS: Record<string, { reason: string; apiReads: number; apiWrites: boolean }> = {
      permission: { reason: 'the shared list of permissions', apiReads: 5, apiWrites: false },
      plan: { reason: 'the shared list of subscription plans', apiReads: 8, apiWrites: false },
      schema_migrations: { reason: 'the migration log', apiReads: 6, apiWrites: false },
      user_session: { reason: 'sessions are checked before a tenant is known; the API role reads only four columns', apiReads: 4, apiWrites: false },
      email_confirmation: { reason: 'sign-up links, handled by the system pool only', apiReads: 0, apiWrites: false },
      password_reset_request: { reason: 'reset links, handled by the system pool only', apiReads: 0, apiWrites: false },
      webauthn_challenge: { reason: 'passkey challenges, handled by the system pool only', apiReads: 0, apiWrites: false },
      exchange_rate_feed_run: { reason: 'the shared rate feed log, platform only', apiReads: 0, apiWrites: false },
    };

    it('has row-level security, with a policy, on every table but the listed ones', async () => {
      const tables = (await data.owner.query(
        `SELECT c.relname AS name, c.relrowsecurity AS rls, EXISTS (SELECT 1 FROM pg_policy p WHERE p.polrelid = c.oid) AS policy
         FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace AND n.nspname = 'public'
         WHERE c.relkind IN ('r', 'p') ORDER BY 1`
      )).rows as Array<{ name: string; rls: boolean; policy: boolean }>;
      expect(tables.length).toBeGreaterThan(100);
      expect(tables.filter((t) => !t.rls).map((t) => t.name).sort()).toEqual(Object.keys(WITHOUT_RLS).sort());
      expect(tables.filter((t) => t.rls && !t.policy).map((t) => t.name)).toEqual([]);
    });

    it.each(Object.entries(WITHOUT_RLS))('limits the API role on %s (%s)', async (table, rule) => {
      const access = (await db.query(
        `SELECT (SELECT count(*)::int FROM pg_attribute a WHERE a.attrelid = $1::regclass AND a.attnum > 0 AND NOT a.attisdropped
                  AND has_column_privilege(current_user, $1::regclass, a.attname, 'SELECT')) AS reads,
                has_table_privilege(current_user, $1::regclass, 'INSERT') OR has_table_privilege(current_user, $1::regclass, 'UPDATE')
                  OR has_table_privilege(current_user, $1::regclass, 'DELETE') AS writes`,
        [`public.${table}`]
      )).rows[0];
      expect(access).toEqual({ reads: rule.apiReads, writes: rule.apiWrites });
    });

    it('can read but not modify system roles or their permissions', async () => {
      await setTenant(A.tenantId);
      const clerk = (await db.query(`SELECT id FROM role WHERE name = 'ap_clerk' AND tenant_id IS NULL`)).rows[0];
      expect(clerk).toBeDefined();
      expect((await db.query(`UPDATE role SET description = 'x' WHERE id = $1`, [clerk.id])).rowCount).toBe(0);
      expect((await db.query('DELETE FROM role_permission WHERE role_id = $1', [clerk.id])).rowCount).toBe(0);
      await expect(db.query(`INSERT INTO permission (module, action) VALUES ('x', 'y')`)).rejects.toThrow(/permission denied/);
    });
  });
});
