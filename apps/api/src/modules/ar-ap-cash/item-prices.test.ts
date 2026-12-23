import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { TestData, call, integrationEnabled, login, startApp, type TestTenant } from '../../test/fixtures.js';

describe.skipIf(!integrationEnabled)('the prices an item was sold and bought at', () => {
  let app: FastifyInstance;
  let data: TestData;
  let T: TestTenant;
  let preparer: string;
  let approver: string;
  let buyer: string;
  const acc: Record<string, string> = {};
  let customerId: string;
  let supplierId: string;
  let jar: string;

  const invoice = async (kind: 'ar' | 'ap', date: string, lines: Array<Record<string, unknown>>, rate?: number, post = true) => {
    const created = await call(app, 'POST', `/entities/${T.entityId}/${kind}-invoices`, {
      token: preparer,
      body: {
        ...(kind === 'ar' ? { customerId, arAccountId: acc.receivable } : { supplierId, apAccountId: acc.payable }),
        invoiceNumber: `${kind.toUpperCase()}-${randomUUID().slice(0, 6)}`, invoiceDate: date, dueDate: '2026-12-31',
        currency: rate ? 'EUR' : 'USD', ...(rate ? { exchangeRate: rate } : {}), idempotencyKey: randomUUID(),
        lines: lines.map((l) => ({ accountId: kind === 'ar' ? acc.revenue : acc.expense, ...l })),
      },
    });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    if (post) expect((await call(app, 'POST', `/entities/${T.entityId}/${kind}-invoices/${created.body.id}/post`, { token: approver, body: {} })).status).toBe(200);
    return created.body;
  };

  beforeAll(async () => {
    app = await startApp();
    data = new TestData();
    T = await data.tenant('item-prices');
    await data.currencies(T, 'EUR');
    preparer = (await login(app, (await data.user('ip-preparer', { tenant: T, role: 'tenant_admin' })).email)).accessToken;
    approver = (await login(app, (await data.user('ip-approver', { tenant: T, role: 'tenant_admin' })).email)).accessToken;
    buyer = (await login(app, (await data.user('ip-ap', { tenant: T, role: 'ap_clerk' })).email)).accessToken;
    const coa = (await data.owner.query(`INSERT INTO chart_of_accounts (legal_entity_id, name) VALUES ($1, 'Item prices test') RETURNING id`, [T.entityId])).rows[0].id;
    for (const [key, code, type, normal] of [
      ['receivable', '1100', 'ASSET', 'DEBIT'], ['payable', '2100', 'LIABILITY', 'CREDIT'], ['revenue', '4000', 'REVENUE', 'CREDIT'], ['expense', '6000', 'EXPENSE', 'DEBIT'],
    ] as const) {
      acc[key] = (await data.owner.query(
        `INSERT INTO account (chart_of_accounts_id, code, name_en, name_ar, account_type, normal_balance, active_from)
         VALUES ($1, $2, $2, $2, $3, $4, '2026-01-01') RETURNING id`, [coa, code, type, normal]
      )).rows[0].id;
    }
    customerId = (await data.owner.query(
      `INSERT INTO customer (tenant_id, legal_entity_id, code, name, account_id) VALUES ($1, $2, 'IP-C', 'Cedar Foods', $3) RETURNING id`, [T.tenantId, T.entityId, acc.receivable]
    )).rows[0].id;
    supplierId = (await data.owner.query(
      `INSERT INTO supplier (tenant_id, legal_entity_id, code, name, account_id) VALUES ($1, $2, 'IP-S', 'Glass Works', $3) RETURNING id`, [T.tenantId, T.entityId, acc.payable]
    )).rows[0].id;
    const uom = (await data.owner.query(`INSERT INTO uom (tenant_id, legal_entity_id, code, name) VALUES ($1, $2, 'EA', 'Each') RETURNING id`, [T.tenantId, T.entityId])).rows[0].id;
    jar = (await data.owner.query(
      `INSERT INTO item (tenant_id, legal_entity_id, code, name, base_uom_id) VALUES ($1, $2, 'IP-JAR', 'Jar', $3) RETURNING id`, [T.tenantId, T.entityId, uom]
    )).rows[0].id;
  });

  afterAll(async () => {
    await data?.cleanup();
    await app?.close();
  });

  it('lists posted sales of the item newest first, in both currencies, with lowest, highest and weighted average', async () => {
    const first = await invoice('ar', '2026-12-02', [{ itemId: jar, quantity: 10, unitPrice: 2 }, { quantity: 1, unitPrice: 99 }]);
    await invoice('ar', '2026-12-09', [{ itemId: jar, quantity: 5, unitPrice: 3 }], 1.2);
    await invoice('ar', '2026-12-10', [{ itemId: jar, quantity: 50, unitPrice: 1 }], undefined, false); // a draft: not a price yet
    const res = await call(app, 'GET', `/entities/${T.entityId}/items/${jar}/sales-prices`, { token: approver });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.item).toEqual({ id: jar, code: 'IP-JAR', name: 'Jar', nameAr: null });
    expect(res.body.lines.map((l: Record<string, string>) => [l.date, l.partyCode, l.quantity, l.unitPrice, l.currency, l.unitPriceFunctional])).toEqual([
      ['2026-12-09', 'IP-C', '5.0000', '3.0000', 'EUR', '3.6000'],
      ['2026-12-02', 'IP-C', '10.0000', '2.0000', 'USD', '2.0000'],
    ]);
    expect(res.body.lines[1].invoiceId).toBe(first.id);
    // (10 x 2 + 5 x 3.6) / 15 = 2.5333
    expect(res.body.summary).toEqual({ lowest: '2.0000', highest: '3.6000', average: '2.5333', quantity: '15.0000' });
    const one = await call(app, 'GET', `/entities/${T.entityId}/items/${jar}/sales-prices?limit=1`, { token: approver });
    expect(one.body.lines).toHaveLength(1);
  });

  it('lists purchases for those who read supplier invoices only, and knows no item of another company', async () => {
    await invoice('ap', '2026-12-05', [{ itemId: jar, quantity: 20, unitPrice: 1.25 }]);
    const bought = await call(app, 'GET', `/entities/${T.entityId}/items/${jar}/purchase-prices`, { token: buyer });
    expect(bought.status, JSON.stringify(bought.body)).toBe(200);
    expect(bought.body.lines.map((l: Record<string, string>) => [l.partyCode, l.unitPrice])).toEqual([['IP-S', '1.2500']]);
    expect((await call(app, 'GET', `/entities/${T.entityId}/items/${jar}/sales-prices`, { token: buyer })).status).toBe(403);
    const none = await call(app, 'GET', `/entities/${T.entityId}/items/${randomUUID()}/purchase-prices`, { token: approver });
    expect([none.status, none.body.code]).toEqual([404, 'item_not_found']);
    expect((await call(app, 'GET', `/entities/${T.entityId}/items/${jar}/sales-prices?limit=0`, { token: approver })).status).toBe(400);
  });

  it('gives the last price paid to a supplier for each item, in the currency asked', async () => {
    await invoice('ap', '2026-12-12', [{ itemId: jar, quantity: 4, unitPrice: 1.4 }]);
    await invoice('ap', '2026-12-13', [{ itemId: jar, quantity: 4, unitPrice: 9 }], undefined, false); // a draft is no price
    await invoice('ap', '2026-12-14', [{ itemId: jar, quantity: 4, unitPrice: 1.1 }], 1.2);
    const usd = await call(app, 'GET', `/entities/${T.entityId}/suppliers/${supplierId}/last-prices?currency=usd`, { token: buyer });
    expect(usd.status, JSON.stringify(usd.body)).toBe(200);
    expect(usd.body.currency).toBe('USD');
    expect(usd.body.prices).toEqual([expect.objectContaining({ itemId: jar, unitPrice: '1.4000', date: '2026-12-12' })]);
    const eur = (await call(app, 'GET', `/entities/${T.entityId}/suppliers/${supplierId}/last-prices?currency=EUR`, { token: buyer })).body;
    expect(eur.prices.map((p: { unitPrice: string }) => p.unitPrice)).toEqual(['1.1000']);
    const other = await call(app, 'GET', `/entities/${T.entityId}/suppliers/${randomUUID()}/last-prices?currency=USD`, { token: buyer });
    expect([other.status, other.body.code]).toEqual([404, 'supplier_not_found']);
  });
});
