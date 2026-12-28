import { describe, expect, it } from 'vitest';
import { allocate, keptOf, stockPart } from './landed-costs.js';

describe('landed cost sharing', () => {
  it('shares by weight, the last share taking the rounding', () => {
    expect(allocate('50', ['100', '50', '100'])).toEqual(['20.0000', '10.0000', '20.0000']);
    expect(allocate('10', ['1', '1', '1'])).toEqual(['3.3333', '3.3333', '3.3334']);
    expect(allocate('10', ['0', '0'])).toBeNull();
  });

  it('takes what is on hand to be from the newest receipts', () => {
    const receipts = [
      { received: '10', date: '2026-12-20', number: 'R1' },
      { received: '10', date: '2026-12-21', number: 'R2' },
    ];
    expect(keptOf(receipts, '8')).toEqual(['0.000000', '8.000000']);
    expect(keptOf(receipts, '15')).toEqual(['5.000000', '10.000000']);
    expect(keptOf(receipts, '0')).toEqual(['0.000000', '0.000000']);
    expect(keptOf(receipts, '-3')).toEqual(['0.000000', '0.000000']);
  });

  it('puts in stock the share of what is kept', () => {
    expect(stockPart('10', '10', '8')).toBe('8.0000');
    expect(stockPart('10', '3', '3')).toBe('10.0000');
    expect(stockPart('10', '3', '0')).toBe('0.0000');
  });
});
