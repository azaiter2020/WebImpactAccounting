import { describe, expect, it, vi } from 'vitest';
import { getItemPrices, getLastPrices, invoiceHref, lastPriceMap, priceSides } from './item-prices';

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

  it('asks a supplier\'s last prices in a currency and gives them as typed text', async () => {
    const fetcher = vi.fn(async () => new Response(JSON.stringify({ currency: 'USD', prices: [] }), { status: 200 }));
    await getLastPrices('tok', 'e1', 's1', 'USD', fetcher as unknown as typeof fetch);
    expect((fetcher.mock.calls[0] as unknown as [string])[0]).toBe('/api/v1/entities/e1/suppliers/s1/last-prices?currency=USD');
    expect(lastPriceMap({ currency: 'USD', prices: [{ itemId: 'i1', unitPrice: '1.2500', date: '2026-12-01', invoiceNumber: 'B-1' }] })).toEqual({ i1: '1.25' });
    expect(lastPriceMap(null)).toEqual({});
  });
});
