import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { TestData, call, integrationEnabled, login, startApp, type TestTenant } from '../../test/fixtures.js';

describe.skipIf(!integrationEnabled)('exchange rates', () => {
  let app: FastifyInstance;
  let data: TestData;
  let A: TestTenant;
  let B: TestTenant;
  let tokenA: string;   // chief_accountant of A: creates rates
  let tokenB: string;   // chief_accountant of B
  let clerkA: string;   // ap_clerk of A: reads only
  let adminA: string;   // tenant_admin of A: deletes (masterdata.exchangerate.update)
  const shared: string[] = [];
  // A random instant on 2026-11-30, so parallel runs never collide on the shared unique key.
  const at = `2026-11-30T${String(Math.floor(Math.random() * 24)).padStart(2, '0')}:${String(Math.floor(Math.random() * 60)).padStart(2, '0')}:`
    + `${String(Math.floor(Math.random() * 60)).padStart(2, '0')}.${String(Math.floor(Math.random() * 1000)).padStart(3, '0')}Z`;

  const token = async (label: string, tenant: TestTenant, role: string) =>
    (await login(app, (await data.user(label, { tenant, role })).email)).accessToken;

  beforeAll(async () => {
    app = await startApp();
    data = new TestData();
    A = await data.tenant('rates-a');
    B = await data.tenant('rates-b');
    await data.currencies(A, 'CHF', 'JPY', 'GBP');
    await data.currencies(B, 'CHF', 'JPY', 'GBP');
    tokenA = await token('rates-ca-a', A, 'chief_accountant');
    tokenB = await token('rates-ca-b', B, 'chief_accountant');
    clerkA = await token('rates-clerk-a', A, 'ap_clerk');
    adminA = await token('rates-admin-a', A, 'tenant_admin');
    // A shared rate (market data, no tenant) at the same instant as A's own CHF rate below.
    shared.push((await data.owner.query(
      `INSERT INTO exchange_rate (from_currency, to_currency, rate_type, rate, effective_at, source)
       VALUES ('CHF', 'JPY', 'SPOT', 170, $1, 'CENTRAL_BANK') RETURNING id`, [at]
    )).rows[0].id);
  });

  afterAll(async () => {
    if (shared.length) await data?.owner.query('DELETE FROM exchange_rate WHERE id = ANY($1::uuid[])', [shared]);
    await data?.cleanup();
    await app?.close();
  });

  const create = (body: Record<string, unknown>, tok = tokenA) => call(app, 'POST', '/exchange-rates', {
    token: tok,
    body: { fromCurrency: 'CHF', toCurrency: 'JPY', rateType: 'SPOT', rate: 171.5, effectiveAt: at, source: 'MANUAL', ...body },
  });
  // Only the instant this test writes: the database may hold other CHF/JPY rates
  // (shared ones from the rate feed, say) on other dates.
  const list = async (tok: string, query = `fromCurrency=CHF&toCurrency=JPY&effectiveFrom=${at}&effectiveTo=${at}`) =>
    (await call(app, 'GET', `/exchange-rates?${query}`, { token: tok })).body;

  it("records a company's own rate", async () => {
    const res = await create({ sourceReference: '  Bank quote 42 ', fromCurrency: 'chf' });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({
      fromCurrency: 'CHF', toCurrency: 'JPY', rateType: 'SPOT', rate: 171.5, effectiveAt: new Date(at).toISOString(),
      source: 'MANUAL', sourceReference: 'Bank quote 42', isOfficial: false, shared: false,
    });
    const row = (await data.owner.query('SELECT tenant_id FROM exchange_rate WHERE id = $1', [res.body.id])).rows[0];
    expect(row.tenant_id).toBe(A.tenantId);
  });

  it('refuses a duplicate, a rate to the same currency and an unknown currency', async () => {
    expect((await create({})).status).toBe(409);
    const same = await create({ toCurrency: 'CHF', effectiveAt: '2026-11-01T00:00:00Z' });
    expect(same.status).toBe(400);
    expect(same.body.error).toMatch(/two different currencies/);
    const unknown = await create({ fromCurrency: 'ZZZ', effectiveAt: '2026-11-01T00:00:00Z' });
    expect(unknown.status).toBe(400);
    expect(unknown.body.error).toBe('Not a currency this company uses: ZZZ');
  });

  it("shows each company its own rates and the shared ones, never another company's", async () => {
    const seenByA = await list(tokenA);
    // Same instant: A's own rate first, then the shared one.
    expect(seenByA.rates.map((r: { rate: number; shared: boolean }) => [r.rate, r.shared])).toEqual([[171.5, false], [170, true]]);
    const seenByB = await list(tokenB);
    expect(seenByB.rates.map((r: { rate: number }) => r.rate)).toEqual([170]);
    // B may record its own rate at the same instant: the key is per owner.
    expect((await create({ rate: 169 }, tokenB)).status).toBe(201);
    expect((await list(tokenA)).rates.map((r: { rate: number }) => r.rate)).toEqual([171.5, 170]);
    const own = (await list(tokenA)).rates[0].id;
    expect((await call(app, 'GET', `/exchange-rates/${own}`, { token: tokenB })).status).toBe(404);
  });

  it('pages newest first without gaps or repeats', async () => {
    for (const day of ['01', '02', '03']) {
      expect((await create({ fromCurrency: 'GBP', toCurrency: 'JPY', rate: Number(`19${day}`), effectiveAt: `2026-10-${day}T00:00:00Z` })).status).toBe(201);
    }
    const seen: number[] = [];
    let cursor: string | null = null;
    do {
      const page: { rates: Array<{ rate: number }>; nextCursor: string | null } =
        await list(tokenA, `fromCurrency=GBP&toCurrency=JPY&effectiveFrom=2026-10-01T00:00:00Z&effectiveTo=2026-10-03T00:00:00Z&limit=2${cursor ? `&cursor=${cursor}` : ''}`);
      seen.push(...page.rates.map((r) => r.rate));
      cursor = page.nextCursor;
    } while (cursor);
    expect(seen).toEqual([1903, 1902, 1901]);
  });

  it('needs the create permission to record and the read permission to list', async () => {
    expect((await create({ effectiveAt: '2026-09-01T00:00:00Z' }, clerkA)).status).toBe(403);
    expect((await call(app, 'GET', '/exchange-rates', { token: clerkA })).status).toBe(200);
  });

  it("deletes a company's own rate, but not a shared one or another company's", async () => {
    const mine = (await create({ effectiveAt: '2026-08-01T00:00:00Z' })).body.id;
    expect((await call(app, 'DELETE', `/exchange-rates/${mine}`, { token: tokenA })).status).toBe(403); // no update permission
    expect((await call(app, 'DELETE', `/exchange-rates/${shared[0]}`, { token: adminA })).status).toBe(403);
    const theirs = (await create({ effectiveAt: '2026-08-01T00:00:00Z' }, tokenB)).body.id;
    expect((await call(app, 'DELETE', `/exchange-rates/${theirs}`, { token: adminA })).status).toBe(404);
    expect((await call(app, 'DELETE', `/exchange-rates/${mine}`, { token: adminA })).status).toBe(204);
    expect((await call(app, 'GET', `/exchange-rates/${mine}`, { token: tokenA })).status).toBe(404);
  });

  it('stops a company changing, deleting or adding shared rates in the database itself', async () => {
    // The API's own database role, scoped to tenant A as a request is.
    const db = new pg.Client({ connectionString: process.env['DATABASE_APP_URL'] });
    await db.connect();
    try {
      await db.query("SELECT set_config('app.current_tenant_id', $1, false)", [A.tenantId]);
      expect((await db.query('SELECT 1 FROM exchange_rate WHERE id = $1', [shared[0]])).rowCount).toBe(1);
      expect((await db.query('DELETE FROM exchange_rate WHERE id = $1', [shared[0]])).rowCount).toBe(0);
      await expect(db.query('UPDATE exchange_rate SET rate = 1 WHERE id = $1', [shared[0]])).rejects.toThrow(/permission denied/);
      await expect(db.query(
        `INSERT INTO exchange_rate (tenant_id, from_currency, to_currency, rate_type, rate, effective_at, source)
         VALUES (NULL, 'CHF', 'JPY', 'CLOSING', 1, now(), 'MANUAL')`
      )).rejects.toThrow(/row-level security/);
    } finally {
      await db.end();
    }
    expect((await data.owner.query('SELECT rate::text FROM exchange_rate WHERE id = $1', [shared[0]])).rows[0].rate).toBe('170.00000000');
  });
});
