import { Buffer } from 'node:buffer';
import { randomUUID } from 'node:crypto';
import { readFile, rm } from 'node:fs/promises';
import nodePath from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { TestData, call, integrationEnabled, login, startApp, type TestTenant } from '../../test/fixtures.js';
import { attachmentDirectory } from '../attachments/routes.js';

describe.skipIf(!integrationEnabled)('Editing and deleting draft invoices', () => {
  let app: FastifyInstance;
  let data: TestData;
  let T: TestTenant;
  let alice: string; // prepares
  let bob: string;   // edits alice's drafts, or approves
  let carol: string; // approves
  let auditor: string;
  const accounts: Record<string, string> = {};
  let customerId: string;
  let otherCustomerId: string;
  let supplierId: string;

  beforeAll(async () => {
    app = await startApp();
    data = new TestData();
    T = await data.tenant('inv-drafts');
    await data.currencies(T, 'EUR');
    const token = async (label: string, role: string) => (await login(app, (await data.user(label, { tenant: T, role })).email)).accessToken;
    alice = await token('inv-drafts-alice', 'tenant_admin');
    bob = await token('inv-drafts-bob', 'tenant_admin');
    carol = await token('inv-drafts-carol', 'tenant_admin');
    auditor = await token('inv-drafts-auditor', 'auditor');
    const coa = (await data.owner.query(
      `INSERT INTO chart_of_accounts (legal_entity_id, name) VALUES ($1, 'Draft invoices test') RETURNING id`, [T.entityId]
    )).rows[0].id;
    for (const [code, type, balance] of [
      ['1100', 'ASSET', 'DEBIT'], ['2100', 'LIABILITY', 'CREDIT'], ['4000', 'REVENUE', 'CREDIT'], ['4100', 'REVENUE', 'CREDIT'], ['5000', 'EXPENSE', 'DEBIT'],
    ] as const) {
      accounts[code] = (await data.owner.query(
        `INSERT INTO account (chart_of_accounts_id, code, name_en, name_ar, account_type, normal_balance, active_from)
         VALUES ($1, $2, $2, $2, $3, $4, '2026-01-01') RETURNING id`, [coa, code, type, balance]
      )).rows[0].id;
    }
    const party = async (path: string, body: object) =>
      (await call(app, 'POST', `/entities/${T.entityId}/${path}`, { token: alice, body })).body.id as string;
    customerId = await party('customers', { code: 'C1', name: 'First', accountId: accounts['1100'] });
    otherCustomerId = await party('customers', { code: 'C2', name: 'Second', accountId: accounts['1100'] });
    supplierId = await party('suppliers', { code: 'S1', name: 'Supplier', accountId: accounts['2100'] });
  });

  afterAll(async () => {
    await data?.cleanup();
    await app?.close();
  });

  const path = (p: string) => `/entities/${T.entityId}/${p}`;
  const arBody = (over: object = {}) => ({
    customerId, invoiceNumber: `INV-${randomUUID().slice(0, 8)}`, invoiceDate: '2026-12-08', dueDate: '2027-01-07', currency: 'USD',
    arAccountId: accounts['1100'], lines: [{ unitPrice: 100, accountId: accounts['4000'] }], ...over,
  });
  const createAr = async (over: object = {}) => {
    const res = await call(app, 'POST', path('ar-invoices'), { token: alice, body: { ...arBody(over), idempotencyKey: randomUUID() } });
    expect(res.status).toBe(201);
    return res.body.id as string;
  };
  const detail = async (kind: 'ar' | 'ap', id: string) => (await call(app, 'GET', path(`${kind}-invoices/${id}`), { token: alice })).body;

  it('replaces a draft: header, lines and totals', async () => {
    const id = await createAr();
    const res = await call(app, 'PUT', path(`ar-invoices/${id}`), {
      token: alice,
      body: arBody({
        customerId: otherCustomerId, invoiceNumber: 'INV-EDITED', currency: 'eur', exchangeRate: 1.1, taxAccountId: accounts['2100'],
        lines: [
          { description: 'Design', quantity: 2, unitPrice: 150, taxAmount: 33, accountId: accounts['4100'] },
          { unitPrice: 0.5, accountId: accounts['4000'] },
        ],
      }),
    });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ id, invoice_number: 'INV-EDITED', status: 'DRAFT', exchangeRate: '1.10000000' });
    const invoice = await detail('ar', id);
    expect(invoice).toMatchObject({
      invoiceNumber: 'INV-EDITED', partyId: otherCustomerId, currency: 'EUR', subtotal: '300.5000', taxAmount: '33.0000', total: '333.5000',
      exchangeRate: '1.10000000', status: 'DRAFT',
    });
    // The number emptied: the draft keeps the one it has.
    const emptied = await call(app, 'PUT', path(`ar-invoices/${await createAr({ invoiceNumber: 'INV-KEPT' })}`), { token: alice, body: arBody({ invoiceNumber: ' ' }) });
    expect(emptied.body).toMatchObject({ invoice_number: 'INV-KEPT', status: 'DRAFT' });
    expect(invoice.lastEditedBy).toBeTruthy();
    expect(invoice.lines.map((l: { lineNumber: number; description: string; lineTotal: string; accountId: string | null }) => [l.lineNumber, l.description, l.lineTotal, l.accountId])).toEqual([
      [1, 'Design', '333.0000', accounts['4100']],
      [2, null, '0.5000', accounts['4000']],
    ]);
  });

  it('takes tax only with the account it goes to, on saving and on posting', async () => {
    const taxed = { lines: [{ unitPrice: 100, taxAmount: 11, accountId: accounts['4000'] }] };
    const refused = await call(app, 'POST', path('ar-invoices'), { token: alice, body: { ...arBody(taxed), idempotencyKey: randomUUID() } });
    expect([refused.status, refused.body.code]).toEqual([400, 'invoice_tax_account_missing']);
    const id = await createAr({ ...taxed, taxAccountId: accounts['2100'] });
    const edited = await call(app, 'PUT', path(`ar-invoices/${id}`), { token: alice, body: arBody(taxed) });
    expect([edited.status, edited.body.code]).toEqual([400, 'invoice_tax_account_missing']);
    // A draft from before this was asked for.
    await data.owner.query('UPDATE ar_invoice SET tax_account_id = NULL WHERE id = $1', [id]);
    const posted = await call(app, 'POST', path(`ar-invoices/${id}/post`), { token: bob, body: {} });
    expect([posted.status, posted.body.code]).toEqual([400, 'invoice_tax_account_missing']);
  });

  it('refuses edits that create would refuse', async () => {
    const id = await createAr();
    const taken = await createAr({ invoiceNumber: 'INV-TAKEN' });
    expect(taken).toBeTruthy();
    const put = (over: object) => call(app, 'PUT', path(`ar-invoices/${id}`), { token: alice, body: arBody(over) });
    expect((await put({ invoiceNumber: 'INV-TAKEN' })).status).toBe(409);
    expect((await put({ currency: 'GBP' })).body.error).toBe('Not a currency this company uses: GBP');
    expect((await put({ customerId: randomUUID() })).status).toBe(404);
    expect((await put({ lines: [] })).status).toBe(400);
    expect((await call(app, 'PUT', path('ar-invoices/not-a-uuid'), { token: alice, body: arBody() })).status).toBe(400);
    expect((await call(app, 'PUT', path(`ar-invoices/${randomUUID()}`), { token: alice, body: arBody() })).status).toBe(404);
    expect((await call(app, 'PUT', path(`ar-invoices/${id}`), { token: auditor, body: arBody() })).status).toBe(403);
    // An AP route doesn't reach an AR invoice.
    expect((await call(app, 'DELETE', path(`ap-invoices/${id}`), { token: alice })).status).toBe(404);
  });

  it('keeps the last editor from posting, as well as the creator', async () => {
    const id = await createAr();
    expect((await call(app, 'PUT', path(`ar-invoices/${id}`), { token: bob, body: arBody({ invoiceNumber: 'INV-BOB' }) })).status).toBe(200);
    const byEditor = await call(app, 'POST', path(`ar-invoices/${id}/post`), { token: bob });
    expect(byEditor.status).toBe(403);
    expect(byEditor.body.error).toBe('Segregation of duties: you cannot approve an invoice you edited');
    expect((await call(app, 'POST', path(`ar-invoices/${id}/post`), { token: alice })).status).toBe(403);
    const posted = await call(app, 'POST', path(`ar-invoices/${id}/post`), { token: carol });
    expect(posted.status).toBe(200);
    expect(posted.body.status).toBe('POSTED');

    // Posted: no more edits or deletion.
    const edit = await call(app, 'PUT', path(`ar-invoices/${id}`), { token: alice, body: arBody() });
    expect(edit.status).toBe(409);
    expect(edit.body.error).toBe('Invoice INV-BOB is posted: only a draft can be changed or deleted');
    expect((await call(app, 'DELETE', path(`ar-invoices/${id}`), { token: alice })).status).toBe(409);
  });

  it('keeps every editor from posting, not only the last', async () => {
    const id = await createAr();
    await call(app, 'PUT', path(`ar-invoices/${id}`), { token: bob, body: arBody() });
    const bobId = (await detail('ar', id)).lastEditedBy;
    expect((await call(app, 'PUT', path(`ar-invoices/${id}`), { token: alice, body: arBody() })).status).toBe(200);
    expect((await detail('ar', id)).editedByIds).toEqual([bobId, expect.not.stringMatching(bobId)]);
    const waiting = async (token: string) => ((await call(app, 'GET', path('approvals/waiting'), { token })).body.items as Array<{ id: string }>).some((i) => i.id === id);
    expect([await waiting(bob), await waiting(carol)]).toEqual([false, true]);
    expect((await call(app, 'POST', path(`ar-invoices/${id}/post`), { token: bob })).body.code).toBe('sod_edited_invoice');
    const client = await data.owner.connect();
    try {
      await client.query('BEGIN');
      await client.query(`SELECT set_config('app.current_user_id', $1, true)`, [bobId]);
      await expect(client.query(`UPDATE ar_invoice SET status = 'POSTED' WHERE id = $1`, [id])).rejects.toMatchObject({ code: 'SOD01' });
    } finally {
      await client.query('ROLLBACK');
      client.release();
    }
    expect((await call(app, 'POST', path(`ar-invoices/${id}/post`), { token: carol })).status).toBe(200);
  });

  it('enforces the last-editor rule in the database too', async () => {
    const id = await createAr();
    await call(app, 'PUT', path(`ar-invoices/${id}`), { token: bob, body: arBody() });
    const bobId = (await detail('ar', id)).lastEditedBy;
    const client = await data.owner.connect();
    try {
      await client.query('BEGIN');
      await client.query(`SELECT set_config('app.current_user_id', $1, true)`, [bobId]);
      await expect(client.query(`UPDATE ar_invoice SET status = 'POSTED' WHERE id = $1`, [id]))
        .rejects.toThrow('Segregation of duties: an invoice cannot be approved by a user who edited it');
    } finally {
      await client.query('ROLLBACK');
      client.release();
    }
  });

  it('deletes a draft with its lines', async () => {
    const id = await createAr();
    expect((await call(app, 'DELETE', path(`ar-invoices/${id}`), { token: auditor })).status).toBe(403);
    expect((await call(app, 'DELETE', path(`ar-invoices/${id}`), { token: alice })).status).toBe(204);
    expect((await call(app, 'GET', path(`ar-invoices/${id}`), { token: alice })).status).toBe(404);
    expect((await data.owner.query('SELECT count(*)::int AS n FROM ar_invoice_line WHERE invoice_id = $1', [id])).rows[0].n).toBe(0);
    expect((await call(app, 'DELETE', path(`ar-invoices/${id}`), { token: alice })).status).toBe(404);
  });

  it('edits and deletes a supplier draft', async () => {
    const created = await call(app, 'POST', path('ap-invoices'), {
      token: alice,
      body: {
        supplierId, invoiceNumber: 'BILL-1', supplierReference: 'REF-1', invoiceDate: '2026-12-08', dueDate: '2027-01-07', currency: 'USD',
        apAccountId: accounts['2100'], idempotencyKey: randomUUID(), lines: [{ unitPrice: 80, accountId: accounts['5000'] }],
      },
    });
    expect(created.status).toBe(201);
    const id = created.body.id;
    const edited = await call(app, 'PUT', path(`ap-invoices/${id}`), {
      token: alice,
      body: {
        supplierId, invoiceNumber: 'BILL-1', invoiceDate: '2026-12-09', dueDate: '2027-01-08', currency: 'USD',
        apAccountId: accounts['2100'], lines: [{ quantity: 3, unitPrice: 80, accountId: accounts['5000'] }],
      },
    });
    expect(edited.status).toBe(200);
    expect(await detail('ap', id)).toMatchObject({ supplierReference: null, invoiceDate: '2026-12-09', total: '240.0000' });
    expect((await call(app, 'DELETE', path(`ap-invoices/${id}`), { token: alice })).status).toBe(204);
  });

  it("takes a deleted draft's attached files with it", async () => {
    const id = await createAr();
    const uploaded = await app.inject({
      method: 'POST',
      url: `/api/v1${path('attachments')}?ownerType=ar_invoice&ownerId=${id}&fileName=order.pdf`,
      headers: { authorization: `Bearer ${alice}`, 'content-type': 'application/pdf' },
      payload: Buffer.from('%PDF-1.7\n%%EOF\n'),
    });
    expect(uploaded.statusCode).toBe(201);
    const key = (await data.owner.query('SELECT storage_key FROM attachment WHERE owner_id = $1', [id])).rows[0].storage_key as string;
    expect((await call(app, 'DELETE', path(`ar-invoices/${id}`), { token: alice })).status).toBe(204);
    expect((await data.owner.query('SELECT count(*)::int AS n FROM attachment WHERE owner_id = $1', [id])).rows[0].n).toBe(0);
    await expect(readFile(nodePath.join(attachmentDirectory(), ...key.split('/')))).rejects.toMatchObject({ code: 'ENOENT' });
    await rm(nodePath.join(attachmentDirectory(), T.tenantId), { recursive: true, force: true });
  });
});
