import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { TestData, call, integrationEnabled, login, startApp, type TestTenant } from '../../test/fixtures.js';
import { ageBands, ageBucket, ageInDays, ageing, bandIndex, byBand, statementEntries } from './party-statement.js';
import { ageingTotals, type AgeingRow } from './party-ageing.js';

describe('statement arithmetic', () => {
  it('runs the balance in date order, invoices before receipts on the same day', () => {
    const { entries, closing } = statementEntries('40', [
      { type: 'RECEIPT', id: 'r', number: 'R-1', date: '2026-12-10', invoiced: 0, paid: '30' },
      { type: 'INVOICE', id: 'i', number: 'I-2', date: '2026-12-10', dueDate: '2026-12-31', invoiced: '200', paid: 0 },
      { type: 'INVOICE', id: 'h', number: 'I-1', date: '2026-12-02', dueDate: '2026-12-31', invoiced: '5.5', paid: 0 },
    ]);
    expect(entries.map((e) => [e.number, e.balance])).toEqual([['I-1', '45.5000'], ['I-2', '245.5000'], ['R-1', '215.5000']]);
    expect(closing).toBe('215.5000');
    expect(statementEntries(0, []).closing).toBe('0.0000');
  });

  it('ages by days past due', () => {
    expect(ageBucket('2026-12-15', '2026-12-15')).toBe('current');
    expect(ageBucket('2026-12-31', '2026-12-15')).toBe('current');
    expect(ageBucket('2026-12-14', '2026-12-15')).toBe('days1to30');
    expect(ageBucket('2026-11-15', '2026-12-15')).toBe('days1to30');
    expect(ageBucket('2026-11-14', '2026-12-15')).toBe('days31to60');
    expect(ageBucket('2026-10-16', '2026-12-15')).toBe('days31to60');
    expect(ageBucket('2026-10-15', '2026-12-15')).toBe('days61to90');
    expect(ageBucket('2026-09-16', '2026-12-15')).toBe('days61to90');
    expect(ageBucket('2026-09-15', '2026-12-15')).toBe('over90');
  });

  it('adds the ageing back to the closing balance, less cash not applied', () => {
    const a = ageing([{ dueDate: '2026-12-02', open: '40' }, { dueDate: '2026-12-31', open: '200' }], '210', '2026-12-15');
    expect(a).toEqual({
      current: '200.0000', days1to30: '40.0000', days31to60: '0.0000', days61to90: '0.0000', over90: '0.0000', unapplied: '30.0000', total: '210.0000',
    });
  });
});

describe('ageing totals', () => {
  it('adds rows up per currency, never across currencies', () => {
    const row = (currency: string, current: string, unapplied: string, total: string): AgeingRow => ({
      partyId: 'p', code: 'C', name: 'N', nameAr: null, currency,
      current, days1to30: '0', days31to60: '0', days61to90: '0', over90: '0', unapplied, total, byBand: [current, '1'],
    });
    expect(ageingTotals([row('USD', '10', '0', '10'), row('EUR', '5', '1', '4'), row('USD', '2.5', '0.5', '2')])).toEqual([
      { currency: 'EUR', current: '5.0000', days1to30: '0.0000', days31to60: '0.0000', days61to90: '0.0000', over90: '0.0000', unapplied: '1.0000', total: '4.0000', byBand: ['5.0000', '1.0000'] },
      { currency: 'USD', current: '12.5000', days1to30: '0.0000', days31to60: '0.0000', days61to90: '0.0000', over90: '0.0000', unapplied: '0.5000', total: '12.0000', byBand: ['12.5000', '2.0000'] },
    ]);
  });
});

