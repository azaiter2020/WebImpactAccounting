import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { TestData, call, integrationEnabled, login, startApp, type TestTenant } from '../../test/fixtures.js';

describe.skipIf(!integrationEnabled)('Customers and suppliers', () => {
  let app: FastifyInstance;
  let data: TestData;
  let T: TestTenant;
  let alice: string; // tenant_admin: creates and edits
  let bob: string;   // tenant_admin: approves alice's invoices
  let auditor: string;
  const accounts: Record<string, string> = {};

  beforeAll(async () => {
    app = await startApp();
    data = new TestData();
    T = await data.tenant('parties');
    await data.currencies(T, 'EUR');
    alice = (await login(app, (await data.user('parties-alice', { tenant: T, role: 'tenant_admin' })).email)).accessToken;
    bob = (await login(app, (await data.user('parties-bob', { tenant: T, role: 'tenant_admin' })).email)).accessToken;
    auditor = (await login(app, (await data.user('parties-auditor', { tenant: T, role: 'auditor' })).email)).accessToken;
    const coa = (await data.owner.query(
      `INSERT INTO chart_of_accounts (legal_entity_id, name) VALUES ($1, 'Parties test') RETURNING id`, [T.entityId]
    )).rows[0].id;
    for (const [code, type, balance, active] of [
      ['1100', 'ASSET', 'DEBIT', true], ['1110', 'ASSET', 'DEBIT', true], ['1190', 'ASSET', 'DEBIT', false],
      ['2100', 'LIABILITY', 'CREDIT', true], ['4000', 'REVENUE', 'CREDIT', true],
    ] as const) {
      accounts[code] = (await data.owner.query(
        `INSERT INTO account (chart_of_accounts_id, code, name_en, name_ar, account_type, normal_balance, active_from, is_active)
         VALUES ($1, $2, $2, $2, $3, $4, '2026-01-01', $5) RETURNING id`, [coa, code, type, balance, active]
      )).rows[0].id;
    }
  });

  afterAll(async () => {
    await data?.cleanup();
    await app?.close();
  });

  const path = (p: string) => `/entities/${T.entityId}/${p}`;
  const create = (kind: 'customers' | 'suppliers', body: object) => call(app, 'POST', path(kind), { token: alice, body });
  const edit = (kind: 'customers' | 'suppliers', id: string, body: object, token = alice) =>
    call(app, 'PATCH', path(`${kind}/${id}`), { token, body });

  it('checks the control account on create', async () => {
    const wrongType = await create('customers', { code: 'C-X', name: 'X', accountId: accounts['2100'] });
    expect(wrongType.status).toBe(400);
    expect(wrongType.body.error).toBe('The receivable account 2100 must be an asset account');
    const inactive = await create('customers', { code: 'C-X', name: 'X', accountId: accounts['1190'] });
    expect(inactive.body.error).toBe('The receivable account 1190 is not active');
    const elsewhere = await create('suppliers', { code: 'S-X', name: 'X', accountId: randomUUID() });
    expect(elsewhere.body.error).toBe('The payable account is not an account of this entity');
    expect((await create('suppliers', { code: 'S-X', name: 'X', accountId: accounts['1100'] })).body.error)
      .toBe('The payable account 1100 must be a liability account');
  });

  it('edits a customer, clears optional fields, and keeps the code', async () => {
    const created = await create('customers', { code: 'C-1', name: 'Acme', email: 'a@acme.test', taxId: 'T-1', creditLimit: 500 });
    expect(created.status).toBe(201);
    const id = created.body.id;

    const res = await edit('customers', id, {
      name: 'Acme Trading', email: null, taxId: '', currency: 'eur', paymentTermDays: 30, creditLimit: 1000,
      accountId: accounts['1100'], code: 'IGNORED',
    });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      code: 'C-1', name: 'Acme Trading', email: null, tax_id: null, currency: 'EUR', payment_term_days: 30,
      credit_limit: '1000.0000', account_id: accounts['1100'], is_active: true, account_locked: false,
    });

    // Before posting, the account may move.
    expect((await edit('customers', id, { accountId: accounts['1110'] })).body.account_id).toBe(accounts['1110']);
    expect((await edit('customers', id, { isActive: false })).body.is_active).toBe(false);
    const listed = await call(app, 'GET', path('customers'), { token: alice });
    expect(listed.body.customers.find((c: { id: string }) => c.id === id)).toMatchObject({ name: 'Acme Trading', is_active: false });

    // An inactive customer gets no new documents.
    const invoice = await call(app, 'POST', path('ar-invoices'), {
      token: alice,
      body: {
        customerId: id, invoiceNumber: 'INV-INACTIVE', invoiceDate: '2026-12-08', dueDate: '2027-01-08', currency: 'EUR', exchangeRate: 1.1,
        arAccountId: accounts['1110'], idempotencyKey: randomUUID(), lines: [{ unitPrice: 100, accountId: accounts['4000'] }],
      },
    });
    expect(invoice.status).toBe(400);
    expect(invoice.body.error).toBe('Acme Trading is inactive');
  });

  it('refuses a bad edit', async () => {
    const id = (await create('suppliers', { code: 'S-1', name: 'Parts Co' })).body.id;
    expect((await edit('suppliers', id, { currency: 'GBP' })).body.error).toBe('Not a currency this company uses: GBP');
    expect((await edit('suppliers', id, { accountId: accounts['1100'] })).body.error).toBe('The payable account 1100 must be a liability account');
    expect((await edit('suppliers', id, { name: '' })).status).toBe(400);
    expect((await edit('suppliers', randomUUID(), { name: 'Nobody' })).status).toBe(404);
    expect((await edit('customers', id, { name: 'Wrong kind' })).status).toBe(404);
    expect((await edit('suppliers', id, { name: 'Read only' }, auditor)).status).toBe(403);
    const updated = await edit('suppliers', id, { withholdingTaxRate: 5, accountId: accounts['2100'] });
    expect(updated.body).toMatchObject({ withholding_tax_rate: '5.0000', account_id: accounts['2100'] });
  });

  it('keeps the control account once the customer has posted documents', async () => {
    const id = (await create('customers', { code: 'C-2', name: 'Posted Ltd', accountId: accounts['1100'] })).body.id;
    const invoice = await call(app, 'POST', path('ar-invoices'), {
      token: alice,
      body: {
        customerId: id, invoiceNumber: `INV-${randomUUID().slice(0, 8)}`, invoiceDate: '2026-12-08', dueDate: '2027-01-08', currency: 'USD',
        arAccountId: accounts['1100'], idempotencyKey: randomUUID(), lines: [{ unitPrice: 100, accountId: accounts['4000'] }],
      },
    });
    expect(invoice.status).toBe(201);
    // A draft doesn't hold the account.
    expect((await edit('customers', id, { accountId: accounts['1110'] })).status).toBe(200);
    expect((await edit('customers', id, { accountId: accounts['1100'] })).status).toBe(200);
    expect((await call(app, 'POST', path(`ar-invoices/${invoice.body.id}/post`), { token: bob })).status).toBe(200);

    const moved = await edit('customers', id, { accountId: accounts['1110'] });
    expect(moved.status).toBe(409);
    expect(moved.body.error).toBe('Posted Ltd has posted documents: their balance is on the receivable account, which stays');
    // The same account, and other fields, are fine.
    const same = await edit('customers', id, { accountId: accounts['1100'], phone: '+961 1 000000' });
    expect(same.status).toBe(200);
    expect(same.body).toMatchObject({ phone: '+961 1 000000', account_locked: true });
  });

  it('sets a chosen control account on the parties that have none, and only those', async () => {
    const assign = (kind: 'customers' | 'suppliers', body: object, token = alice) =>
      call(app, 'POST', path(`${kind}/assign-account`), { token, body });
    const bare1 = (await create('suppliers', { code: 'BF-1', name: 'Old supplier 1' })).body.id;
    const bare2 = (await create('suppliers', { code: 'BF-2', name: 'Old supplier 2' })).body.id;
    const bare3 = (await create('suppliers', { code: 'BF-3', name: 'Old supplier 3' })).body.id;
    const set = (await create('suppliers', { code: 'BF-4', name: 'Has one', accountId: accounts['2100'] })).body.id;

    expect((await assign('suppliers', { accountId: accounts['1100'] })).body.error).toBe('The payable account 1100 must be a liability account');
    expect((await assign('suppliers', { accountId: accounts['2100'] }, auditor)).status).toBe(403);
    expect((await assign('suppliers', { accountId: 'x' })).status).toBe(400);

    // Only the listed ones first.
    const some = await assign('suppliers', { accountId: accounts['2100'], partyIds: [bare1, set] });
    expect(some.status).toBe(200);
    expect(some.body).toMatchObject({ updated: 1, codes: ['BF-1'] });
    const before = some.body.remaining;
    expect(before).toBeGreaterThanOrEqual(2);

    const all = await assign('suppliers', { accountId: accounts['2100'] });
    expect(all.body).toMatchObject({ updated: before, remaining: 0 });
    expect(all.body.codes).toEqual(expect.arrayContaining(['BF-2', 'BF-3']));
    const listed = (await call(app, 'GET', path('suppliers'), { token: alice })).body.suppliers;
    for (const id of [bare1, bare2, bare3, set]) expect(listed.find((x: { id: string }) => x.id === id).account_id).toBe(accounts['2100']);
    expect((await assign('suppliers', { accountId: accounts['2100'] })).body).toEqual({ updated: 0, codes: [], remaining: 0 });
  });

  it('keeps a supplier\'s bank details checked, and who last changed them', async () => {
    const bad = async (body: object) => (await create('suppliers', { code: `B-${randomUUID().slice(0, 6)}`, name: 'Bank', ...body })).body;
    expect(await bad({ iban: 'GB82 WEST 1234 5698 7654 33' })).toMatchObject({ code: 'iban_checksum', details: { iban: 'GB82WEST12345698765433' } });
    expect((await bad({ iban: 'LB62 0999 0000 0001 0019 0122 911' })).code).toBe('iban_length');
    expect((await bad({ iban: '12345' })).code).toBe('iban_format');
    expect((await bad({ swiftBic: 'BLTDLB' })).code).toBe('swift_invalid');

    const created = await create('suppliers', { code: 'BANK-1', name: 'Paid by bank', accountId: accounts['2100'] });
    const id = created.body.id;
    const listed = async () => (await call(app, 'GET', path('suppliers'), { token: alice })).body.suppliers.find((x: { id: string }) => x.id === id);
    expect(await listed()).toMatchObject({ iban: null, bank_details_changed_at: null, bank_details_changed_by_name: null });

    // Other fields leave the stamp alone; bank details set it.
    expect((await edit('suppliers', id, { phone: '01 000000' })).body.bank_details_changed_at).toBeNull();
    const set = await edit('suppliers', id, { bankName: 'Test Bank', iban: 'de89 3704 0044 0532 0130 00', swiftBic: 'deutdeff500', bankAccountNumber: '0532013000' }, bob);
    expect(set.status, JSON.stringify(set.body)).toBe(200);
    expect(set.body).toMatchObject({
      bank_name: 'Test Bank', iban: 'DE89370400440532013000', swift_bic: 'DEUTDEFF500', bank_account_number: '0532013000',
      bank_details_changed_at: expect.anything(), bank_details_changed_by_name: expect.stringContaining('parties-bob'),
    });
    // The same details again are no change.
    const stamp = set.body.bank_details_changed_at;
    expect((await edit('suppliers', id, { iban: 'DE89 3704 0044 0532 0130 00' })).body.bank_details_changed_at).toEqual(stamp);
    const cleared = await edit('suppliers', id, { iban: null, swiftBic: '' });
    expect(cleared.body).toMatchObject({ iban: null, swift_bic: null, bank_name: 'Test Bank', bank_details_changed_by_name: expect.stringContaining('parties-alice') });
    expect((await edit('suppliers', id, { iban: 'nonsense' })).body.code).toBe('iban_format');
    // Customers have no bank details here.
    expect((await call(app, 'GET', path('customers'), { token: alice })).body.customers[0]).not.toHaveProperty('iban');
  });

  it('answers 409 for a duplicate code', async () => {
    await create('customers', { code: 'DUP', name: 'First' });
    const again = await create('customers', { code: 'DUP', name: 'Second' });
    expect(again.status).toBe(409);
    expect(again.body.error).toBe('That customer code is already used');
  });
});
