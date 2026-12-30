import { describe, expect, it, vi } from 'vitest';
import {
  moveRequisition, newRequisitionForm, orderPlan, orderPlanProblem, orderPlanRequest, orderPlanTotal, requisitionActions, requisitionEditForm,
  requisitionEstimate, requisitionFormProblem, requisitionRequest, suggestedPurchaseOrderNumber, type RequisitionDetail,
} from './requisitions';

const detail: RequisitionDetail = {
  id: 'r1', requisition_number: 'PR-7', request_date: '2026-12-10', needed_by: '2026-12-20', purpose: 'Boxes', currency: 'USD',
  estimated_total: '100.0000', status: 'APPROVED', suggested_supplier_id: 's1', suggested_supplier_name: 'Olive', requested_by_id: 'u1', requested_by: 'Rana',
  created_at: '', submitted_at: null, decided_by_id: 'u2', decided_by: 'Sami', decided_at: null, decision_note: null, purchase_order_id: null, purchase_order_number: null,
  lines: [
    { line_number: 1, item_id: 'i1', item_code: 'BOX', item_name: 'Box', warehouse_id: 'w1', warehouse_code: 'MAIN', quantity: '40.000000', estimated_price: '2.5000' },
    { line_number: 2, item_id: 'i1', item_code: 'BOX', item_name: 'Box', warehouse_id: null, warehouse_code: null, quantity: '5.500000', estimated_price: null },
  ],
};

describe('requisition form', () => {
  it('reads back a stored requisition for changing, decimals as typed', () => {
    expect(requisitionEditForm(detail)).toEqual({
      requisitionNumber: 'PR-7', requestDate: '2026-12-10', neededBy: '2026-12-20', purpose: 'Boxes', suggestedSupplierId: 's1', currency: 'USD',
      lines: [{ itemId: 'i1', warehouseId: 'w1', quantity: '40', estimatedPrice: '2.5' }, { itemId: 'i1', warehouseId: '', quantity: '5.5', estimatedPrice: '' }],
    });
  });

  it('names what stops saving', () => {
    const form = { ...newRequisitionForm('2026-12-10', 'USD'), requisitionNumber: 'PR-1' };
    expect(requisitionFormProblem({ ...form, requisitionNumber: ' ' })?.text).toBe('Give the requisition number.');
    expect(requisitionFormProblem({ ...form, requisitionNumber: '' }, 'en', true)?.text).toBe('Line 1: choose the item.');
    expect(requisitionFormProblem({ ...form, neededBy: '2026-12-01' })?.text).toMatch(/must not be before/);
    expect(requisitionFormProblem(form)?.text).toBe('Line 1: choose the item.');
    const line = { itemId: 'i1', warehouseId: '', quantity: '0', estimatedPrice: '' };
    expect(requisitionFormProblem({ ...form, lines: [line] })?.text).toMatch(/^Line 1: the quantity/);
    expect(requisitionFormProblem({ ...form, lines: [{ ...line, quantity: '2', estimatedPrice: '1.23456' }] })?.text).toMatch(/^Line 1: the price/);
    expect(requisitionFormProblem({ ...form, lines: [{ ...line, quantity: '2' }] })).toBeNull();
    expect(requisitionFormProblem({ ...form, requisitionNumber: '' }, 'ar')?.text).not.toBe('Give the requisition number.');
  });

  it('sends exact decimals and leaves out what is empty', () => {
    const form = { ...requisitionEditForm(detail), neededBy: '', purpose: ' ', suggestedSupplierId: '' };
    expect(requisitionRequest(form, 'k1')).toEqual({
      requisitionNumber: 'PR-7', requestDate: '2026-12-10', currency: 'USD', idempotencyKey: 'k1',
      lines: [{ itemId: 'i1', warehouseId: 'w1', quantity: '40', estimatedPrice: '2.5' }, { itemId: 'i1', quantity: '5.5' }],
    });
    expect(requisitionRequest(form, null)).not.toHaveProperty('idempotencyKey');
  });

  it('estimates only the lines with a price', () => {
    expect(requisitionEstimate(requisitionEditForm(detail).lines)).toBe(BigInt(1000000));
    expect(requisitionEstimate([{ itemId: '', warehouseId: '', quantity: '3', estimatedPrice: '0.3333' }])).toBe(BigInt(9999));
  });
});

