import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { environmentSummary, exampleNames, findings, lastLines, looksLikeCard, networkInfo, parseArgs, redact, scanBundle, serviceTargets, tcpCheck, urlSummary } from './support-bundle.mjs';

// Fake values, made up for these tests.
const SAMPLES = {
  'url password': 'connecting to postgres://impact:Fake-Pass-123@db:5432/impact_erp',
  'secret setting': 'JWT_SECRET=not-a-real-secret-value',
  'bearer token': 'authorization header Bearer abcdefghijklmnop',
  'json web token': 'token eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.c2lnbmF0dXJlLXZhbHVl seen',
  'e-mail address': 'sent to someone@example.com today',
  'card number': 'paid with 4111 1111 1111 1111',
  'bank account number (IBAN)': 'to LB62 0999 0000 0001 0019 0122 9114',
  'private key': '-----BEGIN PRIVATE KEY-----\nMIIfake\n-----END PRIVATE KEY-----',
};

describe('support bundle redaction (SB-02)', () => {
  it('finds and redacts each kind of secret and personal data', () => {
    for (const [kind, text] of Object.entries(SAMPLES)) {
      assert.ok(findings(text).includes(kind), `${kind} not found in sample`);
      const clean = redact(text);
      assert.deepEqual(findings(clean), [], `${kind} left something: ${findings(clean)}`);
    }
    assert.equal(redact(SAMPLES['url password']), 'connecting to postgres://[redacted]@db:5432/impact_erp');
    assert.equal(redact(SAMPLES['secret setting']), 'JWT_SECRET=[redacted]');
    assert.equal(redact('{"password": "x-y-z-1"}'), '{"password": "[redacted]"}');
  });

  it('keeps what support needs: migration versions, timestamps, ids, plain log lines', () => {
    const text = 'applied 20261226290000 at 2026-12-26T00:21:00Z, request 7e2ccdd0-7935-498c-8bee-5ddb43994cc5 took 1766700000000 ms; GET /health 200';
    assert.equal(redact(text), text);
    assert.deepEqual(findings(text), []);
  });

  it('takes a run of digits for a card only with a card prefix and a valid check digit', () => {
    assert.equal(looksLikeCard('4111111111111111'), true);
    assert.equal(looksLikeCard('5500 0000 0000 0004'), true);
    assert.equal(looksLikeCard('4111111111111112'), false);
    assert.equal(looksLikeCard('20261226290000'), false);
    assert.equal(looksLikeCard('1766700000000'), false);
  });
});

describe('support bundle environment', () => {
  it('shows the application settings, harmless values, and connection URLs without credentials', () => {
    const summary = environmentSummary({
      APPDATA: 'C:/Users/someone',
      HOME_SECRET_THING: 'x',
      CUSTOM_LISTED: 'y',
      NODE_ENV: 'production',
      PORT: '3001',
      DATABASE_URL: 'postgres://impact:Fake-Pass-123@db.internal:5432/impact_erp',
      DATABASE_APP_URL: 'postgres://impact_api:Other-Fake-9@db.internal:5432/impact_erp',
      REDIS_URL: 'redis://:fake@redis:6379',
      JWT_SECRET: 'not-a-real-secret-value',
      SMTP_PASSWORD: 'nope-nope',
    }, exampleNames('# comment\nCUSTOM_LISTED=\nPORT=3001\n'));
    assert.deepEqual(summary, {
      '(other variables, not listed)': 2,
      CUSTOM_LISTED: '[set]',
      DATABASE_APP_URL: 'postgres://db.internal:5432/impact_erp',
      DATABASE_URL: 'postgres://db.internal:5432/impact_erp',
      JWT_SECRET: '[set]',
      NODE_ENV: 'production',
      PORT: '3001',
      REDIS_URL: 'redis://redis:6379',
      SMTP_PASSWORD: '[set]',
    });
    assert.equal(urlSummary('not a url'), '[not a url]');
  });
});

