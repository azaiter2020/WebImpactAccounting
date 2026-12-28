import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { TestData, call, journalAction, integrationEnabled, login, startApp, type TestTenant } from '../../test/fixtures.js';
import { NOTHING_LEFT, buildReversalLines, isFullyReversed, reversalSourceProblem, type OriginalLine } from './reversal.js';

const line = (id: string, debit: string, credit: string, extra: Partial<OriginalLine> = {}): OriginalLine => ({
  id,
  account_id: `acct-${id}`,
  debit_txn: debit === '0.0000' ? null : debit,
  credit_txn: credit === '0.0000' ? null : credit,
  debit_func: debit,
  credit_func: credit,
  tax_amount_func: null,
  description: `line ${id}`,
  currency: 'USD',
  exchange_rate: '1.00000000',
  customer_id: null,
  supplier_id: null,
  employee_id: null,
  asset_id: null,
  project_id: null,
  cost_center_id: null,
  department_id: null,
  profit_center_id: null,
  branch_id: null,
  tax_code_id: null,
  tax_classification: null,
  description_ar: null,
  ...extra,
});

// DR a 100, DR b 50, CR c 150
const original = [line('a', '100.0000', '0.0000'), line('b', '50.0000', '0.0000'), line('c', '0.0000', '150.0000')];
const amounts = (r: ReturnType<typeof buildReversalLines>) =>
  'lines' in r ? r.lines.map((l) => [l.account_id, l.debit_func, l.credit_func]) : r;

