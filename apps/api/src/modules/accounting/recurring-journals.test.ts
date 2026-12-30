import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { TestData, call, integrationEnabled, journalAction, login, startApp, type TestTenant } from '../../test/fixtures.js';
import { firstOccurrence, nextOccurrence, occurrenceKey, onDay, runDueRecurringJournals, upcoming } from './recurring-journals.js';

describe('recurring journal dates', () => {
  it('falls on the day, or the last day of a shorter month', () => {
    expect(onDay(2027, 1, 31)).toBe('2027-02-28');
    expect(onDay(2028, 1, 31)).toBe('2028-02-29');
    expect(onDay(2026, 12, 15)).toBe('2027-01-15');
  });

  it('starts on the first date on or after the start', () => {
    expect(firstOccurrence('2026-12-01', 31)).toBe('2026-12-31');
    expect(firstOccurrence('2026-12-20', 15)).toBe('2027-01-15');
    expect(firstOccurrence('2026-12-15', 15)).toBe('2026-12-15');
  });

  it('moves on a month, a quarter or a year, keeping the day', () => {
    expect(nextOccurrence('2027-01-31', 'MONTHLY', 31)).toBe('2027-02-28');
    expect(nextOccurrence('2027-02-28', 'MONTHLY', 31)).toBe('2027-03-31');
    expect(nextOccurrence('2026-11-30', 'QUARTERLY', 30)).toBe('2027-02-28');
    expect(nextOccurrence('2026-12-31', 'YEARLY', 31)).toBe('2027-12-31');
    expect(upcoming('2026-12-31', 'MONTHLY', 31, '2027-02-28', 5)).toEqual(['2026-12-31', '2027-01-31', '2027-02-28']);
  });

  it('gives each template and date one idempotency key', () => {
    const key = occurrenceKey('a', '2026-12-31');
    expect(key).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(occurrenceKey('a', '2026-12-31')).toBe(key);
    expect(occurrenceKey('a', '2027-01-31')).not.toBe(key);
  });
});

