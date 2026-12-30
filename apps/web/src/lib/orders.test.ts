import { describe, expect, it, vi } from 'vitest';
import { createOrder, downloadOrderPdf, endAction, endOrder, getOrder, invoiceFromOrder, leftToInvoice, listOpenLines, orderEditForm, setDeliveryDate, updateOrder, listOrders, newOrderForm, orderFormProblem, orderFormTotals, orderRequest, type OrderDetail, type OrderForm } from './orders';
import { invoiceRequest } from './ar-ap';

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
    expect(orderFormProblem(filled({ partyId: '' }), 'ar')?.text).toBe('Choose the customer.');
    expect(orderFormProblem(filled({ orderNumber: '  ' }), 'ap')?.text).toBe('Give the order number.');
    // A new order a series numbers may leave it empty.
    expect(orderFormProblem(filled({ orderNumber: '' }), 'ar', 'en', true)).toBeNull();
    expect(orderFormProblem(filled({ lines: [{ ...filled().lines[0]!, itemId: '' }] }), 'ar')?.text).toBe('Line 1: choose the item.');
    expect(orderFormProblem(filled({ lines: [{ ...filled().lines[0]!, quantity: '0' }] }), 'ar')?.text).toMatch(/^Line 1: the quantity/);
  });

  it('refuses a discount above the line, and any discount on a purchase order', () => {
    expect(orderFormProblem(filled({ lines: [{ ...filled().lines[0]!, discountAmount: '31' }] }), 'ar')?.text).toBe('Line 1: the discount is more than the line amount.');
    expect(orderFormProblem(filled(), 'ap')?.text).toBe('Line 1: a purchase order takes the net price, not a discount.');
    expect(orderFormProblem(filled({ lines: [{ ...filled().lines[0]!, discountAmount: '' }] }), 'ap')).toBeNull();
  });

  it('speaks Arabic', () => {
    expect(orderFormProblem(filled({ orderNumber: '' }), 'ar', 'ar')?.text).toBe('أدخل رقم الأمر.');
  });
});

