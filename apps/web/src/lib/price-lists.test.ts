import { describe, expect, it, vi } from 'vitest';
import { CsvImportError } from './csv-import';
import { exportPrices, fillEmptyPrices, importPrices, lookupPrices, priceForItem, priceMap, priceNote, priceRowsProblem, priceRowsRequest, type PriceLookup } from './price-lists';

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
    expect(priceRowsProblem([])?.text).toBe('Add a line.');
    expect(priceRowsProblem([{ ...row, itemId: '' }])?.text).toBe('Line 1: choose the item.');
    expect(priceRowsProblem([{ ...row, validFrom: '' }])?.text).toBe('Line 1: give the date the price starts.');
    expect(priceRowsProblem([{ ...row, unitPrice: '' }])?.text).toMatch(/^Line 1: the price/);
    expect(priceRowsProblem([row, { ...row, unitPrice: '11' }])?.text).toMatch(/Row 2/);
    expect(priceRowsRequest([{ ...row, unitPrice: '10.50' }])).toEqual([{ itemId: 'box', validFrom: '2026-01-01', unitPrice: '10.5' }]);
  });
});

describe('price list files', () => {
  it('sends a file to the list\'s import, reads the prices and the refused rows', async () => {
    const answer = { dryRun: true, prices: [{ itemCode: 'BOX', itemName: 'Box', validFrom: '2027-01-01', unitPrice: '10', replaces: null }], problems: [], existed: false };
    const ok = vi.fn(async () => new Response(JSON.stringify(answer), { status: 200 }));
    const file = { fileName: 'p.csv', csv: 'item_code,valid_from,unit_price\nBOX,2027-01-01,10\n', idempotencyKey: 'k' };
    const outcome = await importPrices('t', 'e 1', 'l1', file, true, ok as unknown as typeof fetch);
    expect(outcome).toEqual({ rows: answer.prices, problems: [], existed: false });
    const [url, init] = ok.mock.calls[0] as unknown as [string, { body: string }];
    expect(url).toBe('/api/v1/entities/e%201/price-lists/l1/import');
    expect(JSON.parse(init.body)).toMatchObject({ fileName: 'p.csv', dryRun: true });

    const refused = vi.fn(async () => new Response(JSON.stringify({
      error: '1 problem', code: 'price_import_problems', details: { count: 1 },
      problems: [{ line: 3, item: 'NOPE', code: 'price_import_item', message: 'No item NOPE', details: { item: 'NOPE' } }],
    }), { status: 400 }));
    const thrown = await importPrices('t', 'e', 'l1', file, false, refused as unknown as typeof fetch).catch((e: unknown) => e);
    expect(thrown).toBeInstanceOf(CsvImportError);
    expect((thrown as CsvImportError).problems).toEqual([{ line: 3, subject: 'NOPE', code: 'price_import_item', message: 'No item NOPE', details: { item: 'NOPE' } }]);

    const out = vi.fn(async () => new Response(JSON.stringify({ csv: 'x', count: 0 }), { status: 200 }));
    expect(await exportPrices('t', 'e', 'l1', out as unknown as typeof fetch)).toEqual({ csv: 'x', count: 0 });
    expect((out.mock.calls[0] as unknown as [string])[0]).toBe('/api/v1/entities/e/price-lists/l1/export');
  });
});
