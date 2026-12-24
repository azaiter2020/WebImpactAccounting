import { describe, expect, it } from 'vitest';
import type { OrderDetail, OrderLine } from './manufacturing';
import { productionOrderDocument, productionOrderPrintHref } from './production-order-print';

const line = (n: number, code: string, required: string, issued: string, extra: Partial<OrderLine> = {}): OrderLine => ({
  line_number: n, item_id: code, item_code: code, item_name: `Material ${code}`, item_name_ar: null, uom: 'KG',
  required_quantity: required, issued_quantity: issued, issued_value: '0.0000', on_hand: '100.000000', average_cost: '1.0000', ...extra,
});
const order: OrderDetail = {
  id: 'o1', order_number: 'MO-4', bom_id: 'b', bom_code: 'CAKE-BOM', finished_item_id: 'f', item_code: 'CAKE', item_name: 'Cake', item_name_ar: 'كعكة',
  planned_quantity: '30.000000', planned_date: '2026-12-26', materials_warehouse_id: 'm', materials_warehouse_code: 'RM', output_warehouse_id: 'w', output_warehouse_code: 'FG',
  status: 'RELEASED', notes: ' Rush ', produced_quantity: null, completed_date: null, material_cost: null, conversion_cost: null, finished_value: null,
  completion_journal_number: null, created_by: 'u1', released_by: 'u2', completed_by: null, cancelled_reason: null, wip_value: '49.0000',
  created_at: '2026-12-20T09:00:00.000Z', released_at: '2026-12-21T09:00:00.000Z', created_by_name: 'Rana', released_by_name: 'Sami', completed_by_name: null,
  lines: [line(1, 'FLOUR', '12.500000', '5.000000', { item_name_ar: 'طحين' }), line(2, 'SUGAR', '3.000000', '3.000000')],
  movements: [],
};
const company = { name: 'Impact', legalName: 'Impact SAL', taxId: null, registrationNumber: null };

describe('productionOrderDocument', () => {
  it('lists the materials to pick with what is still to issue, and who planned and released the order', () => {
    const doc = productionOrderDocument(order, company);
    expect(doc).toMatchObject({
      number: 'MO-4', status: 'Released', bom: 'CAKE-BOM', makes: { quantity: '30', item: 'CAKE Cake' }, materialsFrom: 'RM', outputTo: 'FG',
      notes: 'Rush', picking: true, produced: null, stamp: null,
    });
    expect(doc.lines.map((l) => [l.code, l.name, l.unit, l.required, l.issued, l.toIssue])).toEqual([
      ['FLOUR', 'Material FLOUR', 'KG', '12.5', '5', '7.5'],
      ['SUGAR', 'Material SUGAR', 'KG', '3', '3', '0'],
    ]);
    expect(doc.steps).toEqual([
      { label: 'poprint.plannedBy', name: 'Rana', on: '2026-12-20' },
      { label: 'poprint.releasedBy', name: 'Sami', on: '2026-12-21' },
    ]);
    expect(productionOrderPrintHref('a b')).toBe('/manufacturing/order?id=a%20b');
  });

  it('shows what was produced once completed, in Arabic names', () => {
    const doc = productionOrderDocument({ ...order, status: 'COMPLETED', produced_quantity: '25.000000', completed_date: '2026-12-27', completed_by_name: 'Omar' }, company, 'ar');
    expect(doc).toMatchObject({ picking: false, produced: { quantity: '25', date: '2026-12-27' }, makes: { item: 'CAKE كعكة' } });
    expect(doc.lines[0]!.name).toBe('طحين');
    expect(doc.steps.at(-1)).toEqual({ label: 'poprint.completedBy', name: 'Omar', on: '2026-12-27' });
  });

  it('stamps a draft and a cancelled order', () => {
    expect(productionOrderDocument({ ...order, status: 'DRAFT' }, company).stamp).toBe('poprint.stamp.draft');
    const cancelled = productionOrderDocument({ ...order, status: 'CANCELLED', cancelled_reason: 'No demand' }, company);
    expect(cancelled).toMatchObject({ stamp: 'poprint.stamp.cancelled', cancelReason: 'No demand', picking: false });
  });
});
