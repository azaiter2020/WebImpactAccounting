import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { TestData, call, integrationEnabled, journalAction, login, startApp, type TestTenant } from '../../test/fixtures.js';

describe.skipIf(!integrationEnabled)('PUT /journals/:id', () => {
  let app: FastifyInstance;
  let data: TestData;
  let T: TestTenant;
  let preparer: { id: string; token: string }; // general_accountant: create, edit, submit
  let reviewer: { id: string; token: string }; // chief_accountant: approve, reject, post
  let admin: { id: string; token: string };    // tenant_admin: every permission
  let outsider: { id: string; token: string }; // tenant_admin of another tenant
  let cash: string;
  let bank: string;
  let revenue: string;

  const user = async (label: string, tenant: TestTenant, role: string) => {
    const u = await data.user(label, { tenant, role });
    return { id: u.id, token: (await login(app, u.email)).accessToken };
  };

  beforeAll(async () => {
    app = await startApp();
    data = new TestData();
    T = await data.tenant('jedit');
    const other = await data.tenant('jedit-other');
    preparer = await user('je-preparer', T, 'general_accountant');
    reviewer = await user('je-reviewer', T, 'chief_accountant');
    admin = await user('je-admin', T, 'tenant_admin');
    outsider = await user('je-outsider', other, 'tenant_admin');

    const coa = (await data.owner.query(
      `INSERT INTO chart_of_accounts (legal_entity_id, name) VALUES ($1, 'Edit test') RETURNING id`,
      [T.entityId]
    )).rows[0].id;
    const account = async (code: string, type: string, normal: string) => (await data.owner.query(
      `INSERT INTO account (chart_of_accounts_id, code, name_en, name_ar, account_type, normal_balance, active_from)
       VALUES ($1, $2, $2, $2, $3, $4, '2026-01-01') RETURNING id`,
      [coa, code, type, normal]
    )).rows[0].id as string;
    cash = await account('1000', 'ASSET', 'DEBIT');
    bank = await account('1010', 'ASSET', 'DEBIT');
    revenue = await account('4000', 'REVENUE', 'CREDIT');
  });

  afterAll(async () => {
    await data?.cleanup();
    await app?.close();
  });

  type Line = [account: string, debit: number, credit: number];
  const draft = (lines: Line[], extra: Record<string, unknown> = {}) => ({
    accountingDate: '2026-12-07',
    transactionCurrency: 'USD',
    exchangeRate: 1,
    description: 'original',
    lines: lines.map(([accountId, debitFunc, creditFunc]) => ({
      accountId, debitFunc, creditFunc, currency: 'USD', exchangeRate: 1, description: 'line',
    })),
    ...extra,
  });

  /** A DRAFT journal created by the preparer: DR cash 100 / CR revenue 100. */
  const created = async () => {
    const res = await call(app, 'POST', `/entities/${T.entityId}/journals`, {
      token: preparer.token,
      body: { ...draft([[cash, 100, 0], [revenue, 0, 100]]), idempotencyKey: randomUUID() },
    });
    expect(res.status).toBe(201);
    return { id: res.body.id as string, number: res.body.journalNumber as string };
  };

  const version = async (id: string) =>
    (await data.owner.query('SELECT version FROM journal_header WHERE id = $1', [id])).rows[0].version as number;
  /** Edit with the journal's current version, unless one is given. */
  const edit = async (id: string, body: object, token = preparer.token, expectedVersion?: number) =>
    call(app, 'PUT', `/journals/${id}`, { token, body: { ...body, expectedVersion: expectedVersion ?? (await version(id)) } });

  const header = async (id: string) => (await data.owner.query(
    `SELECT journal_number, status, description, accounting_date::text, created_by, last_edited_by,
            last_edited_at IS NOT NULL AS edited
     FROM journal_header WHERE id = $1`,
    [id]
  )).rows[0];
  const lines = async (id: string) => (await data.owner.query(
    `SELECT line_number, account_id, debit_func::text AS debit, credit_func::text AS credit
     FROM journal_line WHERE journal_id = $1 ORDER BY line_number`,
    [id]
  )).rows;

  const step = (id: string, action: 'submit' | 'approve' | 'reject' | 'cancel' | 'post', token: string, body?: Record<string, unknown>) =>
    journalAction(app, data, id, action, token, body);

  it('replaces the header and all lines of a draft', async () => {
    const { id, number } = await created();
    const res = await edit(id, draft(
      [[cash, 60, 0], [bank, 40.5, 0], [revenue, 0, 100.5]],
      { description: 'corrected', accountingDate: '2026-12-15' }
    ));
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ id, journalNumber: number, status: 'DRAFT', accountingDate: '2026-12-15' });

    expect(await header(id)).toEqual({
      journal_number: number, status: 'DRAFT', description: 'corrected', accounting_date: '2026-12-15',
      created_by: preparer.id, last_edited_by: preparer.id, edited: true,
    });
    expect(await lines(id)).toEqual([
      { line_number: 1, account_id: cash, debit: '60.0000', credit: '0.0000' },
      { line_number: 2, account_id: bank, debit: '40.5000', credit: '0.0000' },
      { line_number: 3, account_id: revenue, debit: '0.0000', credit: '100.5000' },
    ]);
    const got = await call(app, 'GET', `/journals/${id}`, { token: preparer.token });
    expect(got.body).toMatchObject({ description: 'corrected', lastEditedBy: preparer.id });
    expect(got.body.lines).toHaveLength(3);
  });

  it.each([
    // Bodies are built inside the test: the accounts don't exist until beforeAll runs.
    ['an unbalanced journal', () => draft([[cash, 100, 0], [revenue, 0, 99.9999]]), 'Journal unbalanced: DR 100.0000 ≠ CR 99.9999'],
    ['an unknown account', () => draft([[randomUUID(), 100, 0], [revenue, 0, 100]]), 'not found'],
    ['a date with no period', () => draft([[cash, 100, 0], [revenue, 0, 100]], { accountingDate: '2027-03-01' }), 'No open period for accounting date'],
    ['a line with both sides', () => draft([[cash, 100, 100], [revenue, 0, 0]]), 'Line cannot have both debit and credit'],
  ])('rejects %s and leaves the journal as it was', async (_label, body, error) => {
    const { id } = await created();
    const res = await edit(id, body());
    expect(res.status).toBe(400);
    expect(res.body.error).toContain(error);
    expect(await header(id)).toMatchObject({ description: 'original', last_edited_by: null, edited: false });
    expect(await lines(id)).toEqual([
      { line_number: 1, account_id: cash, debit: '100.0000', credit: '0.0000' },
      { line_number: 2, account_id: revenue, debit: '0.0000', credit: '100.0000' },
    ]);
  });

  it('needs at least two lines', async () => {
    const { id } = await created();
    expect((await edit(id, draft([[cash, 0, 0]]))).status).toBe(400);
  });

  it('lets the preparer fix a rejected journal, which then goes through approval', async () => {
    const { id } = await created();
    expect((await step(id, 'submit', preparer.token)).status).toBe(200);
    expect((await step(id, 'reject', reviewer.token, { reason: 'use the bank account' })).status).toBe(200);

    const res = await edit(id, draft([[bank, 100, 0], [revenue, 0, 100]], { description: 'via bank' }));
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('REJECTED');

    expect((await step(id, 'submit', preparer.token)).status).toBe(200);
    expect((await step(id, 'approve', reviewer.token)).status).toBe(200);
    expect((await step(id, 'post', reviewer.token)).status).toBe(200);
    expect(await lines(id)).toEqual([
      { line_number: 1, account_id: bank, debit: '100.0000', credit: '0.0000' },
      { line_number: 2, account_id: revenue, debit: '0.0000', credit: '100.0000' },
    ]);
  });

  it.each(['SUBMITTED', 'APPROVED', 'POSTED', 'CANCELLED'])('refuses a %s journal', async (status) => {
    const id = await data.journal(T, preparer.id, status);
    const res = await edit(id, draft([[cash, 1, 0], [revenue, 0, 1]]));
    expect(res.status).toBe(400);
    expect(res.body.error).toBe(
      `Only DRAFT or REJECTED journals can be edited; this journal is ${status}${status === 'POSTED' ? '; reverse a posted journal instead' : ''}`
    );
    expect((await header(id)).status).toBe(status);
  });

  it('refuses a journal generated from another record', async () => {
    const id = await data.journal(T, preparer.id, 'DRAFT');
    await data.owner.query(`UPDATE journal_header SET source = 'REVERSAL' WHERE id = $1`, [id]);
    const res = await edit(id, draft([[cash, 1, 0], [revenue, 0, 1]]));
    expect(res.status).toBe(400);
    expect(res.body.error).toBe('Only manual journals can be edited; this is a REVERSAL journal');
  });

  describe('version check', () => {
    it('returns a version that every change raises', async () => {
      const { id } = await created();
      expect((await call(app, 'GET', `/journals/${id}`, { token: preparer.token })).body.version).toBe(1);

      const res = await edit(id, draft([[cash, 5, 0], [revenue, 0, 5]]), preparer.token, 1);
      expect(res.status).toBe(200);
      expect(res.body.version).toBe(2);
      await step(id, 'submit', preparer.token);
      expect(await version(id)).toBe(3);
      // Any update, by any path, counts.
      await data.owner.query(`UPDATE journal_header SET description = 'x' WHERE id = $1`, [id]);
      expect(await version(id)).toBe(4);
    });

    it('refuses an edit made from a stale copy and keeps the newer one', async () => {
      const { id } = await created();
      expect((await edit(id, draft([[cash, 5, 0], [revenue, 0, 5]], { description: 'first save' }), preparer.token, 1)).status).toBe(200);

      // A second user still holding version 1 saves.
      const res = await edit(id, draft([[cash, 9, 0], [revenue, 0, 9]], { description: 'second save' }), admin.token, 1);
      expect(res.status).toBe(409);
      expect(res.body).toEqual({
        error: 'The journal has changed since you loaded it (you have version 1, it is now at 2). Reload it and try again.',
        code: 'journal_changed', details: { expected: 1, current: 2 },
        currentVersion: 2,
      });
      expect(await header(id)).toMatchObject({ description: 'first save', last_edited_by: preparer.id });
      expect(await lines(id)).toEqual([
        { line_number: 1, account_id: cash, debit: '5.0000', credit: '0.0000' },
        { line_number: 2, account_id: revenue, debit: '0.0000', credit: '5.0000' },
      ]);
    });

    it('counts status changes: a copy loaded before a rejection is stale', async () => {
      const { id } = await created();
      const loaded = await version(id);
      await step(id, 'submit', preparer.token);
      await step(id, 'reject', reviewer.token, { reason: 'redo' });
      expect((await edit(id, draft([[cash, 5, 0], [revenue, 0, 5]]), preparer.token, loaded)).status).toBe(409);
      expect((await edit(id, draft([[cash, 5, 0], [revenue, 0, 5]]))).status).toBe(200);
    });

    it('lets exactly one of two simultaneous edits through', async () => {
      const { id } = await created();
      const results = await Promise.all([
        edit(id, draft([[cash, 1, 0], [revenue, 0, 1]], { description: 'A' }), preparer.token, 1),
        edit(id, draft([[cash, 2, 0], [revenue, 0, 2]], { description: 'B' }), admin.token, 1),
      ]);
      expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
      const winner = results.find((r) => r.status === 200)!;
      expect(await version(id)).toBe(2);
      expect(winner.body.version).toBe(2);
      expect((await lines(id)).length).toBe(2);
    });

    it('requires the expected version', async () => {
      const { id } = await created();
      const res = await call(app, 'PUT', `/journals/${id}`, { token: preparer.token, body: draft([[cash, 5, 0], [revenue, 0, 5]]) });
      expect(res.status).toBe(400);
      expect(await version(id)).toBe(1);
    });
  });

  describe('segregation of duties', () => {
    it('stops whoever last edited a journal from approving it', async () => {
      const { id } = await created();
      // tenant_admin holds every permission, so the 403 below comes from the edit.
      expect((await edit(id, draft([[cash, 70, 0], [revenue, 0, 70]]), admin.token)).status).toBe(200);
      expect((await step(id, 'submit', preparer.token)).status).toBe(200);

      const res = await step(id, 'approve', admin.token);
      expect(res.status).toBe(403);
      expect(res.body).toEqual({ error: 'Segregation of duties: you cannot approve a journal you edited', code: 'sod_edited_journal' });
      expect((await step(id, 'approve', reviewer.token)).status).toBe(200);
    });

    it('keeps refusing them after someone else edits it last, in the API and the database', async () => {
      const { id } = await created();
      await edit(id, draft([[cash, 70, 0], [revenue, 0, 70]]), admin.token);
      expect((await edit(id, draft([[cash, 71, 0], [revenue, 0, 71]]), preparer.token)).status).toBe(200);
      const read = await call(app, 'GET', `/journals/${id}`, { token: admin.token });
      expect(read.body).toMatchObject({ lastEditedBy: preparer.id, editedByIds: [admin.id, preparer.id] });
      expect((await step(id, 'submit', preparer.token)).status).toBe(200);

      expect((await step(id, 'approve', admin.token)).body.code).toBe('sod_edited_journal');
      await expect(data.owner.query(
        "UPDATE journal_header SET status = 'APPROVED', approved_by = $1 WHERE id = $2", [admin.id, id]
      )).rejects.toMatchObject({ code: 'SOD01' });
      expect((await step(id, 'approve', reviewer.token)).status).toBe(200);
    });

    it('enforces it in the database too', async () => {
      const { id } = await created();
      await edit(id, draft([[cash, 70, 0], [revenue, 0, 70]]), admin.token);
      await step(id, 'submit', preparer.token);
      await expect(data.owner.query(
        "UPDATE journal_header SET status = 'APPROVED', approved_by = $1 WHERE id = $2",
        [admin.id, id]
      )).rejects.toMatchObject({ code: 'SOD01' });
      expect((await header(id)).status).toBe('SUBMITTED');
    });
  });

  it('needs the update permission', async () => {
    const { id } = await created();
    expect((await edit(id, draft([[cash, 1, 0], [revenue, 0, 1]]), reviewer.token)).status).toBe(403);
    expect((await header(id)).description).toBe('original');
  });

  it("can't touch another tenant's journal", async () => {
    const { id } = await created();
    expect((await edit(id, draft([[cash, 1, 0], [revenue, 0, 1]]), outsider.token)).status).toBe(404);
    expect((await header(id)).description).toBe('original');
  });
});