describe('order request', () => {
  it('names the customer and keeps the discount on a sales order', () => {
    expect(orderRequest(filled(), 'ar', 'k1')).toEqual({
      customerId: 'p1', orderNumber: 'SO-1', orderDate: '2026-12-17', deliveryDate: null, currency: 'USD', idempotencyKey: 'k1',
      lines: [{ itemId: 'i1', quantity: '3', unitPrice: '10.005', taxAmount: '2', discountAmount: '1.5' }],
    });
  });

  it('names the supplier, the warehouse and sends no discount on a purchase order', () => {
    const form = filled({ lines: [{ itemId: 'i1', warehouseId: 'w1', quantity: '2', unitPrice: '5', discountAmount: '', taxAmount: '' }] });
    expect(orderRequest(form, 'ap', 'k2')).toMatchObject({
      supplierId: 'p1', lines: [{ itemId: 'i1', warehouseId: 'w1', quantity: '2', unitPrice: '5', taxAmount: '0' }],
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

describe('stopping an order', () => {
  const order = (status: string, received: string[]): OrderDetail => ({
    id: 'o1', order_number: 'PO-1', order_date: '2026-12-01', currency: 'USD', subtotal: '0', tax_amount: '0', total_amount: '0', status,
    party_id: 'p', party_name: 'P',
    lines: received.map((r, i) => ({ line_number: i + 1, item_id: 'i', item_code: 'I', item_name: 'I', warehouse_id: null, quantity: '2', unit_price: '1',
      discount_amount: '0', tax_amount: '0', line_total: '2', received_quantity: r })),
  });

  it('cancels an order with nothing received and closes a purchase order partly received', () => {
    expect(endAction(order('DRAFT', ['0.000000']), 'ap')).toBe('cancel');
    expect(endAction(order('DRAFT', ['0.000000', '1.000000']), 'ap')).toBe('close');
    expect(endAction(order('DRAFT', []), 'ar')).toBe('cancel');
    expect(endAction(order('CLOSED', ['1']), 'ap')).toBeNull();
    const delivered = order('DRAFT', ['0']);
    delivered.lines[0]!.delivered_quantity = '1.000000';
    expect(endAction(delivered, 'ar')).toBe('close');
  });

  it('posts to the order\'s cancel or close address', async () => {
    const fetcher = vi.fn(async () => new globalThis.Response(JSON.stringify({ status: 'CLOSED' }), { status: 200 }));
    expect(await endOrder('t', 'e1', 'ap', 'o1', 'close', fetcher as unknown as typeof fetch)).toEqual({ status: 'CLOSED' });
    expect(fetcher).toHaveBeenCalledWith('/api/v1/entities/e1/purchase-orders/o1/close', expect.objectContaining({ method: 'POST' }));
  });
});

describe('changing an order', () => {
  it('fills the form from the order, as typed text', () => {
    const form = orderEditForm({
      id: 'o1', order_number: 'SO-9', order_date: '2026-12-05', currency: 'USD', subtotal: '0', tax_amount: '0', total_amount: '0', status: 'DRAFT',
      party_id: 'c1', party_name: 'C',
      lines: [{ line_number: 1, item_id: 'i1', item_code: 'I', item_name: 'I', warehouse_id: null, quantity: '2.500000', unit_price: '10.0000',
        discount_amount: '0.0000', tax_amount: '1.2500', line_total: '0' }],
    });
    expect(form).toEqual({ partyId: 'c1', orderNumber: 'SO-9', orderDate: '2026-12-05', deliveryDate: '', currency: 'USD',
      lines: [{ itemId: 'i1', warehouseId: '', quantity: '2.5', unitPrice: '10', discountAmount: '', taxAmount: '1.25' }] });
    expect(orderRequest(form, 'ar', null)).not.toHaveProperty('idempotencyKey');
  });

  it('puts the change to the order', async () => {
    const fetcher = vi.fn(async () => new globalThis.Response(JSON.stringify({ id: 'o1', order_number: 'SO-9' }), { status: 200 }));
    await updateOrder('t', 'e1', 'ar', 'o1', { orderNumber: 'SO-9' }, fetcher as unknown as typeof fetch);
    expect(fetcher).toHaveBeenCalledWith('/api/v1/entities/e1/sales-orders/o1', expect.objectContaining({ method: 'PUT' }));
  });
});

describe('invoicing a sales order', () => {
  const order = (lines: Array<Partial<OrderDetail['lines'][number]>>): OrderDetail => ({
    id: 'o1', order_number: 'SO-1', order_date: '2026-12-01', currency: 'USD', subtotal: '0', tax_amount: '0', total_amount: '0', status: 'DRAFT',
    party_id: 'c1', party_name: 'C',
    lines: lines.map((l, i) => ({ line_number: i + 1, item_id: 'i', item_code: 'BOX', item_name: 'Box', warehouse_id: null, quantity: '5.000000', unit_price: '10.0000',
      discount_amount: '0.0000', tax_amount: '0.0000', line_total: '50.0000', invoiced_quantity: '0.000000', sales_account_id: 'rev', id: `l${i + 1}`, ...l })),
  });

  it('bills what is left of each line at its price, with its share of the discount and tax', () => {
    // 5 at 10 less 5 discount = 45 net, tax 2; 3 of 5 already invoiced.
    const { form, inexact } = invoiceFromOrder(order([
      { discount_amount: '5.0000', tax_amount: '2.0000', line_total: '47.0000', invoiced_quantity: '3.000000' },
      { invoiced_quantity: '5.000000' },
    ]), '2026-12-18');
    expect(inexact).toBe(false);
    expect(form).toMatchObject({ partyId: 'c1', currency: 'USD', invoiceDate: '2026-12-18' });
    expect(form.lines).toEqual([
      { description: 'BOX Box', quantity: '2', unitPrice: '10', discount: '2', taxAmount: '0.8', accountId: 'rev', goodsReceiptId: '', salesOrderLineId: 'l1' },
    ]);
    expect(invoiceRequest({ ...form, invoiceNumber: 'I-1' }, 'ar', [{ id: 'c1', code: 'C', name: 'C', currency: 'USD', account_id: 'ar', is_active: true }], 'USD', 'k').lines[0])
      .toMatchObject({ quantity: '2', unitPrice: '10', discountAmount: '2', salesOrderLineId: 'l1' });
  });

  it('bills a whole line exactly, and says when a part share had to be rounded', () => {
    // 3 at 10 less 1 = 29: the whole line divides to nothing.
    const whole = invoiceFromOrder(order([{ quantity: '3.000000', discount_amount: '1.0000', line_total: '29.0000' }]), '2026-12-18');
    expect(whole.inexact).toBe(false);
    expect(whole.form.lines[0]).toMatchObject({ quantity: '3', unitPrice: '10', discount: '1' });
    const part = invoiceFromOrder(order([{ quantity: '3.000000', discount_amount: '1.0000', line_total: '29.0000', invoiced_quantity: '1.000000' }]), '2026-12-18');
    expect(part.inexact).toBe(true);
    expect(part.form.lines[0]).toMatchObject({ quantity: '2', discount: '0.6667' });
  });

  it('knows what is left to invoice', () => {
    expect(leftToInvoice(order([{ invoiced_quantity: '1.5' }]).lines[0]!)).toBe(BigInt(3_500_000));
    expect(leftToInvoice(order([{ invoiced_quantity: '9' }]).lines[0]!)).toBe(BigInt(0));
  });
});

describe('delivery dates and the order book', () => {
  const form: OrderForm = { partyId: 'c', orderNumber: 'SO-1', orderDate: '2026-12-10', deliveryDate: '', currency: 'USD',
    lines: [{ itemId: 'i', warehouseId: '', quantity: '1', unitPrice: '5', discountAmount: '', taxAmount: '' }] };

  it('sends the delivery date an order form has, null when left empty, none from forms without one', () => {
    expect(orderRequest(form, 'ar', 'k').deliveryDate).toBeNull();
    expect(orderRequest({ ...form, deliveryDate: '2026-12-20' }, 'ar', 'k').deliveryDate).toBe('2026-12-20');
    const { deliveryDate: _, ...quotationLike } = form;
    expect('deliveryDate' in orderRequest(quotationLike, 'ar', 'k')).toBe(false);
  });

  it('refuses a delivery date before the order date', () => {
    expect(orderFormProblem({ ...form, deliveryDate: '2026-12-09' }, 'ar')?.text).toBe('The delivery date 2026-12-09 is before the order date 2026-12-10.');
    expect(orderFormProblem({ ...form, deliveryDate: '2026-12-10' }, 'ar')).toBeNull();
  });

  it('changes the date on an order and reads the open lines on a day', async () => {
    const fetcher = vi.fn(async () => new Response(JSON.stringify({ id: 'o', delivery_date: null }), { status: 200 }));
    await setDeliveryDate('t', 'e', 'ap', 'o', null, fetcher as unknown as typeof fetch);
    const [url, init] = fetcher.mock.calls[0] as unknown as [string, { method: string; body: string }];
    expect([url, init.method, JSON.parse(init.body)]).toEqual(['/api/v1/entities/e/purchase-orders/o/delivery-date', 'POST', { deliveryDate: null }]);
    const book = vi.fn(async () => new Response(JSON.stringify({ asOf: '2026-12-10', lines: [], truncated: false }), { status: 200 }));
    expect((await listOpenLines('t', 'e', 'ar', '2026-12-10', book as unknown as typeof fetch)).lines).toEqual([]);
    expect((book.mock.calls[0] as unknown as [string])[0]).toBe('/api/v1/entities/e/sales-orders/open-lines?asOf=2026-12-10');
  });
});

describe('order PDFs', () => {
  it('fetches the PDF the API prints for a purchase or sales order, and says why it could not', async () => {
    const fetcher = vi.fn(async () => new Response('%PDF-1.4', { status: 200 }));
    expect(await (await downloadOrderPdf('tok', 'e 1', 'ap', 'o/1', 'ar', fetcher as unknown as typeof fetch)).text()).toBe('%PDF-1.4');
    await downloadOrderPdf('tok', 'e', 'ar', 'o', 'en', fetcher as unknown as typeof fetch);
    expect(fetcher.mock.calls.map((c) => (c as unknown as [string])[0])).toEqual([
      '/api/v1/entities/e%201/purchase-orders/o%2F1/pdf?language=ar', '/api/v1/entities/e/sales-orders/o/pdf?language=en',
    ]);
    const refused = vi.fn(async () => new Response(JSON.stringify({ error: 'no browser', code: 'pdf_unavailable' }), { status: 503 }));
    await expect(downloadOrderPdf('tok', 'e', 'ap', 'o', 'en', refused as unknown as typeof fetch)).rejects.toMatchObject({ code: 'pdf_unavailable' });
  });
});
