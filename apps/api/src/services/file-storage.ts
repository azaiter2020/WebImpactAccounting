import { TextDecoder } from 'node:util';
import { Buffer } from 'node:buffer';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';

/**
 * Where attached files are kept. The database holds the record (name, type, size,
 * SHA-256); the store holds the bytes under a key the system makes up, never a name
 * a user chose. An S3-compatible store can implement the same three calls.
 */
export interface FileStorage {
  /** Keep the bytes; returns the new key. */
  put(tenantId: string, content: Buffer): Promise<string>;
  /** The bytes under a key, or null when there are none. */
  get(key: string): Promise<Buffer | null>;
  /** Remove the bytes (nothing happens if they are already gone). */
  delete(key: string): Promise<void>;
}

const KEY = /^[0-9a-f-]{36}\/[0-9a-f-]{36}$/;

export const sha256 = (content: Buffer) => createHash('sha256').update(content).digest('hex');

/** Files in a folder on the server's disk: <root>/<tenant id>/<random id>. */
export function directoryStorage(root: string): FileStorage {
  const fileOf = (key: string) => {
    if (!KEY.test(key)) throw new Error('Not a storage key');
    return path.join(root, ...key.split('/'));
  };
  return {
    async put(tenantId, content) {
      const key = `${tenantId}/${randomUUID()}`;
      const file = fileOf(key);
      await mkdir(path.dirname(file), { recursive: true });
      const partial = `${file}.partial`;
      await writeFile(partial, content, { flag: 'wx' });
      await rename(partial, file);
      return key;
    },
    async get(key) {
      try {
        return await readFile(fileOf(key));
      } catch (error) {
        if ((error as { code?: string }).code === 'ENOENT') return null;
        throw error;
      }
    },
    async delete(key) {
      await rm(fileOf(key), { force: true });
    },
  };
}

/** The kinds of file that can be attached, by extension, and how to recognise each. */
export const ATTACHMENT_TYPES: Readonly<Record<string, { mime: string; matches: (content: Buffer) => boolean }>> = {
  pdf: { mime: 'application/pdf', matches: (c) => c.subarray(0, 5).toString('latin1') === '%PDF-' },
  png: { mime: 'image/png', matches: (c) => c.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) },
  jpg: { mime: 'image/jpeg', matches: (c) => c.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff])) },
  jpeg: { mime: 'image/jpeg', matches: (c) => c.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff])) },
  csv: { mime: 'text/csv', matches: (c) => !c.includes(0) && isUtf8(c) },
  xlsx: { mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', matches: isZip },
  docx: { mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', matches: isZip },
};

function isZip(content: Buffer) {
  return content.subarray(0, 4).equals(Buffer.from([0x50, 0x4b, 0x03, 0x04]));
}

function isUtf8(content: Buffer) {
  try {
    new TextDecoder('utf-8', { fatal: true }).decode(content);
    return true;
  } catch {
    return false;
  }
}

export const MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024;

/**
 * A file name as kept: no folders, no control characters, at most 255 characters,
 * keeping the extension. Null when nothing usable is left.
 */
export function cleanFileName(raw: string): string | null {
  const base = raw.split(/[\\/]/).pop() ?? '';
  // eslint-disable-next-line no-control-regex
  const name = base.replace(/[\u0000-\u001f\u007f"]/g, '').trim();
  if (!name || name === '.' || name === '..') return null;
  if (name.length <= 255) return name;
  const dot = name.lastIndexOf('.');
  const ext = dot > 0 ? name.slice(dot) : '';
  return name.slice(0, 255 - ext.length) + ext;
}

/** The kind of file it is, or why it can't be attached. */
export function attachmentType(fileName: string, content: Buffer): { mime: string } | { problem: string } {
  if (content.length === 0) return { problem: 'The file is empty' };
  if (content.length > MAX_ATTACHMENT_BYTES) return { problem: 'The file is larger than 10 MB' };
  const ext = fileName.includes('.') ? fileName.slice(fileName.lastIndexOf('.') + 1).toLowerCase() : '';
  const type = ATTACHMENT_TYPES[ext];
  if (!type) return { problem: 'Only PDF, PNG, JPEG, CSV, XLSX and DOCX files can be attached' };
  if (!type.matches(content)) return { problem: `The file's content is not a ${ext.toUpperCase()} file` };
  return { mime: type.mime };
}

/** Content-Disposition for a download: an ASCII fallback plus the exact UTF-8 name. */
export function contentDisposition(fileName: string): string {
  const ascii = fileName.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_');
  const encoded = encodeURIComponent(fileName).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encoded}`;
}
