import { describe, expect, it, vi } from 'vitest';
import { createOrder, getOrder, listOrders, newOrderForm, orderFormProblem, orderFormTotals, orderRequest, type OrderForm } from './orders';

const filled = (change: Partial<OrderForm> = {}): OrderForm => ({
  ...newOrderForm('2026-12-17', 'USD'),
  partyId: 'p1',
  orderNumber: ' SO-1 ',
  lines: [{ itemId: 'i1', warehouseId: '', quantity: '3', unitPrice: '10.005', discountAmount: '1.5', taxAmount: '2' }],
  ...change,
});

describe('order totals', () => {
  it('rounds each line as the API does, then takes off the discount', () => {
    const totals = orderFormTotals(filled());
    // 3 x 10.005 = 30.015; less 1.5 = 28.515; tax 2.
    expect(totals.subtotal).toBe(BigInt(285150));
    expect(totals.tax).toBe(BigInt(20000));
    expect(totals.total).toBe(BigInt(305150));
  });

  it('leaves an unreadable line out', () => {
    const totals = orderFormTotals(filled({ lines: [{ itemId: 'i1', warehouseId: '', quantity: 'x', unitPrice: '1', discountAmount: '', taxAmount: '' }] }));
    expect(totals.lines[0]).toBeNull();
    expect(totals.total).toBe(BigInt(0));
  });
});

describe('order form problems', () => {
  it('accepts a complete sales order', () => {
    expect(orderFormProblem(filled(), 'ar')).toBeNull();
  });

  it('asks for the party, number, item and a positive quantity', () => {
    expect(orderFormProblem(filled({ partyId: '' }), 'ar')).toBe('Choose the customer.');
    expect(orderFormProblem(filled({ orderNumber: '  ' }), 'ap')).toBe('Give the order number.');
    expect(orderFormProblem(filled({ lines: [{ ...filled().lines[0]!, itemId: '' }] }), 'ar')).toBe('Line 1: choose the item.');
    expect(orderFormProblem(filled({ lines: [{ ...filled().lines[0]!, quantity: '0' }] }), 'ar')).toMatch(/^Line 1: the quantity/);
  });

  it('refuses a discount above the line, and any discount on a purchase order', () => {
    expect(orderFormProblem(filled({ lines: [{ ...filled().lines[0]!, discountAmount: '31' }] }), 'ar')).toBe('Line 1: the discount is more than the line amount.');
    expect(orderFormProblem(filled(), 'ap')).toBe('Line 1: a purchase order takes the net price, not a discount.');
    expect(orderFormProblem(filled({ lines: [{ ...filled().lines[0]!, discountAmount: '' }] }), 'ap')).toBeNull();
  });

  it('speaks Arabic', () => {
    expect(orderFormProblem(filled({ orderNumber: '' }), 'ar', 'ar')).toBe('أدخل رقم الأمر.');
  });
});

describe('order request', () => {
  it('names the customer and keeps the discount on a sales order', () => {
    expect(orderRequest(filled(), 'ar', 'k1')).toEqual({
      customerId: 'p1', orderNumber: 'SO-1', orderDate: '2026-12-17', currency: 'USD', idempotencyKey: 'k1',
      lines: [{ itemId: 'i1', quantity: 3, unitPrice: 10.005, taxAmount: 2, discountAmount: 1.5 }],
    });
  });

  it('names the supplier, the warehouse and sends no discount on a purchase order', () => {
    const form = filled({ lines: [{ itemId: 'i1', warehouseId: 'w1', quantity: '2', unitPrice: '5', discountAmount: '', taxAmount: '' }] });
    expect(orderRequest(form, 'ap', 'k2')).toMatchObject({
      supplierId: 'p1', lines: [{ itemId: 'i1', warehouseId: 'w1', quantity: 2, unitPrice: 5, taxAmount: 0 }],
    });
    expect(orderRequest(form, 'ap', 'k2').lines[0]).not.toHaveProperty('discountAmount');
  });
});

describe('order API calls', () => {
  const json = (body: unknown, status = 200) => new globalThis.Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

  it('reads sales or purchase orders by kind', async () => {
    const fetcher = vi.fn(async () => json({ orders: [{ id: 'o1' }] }));
    expect(await listOrders('t', 'e1', 'ap', fetcher as unknown as typeof fetch)).toEqual([{ id: 'o1' }]);
    expect(fetcher).toHaveBeenCalledWith('/api/v1/entities/e1/purchase-orders', expect.objectContaining({ headers: { Authorization: 'Bearer t' } }));
    await getOrder('t', 'e1', 'ar', 'o1', fetcher as unknown as typeof fetch);
    expect(fetcher).toHaveBeenLastCalledWith('/api/v1/entities/e1/sales-orders/o1', expect.anything());
  });

  it('carries the refusal code of a failed save', async () => {
    const fetcher = vi.fn(async () => json({ error: 'Order SO-1 already exists', code: 'order_number_taken', details: { number: 'SO-1' } }, 409));
    await expect(createOrder('t', 'e1', 'ar', {}, fetcher as unknown as typeof fetch)).rejects.toMatchObject({ code: 'order_number_taken' });
  });
});
