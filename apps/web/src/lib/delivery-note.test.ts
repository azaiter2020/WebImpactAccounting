import { describe, expect, it, vi } from 'vitest';
import { chooseDelivery, deliveryNote, deliveryNoteHref, getDeliveries, type OrderDeliveries } from './delivery-note';

const data: OrderDeliveries = {
  order: { id: 'o1', orderNumber: 'SO-7', orderDate: '2026-12-01', status: 'DRAFT', partyId: 'c1' },
  deliveries: [
    { date: '2026-12-03', lines: [{ movementNumbers: ['M-1'], lineNumber: 1, itemCode: 'BOX', itemName: 'Box', itemNameAr: 'علبة', unit: 'EA', ordered: '10', quantity: '4', toCome: '6', warehouseCode: 'MAIN', warehouseName: 'Main' }] },
    { date: '2026-12-09', lines: [{ movementNumbers: ['M-2', 'M-3'], lineNumber: 1, itemCode: 'BOX', itemName: 'Box', itemNameAr: null, unit: 'EA', ordered: '10', quantity: '6.5', toCome: '0', warehouseCode: null, warehouseName: null }] },
  ],
};
const company = { name: 'Cedar', legalName: 'Cedar Trading SAL', taxId: '123', registrationNumber: null };

describe('delivery notes', () => {
  it('takes the day asked for, else the latest, and none on a day nothing went out', () => {
    expect(chooseDelivery(data.deliveries, null)?.date).toBe('2026-12-09');
    expect(chooseDelivery(data.deliveries, '2026-12-03')?.date).toBe('2026-12-03');
    expect(chooseDelivery(data.deliveries, '2026-12-05')).toBeNull();
    expect(chooseDelivery([], null)).toBeNull();
  });

  it('lays out the day with no prices: what was ordered, what went out, what is still to come', () => {
    const party = { id: 'c1', code: 'C1', name: 'Olive Market', name_ar: 'سوق الزيتون', tax_id: null, phone: '01 234' };
    const en = deliveryNote(data, data.deliveries[0]!, company, party, 'Olive Market');
    expect(en).toMatchObject({ number: 'SO-7-2026-12-03', date: '2026-12-03', orderNumber: 'SO-7', company: { name: 'Cedar Trading SAL' }, party: { name: 'Olive Market', details: ['01 234'] } });
    expect(en.lines).toEqual([{ number: 1, description: 'BOX Box', from: 'MAIN Main', unit: 'EA', ordered: '10', quantity: '4', toCome: '6' }]);
    const ar = deliveryNote(data, data.deliveries[1]!, company, party, 'Olive Market', 'ar');
    expect(ar.party.name).toBe('سوق الزيتون');
    expect(ar.lines[0]).toMatchObject({ description: 'BOX Box', from: '', quantity: '6.5', toCome: '0' });
    expect(deliveryNote(data, data.deliveries[0]!, company, null, 'Olive Market', 'ar').lines[0]?.description).toBe('BOX علبة');
  });

  it('reads the order\'s deliveries or receipts and links to a day', async () => {
    const fetcher = vi.fn(async () => new Response(JSON.stringify(data), { status: 200 }));
    expect(await getDeliveries('t', 'e 1', 'ar', 'o1', fetcher as unknown as typeof fetch)).toEqual(data);
    expect((fetcher.mock.calls[0] as unknown as [string])[0]).toBe('/api/v1/entities/e%201/sales-orders/o1/deliveries');
    await getDeliveries('t', 'e', 'ap', 'p1', fetcher as unknown as typeof fetch);
    expect((fetcher.mock.calls[1] as unknown as [string])[0]).toBe('/api/v1/entities/e/purchase-orders/p1/receipts');
    expect(deliveryNoteHref('ar', 'o1')).toBe('/ar/orders/delivery?id=o1');
    expect(deliveryNoteHref('ar', 'o1', '2026-12-03')).toBe('/ar/orders/delivery?id=o1&date=2026-12-03');
    expect(deliveryNoteHref('ap', 'p1')).toBe('/ap/orders/receipt?id=p1');
  });
});
