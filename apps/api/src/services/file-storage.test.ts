import { Buffer } from 'node:buffer';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { attachmentType, cleanFileName, contentDisposition, directoryStorage, sha256, MAX_ATTACHMENT_BYTES } from './file-storage.js';

const PDF = Buffer.from('%PDF-1.7\n1 0 obj <<>> endobj\n%%EOF\n');
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]);
const ZIP = Buffer.from([0x50, 0x4b, 0x03, 0x04, 20, 0, 0, 0]);

describe('which files can be attached', () => {
  it('recognises each kind by its name and its content', () => {
    expect(attachmentType('invoice.pdf', PDF)).toEqual({ mime: 'application/pdf' });
    expect(attachmentType('scan.PNG', PNG)).toEqual({ mime: 'image/png' });
    expect(attachmentType('photo.jpeg', Buffer.from([0xff, 0xd8, 0xff, 0xe0]))).toEqual({ mime: 'image/jpeg' });
    expect(attachmentType('lines.csv', Buffer.from('date,amount\n2026-12-01,100\n'))).toEqual({ mime: 'text/csv' });
    expect(attachmentType('ledger.xlsx', ZIP)).toMatchObject({ mime: expect.stringContaining('spreadsheetml') });
    expect(attachmentType('contract.docx', ZIP)).toMatchObject({ mime: expect.stringContaining('wordprocessingml') });
  });

  it('refuses a file whose content is not what its name says', () => {
    expect(attachmentType('invoice.pdf', PNG)).toEqual({ problem: "The file's content is not a PDF file" });
    expect(attachmentType('notes.csv', Buffer.from([0x41, 0x00, 0x42]))).toHaveProperty('problem');
    expect(attachmentType('bad.csv', Buffer.from([0xc3, 0x28]))).toHaveProperty('problem');
  });

  it('refuses other kinds, empty files and files over 10 MB', () => {
    expect(attachmentType('setup.exe', Buffer.from('MZ'))).toEqual({ problem: 'Only PDF, PNG, JPEG, CSV, XLSX and DOCX files can be attached' });
    expect(attachmentType('page.html', Buffer.from('<html>'))).toHaveProperty('problem');
    expect(attachmentType('noextension', PDF)).toHaveProperty('problem');
    expect(attachmentType('empty.pdf', Buffer.alloc(0))).toEqual({ problem: 'The file is empty' });
    expect(attachmentType('big.pdf', Buffer.concat([PDF, Buffer.alloc(MAX_ATTACHMENT_BYTES)]))).toEqual({ problem: 'The file is larger than 10 MB' });
  });
});

describe('file names', () => {
  it('keeps only the name, without folders or control characters', () => {
    expect(cleanFileName('C:\\Users\\me\\invoice.pdf')).toBe('invoice.pdf');
    expect(cleanFileName('../../etc/passwd')).toBe('passwd');
    expect(cleanFileName('a\u0000b\r\n"c".pdf')).toBe('abc.pdf');
    expect(cleanFileName('فاتورة المورد.pdf')).toBe('فاتورة المورد.pdf');
    expect(cleanFileName('..')).toBeNull();
    expect(cleanFileName('  ')).toBeNull();
  });

  it('shortens a long name to 255 characters, keeping the extension', () => {
    const name = cleanFileName(`${'x'.repeat(300)}.pdf`)!;
    expect(name).toHaveLength(255);
    expect(name.endsWith('.pdf')).toBe(true);
  });

  it('gives downloads an ASCII name and the exact UTF-8 one', () => {
    expect(contentDisposition("فاتورة (1)'s.pdf")).toBe(
      "attachment; filename=\"______ (1)'s.pdf\"; filename*=UTF-8''%D9%81%D8%A7%D8%AA%D9%88%D8%B1%D8%A9%20%281%29%27s.pdf"
    );
    expect(contentDisposition('a\\b.pdf')).toBe("attachment; filename=\"a_b.pdf\"; filename*=UTF-8''a%5Cb.pdf");
  });
});

describe('a folder as file storage', () => {
  const dirs: string[] = [];
  afterAll(async () => {
    for (const dir of dirs) await rm(dir, { recursive: true, force: true });
  });

  it('keeps, returns and removes files under keys it makes up', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'impact-files-'));
    dirs.push(root);
    const storage = directoryStorage(root);
    const tenant = '6f1c2a51-0000-4000-8000-000000000001';
    const key = await storage.put(tenant, PDF);
    expect(key).toMatch(new RegExp(`^${tenant}/[0-9a-f-]{36}$`));
    expect(await readFile(path.join(root, ...key.split('/')))).toEqual(PDF);
    expect(sha256((await storage.get(key))!)).toBe(sha256(PDF));
    await storage.delete(key);
    expect(await storage.get(key)).toBeNull();
    await storage.delete(key);
  });

  it('accepts only its own keys', async () => {
    const storage = directoryStorage(tmpdir());
    await expect(storage.get('../../secret')).rejects.toThrow('Not a storage key');
    await expect(storage.delete('a/b')).rejects.toThrow('Not a storage key');
  });
});
