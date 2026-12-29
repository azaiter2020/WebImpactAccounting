import { URLSearchParams } from 'node:url';
import { Buffer } from 'node:buffer';
import { randomUUID } from 'node:crypto';
import { readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { TestData, call, integrationEnabled, login, startApp, type TestTenant } from '../../test/fixtures.js';
import { ATTACHMENT_OWNERS, attachmentDirectory, openableKinds } from './routes.js';

/**
 * Files attached to journals and documents (T-033): checked by name and content, kept
 * outside the database with their SHA-256, served only to the company that owns them,
 * and removed only while their record is a draft.
 */
describe.skipIf(!integrationEnabled)('attachments', () => {
  let app: FastifyInstance;
  let data: TestData;
  let T: TestTenant;
  let other: TestTenant;
  let admin: string;
  let adminId: string;
  let auditor: string;
  let outsider: string;
  const keys: string[] = [];

  const PDF = Buffer.from('%PDF-1.7\n% supplier invoice\n%%EOF\n');
  const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]);

  beforeAll(async () => {
    app = await startApp();
    data = new TestData();
    T = await data.tenant('attach');
    other = await data.tenant('attach-other');
    const adminUser = await data.user('at-admin', { tenant: T, role: 'tenant_admin' });
    adminId = adminUser.id;
    admin = (await login(app, adminUser.email)).accessToken;
    auditor = (await login(app, (await data.user('at-auditor', { tenant: T, role: 'auditor' })).email)).accessToken;
    outsider = (await login(app, (await data.user('at-outsider', { tenant: other, role: 'tenant_admin' })).email)).accessToken;
  });

  afterAll(async () => {
    const stored = (await data?.owner.query(
      'SELECT storage_key FROM attachment WHERE tenant_id = ANY($1::uuid[])', [[T?.tenantId, other?.tenantId].filter(Boolean)]
    ))?.rows ?? [];
    for (const key of [...keys, ...stored.map((r) => r.storage_key as string)]) {
      await rm(path.join(attachmentDirectory(), ...key.split('/')), { force: true });
    }
    for (const tenant of [T?.tenantId, other?.tenantId].filter(Boolean)) {
      await rm(path.join(attachmentDirectory(), tenant!), { recursive: true, force: true });
    }
    await data?.cleanup();
    await app?.close();
  });

  const upload = async (token: string, entityId: string, ownerType: string, ownerId: string, fileName: string, content: Buffer, type = 'application/octet-stream') => {
    const res = await app.inject({
      method: 'POST',
      url: `/api/v1/entities/${entityId}/attachments?${new URLSearchParams({ ownerType, ownerId, fileName })}`,
      headers: { authorization: `Bearer ${token}`, 'content-type': type },
      payload: content,
    });
    const body = res.headers['content-type']?.toString().includes('json') ? res.json() : res.body;
    if (res.statusCode === 201) keys.push((await data.owner.query('SELECT storage_key FROM attachment WHERE id = $1', [body.id])).rows[0].storage_key);
    return { status: res.statusCode, body };
  };
  const download = (token: string, entityId: string, id: string) => app.inject({
    method: 'GET', url: `/api/v1/entities/${entityId}/attachments/${id}`, headers: { authorization: `Bearer ${token}` },
  });
  const list = (token: string, entityId: string, ownerType: string, ownerId: string) =>
    call(app, 'GET', `/entities/${entityId}/attachments?ownerType=${ownerType}&ownerId=${ownerId}`, { token });

  it('attaches a file to a journal, lists it and gives back the same bytes', async () => {
    const journal = await data.journal(T, adminId, 'DRAFT');
    const created = await upload(admin, T.entityId, 'journal', journal, 'فاتورة المورد.pdf', PDF, 'application/pdf');
    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({
      ownerType: 'journal', ownerId: journal, fileName: 'فاتورة المورد.pdf', fileSize: PDF.length, mimeType: 'application/pdf', uploadedBy: adminId,
    });
    expect(created.body.checksum).toMatch(/^[0-9a-f]{64}$/);

    const listed = await list(admin, T.entityId, 'journal', journal);
    expect(listed.status).toBe(200);
    expect(listed.body.attachments.map((a: { id: string }) => a.id)).toEqual([created.body.id]);

    const res = await download(auditor, T.entityId, created.body.id);
    expect(res.statusCode).toBe(200);
    expect(res.rawPayload.equals(PDF)).toBe(true);
    expect(res.headers['content-type']).toBe('application/pdf');
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['content-disposition']).toContain("filename*=UTF-8''%D9%81");
    expect(res.headers['cache-control']).toBe('private, no-store');
  });

  it("shows a record's history with the files attached to it and removed from it", async () => {
    const journal = await data.journal(T, adminId, 'DRAFT');
    const created = await upload(admin, T.entityId, 'journal', journal, 'history-advice.pdf', PDF);
    expect((await call(app, 'DELETE', `/entities/${T.entityId}/attachments/${created.body.id}`, { token: admin })).status).toBe(204);
    const history = async (query: string) => (await call(app, 'GET', `/audit?subjectId=${journal}${query}`, { token: auditor })).body.events as Array<{ action: string; fileName?: string }>;
    const files = (await history('&withFiles=true')).filter((e) => e.action.startsWith('attachment.'));
    expect(files.map((e) => [e.action, e.fileName])).toEqual([['attachment.delete', 'history-advice.pdf'], ['attachment.insert', 'history-advice.pdf']]);
    expect((await history('')).some((e) => e.action.startsWith('attachment.'))).toBe(false);
  });

  it('decides the type from the name and the content, not the declared type', async () => {
    const journal = await data.journal(T, adminId, 'DRAFT');
    const png = await upload(admin, T.entityId, 'journal', journal, 'scan.png', PNG, 'text/html');
    expect(png.status).toBe(201);
    expect(png.body.mimeType).toBe('image/png');
    const json = await upload(admin, T.entityId, 'journal', journal, 'data.csv', Buffer.from('{"a":1}'), 'application/json');
    expect(json.status).toBe(201);
    expect(json.body.mimeType).toBe('text/csv');
  });

  it('refuses files of other kinds, disguised files, empty files and files over 10 MB', async () => {
    const journal = await data.journal(T, adminId, 'DRAFT');
    expect(await upload(admin, T.entityId, 'journal', journal, 'invoice.pdf', PNG)).toMatchObject({
      status: 400, body: { error: "The file's content is not a PDF file" },
    });
    expect((await upload(admin, T.entityId, 'journal', journal, 'run.exe', Buffer.from('MZ'))).status).toBe(400);
    expect((await upload(admin, T.entityId, 'journal', journal, 'page.html', Buffer.from('<script>'), 'text/html')).status).toBe(400);
    expect((await upload(admin, T.entityId, 'journal', journal, 'empty.pdf', Buffer.alloc(0))).status).toBe(400);
    expect((await upload(admin, T.entityId, 'journal', journal, 'big.pdf', Buffer.concat([PDF, Buffer.alloc(10 * 1024 * 1024)]))).status).toBe(413);
    expect((await list(admin, T.entityId, 'journal', journal)).body.attachments).toEqual([]);
  });

  it("attaches only to the company's own records, of a known kind", async () => {
    const theirs = await data.journal(other, adminId, 'DRAFT');
    expect(await upload(admin, T.entityId, 'journal', theirs, 'x.pdf', PDF)).toMatchObject({
      status: 404, body: { error: "The record is not one of this company's" },
    });
    expect((await upload(admin, T.entityId, 'ar_invoice', randomUUID(), 'x.pdf', PDF)).status).toBe(404);
    expect((await upload(admin, T.entityId, 'payroll_run', randomUUID(), 'x.pdf', PDF)).status).toBe(400);
  });

  it("keeps a company's files from other tenants and from read-only users' changes", async () => {
    const journal = await data.journal(T, adminId, 'DRAFT');
    const created = await upload(admin, T.entityId, 'journal', journal, 'a.pdf', PDF);
    expect(created.status).toBe(201);
    expect((await download(outsider, T.entityId, created.body.id)).statusCode).toBe(404);
    expect((await download(outsider, other.entityId, created.body.id)).statusCode).toBe(404);
    expect((await list(outsider, other.entityId, 'journal', journal)).body.attachments).toEqual([]);
    expect((await upload(auditor, T.entityId, 'journal', journal, 'b.pdf', PDF)).status).toBe(403);
    expect((await call(app, 'DELETE', `/entities/${T.entityId}/attachments/${created.body.id}`, { token: auditor })).status).toBe(403);
  });

  it('keeps the receipts on an expense claim once it is submitted', async () => {
    const coa = (await data.owner.query(`INSERT INTO chart_of_accounts (legal_entity_id, name) VALUES ($1, 'Claims') RETURNING id`, [T.entityId])).rows[0].id;
    const payable = (await data.owner.query(
      `INSERT INTO account (chart_of_accounts_id, code, name_en, name_ar, account_type, normal_balance, active_from)
       VALUES ($1, '2150', 'Claims', 'Claims', 'LIABILITY', 'CREDIT', '2026-01-01') RETURNING id`, [coa])).rows[0].id;
    const employee = (await data.owner.query(
      `INSERT INTO payroll_employee (tenant_id, legal_entity_id, employee_number, first_name, last_name, contract_start_date)
       VALUES ($1, $2, 'AT-1', 'Rana', 'Haddad', '2026-01-01') RETURNING id`, [T.tenantId, T.entityId])).rows[0].id;
    const claim = async (status: string) => (await data.owner.query(
      `INSERT INTO expense_claim (tenant_id, legal_entity_id, claim_number, employee_id, claim_date, description, payable_account_id, total, status,
         idempotency_key, created_by, submitted_by)
       VALUES ($1, $2, $3, $4, '2026-12-10', 'Visit', $5, 10, $6::text, $3, $7, CASE WHEN $6::text = 'DRAFT' THEN NULL ELSE $7::uuid END) RETURNING id`,
      [T.tenantId, T.entityId, `EC-AT-${status}`, employee, payable, status, adminId])).rows[0].id as string;
    const remove = (id: string) => call(app, 'DELETE', `/entities/${T.entityId}/attachments/${id}`, { token: admin });
    const draft = await upload(admin, T.entityId, 'expense_claim', await claim('REJECTED'), 'taxi.pdf', PDF);
    expect(draft.status, JSON.stringify(draft.body)).toBe(201);
    expect((await remove(draft.body.id)).status).toBe(204);
    const submitted = await upload(admin, T.entityId, 'expense_claim', await claim('SUBMITTED'), 'taxi.pdf', PDF);
    expect(submitted.status).toBe(201);
    expect((await remove(submitted.body.id)).status).toBe(409);
    await data.owner.query(`DELETE FROM attachment WHERE owner_type = 'expense_claim' AND legal_entity_id = $1`, [T.entityId]);
  });

  it("lets a customer's or supplier's files go at any time, and an order's only while it is a draft", async () => {
    const remove = (id: string) => call(app, 'DELETE', `/entities/${T.entityId}/attachments/${id}`, { token: admin });
    const party = async (table: 'customer' | 'supplier') => (await data.owner.query(
      `INSERT INTO ${table} (tenant_id, legal_entity_id, code, name) VALUES ($1, $2, 'AT-P', 'Contract party') RETURNING id`,
      [T.tenantId, T.entityId])).rows[0].id as string;
    const supplier = await party('supplier');
    for (const [ownerType, owner] of [['customer', await party('customer')], ['supplier', supplier]] as const) {
      const contract = await upload(admin, T.entityId, ownerType, owner, 'contract.pdf', PDF);
      expect(contract.status, JSON.stringify(contract.body)).toBe(201);
      expect((await list(admin, T.entityId, ownerType, owner)).body.attachments).toHaveLength(1);
      expect((await remove(contract.body.id)).status).toBe(204);
    }
    const order = async (status: string) => (await data.owner.query(
      `INSERT INTO purchase_order (tenant_id, legal_entity_id, supplier_id, order_number, order_date, currency, idempotency_key, created_by, status)
       VALUES ($1, $2, $3, $4, '2026-12-10', 'USD', $4, $5, $6) RETURNING id`,
      [T.tenantId, T.entityId, supplier, `PO-AT-${status}`, adminId, status])).rows[0].id as string;
    const draft = await upload(admin, T.entityId, 'purchase_order', await order('DRAFT'), 'quote.pdf', PDF);
    expect(draft.status, JSON.stringify(draft.body)).toBe(201);
    expect((await remove(draft.body.id)).status).toBe(204);
    const closed = await upload(admin, T.entityId, 'purchase_order', await order('CLOSED'), 'quote.pdf', PDF);
    expect(closed.status).toBe(201);
    expect((await remove(closed.body.id)).status).toBe(409);
    expect((await upload(outsider, other.entityId, 'supplier', supplier, 'x.pdf', PDF)).status).not.toBe(201);
    await data.owner.query(`DELETE FROM attachment WHERE owner_type = 'purchase_order' AND legal_entity_id = $1`, [T.entityId]);
  });

  it('lists every file of the company in a register, newest first, naming its record', async () => {
    const register = (query = '', token = admin) => call(app, 'GET', `/entities/${T.entityId}/attachments/register${query}`, { token });
    const journal = await data.journal(T, adminId, 'DRAFT');
    const number = (await data.owner.query('SELECT journal_number FROM journal_header WHERE id = $1', [journal])).rows[0].journal_number;
    const supplier = (await data.owner.query(
      `INSERT INTO supplier (tenant_id, legal_entity_id, code, name) VALUES ($1, $2, 'REG-S', 'Register supplier') RETURNING id`, [T.tenantId, T.entityId]
    )).rows[0].id as string;
    const first = await upload(admin, T.entityId, 'journal', journal, 'register-advice.pdf', PDF);
    const second = await upload(admin, T.entityId, 'supplier', supplier, 'register-contract.pdf', PDF);
    expect([first.status, second.status]).toEqual([201, 201]);

    const all = await register('?q=register-');
    expect(all.status).toBe(200);
    expect(all.body.attachments.map((a: { fileName: string; reference: string }) => [a.fileName, a.reference])).toEqual([
      ['register-contract.pdf', 'REG-S Register supplier'], ['register-advice.pdf', number],
    ]);
    expect(all.body.attachments.map((a: { journalId: string | null }) => a.journalId)).toEqual([null, null]);
    expect((await register('?ownerType=journal&q=register-')).body.attachments.map((a: { id: string }) => a.id)).toEqual([first.body.id]);
    const page = await register('?q=register-&limit=1');
    expect(page.body).toMatchObject({ more: true, attachments: [{ id: second.body.id }] });
    expect((await register(`?q=register-&limit=1&before=${second.body.id}`)).body).toMatchObject({ more: false, attachments: [{ id: first.body.id }] });
    // Wildcards are taken as written; another company sees none of it.
    expect((await register('?q=register%25')).body.attachments).toEqual([]);
    expect((await register('?ownerType=nothing')).status).toBe(400);
    expect((await register('', outsider)).status).toBeGreaterThanOrEqual(403);

    // A cash entry's file names the entry's journal, where it is opened.
    const coa = (await data.owner.query(`INSERT INTO chart_of_accounts (legal_entity_id, name) VALUES ($1, 'Reg') RETURNING id`, [T.entityId])).rows[0].id;
    const gl = (await data.owner.query(
      `INSERT INTO account (chart_of_accounts_id, code, name_en, name_ar, account_type, normal_balance, active_from)
       VALUES ($1, '1125', 'Bank', 'Bank', 'ASSET', 'DEBIT', '2026-01-01') RETURNING id`, [coa])).rows[0].id;
    const accounts = (await data.owner.query(
      `INSERT INTO cash_account (tenant_id, legal_entity_id, code, name, account_type, currency, gl_account_id)
       VALUES ($1, $2, 'REG-A', 'Reg A', 'BANK', 'USD', $3), ($1, $2, 'REG-B', 'Reg B', 'CASH', 'USD', $3) RETURNING id`,
      [T.tenantId, T.entityId, gl])).rows.map((x: { id: string }) => x.id);
    const posted = await data.journal(T, adminId, 'POSTED');
    const entry = (await data.owner.query(
      `INSERT INTO cash_transaction (tenant_id, legal_entity_id, cash_account_id, counter_cash_account_id, transaction_number, transaction_date,
         transaction_type, amount, currency, exchange_rate, idempotency_key, created_by, journal_id)
       VALUES ($1, $2, $3, $4, 'REG-T1', '2026-12-10', 'TRANSFER', 5, 'USD', 1, 'reg-t1', $5, $6) RETURNING id`,
      [T.tenantId, T.entityId, accounts[0], accounts[1], adminId, posted])).rows[0].id;
    expect((await upload(admin, T.entityId, 'cash_transaction', entry, 'register-slip.pdf', PDF)).status).toBe(201);
    expect((await register('?ownerType=cash_transaction&q=register-')).body.attachments).toMatchObject([{ reference: 'REG-T1', journalId: posted }]);
    await data.owner.query(`DELETE FROM attachment WHERE owner_type = 'cash_transaction' AND owner_id = $1`, [entry]);
    await data.owner.query('DELETE FROM cash_transaction WHERE id = $1', [entry]);
    await data.owner.query('DELETE FROM cash_account WHERE id = ANY($1)', [accounts]);
  });

  it('shows, serves, takes and removes files only for the kinds of record the person can open', async () => {
    const seller = (await login(app, (await data.user('at-seller', { tenant: T, role: 'sales_officer' })).email)).accessToken;
    const journal = await data.journal(T, adminId, 'DRAFT');
    const customer = (await data.owner.query(
      `INSERT INTO customer (tenant_id, legal_entity_id, code, name) VALUES ($1, $2, 'OPN-C', 'Openable customer') RETURNING id`, [T.tenantId, T.entityId]
    )).rows[0].id as string;
    const closed = await upload(admin, T.entityId, 'journal', journal, 'opens-journal.pdf', PDF);
    const open = await upload(admin, T.entityId, 'customer', customer, 'opens-customer.pdf', PDF);
    expect([closed.status, open.status]).toEqual([201, 201]);

    const register = async (query: string, token: string) => (await call(app, 'GET', `/entities/${T.entityId}/attachments/register?q=opens-${query}`, { token })).body
      .attachments.map((a: { fileName: string }) => a.fileName);
    expect(await register('', admin)).toEqual(['opens-customer.pdf', 'opens-journal.pdf']);
    expect(await register('', seller)).toEqual(['opens-customer.pdf']);
    expect(await register('&ownerType=journal', seller)).toEqual([]);

    expect(await list(seller, T.entityId, 'journal', journal)).toMatchObject({ status: 403, body: { code: 'permission_denied' } });
    expect((await download(seller, T.entityId, closed.body.id)).statusCode).toBe(403);
    expect((await upload(seller, T.entityId, 'journal', journal, 'more.pdf', PDF)).status).toBe(403);
    expect((await call(app, 'DELETE', `/entities/${T.entityId}/attachments/${closed.body.id}`, { token: seller })).status).toBe(403);
    expect((await download(admin, T.entityId, closed.body.id)).statusCode).toBe(200);

    expect((await list(seller, T.entityId, 'customer', customer)).body.attachments).toHaveLength(1);
    expect((await download(seller, T.entityId, open.body.id)).statusCode).toBe(200);
    expect((await call(app, 'DELETE', `/entities/${T.entityId}/attachments/${open.body.id}`, { token: seller })).status).toBe(204);
  });

  it('knows what opens every kind of record that takes files', async () => {
    const all = (await data.owner.query(`SELECT module || '.' || action AS name FROM permission`)).rows.map((r: { name: string }) => r.name);
    expect(openableKinds(all)).toEqual(Object.keys(ATTACHMENT_OWNERS));
    expect(openableKinds(['document.attachment.read'])).toEqual([]);
  });

  it("keeps a project's files once it is closed", async () => {
    const remove = (id: string) => call(app, 'DELETE', `/entities/${T.entityId}/attachments/${id}`, { token: admin });
    const project = async (status: string) => (await data.owner.query(
      `INSERT INTO project (legal_entity_id, code, name, status) VALUES ($1, $2, 'Fit-out', $3) RETURNING id`,
      [T.entityId, `AT-${status}`, status])).rows[0].id as string;
    const active = await upload(admin, T.entityId, 'project', await project('ACTIVE'), 'contract.pdf', PDF);
    expect(active.status, JSON.stringify(active.body)).toBe(201);
    expect((await remove(active.body.id)).status).toBe(204);
    const closed = await upload(admin, T.entityId, 'project', await project('CLOSED'), 'contract.pdf', PDF);
    expect(closed.status).toBe(201);
    expect((await remove(closed.body.id)).status).toBe(409);
    await data.owner.query(`DELETE FROM attachment WHERE owner_type = 'project' AND legal_entity_id = $1`, [T.entityId]);
  });

  it("keeps a requisition's files once it is approved", async () => {
    const remove = (id: string) => call(app, 'DELETE', `/entities/${T.entityId}/attachments/${id}`, { token: admin });
    // Someone other than the requester decides it.
    const decider = (await data.user('at-decider', { tenant: T, role: 'chief_accountant' })).id;
    const requisition = async (status: string) => (await data.owner.query(
      `INSERT INTO purchase_requisition (tenant_id, legal_entity_id, requisition_number, request_date, currency, idempotency_key, created_by,
         status, decided_by)
       VALUES ($1, $2, $3, '2026-12-10', 'USD', $3, $4, $5::text, CASE WHEN $5::text IN ('APPROVED', 'REJECTED') THEN $6::uuid END) RETURNING id`,
      [T.tenantId, T.entityId, `PR-AT-${status}`, adminId, status, decider])).rows[0].id as string;
    const sentBack = await upload(admin, T.entityId, 'purchase_requisition', await requisition('REJECTED'), 'spec.pdf', PDF);
    expect(sentBack.status, JSON.stringify(sentBack.body)).toBe(201);
    expect((await remove(sentBack.body.id)).status).toBe(204);
    const approved = await upload(admin, T.entityId, 'purchase_requisition', await requisition('APPROVED'), 'spec.pdf', PDF);
    expect(approved.status).toBe(201);
    expect((await remove(approved.body.id)).status).toBe(409);
    await data.owner.query(`DELETE FROM attachment WHERE owner_type = 'purchase_requisition' AND legal_entity_id = $1`, [T.entityId]);
  });

  it('removes a file only while its journal is a draft or rejected', async () => {
    const remove = (id: string) => call(app, 'DELETE', `/entities/${T.entityId}/attachments/${id}`, { token: admin });
    for (const status of ['DRAFT', 'REJECTED']) {
      const journal = await data.journal(T, adminId, status);
      const created = await upload(admin, T.entityId, 'journal', journal, 'a.pdf', PDF);
      const key = (await data.owner.query('SELECT storage_key FROM attachment WHERE id = $1', [created.body.id])).rows[0].storage_key;
      expect((await remove(created.body.id)).status).toBe(204);
      expect((await list(admin, T.entityId, 'journal', journal)).body.attachments).toEqual([]);
      await expect(readFile(path.join(attachmentDirectory(), ...key.split('/')))).rejects.toMatchObject({ code: 'ENOENT' });
    }
    const posted = await data.journal(T, adminId, 'POSTED');
    const kept = await upload(admin, T.entityId, 'journal', posted, 'evidence.pdf', PDF);
    expect(kept.status).toBe(201);
    expect(await remove(kept.body.id)).toMatchObject({ status: 409, body: { error: 'The record is POSTED; its files stay with it' } });
    expect((await download(admin, T.entityId, kept.body.id)).statusCode).toBe(200);
    expect((await remove(randomUUID())).status).toBe(404);
  });

  it('refuses to serve a file that no longer matches what was uploaded', async () => {
    const journal = await data.journal(T, adminId, 'DRAFT');
    const created = await upload(admin, T.entityId, 'journal', journal, 'a.pdf', PDF);
    const key = (await data.owner.query('SELECT storage_key FROM attachment WHERE id = $1', [created.body.id])).rows[0].storage_key as string;
    await writeFile(path.join(attachmentDirectory(), ...key.split('/')), Buffer.from('%PDF-1.7 altered'));
    const res = await download(admin, T.entityId, created.body.id);
    expect(res.statusCode).toBe(500);
    expect(res.json()).toEqual({ error: 'The stored file does not match what was uploaded', code: 'attachment_damaged' });
  });

  it('records each attachment in the audit trail', async () => {
    const journal = await data.journal(T, adminId, 'DRAFT');
    const created = await upload(admin, T.entityId, 'journal', journal, 'a.pdf', PDF);
    const audited = (await data.owner.query(
      "SELECT count(*)::int AS n FROM audit_event WHERE subject_type = 'attachment' AND subject_id = $1", [created.body.id]
    )).rows[0].n;
    expect(audited).toBeGreaterThan(0);
  });
});
