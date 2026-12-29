import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { TestData, call, integrationEnabled, login, startApp, type TestTenant } from '../../test/fixtures.js';

describe.skipIf(!integrationEnabled)('AR/AP documents in a foreign currency', () => {
  let app: FastifyInstance;
  let data: TestData;
  let T: TestTenant;
  let alice: string; // enters documents
  let bob: string;   // approves them (not the creator)
  let bobId: string;
  const accounts: Record<string, string> = {};
  let customerId: string;
  let supplierId: string;
  let eurBank: string;
  let usdBank: string;

  beforeAll(async () => {
    app = await startApp();
    data = new TestData();
    T = await data.tenant('doc-fx');
    await data.currencies(T, 'EUR', 'LBP');
    alice = (await login(app, (await data.user('doc-fx-alice', { tenant: T, role: 'tenant_admin' })).email)).accessToken;
    const bobUser = await data.user('doc-fx-bob', { tenant: T, role: 'tenant_admin' });
    bobId = bobUser.id;
    bob = (await login(app, bobUser.email)).accessToken;
    const coa = (await data.owner.query(
      `INSERT INTO chart_of_accounts (legal_entity_id, name) VALUES ($1, 'Document FX test') RETURNING id`, [T.entityId]
    )).rows[0].id;
    for (const [code, type, balance] of [
      ['1010', 'ASSET', 'DEBIT'], ['1020', 'ASSET', 'DEBIT'], ['1100', 'ASSET', 'DEBIT'], ['2100', 'LIABILITY', 'CREDIT'],
      ['4000', 'REVENUE', 'CREDIT'], ['5000', 'EXPENSE', 'DEBIT'], ['4900', 'REVENUE', 'CREDIT'], ['5900', 'EXPENSE', 'DEBIT'],
    ] as const) {
      accounts[code] = (await data.owner.query(
        `INSERT INTO account (chart_of_accounts_id, code, name_en, name_ar, account_type, normal_balance, active_from)
         VALUES ($1, $2, $2, $2, $3, $4, '2026-01-01') RETURNING id`, [coa, code, type, balance]
      )).rows[0].id;
    }
    const post = async (path: string, body: object) => {
      const res = await call(app, 'POST', `/entities/${T.entityId}/${path}`, { token: alice, body });
      expect(res.status).toBe(201);
      return res.body.id as string;
    };
    customerId = await post('customers', { code: 'EU-C', name: 'Euro customer', currency: 'EUR', accountId: accounts['1100'] });
    supplierId = await post('suppliers', { code: 'EU-S', name: 'Euro supplier', currency: 'EUR', accountId: accounts['2100'] });
    eurBank = await post('cash-accounts', { code: 'BANK-EUR', name: 'Euro bank', accountType: 'BANK', currency: 'EUR', glAccountId: accounts['1010'] });
    usdBank = await post('cash-accounts', { code: 'BANK-USD', name: 'Dollar bank', accountType: 'BANK', currency: 'USD', glAccountId: accounts['1020'] });
  });

  afterAll(async () => {
    await data?.cleanup();
    await app?.close();
  });

  const arInvoice = (over: object = {}) => call(app, 'POST', `/entities/${T.entityId}/ar-invoices`, {
    token: alice,
    body: {
      customerId, invoiceNumber: `AR-${randomUUID().slice(0, 8)}`, invoiceDate: '2026-12-08', dueDate: '2027-01-08', currency: 'EUR',
      arAccountId: accounts['1100'], idempotencyKey: randomUUID(),
      lines: [{ unitPrice: 600, accountId: accounts['4000'] }, { unitPrice: 400, accountId: accounts['4000'] }],
      ...over,
    },
  });
  const apInvoice = (over: object = {}) => call(app, 'POST', `/entities/${T.entityId}/ap-invoices`, {
    token: alice,
    body: {
      supplierId, invoiceNumber: `AP-${randomUUID().slice(0, 8)}`, invoiceDate: '2026-12-08', dueDate: '2027-01-08', currency: 'EUR',
      apAccountId: accounts['2100'], idempotencyKey: randomUUID(), lines: [{ unitPrice: 1000, accountId: accounts['5000'] }],
      ...over,
    },
  });
  const postInvoice = (kind: 'ar' | 'ap', id: string, body?: object) =>
    call(app, 'POST', `/entities/${T.entityId}/${kind}-invoices/${id}/post`, { token: bob, ...(body ? { body } : {}) });
  const receipt = (invoiceId: string | null, amount: number, over: object = {}) => call(app, 'POST', `/entities/${T.entityId}/ar-receipts`, {
    token: alice,
    body: {
      customerId, receiptNumber: `R-${randomUUID().slice(0, 8)}`, receiptDate: '2026-12-20', currency: 'EUR', amount, paymentMethod: 'BANK',
      cashAccountId: eurBank, idempotencyKey: randomUUID(), allocations: invoiceId ? [{ invoiceId, amount }] : [], ...over,
    },
  });
  const payment = (invoiceId: string, amount: number, exchangeRate: number) => call(app, 'POST', `/entities/${T.entityId}/ap-payments`, {
    token: alice,
    body: {
      supplierId, paymentNumber: `P-${randomUUID().slice(0, 8)}`, paymentDate: '2026-12-20', currency: 'EUR', amount, paymentMethod: 'BANK',
      cashAccountId: eurBank, idempotencyKey: randomUUID(), allocations: [{ invoiceId, amount }], exchangeRate,
    },
  });
  /** The journal's lines: account code, side, document amount, functional amount, currency, rate. */
  const lines = async (journalId: string) => (await data.owner.query(
    `SELECT a.code, CASE WHEN l.debit_func > 0 THEN 'Dr' ELSE 'Cr' END AS side,
            COALESCE(l.debit_txn, l.credit_txn)::text AS txn, GREATEST(l.debit_func, l.credit_func)::text AS func,
            trim(l.currency) AS currency, l.exchange_rate::text AS rate
     FROM journal_line l JOIN account a ON a.id = l.account_id WHERE l.journal_id = $1 ORDER BY l.line_number`,
    [journalId]
  )).rows;

  let invoiceAt110: string;

  it('posts a EUR invoice at the rate the approver gives, valuing every line', async () => {
    const created = await arInvoice();
    expect(created.status).toBe(201);
    expect(created.body.exchangeRate).toBeNull();
    const missing = await postInvoice('ar', created.body.id);
    expect(missing.status).toBe(422);
    expect(missing.body).toEqual({
      error: 'Give the exchange rate of this EUR document: how much 1 EUR is in USD', missingRate: { fromCurrency: 'EUR', toCurrency: 'USD' },
      code: 'missing_rate', details: { currency: 'EUR', baseCurrency: 'USD' },
    });
    expect((await postInvoice('ar', created.body.id, { exchangeRate: 0 })).status).toBe(400);

    const posted = await postInvoice('ar', created.body.id, { exchangeRate: 1.1 });
    expect(posted.status).toBe(200);
    expect(posted.body.exchangeRate).toBe('1.10000000');
    expect(await lines(posted.body.journalId)).toEqual([
      { code: '1100', side: 'Dr', txn: '1000.000000', func: '1100.0000', currency: 'EUR', rate: '1.10000000' },
      { code: '4000', side: 'Cr', txn: '600.000000', func: '660.0000', currency: 'EUR', rate: '1.10000000' },
      { code: '4000', side: 'Cr', txn: '400.000000', func: '440.0000', currency: 'EUR', rate: '1.10000000' },
    ]);
    const header = (await data.owner.query('SELECT exchange_rate::text AS rate, total_func::text AS total_func FROM ar_invoice WHERE id = $1', [created.body.id])).rows[0];
    expect(header).toEqual({ rate: '1.10000000', total_func: '1100.0000' });
    invoiceAt110 = created.body.id;
  });

  it('takes a recorded rate in effect by the date, and keeps that rate from being deleted', async () => {
    const insertRate = async (rate: number, at: string) => (await data.owner.query(
      `INSERT INTO exchange_rate (tenant_id, from_currency, to_currency, rate_type, rate, effective_at, source)
       VALUES ($1, 'EUR', 'USD', 'SPOT', $2, $3, 'MANUAL') RETURNING id`, [T.tenantId, rate, at]
    )).rows[0].id as string;
    const recorded = await insertRate(1.08, '2026-12-01T00:00:00Z');
    const later = await insertRate(1.2, '2026-12-15T00:00:00Z');

    expect((await arInvoice({ exchangeRateId: later })).body.error).toBe("That rate applies from 2026-12-15, after the document's date");
    expect((await arInvoice({ exchangeRateId: recorded, exchangeRate: 1.09 })).body.error)
      .toBe('The rate given (1.09000000) is not the recorded rate (1.08000000)');
    const usd = await arInvoice({ currency: 'USD', exchangeRate: 1.08 });
    expect(usd.status).toBe(400);
    expect(usd.body.error).toBe('A USD document has exchange rate 1');

    // Recorded the other way round, it counts as 1 over it.
    const usdEur = (await data.owner.query(
      `INSERT INTO exchange_rate (tenant_id, from_currency, to_currency, rate_type, rate, effective_at, source)
       VALUES ($1, 'USD', 'EUR', 'SPOT', 0.9, '2026-12-01T00:00:00Z', 'MANUAL') RETURNING id`, [T.tenantId]
    )).rows[0].id as string;
    // Rounded to 8 decimals, as drafts had it before rates kept more, it is still that rate.
    expect((await arInvoice({ exchangeRateId: usdEur, exchangeRate: '1.11111111' })).body.exchangeRate).toBe('1.11111111111');
    expect((await arInvoice({ exchangeRateId: usdEur, exchangeRate: '1.11111112' })).body.code).toBe('rate_mismatch');
    expect((await arInvoice({ exchangeRateId: usdEur, exchangeRate: 0.9 })).body.code).toBe('rate_mismatch');

    const created = await arInvoice({ exchangeRateId: recorded });
    expect(created.status).toBe(201);
    expect(created.body.exchangeRate).toBe('1.08000000');
    const posted = await postInvoice('ar', created.body.id);
    expect(posted.body.exchangeRate).toBe('1.08000000');
    // The approver can't post it at another rate than the one stated.
    const other = await arInvoice({ exchangeRate: 1.08 });
    expect((await postInvoice('ar', other.body.id, { exchangeRate: 1.2 })).body.error).toBe("This invoice's exchange rate is 1.08000000, not 1.20000000");

    const deleted = await call(app, 'DELETE', `/exchange-rates/${recorded}`, { token: alice });
    expect(deleted.status).toBe(409);
    expect((await call(app, 'DELETE', `/exchange-rates/${later}`, { token: alice })).status).toBe(204);
  });

  it('values Lebanese pounds to the cent at the dollar rate', async () => {
    const usdLbp = (await data.owner.query(
      `INSERT INTO exchange_rate (tenant_id, from_currency, to_currency, rate_type, rate, effective_at, source)
       VALUES ($1, 'USD', 'LBP', 'SPOT', 89500, '2026-12-01T00:00:00Z', 'MANUAL') RETURNING id`, [T.tenantId]
    )).rows[0].id as string;
    for (const [amount, dollars] of [[49_672_500, '555.0000'], [89_500_000_000, '1000000.0000']] as const) {
      const made = await arInvoice({ currency: 'LBP', exchangeRateId: usdLbp, lines: [{ unitPrice: amount, accountId: accounts['4000'] }] });
      expect(made.body.exchangeRate).toBe('0.0000111731843575');
      const posted = await postInvoice('ar', made.body.id);
      expect(posted.status).toBe(200);
      expect((await lines(posted.body.journalId)).map((l) => [l.side, l.func, l.rate])).toEqual([
        ['Dr', dollars, '0.0000111731843575'], ['Cr', dollars, '0.0000111731843575'],
      ]);
    }
  });

  it('refuses a receipt into a cash account of another currency, or against an unposted invoice', async () => {
    const wrongBank = await receipt(invoiceAt110, 1000, { cashAccountId: usdBank, exchangeRate: 1.12 });
    expect(wrongBank.status).toBe(400);
    expect(wrongBank.body.error).toBe('Cash account BANK-USD is in USD, not EUR');
    const draft = await arInvoice({ exchangeRate: 1.1 });
    const unposted = await receipt(draft.body.id, 100, { exchangeRate: 1.1 });
    expect(unposted.status).toBe(400);
    expect(unposted.body.error).toMatch(/is draft: only a posted, unpaid invoice is settled/);
    expect((await receipt(null, 100)).status).toBe(422); // no rate
  });

  it('realizes the gain of a receipt at a higher rate, once the accounts for it are set', async () => {
    const refused = await receipt(invoiceAt110, 1000, { exchangeRate: 1.12 });
    expect(refused.status).toBe(422);
    expect(refused.body.missingRealizedFxAccounts).toBe(true);
    // Nothing of the refused receipt stays.
    expect((await data.owner.query('SELECT status, paid_amount::text AS paid FROM ar_invoice WHERE id = $1', [invoiceAt110])).rows[0])
      .toEqual({ status: 'POSTED', paid: '0.0000' });
    expect((await data.owner.query('SELECT count(*)::int AS n FROM ar_receipt WHERE customer_id = $1', [customerId])).rows[0].n).toBe(0);

    const notPl = await call(app, 'PUT', `/entities/${T.entityId}/fx-realized-accounts`, {
      token: alice, body: { gainAccountId: accounts['1010'], lossAccountId: accounts['5900'] },
    });
    expect(notPl.status).toBe(400);
    expect(notPl.body.error).toBe('The realized FX gain account 1010 must be a revenue or expense account');
    const set = await call(app, 'PUT', `/entities/${T.entityId}/fx-realized-accounts`, {
      token: alice, body: { gainAccountId: accounts['4900'], lossAccountId: accounts['5900'] },
    });
    expect(set.status).toBe(200);
    expect((await call(app, 'GET', `/entities/${T.entityId}/fx-realized-accounts`, { token: bob })).body)
      .toMatchObject({ gainAccountId: accounts['4900'], lossAccountId: accounts['5900'] });

    const res = await receipt(invoiceAt110, 1000, { exchangeRate: 1.12 });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ exchangeRate: '1.12000000', realizedFx: '20.0000' });
    expect(await lines(res.body.journalId)).toEqual([
      { code: '1010', side: 'Dr', txn: '1000.000000', func: '1120.0000', currency: 'EUR', rate: '1.12000000' },
      { code: '1100', side: 'Cr', txn: '1000.000000', func: '1100.0000', currency: 'EUR', rate: '1.10000000' },
      { code: '4900', side: 'Cr', txn: null, func: '20.0000', currency: 'USD', rate: '1.00000000' },
    ]);
    expect((await data.owner.query('SELECT status FROM ar_invoice WHERE id = $1', [invoiceAt110])).rows[0].status).toBe('PAID');
  });

  it('relieves exactly what is left of a payable over two payments, realizing a gain then a loss', async () => {
    const created = await apInvoice({ exchangeRate: 1.10003 });
    const posted = await postInvoice('ap', created.body.id);
    expect(posted.status).toBe(200);
    expect(await lines(posted.body.journalId)).toEqual([
      { code: '5000', side: 'Dr', txn: '1000.000000', func: '1100.0300', currency: 'EUR', rate: '1.10003000' },
      { code: '2100', side: 'Cr', txn: '1000.000000', func: '1100.0300', currency: 'EUR', rate: '1.10003000' },
    ]);

    const first = await payment(created.body.id, 500, 1.1);
    expect(first.status).toBe(201);
    expect(first.body.realizedFx).toBe('0.0150'); // paid 550.0000 for 550.0150 owed
    const second = await payment(created.body.id, 500, 1.2);
    expect(second.status).toBe(201);
    expect(second.body.realizedFx).toBe('-49.9850'); // paid 600.0000 for the 550.0150 left
    expect(await lines(second.body.journalId)).toEqual([
      { code: '1010', side: 'Cr', txn: '500.000000', func: '600.0000', currency: 'EUR', rate: '1.20000000' },
      { code: '2100', side: 'Dr', txn: '500.000000', func: '550.0150', currency: 'EUR', rate: '1.10003000' },
      { code: '5900', side: 'Dr', txn: null, func: '49.9850', currency: 'USD', rate: '1.00000000' },
    ]);
    // The payable is clear in both currencies.
    const payable = (await data.owner.query(
      `SELECT COALESCE(SUM(COALESCE(l.credit_txn, 0) - COALESCE(l.debit_txn, 0)), 0)::text AS txn,
              COALESCE(SUM(l.credit_func - l.debit_func), 0)::text AS func
       FROM journal_line l WHERE l.account_id = $1`, [accounts['2100']]
    )).rows[0];
    expect(payable).toEqual({ txn: '0.000000', func: '0.0000' });
  });

  it('lists invoices, receipts, payments and cash accounts for the screens', async () => {
    const get = async (path: string) => {
      const res = await call(app, 'GET', `/entities/${T.entityId}/${path}`, { token: bob });
      expect(res.status).toBe(200);
      return res.body;
    };
    const all = await get('ar-invoices?limit=200');
    expect(all.invoices.length).toBeGreaterThanOrEqual(4);
    const paid = all.invoices.find((i: { id: string }) => i.id === invoiceAt110);
    expect(paid).toMatchObject({
      partyId: customerId, partyName: 'Euro customer', currency: 'EUR', total: '1000.0000', paid: '1000.0000', open: '0.0000',
      status: 'PAID', exchangeRate: '1.10000000', totalFunc: '1100.0000',
    });
    // Open invoices only: posted and not fully paid (for allocating a receipt).
    const open = await get(`ar-invoices?open=true&partyId=${customerId}&currency=EUR`);
    expect(open.invoices.every((i: { status: string; open: string }) => i.status === 'POSTED' && Number(i.open) > 0)).toBe(true);
    expect(open.invoices.some((i: { id: string }) => i.id === invoiceAt110)).toBe(false);

    // Each invoice says how many files back it; the list can show those with files or those still without.
    expect(paid.fileCount).toBe(0);
    await data.owner.query(
      `INSERT INTO attachment (tenant_id, legal_entity_id, owner_type, owner_id, file_name, file_size, mime_type, storage_key, checksum, uploaded_by)
       VALUES ($1, $2, 'ar_invoice', $3, 'order.pdf', 10, 'application/pdf', $4, repeat('d', 64), $5)`,
      [T.tenantId, T.entityId, invoiceAt110, `${T.tenantId}/doc-fx/order.pdf`, bobId]);
    const withFiles = await get('ar-invoices?files=with&limit=200');
    expect(withFiles.invoices.map((i: { id: string; fileCount: number }) => [i.id, i.fileCount])).toEqual([[invoiceAt110, 1]]);
    const without = await get('ar-invoices?files=without&limit=200');
    expect(without.invoices.length).toBe(all.invoices.length - 1);
    expect(without.invoices.some((i: { id: string }) => i.id === invoiceAt110)).toBe(false);
    await data.owner.query(`DELETE FROM attachment WHERE owner_id = $1`, [invoiceAt110]);

    // Booked invoices dated in a range (what the close checklist counts): drafts and other dates left out.
    const booked = await get(`ar-invoices?booked=true&from=${paid.invoiceDate}&to=${paid.invoiceDate}&limit=200`);
    expect(booked.invoices.length).toBeGreaterThan(0);
    expect(booked.invoices.every((i: { status: string; invoiceDate: string }) => i.status !== 'DRAFT' && i.invoiceDate === paid.invoiceDate)).toBe(true);
    expect(booked.invoices.some((i: { id: string }) => i.id === invoiceAt110)).toBe(true);
    expect((await get('ar-invoices?from=2999-01-01')).invoices).toEqual([]);

    // Pages without gaps or repeats.
    const seen: string[] = [];
    let cursor: string | null = null;
    do {
      const page: { invoices: Array<{ id: string }>; nextCursor: string | null } = await get(`ar-invoices?limit=2${cursor ? `&cursor=${cursor}` : ''}`);
      seen.push(...page.invoices.map((i) => i.id));
      cursor = page.nextCursor;
    } while (cursor);
    expect(seen).toEqual(all.invoices.map((i: { id: string }) => i.id));

    const detail = await get(`ar-invoices/${invoiceAt110}`);
    expect(detail.lines).toEqual([
      { lineNumber: 1, description: null, quantity: '1.000000', unitPrice: '600.0000', taxAmount: '0.0000', lineTotal: '600.0000', accountId: accounts['4000'],
        account: { code: '4000', name: '4000', nameAr: '4000' } },
      { lineNumber: 2, description: null, quantity: '1.000000', unitPrice: '400.0000', taxAmount: '0.0000', lineTotal: '400.0000', accountId: accounts['4000'],
        account: { code: '4000', name: '4000', nameAr: '4000' } },
    ]);
    expect(detail.settlements).toHaveLength(1);
    expect(detail.settlements[0]).toMatchObject({ amount: '1000.0000', settledFunc: '1100.0000', realizedFx: '20.0000' });

    const receipts = await get('ar-receipts');
    expect(receipts.receipts[0]).toMatchObject({
      partyName: 'Euro customer', currency: 'EUR', amount: '1000.0000', unapplied: '0.0000', exchangeRate: '1.12000000', realizedFx: '20.0000',
    });
    expect(receipts.receipts[0].allocations).toEqual([
      { invoiceId: invoiceAt110, invoiceNumber: paid.invoiceNumber, amount: '1000.0000', realizedFx: '20.0000' },
    ]);
    const payments = await get('ap-payments');
    expect(payments.payments.map((p: { realizedFx: string }) => p.realizedFx)).toEqual(['-49.9850', '0.0150']);
    // Payments say how many files back them, and can be listed with or without.
    const advised = payments.payments[0].id as string;
    expect(payments.payments.map((p: { fileCount: number }) => p.fileCount)).toEqual([0, 0]);
    await data.owner.query(
      `INSERT INTO attachment (tenant_id, legal_entity_id, owner_type, owner_id, file_name, file_size, mime_type, storage_key, checksum, uploaded_by)
       VALUES ($1, $2, 'ap_payment', $3, 'advice.pdf', 10, 'application/pdf', $4, repeat('f', 64), $5)`,
      [T.tenantId, T.entityId, advised, `${T.tenantId}/doc-fx/advice.pdf`, bobId]);
    expect((await get('ap-payments?files=with')).payments.map((p: { id: string; fileCount: number }) => [p.id, p.fileCount])).toEqual([[advised, 1]]);
    expect((await get('ap-payments?files=without')).payments.map((p: { id: string }) => p.id)).toEqual([payments.payments[1].id]);
    await data.owner.query('DELETE FROM attachment WHERE owner_id = $1', [advised]);
    expect((await get('cash-accounts')).cashAccounts.map((c: { code: string; currency: string }) => [c.code, c.currency]))
      .toEqual([['BANK-EUR', 'EUR'], ['BANK-USD', 'USD']]);
    expect((await call(app, 'GET', `/entities/${T.entityId}/ar-invoices/${randomUUID()}`, { token: bob })).status).toBe(404);
  });

  it('refuses a number already used with 409, and a reader without the permission', async () => {
    const first = await arInvoice({ invoiceNumber: 'DUP-1', exchangeRate: 1.1 });
    expect(first.status).toBe(201);
    const again = await arInvoice({ invoiceNumber: 'DUP-1', exchangeRate: 1.1 });
    expect(again.status).toBe(409);
    expect(again.body.error).toBe('That invoice number is already used');
    const procurement = (await login(app, (await data.user('doc-fx-procurement', { tenant: T, role: 'procurement_officer' })).email)).accessToken;
    expect((await call(app, 'GET', `/entities/${T.entityId}/ar-invoices`, { token: procurement })).status).toBe(403);
    expect((await call(app, 'GET', `/entities/${T.entityId}/cash-accounts`, { token: procurement })).status).toBe(403);
  });
});
