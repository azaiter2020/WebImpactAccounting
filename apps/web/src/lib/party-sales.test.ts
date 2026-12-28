import { describe, expect, it, vi } from 'vitest';
import { byCategory, categorySalesCsv, changeText, getItemParties, getItemSales, marginOf, marginText, getPartySales, itemSalesCsv, monthStart, partySalesCsv, shareText, type ItemSales, type PartySales } from './party-sales';

const report: PartySales = {
  from: '2026-12-01', to: '2026-12-31', previousFrom: '2026-10-31', previousTo: '2026-11-30', currency: 'USD',
  rows: [
    { partyId: 'a', code: 'C1', name: 'Cedar, Foods', nameAr: 'أرز', invoices: 2, invoiced: '320.0000', credits: 1, credited: '20.0000', net: '300.0000', tax: '8.0000', previousNet: '250.0000', lastInvoice: '2026-12-15' },
    { partyId: 'b', code: '=X', name: '+Olive', nameAr: null, invoices: 0, invoiced: '0.0000', credits: 1, credited: '10.0000', net: '-10.0000', tax: '0.0000', previousNet: '40.0000', lastInvoice: null },
  ],
  totals: { invoices: 2, invoiced: '320.0000', credited: '30.0000', net: '290.0000', tax: '8.0000', previousNet: '290.0000' },
};

const byItem: ItemSales = {
  from: '2026-10-10', to: '2026-10-19', previousFrom: '2026-09-30', previousTo: '2026-10-09', currency: 'USD',
  rows: [
    { itemId: 'i1', code: 'JAR', name: 'Jar', nameAr: 'مرطبان', invoices: 2, quantity: '4.0000', invoiced: '70.0000', creditedQuantity: '1.0000', credited: '10.0000', net: '60.0000', previousNet: '7.0000' },
    { itemId: null, code: null, name: null, nameAr: null, invoices: 1, quantity: '1.0000', invoiced: '5.0000', creditedQuantity: '0.0000', credited: '0.0000', net: '5.0000', previousNet: '0.0000' },
  ],
  totals: { invoiced: '75.0000', credited: '10.0000', net: '65.0000', previousNet: '7.0000' },
};

