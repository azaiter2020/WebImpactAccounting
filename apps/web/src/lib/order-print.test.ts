import { describe, expect, it } from 'vitest';
import type { OrderDetail } from './orders';
import { orderDocument, orderMailState, orderPrintHref } from './order-print';

const order = {
  id: 'o', order_number: 'PO-7', order_date: '2026-12-10', currency: 'USD ', subtotal: '20.0000', tax_amount: '2.0000', total_amount: '22.0000',
  status: 'DRAFT', party_id: 's', party_name: 'Olive Supply', email: null,
  lines: [
    { line_number: 1, item_id: 'i', item_code: 'BOX', item_name: 'Box', warehouse_id: 'w1', quantity: '2.000000', unit_price: '10.0000',
      discount_amount: '0', tax_amount: '2.0000', line_total: '22.0000' },
  ],
} as unknown as OrderDetail;
const company = { name: 'Impact', legalName: 'Impact Trading SAL', taxId: '123', registrationNumber: null };
const warehouses = [{ id: 'w1', code: 'MAIN', name: 'Main store' }];

describe('printable order', () => {
  it('lays out the order from the company to the other party, with the warehouse of each line', () => {
    const doc = orderDocument(order, company, { id: 's', code: 'S-1', name: 'Olive Supply', name_ar: 'زيتون', email: 'sales@olive.test' }, warehouses, 'en');
    expect(doc).toMatchObject({
      number: 'PO-7', date: '2026-12-10', currency: 'USD', places: true, discounts: false, total: '22.00', stamp: null,
      company: { name: 'Impact Trading SAL', details: ['Tax number: 123'] }, party: { name: 'Olive Supply', details: ['sales@olive.test'] },
    });
    expect(doc.lines[0]).toEqual({ number: 1, description: 'BOX Box', place: 'MAIN Main store', quantity: '2', unitPrice: '10.00', discount: '', tax: '2.00', total: '22.00' });
    expect(doc.totalInWords).toBeTruthy();
    expect(orderDocument(order, company, { id: 's', code: 'S-1', name: 'Olive Supply', name_ar: 'زيتون' }, warehouses, 'ar').party.name).toBe('زيتون');
  });

  it('shows a sales order discount, stamps an order that no longer stands, and leaves off empty columns', () => {
    const sales = { ...order, lines: [{ ...order.lines[0]!, discount_amount: '1.000000' }] };
    expect(orderDocument(sales, company, null, warehouses)).toMatchObject({ discounts: true, lines: [{ discount: '1.00' }] });
    expect(orderDocument({ ...order, status: 'CANCELLED' }, company, null, warehouses).stamp).toBe('oprint.stamp.cancelled');
    expect(orderDocument({ ...order, status: 'CLOSED' }, company, null, warehouses).stamp).toBe('oprint.stamp.closed');
    const noPlace = orderDocument({ ...order, lines: [{ ...order.lines[0]!, warehouse_id: null }] }, company, null, warehouses);
    expect([noPlace.places, noPlace.lines[0]!.place, noPlace.party.name]).toEqual([false, '', 'Olive Supply']);
  });

  it('emails only an open order, to an address, one at a time', () => {
    expect(orderMailState(order, 'a@b.test')).toBe('ready');
    expect(orderMailState(order, ' ')).toBe('noAddress');
    expect(orderMailState({ ...order, status: 'CLOSED' }, 'a@b.test')).toBe('draft');
    expect(orderMailState({ ...order, email: { to: 'a@b.test', at: '', by: { id: 'u', name: 'U' }, language: 'en', status: 'PENDING' } }, 'a@b.test')).toBe('pending');
    expect(orderPrintHref('ap', 'a b')).toBe('/ap/orders/print?id=a%20b');
    expect(orderPrintHref('ar', 'x')).toBe('/ar/orders/print?id=x');
  });
});
