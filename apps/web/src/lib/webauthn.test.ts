import { describe, expect, it, vi } from 'vitest';
import {
  addKey, answerWithKey, base64urlToBytes, bytesToBase64url, confirmApp, createKey, creationOptions, getMfaStatus, groupedKey, keyOptions, removeApp, removeKey,
  requestOptions, startApp, turnOff,
} from './webauthn';
import { SignInError, signIn } from './session';

const bytes = (...values: number[]) => new Uint8Array(values).buffer;
const reply = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

describe('base64url', () => {
  it('round-trips every byte value, without padding or + and /', () => {
    const all = new Uint8Array(256).map((_, i) => i);
    const text = bytesToBase64url(all);
    expect(text).not.toMatch(/[+/=]/);
    expect([...base64urlToBytes(text)]).toEqual([...all]);
  });

  it('reads the lengths that need padding', () => {
    for (const length of [0, 1, 2, 3, 4, 5]) {
      const value = new Uint8Array(length).fill(0xfb);
      expect([...base64urlToBytes(bytesToBase64url(value))]).toEqual([...value]);
    }
  });
});

describe('options for the browser', () => {
  it('turns the sign-in challenge and allowed keys into bytes', () => {
    const options = requestOptions({ challenge: 'AQID', rpId: 'erp.example', allowCredentials: [{ id: 'BAU', transports: ['usb'] }] });
    expect([...options.challenge]).toEqual([1, 2, 3]);
    expect(options.rpId).toBe('erp.example');
    expect(options.allowCredentials).toEqual([{ id: new Uint8Array([4, 5]), type: 'public-key', transports: ['usb'] }]);
  });

  it('turns the registration challenge, user id and keys already added into bytes', () => {
    const options = creationOptions({
      challenge: 'AQID', rp: { name: 'Impact Accounting System', id: 'erp.example' }, user: { id: 'BgcI', name: 'a@b.c', displayName: 'a@b.c' },
      excludeCredentials: [{ id: 'CQ', type: 'public-key' }],
    });
    expect([...options.user.id]).toEqual([6, 7, 8]);
    expect(options.user.name).toBe('a@b.c');
    expect([...options.excludeCredentials[0]!.id]).toEqual([9]);
  });
});

describe('the key answers', () => {
  const credential = (response: Record<string, unknown>) => ({
    id: 'AAE', rawId: bytes(0, 1), type: 'public-key', authenticatorAttachment: 'cross-platform',
    getClientExtensionResults: () => ({}), response: { clientDataJSON: bytes(123, 125), ...response },
  });

  it('sends a sign-in answer as base64url JSON', async () => {
    const get = vi.fn(async () => credential({ authenticatorData: bytes(1), signature: bytes(2), userHandle: null }));
    const answer = await answerWithKey({ challenge: 'AQID' }, { get, create: vi.fn() });
    expect(answer).toEqual({
      id: 'AAE', rawId: 'AAE', type: 'public-key', clientExtensionResults: {}, authenticatorAttachment: 'cross-platform',
      response: { clientDataJSON: 'e30', authenticatorData: 'AQ', signature: 'Ag' },
    });
    expect([...((get.mock.calls[0] as unknown as [{ publicKey: { challenge: Uint8Array } }])[0].publicKey.challenge)]).toEqual([1, 2, 3]);
  });

  it('sends a new key with its attestation and transports', async () => {
    const create = vi.fn(async () => credential({ attestationObject: bytes(3), getTransports: () => ['usb', 'nfc'] }));
    const answer = await createKey({ challenge: 'AQID', rp: { name: 'x' }, user: { id: 'AQ', name: 'u', displayName: 'u' } }, { get: vi.fn(), create });
    expect(answer?.response).toEqual({ clientDataJSON: 'e30', attestationObject: 'Aw', transports: ['usb', 'nfc'] });
  });

  it('treats a closed prompt as nothing, and a key already added as an error', async () => {
    const refused = (name: string) => Object.assign(new Error(name), { name });
    const closed = { get: vi.fn(async () => { throw refused('NotAllowedError'); }), create: vi.fn() };
    expect(await answerWithKey({ challenge: 'AQID' }, closed)).toBeNull();
    const twice = { get: vi.fn(), create: vi.fn(async () => { throw refused('InvalidStateError'); }) };
    await expect(createKey({ challenge: 'AQID', rp: { name: 'x' }, user: { id: 'AQ', name: 'u', displayName: 'u' } }, twice))
      .rejects.toThrow('already added');
  });

  it('says so when the browser has no security key support', async () => {
    await expect(answerWithKey({ challenge: 'AQID' }, null)).rejects.toThrow('cannot use security keys');
  });
});