describe('requisition actions', () => {
  const may = { create: true, approve: true, order: true };
  it('lets someone else decide a submitted one, never its requester', () => {
    expect(requisitionActions({ status: 'SUBMITTED', requested_by_id: 'u1' }, 'u2', may)).toMatchObject({ decide: true, ownToDecide: false, edit: false, cancel: true });
    expect(requisitionActions({ status: 'SUBMITTED', requested_by_id: 'u1' }, 'u1', may)).toMatchObject({ decide: false, ownToDecide: true });
    expect(requisitionActions({ status: 'SUBMITTED', requested_by_id: 'u1', edited_by_ids: ['u3', 'u2'] }, 'u2', may)).toMatchObject({ decide: false, ownToDecide: true });
    expect(requisitionActions({ status: 'DRAFT', requested_by_id: 'u1' }, 'u1', may)).toMatchObject({ edit: true, submit: true, decide: false, order: false });
    expect(requisitionActions({ status: 'APPROVED', requested_by_id: 'u1' }, 'u1', { ...may, order: false })).toMatchObject({ order: false, cancel: true });
    expect(requisitionActions({ status: 'ORDERED', requested_by_id: 'u1' }, 'u2', may)).toEqual({ edit: false, submit: false, cancel: false, decide: false, ownToDecide: false, order: false });
  });
});

describe('ordering a requisition', () => {
  it('offers the suggested supplier and the estimates, and needs a price on every line', () => {
    expect(suggestedPurchaseOrderNumber('PR-7')).toBe('PO-7');
    expect(suggestedPurchaseOrderNumber('Boxes')).toBe('PO-Boxes');
    const plan = orderPlan(detail, '2026-12-12');
    expect(plan).toEqual({ supplierId: 's1', orderNumber: 'PO-7', orderDate: '2026-12-12', currency: 'USD',
      lines: [{ line: 1, unitPrice: '2.5', taxAmount: '' }, { line: 2, unitPrice: '', taxAmount: '' }] });
    expect(orderPlanProblem(plan)?.text).toBe('Line 2 has no estimated price: give its price');
    const priced = { ...plan, lines: [plan.lines[0]!, { line: 2, unitPrice: '3', taxAmount: '1.5' }] };
    expect(orderPlanProblem(priced)).toBeNull();
    expect(orderPlanProblem({ ...priced, supplierId: '' })?.text).toBe('Choose the supplier.');
    // With a purchase order series the number starts empty and may stay so.
    expect(orderPlan(detail, '2026-12-12', true).orderNumber).toBe('');
    expect(orderPlanProblem({ ...priced, orderNumber: '' })?.text).toBe('Give the order number.');
    expect(orderPlanProblem({ ...priced, orderNumber: '' }, 'en', true)).toBeNull();
    expect(orderPlanTotal(detail, priced)).toBe(BigInt(1180000));
    expect(orderPlanRequest(priced, 'k')).toEqual({ supplierId: 's1', orderNumber: 'PO-7', orderDate: '2026-12-12', currency: 'USD', idempotencyKey: 'k',
      prices: [{ line: 1, unitPrice: '2.5', taxAmount: '0' }, { line: 2, unitPrice: '3', taxAmount: '1.5' }] });
  });

  it('sends a decision note only when there is one', async () => {
    const fetcher = vi.fn(async () => new Response(JSON.stringify({ status: 'REJECTED' }), { status: 200 }));
    await moveRequisition('t', 'e', 'r1', 'reject', ' too dear ', fetcher as unknown as typeof fetch);
    await moveRequisition('t', 'e', 'r1', 'submit', '', fetcher as unknown as typeof fetch);
    const calls = fetcher.mock.calls as unknown as Array<[string, { body?: unknown }]>;
    expect(calls[0]![0]).toBe('/api/v1/entities/e/purchase-requisitions/r1/reject');
    expect(JSON.parse(String(calls[0]![1].body))).toEqual({ note: 'too dear' });
    expect(JSON.parse(String(calls[1]![1].body))).toEqual({});
  });
});
