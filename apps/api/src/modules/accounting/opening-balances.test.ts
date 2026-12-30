import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { TestData, call, integrationEnabled, login, startApp, type TestTenant } from '../../test/fixtures.js';
import { OPENING_COLUMNS, OPENING_KINDS, openingFromCsv, openingSample, type OpeningKind } from './opening-balance-csv.js';

type Asset = { id: string; asset_number: string };
const head = (kind: OpeningKind) => OPENING_COLUMNS[kind].join(',');
const file = (kind: OpeningKind, ...rows: string[]) => [head(kind), ...rows].join('\n');

describe('reading opening balance files', () => {
  it('offers samples that read back cleanly', () => {
    for (const kind of OPENING_KINDS) expect(openingFromCsv(kind, openingSample(kind)).problems).toEqual([]);
  });

  it('reads invoices, in English or Arabic columns', () => {
    const { rows, problems } = openingFromCsv('CUSTOMER_INVOICES', file('CUSTOMER_INVOICES', 'C1,A-1,15/10/2026,2026-11-14,eur,1.10,"1,250.50"'));
    expect(problems).toEqual([]);
    expect(rows.invoices).toEqual([{ line: 2, party: 'C1', number: 'A-1', date: '2026-10-15', dueDate: '2026-11-14', currency: 'EUR', rate: '1.10', amount: '1250.50', credit: false }]);
    const arabic = openingFromCsv('CUSTOMER_INVOICES', 'رمز العميل,رقم الفاتورة,تاريخ الفاتورة,المبلغ غير المسدد\nC1,A-1,2026-10-15,5\n');
    expect(arabic.problems).toEqual([]);
    expect(arabic.rows.invoices[0]).toMatchObject({ party: 'C1', currency: null, dueDate: null });
  });

  it('reads a negative amount as a credit balance, however it is written, and leaves its due date out', () => {
    const { rows, problems } = openingFromCsv('CUSTOMER_INVOICES', file('CUSTOMER_INVOICES',
      'C1,V-1,2026-10-15,2026-10-01,,,-20', 'C1,V-2,2026-10-15,,,,"(1,250.50)"', "C1,V-3,2026-10-15,,,,'-7", 'C1,V-4,2026-10-15,,,,\u22125', 'C1,V-5,2026-10-15,,,,-0', 'C1,V-6,2026-10-15,,,,(5', 'C1,V-7,2026-10-15,,,,--5'));
    expect(rows.invoices.map((r) => [r.number, r.amount, r.credit, r.dueDate])).toEqual([['V-1', '20', true, null], ['V-2', '1250.50', true, null], ['V-3', '7', true, null], ['V-4', '5', true, null]]);
    expect(problems.map((p) => [p.line, p.code])).toEqual([[6, 'opening_not_positive'], [7, 'opening_number'], [8, 'opening_number']]);
  });

  it('says which line is wrong and why', () => {
    const codes = (kind: OpeningKind, ...rows: string[]) => openingFromCsv(kind, file(kind, ...rows)).problems.map((p) => [p.line, p.code]);
    expect(codes('CUSTOMER_INVOICES',
      'C1,A-1,2026-10-15,,,,-x', 'C1,A-2,2026-10-15,2026-10-01,,,20', 'C1,A-3,2026-13-15,,,,20', 'C1,A-4,2026-10-15,,,,0', 'C1,A-5,2026-10-15,,US,,20',
      'C1,A-6,2026-10-15,,,,20', 'C2,a-6,2026-10-15,,,,20', 'C1,,2026-10-15,,,,20', 'C1,A-7,2026-10-15,,,,1.23456',
    )).toEqual([
      [2, 'opening_number'], [3, 'opening_due_before'], [4, 'opening_date_format'], [5, 'opening_not_positive'], [6, 'opening_currency'],
      [8, 'opening_repeated'], [9, 'opening_required'], [10, 'opening_number'],
    ]);
    // Two suppliers may use the same number.
    expect(codes('SUPPLIER_INVOICES', 'S1,7,2026-10-15,,,,20', 'S2,7,2026-10-15,,,,20', 'S1,7,2026-10-16,,,,20')).toEqual([[4, 'opening_repeated']]);
    expect(codes('STOCK', 'I,W1,0,5', 'I,W2,5,0', 'I,W2,5,5')).toEqual([[2, 'opening_not_positive'], [4, 'opening_repeated']]);
    expect(codes('ASSETS', 'F1,Van,V,2026-01-01,2025-12-31,100,0,,', 'F2,Van,V,2026-01-01,,100,90,20,')).toEqual([[2, 'opening_asset_dates'], [3, 'opening_asset_over_cost']]);
  });
});

