import { describe, expect, it, vi } from 'vitest';
import { getItemPrices, invoiceHref, priceSides } from './item-prices';

describe('item prices', () => {
  it('asks the side\'s route and opens invoices of that side', async () => {
    const fetcher = vi.fn(async () => new Response(JSON.stringify({ lines: [] }), { status: 200 }));
    await getItemPrices('tok', 'e1', 'i1', 'purchases', fetcher as unknown as typeof fetch);
    expect((fetcher.mock.calls[0] as unknown as [string])[0]).toBe('/api/v1/entities/e1/items/i1/purchase-prices');
    expect(invoiceHref('sales', 'x')).toBe('/ar/invoices?id=x');
  });

  it('offers only the sides the user may read', () => {
    expect(priceSides(true, true)).toEqual(['sales', 'purchases']);
    expect(priceSides(false, true)).toEqual(['purchases']);
    expect(priceSides(false, false)).toEqual([]);
  });
});
