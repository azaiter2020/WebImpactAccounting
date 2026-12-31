import { Buffer } from 'node:buffer';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { TestData, call, deliverTenantEmails, integrationEnabled, login, startApp, type TestTenant } from '../../test/fixtures.js';
import { accountEnding, paymentAdviceEmail } from './payment-advice-email.js';

describe('a payment advice by email', () => {
  it('says what was paid, how, to which account, and for which invoices', () => {
    const input = {
      seller: 'Cedar Trading SAL', paymentNumber: 'PR-1-1', date: '2026-12-20', method: 'BANK_TRANSFER', currency: 'USD', total: '1500',
      supplier: { name: 'Parts Co', nameAr: 'شركة القطع' }, bank: { iban: 'LB62099900000001001901229114', accountNumber: null },
      invoices: [{ invoiceNumber: 'B-1', invoiceDate: '2026-11-01', amount: '1000' }, { invoiceNumber: 'B-2', invoiceDate: '2026-11-15', amount: '500' }],
      reference: 'Payment run PR-1',
    };
    const en = paymentAdviceEmail({ ...input, language: 'en' });
    expect(en.subject).toBe('Payment advice PR-1-1 from Cedar Trading SAL');
    expect(en.text).toContain('We have paid you 1,500.00 USD on 2026-12-20 by bank transfer, to your account ending 9114. It settles the invoices below:');
    expect(en.text).toContain('- B-2, dated 2026-11-15: 500.00 USD');
    expect(en.text).toContain('Our reference: Payment run PR-1');
    const ar = paymentAdviceEmail({ ...input, language: 'ar', method: 'CHEQUE' });
    expect(ar.text).toContain('السادة شركة القطع المحترمين،');
    expect(ar.text).toContain('عبر شيك.');
    expect(ar.text).not.toContain('9114');
    expect(paymentAdviceEmail({ ...input, language: 'en', attached: true }).text)
      .toContain('If anything here does not match your records, please let us know.\nThe payment voucher is attached as a PDF.\n');
    expect([accountEnding(null), accountEnding({ iban: null, accountNumber: '12 345' }), accountEnding({ iban: null, accountNumber: '12' })]).toEqual([null, '2345', null]);
  });
});

/**
 * Supplier payment runs: an AP clerk lists the invoices to pay, a cashier
 * releases them as one payment per supplier. Released runs pay every invoice or
 * none; the preparer or an editor never releases; an invoice is in one draft
 * run at a time.
 */