describe('sales and purchases by item', () => {
  it('writes the CSV with the row of lines without an item named in the reader\'s words', () => {
    const headings = { code: 'Code', item: 'Item', noItem: 'No item', invoices: 'Invoices', quantity: 'Quantity', invoiced: 'Invoiced', creditedQuantity: 'Qty credited', credited: 'Credited', net: 'Net', previous: 'Before', totals: 'Total' };
    expect(itemSalesCsv(byItem, headings).split('\r\n')).toEqual([
      'Code,Item,Invoices,Quantity,Invoiced,Qty credited,Credited,Net,Before',
      'JAR,Jar,2,4.0000,70.0000,1.0000,10.0000,60.0000,7.0000',
      ',No item,1,1.0000,5.0000,0.0000,0.0000,5.0000,0.0000',
      ',Total,,,75.0000,,10.0000,65.0000,7.0000',
    ]);
    expect(itemSalesCsv(byItem, headings, true).split('\r\n')[1]).toBe('JAR,مرطبان,2,4.0000,70.0000,1.0000,10.0000,60.0000,7.0000');
  });

  it('adds the category column when any item has one', () => {
    const headings = { code: 'Code', item: 'Item', category: 'Category', noItem: 'No item', invoices: 'Invoices', quantity: 'Quantity', invoiced: 'Invoiced', creditedQuantity: 'Qty credited', credited: 'Credited', net: 'Net', previous: 'Before', totals: 'Total' };
    const grouped: ItemSales = { ...byItem, rows: [{ ...byItem.rows[0]!, category: { code: 'GLASS', name: 'Glassware', nameAr: 'زجاجيات' } }, byItem.rows[1]!] };
    expect(itemSalesCsv(grouped, headings).split('\r\n')).toEqual([
      'Code,Item,Category,Invoices,Quantity,Invoiced,Qty credited,Credited,Net,Before',
      'JAR,Jar,GLASS Glassware,2,4.0000,70.0000,1.0000,10.0000,60.0000,7.0000',
      ',No item,,1,1.0000,5.0000,0.0000,0.0000,5.0000,0.0000',
      ',Total,,,,75.0000,,10.0000,65.0000,7.0000',
    ]);
    expect(itemSalesCsv(grouped, headings, true).split('\r\n')[1]).toBe('JAR,مرطبان,GLASS زجاجيات,2,4.0000,70.0000,1.0000,10.0000,60.0000,7.0000');
  });

  it('sums items by category, biggest first, those in no category last', () => {
    const glass = { code: 'GLASS', name: 'Glassware', nameAr: 'زجاجيات' };
    const row = (itemId: string | null, net: string, category: { code: string; name: string; nameAr: string | null } | null, cost?: string) => ({
      itemId, code: itemId, name: itemId, nameAr: null, invoices: 1, quantity: '1.0000', invoiced: net, creditedQuantity: '0.0000', credited: '0.0000',
      net, previousNet: '1.0000', category, ...(cost ? { cost } : {}),
    });
    const report: ItemSales = { ...byItem, rows: [
      row('A', '5.0000', null, '1.0000'), row('JAR', '60.0000', glass, '18.0000'), row('CUP', '12.5000', glass, '2.5000'),
      row('BOX', '80.0000', { code: 'PACK', name: 'Packing', nameAr: null }, '0.0000'), row(null, '3.0000', null),
    ], totals: { invoiced: '160.5000', credited: '0.0000', net: '160.5000', previousNet: '5.0000', cost: '22.0000' } };
    expect(byCategory(report)).toEqual([
      { code: 'PACK', name: 'Packing', nameAr: null, items: 1, invoiced: '80.0000', credited: '0.0000', net: '80.0000', previousNet: '1.0000', cost: '0.0000' },
      { code: 'GLASS', name: 'Glassware', nameAr: 'زجاجيات', items: 2, invoiced: '72.5000', credited: '0.0000', net: '72.5000', previousNet: '2.0000', cost: '20.5000' },
      { code: null, name: null, nameAr: null, items: 1, invoiced: '8.0000', credited: '0.0000', net: '8.0000', previousNet: '2.0000', cost: '1.0000' },
    ]);
    const headings = { code: 'Code', category: 'Category', noCategory: 'No category', items: 'Items', invoiced: 'Invoiced', credited: 'Credited', net: 'Net', previous: 'Before', totals: 'Total' };
    expect(categorySalesCsv(report, headings, true).split('\r\n').slice(0, 4)).toEqual([
      'Code,Category,Items,Invoiced,Credited,Net,Cost,Margin,Margin %,Before',
      'PACK,Packing,1,80.0000,0.0000,80.0000,0.0000,80.0000,100%,1.0000',
      'GLASS,زجاجيات,2,72.5000,0.0000,72.5000,20.5000,52.0000,72%,2.0000',
      ',No category,1,8.0000,0.0000,8.0000,1.0000,7.0000,88%,2.0000',
    ]);
  });

  it('gives the margin as net sales less cost, and as a whole percent of positive sales', () => {
    expect(marginOf('60.0000', '18.0000')).toBe('42.0000');
    expect(marginOf('0.0000', '3.0000')).toBe('-3.0000');
    expect(marginText('60.0000', '18.0000')).toBe('70%');
    expect(marginText('10.0000', '12.5000')).toBe('-25%');
    expect(marginText('0.0000', '3.0000')).toBeNull();
    expect(marginText('60.0000', null)).toBe('100%');
  });

  it('adds cost, margin and margin % to the CSV when the report carries costs', () => {
    const costed: ItemSales = {
      ...byItem,
      rows: [{ ...byItem.rows[0]!, cost: '18.0000', previousCost: '4.0000' }],
      totals: { ...byItem.totals, cost: '18.0000', previousCost: '4.0000' },
    };
    const headings = { code: 'Code', item: 'Item', noItem: 'No item', invoices: 'Invoices', quantity: 'Quantity', invoiced: 'Invoiced', creditedQuantity: 'Qty credited',
      credited: 'Credited', net: 'Net', previous: 'Before', totals: 'Total', cost: 'Cost', margin: 'Margin', marginPercent: 'Margin %' };
    expect(itemSalesCsv(costed, headings).split('\r\n')).toEqual([
      'Code,Item,Invoices,Quantity,Invoiced,Qty credited,Credited,Net,Cost,Margin,Margin %,Before',
      'JAR,Jar,2,4.0000,70.0000,1.0000,10.0000,60.0000,18.0000,42.0000,70%,7.0000',
      ',Total,,,75.0000,,10.0000,65.0000,18.0000,47.0000,72%,7.0000',
    ]);
  });

  it('asks for one item by party, or the lines without one', async () => {
    const fetcher = vi.fn(async () => new Response(JSON.stringify({ rows: [] }), { status: 200 }));
    await getItemParties('tok', 'e1', 'ar', 'i1', '2026-10-10', '2026-10-19', fetcher as unknown as typeof fetch);
    await getItemParties('tok', 'e1', 'ap', null, '2026-10-10', '2026-10-19', fetcher as unknown as typeof fetch);
    expect((fetcher.mock.calls as unknown as Array<[string]>).map((c) => c[0])).toEqual([
      '/api/v1/entities/e1/customers/sales-by-item/i1?from=2026-10-10&to=2026-10-19',
      '/api/v1/entities/e1/suppliers/purchases-by-item/none?from=2026-10-10&to=2026-10-19',
    ]);
  });

  it('asks the side\'s by-item route for the period', async () => {
    const fetcher = vi.fn(async () => new Response(JSON.stringify(byItem), { status: 200 }));
    await getItemSales('tok', 'e1', 'ap', '2026-10-10', '2026-10-19', fetcher as unknown as typeof fetch);
    expect((fetcher.mock.calls[0] as unknown as [string])[0]).toBe('/api/v1/entities/e1/suppliers/purchases-by-item?from=2026-10-10&to=2026-10-19');
  });
});

