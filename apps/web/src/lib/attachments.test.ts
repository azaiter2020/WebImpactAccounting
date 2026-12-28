import { describe, expect, it, vi } from 'vitest';
import {
  ATTACHMENT_ACCEPT, attachmentProblem, attachmentsRemovable, deleteAttachment, downloadAttachment, fileSize, listAttachments, listFileRegister, OWNER_TYPES, ownerHref, registerHref, allRegisterFiles, registerCsv, type RegisterFile, uploadAttachment, withFileCount,
} from './attachments';

describe('withFileCount', () => {
  it('sets one row\'s count and keeps the list when nothing changes', () => {
    const rows = [{ id: 'a', fileCount: 0 }, { id: 'b' }];
    expect(withFileCount(rows, 'b', 2)).toEqual([{ id: 'a', fileCount: 0 }, { id: 'b', fileCount: 2 }]);
    expect(withFileCount(rows, 'a', 0)).toBe(rows);
    expect(withFileCount(rows, 'b', 0)).toBe(rows);
    expect(withFileCount(rows, 'z', 3)).toBe(rows);
    expect(withFileCount(rows, null, 3)).toBe(rows);
    expect(withFileCount(null, 'a', 1)).toBeNull();
  });
});

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

describe('attachments', () => {
  it('removes files only while the record is a draft', () => {
    expect(attachmentsRemovable('journal', 'DRAFT')).toBe(true);
    expect(attachmentsRemovable('journal', 'REJECTED')).toBe(true);
    expect(attachmentsRemovable('journal', 'POSTED')).toBe(false);
    expect(attachmentsRemovable('ar_invoice', 'DRAFT')).toBe(true);
    expect(attachmentsRemovable('ap_invoice', 'POSTED')).toBe(false);
    expect(attachmentsRemovable('ar_receipt', 'POSTED')).toBe(false);
    expect(attachmentsRemovable('expense_claim', 'REJECTED')).toBe(true);
    expect(attachmentsRemovable('expense_claim', 'SUBMITTED')).toBe(false);
    expect(attachmentsRemovable('supplier', 'OPEN')).toBe(true);
    expect(attachmentsRemovable('sales_order', 'DRAFT')).toBe(true);
    expect(attachmentsRemovable('purchase_order', 'CLOSED')).toBe(false);
    expect(attachmentsRemovable('sales_quotation', 'SENT')).toBe(false);
    expect(attachmentsRemovable('purchase_requisition', 'REJECTED')).toBe(true);
    expect(attachmentsRemovable('purchase_requisition', 'APPROVED')).toBe(false);
    expect(attachmentsRemovable('ap_credit_note', 'DRAFT')).toBe(true);
    expect(attachmentsRemovable('ar_credit_note', 'POSTED')).toBe(false);
    expect(attachmentsRemovable('project', 'ACTIVE')).toBe(true);
    expect(attachmentsRemovable('project', 'CLOSED')).toBe(false);
    expect(attachmentsRemovable('bank_statement', 'OPEN')).toBe(true);
    expect(attachmentsRemovable('bank_statement', 'MATCHED')).toBe(false);
    expect(attachmentsRemovable('cash_transaction', 'POSTED')).toBe(false);
  });

  it('checks a file before sending it', () => {
    expect(attachmentProblem({ name: 'invoice.PDF', size: 10 })).toBeNull();
    expect(attachmentProblem({ name: 'scan.jpeg', size: 10 * 1024 * 1024 })).toBeNull();
    expect(attachmentProblem({ name: 'big.pdf', size: 10 * 1024 * 1024 + 1 })).toBe('tooLarge');
    expect(attachmentProblem({ name: 'empty.csv', size: 0 })).toBe('empty');
    expect(attachmentProblem({ name: 'run.exe', size: 10 })).toBe('kind');
    expect(attachmentProblem({ name: 'pdf', size: 10 })).toBe('kind');
    expect(ATTACHMENT_ACCEPT).toBe('.pdf,.png,.jpg,.jpeg,.csv,.xlsx,.docx');
  });

  it('shows sizes in bytes, KB and MB', () => {
    expect(fileSize(812)).toBe('812 B');
    expect(fileSize(14_540)).toBe('14.2 KB');
    expect(fileSize(3.4 * 1024 * 1024)).toBe('3.4 MB');
    expect(fileSize(2048, 'ar')).toBe('2.0 ك.ب');
  });

  it('lists, uploads, downloads and removes through the API', async () => {
    const fetcher = vi.fn()
      .mockResolvedValueOnce(json({ attachments: [{ id: 'a1', fileName: 'x.pdf' }] }))
      .mockResolvedValueOnce(json({ id: 'a2', fileName: 'عقد.pdf' }, 201))
      .mockResolvedValueOnce(new Response('%PDF', { status: 200 }))
      .mockResolvedValueOnce(new Response(null, { status: 204 }));
    expect(await listAttachments('tok', 'e 1', 'journal', 'j1', fetcher)).toEqual([{ id: 'a1', fileName: 'x.pdf' }]);
    expect(fetcher.mock.calls[0]![0]).toBe('/api/v1/entities/e%201/attachments?ownerType=journal&ownerId=j1');

    const file = new globalThis.File(['%PDF'], 'عقد.pdf', { type: 'application/pdf' });
    expect((await uploadAttachment('tok', 'e1', 'ar_invoice', 'i1', file, fetcher)).id).toBe('a2');
    const [url, init] = fetcher.mock.calls[1]!;
    expect(url).toBe(`/api/v1/entities/e1/attachments?ownerType=ar_invoice&ownerId=i1&fileName=${encodeURIComponent('عقد.pdf')}`);
    expect(init).toMatchObject({ method: 'POST', headers: { Authorization: 'Bearer tok', 'Content-Type': 'application/pdf' }, body: file });

    expect(await (await downloadAttachment('tok', 'e1', 'a2', fetcher)).text()).toBe('%PDF');
    await deleteAttachment('tok', 'e1', 'a2', fetcher);
    expect(fetcher.mock.calls[3]).toEqual(['/api/v1/entities/e1/attachments/a2', { method: 'DELETE', headers: { Authorization: 'Bearer tok' } }]);
  });

  it("passes on the API's reason for a refusal", async () => {
    const fetcher = vi.fn().mockResolvedValue(json({ error: 'The record is POSTED; its files stay with it' }, 409));
    await expect(deleteAttachment('tok', 'e1', 'a1', fetcher)).rejects.toThrow('The record is POSTED; its files stay with it');
    const silent = vi.fn().mockResolvedValue(new Response('', { status: 500 }));
    await expect(downloadAttachment('tok', 'e1', 'a1', silent)).rejects.toThrow('The file could not be downloaded');
  });
});

