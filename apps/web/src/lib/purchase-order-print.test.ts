import { describe, expect, it } from 'vitest';
import type { OrderDetail } from './orders';
import { purchaseOrderDocument, purchaseOrderMailState, purchaseOrderPrintHref } from './purchase-order-print';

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

describe('printable purchase order', () => {
  it('lays out the order from the company to the supplier, with where each line goes', () => {
    const doc = purchaseOrderDocument(order, company, { id: 's', code: 'S-1', name: 'Olive Supply', name_ar: 'زيتون', email: 'sales@olive.test' }, warehouses, 'en');
    expect(doc).toMatchObject({
      number: 'PO-7', date: '2026-12-10', currency: 'USD', deliveries: true, total: '22.00', stamp: null,
      buyer: { name: 'Impact Trading SAL', details: ['Tax number: 123'] }, supplier: { name: 'Olive Supply', details: ['sales@olive.test'] },
    });
    expect(doc.lines[0]).toEqual({ number: 1, description: 'BOX Box', deliverTo: 'MAIN Main store', quantity: '2', unitPrice: '10.00', tax: '2.00', total: '22.00' });
    expect(doc.totalInWords).toBeTruthy();
    expect(purchaseOrderDocument(order, company, { id: 's', code: 'S-1', name: 'Olive Supply', name_ar: 'زيتون' }, warehouses, 'ar').supplier.name).toBe('زيتون');
  });

  it('stamps an order that no longer stands, and leaves off an empty delivery column', () => {
    expect(purchaseOrderDocument({ ...order, status: 'CANCELLED' }, company, null, warehouses).stamp).toBe('poprint.stamp.cancelled');
    expect(purchaseOrderDocument({ ...order, status: 'CLOSED' }, company, null, warehouses).stamp).toBe('poprint.stamp.closed');
    const noPlace = purchaseOrderDocument({ ...order, lines: [{ ...order.lines[0]!, warehouse_id: null }] }, company, null, warehouses);
    expect([noPlace.deliveries, noPlace.lines[0]!.deliverTo, noPlace.supplier.name]).toEqual([false, '', 'Olive Supply']);
  });

  it('emails only an open order, to an address, one at a time', () => {
    expect(purchaseOrderMailState(order, 'a@b.test')).toBe('ready');
    expect(purchaseOrderMailState(order, ' ')).toBe('noAddress');
    expect(purchaseOrderMailState({ ...order, status: 'CLOSED' }, 'a@b.test')).toBe('draft');
    expect(purchaseOrderMailState({ ...order, email: { to: 'a@b.test', at: '', by: { id: 'u', name: 'U' }, language: 'en', status: 'PENDING' } }, 'a@b.test')).toBe('pending');
    expect(purchaseOrderPrintHref('a b')).toBe('/ap/orders/print?id=a%20b');
  });
});
