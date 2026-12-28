import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { TestData, call, integrationEnabled, journalAction, login, startApp, type TestTenant } from '../../test/fixtures.js';
import { derivedKey, journalsFromCsv, readAmount, readDate, sampleCsv } from './journal-import.js';

const HEAD = 'journal,date,description,account,debit,credit,line_description,currency,rate';

describe('reading journals from CSV', () => {
  it('reads amounts and dates as spreadsheets write them', () => {
    expect(readAmount('1,234.50')).toBe('1234.50');
    expect(readAmount(' ')).toBe('0');
    expect(readAmount('-5')).toBeNull();
    expect(readAmount('12a')).toBeNull();
    expect(readDate('2026-12-01')).toBe('2026-12-01');
    expect(readDate('1/12/2026')).toBe('2026-12-01');
    expect(readDate('31/02/2026')).toBeNull();
    expect(readDate('12-01-2026')).toBeNull();
  });

  it('groups rows into journals by the journal column', () => {
    const { journals, problems } = journalsFromCsv([
      HEAD,
      'A,2026-12-01,Opening,1000,"1,000.00",,Cash,,',
      'B,2026-12-02,Rent,6100,250,,,,',
      'A,2026-12-01,,3000,,1000,Capital,,',
      'B,2026-12-02,,1000,,250,,,',
    ].join('\n'));
    expect(problems).toEqual([]);
    expect(journals.map((j) => [j.reference, j.date, j.description, j.lines.length])).toEqual([['A', '2026-12-01', 'Opening', 2], ['B', '2026-12-02', 'Rent', 2]]);
    expect(journals[0]!.lines[0]).toMatchObject({ line: 2, account: '1000', debit: '1000.00', credit: '0', description: 'Cash' });
  });

  it('takes Arabic column names', () => {
    const { journals, problems } = journalsFromCsv('القيد,التاريخ,البيان,الحساب,مدين,دائن\nA,2026-12-01,افتتاحي,1000,5,\nA,2026-12-01,,3000,,5\n');
    expect(problems).toEqual([]);
    expect(journals[0]).toMatchObject({ reference: 'A', description: 'افتتاحي' });
    expect(journalsFromCsv('القيد,التاريخ,الحساب,مدين,دائن,المشروع\nA,2026-12-01,1000,5,,FIT\nA,2026-12-01,3000,,5,\n').journals[0]!.lines[0]).toMatchObject({ project: 'FIT' });
  });

  it('says which line is wrong and why, with a code for any language', () => {
    const { problems } = journalsFromCsv([
      HEAD,
      'A,2026-13-01,Bad date,1000,5,,,,',
      'B,2026-12-01,Both,1000,5,5,,,',
      'C,2026-12-01,One line,1000,5,,,,',
      'D,2026-12-01,Dates,1000,5,,,,',
      'D,2026-12-02,,3000,,5,,,',
      'E,2026-12-01,,1000,x,,,,',
    ].join('\n'));
    expect(problems.map((p) => [p.line, p.journal, p.code])).toEqual([
      [2, 'A', 'journal_import_date'],
      [3, 'B', 'journal_import_both_sides'],
      [4, 'C', 'journal_import_one_line'],
      [6, 'D', 'journal_import_differs'],
      [7, 'E', 'journal_import_amount'],
    ]);
    expect(problems[3]!.details).toMatchObject({ column: 'date', was: '2026-12-01', now: '2026-12-02' });
  });

  it('refuses a header it does not know', () => {
    const { problems } = journalsFromCsv('journal,date,account,debit,colour\nA,2026-12-01,1,1,red\n');
    expect(problems).toHaveLength(1);
    expect(problems[0]).toMatchObject({ line: 1, code: 'journal_import_header', details: { unknown: 'colour', missing: 'credit' } });
    expect(journalsFromCsv('').problems[0]!.code).toBe('journal_import_empty');
  });

  it('offers a sample that reads back cleanly, and stable keys', () => {
    expect(journalsFromCsv(sampleCsv()).problems).toEqual([]);
    expect(derivedKey('x')).toBe(derivedKey('x'));
    expect(derivedKey('x')).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  });
});

