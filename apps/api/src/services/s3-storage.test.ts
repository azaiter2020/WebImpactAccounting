import { Buffer } from 'node:buffer';
import { describe, expect, it, vi } from 'vitest';
import { amzDate, s3Encode, s3Storage, signS3Request } from './s3-storage.js';

// The worked examples in AWS's "Signature Version 4: header-based authentication" (S3) guide.
const EXAMPLE = {
  region: 'us-east-1',
  accessKeyId: 'AKIAIOSFODNN7EXAMPLE',
  secretAccessKey: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY',
  now: new Date('2013-05-24T00:00:00Z'),
};

describe('signing S3 requests', () => {
  it("matches AWS's GET Object example", () => {
    const headers = signS3Request({
      ...EXAMPLE, method: 'GET', url: 'https://examplebucket.s3.amazonaws.com/test.txt', headers: { range: 'bytes=0-9' },
      payloadHash: 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
    });
    expect(headers['authorization']).toBe(
      'AWS4-HMAC-SHA256 Credential=AKIAIOSFODNN7EXAMPLE/20130524/us-east-1/s3/aws4_request, '
      + 'SignedHeaders=host;range;x-amz-content-sha256;x-amz-date, '
      + 'Signature=f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41'
    );
    expect(headers['x-amz-date']).toBe('20130524T000000Z');
    expect(headers).not.toHaveProperty('host');
  });

  it("matches AWS's PUT Object example (a key with $ in it)", () => {
    const headers = signS3Request({
      ...EXAMPLE, method: 'PUT', url: 'https://examplebucket.s3.amazonaws.com/test$file.text',
      headers: { date: 'Fri, 24 May 2013 00:00:00 GMT', 'x-amz-storage-class': 'REDUCED_REDUNDANCY' },
      payloadHash: '44ce7dd67c959e0d3524ffac1771dfbba87d2b6b4b4e99e42034a8b803f8b072',
    });
    expect(headers['authorization']).toContain('SignedHeaders=date;host;x-amz-content-sha256;x-amz-date;x-amz-storage-class');
    expect(headers['authorization']).toContain('Signature=98ad721746da40c64f1a55b78f14c238d841ea1380cd77a1b5971af0ece108bd');
  });

  it('encodes as S3 expects', () => {
    expect(s3Encode('a b/c~d$é')).toBe('a%20b%2Fc~d%24%C3%A9');
    expect(s3Encode('attachments/x y', true)).toBe('attachments/x%20y');
    expect(amzDate(new Date('2026-12-15T09:05:03.250Z'))).toBe('20261215T090503Z');
  });
});

describe('a bucket as file storage', () => {
  const tenant = '6f1c2a51-0000-4000-8000-000000000001';
  const options = { ...EXAMPLE, endpoint: 'http://localhost:9000', bucket: 'impact-files', pathStyle: true, prefix: 'attachments/' };

  it('puts, gets and deletes objects under the prefix, signed', async () => {
    const objects = new Map<string, Buffer>();
    const fetcher = vi.fn(async (url: string, init: { method: string; headers: Record<string, string>; body?: Buffer; signal?: AbortSignal }) => {
      expect(init.signal).toBeInstanceOf(AbortSignal); // no request waits for ever
      expect(init.headers['authorization']).toMatch(/^AWS4-HMAC-SHA256 Credential=AKIAIOSFODNN7EXAMPLE\/\d{8}\/us-east-1\/s3\/aws4_request/);
      const path = new URL(url).pathname;
      if (init.method === 'PUT') { objects.set(path, init.body!); return new Response(null, { status: 200 }); }
      if (init.method === 'DELETE') { objects.delete(path); return new Response(null, { status: 204 }); }
      const found = objects.get(path);
      return found ? new Response(found) : new Response('<Error><Code>NoSuchKey</Code></Error>', { status: 404 });
    });
    const storage = s3Storage(options, fetcher as unknown as typeof fetch);
    const content = Buffer.from('%PDF-1.7 bucket');
    const key = await storage.put(tenant, content);
    expect(key).toMatch(new RegExp(`^${tenant}/[0-9a-f-]{36}$`));
    expect(fetcher.mock.calls[0]![0]).toBe(`http://localhost:9000/impact-files/attachments/${key}`);
    expect(fetcher.mock.calls[0]![1].headers['x-amz-content-sha256']).toMatch(/^[0-9a-f]{64}$/);
    expect(await storage.get(key)).toEqual(content);
    await storage.delete(key);
    expect(await storage.get(key)).toBeNull();
  });

  it('puts the bucket in the host name unless told otherwise', async () => {
    const fetcher = vi.fn(async () => new Response(null, { status: 200 }));
    const storage = s3Storage({ ...options, endpoint: 'https://s3.eu-central-1.amazonaws.com', pathStyle: false }, fetcher as unknown as typeof fetch);
    const key = await storage.put(tenant, Buffer.from('x'));
    expect((fetcher.mock.calls[0] as unknown[])[0]).toBe(`https://impact-files.s3.eu-central-1.amazonaws.com/attachments/${key}`);
  });

  it('reports a refusal by its S3 code, without the body', async () => {
    const fetcher = vi.fn(async () => new Response('<Error><Code>AccessDenied</Code><Message>secret detail</Message></Error>', { status: 403 }));
    const storage = s3Storage(options, fetcher as unknown as typeof fetch);
    await expect(storage.put(tenant, Buffer.from('x'))).rejects.toThrow('Object storage upload failed (403): AccessDenied');
    await expect(storage.get(`${tenant}/${tenant}`)).rejects.toThrow('Object storage download failed (403): AccessDenied');
    await expect(storage.get('../etc/passwd')).rejects.toThrow('Not a storage key');
  });
});
