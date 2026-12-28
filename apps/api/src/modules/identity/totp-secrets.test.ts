import { describe, expect, it } from 'vitest';
import { generateTotpSecret, totp, totpStep } from '../../utils/totp.js';
import { isSealed, openTotpSecret, sealTotpSecret } from './totp-secrets.js';

const KEY = 'a-key-of-at-least-thirty-two-characters';

describe('authenticator secrets', () => {
  it('open again only with the same key, for the same user, unchanged', () => {
    const secret = generateTotpSecret();
    const stored = sealTotpSecret(secret, 'user-1', KEY);
    expect(isSealed(stored)).toBe(true);
    expect(stored).not.toContain(secret);
    expect(sealTotpSecret(secret, 'user-1', KEY)).not.toBe(stored);
    expect(openTotpSecret(stored, 'user-1', KEY)).toBe(secret);
    expect(() => openTotpSecret(stored, 'user-2', KEY)).toThrow();
    expect(() => openTotpSecret(stored, 'user-1', `${KEY}-changed`)).toThrow();
    const changed = stored.slice(0, 20) + (stored[20] === 'A' ? 'B' : 'A') + stored.slice(21);
    expect(() => openTotpSecret(changed, 'user-1', KEY)).toThrow();
  });

  it('stored before they were encrypted are read as they are', () => {
    expect(openTotpSecret('JBSWY3DPEHPK3PXP', 'user-1', KEY)).toBe('JBSWY3DPEHPK3PXP');
  });
});

describe('totpStep', () => {
  it('says which step a code is of, now or one either side', () => {
    const secret = generateTotpSecret();
    const now = 1_800_000_015_000;
    const step = 60_000_000;
    for (const offset of [-1, 0, 1]) expect(totpStep(secret, totp(secret, now + offset * 30_000), now)).toBe(step + offset);
    expect(totpStep(secret, 'abcdef', now)).toBeNull();
  });
});