describe('buildReversalLines', () => {
  it('reverses every line in full, swapping debit and credit', () => {
    expect(amounts(buildReversalLines(original, 'FULL', undefined))).toEqual([
      ['acct-a', '0.0000', '100.0000'],
      ['acct-b', '0.0000', '50.0000'],
      ['acct-c', '150.0000', '0.0000'],
    ]);
  });

  it('reverses only the requested part of the requested lines', () => {
    const result = buildReversalLines(original, 'PARTIAL', [
      { lineId: 'a', debitFunc: 40 },
      { lineId: 'c', creditFunc: 40 },
    ]);
    expect(amounts(result)).toEqual([
      ['acct-a', '0.0000', '40.0000'],
      ['acct-c', '40.0000', '0.0000'],
    ]);
    expect('lines' in result && result.lines.map((l) => l.source_line_reference)).toEqual(['a', 'c']);
  });

  it('scales transaction amounts and tax by the share reversed', () => {
    const fx = [
      line('a', '100.0000', '0.0000', { debit_txn: '89.500000', tax_amount_func: '10.0000' }),
      line('c', '0.0000', '100.0000', { credit_txn: '89.500000' }),
    ];
    const result = buildReversalLines(fx, 'PARTIAL', [{ lineId: 'a', debitFunc: 25 }, { lineId: 'c', creditFunc: 25 }]);
    if (!('lines' in result)) throw new Error(result.error);
    expect(result.lines[0]).toMatchObject({ debit_txn: null, credit_txn: '22.375000', tax_amount_func: '-2.5000' });
    expect(result.lines[1]).toMatchObject({ debit_txn: '22.375000', credit_txn: null });
  });

  it('copies dimensions from the original line', () => {
    const tagged = [line('a', '10.0000', '0.0000', { customer_id: 'cust', branch_id: 'br' }), line('c', '0.0000', '10.0000')];
    const result = buildReversalLines(tagged, 'FULL', undefined);
    if (!('lines' in result)) throw new Error(result.error);
    expect(result.lines[0]).toMatchObject({ customer_id: 'cust', branch_id: 'br', description: 'Reversal: line a' });
  });

  it.each([
    ['an unbalanced result', [{ lineId: 'a', debitFunc: 40 }, { lineId: 'c', creditFunc: 30 }], 'Partial reversal unbalanced: DR 30.0000 ≠ CR 40.0000'],
    ['a balance off by one unit', [{ lineId: 'a', debitFunc: 40 }, { lineId: 'c', creditFunc: 40.0001 }], 'Partial reversal unbalanced: DR 40.0001 ≠ CR 40.0000'],
    ['the wrong side', [{ lineId: 'a', creditFunc: 40 }, { lineId: 'c', debitFunc: 40 }], 'Line a is a debit line; give the amount to reverse as debitFunc'],
    ['both sides', [{ lineId: 'a', debitFunc: 40, creditFunc: 1 }], 'Line a is a debit line; give the amount to reverse as debitFunc'],
    ['a zero amount', [{ lineId: 'a', debitFunc: 0 }], 'Line a: amount to reverse must be greater than zero'],
    ['an amount that rounds to zero', [{ lineId: 'a', debitFunc: 0.00004 }], 'Line a: amount to reverse must be greater than zero'],
    ['more than the line', [{ lineId: 'b', debitFunc: 50.0001 }, { lineId: 'c', creditFunc: 50.0001 }], 'Line b: cannot reverse 50.0001, the line is 50.0000'],
    ['a line from another journal', [{ lineId: 'zzz', debitFunc: 1 }], 'Line zzz is not part of this journal'],
    ['the same line twice', [{ lineId: 'a', debitFunc: 20 }, { lineId: 'a', debitFunc: 20 }, { lineId: 'c', creditFunc: 40 }], 'Line a is listed more than once'],
    ['no lines', [], 'A PARTIAL reversal needs at least one line'],
  ])('rejects a partial reversal with %s', (_label, requested, error) => {
    expect(buildReversalLines(original, 'PARTIAL', requested)).toMatchObject({ error });
  });

  it('rejects a partial reversal with no lines given', () => {
    expect(buildReversalLines(original, 'PARTIAL', undefined)).toMatchObject({ error: 'A PARTIAL reversal needs at least one line' });
  });

  it('rejects line amounts on a full reversal', () => {
    expect(buildReversalLines(original, 'FULL', [{ lineId: 'a', debitFunc: 1 }])).toMatchObject({
      error: 'Line amounts are only accepted for a PARTIAL reversal, not FULL',
    });
  });

  describe('with amounts already taken by other reversals', () => {
    // 40 of a and 40 of c already reversed (or pending).
    const taken = new Map([['a', '40.0000'], ['c', '40.0000']]);

    it('reverses only what is left in a FULL reversal', () => {
      expect(amounts(buildReversalLines(original, 'FULL', undefined, taken))).toEqual([
        ['acct-a', '0.0000', '60.0000'],
        ['acct-b', '0.0000', '50.0000'],
        ['acct-c', '110.0000', '0.0000'],
      ]);
    });

    it('leaves out lines that are fully taken', () => {
      const result = buildReversalLines(original, 'FULL', undefined, new Map([['a', '100'], ['c', '100']]));
      expect(amounts(result)).toEqual([['acct-b', '0.0000', '50.0000'], ['acct-c', '50.0000', '0.0000']]);
    });

    it('rejects a PARTIAL amount above what is left', () => {
      expect(buildReversalLines(original, 'PARTIAL', [{ lineId: 'a', debitFunc: 60.0001 }, { lineId: 'c', creditFunc: 60.0001 }], taken))
        .toMatchObject({ error: 'Line a: cannot reverse 60.0001, only 60.0000 of 100.0000 is not already reversed' });
    });

    it('accepts a PARTIAL amount equal to what is left', () => {
      expect(amounts(buildReversalLines(original, 'PARTIAL', [{ lineId: 'a', debitFunc: 60 }, { lineId: 'c', creditFunc: 60 }], taken)))
        .toEqual([['acct-a', '0.0000', '60.0000'], ['acct-c', '60.0000', '0.0000']]);
    });

    it('has nothing to reverse once every line is taken', () => {
      const all = new Map([['a', '100'], ['b', '50'], ['c', '150']]);
      expect(buildReversalLines(original, 'FULL', undefined, all)).toMatchObject({ error: NOTHING_LEFT });
    });
  });

  it('isFullyReversed needs every line covered in full', () => {
    expect(isFullyReversed(original, new Map([['a', '100'], ['b', '50'], ['c', '150']]))).toBe(true);
    expect(isFullyReversed(original, new Map([['a', '100'], ['b', '49.9999'], ['c', '150']]))).toBe(false);
    expect(isFullyReversed(original, new Map([['a', '100'], ['c', '150']]))).toBe(false);
    expect(isFullyReversed(original, new Map())).toBe(false);
  });

  it('rejects a journal with no lines', () => {
    expect(buildReversalLines([], 'FULL', undefined)).toMatchObject({ error: 'Journal has no lines to reverse' });
  });
});