describe('support bundle options', () => {
  it('reads the flags and refuses bad ones', () => {
    assert.deepEqual(parseArgs([]), { out: null, apiUrl: 'http://localhost:3001', containers: 'impact-erp', logs: [], lines: 500 });
    assert.deepEqual(parseArgs(['--out', 'x', '--log', 'a.log', '--log', 'b.log', '--lines', '20', '--containers', 'erp']),
      { out: 'x', apiUrl: 'http://localhost:3001', containers: 'erp', logs: ['a.log', 'b.log'], lines: 20 });
    assert.throws(() => parseArgs(['--lines', '0']), /whole number/);
    assert.throws(() => parseArgs(['--containers', 'a;b']), /name prefix/);
    assert.throws(() => parseArgs(['--api-url', 'file:///etc']), /http/);
    assert.throws(() => parseArgs(['--out']), /needs a value/);
    assert.throws(() => parseArgs(['--password', 'x']), /Unknown option/);
  });

  it('keeps the last lines of a log', () => {
    assert.equal(lastLines('a\nb\nc\n', 2), 'b\nc');
    assert.equal(lastLines('a\r\nb', 5), 'a\nb');
  });
});

describe('support bundle check (SB-04)', () => {
  it('names the files that still hold something sensitive, and passes a clean bundle', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bundle-test-'));
    try {
      fs.mkdirSync(path.join(dir, 'logs'));
      fs.writeFileSync(path.join(dir, 'system.json'), '{"node":"v22"}');
      fs.writeFileSync(path.join(dir, 'logs', 'api.log.txt'), redact(SAMPLES['e-mail address']));
      assert.deepEqual(scanBundle(dir), []);
      fs.writeFileSync(path.join(dir, 'logs', 'raw.txt'), SAMPLES['e-mail address']);
      assert.deepEqual(scanBundle(dir), [{ file: path.join('logs', 'raw.txt'), kinds: ['e-mail address'] }]);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('support bundle network check (SB-03)', () => {
  it('lists the services the settings point at, one per host and port', () => {
    const targets = serviceTargets({
      DATABASE_URL: 'postgres://impact:Fake-Pass-123@db:5432/impact_erp',
      DATABASE_APP_URL: 'postgres://impact_api:Fake-Pass-456@db:5432/impact_erp',
      REDIS_URL: 'redis://cache',
      S3_ENDPOINT: 'https://files.example.test',
      SMTP_HOST: 'mail.example.test',
      HOME: '/home/someone',
    }, 'http://localhost:3001');
    assert.deepEqual(targets, [
      { host: 'db', port: 5432, settings: ['DATABASE_APP_URL', 'DATABASE_URL'] },
      { host: 'cache', port: 6379, settings: ['REDIS_URL'] },
      { host: 'files.example.test', port: 443, settings: ['S3_ENDPOINT'] },
      { host: 'mail.example.test', port: 587, settings: ['SMTP_HOST'] },
      { host: 'localhost', port: 3001, settings: ['--api-url'] },
    ]);
    assert.deepEqual(serviceTargets({ DATABASE_URL: 'not a url' }, null), []);
  });

  it('tells an open port from a closed one', async () => {
    const server = net.createServer().listen(0, '127.0.0.1');
    await new Promise((resolve) => server.once('listening', resolve));
    const { port } = server.address();
    try {
      assert.equal((await tcpCheck('127.0.0.1', port)).open, true);
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
    const closed = await tcpCheck('127.0.0.1', port, 2000);
    assert.equal(closed.open, false);
    assert.match(closed.error, /^(ECONNREFUSED|TIMEOUT)$/);
  });

  it('shows a proxy without its credentials and no hardware addresses', async () => {
    const info = await networkInfo({ HTTPS_PROXY: 'http://someone:Fake-Pass-789@proxy.example.test:8080' }, null);
    assert.deepEqual(info.proxies, { HTTPS_PROXY: 'http://proxy.example.test:8080/' });
    assert.deepEqual(info.services, []);
    assert.ok(!JSON.stringify(info.interfaces).includes('mac'));
    assert.deepEqual(findings(JSON.stringify(info)), []);
  });
});
