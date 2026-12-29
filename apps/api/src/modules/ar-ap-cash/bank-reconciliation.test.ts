import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { TestData, call, integrationEnabled, login, startApp, type TestTenant } from '../../test/fixtures.js';
import { reconcile, suggestMatches } from './bank-reconciliation.js';

describe('suggested matches', () => {
  it('takes the bank balance to the books: less what only the bank shows, plus what only the books hold', () => {
    expect(reconcile('565', '-15', '80', '660')).toEqual({ adjustedBank: '660.0000', difference: '0.0000', reconciled: true });
    expect(reconcile('100', '0', '0', '90.5')).toEqual({ adjustedBank: '100.0000', difference: '-9.5000', reconciled: false });
  });

  it('offers each open line the unmatched entry of the same amount closest in date, each entry once', () => {
    const offers = suggestMatches(
      [
        { id: 'l1', date: '2026-12-05', amount: '100.0000', matched: false },
        { id: 'l2', date: '2026-12-20', amount: '100.0000', matched: false },
        { id: 'l3', date: '2026-12-06', amount: '-30.0000', matched: false },
        { id: 'l4', date: '2026-12-06', amount: '55.0000', matched: true },
      ],
      [
        { kind: 'receipt', id: 'r-late', date: '2026-12-19', amount: '100.0000', matchedLineId: null },
        { kind: 'receipt', id: 'r-early', date: '2026-12-04', amount: '100.0000', matchedLineId: null },
        { kind: 'payment', id: 'p', date: '2026-12-01', amount: '30.0000', matchedLineId: null },
        { kind: 'receipt', id: 'r-used', date: '2026-12-06', amount: '55.0000', matchedLineId: 'x' },
      ],
    );
    expect(Object.fromEntries(offers)).toEqual({ l1: { kind: 'receipt', id: 'r-early' }, l2: { kind: 'receipt', id: 'r-late' } });
  });
});

/**
 * Bank statements matched to the books. The statement tables existed but
 * nothing wrote them: there was no way to tell what the bank shows that the
 * books do not, or the other way round.
 */
