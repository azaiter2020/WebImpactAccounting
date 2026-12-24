import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { TestData, call, journalAction, integrationEnabled, login, startApp, type TestTenant } from '../../test/fixtures.js';

describe.skipIf(!integrationEnabled)('journal reject and cancel', () => {
  let app: FastifyInstance;
  let data: TestData;
  let T: TestTenant;
  let other: TestTenant;
  let preparer: { id: string; token: string };   // general_accountant: prepares, submits, cancels
  let reviewer: { id: string; token: string };   // chief_accountant: approves, rejects, posts
  let outsider: { id: string; token: string };   // tenant_admin of another tenant
  let admin: { id: string; token: string };      // tenant_admin: a second reviewer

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
    admin = await user('js-admin', T, 'tenant_admin');
  });

  afterAll(async () => {
    await data?.cleanup();
    await app?.close();
  });

  const journal = (status: string) => data.journal(T, preparer.id, status);
  // Both send the journal's current version (see journalAction).
  const reject = (id: string, token: string, body: Record<string, unknown> = { reason: 'wrong account' }) =>
    journalAction(app, data, id, 'reject', token, body);
  const cancel = (id: string, token: string, body: Record<string, unknown> = { reason: 'duplicate' }) =>
    journalAction(app, data, id, 'cancel', token, body);
  const row = async (id: string) => (await data.owner.query(
    `SELECT status, rejected_by, rejection_reason, cancelled_by, cancellation_reason, approved_by
     FROM journal_header WHERE id = $1`,
    [id]
  )).rows[0];

  it('shows a journal whose preparer has a seeded, non-RFC user id', async () => {
    // Like the seeded users' ids: version and variant nibbles 0, so z.uuid() refuses them.
    const hex = (n: number) => Array.from({ length: n }, () => Math.floor(Math.random() * 16).toString(16)).join('');
    const seeded = await data.user('js-seeded', { tenant: T, role: 'general_accountant', id: `${hex(8)}-${hex(4)}-0${hex(3)}-0${hex(3)}-${hex(12)}` });
    const id = await data.journal(T, seeded.id, 'DRAFT');
    await data.owner.query(`UPDATE journal_header SET status = 'SUBMITTED', submitted_by = $2, submitted_at = now() WHERE id = $1`, [id, seeded.id]);

    const got = await call(app, 'GET', `/journals/${id}`, { token: reviewer.token });
    expect(got.status).toBe(200);
    expect(got.body).toMatchObject({ createdBy: seeded.id, submittedBy: seeded.id });
  });

  describe('reject', () => {
    it('sends a submitted journal back; the preparer can resubmit and it can then be approved', async () => {
      const id = await journal('DRAFT');
      expect((await journalAction(app, data, id, 'submit', preparer.token)).status).toBe(200);

      const res = await reject(id, reviewer.token);
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({ id, status: 'REJECTED' });
      const got = await call(app, 'GET', `/journals/${id}`, { token: reviewer.token });
      expect(got.body).toMatchObject({ status: 'REJECTED', rejectedBy: reviewer.id, rejectionReason: 'wrong account' });
      expect(got.body.rejectedAt).toEqual(expect.any(String));

      expect((await journalAction(app, data, id, 'submit', preparer.token)).status).toBe(200);
      expect(await row(id)).toMatchObject({ status: 'SUBMITTED', rejected_by: null, rejection_reason: null });
      expect((await journalAction(app, data, id, 'approve', reviewer.token)).status).toBe(200);
    });

    it('withdraws an approval that has not been posted', async () => {
      const id = await journal('DRAFT');
      await journalAction(app, data, id, 'submit', preparer.token);
      expect((await journalAction(app, data, id, 'approve', reviewer.token)).status).toBe(200);

      expect((await reject(id, reviewer.token)).status).toBe(200);
      expect(await row(id)).toMatchObject({ status: 'REJECTED', approved_by: null });
      const post = await journalAction(app, data, id, 'post', reviewer.token);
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
      expect((await journalAction(app, data, id, 'cancel', preparer.token)).status).toBe(200);
      expect(await row(id)).toMatchObject({ status: 'CANCELLED', cancellation_reason: null });
    });

    it('is final: a cancelled journal cannot be submitted', async () => {
      const id = await journal('DRAFT');
      await cancel(id, preparer.token);
      expect((await journalAction(app, data, id, 'submit', preparer.token)).status).toBe(400);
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

  describe('version check', () => {
    const version = async (id: string) =>
      (await data.owner.query('SELECT version FROM journal_header WHERE id = $1', [id])).rows[0].version as number;
    /** Change the journal behind the client's back (any update raises the version). */
    const touch = (id: string) => data.owner.query(`UPDATE journal_header SET description = 'changed' WHERE id = $1`, [id]);
    const send = (id: string, action: string, token: string, expectedVersion: unknown, extra: object = {}) =>
      call(app, 'POST', `/journals/${id}/${action}`, { token, body: { expectedVersion, reason: 'r', ...extra } });

    const who = () => ({ submit: preparer, approve: reviewer, reject: reviewer, cancel: preparer, post: reviewer });
    it.each([
      ['submit', 'DRAFT'],
      ['approve', 'SUBMITTED'],
      ['reject', 'SUBMITTED'],
      ['cancel', 'DRAFT'],
      ['post', 'APPROVED'],
    ] as const)('%s refuses a stale copy with 409 and changes nothing', async (action, status) => {
      const id = await journal(status);
      await touch(id); // now at version 2
      const res = await send(id, action, who()[action].token, 1);
      expect(res.status).toBe(409);
      expect(res.body).toEqual({
        error: 'The journal has changed since you loaded it (you have version 1, it is now at 2). Reload it and try again.',
        code: 'journal_changed', details: { expected: 1, current: 2 },
        currentVersion: 2,
      });
      expect((await row(id)).status).toBe(status);
      expect(await version(id)).toBe(2);
    });

    it.each(['submit', 'approve', 'reject', 'cancel', 'post'] as const)('%s requires expectedVersion', async (action) => {
      const id = await journal('DRAFT');
      const res = await call(app, 'POST', `/journals/${id}/${action}`, { token: who()[action].token, body: { reason: 'r' } });
      expect(res.status).toBe(400);
      expect(await version(id)).toBe(1);
    });

    it('returns the new version, so a client can chain actions', async () => {
      const id = await journal('DRAFT');
      const submitted = await send(id, 'submit', preparer.token, 1);
      expect(submitted.body).toMatchObject({ status: 'SUBMITTED', version: 2 });
      const approved = await send(id, 'approve', reviewer.token, submitted.body.version);
      expect(approved.body).toMatchObject({ status: 'APPROVED', version: 3 });
      const posted = await send(id, 'post', reviewer.token, approved.body.version);
      expect(posted.status).toBe(200);
      expect(posted.body).toMatchObject({ status: 'POSTED', version: 4 });
      // The journal names everyone on it (here by email: they have no profile name), for the printed voucher.
      const got = await call(app, 'GET', `/journals/${id}`, { token: preparer.token });
      expect(got.body).toMatchObject({ submittedBy: preparer.id, approvedBy: reviewer.id, postedBy: reviewer.id });
      expect(Object.keys(got.body.people).sort()).toEqual([got.body.createdBy, preparer.id, reviewer.id].filter((u, i, all) => all.indexOf(u) === i).sort());
      expect(got.body.people[reviewer.id]).toMatch(/js-reviewer.*@/);
    });

    it('stops a reviewer approving figures they have not seen', async () => {
      const id = await journal('DRAFT');
      await journalAction(app, data, id, 'submit', preparer.token);
      const seenByReviewer = await version(id);

      // Meanwhile it is sent back, changed and resubmitted.
      await journalAction(app, data, id, 'reject', admin.token, { reason: 'fix it' });
      await touch(id);
      await journalAction(app, data, id, 'submit', preparer.token);

      const res = await send(id, 'approve', reviewer.token, seenByReviewer);
      expect(res.status).toBe(409);
      expect((await row(id)).status).toBe('SUBMITTED');
      expect((await send(id, 'approve', reviewer.token, await version(id))).status).toBe(200);
    });

    it('reports a wrong status before a stale version', async () => {
      const id = await journal('POSTED');
      await touch(id);
      const res = await send(id, 'cancel', preparer.token, 1);
      expect(res.status).toBe(400);
      expect(res.body.error).toContain('this journal is POSTED');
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
