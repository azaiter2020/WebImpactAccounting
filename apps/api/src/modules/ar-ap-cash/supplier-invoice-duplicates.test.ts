import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { TestData, call, integrationEnabled, login, startApp, type TestTenant } from '../../test/fixtures.js';

/**
 * The same supplier bill entered twice: its supplier's own number is refused a second time for that
 * supplier (case and spaces aside), and an invoice for the same total within a week is pointed out.
 */
describe.skipIf(!integrationEnabled)('duplicate supplier invoices', () => {
  let app: FastifyInstance;
  let data: TestData;
  let T: TestTenant;
  let clerk: string;
  const acc: Record<string, string> = {};
  const suppliers: Record<string, string> = {};

  const path = (p: string) => `/entities/${T.entityId}/${p}`;
  const body = (supplier: string, extra: Record<string, unknown>) => ({
    supplierId: suppliers[supplier], apAccountId: acc.payable, invoiceNumber: `AP-${randomUUID().slice(0, 8)}`, invoiceDate: '2026-12-10', dueDate: '2026-12-31',
    currency: 'USD', idempotencyKey: randomUUID(), lines: [{ quantity: 1, unitPrice: 100, accountId: acc.expense }], ...extra,
  });
  const create = (supplier: string, extra: Record<string, unknown>) => call(app, 'POST', path('ap-invoices'), { token: clerk, body: body(supplier, extra) });

  beforeAll(async () => {
    app = await startApp();
    data = new TestData();
    T = await data.tenant('apdup');
    clerk = (await login(app, (await data.user('dup-clerk', { tenant: T, role: 'tenant_admin' })).email)).accessToken;
    const coa = (await data.owner.query(`INSERT INTO chart_of_accounts (legal_entity_id, name) VALUES ($1, 'Dup test') RETURNING id`, [T.entityId])).rows[0].id;
    for (const [key, code, type, normal] of [['payable', '2100', 'LIABILITY', 'CREDIT'], ['expense', '6000', 'EXPENSE', 'DEBIT']] as const) {
      acc[key] = (await data.owner.query(
        `INSERT INTO account (chart_of_accounts_id, code, name_en, name_ar, account_type, normal_balance, active_from)
         VALUES ($1, $2, $2, $2, $3, $4, '2026-01-01') RETURNING id`, [coa, code, type, normal]
      )).rows[0].id;
    }
    for (const code of ['A', 'B']) {
      suppliers[code] = (await data.owner.query(
        `INSERT INTO supplier (tenant_id, legal_entity_id, code, name, account_id) VALUES ($1, $2, $3, $3, $4) RETURNING id`, [T.tenantId, T.entityId, `DUP-${code}`, acc.payable]
      )).rows[0].id;
    }
  });

  afterAll(async () => {
    await data?.cleanup();
    await app?.close();
  });

  it('refuses the supplier\'s own invoice number a second time for that supplier', async () => {
    const first = await create('A', { invoiceNumber: 'AP-DUP-1', supplierReference: ' INV-77 ' });
    expect(first.status, JSON.stringify(first.body)).toBe(201);
    const again = await create('A', { supplierReference: 'inv-77' });
    expect(again.status).toBe(409);
    expect(again.body).toMatchObject({ code: 'ap_invoice_reference_used', details: { reference: 'inv-77', number: 'AP-DUP-1' } });

    // Another supplier may use the same number; no number is no check.
    expect((await create('B', { supplierReference: 'INV-77' })).status).toBe(201);
    expect((await create('A', {})).status).toBe(201);
    expect((await create('A', { supplierReference: '  ' })).status).toBe(201);

    // Changing a draft: its own number is fine, another invoice's is not.
    const second = await create('A', { supplierReference: 'INV-78' });
    const edit = (reference: string) => call(app, 'PUT', path(`ap-invoices/${second.body.id}`), {
      token: clerk, body: { ...body('A', { supplierReference: reference }), invoiceNumber: second.body.invoice_number, idempotencyKey: undefined },
    });
    expect((await edit('INV-78')).status).toBe(200);
    const clash = await edit('Inv-77');
    expect(clash.status).toBe(409);
    expect(clash.body.code).toBe('ap_invoice_reference_used');

    // The database refuses it even if the check were passed by (two saves at once).
    await expect(data.owner.query(`UPDATE ap_invoice SET supplier_reference = 'INV-77' WHERE id = $1`, [second.body.id])).rejects.toThrow(/ap_invoice_supplier_reference_once/);
  });

  it('points out an invoice from the same supplier for the same total within a week', async () => {
    const one = await create('B', { supplierReference: 'B-1', invoiceDate: '2026-12-01', lines: [{ quantity: 1, unitPrice: 333.33, accountId: acc.expense }] });
    const near = await create('B', { supplierReference: 'B-2', invoiceDate: '2026-12-06', lines: [{ quantity: 1, unitPrice: 333.33, accountId: acc.expense }] });
    await create('B', { supplierReference: 'B-3', invoiceDate: '2026-12-20', lines: [{ quantity: 1, unitPrice: 333.33, accountId: acc.expense }] });
    await create('B', { supplierReference: 'B-4', invoiceDate: '2026-12-02', lines: [{ quantity: 1, unitPrice: 333.34, accountId: acc.expense }] });
    await create('A', { supplierReference: 'A-9', invoiceDate: '2026-12-02', lines: [{ quantity: 1, unitPrice: 333.33, accountId: acc.expense }] });

    const read = (await call(app, 'GET', path(`ap-invoices/${one.body.id}`), { token: clerk })).body;
    expect(read.possibleDuplicates).toEqual([
      { id: near.body.id, number: near.body.invoice_number, supplierReference: 'B-2', date: '2026-12-06', total: '333.3300', status: 'DRAFT' },
    ]);
    const lonely = (await call(app, 'GET', path(`ap-invoices/${(await create('B', { supplierReference: 'B-5', invoiceDate: '2026-11-01' })).body.id}`), { token: clerk })).body;
    expect(lonely.possibleDuplicates).toEqual([]);
  });
});
