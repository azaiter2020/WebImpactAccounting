import { describe, expect, it } from 'vitest';
import { formatIban, ibanProblem, isValidSwift, normalizeIban, normalizeSwift } from './bank-account.js';

describe('IBAN', () => {
  it('accepts valid IBANs written with spaces or in lower case', () => {
    for (const iban of ['GB82 WEST 1234 5698 7654 32', 'de89 3704 0044 0532 0130 00', 'LB62 0999 0000 0001 0019 0122 9114', 'FR14 2004 1010 0505 0001 3M02 606']) {
      expect(ibanProblem(normalizeIban(iban))).toBeNull();
    }
  });

  it('says what is wrong', () => {
    expect(ibanProblem(normalizeIban('GB82 WEST 1234 5698 7654 33'))).toBe('checksum');
    expect(ibanProblem(normalizeIban('LB62 0999 0000 0001 0019 0122 911'))).toBe('length');
    expect(ibanProblem('1234')).toBe('format');
    expect(ibanProblem('GB82WEST12345698765432!')).toBe('format');
    // A country without a known length is held to 15-34 characters.
    expect(ibanProblem('ZZ001234')).toBe('length');
  });

  it('prints in groups of four', () => {
    expect(formatIban('lb62099900000001001901229114')).toBe('LB62 0999 0000 0001 0019 0122 9114');
    expect(normalizeIban('gb82-west 1234')).toBe('GB82WEST1234');
  });
});

describe('SWIFT/BIC', () => {
  it('takes 8 or 11 characters', () => {
    expect(isValidSwift(normalizeSwift('bltd lb bb'))).toBe(true);
    expect(isValidSwift('DEUTDEFF500')).toBe(true);
    expect(isValidSwift('DEUTDEF')).toBe(false);
    expect(isValidSwift('DEUTDEFF5')).toBe(false);
    expect(isValidSwift('1EUTDEFF')).toBe(false);
  });
});
