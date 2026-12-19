import { describe, expect, it } from 'vitest';
import { finishedCost, requiredQuantity, returnedValue } from './production.js';

describe('production arithmetic', () => {
  it('scales a bill to the order, with its scrap allowance', () => {
    expect(requiredQuantity({ quantity: '2', scrapPercent: '0' }, '1', '50')).toBe('100.000000');
    // 10 per 4 made, for 6: 15; with 25% lost on the way, 20 are needed.
    expect(requiredQuantity({ quantity: '10', scrapPercent: '25' }, '4', '6')).toBe('20.000000');
    expect(requiredQuantity({ quantity: '1', scrapPercent: '0' }, '3', '1')).toBe('0.333333');
  });

  it('returns materials at what they were issued at, never more than was issued', () => {
    expect(returnedValue('10', '125', '4')).toEqual({ value: '50.0000' });
    expect(returnedValue('3', '100', '1')).toEqual({ value: '33.3333' });
    // The last of it takes whatever value is left.
    expect(returnedValue('3', '100', '3')).toEqual({ value: '100.0000' });
    expect(returnedValue('3', '100', '3.5')).toMatchObject({ code: 'production_return_exceeds' });
    expect(returnedValue('3', '100', '0')).toMatchObject({ code: 'validation_quantity_positive' });
  });

  it('costs finished goods at materials plus conversion', () => {
    expect(finishedCost([{ issuedValue: '600' }, { issuedValue: '150.5' }], '49.5', '40')).toEqual({
      material: '750.5000', conversion: '49.5000', value: '800.0000', unitCost: '20.0000',
    });
  });
});