describe('which journals can be reversed', () => {
  it('takes manual journals and FX revaluations only', () => {
    expect(reversalSourceProblem('MANUAL')).toBeNull();
    expect(reversalSourceProblem('FX_REVALUATION')).toBeNull();
    for (const source of ['AR_INVOICE', 'AP_INVOICE', 'AR_RECEIPT', 'AP_PAYMENT', 'INVENTORY', 'ASSET_ACQUISITION', 'ASSET_DISPOSAL', 'DEPRECIATION', 'PAYROLL', 'PAYROLL_PAYMENT']) {
      expect(reversalSourceProblem(source)?.error).toBe(`A ${source} journal was posted by its document and can't be reversed here: the document would still stand. Correct the document, or post an adjusting manual journal`);
    }
    expect(reversalSourceProblem('REVERSAL')?.error).toMatch(/A reversal can't itself be reversed/);
    expect(reversalSourceProblem('YEAR_END_CLOSE')?.error).toMatch(/close the year again/);
  });
});

describe.skipIf(!integrationEnabled)('POST /journals/:id/reverse', () => {
  let app: FastifyInstance;
  let data: TestData;
  let T: TestTenant;
  let alice: string;
  let bob: string;
  let cash: string;
  let revenue: string;

  const token = async (label: string) => {
    const user = await data.user(label, { tenant: T, role: 'tenant_admin' });
    return (await login(app, user.email)).accessToken;
  };

  beforeAll(async () => {
    app = await startApp();
    data = new TestData();
    T = await data.tenant('reversal');
    alice = await token('rev-alice');
    bob = await token('rev-bob');
    const coa = (await data.owner.query(
      `INSERT INTO chart_of_accounts (legal_entity_id, name) VALUES ($1, 'Reversal test') RETURNING id`,
      [T.entityId]
    )).rows[0].id;
    const account = async (code: string, type: string, normal: string) => (await data.owner.query(
      `INSERT INTO account (chart_of_accounts_id, code, name_en, name_ar, account_type, normal_balance, active_from)
       VALUES ($1, $2, $2, $2, $3, $4, '2026-01-01') RETURNING id`,
      [coa, code, type, normal]
    )).rows[0].id as string;
    cash = await account('1000', 'ASSET', 'DEBIT');
    revenue = await account('4000', 'REVENUE', 'CREDIT');
  });

  afterAll(async () => {
    await data?.cleanup();
    await app?.close();
  });

  /** A posted journal: DR cash 100, DR cash 50, CR revenue 150. Returns its id and line ids in order. */
  const postedJournal = async () => {
    const created = await call(app, 'POST', `/entities/${T.entityId}/journals`, {
      token: alice,
      body: {
        accountingDate: '2026-12-07',
        transactionCurrency: 'USD',
        exchangeRate: 1,
        description: 'to reverse',
        idempotencyKey: randomUUID(),
        lines: [[cash, 100, 0], [cash, 50, 0], [revenue, 0, 150]].map(([accountId, debitFunc, creditFunc]) => ({
          accountId, debitFunc, creditFunc, currency: 'USD', exchangeRate: 1, description: 'line',
        })),
      },
    });
    expect(created.status).toBe(201);
    const id = created.body.id as string;
    expect((await journalAction(app, data, id, 'submit', alice)).status).toBe(200);
    expect((await journalAction(app, data, id, 'approve', bob)).status).toBe(200);
    expect((await journalAction(app, data, id, 'post', alice)).status).toBe(200);
    const lines = (await data.owner.query('SELECT id FROM journal_line WHERE journal_id = $1 ORDER BY line_number', [id])).rows;
    return { id, lineIds: lines.map((l) => l.id as string) };
  };

  const reverse = (id: string, body: Record<string, unknown>) =>
    call(app, 'POST', `/journals/${id}/reverse`, {
      token: alice,
      body: { reversalDate: '2026-12-08', reversalReason: 'test', ...body },
    });

  const storedLines = async (journalId: string) => (await data.owner.query(
    `SELECT account_id, debit_func::text AS debit, credit_func::text AS credit, source_line_reference
     FROM journal_line WHERE journal_id = $1 ORDER BY line_number`,
    [journalId]
  )).rows;

  /** submit (alice) -> approve (bob) -> post (alice). */
  const postJournal = async (id: string) => {
    expect((await journalAction(app, data, id, 'submit', alice)).status).toBe(200);
    expect((await journalAction(app, data, id, 'approve', bob)).status).toBe(200);
    const posted = await journalAction(app, data, id, 'post', alice);
    expect(posted.status).toBe(200);
  };

  const state = async (id: string) => (await data.owner.query(
    `SELECT status, reversed_at IS NOT NULL AS reversed, reversal_journal_id, reversal_reason,
            (SELECT count(*)::int FROM journal_header r WHERE r.reverses_journal_id = $1::uuid) AS reversals
     FROM journal_header WHERE id = $1::uuid`,
    [id]
  )).rows[0];
  const untouched = { status: 'POSTED', reversed: false, reversal_journal_id: null, reversal_reason: null, reversals: 0 };

  it('refuses a journal a document posted, and a reversal; takes an FX revaluation', async () => {
    const document = await postedJournal();
    await data.owner.query(`UPDATE journal_header SET source = 'AP_INVOICE' WHERE id = $1`, [document.id]);
    const refused = await reverse(document.id, { reversalType: 'FULL' });
    expect(refused.status).toBe(400);
    expect(refused.body.error).toMatch(/^A AP_INVOICE journal was posted by its document/);
    expect(await state(document.id)).toEqual(untouched);
    // Documents post lines without a description; the journal still opens.
    await data.owner.query('UPDATE journal_line SET description = NULL WHERE journal_id = $1', [document.id]);
    const opened = await call(app, 'GET', `/journals/${document.id}`, { token: alice });
    expect(opened.status).toBe(200);
    expect(opened.body.lines[0].description).toBeNull();

    const partly = await postedJournal();
    const reversal = await reverse(partly.id, { reversalType: 'PARTIAL', lines: [{ lineId: partly.lineIds[0], debitFunc: 100 }, { lineId: partly.lineIds[2], creditFunc: 100 }] });
    expect(reversal.status).toBe(201);
    await postJournal(reversal.body.id);
    const twice = await reverse(reversal.body.id, { reversalType: 'FULL' });
    expect(twice.status).toBe(400);
    expect(twice.body.error).toBe("A reversal can't itself be reversed; post the entry again as a new journal");

    const fx = await postedJournal();
    await data.owner.query(`UPDATE journal_header SET source = 'FX_REVALUATION' WHERE id = $1`, [fx.id]);
    expect((await reverse(fx.id, { reversalType: 'FULL' })).status).toBe(201);
  });

  it('makes one journal per idempotency key, sent again or twice at once (J5)', async () => {
    const send = (key: string) => call(app, 'POST', `/entities/${T.entityId}/journals`, {
      token: alice,
      body: {
        accountingDate: '2026-12-07', transactionCurrency: 'USD', exchangeRate: 1, description: 'once', idempotencyKey: key,
        lines: [[cash, 10, 0], [revenue, 0, 10]].map(([accountId, debitFunc, creditFunc]) => ({
          accountId, debitFunc, creditFunc, currency: 'USD', exchangeRate: 1, description: 'line',
        })),
      },
    });
    const key = randomUUID();
    const first = await send(key);
    expect(first.status).toBe(201);
    const again = await send(key);
    expect(again.status).toBe(200);
    expect(again.body.id).toBe(first.body.id);

    const together = randomUUID();
    const both = await Promise.all([send(together), send(together)]);
    expect(both.map((b) => b.status).sort()).toEqual([200, 201]);
    expect(both[0]!.body.id).toBe(both[1]!.body.id);
    const count = async (k: string) => (await data.owner.query(
      'SELECT count(*)::int AS n FROM journal_header WHERE legal_entity_id = $1 AND idempotency_key = $2', [T.entityId, k])).rows[0].n;
    expect([await count(key), await count(together)]).toEqual([1, 1]);
  });

  it('refuses at commit a posted journal that does not balance, whoever writes it (J1)', async () => {
    const author = (await data.owner.query('SELECT created_by FROM journal_header WHERE tenant_id = $1 LIMIT 1', [T.tenantId])).rows[0].created_by as string;
    const header = async (db: { query: typeof data.owner.query }) => (await db.query(
      `INSERT INTO journal_header (tenant_id, legal_entity_id, journal_number, source, accounting_date, document_date, period_id,
         transaction_currency, exchange_rate, functional_currency, idempotency_key, created_by, status, posted_at)
       VALUES ($1, $2, $3, 'MANUAL', '2026-12-07', '2026-12-07', $4, 'USD', 1, 'USD', $3, $5, 'POSTED', now()) RETURNING id`,
      [T.tenantId, T.entityId, `BAL-${randomUUID().slice(0, 8)}`, T.periodId, author]
    )).rows[0].id as string;
    const line = (db: { query: typeof data.owner.query }, id: string, n: number, account: string, debit: number, credit: number) => db.query(
      `INSERT INTO journal_line (journal_id, line_number, account_id, debit_func, credit_func, currency, exchange_rate)
       VALUES ($1, $2, $3, $4, $5, 'USD', 1)`, [id, n, account, debit, credit]);

    // Header first, lines after, in one transaction: balanced at commit, so accepted.
    await data.transaction(async (db) => {
      const id = await header(db);
      await line(db, id, 1, cash, 70, 0);
      await line(db, id, 2, revenue, 0, 70);
    });
    // Out of balance at commit: refused, and nothing is kept.
    // This company's only: other test files write journals to the same database meanwhile.
    const kept = async () => (await data.owner.query(
      `SELECT count(DISTINCT h.id)::int AS headers, count(l.id)::int AS lines
       FROM journal_header h LEFT JOIN journal_line l ON l.journal_id = h.id WHERE h.legal_entity_id = $1`, [T.entityId])).rows[0];
    const before = await kept();
    await expect(data.transaction(async (db) => {
      const id = await header(db);
      await line(db, id, 1, cash, 70, 0);
      await line(db, id, 2, revenue, 0, 69);
    })).rejects.toThrow(/does not balance: debits 70\.0000 and credits 69\.0000 in the functional currency/);
    expect(await kept()).toEqual(before);
    // A posted journal's line removed: refused (by the J3 guard first).
    const posted = await postedJournal();
    await expect(data.owner.query('DELETE FROM journal_line WHERE id = $1', [posted.lineIds[0]])).rejects.toThrow(/cannot be changed/);
    // Adding an unbalancing line to a posted journal: refused.
    await expect(line(data.owner, posted.id, 9, cash, 5, 0)).rejects.toThrow(/does not balance/);
  });

  it("keeps a posted journal's figures in the database, whoever writes, so only a reversal undoes it", async () => {
    const posted = await postedJournal();
    const [first] = posted.lineIds;
    await expect(data.owner.query('UPDATE journal_line SET debit_func = 999 WHERE id = $1', [first]))
      .rejects.toThrow(/is POSTED: its lines cannot be changed; reverse it instead/);
    await expect(data.owner.query('UPDATE journal_line SET account_id = $2 WHERE id = $1', [first, revenue]))
      .rejects.toThrow(/its lines cannot be changed/);
    await expect(data.owner.query('DELETE FROM journal_line WHERE id = $1', [first])).rejects.toThrow(/its lines cannot be changed/);
    await expect(data.owner.query("UPDATE journal_header SET accounting_date = '2026-12-09' WHERE id = $1", [posted.id]))
      .rejects.toThrow(/its date, period, currency, rate and company cannot be changed/);
    await expect(data.owner.query('UPDATE journal_header SET exchange_rate = 2 WHERE id = $1', [posted.id]))
      .rejects.toThrow(/cannot be changed/);
    // Wording may still be corrected.
    await data.owner.query("UPDATE journal_line SET description = 'reworded' WHERE id = $1", [first]);
    await data.owner.query("UPDATE journal_header SET description = 'reworded' WHERE id = $1", [posted.id]);
    expect((await storedLines(posted.id)).map((l) => [l.debit, l.credit])).toEqual([['100.0000', '0.0000'], ['50.0000', '0.0000'], ['0.0000', '150.0000']]);

    // Once reversed, still fixed.
    const reversal = await reverse(posted.id, { reversalType: 'FULL' });
    expect(reversal.status).toBe(201);
    await postJournal(reversal.body.id);
    expect((await state(posted.id)).status).toBe('REVERSED');
    await expect(data.owner.query('UPDATE journal_line SET credit_func = 1 WHERE id = $1', [posted.lineIds[2]]))
      .rejects.toThrow(/is REVERSED: its lines cannot be changed/);

    // Deleting the journal row itself (as tenant clean-up does) takes its lines with it.
    const gone = await postedJournal();
    await data.owner.query('DELETE FROM journal_header WHERE id = $1', [gone.id]);
    expect((await data.owner.query('SELECT count(*)::int AS n FROM journal_line WHERE journal_id = $1', [gone.id])).rows[0].n).toBe(0);
  });

  it('creates a DRAFT reversal and marks the original REVERSED only when it posts', async () => {
    const { id, lineIds } = await postedJournal();
    const res = await reverse(id, { reversalType: 'FULL', reversalReason: 'wrong period' });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ status: 'DRAFT', reversesJournalId: id });
    expect(await storedLines(res.body.id)).toEqual([
      { account_id: cash, debit: '0.0000', credit: '100.0000', source_line_reference: lineIds[0] },
      { account_id: cash, debit: '0.0000', credit: '50.0000', source_line_reference: lineIds[1] },
      { account_id: revenue, debit: '150.0000', credit: '0.0000', source_line_reference: lineIds[2] },
    ]);
    // Created, not posted: the original is unchanged.
    expect(await state(id)).toEqual({ ...untouched, reversals: 1 });

    await postJournal(res.body.id);
    expect(await state(id)).toEqual({
      status: 'REVERSED', reversed: true, reversal_journal_id: res.body.id, reversal_reason: 'wrong period', reversals: 1,
    });

    const original = await call(app, 'GET', `/journals/${id}`, { token: alice });
    expect(original.body).toMatchObject({ status: 'REVERSED', reversalJournalId: res.body.id, reversalReason: 'wrong period' });
    const reversal = await call(app, 'GET', `/journals/${res.body.id}`, { token: alice });
    expect(reversal.body).toMatchObject({ status: 'POSTED', reversesJournalId: id });

    // Fully reversed: nothing more to reverse.
    const again = await reverse(id, { reversalType: 'FULL' });
    expect(again.status).toBe(400);
    expect(again.body.error).toBe('Only posted journals can be reversed');
  });

  it('keeps numbering journals JE-000001, JE-000002, ... after a reversal exists', async () => {
    // A REV-JE-... number sorts above JE-..., and used to make the next number JE-NaN.
    const numbers = async () => (await data.owner.query(
      `SELECT journal_number FROM journal_header WHERE legal_entity_id = $1 AND journal_number LIKE 'JE-%' ORDER BY journal_number`,
      [T.entityId]
    )).rows.map((r) => r.journal_number as string);
    await postedJournal();
    const before = await numbers();
    expect(before.every((n) => /^JE-\d{6}$/.test(n))).toBe(true);
    const last = Number(before[before.length - 1]!.slice(3));
    await postedJournal();
    expect((await numbers()).at(-1)).toBe(`JE-${String(last + 1).padStart(6, '0')}`);
  });

  it('reverses in several steps; the original is REVERSED when the last one posts', async () => {
    const { id, lineIds } = await postedJournal();
    const first = await reverse(id, {
      reversalType: 'PARTIAL',
      lines: [{ lineId: lineIds[0], debitFunc: 40 }, { lineId: lineIds[2], creditFunc: 40 }],
    });
    expect(first.status).toBe(201);
    // Only the requested lines; the untouched line is left out, not added as a zero line.
    expect(await storedLines(first.body.id)).toEqual([
      { account_id: cash, debit: '0.0000', credit: '40.0000', source_line_reference: lineIds[0] },
      { account_id: revenue, debit: '40.0000', credit: '0.0000', source_line_reference: lineIds[2] },
    ]);
    await postJournal(first.body.id);
    expect(await state(id)).toEqual({ ...untouched, reversals: 1 });

    // FULL now reverses what is left.
    const rest = await reverse(id, { reversalType: 'FULL', reversalReason: 'rest' });
    expect(rest.status).toBe(201);
    expect(rest.body.journalNumber).toMatch(/^REV-JE-\d{6}-2$/);
    expect(await storedLines(rest.body.id)).toEqual([
      { account_id: cash, debit: '0.0000', credit: '60.0000', source_line_reference: lineIds[0] },
      { account_id: cash, debit: '0.0000', credit: '50.0000', source_line_reference: lineIds[1] },
      { account_id: revenue, debit: '110.0000', credit: '0.0000', source_line_reference: lineIds[2] },
    ]);
    expect((await state(id)).status).toBe('POSTED');
    await postJournal(rest.body.id);
    expect(await state(id)).toMatchObject({ status: 'REVERSED', reversal_journal_id: rest.body.id, reversal_reason: 'rest', reversals: 2 });
  });

  it('counts reversals still in progress, so a line cannot be reversed twice', async () => {
    const { id, lineIds } = await postedJournal();
    const pending = await reverse(id, {
      reversalType: 'PARTIAL',
      lines: [{ lineId: lineIds[0], debitFunc: 40 }, { lineId: lineIds[2], creditFunc: 40 }],
    });
    expect(pending.status).toBe(201);

    const tooMuch = await reverse(id, {
      reversalType: 'PARTIAL',
      lines: [{ lineId: lineIds[0], debitFunc: 70 }, { lineId: lineIds[2], creditFunc: 70 }],
    });
    expect(tooMuch.status).toBe(400);
    expect(tooMuch.body.error).toBe(`Line ${lineIds[0]}: cannot reverse 70.0000, only 60.0000 of 100.0000 is not already reversed`);

    const full = await reverse(id, { reversalType: 'FULL' });
    expect(full.status).toBe(201);
    const nothing = await reverse(id, { reversalType: 'FULL' });
    expect(nothing.status).toBe(400);
    expect(nothing.body.error).toBe('Nothing left to reverse: the journal is fully reversed, or reversals of the rest are in progress');
    expect((await state(id)).status).toBe('POSTED');
  });

  it('releases the amounts of a cancelled reversal', async () => {
    const { id } = await postedJournal();
    const first = await reverse(id, { reversalType: 'FULL' });
    expect(first.status).toBe(201);
    expect((await reverse(id, { reversalType: 'FULL' })).status).toBe(400);
    expect((await journalAction(app, data, first.body.id, 'cancel', alice, { reason: 'redo' })).status).toBe(200);
    const second = await reverse(id, { reversalType: 'FULL' });
    expect(second.status).toBe(201);
    await postJournal(second.body.id);
    expect(await state(id)).toMatchObject({ status: 'REVERSED', reversal_journal_id: second.body.id });
  });

  it('rejects an unbalanced partial reversal and leaves the journal untouched', async () => {
    const { id, lineIds } = await postedJournal();
    const res = await reverse(id, {
      reversalType: 'PARTIAL',
      lines: [{ lineId: lineIds[0], debitFunc: 40 }, { lineId: lineIds[2], creditFunc: 30 }],
    });
    expect(res.status).toBe(400);
    expect(res.body.error).toBe('Partial reversal unbalanced: DR 30.0000 ≠ CR 40.0000');
    expect(await state(id)).toEqual(untouched);
  });

  it('rejects reversing a line of a different journal', async () => {
    const other = await postedJournal();
    const { id } = await postedJournal();
    const res = await reverse(id, {
      reversalType: 'PARTIAL',
      lines: [{ lineId: other.lineIds[0], debitFunc: 10 }, { lineId: other.lineIds[2], creditFunc: 10 }],
    });
    expect(res.status).toBe(400);
    expect(res.body.error).toBe(`Line ${other.lineIds[0]} is not part of this journal`);
    expect(await state(id)).toEqual(untouched);
  });

  it('rejects reversing more than a line holds', async () => {
    const { id, lineIds } = await postedJournal();
    const res = await reverse(id, {
      reversalType: 'PARTIAL',
      lines: [{ lineId: lineIds[1], debitFunc: 60 }, { lineId: lineIds[2], creditFunc: 60 }],
    });
    expect(res.status).toBe(400);
    expect(res.body.error).toBe('Line ' + lineIds[1] + ': cannot reverse 60.0000, the line is 50.0000');
  });
});
