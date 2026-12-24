import { describe, expect, it } from 'vitest';
import {
  defaultValidUntil, newQuotationForm, quotationActions, quotationEditForm, quotationFormProblem, quotationRequest, suggestedOrderNumber, type QuotationDetail,
} from './quotations';

const filled = () => ({
  ...newQuotationForm('2026-12-10', 'USD'), partyId: 'c', orderNumber: ' Q-7 ', note: ' Within a week ',
  lines: [{ itemId: 'i', warehouseId: 'w', quantity: '2', unitPrice: '10', discountAmount: '1', taxAmount: '1.9' }],
});

describe('quotations', () => {
  it('is valid a month by default', () => {
    expect(defaultValidUntil('2026-12-10')).toBe('2027-01-09');
    expect(newQuotationForm('2026-12-10', 'USD').validUntil).toBe('2027-01-09');
    expect(defaultValidUntil('')).toBe('');
  });

  it('asks for a number, dates in order, then what an order needs', () => {
    expect(quotationFormProblem(filled())).toBeNull();
    expect(quotationFormProblem({ ...filled(), orderNumber: ' ' })).toMatch(/number/);
    expect(quotationFormProblem({ ...filled(), orderNumber: '' }, 'en', true)).toBeNull();
    expect(quotationFormProblem({ ...filled(), validUntil: '' })).toMatch(/valid/i);
    expect(quotationFormProblem({ ...filled(), validUntil: '2026-12-09' })).toMatch(/valid/i);
    expect(quotationFormProblem({ ...filled(), partyId: '' })).toBeTruthy();
    expect(quotationFormProblem({ ...filled(), validUntil: '2026-12-09' }, 'ar')).not.toMatch(/valid/i);
  });

  it('sends the quotation fields, exact amounts and the note only when given', () => {
    expect(quotationRequest(filled(), 'k')).toEqual({
      customerId: 'c', quotationNumber: 'Q-7', quotationDate: '2026-12-10', validUntil: '2027-01-09', currency: 'USD', idempotencyKey: 'k', note: 'Within a week',
      lines: [{ itemId: 'i', warehouseId: 'w', quantity: '2', unitPrice: '10', taxAmount: '1.9', discountAmount: '1' }],
    });
    const change = quotationRequest({ ...filled(), note: '' }, null);
    expect(change).not.toHaveProperty('idempotencyKey');
    expect(change).not.toHaveProperty('note');
  });

  it('fills the form back from a stored quotation', () => {
    const q = {
      id: 'q', quotation_number: 'Q-7', quotation_date: '2026-12-10', valid_until: '2026-12-31', currency: 'USD', note: null, party_id: 'c',
      lines: [{ line_number: 1, item_id: 'i', item_code: 'BOX', item_name: 'Box', warehouse_id: null, quantity: '2.000000', unit_price: '10.0000',
        discount_amount: '0.0000', tax_amount: '0.0000', line_total: '20.0000' }],
    } as unknown as QuotationDetail;
    expect(quotationEditForm(q)).toEqual({
      partyId: 'c', orderNumber: 'Q-7', orderDate: '2026-12-10', currency: 'USD', validUntil: '2026-12-31', note: '',
      lines: [{ itemId: 'i', warehouseId: '', quantity: '2', unitPrice: '10', discountAmount: '', taxAmount: '' }],
    });
  });

  it('offers only what the status allows; an expired one is not accepted', () => {
    expect(quotationActions({ status: 'DRAFT', expired: false })).toEqual({ edit: true, send: true, accept: true, decline: true, cancel: true });
    expect(quotationActions({ status: 'SENT', expired: true })).toEqual({ edit: true, send: false, accept: false, decline: true, cancel: true });
    expect(Object.values(quotationActions({ status: 'ACCEPTED', expired: false })).some(Boolean)).toBe(false);
  });

  it('suggests the order number from the quotation number', () => {
    expect(suggestedOrderNumber('Q-0012')).toBe('SO-0012');
    expect(suggestedOrderNumber('2026/14')).toBe('SO-2026/14');
  });
});
