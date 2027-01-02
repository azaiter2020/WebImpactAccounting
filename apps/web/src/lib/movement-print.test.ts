import { describe, expect, it } from 'vitest';
import type { MovementDetail } from './inventory';
import { movementDocument, movementKind, movementPrintHref } from './movement-print';

const movement: MovementDetail = {
  id: 'm1', number: 'M-12', date: '2026-12-20', type: 'TRANSFER', status: 'POSTED',
  item: { id: 'i', code: 'BOLT', name: 'Bolt', nameAr: 'برغي', uom: 'EA' },
  from: { code: 'MAIN', name: 'Main store', nameAr: 'المستودع الرئيسي' }, to: { code: 'BR', name: 'Branch', nameAr: null },
  quantity: '3.000000', unitCost: '12.0000', quantityChange: '0.000000', valueChange: '0.0000',
  journalNumber: null, orderNumber: null, invoiceNumber: null, customerName: null, createdByName: 'Rana', createdAt: '2026-12-20T09:00:00.000Z',
};
const company = { name: 'Impact', legalName: 'Impact SAL', taxId: null, registrationNumber: null };

describe('movementDocument', () => {
  it('prints a transfer as a transfer note between the two warehouses', () => {
    expect(movementDocument(movement, company, 'USD')).toEqual({
      number: 'M-12', date: '2026-12-20', kind: 'transfer', title: 'mvprint.title.transfer', type: 'Transfer',
      item: 'BOLT Bolt', unit: 'EA', from: 'MAIN Main store', to: 'BR Branch', quantity: '3', change: null,
      unitCost: '12.00', value: '0.00', currency: 'USD', journal: null, order: null, invoice: null, customer: null,
      company: { name: 'Impact SAL', details: [] }, recordedBy: 'Rana', recordedOn: '2026-12-20',
      signatures: ['mvprint.sign.sentBy', 'mvprint.sign.receivedBy'],
    });
    expect(movementPrintHref('a b')).toBe('/inventory/movement?id=a%20b');
  });

  it('names receipts, issues and the rest, in Arabic too', () => {
    expect(['RECEIPT', 'RETURN', 'PRODUCTION_RECEIPT', 'ISSUE', 'SUPPLIER_RETURN', 'ADJUSTMENT', 'LANDED_COST'].map(movementKind))
      .toEqual(['in', 'in', 'in', 'out', 'out', 'other', 'other']);
    const issue = movementDocument({ ...movement, type: 'ISSUE', to: null, valueChange: '-36.0000', journalNumber: 'JE-9', orderNumber: 'SO-1' }, company, 'USD', 'ar');
    expect(issue).toMatchObject({ title: 'mvprint.title.out', type: 'صرف', item: 'BOLT برغي', from: 'MAIN المستودع الرئيسي', to: null, value: '36.00', journal: 'JE-9', order: 'SO-1' });
  });

  it('names the customer goods were issued to with no order', () => {
    expect(movementDocument({ ...movement, type: 'ISSUE', customerName: 'Cedar Shop' }, company, 'USD')).toMatchObject({ order: null, customer: 'Cedar Shop' });
  });

  it('names the customer invoice the goods were sold on', () => {
    expect(movementDocument({ ...movement, type: 'ISSUE', invoiceNumber: 'INV-7', customerName: 'Cedar Shop' }, company, 'USD')).toMatchObject({ order: null, invoice: 'INV-7', customer: 'Cedar Shop' });
  });

  it('shows the change on a count, and an unknown type as it is', () => {
    expect(movementDocument({ ...movement, type: 'COUNT', quantity: '18.000000', quantityChange: '-2.000000' }, company, null))
      .toMatchObject({ kind: 'other', quantity: '18', change: '-2', currency: '' });
    expect(movementDocument({ ...movement, type: 'ADJUSTMENT', valueChange: '-24.0000' }, company, 'USD').value).toBe('-24.00');
    expect(movementDocument({ ...movement, type: 'SOMETHING_NEW' }, company, 'USD').type).toBe('SOMETHING_NEW');
  });
});