describe('age bands', () => {
  it('by due date: not yet due, then the bands past due, then over the last edge', () => {
    expect(ageBands([30, 60, 90], 'DUE_DATE')).toEqual([
      { from: null, to: 0 }, { from: 1, to: 30 }, { from: 31, to: 60 }, { from: 61, to: 90 }, { from: 91, to: null },
    ]);
  });

  it('by invoice date: from the day it was issued', () => {
    const bands = ageBands([15, 45], 'INVOICE_DATE');
    expect(bands).toEqual([{ from: 0, to: 15 }, { from: 16, to: 45 }, { from: 46, to: null }]);
    expect([0, 15, 16, 45, 46, 400].map((d) => bandIndex(d, bands))).toEqual([0, 0, 1, 1, 2, 2]);
  });

  it('counts days from the due date or the invoice date, and sums open amounts by band', () => {
    const invoice = { invoiceDate: '2026-11-01', dueDate: '2026-12-01' };
    expect(ageInDays(invoice, '2026-12-15', 'DUE_DATE')).toBe(14);
    expect(ageInDays(invoice, '2026-12-15', 'INVOICE_DATE')).toBe(44);
    const open = [{ ...invoice, open: '100' }, { invoiceDate: '2026-12-10', dueDate: '2027-01-09', open: '40.5' }];
    expect(byBand(open, '2026-12-15', 'DUE_DATE', ageBands([30], 'DUE_DATE'))).toEqual(['40.5000', '100.0000', '0.0000']);
    expect(byBand(open, '2026-12-15', 'INVOICE_DATE', ageBands([30], 'INVOICE_DATE'))).toEqual(['40.5000', '100.0000']);
  });
});