describe.skipIf(!integrationEnabled)('opening balances', () => {
  let app: FastifyInstance;
  let data: TestData;
  let T: TestTenant;
  let loader: { id: string; token: string };
  let poster: { id: string; token: string };
  let admin: { id: string; token: string };
  let auditor: { id: string; token: string };
  const acc: Record<string, string> = {};
  const DAY = '2026-11-30';

  const path = (rest = '') => `/entities/${T.entityId}/opening-balances${rest}`;
  const load = (kind: OpeningKind, rows: string[], extra: object = {}, token = loader.token) => call(app, 'POST', path(), {
    token, body: { kind, openingDate: DAY, clearingAccountId: acc.clearing, fileName: `${kind}.csv`, csv: file(kind, ...rows), idempotencyKey: randomUUID(), ...extra },
  });
  const post = (id: string, token = poster.token) => call(app, 'POST', path(`/${id}/post`), { token, body: {} });
  const loadAndPost = async (kind: OpeningKind, ...rows: string[]) => {
    const loaded = await load(kind, rows);
    expect(loaded.body).toMatchObject({ problems: [] });
    expect(loaded.status).toBe(201);
    const posted = await post(loaded.body.batchId);
    expect(posted.body).toMatchObject({ status: 'POSTED' });
    return posted.body;
  };
  const lines = async (journalId: string) => (await data.owner.query(
    `SELECT a.code, l.debit_txn::float AS dt, l.credit_txn::float AS ct, l.debit_func::float AS df, l.credit_func::float AS cf
     FROM journal_line l JOIN account a ON a.id = l.account_id WHERE l.journal_id = $1 ORDER BY l.line_number`, [journalId]
  )).rows;
  const get = async (rest: string) => {
    const res = await call(app, 'GET', `/entities/${T.entityId}/${rest}`, { token: admin.token });
    expect(res.status).toBe(200);
    return res.body;
  };
  const clearing = async () => (await get('opening-balances')).clearing[0].balance as string;

  beforeAll(async () => {
    app = await startApp();
    data = new TestData();
    T = await data.tenant('opening');
    await data.currencies(T, 'EUR');
    const user = async (label: string, role: string) => {
      const u = await data.user(label, { tenant: T, role });
      return { id: u.id, token: (await login(app, u.email)).accessToken };
    };
    loader = await user('ob-loader', 'tenant_admin');
    poster = await user('ob-poster', 'chief_accountant');
    admin = await user('ob-admin', 'tenant_admin');
    auditor = await user('ob-auditor', 'auditor');
    const sql = data.owner;
    const calendar = (await sql.query('SELECT fiscal_calendar_id FROM period WHERE id = $1', [T.periodId])).rows[0].fiscal_calendar_id;
    await sql.query(
      `INSERT INTO period (fiscal_calendar_id, period_number, name, start_date, end_date, state)
       VALUES ($1, 11, 'nov', '2026-11-01', '2026-11-30', 'OPEN'), ($1, 10, 'oct', '2026-10-01', '2026-10-31', 'CLOSED')`, [calendar]
    );
    const coa = (await sql.query(`INSERT INTO chart_of_accounts (legal_entity_id, name) VALUES ($1, 'Opening') RETURNING id`, [T.entityId])).rows[0].id;
    for (const [key, code, type, normal] of [
      ['bank', '1000', 'ASSET', 'DEBIT'], ['receivable', '1100', 'ASSET', 'DEBIT'], ['stock', '1300', 'ASSET', 'DEBIT'], ['equipment', '1500', 'ASSET', 'DEBIT'], ['accumulated', '1590', 'ASSET', 'CREDIT'],
      ['payable', '2100', 'LIABILITY', 'CREDIT'], ['clearing', '3900', 'EQUITY', 'CREDIT'], ['revenue', '4000', 'REVENUE', 'CREDIT'], ['depreciation', '6100', 'EXPENSE', 'DEBIT'],
    ] as const) {
      acc[key] = (await sql.query(
        `INSERT INTO account (chart_of_accounts_id, code, name_en, name_ar, account_type, normal_balance, active_from)
         VALUES ($1, $2, $2, $2, $3, $4, '2026-01-01') RETURNING id`, [coa, code, type, normal]
      )).rows[0].id;
    }
    await sql.query(
      `INSERT INTO customer (tenant_id, legal_entity_id, code, name, account_id, payment_term_days) VALUES ((SELECT tenant_id FROM legal_entity WHERE id = $1), $1, 'C1', 'Cedar', $2, 30), ((SELECT tenant_id FROM legal_entity WHERE id = $1), $1, 'C2', 'No account', NULL, 0)`, [T.entityId, acc.receivable]);
    await sql.query(`INSERT INTO supplier (tenant_id, legal_entity_id, code, name, account_id) VALUES ((SELECT tenant_id FROM legal_entity WHERE id = $1), $1, 'S1', 'Sannine', $2), ((SELECT tenant_id FROM legal_entity WHERE id = $1), $1, 'S2', 'Qadisha', $2)`, [T.entityId, acc.payable]);
    const uom = (await sql.query(`INSERT INTO uom (tenant_id, legal_entity_id, code, name) VALUES ($1, $2, 'KG', 'Kilogram') RETURNING id`, [T.tenantId, T.entityId])).rows[0].id;
    await sql.query(
      `INSERT INTO item (tenant_id, legal_entity_id, code, name, item_type, valuation_method, inventory_account_id, base_uom_id)
       VALUES ((SELECT tenant_id FROM legal_entity WHERE id = $1), $1, 'FLOUR', 'Flour', 'STOCK', 'WEIGHTED_AVERAGE', $2, $3), ((SELECT tenant_id FROM legal_entity WHERE id = $1), $1, 'SUGAR', 'Sugar', 'STOCK', 'WEIGHTED_AVERAGE', $2, $3), ((SELECT tenant_id FROM legal_entity WHERE id = $1), $1, 'HOURS', 'Hours', 'SERVICE', 'WEIGHTED_AVERAGE', NULL, $3)`,
      [T.entityId, acc.stock, uom]);
    await sql.query(`INSERT INTO warehouse (tenant_id, legal_entity_id, code, name) VALUES ((SELECT tenant_id FROM legal_entity WHERE id = $1), $1, 'MAIN', 'Main')`, [T.entityId]);
    await sql.query(
      `INSERT INTO asset_category (tenant_id, legal_entity_id, code, name, depreciation_method, useful_life_months, asset_account_id, accumulated_depreciation_account_id, depreciation_expense_account_id, declining_balance_factor)
       VALUES ((SELECT tenant_id FROM legal_entity WHERE id = $1), $1, 'VAN', 'Vans', 'STRAIGHT_LINE', 60, $2, $3, $4, NULL), ((SELECT tenant_id FROM legal_entity WHERE id = $1), $1, 'PRESS', 'Presses', 'UNITS_OF_PRODUCTION', 60, $2, $3, $4, NULL), ((SELECT tenant_id FROM legal_entity WHERE id = $1), $1, 'IT', 'Computers', 'DECLINING_BALANCE', 36, $2, $3, $4, 2)`,
      [T.entityId, acc.equipment, acc.accumulated, acc.depreciation]);
  });

  afterAll(async () => {
    await data?.cleanup();
    await app?.close();
  });

  it('checks a file without keeping it, and refuses a bad date or clearing account', async () => {
    const checked = await load('CUSTOMER_INVOICES', ['C1,A-1,2026-10-15,,,,100'], { dryRun: true });
    expect(checked.status).toBe(200);
    expect(checked.body).toMatchObject({ dryRun: true, batchId: null, currency: 'USD', total: '100.0000', problems: [] });
    // No due date: the customer's 30 days from the invoice's own date.
    expect(checked.body.rows).toEqual([expect.objectContaining({ reference: 'A-1', name: 'Cedar', date: '2026-10-15', dueDate: '2026-11-14', total: '100.0000' })]);
    expect((await get('opening-balances')).batches).toEqual([]);

    const row = ['C1,A-1,2026-09-15,,,,100'];
    expect((await load('CUSTOMER_INVOICES', row, { openingDate: '2026-10-31' })).body.code).toBe('period_not_open_on');
    expect((await load('CUSTOMER_INVOICES', row, { openingDate: '2025-12-31' })).body.code).toBe('period_missing_on');
    for (const bad of ['receivable', 'payable', 'stock', 'equipment', 'accumulated', 'revenue']) {
      expect((await load('CUSTOMER_INVOICES', row, { clearingAccountId: acc[bad] })).body.code).toBe('opening_clearing_kind');
    }
    expect((await load('CUSTOMER_INVOICES', row, { clearingAccountId: randomUUID() })).body.code).toBe('opening_clearing_other');
  });

  it('names every row that does not fit the company, and keeps nothing', async () => {
    const codes = async (kind: OpeningKind, ...rows: string[]) => {
      const res = await load(kind, rows);
      expect(res.status).toBe(400);
      expect(res.body.code).toBe('opening_problems');
      return res.body.problems.map((p: { line: number; code: string }) => [p.line, p.code]);
    };
    expect(await codes('CUSTOMER_INVOICES', 'C1,OK,2026-10-15,,,,1', 'C9,A,2026-10-15,,,,1', 'C2,B,2026-10-15,,,,1', 'C1,C,2026-12-01,,,,1', 'C1,D,2026-10-15,,EUR,,1', 'C1,E,2026-10-15,,GBP,2,1', 'C1,F,2026-10-15,,USD,2,1'))
      .toEqual([[3, 'opening_no_customer'], [4, 'opening_party_account'], [5, 'opening_after_date'], [6, 'opening_rate_needed'], [7, 'currency_not_used'], [8, 'opening_rate_base']]);
    expect(await codes('SUPPLIER_INVOICES', 'S9,A,2026-10-15,,,,1')).toEqual([[2, 'opening_no_supplier']]);
    expect(await codes('STOCK', 'NONE,MAIN,1,1', 'HOURS,MAIN,1,1', 'FLOUR,NOWHERE,1,1')).toEqual([[2, 'opening_no_item'], [3, 'item_not_stock'], [4, 'opening_no_warehouse']]);
    expect(await codes('ASSETS', 'F1,Van,NONE,2024-01-01,,100,0,,', 'F2,Old van,VAN,2015-01-01,,100,50,,', 'F3,Press,PRESS,2024-01-01,,100,50,,', 'F4,Van,VAN,2024-01-01,,100,50,,5'))
      .toEqual([[2, 'opening_no_category'], [3, 'opening_life_over'], [4, 'opening_units_needed'], [5, 'opening_units_not_applicable']]);
    expect((await get('opening-balances')).batches).toEqual([]);
  });

  it('is posted by someone else, once, and is fixed from then on', async () => {
    const key = randomUUID();
    const loaded = await load('CUSTOMER_INVOICES', ['C1,A-1,2026-10-15,,,,100', 'C1,A-2,2026-11-20,2026-12-05,EUR,1.1,200', 'C1,A-3,2026-11-21,,EUR,1.2,50'], { idempotencyKey: key });
    expect(loaded.status).toBe(201);
    const id = loaded.body.batchId;
    const again = await load('CUSTOMER_INVOICES', ['C1,A-1,2026-10-15,,,,100'], { idempotencyKey: key });
    expect(again.body).toMatchObject({ batchId: id, existed: true });

    expect((await load('CUSTOMER_INVOICES', ['C1,Z,2026-10-15,,,,1'], {}, auditor.token)).status).toBe(403);
    expect((await post(id, auditor.token)).status).toBe(403);
    const own = await post(id, loader.token);
    expect(own.status).toBe(403);
    expect(own.body.code).toBe('sod_own_opening');
    // It waits for the other, not for whoever loaded it.
    const waiting = async (token: string) => (await call(app, 'GET', `/entities/${T.entityId}/approvals/waiting`, { token })).body.items.filter((i: { kind: string }) => i.kind === 'opening_balance');
    expect(await waiting(poster.token)).toEqual([expect.objectContaining({ id, reference: 'CUSTOMER_INVOICES.csv', amount: '380.0000', currency: 'USD', date: DAY })]);
    expect(await waiting(loader.token)).toEqual([]);

    // Twice at the same moment: once.
    const both = await Promise.all([post(id), post(id)]);
    expect(both.map((r) => r.status)).toEqual([200, 200]);
    expect(both[0]!.body.journals).toHaveLength(2);
    expect(both[1]!.body.journals).toEqual(both[0]!.body.journals);
    const [usd, eur] = both[0]!.body.journals;
    expect(await lines(usd.id)).toEqual([{ code: '1100', dt: 100, ct: null, df: 100, cf: 0 }, { code: '3900', dt: null, ct: 100, df: 0, cf: 100 }]);
    expect(await lines(eur.id)).toEqual([
      { code: '1100', dt: 200, ct: null, df: 220, cf: 0 }, { code: '1100', dt: 50, ct: null, df: 60, cf: 0 },
      { code: '3900', dt: null, ct: 200, df: 0, cf: 220 }, { code: '3900', dt: null, ct: 50, df: 0, cf: 60 },
    ]);
    expect(await waiting(poster.token)).toEqual([]);

    const gone = await call(app, 'DELETE', path(`/${id}`), { token: loader.token });
    expect(gone.status).toBe(409);
    expect(gone.body.code).toBe('opening_posted');
    await expect(data.owner.query("UPDATE opening_balance_batch SET csv = 'x' WHERE id = $1", [id])).rejects.toMatchObject({ code: 'JIM04' });
    expect((await call(app, 'GET', path(`/${id}`), { token: auditor.token })).body).toMatchObject({ status: 'POSTED', rows: [{ reference: 'A-1' }, { reference: 'A-2' }, { reference: 'A-3' }], problems: [] });
  });

  it('gives invoices that age by their own dates, and are not sales or tax of the period', async () => {
    const { invoices } = await get('ar-invoices');
    expect(invoices.map((i: Record<string, string>) => [i.invoiceNumber, i.invoiceDate, i.originalDate, i.dueDate, i.open, i.status]).sort()).toEqual([
      ['A-1', DAY, '2026-10-15', '2026-11-14', '100.0000', 'POSTED'], ['A-2', DAY, '2026-11-20', '2026-12-05', '200.0000', 'POSTED'], ['A-3', DAY, '2026-11-21', '2026-12-21', '50.0000', 'POSTED'],
    ]);
    expect((await get('customers/sales?from=2026-11-01&to=2026-12-31')).rows).toEqual([]);
    expect((await get('customers/sales-by-item?from=2026-11-01&to=2026-12-31')).rows).toEqual([]);
    const tax = await get('tax-summary?dateFrom=2026-11-01&dateTo=2026-12-31');
    expect(JSON.stringify(tax)).not.toMatch(/380|"100\.0000"/);
    const rec = await get(`ar-ap-reconciliation?asOfDate=${DAY}`);
    expect(rec.ar).toMatchObject({ otherEntries: [], unexplained: '0.0000' });
    // The number is taken now.
    expect((await load('CUSTOMER_INVOICES', ['C1,a-1,2026-10-15,,,,100'])).body.problems[0].code).toBe('opening_invoice_used');
  });

  it('loads what suppliers are owed', async () => {
    const posted = await loadAndPost('SUPPLIER_INVOICES', 'S1,F-9,2026-11-02,2026-12-02,,,80');
    expect(await lines(posted.journals[0].id)).toEqual([{ code: '2100', dt: null, ct: 80, df: 0, cf: 80 }, { code: '3900', dt: 80, ct: null, df: 80, cf: 0 }]);
    const { invoices } = await get('ap-invoices');
    expect(invoices).toEqual([expect.objectContaining({ invoiceNumber: 'F-9', supplierReference: 'F-9', originalDate: '2026-11-02', open: '80.0000' })]);
    expect((await get('suppliers/purchases?from=2026-11-01&to=2026-12-31')).rows).toEqual([]);
    expect((await get(`ar-ap-reconciliation?asOfDate=${DAY}`)).ap).toMatchObject({ otherEntries: [], unexplained: '0.0000' });
  });

  it('loads credit balances with the invoices: money on the account, never cash, to use or refund later', async () => {
    const loaded = await load('CUSTOMER_INVOICES', ['C1,B-1,2026-11-10,,EUR,1.1,100', 'C1,ADV-1,2026-11-12,,EUR,1.2,-30', 'C1,ADV-2,2026-11-13,,,,(40)']);
    expect(loaded.status).toBe(201);
    expect(loaded.body.total).toBe('34.0000');
    expect(loaded.body.rows[1]).toMatchObject({ reference: 'ADV-1', date: '2026-11-12', dueDate: null, amount: '-30.0000', total: '-36.0000' });
    const before = await clearing();
    const posted = await post(loaded.body.batchId);
    expect(posted.body).toMatchObject({ status: 'POSTED', total: '34.0000' });
    const [eur, usd] = posted.body.journals;
    expect(await lines(eur.id)).toEqual([
      { code: '1100', dt: 100, ct: null, df: 110, cf: 0 }, { code: '1100', dt: null, ct: 30, df: 0, cf: 36 },
      { code: '3900', dt: null, ct: 100, df: 0, cf: 110 }, { code: '3900', dt: 30, ct: null, df: 36, cf: 0 },
    ]);
    expect(await lines(usd.id)).toEqual([{ code: '1100', dt: null, ct: 40, df: 0, cf: 40 }, { code: '3900', dt: 40, ct: null, df: 40, cf: 0 }]);
    expect(Number(await clearing())).toBe(Number(before) - 34);

    const { receipts } = await get('ar-receipts');
    const credit = (number: string) => receipts.find((r: { number: string }) => r.number === number);
    expect(credit('ADV-1')).toMatchObject({
      date: DAY, amount: '30.0000', unapplied: '30.0000', paymentMethod: 'OPENING_BALANCE', reference: 'Opening balance: credit of 2026-11-12', cashAccount: null, cheque: null, allocations: [],
    });
    // Nobody is told of cash received, and there is no receipt to send.
    expect((await data.owner.query('SELECT 1 FROM outbox_event WHERE aggregate_id = $1', [credit('ADV-1').id])).rows).toEqual([]);
    expect((await call(app, 'POST', `/entities/${T.entityId}/ar-receipts/${credit('ADV-1').id}/email`, { token: admin.token, body: { language: 'en' } })).body.code).toBe('receipt_email_opening');
    expect((await get(`ar-ap-reconciliation?asOfDate=${DAY}`)).ar).toMatchObject({ otherEntries: [], unexplained: '0.0000' });
    const owed = async () => Object.fromEntries((await get(`customers/ageing?asOf=${DAY}`)).rows.map((r: { currency: string; total: string }) => [r.currency, r.total]));
    expect(await owed()).toEqual({ EUR: '320.0000', USD: '60.0000' });

    // Used on the opening invoice like any other money on the account.
    const invoice = (await get('ar-invoices')).invoices.find((i: { invoiceNumber: string }) => i.invoiceNumber === 'A-1');
    const used = await call(app, 'POST', `/entities/${T.entityId}/ar-applications`, {
      token: admin.token, body: { sourceType: 'SETTLEMENT', sourceId: credit('ADV-2').id, invoiceId: invoice.id, amount: '25', date: '2026-12-01', idempotencyKey: randomUUID() },
    });
    expect(used.status).toBe(201);
    expect((await get('ar-invoices')).invoices.find((i: { id: string }) => i.id === invoice.id).open).toBe('75.0000');
    expect((await get(`ar-receipts/${credit('ADV-2').id}`)).unapplied).toBe('15.0000');
    // The rest is paid back: the only cash that ever moved.
    const bank = (await data.owner.query(
      `INSERT INTO cash_account (tenant_id, legal_entity_id, code, name, account_type, currency, gl_account_id) VALUES ($1, $2, 'BANK', 'Bank', 'BANK', 'USD', $3) RETURNING id`,
      [T.tenantId, T.entityId, acc.bank]
    )).rows[0].id;
    const refund = await call(app, 'POST', `/entities/${T.entityId}/ar-refunds`, {
      token: admin.token, body: { sourceType: 'SETTLEMENT', sourceId: credit('ADV-2').id, cashAccountId: bank, refundNumber: 'RF-1', date: '2026-12-02', amount: '15', idempotencyKey: randomUUID() },
    });
    expect(refund.status).toBe(201);
    expect((await get(`ar-receipts/${credit('ADV-2').id}`)).unapplied).toBe('0.0000');
    expect((await get(`cash-accounts/${bank}/activity`)).entries).toEqual([expect.objectContaining({ kind: 'refund_out', number: 'RF-1', amount: '15.0000' })]);
    expect((await get('ar-ap-reconciliation?asOfDate=2026-12-31')).ar).toMatchObject({ otherEntries: [], unexplained: '0.0000' });
    // The number is taken now, in any case.
    expect((await load('CUSTOMER_INVOICES', ['C1,adv-1,2026-10-15,,,,-1'])).body.problems[0].code).toBe('opening_credit_used');
  });

  it('loads what a supplier owes back, one number per payment', async () => {
    const other = await load('SUPPLIER_INVOICES', ['S1,P-1,2026-11-02,,,,-10', 'S2,P-1,2026-11-03,,,,-5']);
    expect(other.body.problems.map((p: { line: number; code: string }) => [p.line, p.code])).toEqual([[3, 'opening_credit_used']]);
    const posted = await loadAndPost('SUPPLIER_INVOICES', 'S1,P-1,2026-11-02,,,,-10');
    expect(posted.total).toBe('-10.0000');
    expect(await lines(posted.journals[0].id)).toEqual([{ code: '2100', dt: 10, ct: null, df: 10, cf: 0 }, { code: '3900', dt: null, ct: 10, df: 0, cf: 10 }]);
    expect((await get('ap-payments')).payments).toEqual([expect.objectContaining({ number: 'P-1', unapplied: '10.0000', paymentMethod: 'OPENING_BALANCE', cashAccount: null })]);
    expect((await get(`ar-ap-reconciliation?asOfDate=${DAY}`)).ap).toMatchObject({ otherEntries: [], unexplained: '0.0000' });
  });

  it('loads stock at its value, once per item and warehouse', async () => {
    // Loaded twice as drafts: the second is refused when posted.
    const twin = await load('STOCK', ['FLOUR,MAIN,1,1']);
    const posted = await loadAndPost('STOCK', 'FLOUR,MAIN,3,10', 'SUGAR,MAIN,4,0');
    expect(await lines(posted.journals[0].id)).toEqual([{ code: '1300', dt: 10, ct: null, df: 10, cf: 0 }, { code: '3900', dt: null, ct: 10, df: 0, cf: 10 }]);
    const refused = await post(twin.body.batchId);
    expect(refused.status).toBe(400);
    expect(refused.body.problems[0].code).toBe('opening_stock_moved');
    expect((await call(app, 'DELETE', path(`/${twin.body.batchId}`), { token: loader.token })).status).toBe(204);
    const stock = (await data.owner.query(
      `SELECT i.code, s.on_hand_quantity::float AS q, s.stock_value::float AS v FROM inventory_stock s JOIN item i ON i.id = s.item_id WHERE i.legal_entity_id = $1 ORDER BY i.code`, [T.entityId])).rows;
    expect(stock).toEqual([{ code: 'FLOUR', q: 3, v: 10 }, { code: 'SUGAR', q: 4, v: 0 }]);
    expect(await get(`inventory-reconciliation?asOfDate=${DAY}`)).toMatchObject({ stockValue: '10.0000', difference: '0.0000', otherEntries: [], unexplained: '0.0000' });
  });

  it('loads assets with their past depreciation, and depreciates what is left over the life left', async () => {
    // FA-1: 60 months from 2024-12: 24 gone by November 2026, 36 left; 5400 left to depreciate (150 a month).
    const posted = await loadAndPost('ASSETS',
      'FA-1,Van,VAN,2024-12-01,,9000,3600,0,', 'FA-2,Press,PRESS,2024-01-01,,1000,400,100,500', 'FA-3,Done,VAN,2015-01-01,,700,700,0,', 'FA-4,Laptop,IT,2026-06-01,,3600,1000,0,');
    expect(await lines(posted.journals[0].id)).toEqual([
      { code: '1500', dt: 14300, ct: null, df: 14300, cf: 0 }, { code: '1590', dt: null, ct: 5700, df: 0, cf: 5700 }, { code: '3900', dt: null, ct: 8600, df: 0, cf: 8600 },
    ]);
    const assets = Object.fromEntries((await get('assets')).assets.map((a: Asset) => [a.asset_number, a]));
    expect(assets['FA-1']).toMatchObject({ accumulated_depreciation: '3600.0000', current_book_value: '5400.0000', status: 'ACTIVE' });
    const reconciled = async (asOf: string) => {
      const rec = await get(`asset-reconciliation?asOfDate=${asOf}`);
      for (const side of [rec.cost, rec.accumulated]) expect(side).toMatchObject({ difference: '0.0000', otherEntries: [], unexplained: '0.0000' });
      return rec;
    };
    expect(await reconciled(DAY)).toMatchObject({ assetCount: 4, netBookValue: { register: '8600.0000', ledger: '8600.0000' } });
    expect(await reconciled('2026-11-29')).toMatchObject({ assetCount: 0 });

    const run = async (runDate: string) => call(app, 'POST', `/entities/${T.entityId}/depreciation-runs`, { token: admin.token, body: { runDate, idempotencyKey: randomUUID() } });
    // The opening already holds November.
    expect((await run(DAY)).body.lines).toEqual([]);
    const press = await call(app, 'PUT', `/entities/${T.entityId}/assets/${assets['FA-2'].id}/usage/${T.periodId}`, { token: admin.token, body: { units: 50 } });
    expect(press.status).toBe(200);
    const december = await run('2026-12-31');
    const charged = Object.fromEntries(december.body.lines.map((l: { assetId: string; amount: string }) => [l.assetId, Number(l.amount)]));
    expect(charged[assets['FA-1'].id]).toBe(150);
    expect(charged[assets['FA-2'].id]).toBe(50);
    expect(charged[assets['FA-3'].id]).toBeUndefined();
    // Declining balance keeps its own schedule: 7 months of it, less the 1000 brought.
    let left = 3600;
    for (let m = 0; m < 7; m++) left = Math.round((left - Math.round((left * 2 / 36) * 100) / 100) * 100) / 100;
    expect(charged[assets['FA-4'].id]).toBeCloseTo(3600 - left - 1000, 2);
    await reconciled('2026-12-31');

    // Opening figures, never additions, in the window they were loaded in and the next.
    for (const from of ['2026-11-01', '2026-12-01']) {
      const { totals } = await get(`asset-schedule?fromDate=${from}&toDate=2026-12-31`);
      expect(totals).toMatchObject({ costOpening: '14300.0000', additions: '0.0000', costClosing: '14300.0000', depreciationOpening: '5700.0000', netBookValueOpening: '8600.0000' });
      expect(Number(totals.depreciationClosing)).toBeCloseTo(5700 + Number(totals.charge), 2);
    }
    expect((await get(`assets/${assets['FA-1'].id}`)).opening).toEqual({ date: DAY, accumulatedDepreciation: '3600.0000' });
    const early = await call(app, 'POST', `/entities/${T.entityId}/assets/${assets['FA-3'].id}/disposal`, { token: admin.token, body: { disposalDate: '2026-11-15', proceeds: 0, idempotencyKey: randomUUID() } });
    expect(early.body.code).toBe('asset_before_opening');
    expect((await load('ASSETS', ['fa-1,Van,VAN,2024-12-01,,9000,3600,0,'])).body.problems[0].code).toBe('asset_number_taken');
  });

  it('counts the life already gone when an opening asset is impaired before its first depreciation', async () => {
    const loaded = await load('ASSETS', ['FA-5,Truck,VAN,2024-12-01,,6000,2500,0,'], { openingDate: '2026-12-10' });
    expect((await post(loaded.body.batchId)).status).toBe(200);
    const truck = (await get('assets')).assets.find((a: Asset) => a.asset_number === 'FA-5');
    const impair = (kind: string, body: object) => call(app, 'POST', `/entities/${T.entityId}/assets/${truck.id}/${kind}`, { token: admin.token, body: { idempotencyKey: randomUUID(), reason: 'Market value', ...body } });
    expect((await impair('impairments', { impairmentDate: '2026-12-09', amount: 100 })).body.code).toBe('asset_before_opening');
    expect((await impair('impairments', { impairmentDate: '2026-12-12', amount: 700 })).status).toBe(201);
    const restart = (await data.owner.query('SELECT rebase_months, rebase_accumulated::float AS before FROM fixed_asset WHERE id = $1', [truck.id])).rows[0];
    expect(restart).toEqual({ rebase_months: 25, before: 2500 });
  });

  it('shows what the clearing account still holds', async () => {
    // Cr 380 invoices, Dr 80 supplier, Cr 34 invoice less credits, Cr 10 supplier credit, Cr 10 stock, Cr 8600 assets, Cr 3500 truck: capital is still to come in by journal.
    expect(await clearing()).toBe('-12454.0000');
  });
});