describe.skipIf(!integrationEnabled)('supplier payment runs', () => {
  let app: FastifyInstance;
  let data: TestData;
  let T: TestTenant;
  let admin: string;
  let otherAdmin: string;
  let clerk: string;
  let cashier: string;
  let cashierId: string;
  const acc: Record<string, string> = {};
  const banks: Record<string, string> = {};
  const suppliers: Record<string, string> = {};

  const path = (p: string) => `/entities/${T.entityId}/${p}`;
  const invoice = async (supplier: string, dueDate: string, amount: number, currency = 'USD', rate?: number) => {
    const created = await call(app, 'POST', path('ap-invoices'), {
      token: admin,
      body: {
        supplierId: suppliers[supplier], apAccountId: acc.payable, invoiceNumber: `PR-${randomUUID().slice(0, 8)}`, invoiceDate: '2026-12-01', dueDate,
        currency, ...(rate ? { exchangeRate: rate } : {}), idempotencyKey: randomUUID(), lines: [{ quantity: 1, unitPrice: amount, accountId: acc.expense }],
      },
    });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    expect((await call(app, 'POST', path(`ap-invoices/${created.body.id}/post`), { token: otherAdmin, body: {} })).status).toBe(200);
    return created.body.id as string;
  };
  const createRun = (lines: Array<{ invoiceId: string; amount: number }>, extra: Record<string, unknown> = {}, token = clerk) =>
    call(app, 'POST', path('ap-payment-runs'), {
      token,
      body: {
        runNumber: `RUN-${randomUUID().slice(0, 6)}`, paymentDate: '2026-12-20', dueBy: '2026-12-20', cashAccountId: banks.USD,
        paymentMethod: 'BANK_TRANSFER', lines, idempotencyKey: randomUUID(), ...extra,
      },
    });
  const release = (run: { id: string; version: number }, token = cashier, extra: Record<string, unknown> = {}) =>
    call(app, 'POST', path(`ap-payment-runs/${run.id}/release`), { token, body: { expectedVersion: run.version, ...extra } });
  const invoiceRow = async (id: string) =>
    (await data.owner.query('SELECT status, paid_amount::text AS paid FROM ap_invoice WHERE id = $1', [id])).rows[0];

  beforeAll(async () => {
    app = await startApp();
    data = new TestData();
    T = await data.tenant('payment-runs');
    await data.currencies(T, 'EUR');
    admin = (await login(app, (await data.user('pr-admin', { tenant: T, role: 'tenant_admin' })).email)).accessToken;
    otherAdmin = (await login(app, (await data.user('pr-admin2', { tenant: T, role: 'tenant_admin' })).email)).accessToken;
    clerk = (await login(app, (await data.user('pr-clerk', { tenant: T, role: 'ap_clerk' })).email)).accessToken;
    const c = await data.user('pr-cashier', { tenant: T, role: 'cashier' });
    cashierId = c.id;
    cashier = (await login(app, c.email)).accessToken;
    const coa = (await data.owner.query(`INSERT INTO chart_of_accounts (legal_entity_id, name) VALUES ($1, 'Payment runs test') RETURNING id`, [T.entityId])).rows[0].id;
    for (const [key, code, type, normal] of [
      ['bank', '1000', 'ASSET', 'DEBIT'], ['payable', '2100', 'LIABILITY', 'CREDIT'], ['expense', '6000', 'EXPENSE', 'DEBIT'],
      ['fxGain', '7900', 'REVENUE', 'CREDIT'], ['fxLoss', '8900', 'EXPENSE', 'DEBIT'],
    ] as const) {
      acc[key] = (await data.owner.query(
        `INSERT INTO account (chart_of_accounts_id, code, name_en, name_ar, account_type, normal_balance, active_from)
         VALUES ($1, $2, $2, $2, $3, $4, '2026-01-01') RETURNING id`, [coa, code, type, normal]
      )).rows[0].id;
    }
    for (const code of ['S1', 'S2', 'S3', 'HOLD']) {
      suppliers[code] = (await data.owner.query(
        `INSERT INTO supplier (tenant_id, legal_entity_id, code, name, account_id) VALUES ($1, $2, $3, $3, $4) RETURNING id`, [T.tenantId, T.entityId, code, acc.payable]
      )).rows[0].id;
    }
    await data.owner.query(
      `INSERT INTO fx_realized_accounts (legal_entity_id, tenant_id, gain_account_id, loss_account_id, updated_by)
       SELECT $1, $2, $3, $4, id FROM "user" WHERE id = $5`,
      [T.entityId, T.tenantId, acc.fxGain, acc.fxLoss, cashierId]
    );
    for (const currency of ['USD', 'EUR']) {
      banks[currency] = (await call(app, 'POST', path('cash-accounts'), {
        token: admin, body: { code: `B-${currency}`, name: currency, accountType: 'BANK', currency, glAccountId: acc.bank },
      })).body.id;
    }
  });

  afterAll(async () => {
    await data?.cleanup();
    await app?.close();
  });

  it('proposes the open invoices due by a date in the bank account\'s currency, oldest due first', async () => {
    const late = await invoice('S2', '2026-12-18', 70);
    const early = await invoice('S1', '2026-12-05', 40);
    const notDue = await invoice('S1', '2027-01-15', 10);
    const euro = await invoice('S1', '2026-12-05', 10, 'EUR', 1.1);
    const proposal = await call(app, 'GET', path(`ap-payment-runs/proposal?cashAccountId=${banks.USD}&dueBy=2026-12-20`), { token: clerk });
    expect(proposal.status).toBe(200);
    const ids = proposal.body.invoices.map((i: { invoiceId: string }) => i.invoiceId);
    expect(proposal.body.currency).toBe('USD');
    expect(ids.indexOf(early)).toBeLessThan(ids.indexOf(late));
    expect(ids).not.toContain(notDue);
    expect(ids).not.toContain(euro);
    expect(proposal.body.invoices.find((i: { invoiceId: string }) => i.invoiceId === late)).toMatchObject({ open: '70.0000', supplier: { code: 'S2' } });
    // Releasers do not prepare.
    expect((await call(app, 'GET', path(`ap-payment-runs/proposal?cashAccountId=${banks.USD}&dueBy=2026-12-20`), { token: cashier })).status).toBe(403);
  });

  it('releases a run as one payment per supplier, by someone other than its preparer', async () => {
    const a = await invoice('S1', '2026-12-10', 100);
    const b = await invoice('S1', '2026-12-12', 50);
    const c = await invoice('S2', '2026-12-15', 80);
    const created = await createRun([{ invoiceId: a, amount: 100 }, { invoiceId: b, amount: 20 }, { invoiceId: c, amount: 80 }]);
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    const run = created.body;
    expect(run).toMatchObject({ status: 'DRAFT', currency: 'USD', total: '200.0000', invoiceCount: 3, supplierCount: 2 });
    // Nothing is paid yet.
    expect(await invoiceRow(a)).toEqual({ status: 'POSTED', paid: '0.0000' });

    // The clerk may not release at all; an admin who prepared may not release their own.
    expect((await release(run, clerk)).status).toBe(403);
    const own = await createRun([{ invoiceId: (await invoice('S3', '2026-12-10', 5)), amount: 5 }], {}, admin);
    const refused = await release(own.body, admin);
    expect(refused.status).toBe(403);
    expect(refused.body.code).toBe('sod_own_payment_run');

    const released = await release(run);
    expect(released.status, JSON.stringify(released.body)).toBe(200);
    expect(released.body).toMatchObject({ status: 'RELEASED', releasedBy: { id: cashierId }, exchangeRate: '1.00000000' });
    const numbers = [...new Set(released.body.lines.map((l: { payment: { number: string } | null }) => l.payment?.number))];
    expect(numbers).toEqual([`${run.runNumber}-1`, `${run.runNumber}-2`]);

    expect(await invoiceRow(a)).toEqual({ status: 'PAID', paid: '100.0000' });
    expect(await invoiceRow(b)).toEqual({ status: 'POSTED', paid: '20.0000' });
    expect(await invoiceRow(c)).toEqual({ status: 'PAID', paid: '80.0000' });
    const payments = (await data.owner.query(
      `SELECT p.payment_number, p.amount::text AS amount, p.created_by, p.reference, h.status AS journal_status
       FROM ap_payment p JOIN journal_header h ON h.id = p.journal_id WHERE p.payment_number LIKE $1 ORDER BY p.payment_number`,
      [`${run.runNumber}-%`]
    )).rows;
    expect(payments).toEqual([
      { payment_number: `${run.runNumber}-1`, amount: '120.0000', created_by: cashierId, reference: `Payment run ${run.runNumber}`, journal_status: 'POSTED' },
      { payment_number: `${run.runNumber}-2`, amount: '80.0000', created_by: cashierId, reference: `Payment run ${run.runNumber}`, journal_status: 'POSTED' },
    ]);

    // Released once only.
    const again = await release(released.body);
    expect(again.status).toBe(409);
    expect(again.body.code).toBe('payment_run_not_draft');
    const reconciled = await call(app, 'GET', path('ar-ap-reconciliation?asOfDate=2026-12-31'), { token: admin });
    expect(reconciled.body.ap).toMatchObject({ difference: '0.0000', unexplained: '0.0000' });
  });

  it('keeps an invoice in one draft run at a time until that run is cancelled', async () => {
    const id = await invoice('S2', '2026-12-08', 30);
    const first = (await createRun([{ invoiceId: id, amount: 30 }])).body;
    const proposal = await call(app, 'GET', path(`ap-payment-runs/proposal?cashAccountId=${banks.USD}&dueBy=2026-12-20`), { token: clerk });
    expect(proposal.body.invoices.map((i: { invoiceId: string }) => i.invoiceId)).not.toContain(id);
    expect(proposal.body.inOtherRuns).toBeGreaterThan(0);

    const second = await createRun([{ invoiceId: id, amount: 30 }]);
    expect(second.status).toBe(409);
    expect(second.body).toMatchObject({ code: 'invoice_in_payment_run', details: { run: first.runNumber } });

    expect((await call(app, 'POST', path(`ap-payment-runs/${first.id}/cancel`), { token: clerk, body: { expectedVersion: first.version + 1 } })).body.code)
      .toBe('payment_run_changed');
    const cancelled = await call(app, 'POST', path(`ap-payment-runs/${first.id}/cancel`), { token: clerk, body: { expectedVersion: first.version } });
    expect(cancelled.body.status).toBe('CANCELLED');
    expect((await createRun([{ invoiceId: id, amount: 30 }])).status).toBe(201);
  });

  it('puts an invoice in one run when two people propose it at the same moment', async () => {
    const id = await invoice('S2', '2026-12-08', 12);
    // Someone holds the invoice until both requests wait for it, so that they truly meet.
    const holder = await data.owner.connect();
    await holder.query('BEGIN');
    await holder.query('SELECT 1 FROM ap_invoice WHERE id = $1 FOR UPDATE', [id]);
    const requests = Promise.all([createRun([{ invoiceId: id, amount: 12 }]), createRun([{ invoiceId: id, amount: 12 }])]);
    const waiting = async () => Number((await data.owner.query(
      "SELECT count(*) AS n FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock' AND query LIKE '%ap_invoice%'")).rows[0].n);
    for (let i = 0; i < 100 && (await waiting()) < 2; i++) await new Promise((done) => setTimeout(done, 50));
    expect(await waiting()).toBe(2);
    await holder.query('COMMIT');
    holder.release();
    const both = await requests;
    expect(both.map((r) => r.status).sort()).toEqual([201, 409]);
    expect(both.find((r) => r.status === 409)!.body.code).toBe('invoice_in_payment_run');
  });

  it('refuses a release by whoever last changed the run, in the API and the database', async () => {
    const id = await invoice('S3', '2026-12-09', 25);
    const run = (await createRun([{ invoiceId: id, amount: 25 }])).body;
    const changed = await call(app, 'PATCH', path(`ap-payment-runs/${run.id}`), {
      token: otherAdmin, body: { expectedVersion: run.version, lines: [{ invoiceId: id, amount: 10 }], note: 'Part only' },
    });
    expect(changed.status, JSON.stringify(changed.body)).toBe(200);
    expect(changed.body).toMatchObject({ total: '10.0000', note: 'Part only', updatedBy: { name: expect.any(String) } });
    const refused = await release(changed.body, otherAdmin);
    expect(refused.status).toBe(403);
    expect(refused.body.code).toBe('sod_edited_payment_run');

    const updatedBy = (await data.owner.query('SELECT updated_by FROM ap_payment_run WHERE id = $1', [run.id])).rows[0].updated_by;
    await expect(data.owner.query(
      `UPDATE ap_payment_run SET status = 'RELEASED', released_by = $2, released_at = now() WHERE id = $1`, [run.id, updatedBy]
    )).rejects.toThrow(/ap_payment_run_released_by_other/);
    expect((await release(changed.body)).status).toBe(200);
    expect(await invoiceRow(id)).toEqual({ status: 'POSTED', paid: '10.0000' });
  });

  it('refuses a release by anyone who changed the run, even when someone else saved it last', async () => {
    const id = await invoice('S3', '2026-12-09', 25);
    const run = (await createRun([{ invoiceId: id, amount: 25 }])).body;
    const change = (token: string, expectedVersion: number, amount: number) => call(app, 'PATCH', path(`ap-payment-runs/${run.id}`), {
      token, body: { expectedVersion, lines: [{ invoiceId: id, amount }] },
    });
    const byAdmin = await change(otherAdmin, run.version, 10);
    const last = await change(clerk, byAdmin.body.version, 12);
    expect(last.status, JSON.stringify(last.body)).toBe(200);
    expect(last.body.editedByIds).toHaveLength(2);
    const waiting = async (token: string) => ((await call(app, 'GET', path('approvals/waiting'), { token })).body.items as Array<{ id: string }>).some((i) => i.id === run.id);
    expect([await waiting(otherAdmin), await waiting(cashier)]).toEqual([false, true]);
    expect((await release(last.body, otherAdmin)).body.code).toBe('sod_edited_payment_run');
    await expect(data.owner.query(
      `UPDATE ap_payment_run SET status = 'RELEASED', released_by = edited_by_all[1], released_at = now() WHERE id = $1`, [run.id]
    )).rejects.toThrow(/ap_payment_run_releaser_not_editor/);
    expect((await release(last.body)).status).toBe(200);
  });

  it('lists where each supplier is paid, and whoever last changed that does not release the payment', async () => {
    const created = await call(app, 'POST', path('suppliers'), {
      token: admin,
      body: { code: 'S4', name: 'Banked supplier', accountId: acc.payable, bankName: 'Test Bank', bankAccountName: 'Banked Supplier SAL',
        iban: 'lb62 0999 0000 0001 0019 0122 9114', swiftBic: 'bltd lb bb' },
    });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    suppliers.S4 = created.body.id;
    const banked = await invoice('S4', '2026-12-11', 30);
    const plain = await invoice('S1', '2026-12-11', 15);
    const run = (await createRun([{ invoiceId: banked, amount: 30 }, { invoiceId: plain, amount: 15 }])).body;
    const payee = (body: { payees: Array<{ supplier: { code: string }; payment: { number: string } | null; bank: object | null }> }, code: string) => body.payees.find((p) => p.supplier.code === code)!;
    expect(run.payees.map((p: { supplier: { code: string } }) => p.supplier.code)).toEqual(['S1', 'S4']);
    expect(payee(run, 'S1')).toMatchObject({ amount: '15.0000', invoiceCount: 1, bank: null, bankChangedRecently: false, bankChangedBy: null, payment: null });
    expect(payee(run, 'S4')).toMatchObject({
      amount: '30.0000', bankChangedRecently: true, bankChangedBy: { name: expect.any(String) },
      bank: { bankName: 'Test Bank', accountName: 'Banked Supplier SAL', accountNumber: null, iban: 'LB62099900000001001901229114', swiftBic: 'BLTDLBBB' },
    });

    // Waiting for the cashier's release, not the admin's (who entered S4's bank details), nor the clerk's (who prepared it).
    const waiting = async (token: string) => (await call(app, 'GET', path('approvals/waiting'), { token })).body.items?.filter((i: { id: string }) => i.id === run.id);
    expect(await waiting(cashier)).toEqual([expect.objectContaining({ kind: 'payment_run', reference: run.runNumber, amount: '45.0000', currency: 'USD', date: '2026-12-20' })]);
    expect(await waiting(admin)).toEqual([]);
    expect((await call(app, 'GET', path('approvals/waiting'), { token: clerk })).status).toBe(403);

    // The admin entered S4's bank details: someone else releases.
    const refused = await release(run, admin);
    expect(refused.status).toBe(403);
    expect(refused.body).toMatchObject({ code: 'sod_own_bank_details', details: { name: 'Banked supplier' } });
    const released = await release(run);
    expect(released.status, JSON.stringify(released.body)).toBe(200);
    expect(payee(released.body, 'S4').payment).toMatchObject({ number: expect.stringMatching(/-\d$/) });

    // The released run keeps the details it paid to, whatever happens to the supplier later.
    expect((await call(app, 'PATCH', path(`suppliers/${suppliers.S4}`), { token: otherAdmin, body: { iban: 'GB82 WEST 1234 5698 7654 32', bankName: null } })).status).toBe(200);
    const later = (await call(app, 'GET', path(`ap-payment-runs/${run.id}`), { token: cashier })).body;
    expect(payee(later, 'S4')).toMatchObject({ bankChangedRecently: false, bank: { bankName: 'Test Bank', iban: 'LB62099900000001001901229114' } });
    expect(payee(later, 'S1').bank).toBeNull();
  });

  it('pays nothing to a supplier on payment hold, by payment or run, until the hold is lifted', async () => {
    const due = await invoice('HOLD', '2026-12-08', 25);
    const run = (await createRun([{ invoiceId: due, amount: 25 }])).body;
    const hold = (body: Record<string, unknown>, token = admin) => call(app, 'POST', path(`suppliers/${suppliers.HOLD}/payment-hold`), { token, body });
    expect((await hold({ hold: true, reason: 'Disputed delivery' }, clerk)).status).toBe(403);
    expect((await hold({ hold: true })).body.code).toBe('payment_hold_reason_needed');
    const held = await hold({ hold: true, reason: 'Disputed delivery' });
    expect(held.status, JSON.stringify(held.body)).toBe(200);
    expect(held.body).toMatchObject({ payment_hold: true, payment_hold_reason: 'Disputed delivery' });
    expect(held.body.payment_hold_by_name).toBeTruthy();

    const proposal = (await call(app, 'GET', path(`ap-payment-runs/proposal?cashAccountId=${banks.USD}&dueBy=2026-12-20`), { token: clerk })).body;
    expect(proposal.invoices.map((i: { invoiceId: string }) => i.invoiceId)).not.toContain(due);
    expect(proposal.held).toEqual([{ supplier: { id: suppliers.HOLD, code: 'HOLD', name: 'HOLD' }, reason: 'Disputed delivery', invoices: 1, open: '25.0000' }]);
    expect((await createRun([{ invoiceId: due, amount: 25 }])).body.code).toBe('supplier_payment_hold');
    const refused = await release(run);
    expect(refused.status).toBe(409);
    expect(refused.body).toMatchObject({ code: 'supplier_payment_hold', details: { name: 'HOLD', reason: 'Disputed delivery' } });
    const direct = await call(app, 'POST', path('ap-payments'), {
      token: clerk,
      body: {
        supplierId: suppliers.HOLD, paymentNumber: `P-${randomUUID().slice(0, 6)}`, paymentDate: '2026-12-19', currency: 'USD', amount: 25,
        paymentMethod: 'CHEQUE', cashAccountId: banks.USD, allocations: [{ invoiceId: due, amount: 25 }], idempotencyKey: randomUUID(),
      },
    });
    expect(direct.status).toBe(409);
    expect(direct.body.code).toBe('supplier_payment_hold');
    expect(await invoiceRow(due)).toEqual({ status: 'POSTED', paid: '0.0000' });

    const lifted = await hold({ hold: false });
    expect(lifted.body).toMatchObject({ payment_hold: false, payment_hold_reason: null, payment_hold_by_name: null });
    expect((await release(run)).status).toBe(200);
    expect((await invoiceRow(due)).status).toBe('PAID');
  });

  it('pays all or nothing: an invoice paid since the run was prepared stops the release', async () => {
    const paidMeanwhile = await invoice('S1', '2026-12-11', 60);
    const other = await invoice('S2', '2026-12-11', 15);
    const run = (await createRun([{ invoiceId: other, amount: 15 }, { invoiceId: paidMeanwhile, amount: 60 }])).body;
    const direct = await call(app, 'POST', path('ap-payments'), {
      token: clerk,
      body: {
        supplierId: suppliers.S1, paymentNumber: `P-${randomUUID().slice(0, 6)}`, paymentDate: '2026-12-19', currency: 'USD', amount: 60,
        paymentMethod: 'CHEQUE', cashAccountId: banks.USD, allocations: [{ invoiceId: paidMeanwhile, amount: 60 }], idempotencyKey: randomUUID(),
      },
    });
    expect(direct.status, JSON.stringify(direct.body)).toBe(201);
    const refused = await release(run);
    expect(refused.status).toBe(400);
    expect(refused.body.code).toBe('invoice_not_open');
    expect(await invoiceRow(other)).toEqual({ status: 'POSTED', paid: '0.0000' });
    expect((await call(app, 'GET', path(`ap-payment-runs/${run.id}`), { token: cashier })).body.status).toBe('DRAFT');
  });

  it('says what a proposed supplier already has on account in the run\'s currency', async () => {
    const due = await invoice('S3', '2026-12-08', 12);
    const onAccount = await call(app, 'POST', path('ap-payments'), {
      token: clerk,
      body: {
        supplierId: suppliers.S3, paymentNumber: `OA-${randomUUID().slice(0, 6)}`, paymentDate: '2026-12-18', currency: 'USD', amount: 30,
        paymentMethod: 'BANK_TRANSFER', cashAccountId: banks.USD, allocations: [], idempotencyKey: randomUUID(),
      },
    });
    expect(onAccount.status, JSON.stringify(onAccount.body)).toBe(201);
    const proposal = (await call(app, 'GET', path(`ap-payment-runs/proposal?cashAccountId=${banks.USD}&dueBy=2026-12-20`), { token: clerk })).body;
    expect(proposal.invoices.map((i: { invoiceId: string }) => i.invoiceId)).toContain(due);
    const s3 = proposal.onAccount.find((o: { supplier: { code: string } }) => o.supplier.code === 'S3');
    expect(s3).toMatchObject({ total: '30.0000', documents: [{ type: 'PAYMENT', id: onAccount.body.id, available: '30.0000' }] });
    // Nothing on account in another currency's run.
    const euro = (await call(app, 'GET', path(`ap-payment-runs/proposal?cashAccountId=${banks.EUR}&dueBy=2026-12-20`), { token: clerk })).body;
    expect(euro.onAccount.find((o: { supplier: { code: string } }) => o.supplier.code === 'S3')).toBeUndefined();
  });

  it('releases a foreign-currency run at the rate the releaser states', async () => {
    const id = await invoice('S1', '2026-12-10', 100, 'EUR', 1.1);
    const run = (await createRun([{ invoiceId: id, amount: 100 }], { cashAccountId: banks.EUR })).body;
    expect(run.currency).toBe('EUR');
    const noRate = await release(run);
    expect(noRate.status).toBe(422);
    expect(noRate.body.code).toBe('missing_rate');
    const released = await release(run, cashier, { exchangeRate: 1.2 });
    expect(released.status, JSON.stringify(released.body)).toBe(200);
    expect(released.body.exchangeRate).toBe('1.20000000');
    expect(await invoiceRow(id)).toEqual({ status: 'PAID', paid: '100.0000' });
  });

  it('emails a payment advice to each supplier of a released run that has an address, once', async () => {
    const created = await call(app, 'POST', path('suppliers'), {
      token: admin,
      body: { code: 'S5', name: 'Advised supplier', nameAr: 'مورد مُشعَر', email: 's5@example.test', accountId: acc.payable, iban: 'LB62 0999 0000 0001 0019 0122 9114' },
    });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    suppliers.S5 = created.body.id;
    const advised = await invoice('S5', '2026-12-11', 40);
    const silent = await invoice('S1', '2026-12-11', 5);
    const run = (await createRun([{ invoiceId: advised, amount: 40 }, { invoiceId: silent, amount: 5 }])).body;
    const advise = (language?: string, token = clerk) =>
      call(app, 'POST', path(`ap-payment-runs/${run.id}/advice-emails`), { token, body: language ? { language } : {} });

    const early = await advise('en');
    expect(early.status).toBe(409);
    expect(early.body.code).toBe('payment_run_not_released');
    expect((await release(run)).status).toBe(200);

    const sent = await advise('ar');
    expect(sent.status, JSON.stringify(sent.body)).toBe(200);
    expect(sent.body).toMatchObject({ queued: 1, alreadySent: 0, noAddress: ['S1'] });
    const s5 = sent.body.run.payees.find((p: { supplier: { code: string } }) => p.supplier.code === 'S5');
    expect(s5).toMatchObject({ email: 's5@example.test', advice: { to: 's5@example.test', language: 'ar', status: 'PENDING' } });
    const message = (await data.owner.query(
      'SELECT m.kind, m.subject, m.body_text, m.attachments FROM email_message m JOIN ap_payment p ON p.advice_email_message_id = m.id WHERE p.id = $1', [s5.payment.id]
    )).rows[0];
    // The payment voucher goes with it as a PDF, and can be downloaded on its own.
    expect(message.attachments).toEqual([{ filename: expect.stringMatching(/\.pdf$/), contentType: 'application/pdf', contentBase64: expect.any(String) }]);
    expect(Buffer.from(message.attachments[0].contentBase64, 'base64').subarray(0, 5).toString()).toBe('%PDF-');
    expect(message.body_text).toContain('تجدون سند الصرف مرفقاً بصيغة PDF.');
    const voucher = await app.inject({ method: 'GET', url: `/api/v1${path(`ap-payments/${s5.payment.id}/pdf`)}?language=ar`, headers: { authorization: `Bearer ${clerk}` } });
    expect(voucher.statusCode, voucher.body.slice(0, 200)).toBe(200);
    expect(voucher.headers['content-type']).toBe('application/pdf');
    expect(voucher.rawPayload.subarray(0, 5).toString()).toBe('%PDF-');
    const missing = await app.inject({ method: 'GET', url: `/api/v1${path(`ap-payments/${randomUUID()}/pdf`)}`, headers: { authorization: `Bearer ${clerk}` } });
    expect(missing.json()).toMatchObject({ code: 'payment_not_found' });
    expect(message).toMatchObject({ kind: 'payment_advice', subject: expect.stringContaining(s5.payment.number) });
    expect(message.body_text).toContain('السادة مورد مُشعَر المحترمين،');
    expect(message.body_text).toContain('المنتهي بـ 9114');
    expect(message.body_text).toContain('40.00 USD');

    expect((await advise('en')).body).toMatchObject({ queued: 0, alreadySent: 1, noAddress: ['S1'] });
    const delivered = await deliverTenantEmails(app, data.owner, T.tenantId);
    expect(delivered.cancelled).toBe(0);
    expect(delivered.sentTo).toContain('s5@example.test');
    const later = (await call(app, 'GET', path(`ap-payment-runs/${run.id}`), { token: cashier })).body;
    expect(later.payees.find((p: { supplier: { code: string } }) => p.supplier.code === 'S5').advice.status).toBe('SENT');
    expect((await call(app, 'POST', path(`ap-payment-runs/${randomUUID()}/advice-emails`), { token: clerk, body: {} })).status).toBe(404);
  });

  it('numbers a run saved without a number from the company\'s payment run series', async () => {
    const due = await invoice('S1', '2026-12-18', 40);
    await call(app, 'DELETE', `/entities/${T.entityId}/document-series/PAYMENT_RUN`, { token: admin });
    const unnumbered = await createRun([{ invoiceId: due, amount: 40 }], { runNumber: '' });
    expect(unnumbered.body.code).toBe('payment_run_number_needed');
    expect((await call(app, 'PUT', `/entities/${T.entityId}/document-series/PAYMENT_RUN`, { token: admin, body: { prefix: 'RUN-', nextNumber: 5, digits: 2 } })).status).toBe(200);
    const made = await createRun([{ invoiceId: due, amount: 40 }], { runNumber: '' });
    expect(made.status, JSON.stringify(made.body)).toBe(201);
    expect(made.body.runNumber).toBe('RUN-05');
  });
});
