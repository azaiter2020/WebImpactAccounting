import { describe, expect, it } from 'vitest';
import { SignJWT } from 'jose';
import { tokenKeys, verifyApiToken } from './jwt-keys.js';

const OLD = 'old-signing-key-0123456789-0123456789';
const NEW = 'new-signing-key-0123456789-0123456789';
const OTHER = 'someone-elses-key-0123456789-01234567';
const options = { issuer: 'impact-erp', audience: 'impact-erp-api' };

const sign = (key: string, expiresIn = '15m', audience = options.audience) =>
  new SignJWT({ sub: 'user-1', type: 'access' })
    .setProtectedHeader({ alg: 'HS256' })
    .setIssuedAt()
    .setIssuer(options.issuer)
    .setAudience(audience)
    .setExpirationTime(expiresIn)
    .sign(new TextEncoder().encode(key));

describe('signing key change (ENCR-09)', () => {
  it('accepts tokens of the current key', async () => {
    expect((await verifyApiToken(await sign(NEW), { current: NEW }, options)).sub).toBe('user-1');
  });

  it('accepts tokens of the previous key only while it is configured', async () => {
    const before = await sign(OLD);
    expect((await verifyApiToken(before, { current: NEW, previous: OLD }, options)).sub).toBe('user-1');
    await expect(verifyApiToken(before, { current: NEW }, options)).rejects.toThrow();
  });

  it('refuses a key it does not know, and an expired or misdirected token of the previous key', async () => {
    const keys = { current: NEW, previous: OLD };
    await expect(verifyApiToken(await sign(OTHER), keys, options)).rejects.toThrow();
    await expect(verifyApiToken(await sign(OLD, '-1m'), keys, options)).rejects.toThrow();
    await expect(verifyApiToken(await sign(OLD, '15m', 'another-api'), keys, options)).rejects.toThrow();
  });

  it('reads the keys from the settings', () => {
    expect(tokenKeys({ JWT_SECRET: NEW })).toEqual({ current: NEW, previous: undefined });
    expect(tokenKeys({ JWT_SECRET: NEW, JWT_SECRET_PREVIOUS: OLD })).toEqual({ current: NEW, previous: OLD });
  });
});