describe.skipIf(!integrationEnabled)('journal import', () => {
  let app: FastifyInstance;
  let data: TestData;
  let T: TestTenant;
  let preparer: { id: string; token: string };
  let reviewer: { id: string; token: string };
  let auditor: { id: string; token: string };

  const user = async (label: string, role: string) => {
    const u = await data.user(label, { tenant: T, role });
    return { id: u.id, token: (await login(app, u.email)).accessToken };
  };
  const path = (rest = '') => `/entities/${T.entityId}/journal-imports${rest}`;
  const send = (token: string, csv: string, extra: object = {}) =>
    call(app, 'POST', path(), { token, body: { fileName: 'opening.csv', csv, idempotencyKey: randomUUID(), ...extra } });

  beforeAll(async () => {
    app = await startApp();
    data = new TestData();
    T = await data.tenant('journal-import');
    await data.currencies(T, 'EUR');
    preparer = await user('ji-preparer', 'general_accountant');
    reviewer = await user('ji-reviewer', 'chief_accountant');
    auditor = await user('ji-auditor', 'auditor');
    const coa = (await data.owner.query(
      `INSERT INTO chart_of_accounts (legal_entity_id, name) VALUES ($1, 'Import test') RETURNING id`, [T.entityId]
    )).rows[0].id;
    for (const [code, type, normal, blocked] of [
      ['1000', 'ASSET', 'DEBIT', false], ['1100', 'ASSET', 'DEBIT', false], ['3000', 'EQUITY', 'CREDIT', false], ['1', 'ASSET', 'DEBIT', true],
    ] as const) {
      await data.owner.query(
        `INSERT INTO account (chart_of_accounts_id, code, name_en, name_ar, account_type, normal_balance, active_from, blocked_for_posting)
         VALUES ($1, $2, $2, $2, $3, $4, '2026-01-01', $5)`,
        [coa, code, type, normal, blocked]
      );
    }
    await data.owner.query(`INSERT INTO department (legal_entity_id, code, name, name_ar) VALUES ($1, 'ADM', 'Admin', 'Admin')`, [T.entityId]);
    await data.owner.query(`INSERT INTO project (legal_entity_id, code, name) VALUES ($1, 'FIT', 'Fit-out')`, [T.entityId]);
  });

  afterAll(async () => {
    await data?.cleanup();
    await app?.close();
  });

  const good = [
    'journal,date,description,account,debit,credit,line_description,currency,rate,department,project',
    'OB-1,2026-12-01,Opening balances,1000,"1,500.00",,Cash,,,ADM,fit',
    'OB-1,2026-12-01,,3000,,1500,Capital,,,,',
    'FX-1,2026-12-02,Euro account,1100,100,,,EUR,1.1,,',
    'FX-1,2026-12-02,,3000,,100,,EUR,1.1,,',
  ].join('\n');

  it('checks a file without saving anything', async () => {
    const before = await data.owner.query('SELECT count(*)::int AS n FROM journal_header WHERE legal_entity_id = $1', [T.entityId]);
    const checked = await send(preparer.token, good, { dryRun: true });
    expect(checked.status).toBe(200);
    expect(checked.body).toMatchObject({ dryRun: true, importId: null, problems: [] });
    expect(checked.body.journals).toEqual([
      expect.objectContaining({ reference: 'OB-1', currency: 'USD', lines: 2, amount: '1500.0000' }),
      expect.objectContaining({ reference: 'FX-1', currency: 'EUR', lines: 2, amount: '110.0000' }),
    ]);
    const after = await data.owner.query('SELECT count(*)::int AS n FROM journal_header WHERE legal_entity_id = $1', [T.entityId]);
    expect(after.rows[0].n).toBe(before.rows[0].n);
  });

  it("refuses a project code the company does not have, by its line", async () => {
    const refused = await send(preparer.token, 'journal,date,description,account,debit,credit,project\nP,2026-12-01,Fees,1000,5,,NOPE\nP,2026-12-01,,3000,,5,\n', { dryRun: true });
    expect(refused.body.problems).toEqual([expect.objectContaining({ line: 2, journal: 'P', code: 'journal_import_record', details: { record: 'project', value: 'NOPE' } })]);
  });

  it('refuses the whole file when any journal fails the journal checks', async () => {
    const bad = [
      'journal,date,description,account,debit,credit,currency,rate',
      'A,2026-12-01,Fine,1000,5,,,',
      'A,2026-12-01,,3000,,5,,',
      'B,2026-12-01,Unbalanced,1000,5,,,',
      'B,2026-12-01,,3000,,4,,',
      'C,2026-12-01,Unknown,9999,5,,,',
      'C,2026-12-01,,3000,,5,,',
      'D,2026-12-01,Heading,1,5,,,',
      'D,2026-12-01,,3000,,5,,',
      'E,2026-12-01,No rate,1000,5,,EUR,',
      'E,2026-12-01,,3000,,5,EUR,',
      'F,2027-03-01,No period,1000,5,,,',
      'F,2027-03-01,,3000,,5,,',
    ].join('\n');
    const refused = await send(preparer.token, bad);
    expect(refused.status).toBe(400);
    expect(refused.body.code).toBe('journal_import_problems');
    expect(refused.body.problems.map((p: { journal: string; code: string }) => [p.journal, p.code])).toEqual([
      ['B', 'journal_unbalanced'],
      ['C', 'journal_import_account'],
      ['D', 'account_blocked'],
      ['E', 'journal_import_rate_needed'],
      ['F', 'period_missing'],
    ]);
    const saved = await data.owner.query(`SELECT count(*)::int AS n FROM journal_header WHERE legal_entity_id = $1 AND description = 'Fine'`, [T.entityId]);
    expect(saved.rows[0].n).toBe(0);
  });

  it('saves every journal as a draft prepared by the importer, once per key', async () => {
    const key = randomUUID();
    const saved = await send(preparer.token, good, { idempotencyKey: key });
    expect(saved.status).toBe(201);
    expect(saved.body.journals).toHaveLength(2);
    const [ob, fx] = saved.body.journals;
    expect(ob.journal.number).toMatch(/^JE-\d{6}$/);

    const rows = await data.owner.query(
      `SELECT h.status, h.created_by, h.source, h.document_reference, h.transaction_currency, h.exchange_rate::text,
              l.line_number, l.debit_txn::text, l.debit_func::text, l.credit_func::text, l.department_id IS NOT NULL AS has_department,
              l.project_id IS NOT NULL AS has_project
       FROM journal_header h JOIN journal_line l ON l.journal_id = h.id WHERE h.id = ANY($1) ORDER BY h.journal_number, l.line_number`,
      [[ob.journal.id, fx.journal.id]]
    );
    expect(rows.rows[0]).toMatchObject({
      status: 'DRAFT', created_by: preparer.id, source: 'MANUAL', debit_func: '1500.0000', has_department: true, has_project: true,
      document_reference: { type: 'JOURNAL_IMPORT', importId: saved.body.importId, reference: 'OB-1', fileName: 'opening.csv' },
    });
    expect(rows.rows[1]).toMatchObject({ has_project: false });
    expect(rows.rows[2]).toMatchObject({ transaction_currency: 'EUR', debit_txn: '100.000000', debit_func: '110.0000' });
    expect(rows.rows[3]).toMatchObject({ credit_func: '110.0000' });

    expect((await call(app, 'GET', `/journals/${ob.journal.id}`, { token: reviewer.token })).body.journalImport)
      .toEqual({ id: saved.body.importId, fileName: 'opening.csv', reference: 'OB-1' });

    const again = await send(preparer.token, good, { idempotencyKey: key });
    expect(again.status).toBe(200);
    expect(again.body).toMatchObject({ existed: true, importId: saved.body.importId });
    expect(again.body.journals.map((j: { journal: { id: string } }) => j.journal.id)).toEqual([ob.journal.id, fx.journal.id]);

    // Someone else approves, as for any journal.
    expect((await journalAction(app, data, ob.journal.id, 'submit', preparer.token)).status).toBe(200);
    expect((await journalAction(app, data, ob.journal.id, 'approve', preparer.token)).status).toBe(403);
    expect((await journalAction(app, data, ob.journal.id, 'approve', reviewer.token)).status).toBe(200);

    const history = await call(app, 'GET', path(), { token: auditor.token });
    expect(history.status).toBe(200);
    expect(history.body.imports[0]).toMatchObject({ id: saved.body.importId, fileName: 'opening.csv', status: 'COMPLETED', journals: 2, lines: 4, createdBy: { id: preparer.id } });
  });

  it('lets only those who prepare journals import them', async () => {
    const refused = await send(auditor.token, good, { dryRun: true });
    expect(refused.status).toBe(403);
    const sample = await call(app, 'GET', path('/sample'), { token: auditor.token });
    expect(sample.status).toBe(200);
    expect(sample.body.csv).toContain('journal,date,description,account');
  });
});
