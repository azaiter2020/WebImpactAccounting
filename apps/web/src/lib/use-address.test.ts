import { describe, expect, it } from 'vitest';
import { addressId } from './use-address';

describe('addressId', () => {
  it('gives the id the address names, and nothing for anything else', () => {
    const id = '00000000-0000-4000-8000-0000000000a1';
    expect(addressId(new globalThis.URLSearchParams(`run=${id}`), 'run')).toBe(id);
    expect(addressId(new globalThis.URLSearchParams('run=1'), 'run')).toBeNull();
    expect(addressId(new globalThis.URLSearchParams(''), 'run')).toBeNull();
    expect(addressId(null, 'run')).toBeNull();
  });
});
