import { describe, expect, it } from 'vitest';
import type { Party } from './ar-ap';
import {
  invoiceScheduleForm, invoiceTemplateRequest, newInvoiceScheduleForm, newTemplateForm, recurringInvoiceProblem, templateInvoiceForm,
  type RecurringInvoice,
} from './recurring-invoices';

const parties: Party[] = [{ id: 'c1', code: 'C1', name: 'Cedar Clinic', currency: 'USD', account_id: 'ar', is_active: true }];

const saved: RecurringInvoice = {
  id: 't1', kind: 'ar', code: 'SUPPORT', name: 'Monthly support', party: { id: 'c1', code: 'C1', name: 'Cedar Clinic' },
  frequency: 'MONTHLY', dayOfMonth: 31, dueDays: 30, startDate: '2026-12-01', endDate: null, nextDate: '2027-01-31',
  status: 'ACTIVE', lastError: null, owner: { id: 'u', name: 'U' }, version: 3,
  template: {
    currency: 'USD', arAccountId: 'ar', taxAccountId: 'vat',
    lines: [{ description: 'Support', quantity: '2.000000', unitPrice: '150.0000', taxAmount: '33.0000', accountId: 'rev' },
      { quantity: '1.000000', unitPrice: '10.5000', taxAmount: '0.0000', accountId: 'rev' }],
  },
  currency: 'USD', total: '343.5000', upcoming: [], nextNumber: 'SUPPORT-2027-01-31', updatedAt: '',
};

describe('recurring invoice form', () => {
  it('shows a template as the invoice form, dated its next date', () => {
    const form = templateInvoiceForm(saved);
    expect(form).toMatchObject({ partyId: 'c1', invoiceDate: '2027-01-31', dueDate: '2027-03-02', currency: 'USD', taxAccountId: 'vat' });
    expect(form.lines.map((l) => [l.description, l.quantity, l.unitPrice, l.taxAmount])).toEqual([['Support', '2', '150', '33'], ['', '1', '10.5', '']]);
    expect(invoiceScheduleForm(saved)).toMatchObject({ code: 'SUPPORT', dueDays: '30', dayOfMonth: '31', endDate: '' });
  });

  it('saves the lines, currency and accounts, with the customer’s receivable account', () => {
    expect(invoiceTemplateRequest('ar', templateInvoiceForm(saved), parties, 'USD')).toEqual({
      currency: 'USD', arAccountId: 'ar', taxAccountId: 'vat',
      lines: [
        { description: 'Support', quantity: '2', unitPrice: '150', taxAmount: '33', accountId: 'rev' },
        { quantity: '1', unitPrice: '10.5', taxAmount: '0', accountId: 'rev' },
      ],
    });
  });

  it('keeps a line\'s project from the template to the form and back', () => {
    const tagged: RecurringInvoice = { ...saved, template: { ...saved.template, lines: [{ ...saved.template.lines[0]!, projectId: 'p1' }, saved.template.lines[1]!] } };
    const form = templateInvoiceForm(tagged);
    expect(form.lines.map((l) => l.projectId ?? null)).toEqual(['p1', null]);
    const lines = invoiceTemplateRequest('ar', form, parties, 'USD').lines;
    expect(lines[0]).toMatchObject({ projectId: 'p1' });
    expect(lines[1]).not.toHaveProperty('projectId');
  });

  it('keeps a line\'s item from the template to the form and back', () => {
    const named: RecurringInvoice = { ...saved, template: { ...saved.template, lines: [{ ...saved.template.lines[0]!, itemId: 'i1' }, saved.template.lines[1]!] } };
    const form = templateInvoiceForm(named);
    expect(form.lines.map((l) => l.itemId ?? null)).toEqual(['i1', null]);
    const lines = invoiceTemplateRequest('ar', form, parties, 'USD').lines;
    expect(lines[0]).toMatchObject({ itemId: 'i1' });
    expect(lines[1]).not.toHaveProperty('itemId');
  });

  it('says what stops it being saved', () => {
    const schedule = { ...newInvoiceScheduleForm('2026-12-20'), code: 'RENT', name: 'Rent' };
    const form = { ...newTemplateForm('2026-12-20', 'USD'), partyId: 'c1', lines: [{ description: '', quantity: '1', unitPrice: '100', taxAmount: '', accountId: 'rev', goodsReceiptId: '' }] };
    expect(recurringInvoiceProblem('ar', schedule, form, parties, 'USD', true)).toBeNull();
    expect(recurringInvoiceProblem('ar', { ...schedule, name: ' ' }, form, parties, 'USD', true)?.text).toBe('Give the recurring invoice a name.');
    expect(recurringInvoiceProblem('ar', { ...schedule, dueDays: '-1' }, form, parties, 'USD', true)?.text).toBe('Days until due is a whole number from 0 to 3650.');
    expect(recurringInvoiceProblem('ar', { ...schedule, code: 'a b' }, form, parties, 'USD', true)?.text).toMatch(/code/);
    expect(recurringInvoiceProblem('ar', schedule, { ...form, partyId: '' }, parties, 'USD', true)?.text).toMatch(/customer/i);
    // A foreign currency needs no rate here: whoever posts each invoice gives it.
    expect(recurringInvoiceProblem('ar', schedule, { ...form, currency: 'EUR' }, parties, 'USD', true)).toBeNull();
    expect(recurringInvoiceProblem('ar', schedule, { ...form, currency: 'EUR' }, parties, 'USD', true, 'ar')).toBeNull();
    expect(recurringInvoiceProblem('ar', { ...schedule, name: '' }, form, parties, 'USD', true, 'ar')?.text).toBe('أعطِ الفاتورة المتكررة اسماً.');
  });

  it('saves a supplier template with the supplier’s payable account', () => {
    const suppliers: Party[] = [{ id: 's1', code: 'S1', name: 'Landlord', currency: 'USD', account_id: 'ap', is_active: true }];
    const form = { ...newTemplateForm('2026-12-01', 'USD'), partyId: 's1', lines: [{ description: 'Rent', quantity: '1', unitPrice: '1200', taxAmount: '', accountId: 'rent', goodsReceiptId: '' }] };
    const schedule = { ...newInvoiceScheduleForm('2026-12-01'), code: 'RENT', name: 'Rent' };
    expect(recurringInvoiceProblem('ap', schedule, form, suppliers, 'USD', true)).toBeNull();
    expect(recurringInvoiceProblem('ap', schedule, { ...form, partyId: '' }, suppliers, 'USD', true)?.text).toMatch(/supplier/i);
    expect(invoiceTemplateRequest('ap', form, suppliers, 'USD')).toEqual({
      currency: 'USD', apAccountId: 'ap', lines: [{ description: 'Rent', quantity: '1', unitPrice: '1200', taxAmount: '0', accountId: 'rent' }],
    });
  });
});
