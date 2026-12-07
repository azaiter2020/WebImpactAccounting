import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { TestData, call, integrationEnabled, login, startApp, type TestTenant } from '../../test/fixtures.js';

describe.skipIf(!integrationEnabled)('journal reject and cancel', () => {
  let app: FastifyInstance;
  let data: TestData;
  let T: TestTenant;
  let other: TestTenant;
  let preparer: { id: string; token: string };   // general_accountant: prepares, submits, cancels
  let reviewer: { id: string; token: string };   // chief_accountant: approves, rejects, posts
  let outsider: { id: string; token: string };   // tenant_admin of another tenant

  const user = async (label: string, tenant: TestTenant, role: string) => {
    const u = await data.user(label, { tenant, role });
    return { id: u.id, token: (await login(app, u.email)).accessToken };
  };

  beforeAll(async () => {
    app = await startApp();
    data = new TestData();
    T = await data.tenant('jstatus');
    other = await data.tenant('jstatus-other');
    preparer = await user('js-preparer', T, 'general_accountant');
    reviewer = await user('js-reviewer', T, 'chief_accountant');
    outsider = await user('js-outsider', other, 'tenant_admin');
  });

  afterAll(async () => {
    await data?.cleanup();
    await app?.close();
  });

  const journal = (status: string) => data.journal(T, preparer.id, status);
  const reject = (id: string, token: string, body: unknown = { reason: 'wrong account' }) =>
    call(app, 'POST', `/journals/${id}/reject`, { token, body });
  const cancel = (id: string, token: string, body: unknown = { reason: 'duplicate' }) =>
    call(app, 'POST', `/journals/${id}/cancel`, { token, body });
  const row = async (id: string) => (await data.owner.query(
    `SELECT status, rejected_by, rejection_reason, cancelled_by, cancellation_reason, approved_by
     FROM journal_header WHERE id = $1`,
    [id]
  )).rows[0];

  describe('reject', () => {
    it('sends a submitted journal back; the preparer can resubmit and it can then be approved', async () => {
      const id = await journal('DRAFT');
      expect((await call(app, 'POST', `/journals/${id}/submit`, { token: preparer.token })).status).toBe(200);

      const res = await reject(id, reviewer.token);
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({ id, status: 'REJECTED' });
      const got = await call(app, 'GET', `/journals/${id}`, { token: reviewer.token });
      expect(got.body).toMatchObject({ status: 'REJECTED', rejectedBy: reviewer.id, rejectionReason: 'wrong account' });
      expect(got.body.rejectedAt).toEqual(expect.any(String));

      expect((await call(app, 'POST', `/journals/${id}/submit`, { token: preparer.token })).status).toBe(200);
      expect(await row(id)).toMatchObject({ status: 'SUBMITTED', rejected_by: null, rejection_reason: null });
      expect((await call(app, 'POST', `/journals/${id}/approve`, { token: reviewer.token })).status).toBe(200);
    });

    it('withdraws an approval that has not been posted', async () => {
      const id = await journal('DRAFT');
      await call(app, 'POST', `/journals/${id}/submit`, { token: preparer.token });
      expect((await call(app, 'POST', `/journals/${id}/approve`, { token: reviewer.token })).status).toBe(200);

      expect((await reject(id, reviewer.token)).status).toBe(200);
      expect(await row(id)).toMatchObject({ status: 'REJECTED', approved_by: null });
      const post = await call(app, 'POST', `/journals/${id}/post`, { token: reviewer.token });
      expect(post.status).toBe(400);
    });

    it('needs a reason', async () => {
      const id = await journal('SUBMITTED');
      expect((await reject(id, reviewer.token, {})).status).toBe(400);
      expect((await reject(id, reviewer.token, { reason: '   ' })).status).toBe(400);
      expect((await row(id)).status).toBe('SUBMITTED');
    });

    it.each([
      ['DRAFT', 'Only SUBMITTED or APPROVED journals can be rejected; this journal is DRAFT'],
      ['POSTED', 'Only SUBMITTED or APPROVED journals can be rejected; this journal is POSTED; reverse a posted journal instead'],
      ['CANCELLED', 'Only SUBMITTED or APPROVED journals can be rejected; this journal is CANCELLED'],
    ])('refuses a %s journal', async (status, error) => {
      const id = await journal(status);
      const res = await reject(id, reviewer.token);
      expect(res.status).toBe(400);
      expect(res.body.error).toBe(error);
      expect((await row(id)).status).toBe(status);
    });

    it('needs the approve permission', async () => {
      const id = await journal('SUBMITTED');
      expect((await reject(id, preparer.token)).status).toBe(403);
      expect((await row(id)).status).toBe('SUBMITTED');
    });

    it("can't touch another tenant's journal", async () => {
      const id = await journal('SUBMITTED');
      expect((await reject(id, outsider.token)).status).toBe(404);
      expect((await row(id)).status).toBe('SUBMITTED');
    });
  });

  describe('cancel', () => {
    it.each(['DRAFT', 'SUBMITTED', 'REJECTED'])('cancels a %s journal and records who and why', async (status) => {
      const id = await journal(status);
      const res = await cancel(id, preparer.token);
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({ id, status: 'CANCELLED' });
      expect(await row(id)).toMatchObject({ status: 'CANCELLED', cancelled_by: preparer.id, cancellation_reason: 'duplicate' });
      const got = await call(app, 'GET', `/journals/${id}`, { token: preparer.token });
      expect(got.body).toMatchObject({ cancelledBy: preparer.id, cancellationReason: 'duplicate' });
    });

    it('does not need a reason', async () => {
      const id = await journal('DRAFT');
      expect((await call(app, 'POST', `/journals/${id}/cancel`, { token: preparer.token })).status).toBe(200);
      expect(await row(id)).toMatchObject({ status: 'CANCELLED', cancellation_reason: null });
    });

    it('is final: a cancelled journal cannot be submitted', async () => {
      const id = await journal('DRAFT');
      await cancel(id, preparer.token);
      expect((await call(app, 'POST', `/journals/${id}/submit`, { token: preparer.token })).status).toBe(400);
      expect((await cancel(id, preparer.token)).status).toBe(400);
    });

    it.each([
      ['APPROVED', 'Only DRAFT, SUBMITTED or REJECTED journals can be cancelled; this journal is APPROVED'],
      ['POSTED', 'Only DRAFT, SUBMITTED or REJECTED journals can be cancelled; this journal is POSTED; reverse a posted journal instead'],
    ])('refuses a %s journal', async (status, error) => {
      const id = await journal(status);
      const res = await cancel(id, preparer.token);
      expect(res.status).toBe(400);
      expect(res.body.error).toBe(error);
      expect((await row(id)).status).toBe(status);
    });

    it('needs the delete permission', async () => {
      const id = await journal('DRAFT');
      expect((await cancel(id, reviewer.token)).status).toBe(403);
      expect((await row(id)).status).toBe('DRAFT');
    });

    it("can't touch another tenant's journal", async () => {
      const id = await journal('DRAFT');
      expect((await cancel(id, outsider.token)).status).toBe(404);
      expect((await row(id)).status).toBe('DRAFT');
    });
  });

  describe('status transitions in the database', () => {
    it.each([
      ['POSTED', 'DRAFT'],
      ['POSTED', 'CANCELLED'],
      ['CANCELLED', 'SUBMITTED'],
      ['REVERSED', 'POSTED'],
      ['DRAFT', 'POSTED'],
    ])('rejects %s -> %s', async (from, to) => {
      const id = await journal(from);
      await expect(data.owner.query('UPDATE journal_header SET status = $1 WHERE id = $2', [to, id]))
        .rejects.toMatchObject({ code: 'JST01', message: `A journal cannot go from ${from} to ${to}` });
      expect((await row(id)).status).toBe(from);
    });

    it('allows the lifecycle steps', async () => {
      const id = await journal('DRAFT');
      for (const to of ['SUBMITTED', 'REJECTED', 'SUBMITTED', 'CANCELLED']) {
        await data.owner.query('UPDATE journal_header SET status = $1 WHERE id = $2', [to, id]);
      }
      expect((await row(id)).status).toBe('CANCELLED');
    });
  });
});