describe('the account security API', () => {
  it('loads, asks for options with the password, adds and removes keys', async () => {
    const fetcher = vi.fn(async (url: string | URL | Request, init?: { method?: string }) => {
      const path = String(url);
      if (path === '/api/v1/me/mfa') return reply(200, { enabled: true, methods: [], recoveryCodesLeft: 10 });
      if (path.endsWith('/webauthn/options')) return reply(200, { challenge: 'AQID', rp: { name: 'x' }, user: { id: 'AQ', name: 'u', displayName: 'u' } });
      if (init?.method === 'DELETE') return reply(200, { enabled: false });
      return reply(200, { key: { id: 'k', name: 'Desk key' }, recoveryCodes: ['A1'] });
    }) as unknown as typeof fetch;
    expect((await getMfaStatus('tok', fetcher)).recoveryCodesLeft).toBe(10);
    expect((await keyOptions('tok', 'secret', fetcher)).challenge).toBe('AQID');
    expect((await addKey('tok', { id: 'k' }, 'Desk key', fetcher)).recoveryCodes).toEqual(['A1']);
    expect(await removeKey('tok', 'a/b', 'secret', fetcher)).toEqual({ enabled: false });
    const calls = (fetcher as unknown as ReturnType<typeof vi.fn>).mock.calls;
    expect(calls[1]![1]).toMatchObject({ method: 'POST', body: JSON.stringify({ password: 'secret' }) });
    expect(calls[1]![1].headers.Authorization).toBe('Bearer tok');
    expect(calls[3]![0]).toBe('/api/v1/me/mfa/webauthn/a%2Fb');
    expect(calls[3]![1]).toMatchObject({ method: 'DELETE', body: JSON.stringify({ password: 'secret' }) });
  });

  it('sets up and removes an authenticator app, and turns everything off, each with the password', async () => {
    const seen: Array<[string, { method?: string; body?: string }]> = [];
    const fetcher = (async (url: string, init: { method?: string; body?: string }) => {
      seen.push([url, init]);
      if (url === '/api/v1/me/mfa' && init.method === 'POST') return reply(200, { secret: 'ABCDEFGHIJKLMNOP', otpauthUrl: 'otpauth://totp/x' });
      if (url.endsWith('/verify')) return reply(200, { recoveryCodes: [] });
      if (url.endsWith('/totp')) return reply(200, { enabled: true });
      return reply(200, { message: 'MFA disabled successfully' });
    }) as unknown as typeof fetch;
    expect((await startApp('tok', 'pw', fetcher)).secret).toBe('ABCDEFGHIJKLMNOP');
    expect(await confirmApp('tok', '123456', fetcher)).toEqual({ recoveryCodes: [] });
    expect(await removeApp('tok', 'pw', fetcher)).toEqual({ enabled: true });
    await turnOff('tok', 'pw', fetcher);
    expect(seen.map(([url, init]) => [url, init.method, init.body])).toEqual([
      ['/api/v1/me/mfa', 'POST', JSON.stringify({ type: 'totp', password: 'pw' })],
      ['/api/v1/me/mfa/verify', 'POST', JSON.stringify({ code: '123456' })],
      ['/api/v1/me/mfa/totp', 'DELETE', JSON.stringify({ password: 'pw' })],
      ['/api/v1/me/mfa', 'DELETE', JSON.stringify({ password: 'pw' })],
    ]);
  });

  it('shows the setup key in groups of four', () => {
    expect(groupedKey('ABCDEFGHIJKLMNOPQRSTUVWXYZ234567')).toBe('ABCD EFGH IJKL MNOP QRST UVWX YZ23 4567');
    expect(groupedKey('ABCDEF')).toBe('ABCD EF');
  });

  it('passes on the API refusal', async () => {
    const fetcher = (async () => reply(400, { error: 'Password is incorrect' })) as unknown as typeof fetch;
    await expect(keyOptions('tok', 'nope', fetcher)).rejects.toThrow('Password is incorrect');
  });
});

describe('sign-in with a second factor', () => {
  it('carries the factors the user has and the key challenge', async () => {
    const fetcher = (async () => reply(401, {
      error: 'MFA required', mfaRequired: true, methods: ['webauthn', 'totp'], webauthnOptions: { challenge: 'AQID', allowCredentials: [] },
    })) as unknown as typeof fetch;
    const refused = await signIn({ email: 'a@b.c', password: 'p' }, fetcher).catch((e: unknown) => e);
    expect(refused).toBeInstanceOf(SignInError);
    expect(refused).toMatchObject({ mfaRequired: true, methods: ['webauthn', 'totp'], webauthnOptions: { challenge: 'AQID' } });
  });

  it('has no challenge to offer when the password was wrong', async () => {
    const fetcher = (async () => reply(401, { error: 'Invalid credentials' })) as unknown as typeof fetch;
    expect(await signIn({ email: 'a@b.c', password: 'p' }, fetcher).catch((e: unknown) => e))
      .toMatchObject({ mfaRequired: false, methods: [], webauthnOptions: null });
  });
});