describe.skipIf(!integrationEnabled)('bank reconciliation', () => {
  let app: FastifyInstance;
  let data: TestData;
  let T: TestTenant;
  let admin: string;
  let adminId: string;
  let accountant: string;
  let clerk: string;
  let auditor: string;
  const gl: Record<string, string> = {};
  const cash: Record<string, string> = {};
  let customer: string;
  let supplier: string;
  const doc: Record<string, string> = {};

  const path = (rest: string) => `/entities/${T.entityId}/${rest}`;
  const enter = (body: Record<string, unknown>, as = accountant) => call(app, 'POST', path('bank-statements'), {
    token: as, body: { cashAccountId: cash.bank, statementDate: '2026-12-15', openingBalance: 0, idempotencyKey: randomUUID(), ...body },
  });
  const read = async (id: string) => (await call(app, 'GET', path(`bank-statements/${id}`), { token: accountant })).body;
  const match = (lineId: string, body: Record<string, unknown>, as = accountant) => call(app, 'POST', path(`bank-statement-lines/${lineId}/match`), { token: as, body });

  beforeAll(async () => {
    app = await startApp();
    data = new TestData();
    T = await data.tenant('bank-rec');
    const adminUser = await data.user('rec-admin', { tenant: T, role: 'tenant_admin' });
    adminId = adminUser.id;
    admin = (await login(app, adminUser.email)).accessToken;
    accountant = (await login(app, (await data.user('rec-chief', { tenant: T, role: 'chief_accountant' })).email)).accessToken;
    clerk = (await login(app, (await data.user('rec-clerk', { tenant: T, role: 'ar_clerk' })).email)).accessToken;
    auditor = (await login(app, (await data.user('rec-auditor', { tenant: T, role: 'auditor' })).email)).accessToken;
    const coa = (await data.owner.query(`INSERT INTO chart_of_accounts (legal_entity_id, name) VALUES ($1, 'Rec') RETURNING id`, [T.entityId])).rows[0].id;
    for (const [key, code, type, normal] of [
      ['till', '1110', 'ASSET', 'DEBIT'], ['bank', '1120', 'ASSET', 'DEBIT'], ['receivable', '1200', 'ASSET', 'DEBIT'], ['payable', '2100', 'LIABILITY', 'CREDIT'],
      ['charges', '6100', 'EXPENSE', 'DEBIT'], ['interest', '4200', 'REVENUE', 'CREDIT'],
    ] as const) {
      gl[key] = (await data.owner.query(
        `INSERT INTO account (chart_of_accounts_id, code, name_en, name_ar, account_type, normal_balance, active_from)
         VALUES ($1, $2, $2, $2, $3, $4, '2026-01-01') RETURNING id`,
        [coa, code, type, normal]
      )).rows[0].id;
    }
    for (const [key, type] of [['till', 'CASH'], ['bank', 'BANK']] as const) {
      cash[key] = (await call(app, 'POST', path('cash-accounts'), {
        token: admin, body: { code: key.toUpperCase(), name: key, accountType: type, currency: 'USD', glAccountId: gl[key] },
      })).body.id;
    }
    customer = (await data.owner.query(
      `INSERT INTO customer (tenant_id, legal_entity_id, code, name, account_id) VALUES ($1, $2, 'C-1', 'Cedar Shop', $3) RETURNING id`,
      [T.tenantId, T.entityId, gl.receivable]
    )).rows[0].id;
    supplier = (await data.owner.query(
      `INSERT INTO supplier (tenant_id, legal_entity_id, code, name, account_id) VALUES ($1, $2, 'S-1', 'Olive Supply', $3) RETURNING id`,
      [T.tenantId, T.entityId, gl.payable]
    )).rows[0].id;
    const post = async (route: string, body: Record<string, unknown>) => {
      const made = await call(app, 'POST', path(route), { token: admin, body: { currency: 'USD', paymentMethod: 'BANK_TRANSFER', idempotencyKey: randomUUID(), allocations: [], ...body } });
      expect(made.status, JSON.stringify(made.body)).toBe(201);
      return made.body.id as string;
    };
    doc.r1 = await post('ar-receipts', { customerId: customer, cashAccountId: cash.bank, receiptNumber: 'R-1', receiptDate: '2026-12-02', amount: 500 });
    doc.r2 = await post('ar-receipts', { customerId: customer, cashAccountId: cash.bank, receiptNumber: 'R-2', receiptDate: '2026-12-14', amount: 80 });
    doc.p1 = await post('ap-payments', { supplierId: supplier, cashAccountId: cash.bank, paymentNumber: 'P-1', paymentDate: '2026-12-03', amount: 120 });
    doc.rTill = await post('ar-receipts', { customerId: customer, cashAccountId: cash.till, receiptNumber: 'R-T', receiptDate: '2026-12-02', amount: 500 });
    const transfer = await call(app, 'POST', path('cash-transfers'), {
      token: admin, body: { fromAccountId: cash.till, toAccountId: cash.bank, transferNumber: 'TR-1', transferDate: '2026-12-04', amount: 200, idempotencyKey: randomUUID() },
    });
    expect(transfer.status, JSON.stringify(transfer.body)).toBe(201);
    doc.t1 = transfer.body.id;
    doc.late = await post('ar-receipts', { customerId: customer, cashAccountId: cash.bank, receiptNumber: 'R-LATE', receiptDate: '2026-12-20', amount: 9 });
  });

  afterAll(async () => {
    await data?.cleanup();
    await app?.close();
  });

  it('takes a statement only when its lines lead from the opening to the closing balance', async () => {
    const off = await enter({ closingBalance: 100, lines: [{ date: '2026-12-02', amount: 50 }] });
    expect(off.status).toBe(400);
    expect(off.body).toMatchObject({ code: 'statement_not_balanced', details: { expected: '50.0000', closing: '100.0000' } });
    expect((await enter({ closingBalance: 50, lines: [{ date: '2026-12-16', amount: 50 }] })).body).toMatchObject({
      code: 'statement_line_after_date', details: { day: '2026-12-16', statementDate: '2026-12-15' },
    });
    expect((await enter({ closingBalance: 0, lines: [{ date: '2026-12-02', amount: 0 }] })).status).toBe(400);
    expect((await enter({ cashAccountId: randomUUID(), closingBalance: 50, lines: [{ date: '2026-12-02', amount: 50 }] })).status).toBe(404);
    expect((await enter({ closingBalance: 50, lines: [{ date: '2026-12-02', amount: 50 }] }, clerk)).status).toBe(403);
    // One read from the bank's MT940 (or camt.053, or OFX) export is recorded as such; an unknown format is refused.
    const ofx = await enter({ importFormat: 'OFX', closingBalance: 50, lines: [{ date: '2026-12-04', amount: 50 }] });
    expect(ofx.status).toBe(201);
    expect((await data.owner.query('SELECT import_format FROM bank_statement WHERE id = $1', [ofx.body.id])).rows[0].import_format).toBe('OFX');
    expect((await call(app, 'DELETE', path(`bank-statements/${ofx.body.id}`), { token: accountant })).status).toBeLessThan(300);
    const camt = await enter({ importFormat: 'CAMT053', closingBalance: 50, lines: [{ date: '2026-12-03', amount: 50 }] });
    expect(camt.status).toBe(201);
    expect((await call(app, 'DELETE', path(`bank-statements/${camt.body.id}`), { token: accountant })).status).toBeLessThan(300);
    const mt = await enter({ importFormat: 'MT940', closingBalance: 50, lines: [{ date: '2026-12-02', amount: 50 }] });
    expect(mt.status).toBe(201);
    expect((await data.owner.query('SELECT import_format FROM bank_statement WHERE id = $1', [mt.body.id])).rows[0].import_format).toBe('MT940');
    expect((await call(app, 'DELETE', path(`bank-statements/${mt.body.id}`), { token: accountant })).status).toBeLessThan(300);
    expect((await enter({ importFormat: 'QIF', closingBalance: 50, lines: [{ date: '2026-12-02', amount: 50 }] })).status).toBe(400);
  });

  it('matches lines to the receipts, payments and transfers they show, once each, and shows what is left on either side', async () => {
    const key = randomUUID();
    const made = await enter({
      idempotencyKey: key, reference: 'DEC-1', closingBalance: 565,
      lines: [
        { date: '2026-12-03', description: 'Cedar Shop', reference: 'R-1', amount: 500 },
        { date: '2026-12-04', description: 'Olive Supply', amount: -120 },
        { date: '2026-12-05', description: 'Cash deposit', amount: 200 },
        { date: '2026-12-10', description: 'Bank charges', amount: -15 },
      ],
    });
    expect(made.status, JSON.stringify(made.body)).toBe(201);
    expect((await enter({ idempotencyKey: key, closingBalance: 565, lines: [{ date: '2026-12-03', amount: 565 }] })).body.id).toBe(made.body.id);

    // An auditor opens it (and picks the account), but changes nothing.
    const look = (rest: string, token = auditor) => call(app, 'GET', path(rest), { token });
    const seen = await look(`bank-statements/${made.body.id}`);
    expect(seen.status, JSON.stringify(seen.body)).toBe(200);
    expect((await look(`bank-statements?cashAccountId=${cash.bank}`)).body.statements.map((s: { id: string }) => s.id)).toContain(made.body.id);
    expect((await look('cash-accounts')).status).toBe(200);
    expect((await look(`attachments?ownerType=bank_statement&ownerId=${made.body.id}`)).status).toBe(200);
    expect((await look(`bank-statements/${made.body.id}`, clerk)).status).toBe(403);
    expect((await enter({ closingBalance: 1, lines: [{ date: '2026-12-02', amount: 1 }] }, auditor)).status).toBe(403);
    const firstLine = seen.body.lines[0];
    expect((await match(firstLine.id, { kind: firstLine.suggestion.kind, id: firstLine.suggestion.id }, auditor)).status).toBe(403);
    expect((await call(app, 'POST', path(`bank-statements/${made.body.id}/match-suggested`), { token: auditor, body: {} })).status).toBe(403);
    expect((await call(app, 'DELETE', path(`bank-statements/${made.body.id}`), { token: auditor })).status).toBe(403);

    const before = await read(made.body.id);
    expect(before).toMatchObject({ cashAccount: { code: 'BANK' }, statementDate: '2026-12-15', openingBalance: '0.0000', closingBalance: '565.0000', reference: 'DEC-1' });
    expect(before.lines.map((l: { suggestion: { number: string } | null }) => l.suggestion?.number ?? null)).toEqual(['R-1', 'P-1', 'TR-1', null]);
    // Up to the statement date only, and only this account's.
    expect(before.unmatchedBook.map((m: { number: string }) => m.number)).toEqual(['R-1', 'P-1', 'TR-1', 'R-2']);
    const [l1, l2, l3, l4] = before.lines.map((l: { id: string }) => l.id);

    const wrongAmount = await match(l1, { kind: 'receipt', id: doc.r2 });
    expect(wrongAmount.body).toMatchObject({ code: 'match_amount_differs', details: { line: 1, lineAmount: '500.0000', number: 'R-2', amount: '80.0000' } });
    expect((await match(l1, { kind: 'receipt', id: doc.rTill })).body.code).toBe('book_entry_not_found');
    expect((await match(l1, { kind: 'payment', id: doc.r1 })).body.code).toBe('book_entry_not_found');
    expect((await match(l1, { kind: 'receipt', id: doc.r1 })).body).toMatchObject({ status: 'MATCHED', match: { kind: 'receipt', number: 'R-1' } });
    expect((await match(l1, { kind: 'receipt', id: doc.r1 })).body.code).toBe('statement_line_matched');
    expect((await match(l2, { kind: 'payment', id: doc.p1 })).status).toBe(200);
    expect((await match(l3, { kind: 'transfer', id: doc.t1 })).body.match).toMatchObject({ kind: 'transfer_in', number: 'TR-1' });
    expect((await match(l4, { kind: 'receipt', id: doc.r2 })).body.code).toBe('match_amount_differs');
    expect((await match(l1, { kind: 'receipt', id: doc.r1 }, clerk)).status).toBe(403);

    const after = await read(made.body.id);
    expect(after.lines.map((l: { status: string }) => l.status)).toEqual(['MATCHED', 'MATCHED', 'MATCHED', 'UNMATCHED']);
    expect(after.lines[2].match).toMatchObject({ kind: 'transfer_in', partyName: 'TILL till', amount: '200.0000' });
    // Left over: the bank charges the books have not recorded, and R-2 the bank has not cleared yet.
    expect(after.unmatchedBook.map((m: { number: string }) => m.number)).toEqual(['R-2']);
    expect(after.totals).toEqual({ unmatchedLines: '-15.0000', unmatchedBook: '80.0000' });
    // The ledger at the statement date: R-1 500, P-1 -120, TR-1 200, R-2 80. The bank's 565, plus the
    // 15 of charges the books do not have yet, plus the 80 the bank has not cleared, gives the same.
    expect(after.ledger).toEqual({ accountCode: '1120', accountName: '1120', balance: '660.0000', sharedWith: 0 });
    expect(after.reconciliation).toEqual({ adjustedBank: '660.0000', difference: '0.0000', reconciled: true });

    // A second statement cannot match what the first one did.
    const second = await enter({ statementDate: '2026-12-20', openingBalance: 565, closingBalance: 1065, lines: [{ date: '2026-12-16', amount: 500 }] });
    const secondRead = await read(second.body.id);
    // It opens where the first one closed.
    expect(secondRead).toMatchObject({ previous: { id: made.body.id, statementDate: '2026-12-15', reference: 'DEC-1', closingBalance: '565.0000' }, openingDiffers: false });
    expect(before).toMatchObject({ previous: null, openingDiffers: false });
    const secondLine = secondRead.lines[0];
    expect(secondLine.suggestion).toBeNull();
    expect((await match(secondLine.id, { kind: 'receipt', id: doc.r1 })).body).toMatchObject({ code: 'book_entry_matched', details: { number: 'R-1' } });

    const list = (await call(app, 'GET', path(`bank-statements?cashAccountId=${cash.bank}`), { token: accountant })).body.statements;
    expect(list.map((s: { statementDate: string; lineCount: number; matchedCount: number }) => [s.statementDate, s.lineCount, s.matchedCount]))
      .toEqual([['2026-12-20', 1, 0], ['2026-12-15', 4, 3]]);

    // The bank's own statement can be attached; its file stays while a line is matched.
    const attach = async (statementId: string) => (await data.owner.query(
      `INSERT INTO attachment (tenant_id, legal_entity_id, owner_type, owner_id, file_name, file_size, mime_type, storage_key, checksum, uploaded_by)
       VALUES ($1, $2, 'bank_statement', $3, 'bank.pdf', 10, 'application/pdf', $4, repeat('b', 64), $5) RETURNING id`,
      [T.tenantId, T.entityId, statementId, `${T.tenantId}/bank-test/${statementId}.pdf`, adminId])).rows[0].id as string;
    const kept = await attach(made.body.id);
    expect((await call(app, 'DELETE', path(`attachments/${kept}`), { token: admin })).body)
      .toMatchObject({ code: 'attachment_fixed_status', details: { documentStatus: 'MATCHED' } });
    const loose = await attach(second.body.id);

    // Undo a match, then remove a statement only once nothing on it is matched; its files go with it.
    expect((await call(app, 'DELETE', path(`bank-statements/${made.body.id}`), { token: accountant })).body).toMatchObject({ code: 'statement_has_matches', details: { matched: 3 } });
    expect((await call(app, 'DELETE', path(`bank-statement-lines/${l1}/match`), { token: accountant })).body.status).toBe('UNMATCHED');
    expect((await read(made.body.id)).lines[0].suggestion.number).toBe('R-1');
    expect((await call(app, 'DELETE', path(`bank-statements/${second.body.id}`), { token: accountant })).status).toBe(204);
    expect((await call(app, 'GET', path(`bank-statements/${second.body.id}`), { token: accountant })).status).toBe(404);
    expect((await data.owner.query('SELECT 1 FROM attachment WHERE id = $1', [loose])).rowCount).toBe(0);
    await data.owner.query('DELETE FROM attachment WHERE id = $1', [kept]);
  });

  it('books a line the books did not have, against an income or expense account, and matches it to the line', async () => {
    const statement = (await call(app, 'GET', path(`bank-statements?cashAccountId=${cash.bank}`), { token: accountant })).body.statements
      .find((x: { statementDate: string }) => x.statementDate === '2026-12-15');
    const charges = (await read(statement.id)).lines[3];
    expect(charges).toMatchObject({ amount: '-15.0000', status: 'UNMATCHED', suggestion: null });
    const book = (body: Record<string, unknown>, as = accountant) => call(app, 'POST', path(`bank-statement-lines/${charges.id}/book`), { token: as, body });

    expect((await book({ accountId: gl.payable })).body).toMatchObject({ code: 'bank_entry_account_type', details: { account: '2100' } });
    expect((await book({ accountId: randomUUID() })).status).toBe(404);
    expect((await book({ accountId: gl.charges }, clerk)).status).toBe(403);
    const booked = await book({ accountId: gl.charges, description: 'December charges' });
    expect(booked.status, JSON.stringify(booked.body)).toBe(201);
    const lines = (await data.owner.query(
      `SELECT a.code, l.debit_func::text AS debit, l.credit_func::text AS credit FROM journal_line l JOIN account a ON a.id = l.account_id
       WHERE l.journal_id = $1 ORDER BY l.line_number`, [booked.body.journalId])).rows;
    expect(lines).toEqual([{ code: '6100', debit: '15.0000', credit: '0.0000' }, { code: '1120', debit: '0.0000', credit: '15.0000' }]);
    expect((await data.owner.query('SELECT source FROM journal_header WHERE id = $1', [booked.body.journalId])).rows[0].source).toBe('BANK_ENTRY');

    const after = (await read(statement.id)).lines[3];
    expect(after).toMatchObject({ status: 'MATCHED', match: { kind: 'bank_out', number: booked.body.number, amount: '-15.0000', partyName: '6100 6100' } });
    expect((await book({ accountId: gl.charges })).body.code).toBe('statement_line_matched');
    expect((await call(app, 'DELETE', path(`bank-statement-lines/${charges.id}/match`), { token: accountant })).body)
      .toMatchObject({ code: 'bank_entry_from_line', details: { number: booked.body.number } });

    const activity = (await call(app, 'GET', path(`cash-accounts/${cash.bank}/activity`), { token: accountant })).body;
    expect(activity.entries.find((e: { number: string }) => e.number === booked.body.number))
      .toMatchObject({ kind: 'bank_out', amount: '15.0000', paymentMethod: 'BANK', partyName: '6100 6100', journalId: booked.body.journalId });

    // Interest the bank paid: money in, to an income account.
    const interest = await enter({ statementDate: '2026-12-31', openingBalance: 0, closingBalance: 2.5, lines: [{ date: '2026-12-31', description: 'Interest', amount: 2.5 }] });
    const line = (await read(interest.body.id)).lines[0];
    const credited = await call(app, 'POST', path(`bank-statement-lines/${line.id}/book`), { token: accountant, body: { accountId: gl.interest } });
    expect(credited.status, JSON.stringify(credited.body)).toBe(201);
    expect((await read(interest.body.id)).lines[0].match).toMatchObject({ kind: 'bank_in', amount: '2.5000' });
    // Both bookings are listed, newest first, under the line's own words, for a like line to be offered the same account.
    const bookings = await call(app, 'GET', path('bank-bookings'), { token: accountant });
    expect(bookings.status).toBe(200);
    expect(bookings.body.bookings.slice(0, 2)).toEqual([
      { description: 'Interest', direction: 'IN', accountId: gl.interest, date: '2026-12-31' },
      { description: charges.description, direction: 'OUT', accountId: gl.charges, date: charges.date },
    ]);
    expect((await call(app, 'GET', path('bank-bookings'), { token: clerk })).status).toBe(403);

    // Once booked, the first statement agrees with the ledger: 660 less the 15 of charges.
    expect((await read(statement.id)).reconciliation).toEqual({ adjustedBank: '645.0000', difference: '0.0000', reconciled: true });
    // This statement says it opened at 0, while what the bank cleared before it (P-1, TR-1, the charges:
    // 65) says otherwise: the matching cannot explain that, so it shows as a difference. Ledger 656.50 =
    // 645 + R-LATE 9 + interest 2.50; open in the books R-1 500 (unmatched above), R-2 80, R-LATE 9.
    expect((await read(interest.body.id))).toMatchObject({
      previous: { statementDate: '2026-12-15', closingBalance: '565.0000' },
      openingDiffers: true,
      ledger: { balance: '656.5000' },
      totals: { unmatchedLines: '0.0000', unmatchedBook: '589.0000' },
      reconciliation: { adjustedBank: '591.5000', difference: '65.0000', reconciled: false },
    });
  });

  it('takes every suggestion on a statement at once, and only those', async () => {
    const till = await enter({
      cashAccountId: cash.till, statementDate: '2026-12-31', closingBalance: 293,
      lines: [{ date: '2026-12-03', amount: 500 }, { date: '2026-12-05', amount: -200 }, { date: '2026-12-06', description: 'Fee', amount: -7 }],
    });
    expect(till.status, JSON.stringify(till.body)).toBe(201);
    const all = (as = accountant, id = till.body.id) => call(app, 'POST', path(`bank-statements/${id}/match-suggested`), { token: as });
    expect((await all(clerk)).status).toBe(403);
    expect((await all(accountant, randomUUID())).status).toBe(404);
    expect((await all()).body).toEqual({ matched: 2, lines: [{ line: 1, number: 'R-T' }, { line: 2, number: 'TR-1' }] });
    const after = await read(till.body.id);
    expect(after.lines.map((l: { status: string; match: { kind: string } | null }) => [l.status, l.match?.kind ?? null]))
      .toEqual([['MATCHED', 'receipt'], ['MATCHED', 'transfer_out'], ['UNMATCHED', null]]);
    // Nothing more to offer: a second run matches nothing.
    expect((await all()).body).toEqual({ matched: 0, lines: [] });

    // The lines already on the account's statements, between two days, for a new statement to compare with.
    const known = (q: string, as = accountant) => call(app, 'GET', path(`bank-statement-lines?${q}`), { token: as });
    const week = await known(`cashAccountId=${cash.till}&from=2026-12-04&to=2026-12-06`);
    expect(week.status).toBe(200);
    expect(week.body.lines).toEqual([
      { date: '2026-12-05', description: null, reference: null, amount: '-200.0000', statement: { id: till.body.id, statementDate: '2026-12-31', reference: null } },
      { date: '2026-12-06', description: 'Fee', reference: null, amount: '-7.0000', statement: { id: till.body.id, statementDate: '2026-12-31', reference: null } },
    ]);
    expect((await known(`cashAccountId=${randomUUID()}&from=2026-12-01&to=2026-12-31`)).body.lines).toEqual([]);
    expect((await known(`cashAccountId=${cash.till}&from=2026-12-01&to=2026-12-31`, clerk)).status).toBe(403);
    expect((await known(`cashAccountId=${cash.till}&from=1.12.2026&to=2026-12-31`)).status).toBe(400);
  });
});
