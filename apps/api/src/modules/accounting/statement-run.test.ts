import { describe, expect, it } from 'vitest';
import { canonicalJson, outputDifferences, outputHash } from './statement-run.js';

describe('canonicalJson', () => {
  it('sorts object keys at every level and keeps array order', () => {
    expect(canonicalJson({ b: 1, a: [{ d: 2, c: null }, 3], u: undefined })).toBe('{"a":[{"c":null,"d":2},3],"b":1}');
  });

  it('gives equal hashes for equal values written in another key order', () => {
    expect(outputHash({ x: 1, y: { p: 'a', q: 'b' } })).toBe(outputHash({ y: { q: 'b', p: 'a' }, x: 1 }));
    expect(outputHash({ x: 1 })).not.toBe(outputHash({ x: 2 }));
    expect(outputHash({ x: 1 })).toMatch(/^[0-9a-f]{64}$/);
  });
});

describe('outputDifferences', () => {
  it('lists the paths that differ, in document order', () => {
    const before = { lines: [{ code: 'A', amount: 1 }, { code: 'B', amount: 2 }], cash: { closing: 5 }, complete: true };
    const after = { lines: [{ code: 'A', amount: 1 }, { code: 'B', amount: 3 }, { code: 'C', amount: 0 }], cash: { closing: 6 }, complete: true };
    expect(outputDifferences(before, after)).toEqual(['cash.closing', 'lines[1].amount', 'lines[2]']);
  });

  it('stops at the limit and finds nothing in equal reports', () => {
    expect(outputDifferences({ a: 1, b: 2, c: 3 }, { a: 0, b: 0, c: 0 }, 2)).toEqual(['a', 'b']);
    expect(outputDifferences({ a: [1, { b: 2 }] }, { a: [1, { b: 2 }] })).toEqual([]);
  });

  it('takes an amount saved as a number (before G-14) and the same amount as a decimal string as equal', () => {
    const saved = { total: 1250.5, lines: [{ amount: -30, code: '1000' }], percent: 12.5 };
    expect(outputDifferences(saved, { total: '1250.5000', lines: [{ amount: '-30.0000', code: '1000' }], percent: 12.5 })).toEqual([]);
    expect(outputDifferences(saved, { total: '1250.5001', lines: [{ amount: '-30.0000', code: '1000' }], percent: 12.5 })).toEqual(['total']);
  });
});
