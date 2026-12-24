import { describe, expect, it } from 'vitest';
import { requisitionDocument, requisitionPrintHref } from './requisition-print';
import type { RequisitionDetail } from './requisitions';

const base: RequisitionDetail = {
  id: 'r1', requisition_number: 'PR-7', request_date: '2026-12-10', needed_by: '2026-12-20', purpose: ' Boxes for the store ', currency: 'USD ',
  estimated_total: '100.0000', status: 'APPROVED', suggested_supplier_id: 's1', suggested_supplier_name: 'Olive', requested_by_id: 'u1', requested_by: 'Rana',
  created_at: '2026-12-10T08:00:00Z', submitted_at: '2026-12-10T09:00:00Z', decided_by_id: 'u2', decided_by: 'Sami', decided_at: '2026-12-11T10:00:00Z',
  decision_note: 'Fine', purchase_order_id: 'o1', purchase_order_number: 'PO-7',
  lines: [
    { line_number: 1, item_id: 'i1', item_code: 'BOX', item_name: 'Box', warehouse_id: 'w1', warehouse_code: 'MAIN', quantity: '40.000000', estimated_price: '2.5000' },
    { line_number: 2, item_id: 'i2', item_code: 'TAPE', item_name: 'Tape', warehouse_id: null, warehouse_code: null, quantity: '5.500000', estimated_price: null },
  ],
};
const company = { name: 'Impact', legalName: 'Impact SAL', taxId: '123', registrationNumber: null };

describe('requisitionDocument', () => {
  it('lays out the request, who asked and who approved, and the estimate over priced lines', () => {
    const doc = requisitionDocument(base, company);
    expect(doc).toMatchObject({
      number: 'PR-7', date: '2026-12-10', neededBy: '2026-12-20', currency: 'USD', status: 'Approved', purpose: 'Boxes for the store', supplier: 'Olive',
      company: { name: 'Impact SAL', details: ['Tax number: 123'] }, requestedBy: 'Rana', submittedOn: '2026-12-10', purchaseOrder: 'PO-7',
      decision: { label: 'Approved by', name: 'Sami', on: '2026-12-11', note: 'Fine' }, total: '100.00', unpriced: true, stamp: null,
    });
    expect(doc.lines).toEqual([
      { number: 1, item: 'BOX Box', warehouse: 'MAIN', quantity: '40', price: '2.50', total: '100.00' },
      { number: 2, item: 'TAPE Tape', warehouse: '', quantity: '5.5', price: '', total: '' },
    ]);
  });

  it('stamps a draft, a rejection or a cancellation, and words it in Arabic', () => {
    const draft = requisitionDocument({ ...base, status: 'DRAFT', decided_by: null, decided_at: null, submitted_at: null }, company);
    expect(draft).toMatchObject({ stamp: 'rqprint.stamp.draft', decision: null, submittedOn: null });
    const rejected = requisitionDocument({ ...base, status: 'REJECTED', decision_note: 'Too dear' }, company, 'ar');
    expect(rejected).toMatchObject({ stamp: 'rqprint.stamp.rejected', status: 'مرفوض', decision: { label: 'رفضه', note: 'Too dear' } });
    expect(requisitionDocument({ ...base, status: 'CANCELLED' }, company).stamp).toBe('rqprint.stamp.cancelled');
    expect(requisitionPrintHref('a b')).toBe('/ap/requisitions/print?id=a%20b');
  });
});