describe.skipIf(!integrationEnabled)('customer and supplier statements and ageing', () => {
  let app: FastifyInstance;
  let data: TestData;
  let T: TestTenant;
  let other: TestTenant;
  let preparer: string;
  let approver: string;
  let approverId: string;
  let outsider: string;
  const acc: Record<string, string> = {};
  let customerId: string;
  let supplierId: string;
  let bank: string;
  let firstReceipt: string;

  const statement = async (path: string, query: string, token = approver) =>
    call(app, 'GET', `/entities/${T.entityId}/${path}/statement?${query}`, { token });

  beforeAll(async () => {
    app = await startApp();
    data = new TestData();
    T = await data.tenant('statement');
    other = await data.tenant('statement-other');
    await data.currencies(T, 'EUR');
    preparer = (await login(app, (await data.user('st-preparer', { tenant: T, role: 'tenant_admin' })).email)).accessToken;
    const approverUser = await data.user('st-approver', { tenant: T, role: 'tenant_admin' });
    approverId = approverUser.id;
    approver = (await login(app, approverUser.email)).accessToken;
    outsider = (await login(app, (await data.user('st-outsider', { tenant: other, role: 'tenant_admin' })).email)).accessToken;

    const coa = (await data.owner.query(
      `INSERT INTO chart_of_accounts (legal_entity_id, name) VALUES ($1, 'Statement test') RETURNING id`, [T.entityId]
    )).rows[0].id;
    for (const [key, code, type, normal] of [
      ['bank', '1000', 'ASSET', 'DEBIT'], ['receivable', '1100', 'ASSET', 'DEBIT'], ['payable', '2100', 'LIABILITY', 'CREDIT'],
      ['revenue', '4000', 'REVENUE', 'CREDIT'], ['expense', '6000', 'EXPENSE', 'DEBIT'],
    ] as const) {
      acc[key] = (await data.owner.query(
        `INSERT INTO account (chart_of_accounts_id, code, name_en, name_ar, account_type, normal_balance, active_from)
         VALUES ($1, $2, $2, $2, $3, $4, '2026-01-01') RETURNING id`, [coa, code, type, normal]
      )).rows[0].id;
    }
    customerId = (await data.owner.query(
      `INSERT INTO customer (tenant_id, legal_entity_id, code, name, name_ar, tax_id, currency, account_id)
       VALUES ($1, $2, 'ST-C', 'Cedar Foods', 'أغذية الأرز', '998', 'USD', $3) RETURNING id`,
      [T.tenantId, T.entityId, acc.receivable]
    )).rows[0].id;
    supplierId = (await data.owner.query(
      `INSERT INTO supplier (tenant_id, legal_entity_id, code, name, account_id) VALUES ($1, $2, 'ST-S', 'Supplier', $3) RETURNING id`,
      [T.tenantId, T.entityId, acc.payable]
    )).rows[0].id;
    bank = (await call(app, 'POST', `/entities/${T.entityId}/cash-accounts`, {
      token: preparer, body: { code: 'USD-BANK', name: 'USD bank', accountType: 'BANK', currency: 'USD', glAccountId: acc.bank },
    })).body.id;

    const invoice = async (kind: 'ar' | 'ap', number: string, date: string, due: string, currency: string, amount: number, post = true) => {
      const created = await call(app, 'POST', `/entities/${T.entityId}/${kind}-invoices`, {
        token: preparer,
        body: {
          ...(kind === 'ar' ? { customerId, arAccountId: acc.receivable } : { supplierId, apAccountId: acc.payable }),
          invoiceNumber: number, invoiceDate: date, dueDate: due, currency,
          ...(currency === 'EUR' ? { exchangeRate: 1.1 } : {}), idempotencyKey: randomUUID(),
          lines: [{ quantity: 1, unitPrice: amount, accountId: kind === 'ar' ? acc.revenue : acc.expense }],
        },
      });
      expect(created.status).toBe(201);
      if (post) expect((await call(app, 'POST', `/entities/${T.entityId}/${kind}-invoices/${created.body.id}/post`, { token: approver, body: {} })).status).toBe(200);
      return created.body.id as string;
    };
    const receive = async (number: string, date: string, amount: number, allocations: Array<{ invoiceId: string; amount: number }>) => {
      const res = await call(app, 'POST', `/entities/${T.entityId}/ar-receipts`, {
        token: preparer,
        body: {
          customerId, receiptNumber: number, receiptDate: date, currency: 'USD', amount, paymentMethod: 'BANK_TRANSFER',
          cashAccountId: bank, reference: `REF-${number}`, allocations, idempotencyKey: randomUUID(),
        },
      });
      expect(res.status).toBe(201);
      return res.body.id as string;
    };

    const a = await invoice('ar', 'INV-A', '2026-12-01', '2026-12-02', 'USD', 100);
    firstReceipt = await receive('R-1', '2026-12-03', 60, [{ invoiceId: a, amount: 60 }]);
    await invoice('ar', 'INV-B', '2026-12-10', '2026-12-31', 'USD', 200);
    await receive('R-2', '2026-12-12', 30, []);
    await receive('R-3', '2026-12-20', 40, [{ invoiceId: a, amount: 40 }]);
    await invoice('ar', 'INV-EUR', '2026-12-04', '2026-12-31', 'EUR', 100);
    await invoice('ar', 'INV-DRAFT', '2026-12-05', '2026-12-31', 'USD', 999, false);
    await invoice('ap', 'BILL-1', '2026-12-08', '2026-12-20', 'USD', 40);
  });

  afterAll(async () => {
    await data?.cleanup();
    await app?.close();
  });

  it('brings the balance forward, runs it through the range, and ages what was open on the last day', async () => {
    const res = await statement(`customers/${customerId}`, 'from=2026-12-05&to=2026-12-15');
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      party: { name: 'Cedar Foods', nameAr: 'أغذية الأرز', taxId: '998' }, currency: 'USD', from: '2026-12-05', to: '2026-12-15',
      openingBalance: '40.0000', closingBalance: '210.0000', totals: { invoiced: '200.0000', paid: '30.0000' },
    });
    // The draft and the euro invoice are not on it; the receipt of the 20th comes after the last day.
    expect(res.body.entries.map((e: { type: string; number: string; balance: string }) => [e.type, e.number, e.balance]))
      .toEqual([['INVOICE', 'INV-B', '240.0000'], ['RECEIPT', 'R-2', '210.0000']]);
    expect(res.body.entries[1].reference).toBe('REF-R-2');
    // INV-A still had 40 open on the 15th, 13 days late: the receipt of the 20th doesn't count yet.
    expect(res.body.ageing).toEqual({
      current: '200.0000', days1to30: '40.0000', days31to60: '0.0000', days61to90: '0.0000', over90: '0.0000', unapplied: '30.0000', total: '210.0000',
    });
  });

  it('settles INV-A by the end of the month, leaving only the unapplied cash against INV-B', async () => {
    const res = await statement(`customers/${customerId}`, 'from=2026-12-01&to=2026-12-31');
    expect(res.body.openingBalance).toBe('0.0000');
    expect(res.body.entries.map((e: { number: string }) => e.number)).toEqual(['INV-A', 'R-1', 'INV-B', 'R-2', 'R-3']);
    expect(res.body.closingBalance).toBe('170.0000');
    expect(res.body.ageing).toMatchObject({ current: '200.0000', days1to30: '0.0000', unapplied: '30.0000', total: '170.0000' });
  });

  it('keeps each currency on its own statement', async () => {
    const res = await statement(`customers/${customerId}`, 'from=2026-12-01&to=2026-12-31&currency=eur');
    expect(res.body).toMatchObject({ currency: 'EUR', openingBalance: '0.0000', closingBalance: '100.0000' });
    expect(res.body.entries.map((e: { number: string }) => e.number)).toEqual(['INV-EUR']);
  });

  it('gives a supplier statement of what is owed to them', async () => {
    const res = await statement(`suppliers/${supplierId}`, 'from=2026-12-01&to=2026-12-31&currency=USD');
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ closingBalance: '40.0000', ageing: { days1to30: '40.0000', total: '40.0000' } });
    // And as a PDF, refused as the statement is.
    const pdf = await app.inject({ method: 'GET', url: `/api/v1/entities/${T.entityId}/suppliers/${supplierId}/statement/pdf?from=2026-12-01&to=2026-12-31&currency=USD&language=ar`, headers: { authorization: `Bearer ${approver}` } });
    expect(pdf.statusCode, pdf.body.slice(0, 200)).toBe(200);
    expect(pdf.headers['content-type']).toBe('application/pdf');
    expect(pdf.rawPayload.subarray(0, 5).toString()).toBe('%PDF-');
    const backwards = await app.inject({ method: 'GET', url: `/api/v1/entities/${T.entityId}/suppliers/${supplierId}/statement/pdf?from=2026-12-31&to=2026-12-01`, headers: { authorization: `Bearer ${approver}` } });
    expect(backwards.json()).toMatchObject({ code: 'statement_dates_order' });
  });

  it('ages every customer on a date, per currency, matching their statements', async () => {
    const res = await call(app, 'GET', `/entities/${T.entityId}/customers/ageing?asOf=2026-12-15`, { token: approver });
    expect(res.status).toBe(200);
    expect(res.body.asOf).toBe('2026-12-15');
    expect(res.body.rows).toEqual([
      expect.objectContaining({ partyId: customerId, code: 'ST-C', nameAr: 'أغذية الأرز', currency: 'EUR', current: '100.0000', total: '100.0000' }),
      expect.objectContaining({ partyId: customerId, currency: 'USD', current: '200.0000', days1to30: '40.0000', unapplied: '30.0000', total: '210.0000' }),
    ]);
    expect(res.body.totals.map((t: { currency: string; total: string }) => [t.currency, t.total])).toEqual([['EUR', '100.0000'], ['USD', '210.0000']]);

    // Before anything was invoiced there is nothing to age; one currency can be asked for.
    expect((await call(app, 'GET', `/entities/${T.entityId}/customers/ageing?asOf=2026-11-30`, { token: approver })).body.rows).toEqual([]);
    const usd = await call(app, 'GET', `/entities/${T.entityId}/customers/ageing?asOf=2026-12-31&currency=usd`, { token: approver });
    expect(usd.body.rows.map((r: { currency: string; total: string }) => [r.currency, r.total])).toEqual([['USD', '170.0000']]);

    const suppliers = await call(app, 'GET', `/entities/${T.entityId}/suppliers/ageing?asOf=2026-12-31`, { token: approver });
    expect(suppliers.body.rows).toEqual([expect.objectContaining({ partyId: supplierId, currency: 'USD', days1to30: '40.0000', total: '40.0000', hold: null })]);
    // A party on hold says so, with the reason.
    await data.owner.query(
      `UPDATE supplier SET payment_hold = true, payment_hold_reason = 'Disputed delivery', payment_hold_by = $2, payment_hold_at = now() WHERE id = $1`,
      [supplierId, approverId]);
    const held = await call(app, 'GET', `/entities/${T.entityId}/suppliers/ageing?asOf=2026-12-31`, { token: approver });
    expect(held.body.rows[0].hold).toBe('Disputed delivery');
    await data.owner.query('UPDATE supplier SET payment_hold = false, payment_hold_reason = NULL, payment_hold_by = NULL, payment_hold_at = NULL WHERE id = $1', [supplierId]);
    expect((await call(app, 'GET', `/entities/${T.entityId}/customers/ageing`, { token: outsider })).status).toBeGreaterThanOrEqual(403);
  });

  it('ages by invoice date or due date in the bands asked for, and lists a party\'s open invoices', async () => {
    // On 12-15: INV-A (issued 12-01, due 12-02) has 40 open; INV-B (issued 12-10, due 12-31) 200; R-2's 30 is not applied.
    const byDue = await call(app, 'GET', `/entities/${T.entityId}/customers/ageing?asOf=2026-12-15&currency=USD&bands=10,20`, { token: approver });
    expect(byDue.status).toBe(200);
    expect(byDue.body).toMatchObject({ basis: 'DUE_DATE', bands: [{ from: null, to: 0 }, { from: 1, to: 10 }, { from: 11, to: 20 }, { from: 21, to: null }] });
    expect(byDue.body.rows[0]).toMatchObject({ days1to30: '40.0000', byBand: ['200.0000', '0.0000', '40.0000', '0.0000'] });
    expect(byDue.body.totals[0].byBand).toEqual(['200.0000', '0.0000', '40.0000', '0.0000']);

    const byIssue = await call(app, 'GET', `/entities/${T.entityId}/customers/ageing?asOf=2026-12-15&currency=USD&basis=INVOICE_DATE&bands=7`, { token: approver });
    expect(byIssue.body.bands).toEqual([{ from: 0, to: 7 }, { from: 8, to: null }]);
    expect(byIssue.body.rows[0].byBand).toEqual(['200.0000', '40.0000']);

    const detail = await call(app, 'GET', `/entities/${T.entityId}/customers/ageing/invoices?asOf=2026-12-15&partyId=${customerId}&bands=10,20`, { token: approver });
    expect(detail.status).toBe(200);
    expect(detail.body.party).toMatchObject({ id: customerId, code: 'ST-C', nameAr: 'أغذية الأرز' });
    expect(detail.body.invoices.map((i: { invoiceNumber: string; currency: string; open: string; days: number; band: number }) => [i.invoiceNumber, i.currency, i.open, i.days, i.band])).toEqual([
      ['INV-EUR', 'EUR', '100.0000', -16, 0],
      ['INV-A', 'USD', '40.0000', 13, 2],
      ['INV-B', 'USD', '200.0000', -16, 0],
    ]);

    const bad = await call(app, 'GET', `/entities/${T.entityId}/customers/ageing?bands=60,30`, { token: approver });
    expect(bad.status).toBe(400);
    expect(bad.body).toMatchObject({ code: 'validation_age_bands' });
    const stranger = await call(app, 'GET', `/entities/${T.entityId}/suppliers/ageing/invoices?partyId=${customerId}`, { token: approver });
    expect(stranger.status).toBe(404);
    expect(stranger.body).toMatchObject({ code: 'supplier_not_found' });
  });

  it('reads one receipt with what it settled, for its voucher', async () => {
    const res = await call(app, 'GET', `/entities/${T.entityId}/ar-receipts/${firstReceipt}`, { token: approver });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      id: firstReceipt, number: 'R-1', partyId: customerId, partyName: 'Cedar Foods', date: '2026-12-03', currency: 'USD',
      amount: '60.0000', unapplied: '0.0000', paymentMethod: 'BANK_TRANSFER', reference: 'REF-R-1',
      allocations: [expect.objectContaining({ invoiceNumber: 'INV-A', amount: '60.0000' })],
    });
    expect((await call(app, 'GET', `/entities/${T.entityId}/ar-receipts/${randomUUID()}`, { token: approver })).status).toBe(404);
    expect((await call(app, 'GET', `/entities/${T.entityId}/ap-payments/${firstReceipt}`, { token: approver })).status).toBe(404);
    expect((await call(app, 'GET', `/entities/${T.entityId}/ar-receipts/${firstReceipt}`, { token: outsider })).status).toBeGreaterThanOrEqual(403);
  });

  it('refuses a range that ends before it starts, and another tenant', async () => {
    expect((await statement(`customers/${customerId}`, 'from=2026-12-15&to=2026-12-01')).status).toBe(400);
    expect((await statement(`customers/${customerId}`, 'from=2026-12-01&to=2026-12-31', outsider)).status).toBeGreaterThanOrEqual(403);
    expect((await statement(`customers/${supplierId}`, 'from=2026-12-01&to=2026-12-31')).status).toBe(404);
  });
});
