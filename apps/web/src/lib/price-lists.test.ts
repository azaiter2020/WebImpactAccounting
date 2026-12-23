import { describe, expect, it, vi } from 'vitest';
import { fillEmptyPrices, lookupPrices, priceForItem, priceMap, priceNote, priceRowsProblem, priceRowsRequest, type PriceLookup } from './price-lists';

const lookup: PriceLookup = {
  priceList: { id: 'l', code: 'RETAIL', name: 'Retail', currency: 'USD' }, applies: 'yes',
  prices: [{ itemId: 'box', unitPrice: '12.5000', validFrom: '2026-07-01' }, { itemId: 'tape', unitPrice: '2.0000', validFrom: '2026-01-01' }],
};

describe('list prices on document lines', () => {
  it('gives the prices as typed text, only when the list applies', () => {
    expect(priceMap(lookup)).toEqual({ box: '12.5', tape: '2' });
    expect(priceMap({ ...lookup, applies: 'currency' })).toEqual({});
    expect(priceMap(null)).toEqual({});
  });

  it('fills a line from the list unless a price was typed', () => {
    const prices = priceMap(lookup);
    expect(priceForItem({ itemId: '', unitPrice: '' }, 'box', prices)).toBe('12.5');
    // Still the list price of the item before: it follows the new item.
    expect(priceForItem({ itemId: 'box', unitPrice: '12.5' }, 'tape', prices)).toBe('2');
    // A filled price for an item the list does not price is cleared rather than carried over.
    expect(priceForItem({ itemId: 'box', unitPrice: '12.5' }, 'glue', prices)).toBe('');
    // A typed price stays.
    expect(priceForItem({ itemId: 'box', unitPrice: '11' }, 'tape', prices)).toBe('11');
    expect(priceForItem({ itemId: '', unitPrice: '9' }, 'tape', prices)).toBe('9');
    expect(fillEmptyPrices([{ itemId: 'box', unitPrice: '' }, { itemId: 'tape', unitPrice: '5' }, { itemId: '', unitPrice: '' }], prices))
      .toEqual([{ itemId: 'box', unitPrice: '12.5' }, { itemId: 'tape', unitPrice: '5' }, { itemId: '', unitPrice: '' }]);
  });

  it('says where the prices come from, or why they do not', () => {
    expect(priceNote(lookup)).toBe('Prices from price list RETAIL Retail.');
    expect(priceNote({ ...lookup, applies: 'currency' })).toMatch(/is in USD/);
    expect(priceNote({ ...lookup, applies: 'inactive' })).toMatch(/is not used/);
    expect(priceNote({ priceList: null, applies: 'none', prices: [] })).toBeNull();
    expect(priceNote(lookup, 'ar')).not.toBe(priceNote(lookup));
  });

  it('asks for the prices of the customer on the day in the currency', async () => {
    const fetcher = vi.fn(async () => new Response(JSON.stringify(lookup), { status: 200 }));
    await lookupPrices('t', 'e', { customerId: 'c', date: '2026-08-01', currency: 'USD' }, fetcher as unknown as typeof fetch);
    expect((fetcher.mock.calls as unknown as Array<[string]>)[0]![0]).toBe('/api/v1/entities/e/price-lookup?customerId=c&date=2026-08-01&currency=USD');
  });
});

describe('the price form', () => {
  it('needs an item, a date and a price on each row, once per item and date', () => {
    const row = { itemId: 'box', validFrom: '2026-01-01', unitPrice: '10' };
    expect(priceRowsProblem([row])).toBeNull();
    expect(priceRowsProblem([])).toBe('Add a line.');
    expect(priceRowsProblem([{ ...row, itemId: '' }])).toBe('Line 1: choose the item.');
    expect(priceRowsProblem([{ ...row, validFrom: '' }])).toBe('Line 1: give the date the price starts.');
    expect(priceRowsProblem([{ ...row, unitPrice: '' }])).toMatch(/^Line 1: the price/);
    expect(priceRowsProblem([row, { ...row, unitPrice: '11' }])).toMatch(/Row 2/);
    expect(priceRowsRequest([{ ...row, unitPrice: '10.50' }])).toEqual([{ itemId: 'box', validFrom: '2026-01-01', unitPrice: '10.5' }]);
  });
});