describe.skipIf(!integrationEnabled)('recurring journals', () => {
  let app: FastifyInstance;
  let data: TestData;
  let T: TestTenant;
  let preparer: { id: string; token: string };
  let reviewer: { id: string; token: string };
  let admin: { id: string; token: string };
  let cash: string;
  let rent: string;
  let rentId: string;

  const user = async (label: string, role: string) => {
    const u = await data.user(label, { tenant: T, role });
    return { id: u.id, token: (await login(app, u.email)).accessToken };
  };
  const path = (rest = '') => `/entities/${T.entityId}/recurring-journals${rest}`;
  const template = (debit = 250, credit = 250) => ({
    transactionCurrency: 'USD', exchangeRate: 1, description: 'Monthly rent',
    lines: [
      { accountId: rent, debitFunc: debit, currency: 'USD', exchangeRate: 1, description: 'Rent' },
      { accountId: cash, creditFunc: credit, currency: 'USD', exchangeRate: 1, description: 'Paid' },
    ],
  });
  const read = async (id: string) => (await call(app, 'GET', path(`/${id}`), { token: preparer.token })).body;
  const due = (today: string) => runDueRecurringJournals(app, { today, tenantId: T.tenantId });

  beforeAll(async () => {
    app = await startApp();
    data = new TestData();
    T = await data.tenant('recurring');
    preparer = await user('rj-preparer', 'general_accountant');
    reviewer = await user('rj-reviewer', 'chief_accountant');
    admin = await user('rj-admin', 'tenant_admin');
    const coa = (await data.owner.query(
      `INSERT INTO chart_of_accounts (legal_entity_id, name) VALUES ($1, 'Recurring test') RETURNING id`, [T.entityId]
    )).rows[0].id;
    const account = async (code: string, type: string, normal: string) => (await data.owner.query(
      `INSERT INTO account (chart_of_accounts_id, code, name_en, name_ar, account_type, normal_balance, active_from)
       VALUES ($1, $2, $2, $2, $3, $4, '2026-01-01') RETURNING id`,
      [coa, code, type, normal]
    )).rows[0].id as string;
    cash = await account('1000', 'ASSET', 'DEBIT');
    rent = await account('6100', 'EXPENSE', 'DEBIT');
  });

  afterAll(async () => {
    await data?.cleanup();
    await app?.close();
  });

  it('saves a template whose lines pass the journal checks; readers may only read', async () => {
    const unbalanced = await call(app, 'POST', path(), {
      token: preparer.token,
      body: { code: 'RENT', name: 'Office rent', frequency: 'MONTHLY', dayOfMonth: 31, startDate: '2026-12-01', template: template(250, 200) },
    });
    expect(unbalanced.status).toBe(400);
    expect(unbalanced.body.code).toBe('journal_unbalanced');

    const created = await call(app, 'POST', path(), {
      token: preparer.token,
      body: { code: 'RENT', name: 'Office rent', frequency: 'MONTHLY', dayOfMonth: 31, startDate: '2026-12-01', template: template() },
    });
    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({
      code: 'RENT', status: 'ACTIVE', nextDate: '2026-12-31', amount: '250.0000', owner: { id: preparer.id },
      upcoming: ['2026-12-31', '2027-01-31', '2027-02-28'], occurrences: [],
    });
    rentId = created.body.id;

    const again = await call(app, 'POST', path(), {
      token: preparer.token,
      body: { code: 'rent', name: 'Again', frequency: 'MONTHLY', dayOfMonth: 1, startDate: '2026-12-01', template: template() },
    });
    expect(again.status).toBe(409);
    expect(again.body.code).toBe('recurring_code_taken');

    // The chief accountant approves journals: may read templates, not make them.
    expect((await call(app, 'GET', path(), { token: reviewer.token })).body.recurringJournals.map((r: { code: string }) => r.code)).toEqual(['RENT']);
    expect((await call(app, 'POST', path(), {
      token: reviewer.token,
      body: { code: 'X', name: 'X', frequency: 'MONTHLY', dayOfMonth: 1, startDate: '2026-12-01', template: template() },
    })).status).toBe(403);
  });

  it('makes a draft journal on its date, prepared by its owner, once', async () => {
    expect((await due('2026-12-30')).filter((r) => r.recurringJournalId === rentId)).toEqual([]);
    const made = await due('2026-12-31');
    expect(made.find((r) => r.recurringJournalId === rentId)).toMatchObject({ made: 1 });
    expect(await due('2026-12-31')).toEqual([]);

    const t = await read(rentId);
    expect(t).toMatchObject({ nextDate: '2027-01-31', status: 'ACTIVE' });
    expect(t.occurrences).toHaveLength(1);
    expect(t.occurrences[0]).toMatchObject({ date: '2026-12-31', outcome: 'CREATED', journal: { status: 'DRAFT' }, madeBy: { id: preparer.id } });

    const journal = (await data.owner.query(
      `SELECT j.status, j.source, j.created_by, j.accounting_date::text AS day, j.document_reference, j.description,
              (SELECT sum(debit_func)::text FROM journal_line l WHERE l.journal_id = j.id) AS debit
       FROM journal_header j WHERE j.id = $1`, [t.occurrences[0].journal.id]
    )).rows[0];
    expect(journal).toMatchObject({
      status: 'DRAFT', source: 'MANUAL', created_by: preparer.id, day: '2026-12-31', description: 'Monthly rent', debit: '250.0000',
      document_reference: { type: 'RECURRING_JOURNAL', recurringJournalId: rentId, code: 'RENT', occurrence: '2026-12-31' },
    });

    // It goes through approval like any journal: someone else approves and posts it.
    const id = t.occurrences[0].journal.id;
    expect((await call(app, 'GET', `/journals/${id}`, { token: reviewer.token })).body.recurringJournal)
      .toEqual({ id: rentId, code: 'RENT', occurrence: '2026-12-31' });
    expect((await journalAction(app, data, id, 'submit', preparer.token)).status).toBe(200);
    expect((await journalAction(app, data, id, 'approve', reviewer.token)).status).toBe(200);
    expect((await journalAction(app, data, id, 'post', reviewer.token)).status).toBe(200);
  });

  it('pauses when a journal cannot be made, tells its owner, and resumes', async () => {
    // No period for January 2027 in this company.
    const result = await due('2027-01-31');
    expect(result.find((r) => r.recurringJournalId === rentId)).toMatchObject({ made: 0, paused: 'period_missing' });
    const t = await read(rentId);
    expect(t).toMatchObject({ status: 'PAUSED', nextDate: '2027-01-31', lastError: { code: 'period_missing' } });
    expect(t.occurrences[0]).toMatchObject({ date: '2027-01-31', outcome: 'FAILED', journal: null, error: { code: 'period_missing' } });
    const told = await data.owner.query(
      `SELECT user_id, data FROM notification WHERE dedupe_key = $1`, [`recurring-journal-paused:${rentId}`]
    );
    expect(told.rows.map((r: { user_id: string }) => r.user_id)).toEqual([preparer.id]);
    // The template's own code stays beside the refusal's, for the reader's screen to word it.
    expect(told.rows[0].data).toMatchObject({ code: expect.not.stringMatching(/^period_missing$/), date: '2027-01-31', errorCode: 'period_missing', error: expect.any(String) });
    expect(await due('2027-01-31')).toEqual([]);

    const calendar = (await data.owner.query(
      `INSERT INTO fiscal_calendar (legal_entity_id, name, year, start_date, end_date) VALUES ($1, 'FY2027', 2027, '2027-01-01', '2027-12-31') RETURNING id`,
      [T.entityId]
    )).rows[0].id;
    await data.owner.query(
      `INSERT INTO period (fiscal_calendar_id, period_number, start_date, end_date, state) VALUES ($1, 1, '2027-01-01', '2027-01-31', 'OPEN')`, [calendar]
    );
    const resumed = await call(app, 'POST', path(`/${rentId}/resume`), { token: admin.token, body: { expectedVersion: t.version } });
    expect(resumed.status).toBe(200);
    // Whoever resumes it prepares its journals from now on.
    expect(resumed.body).toMatchObject({ status: 'ACTIVE', lastError: null, owner: { id: admin.id } });
    expect((await data.owner.query(`SELECT 1 FROM notification WHERE dedupe_key = $1`, [`recurring-journal-paused:${rentId}`])).rows).toHaveLength(0);

    // Made now, before the worker gets to it, by whoever asks.
    const now = await call(app, 'POST', path(`/${rentId}/run`), { token: preparer.token, body: { expectedVersion: resumed.body.version } });
    expect(now.status).toBe(200);
    expect(now.body).toMatchObject({ nextDate: '2027-02-28' });
    expect(now.body.occurrences[0]).toMatchObject({ date: '2027-01-31', outcome: 'CREATED', madeBy: { id: preparer.id } });
    // February has no period: asking now says why and leaves the template running.
    const refused = await call(app, 'POST', path(`/${rentId}/run`), { token: preparer.token, body: { expectedVersion: now.body.version } });
    expect(refused.status).toBe(400);
    expect(refused.body.code).toBe('period_missing');
    expect((await read(rentId)).status).toBe('ACTIVE');
  });

  it('changes with the version loaded, and ends after its last date', async () => {
    const created = await call(app, 'POST', path(), {
      token: preparer.token,
      body: { code: 'INS', name: 'Insurance', frequency: 'QUARTERLY', dayOfMonth: 15, startDate: '2026-12-01', endDate: '2026-12-31', template: template(90, 90) },
    });
    expect(created.status).toBe(201);
    const id = created.body.id;
    expect(created.body.upcoming).toEqual(['2026-12-15']);

    const stale = await call(app, 'PATCH', path(`/${id}`), { token: preparer.token, body: { expectedVersion: 99, name: 'X' } });
    expect(stale.status).toBe(409);
    const renamed = await call(app, 'PATCH', path(`/${id}`), { token: preparer.token, body: { expectedVersion: created.body.version, name: 'Insurance premium' } });
    expect(renamed.status).toBe(200);
    expect(renamed.body.name).toBe('Insurance premium');
    const noDates = await call(app, 'PATCH', path(`/${id}`), { token: preparer.token, body: { expectedVersion: renamed.body.version, endDate: '2026-12-10' } });
    expect(noDates.status).toBe(400);
    expect(noDates.body.code).toBe('recurring_no_dates');

    await due('2026-12-31');
    const ended = await read(id);
    expect(ended).toMatchObject({ status: 'ENDED', nextDate: null, upcoming: [] });
    expect(ended.occurrences).toHaveLength(1);
    expect((await call(app, 'PATCH', path(`/${id}`), { token: preparer.token, body: { expectedVersion: ended.version, name: 'Y' } })).body.code)
      .toBe('recurring_ended');
  });

  it('pauses a template whose owner may no longer prepare journals', async () => {
    const leaver = await user('rj-leaver', 'general_accountant');
    const created = await call(app, 'POST', path(), {
      token: leaver.token,
      body: { code: 'FEE', name: 'Bank fee', frequency: 'MONTHLY', dayOfMonth: 31, startDate: '2026-12-01', template: template(5, 5) },
    });
    expect(created.status).toBe(201);
    await data.owner.query('DELETE FROM role_assignment WHERE user_id = $1', [leaver.id]);
    const result = await due('2026-12-31');
    expect(result.find((r) => r.recurringJournalId === created.body.id)).toMatchObject({ made: 0, paused: 'recurring_owner_cannot_prepare' });
    expect(await read(created.body.id)).toMatchObject({ status: 'PAUSED', occurrences: [] });

    const paused = await call(app, 'POST', path(`/${created.body.id}/pause`), { token: preparer.token, body: { expectedVersion: 1 } });
    expect(paused.status).toBe(409);
  });

  it('keeps the log of a run that made a journal fixed in the database', async () => {
    const made = (await data.owner.query('SELECT id FROM recurring_journal_occurrence WHERE tenant_id = $1 AND journal_id IS NOT NULL LIMIT 1', [T.tenantId])).rows[0];
    expect(made).toBeDefined();
    await expect(data.owner.query("UPDATE recurring_journal_occurrence SET outcome = 'FAILED' WHERE id = $1", [made.id]))
      .rejects.toThrow(/^Recurring journal occurrence .+ is posted: it cannot be changed$/);
  });
});