describe('sales and purchases by party', () => {
  it('says the change from the period before as a whole percent, signed', () => {
    expect(changeText('300.0000', '250.0000')).toBe('+20%');
    expect(changeText('-10.0000', '40.0000')).toBe('-125%');
    expect(changeText('290.0000', '290.0000')).toBe('0%');
    expect(changeText('100.0000', '0.0000')).toBeNull();
    expect(changeText('1.0000', '3.0000')).toBe('-67%');
  });

  it('gives each party its share of a positive total', () => {
    expect(shareText('300.0000', '290.0000')).toBe('103%');
    expect(shareText('145.0000', '290.0000')).toBe('50%');
    expect(shareText('10.0000', '0.0000')).toBeNull();
  });

  it('writes the CSV in the reader\'s words and keeps names that look like formulas as text', () => {
    const headings = { code: 'Code', party: 'Customer', invoices: 'Invoices', invoiced: 'Invoiced', credited: 'Credit notes', net: 'Net sales', tax: 'Tax', previous: 'Period before', totals: 'Total' };
    expect(partySalesCsv(report, headings).split('\r\n')).toEqual([
      'Code,Customer,Invoices,Invoiced,Credit notes,Net sales,Tax,Period before',
      'C1,"Cedar, Foods",2,320.0000,20.0000,300.0000,8.0000,250.0000',
      "'=X,'+Olive,0,0.0000,10.0000,-10.0000,0.0000,40.0000",
      ',Total,2,320.0000,30.0000,290.0000,8.0000,290.0000',
    ]);
    expect(partySalesCsv(report, headings, true).split('\r\n')[1]).toBe('C1,أرز,2,320.0000,20.0000,300.0000,8.0000,250.0000');
  });

  it('asks the side\'s route for the period', async () => {
    const fetcher = vi.fn(async () => new Response(JSON.stringify(report), { status: 200 }));
    await getPartySales('t', 'e', 'ap', '2026-12-01', '2026-12-31', fetcher as unknown as typeof fetch);
    expect((fetcher.mock.calls[0] as unknown as [string])[0]).toBe('/api/v1/entities/e/suppliers/purchases?from=2026-12-01&to=2026-12-31');
    expect(monthStart('2026-12-23')).toBe('2026-12-01');
  });
});
