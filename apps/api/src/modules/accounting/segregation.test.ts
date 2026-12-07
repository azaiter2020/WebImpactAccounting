import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { TestData, call, integrationEnabled, login, startApp, type TestTenant } from '../../test/fixtures.js';

// tenant_admin holds every permission, so each 403 below comes from the
// segregation-of-duties rule, not from a missing permission.
describe.skipIf(!integrationEnabled)('segregation of duties', () => {
  let app: FastifyInstance;
  let data: TestData;
  let T: TestTenant;
  let alice: { id: string; token: string };
  let bob: { id: string; token: string };

  const admin = async (label: string) => {
    const user = await data.user(label, { tenant: T, role: 'tenant_admin' });
    return { id: user.id, token: (await login(app, user.email)).accessToken };
  };

  beforeAll(async () => {
    app = await startApp();
    data = new TestData();
    T = await data.tenant('sod');
    alice = await admin('sod-alice');
    bob = await admin('sod-bob');
  });

  afterAll(async () => {
    await data?.cleanup();
    await app?.close();
  });

  describe('journals', () => {
    it('stops the creator from approving', async () => {
      const id = await data.journal(T, alice.id, 'DRAFT');
      expect((await call(app, 'POST', `/journals/${id}/submit`, { token: alice.token })).status).toBe(200);

      const res = await call(app, 'POST', `/journals/${id}/approve`, { token: alice.token });
      expect(res.status).toBe(403);
      expect(res.body.error).toMatch(/segregation of duties/i);
      expect(await data.journalStatus(id)).toBe('SUBMITTED');
    });

    it('stops the submitter from approving a journal someone else created', async () => {
      const id = await data.journal(T, alice.id, 'DRAFT');
      expect((await call(app, 'POST', `/journals/${id}/submit`, { token: bob.token })).status).toBe(200);
      expect((await call(app, 'POST', `/journals/${id}/approve`, { token: bob.token })).status).toBe(403);
      expect(await data.journalStatus(id)).toBe('SUBMITTED');
    });

    it('lets a different user approve, and the creator then post', async () => {
      const id = await data.journal(T, alice.id, 'DRAFT');
      expect((await call(app, 'POST', `/journals/${id}/submit`, { token: alice.token })).status).toBe(200);
      expect((await call(app, 'POST', `/journals/${id}/approve`, { token: bob.token })).status).toBe(200);
      expect((await call(app, 'POST', `/journals/${id}/post`, { token: alice.token })).status).toBe(200);
      expect(await data.journalStatus(id)).toBe('POSTED');
    });

    it.each([
      ['the creator', (j: { created_by: string }) => j.created_by],
      ['nobody', () => null],
    ])('rejects approval by %s in the database too', async (_label, approver) => {
      const id = await data.journal(T, alice.id, 'SUBMITTED');
      const { rows: [journal] } = await data.owner.query('SELECT created_by FROM journal_header WHERE id = $1', [id]);
      await expect(data.owner.query(
        "UPDATE journal_header SET status = 'APPROVED', approved_by = $1 WHERE id = $2",
        [approver(journal), id]
      )).rejects.toMatchObject({ code: 'SOD01' });
      expect(await data.journalStatus(id)).toBe('SUBMITTED');
    });
  });

  describe('invoices', () => {
    let customerId: string;
    let supplierId: string;

    beforeAll(async () => {
      customerId = (await data.owner.query(
        `INSERT INTO customer (tenant_id, legal_entity_id, code, name) VALUES ($1, $2, 'SOD-C', 'SoD Customer') RETURNING id`,
        [T.tenantId, T.entityId]
      )).rows[0].id;
      supplierId = (await data.owner.query(
        `INSERT INTO supplier (tenant_id, legal_entity_id, code, name) VALUES ($1, $2, 'SOD-S', 'SoD Supplier') RETURNING id`,
        [T.tenantId, T.entityId]
      )).rows[0].id;
    });

    const invoice = async (kind: 'ar' | 'ap', createdBy: string) => {
      const party = kind === 'ar' ? ['customer_id', customerId] : ['supplier_id', supplierId];
      const number = `SOD-${kind}-${Math.random().toString(36).slice(2, 10)}`;
      return (await data.owner.query(
        `INSERT INTO ${kind}_invoice (tenant_id, legal_entity_id, ${party[0]}, invoice_number, invoice_date, due_date,
           currency, total_amount, idempotency_key, created_by)
         VALUES ($1, $2, $3, $4, '2026-12-07', '2027-01-06', 'USD', 100, $4, $5) RETURNING id`,
        [T.tenantId, T.entityId, party[1], number, createdBy]
      )).rows[0].id as string;
    };
    const status = async (kind: string, id: string) =>
      (await data.owner.query(`SELECT status FROM ${kind}_invoice WHERE id = $1`, [id])).rows[0].status;

    it.each(['ar', 'ap'] as const)('stops the creator from approving a %s invoice', async (kind) => {
      const id = await invoice(kind, alice.id);
      const before = await status(kind, id);
      const res = await call(app, 'POST', `/entities/${T.entityId}/${kind}-invoices/${id}/post`, { token: alice.token });
      expect(res.status).toBe(403);
      expect(res.body.error).toMatch(/segregation of duties/i);
      expect(await status(kind, id)).toBe(before);
      const journals = await data.owner.query('SELECT 1 FROM journal_header WHERE idempotency_key = $1', [`${kind}-invoice-post:${id}`]);
      expect(journals.rows).toEqual([]);
    });

    it.each(['ar', 'ap'] as const)('rejects a creator posting a %s invoice in the database too', async (kind) => {
      const id = await invoice(kind, alice.id);
      const client = await data.owner.connect();
      try {
        await client.query('BEGIN');
        await client.query("SELECT set_config('app.current_user_id', $1, true)", [alice.id]);
        await expect(client.query(`UPDATE ${kind}_invoice SET status = 'POSTED' WHERE id = $1`, [id]))
          .rejects.toMatchObject({ code: 'SOD01' });
      } finally {
        await client.query('ROLLBACK');
        client.release();
      }
    });

    it.each(['ar', 'ap'] as const)('allows another user to post a %s invoice in the database', async (kind) => {
      const id = await invoice(kind, alice.id);
      const client = await data.owner.connect();
      try {
        await client.query('BEGIN');
        await client.query("SELECT set_config('app.current_user_id', $1, true)", [bob.id]);
        await client.query(`UPDATE ${kind}_invoice SET status = 'POSTED' WHERE id = $1`, [id]);
      } finally {
        await client.query('ROLLBACK');
        client.release();
      }
    });
  });
});
