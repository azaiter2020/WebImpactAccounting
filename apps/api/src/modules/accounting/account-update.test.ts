import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { TestData, call, integrationEnabled, login, startApp, type TestTenant } from '../../test/fixtures.js';

describe.skipIf(!integrationEnabled)('chart of accounts: list and update', () => {
  let app: FastifyInstance;
  let data: TestData;
  let T: TestTenant;
  let token: string;
  let adminId: string;
  let accountantToken: string;
  let outsiderToken: string;

  beforeAll(async () => {
    app = await startApp();
    data = new TestData();
    T = await data.tenant('coa-update');
    const other = await data.tenant('coa-update-other');
    const admin = await data.user('cu-admin', { tenant: T, role: 'tenant_admin' });
    adminId = admin.id;
    token = (await login(app, admin.email)).accessToken;
    // Reads the chart (prepares journals) but can't manage it.
    accountantToken = (await login(app, (await data.user('cu-acct', { tenant: T, role: 'general_accountant' })).email)).accessToken;
    outsiderToken = (await login(app, (await data.user('cu-out', { tenant: other, role: 'tenant_admin' })).email)).accessToken;
  });

  afterAll(async () => {
    await data?.cleanup();
    await app?.close();
  });

  const create = async (code: string, accountType: string, extra: object = {}) => {
    const res = await call(app, 'POST', `/entities/${T.entityId}/accounts`, {
      token,
      body: { name: `Account ${code}`, nameAr: `حساب ${code}`, code, accountType, normalBalance: ['ASSET', 'EXPENSE'].includes(accountType) ? 'DEBIT' : 'CREDIT', activeFrom: '2026-01-01', ...extra },
    });
    expect(res.status).toBe(201);
    return res.body.id as string;
  };

  const update = (accountId: string, body: object, tok = token, entityId = T.entityId) =>
    call(app, 'PATCH', `/entities/${entityId}/accounts/${accountId}`, { token: tok, body });

  const list = (query = '', tok = token) => call(app, 'GET', `/entities/${T.entityId}/accounts${query}`, { token: tok });

  /** A posted two-line journal inserted directly. */
  async function posted(dr: string, cr: string, amount: number) {
    const number = `CU-${randomUUID().slice(0, 8)}`;
    const id = (await data.owner.query(
      `INSERT INTO journal_header (tenant_id, legal_entity_id, journal_number, source, accounting_date, document_date,
         period_id, transaction_currency, exchange_rate, functional_currency, idempotency_key, created_by, status, posted_at)
       VALUES ($1, $2, $3, 'MANUAL', '2026-12-05', '2026-12-05', $4, 'USD', 1, 'USD', $3, $5, 'POSTED', NOW()) RETURNING id`,
      [T.tenantId, T.entityId, number, T.periodId, randomUUID()]
    )).rows[0].id;
    await data.owner.query(
      `INSERT INTO journal_line (journal_id, line_number, account_id, debit_func, credit_func, currency, exchange_rate, description)
       VALUES ($1, 1, $2, $4, 0, 'USD', 1, 'dr'), ($1, 2, $3, 0, $4, 'USD', 1, 'cr')`,
      [id, dr, cr, amount]
    );
  }

  it('lists every account in code order across pages', async () => {
    // Created out of code order, so ids and codes sort differently.
    for (const code of ['1300', '1100', '1500', '1200', '1400']) await create(code, 'ASSET');
    const seen: string[] = [];
    let cursor: string | null = null;
    do {
      const res = await list(`?limit=2${cursor ? `&cursor=${cursor}` : ''}`);
      expect(res.status).toBe(200);
      seen.push(...res.body.accounts.map((a: { code: string }) => a.code));
      cursor = res.body.nextCursor;
    } while (cursor);
    expect(seen.filter((c) => c.startsWith('1'))).toEqual(['1100', '1200', '1300', '1400', '1500']);
  });

  it('filters on active and control accounts given as text', async () => {
    const idle = await create('1900', 'ASSET');
    expect((await update(idle, { isActive: false })).status).toBe(200);
    const control = await create('1950', 'ASSET', { isControlAccount: true });

    const active = await list('?isActive=true&limit=100');
    expect(active.status).toBe(200);
    expect(active.body.accounts.map((a: { id: string }) => a.id)).not.toContain(idle);
    const inactive = await list('?isActive=false&limit=100');
    expect(inactive.body.accounts.map((a: { id: string }) => a.id)).toEqual([idle]);
    const controls = await list('?isControlAccount=true&limit=100');
    expect(controls.body.accounts.map((a: { id: string }) => a.id)).toEqual([control]);
  });

  it('returns the posting flags and the currency restriction', async () => {
    const id = await create('1960', 'ASSET', { blockedForPosting: true, reconciliationRequired: true, sortOrder: 7 });
    const account = (await list('?limit=100')).body.accounts.find((a: { id: string }) => a.id === id);
    expect(account).toMatchObject({
      blockedForPosting: true, reconciliationRequired: true, currencyRestriction: null, sortOrder: 7, activeFrom: '2026-01-01', activeTo: null,
    });
  });

  it('renames an account and changes its flags, keeping what is left out', async () => {
    const id = await create('4100', 'REVENUE', { plClassification: 'REVENUE' });
    const res = await update(id, { name: 'Sales of goods', blockedForPosting: true, activeTo: '2026-12-31' });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      id, code: '4100', nameEn: 'Sales of goods', nameAr: 'حساب 4100', accountType: 'REVENUE', normalBalance: 'CREDIT',
      blockedForPosting: true, activeTo: '2026-12-31', plClassification: 'REVENUE', isActive: true,
    });
    const cleared = await update(id, { activeTo: null, blockedForPosting: false });
    expect(cleared.body).toMatchObject({ activeTo: null, blockedForPosting: false, nameEn: 'Sales of goods' });
  });

  it('records who changed the account', async () => {
    const id = await create('4150', 'REVENUE');
    await update(id, { nameAr: 'مبيعات' });
    const events = await data.owner.query(
      `SELECT actor_id, after_state->>'name_ar' AS name_ar FROM audit_event WHERE action = 'account.update' AND subject_id = $1`,
      [id]
    );
    expect(events.rows).toEqual([{ actor_id: adminId, name_ar: 'مبيعات' }]);
  });

  it('moves an account under another one, but never under itself, its own sub-accounts or another type', async () => {
    const parent = await create('5000', 'EXPENSE');
    const child = await create('5100', 'EXPENSE');
    const grandchild = await create('5110', 'EXPENSE', { parentId: child });

    const moved = await update(child, { parentId: parent });
    expect(moved.status).toBe(200);
    expect(moved.body.parentId).toBe(parent);

    expect((await update(parent, { parentId: parent })).status).toBe(400);
    const loop = await update(parent, { parentId: grandchild });
    expect(loop.status).toBe(400);
    expect(loop.body.error).toMatch(/own sub-accounts/);

    const revenue = await create('5900', 'REVENUE');
    const mixed = await update(child, { parentId: revenue });
    expect(mixed.status).toBe(400);
    expect(mixed.body.error).toMatch(/same type/);
    const created = await call(app, 'POST', `/entities/${T.entityId}/accounts`, {
      token, body: { name: 'x', nameAr: 'x', code: '5910', accountType: 'EXPENSE', normalBalance: 'DEBIT', activeFrom: '2026-01-01', parentId: revenue },
    });
    expect(created.status).toBe(400);
    expect(created.body.error).toMatch(/same type/);

    expect((await update(child, { parentId: null })).body.parentId).toBeNull();
    expect((await update(child, { parentId: randomUUID() })).status).toBe(400);
  });

  it('refuses a last active day before the first', async () => {
    const id = await create('5200', 'EXPENSE');
    const res = await update(id, { activeTo: '2025-12-31' });
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/2026-01-01/);
  });

  it('refuses to make an account inactive while it is in use', async () => {
    const parent = await create('6000', 'EXPENSE');
    await create('6100', 'EXPENSE', { parentId: parent });
    const withChild = await update(parent, { isActive: false });
    expect(withChild.status).toBe(409);
    expect(withChild.body.error).toMatch(/sub-accounts \(6100\)/);

    const receivable = await create('1210', 'ASSET', { isControlAccount: true });
    await data.owner.query(
      `INSERT INTO customer (tenant_id, legal_entity_id, code, name, account_id) VALUES ($1, $2, 'CU-C1', 'Customer', $3)`,
      [T.tenantId, T.entityId, receivable]
    );
    const withCustomer = await update(receivable, { isActive: false });
    expect(withCustomer.status).toBe(409);
    expect(withCustomer.body.error).toMatch(/1 active customer/);

    const cash = await create('1010', 'ASSET');
    const income = await create('4200', 'REVENUE');
    await posted(cash, income, 250);
    const withBalance = await update(income, { isActive: false });
    expect(withBalance.status).toBe(409);
    expect(withBalance.body.error).toMatch(/posted balance of -250/);

    // Back to zero: it can go.
    await posted(income, cash, 250);
    const cleared = await update(income, { isActive: false });
    expect(cleared.status).toBe(200);
    expect(cleared.body.isActive).toBe(false);
    expect((await update(income, { isActive: true })).body.isActive).toBe(true);
  });

  it('needs a field to change and the permission to manage the chart', async () => {
    const id = await create('7000', 'EXPENSE');
    expect((await update(id, {})).status).toBe(400);
    expect((await update(id, { name: 'x' }, accountantToken)).status).toBe(403);
    expect((await list('', accountantToken)).status).toBe(200);
  });

  it('keeps other companies out', async () => {
    const id = await create('7100', 'EXPENSE');
    const res = await update(id, { name: 'taken' }, outsiderToken);
    expect([403, 404]).toContain(res.status);
    const after = (await list('?limit=100')).body.accounts.find((a: { id: string }) => a.id === id);
    expect(after.nameEn).toBe('Account 7100');
    expect((await update(randomUUID(), { name: 'x' })).status).toBe(404);
  });
});
