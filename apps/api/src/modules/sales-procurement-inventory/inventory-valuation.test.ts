import { describe, expect, it } from 'vitest';
import { movementUnitCost, valueMovement, type StockPosition } from './inventory-valuation.js';

const empty: StockPosition = { quantity: '0', value: '0' };
const ok = (v: ReturnType<typeof valueMovement>) => {
  if ('refusal' in v) throw new Error(v.refusal);
  return v;
};

describe('moving weighted average', () => {
  it('adds a receipt at its own cost, rounded to 4 places', () => {
    expect(valueMovement(empty, { kind: 'RECEIPT', quantity: 3, unitCost: '3.33335' }))
      .toEqual({ quantityChange: '3.000000', valueChange: '10.0001' });
  });

  it('issues at the average of what is on hand', () => {
    // 10 at 10 and 20 at 13: 30 worth 360, an average of 12.
    expect(valueMovement({ quantity: '30', value: '360' }, { kind: 'ISSUE', quantity: 7 }))
      .toEqual({ quantityChange: '-7.000000', valueChange: '-84.0000' });
  });

  it('lets the last unit out take whatever value is left, so nothing is stranded', () => {
    let stock = { quantity: '3', value: '10' };
    const taken: string[] = [];
    for (let i = 0; i < 3; i++) {
      const v = ok(valueMovement(stock, { kind: 'ISSUE', quantity: 1 }));
      taken.push(v.valueChange);
      stock = { quantity: String(Number(stock.quantity) - 1), value: (Number(stock.value) + Number(v.valueChange)).toFixed(4) };
    }
    expect(taken).toEqual(['-3.3333', '-3.3334', '-3.3333']);
    expect(stock).toEqual({ quantity: '0', value: '0.0000' });
  });

  it('refuses to take out more than is on hand', () => {
    expect(valueMovement({ quantity: '5', value: '50' }, { kind: 'ISSUE', quantity: 6 }))
      .toEqual({
        refusal: 'Only 5.000000 on hand: 6.000000 cannot be taken out', status: 409,
        code: 'stock_insufficient', details: { onHand: '5.000000', quantity: '6.000000' },
      });
    expect(valueMovement(empty, { kind: 'TRANSFER', quantity: 1 })).toMatchObject({ status: 409 });
    expect(valueMovement(empty, { kind: 'ADJUSTMENT', direction: 'DECREASE', quantity: 1 })).toMatchObject({ status: 409 });
  });

  it('adjusts up at the cost given, or at the average', () => {
    const stock = { quantity: '4', value: '50' };
    expect(valueMovement(stock, { kind: 'ADJUSTMENT', direction: 'INCREASE', quantity: 2, unitCost: 1 }))
      .toEqual({ quantityChange: '2.000000', valueChange: '2.0000' });
    expect(valueMovement(stock, { kind: 'ADJUSTMENT', direction: 'INCREASE', quantity: 2 }))
      .toEqual({ quantityChange: '2.000000', valueChange: '25.0000' });
    expect(valueMovement(empty, { kind: 'ADJUSTMENT', direction: 'INCREASE', quantity: 2 })).toMatchObject({ status: 400 });
  });

  it('counts: the difference goes in or out, a count of zero empties the value too', () => {
    const stock = { quantity: '20', value: '240' };
    expect(valueMovement(stock, { kind: 'COUNT', counted: 18 })).toEqual({ quantityChange: '-2.000000', valueChange: '-24.0000' });
    expect(valueMovement(stock, { kind: 'COUNT', counted: 21 })).toEqual({ quantityChange: '1.000000', valueChange: '12.0000' });
    expect(valueMovement(stock, { kind: 'COUNT', counted: 20 })).toEqual({ quantityChange: '0.000000', valueChange: '0.0000' });
    expect(valueMovement({ quantity: '3', value: '10' }, { kind: 'COUNT', counted: 0 }))
      .toEqual({ quantityChange: '-3.000000', valueChange: '-10.0000' });
  });

  it('writes all the stock down to its net realisable value, never up, and never a stale quantity', () => {
    const stock = { quantity: '10', value: '50' };
    expect(valueMovement(stock, { kind: 'WRITE_DOWN', quantity: 10, unitValue: 3 })).toEqual({ quantityChange: '0.000000', valueChange: '-20.0000', writtenDownChange: '20.0000' });
    expect(valueMovement(stock, { kind: 'WRITE_DOWN', quantity: 10, unitValue: 5 })).toMatchObject({ code: 'write_down_not_below_cost', details: { average: '5.0000' } });
    expect(valueMovement(stock, { kind: 'WRITE_DOWN', quantity: 9, unitValue: 3 })).toMatchObject({ status: 409, code: 'write_down_quantity_changed', details: { onHand: '10.000000' } });
    expect(valueMovement({ quantity: '0', value: '0' }, { kind: 'WRITE_DOWN', quantity: 0, unitValue: 1 })).toMatchObject({ code: 'write_down_quantity_changed' });
  });

  it('reverses a write-down only as far as it still stands, and only up', () => {
    const stock = { quantity: '10', value: '30', writtenDown: '20' };
    const reverse = (unitValue: number, at = stock) => valueMovement(at, { kind: 'WRITE_DOWN_REVERSAL', quantity: 10, unitValue });
    expect(reverse(4)).toEqual({ quantityChange: '0.000000', valueChange: '10.0000', writtenDownChange: '-10.0000' });
    expect(reverse(5)).toEqual({ quantityChange: '0.000000', valueChange: '20.0000', writtenDownChange: '-20.0000' });
    expect(reverse(6)).toMatchObject({ status: 400, code: 'write_down_reversal_too_large', details: { standing: '20.0000', most: '5.0000' } });
    expect(reverse(3)).toMatchObject({ code: 'write_down_reversal_not_above', details: { average: '3.0000' } });
    expect(reverse(4, { quantity: '10', value: '30', writtenDown: '0' })).toMatchObject({ status: 409, code: 'write_down_none' });
    expect(valueMovement(stock, { kind: 'WRITE_DOWN_REVERSAL', quantity: 9, unitValue: 4 })).toMatchObject({ code: 'write_down_quantity_changed' });
  });

  it('shows the unit cost a movement went at', () => {
    expect(movementUnitCost({ quantityChange: '-7.000000', valueChange: '-84.0000' })).toBe('12.0000');
    expect(movementUnitCost({ quantityChange: '0.000000', valueChange: '0.0000' })).toBe('0.0000');
  });
});