describe('the file register', () => {
  it('asks for the files by kind, name and page', async () => {
    const fetcher = vi.fn(async () => new Response(JSON.stringify({ attachments: [], more: false }), { status: 200 }));
    await listFileRegister('t', 'e1', {}, fetcher as unknown as typeof fetch);
    await listFileRegister('t', 'e1', { ownerType: 'supplier', q: 'contract', limit: 50, before: 'a1' }, fetcher as unknown as typeof fetch);
    expect(fetcher.mock.calls.map((c) => (c as unknown[])[0])).toEqual([
      '/api/v1/entities/e1/attachments/register',
      '/api/v1/entities/e1/attachments/register?ownerType=supplier&q=contract&limit=50&before=a1',
    ]);
  });

  it('links a file to the screen of its record where there is one', () => {
    expect(ownerHref('ap_invoice', 'i 1')).toBe('/ap/invoices?id=i%201');
    expect(ownerHref('journal', 'j1')).toBe('/journals?id=j1');
    expect(ownerHref('ar_receipt', 'r1')).toBe('/ar/receipts/print?id=r1');
    expect(ownerHref('ap_credit_note', 'c1')).toBe('/ap/credit-notes/print?id=c1');
    expect(ownerHref('bank_statement', 'b1')).toBe('/cash/bank/print?id=b1');
    expect(ownerHref('customer', 'c1')).toBe('/ar?id=c1');
    expect(ownerHref('project', 'p1')).toBe('/phase4?section=projects&project=p1');
    expect(ownerHref('cash_transaction', 't1')).toBeNull();
    expect(registerHref({ ownerType: 'cash_transaction', ownerId: 't1', journalId: 'j 9' })).toBe('/journals?id=j%209');
    expect(registerHref({ ownerType: 'cash_transaction', ownerId: 't1', journalId: null })).toBeNull();
    expect(registerHref({ ownerType: 'journal', ownerId: 'j1' })).toBe('/journals?id=j1');
    expect(new Set(OWNER_TYPES).size).toBe(OWNER_TYPES.length);
  });
});

describe('register download', () => {
  const file = (id: string, over: Partial<RegisterFile> = {}): RegisterFile => ({
    id, ownerType: 'journal', ownerId: 'j1', fileName: `${id}.pdf`, fileSize: 10, mimeType: 'application/pdf', checksum: 'ab'.repeat(32),
    uploadedBy: 'u1', uploadedByEmail: 'a@x.test', uploadedAt: '2026-12-20T10:00:00.000Z', reference: 'JE-1', ...over,
  });

  it('reads every page, then says whether it got them all', async () => {
    const fetcher = vi.fn()
      .mockResolvedValueOnce(json({ attachments: [file('a1'), file('a2')], more: true }))
      .mockResolvedValueOnce(json({ attachments: [file('a3')], more: false }));
    const all = await allRegisterFiles('t', 'e1', { ownerType: 'journal', q: 'x' }, fetcher);
    expect(all).toMatchObject({ complete: true, files: [{ id: 'a1' }, { id: 'a2' }, { id: 'a3' }] });
    expect(fetcher.mock.calls.map((c) => (c as unknown[])[0])).toEqual([
      '/api/v1/entities/e1/attachments/register?ownerType=journal&q=x&limit=200',
      '/api/v1/entities/e1/attachments/register?ownerType=journal&q=x&limit=200&before=a2',
    ]);
    const capped = vi.fn(async () => json({ attachments: [file('b1')], more: true }));
    expect(await allRegisterFiles('t', 'e1', {}, capped, 2)).toMatchObject({ complete: false, files: [{ id: 'b1' }, { id: 'b1' }] });
  });

  it('writes one line per file with its checksum, defusing formulas', () => {
    const csv = registerCsv([file('a1', { fileName: '=cmd.pdf', reference: null, uploadedByEmail: null })], ['File', 'Kind', 'Record', 'Bytes', 'SHA-256', 'By', 'At'], (k) => `kind:${k}`);
    expect(csv.split('\r\n')).toEqual([
      'File,Kind,Record,Bytes,SHA-256,By,At',
      `'=cmd.pdf,kind:journal,,10,${'ab'.repeat(32)},,2026-12-20T10:00:00.000Z`,
    ]);
  });
});
