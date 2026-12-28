import { Buffer } from 'node:buffer';
import { createHash, createHmac, randomUUID } from 'node:crypto';
import { URL } from 'node:url';
import type { FileStorage } from './file-storage.js';

/**
 * Attached files in an S3-compatible bucket (AWS S3, MinIO, …): one object per file under
 * <prefix><tenant id>/<random id>. Requests are signed with AWS Signature Version 4; TLS is
 * whatever the endpoint uses and is verified as usual. Set the bucket to encrypt at rest
 * and to keep versions: the API only puts, gets and deletes.
 */

export type S3Options = {
  /** e.g. https://s3.eu-central-1.amazonaws.com or http://localhost:9000 (MinIO). */
  endpoint: string;
  region: string;
  bucket: string;
  accessKeyId: string;
  secretAccessKey: string;
  /** Bucket in the path (MinIO, most on-prem stores) instead of in the host name. */
  pathStyle: boolean;
  /** Put before every key, e.g. "attachments/". */
  prefix: string;
};

/** How long one request may take, answer included. */
const TIME_LIMIT_MS = 30_000;
const KEY = /^[0-9a-f-]{36}\/[0-9a-f-]{36}$/;
const EMPTY_SHA256 = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855';

const sha256Hex = (data: Buffer | string) => createHash('sha256').update(data).digest('hex');
const hmac = (key: Buffer | string, data: string) => createHmac('sha256', key).update(data).digest();

/** RFC 3986 encoding as S3 wants it: everything but A-Z a-z 0-9 - . _ ~ (and / in paths). */
export function s3Encode(value: string, keepSlash = false): string {
  return [...Buffer.from(value, 'utf8')].map((byte) => {
    const c = String.fromCharCode(byte);
    if (/[A-Za-z0-9\-._~]/.test(c) || (keepSlash && c === '/')) return c;
    return `%${byte.toString(16).toUpperCase().padStart(2, '0')}`;
  }).join('');
}

/** "20130524T000000Z" for a date. */
export const amzDate = (date: Date) => date.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');

/**
 * Signs a request (AWS Signature Version 4, service s3): returns the headers to send,
 * the Authorization header included. `headers` are the extra headers to sign (lower case).
 */
export function signS3Request(request: {
  method: string; url: string; headers?: Record<string, string>; payloadHash: string;
  region: string; accessKeyId: string; secretAccessKey: string; now: Date;
}): Record<string, string> {
  const url = new URL(request.url);
  const stamp = amzDate(request.now);
  const day = stamp.slice(0, 8);
  const headers: Record<string, string> = {
    ...Object.fromEntries(Object.entries(request.headers ?? {}).map(([k, v]) => [k.toLowerCase(), v.trim()])),
    host: url.host,
    'x-amz-content-sha256': request.payloadHash,
    'x-amz-date': stamp,
  };
  const names = Object.keys(headers).sort();
  const query = [...url.searchParams.entries()]
    .map(([k, v]) => [s3Encode(k), s3Encode(v)] as const)
    .sort(([a, x], [b, y]) => (a === b ? (x < y ? -1 : 1) : a < b ? -1 : 1))
    .map(([k, v]) => `${k}=${v}`).join('&');
  const canonical = [
    request.method,
    s3Encode(decodeURIComponent(url.pathname), true),
    query,
    names.map((n) => `${n}:${headers[n]}\n`).join(''),
    names.join(';'),
    request.payloadHash,
  ].join('\n');
  const scope = `${day}/${request.region}/s3/aws4_request`;
  const toSign = ['AWS4-HMAC-SHA256', stamp, scope, sha256Hex(canonical)].join('\n');
  const key = hmac(hmac(hmac(hmac(`AWS4${request.secretAccessKey}`, day), request.region), 's3'), 'aws4_request');
  const signature = createHmac('sha256', key).update(toSign).digest('hex');
  const { host: _host, ...rest } = headers;
  return {
    ...rest,
    authorization: `AWS4-HMAC-SHA256 Credential=${request.accessKeyId}/${scope}, SignedHeaders=${names.join(';')}, Signature=${signature}`,
  };
}

export class S3Error extends Error {
  constructor(readonly status: number, operation: string, detail: string) {
    super(`Object storage ${operation} failed (${status})${detail ? `: ${detail}` : ''}`);
  }
}

/** The <Code> of an S3 error body, for the message (never the whole body). */
function errorCode(body: string) {
  return /<Code>([^<]{1,100})<\/Code>/.exec(body)?.[1] ?? '';
}

export function s3Storage(options: S3Options, fetcher: typeof fetch = fetch, clock: () => Date = () => new Date()): FileStorage {
  const endpoint = new URL(options.endpoint);
  const objectUrl = (key: string) => {
    if (!KEY.test(key)) throw new Error('Not a storage key');
    const path = s3Encode(`${options.prefix}${key}`, true);
    return options.pathStyle
      ? `${endpoint.origin}/${s3Encode(options.bucket)}/${path}`
      : `${endpoint.protocol}//${options.bucket}.${endpoint.host}/${path}`;
  };
  const send = async (method: 'PUT' | 'GET' | 'DELETE', key: string, body?: Buffer) => {
    const url = objectUrl(key);
    const extra: Record<string, string> = body ? { 'content-type': 'application/octet-stream' } : {};
    const headers = signS3Request({
      method, url, headers: extra, payloadHash: body ? sha256Hex(body) : EMPTY_SHA256,
      region: options.region, accessKeyId: options.accessKeyId, secretAccessKey: options.secretAccessKey, now: clock(),
    });
    return fetcher(url, { method, headers, ...(body ? { body } : {}), redirect: 'error', signal: AbortSignal.timeout(TIME_LIMIT_MS) });
  };

  return {
    async put(tenantId, content) {
      const key = `${tenantId}/${randomUUID()}`;
      const response = await send('PUT', key, content);
      if (!response.ok) throw new S3Error(response.status, 'upload', errorCode(await response.text()));
      return key;
    },
    async get(key) {
      const response = await send('GET', key);
      if (response.status === 404) return null;
      if (!response.ok) throw new S3Error(response.status, 'download', errorCode(await response.text()));
      return Buffer.from(await response.arrayBuffer());
    },
    async delete(key) {
      const response = await send('DELETE', key);
      if (!response.ok && response.status !== 404) throw new S3Error(response.status, 'delete', errorCode(await response.text()));
    },
  };
}
