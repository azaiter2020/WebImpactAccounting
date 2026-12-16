import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { TestData, call, integrationEnabled, login, startApp, type TestTenant } from '../../test/fixtures.js';

describe.skipIf(!integrationEnabled)('the currencies a company uses', () => {
  let app: FastifyInstance;
  let data: TestData;
  let A: TestTenant;
  let B: TestTenant;
  let adminA: string;   // tenant_admin of A: chooses the currencies (masterdata.currency.update)
  let adminB: string;
  let clerkA: string;   // ap_clerk of A: reads only
  let accountantA: string; // chief_accountant of A: enters rates and journals

  const token = async (label: string, tenant: TestTenant, role: string) =>
    (await login(app, (await data.user(label, { tenant, role })).email)).accessToken;
  const used = async (tok: string) =>
    (await call(app, 'GET', '/currencies?enabled=true', { token: tok })).body.currencies.map((c: { code: string }) => c.code);
  const choose = (tok: string, code: string, enabled: boolean) => call(app, 'PUT', `/currencies/${code}`, { token: tok, body: { enabled } });

  beforeAll(async () => {
    app = await startApp();
    data = new TestData();
    A = await data.tenant('cur-a');
    B = await data.tenant('cur-b');
    adminA = await token('cur-admin-a', A, 'tenant_admin');
    adminB = await token('cur-admin-b', B, 'tenant_admin');
    clerkA = await token('cur-clerk-a', A, 'ap_clerk');
    accountantA = await token('cur-ca-a', A, 'chief_accountant');
  });

  afterAll(async () => {
    await data?.cleanup();
    await app?.close();
  });

  it('starts a new company with its entity currency only, and lists the whole active catalogue', async () => {
    expect(await used(adminA)).toEqual(['USD']);
    const all = await call(app, 'GET', '/currencies', { token: clerkA });
    expect(all.status).toBe(200);
    expect(all.body.currencies.length).toBeGreaterThan(1);
    expect(all.body.currencies.find((c: { code: string }) => c.code === 'USD'))
      .toMatchObject({ code: 'USD', isActive: true, enabled: true, entityCurrency: true });
    expect(all.body.currencies.find((c: { code: string }) => c.code === 'EUR'))
      .toMatchObject({ code: 'EUR', enabled: false, entityCurrency: false, minorUnits: 2 });
  });

  it('pages the catalogue by code', async () => {
    const seen: string[] = [];
    let cursor: string | null = null;
    do {
      const res = await call(app, 'GET', `/currencies?limit=3${cursor ? `&cursor=${cursor}` : ''}`, { token: clerkA });
      seen.push(...res.body.currencies.map((c: { code: string }) => c.code));
      cursor = res.body.nextCursor;
    } while (cursor);
    expect(seen).toEqual([...seen].sort());
    expect(new Set(seen).size).toBe(seen.length);
    expect(seen).toContain('USD');
  });

  it("lets an administrator choose the company's currencies without touching another company's", async () => {
    const res = await choose(adminA, 'eur', true);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ code: 'EUR', enabled: true, entityCurrency: false });
    expect((await choose(adminA, 'EUR', true)).status).toBe(200); // choosing twice is fine
    expect(await used(adminA)).toEqual(['EUR', 'USD']);
    expect(await used(adminB)).toEqual(['USD']);
    expect((await call(app, 'GET', '/currencies/EUR', { token: adminB })).body.enabled).toBe(false);

    const stopped = await choose(adminA, 'EUR', false);
    expect(stopped.status).toBe(200);
    expect(stopped.body.enabled).toBe(false);
    expect(await used(adminA)).toEqual(['USD']);
  });

  it("keeps an entity's base currency in use", async () => {
    const res = await choose(adminA, 'USD', false);
    expect(res.status).toBe(409);
    expect(res.body.error).toMatch(/base currency/);
    expect(await used(adminA)).toEqual(['USD']);
  });

  it('refuses an unknown currency and a reader changing the choice', async () => {
    expect((await choose(adminA, 'ZZZ', true)).status).toBe(404);
    expect((await call(app, 'GET', '/currencies/ZZZ', { token: clerkA })).status).toBe(404);
    expect((await choose(clerkA, 'EUR', true)).status).toBe(403);
    expect(await used(adminA)).toEqual(['USD']);
  });

  it('no longer lets a company add or change catalogue currencies', async () => {
    expect((await call(app, 'POST', '/currencies', {
      token: adminA, body: { code: 'XQQ', nameEn: 'Mine', minorUnits: 2, precision: 4 },
    })).status).toBe(404);
    expect((await call(app, 'PATCH', '/currencies/USD', { token: adminA, body: { nameEn: 'Renamed' } })).status).toBe(404);

    // Nor through the database: the API's own role reads the catalogue only.
    const db = new pg.Client({ connectionString: process.env['DATABASE_APP_URL'] });
    await db.connect();
    try {
      await db.query("SELECT set_config('app.current_tenant_id', $1, false)", [A.tenantId]);
      expect((await db.query(`SELECT 1 FROM currency WHERE code = 'USD'`)).rowCount).toBe(1);
      await expect(db.query(`UPDATE currency SET name_en = 'Renamed' WHERE code = 'USD'`)).rejects.toThrow(/permission denied/);
      await expect(db.query(`INSERT INTO currency (code, name_en) VALUES ('XQQ', 'Mine')`)).rejects.toThrow(/permission denied/);
      await expect(db.query(`DELETE FROM currency WHERE code = 'USD'`)).rejects.toThrow(/permission denied/);
      // And a company sees and chooses only its own currencies.
      expect((await db.query('SELECT 1 FROM tenant_currency WHERE tenant_id = $1', [B.tenantId])).rowCount).toBe(0);
      await expect(db.query(`INSERT INTO tenant_currency (tenant_id, currency_code) VALUES ($1, 'EUR')`, [B.tenantId]))
        .rejects.toThrow(/row-level security/);
    } finally {
      await db.end();
    }
    expect((await data.owner.query(`SELECT name_en FROM currency WHERE code = 'USD'`)).rows[0].name_en).not.toBe('Renamed');
  });

  it('refuses rates in a currency the company does not use', async () => {
    const rate = await call(app, 'POST', '/exchange-rates', {
      token: accountantA,
      body: { fromCurrency: 'GBP', toCurrency: 'USD', rateType: 'SPOT', rate: 1.27, effectiveAt: '2026-12-01T00:00:00Z', source: 'MANUAL' },
    });
    expect(rate.status).toBe(400);
    expect(rate.body.error).toBe('Not a currency this company uses: GBP');

    // Once chosen, the rate goes in.
    expect((await choose(adminA, 'GBP', true)).status).toBe(200);
    const again = await call(app, 'POST', '/exchange-rates', {
      token: accountantA,
      body: { fromCurrency: 'GBP', toCurrency: 'USD', rateType: 'SPOT', rate: 1.27, effectiveAt: '2026-12-01T00:00:00Z', source: 'MANUAL' },
    });
    expect(again.status).toBe(201);
  });

  it("limits an account to a currency the company uses, and keeps that currency in use while the account is active", async () => {
    const account = (code: string, extra: object) => call(app, 'POST', `/entities/${A.entityId}/accounts`, {
      token: adminA,
      body: { name: code, nameAr: code, code, accountType: 'ASSET', normalBalance: 'DEBIT', activeFrom: '2026-01-01', ...extra },
    });
    const refused = await account('1150', { currencyRestriction: 'CHF' });
    expect(refused.status).toBe(400);
    expect(refused.body.error).toBe('Not a currency this company uses: CHF');
    const opened = await account('1151', { openingBalance: 10, openingBalanceCurrency: 'chf' });
    expect(opened.status).toBe(400);
    expect(opened.body.error).toBe('Not a currency this company uses: CHF');

    expect((await choose(adminA, 'CHF', true)).status).toBe(200);
    const created = await account('1150', { currencyRestriction: 'chf' });
    expect(created.status).toBe(201);
    const row = (await data.owner.query('SELECT currency_restriction, opening_balance_currency FROM account WHERE id = $1', [created.body.id])).rows[0];
    // The opening balance is in the entity's currency unless another is given.
    expect(row).toEqual({ currency_restriction: 'CHF', opening_balance_currency: 'USD' });

    expect((await call(app, 'GET', '/currencies/CHF', { token: adminA })).body).toMatchObject({ enabled: true, restrictedAccounts: 1 });
    const kept = await choose(adminA, 'CHF', false);
    expect(kept.status).toBe(409);
    expect(kept.body.error).toBe('CHF stays in use: accounts 1150 take only CHF. Deactivate them first.');
    expect(kept.body).toMatchObject({ code: 'currency_used_by_accounts', details: { currency: 'CHF', accounts: '1150' } });
    // Another company's choice is not held by A's account.
    expect((await choose(adminB, 'CHF', true)).status).toBe(200);
    expect((await choose(adminB, 'CHF', false)).status).toBe(200);

    await data.owner.query('UPDATE account SET is_active = false WHERE id = $1', [created.body.id]);
    expect((await choose(adminA, 'CHF', false)).status).toBe(200);
  });
});
