import { describe, expect, it } from 'vitest';
import { emptyInvoiceLine, newInvoiceForm, type InvoiceForm, type InvoiceLineForm } from './ar-ap';
import { lineTaxCodes, taxAtRate, withLineTax, type LineTaxCode } from './invoice-tax';

const code = (id: string, rate: number, over: Partial<LineTaxCode> = {}): LineTaxCode => ({
  id, code: id, nameEn: id, nameAr: null, rate, type: 'VAT', effectiveFrom: '2026-01-01', effectiveTo: null, isActive: true, ...over,
});
const CODES = [code('v11', 11), code('v0', 0)];
const form = (...lines: Partial<InvoiceLineForm>[]): InvoiceForm => ({ ...newInvoiceForm('2026-06-01', 'USD'), lines: lines.map((l) => ({ ...emptyInvoiceLine(), ...l })) });
const change = (before: InvoiceForm, index: number, to: Partial<InvoiceLineForm>) =>
  withLineTax(before, { ...before, lines: before.lines.map((l, i) => (i === index ? { ...l, ...to } : l)) }, CODES, 2);

describe('the tax code of an invoice line', () => {
  it('offers the codes in effect on the date that an invoice adds, and the one the line has', () => {
    const codes = [...CODES, code('old', 10, { effectiveTo: '2026-05-31' }), code('next', 12, { effectiveFrom: '2026-07-01' }),
      code('off', 5, { isActive: false }), code('wht', 7.5, { type: 'WHT' })];
    expect(lineTaxCodes(codes, '2026-06-01', undefined).map((c) => c.id)).toEqual(['v11', 'v0']);
    expect(lineTaxCodes(codes, '2026-06-01', 'old').map((c) => c.id)).toEqual(['v11', 'v0', 'old']);
  });

  it('works out the tax after the discount, rounded half-up to the currency', () => {
    const f = form({ quantity: '3', unitPrice: '10.05', discount: '0.15' });
    expect(taxAtRate(f, f.lines[0]!, 11, 2)).toBe('3.3');
    expect(taxAtRate(f, { ...f.lines[0]!, quantity: '1', unitPrice: '0.5', discount: '' }, 11, 2)).toBe('0.06');
    expect(taxAtRate(f, { ...f.lines[0]!, quantity: '1', unitPrice: '150', discount: '' }, 11, 0)).toBe('17');
    expect(taxAtRate(f, f.lines[0]!, 0, 2)).toBe('');
    expect(taxAtRate(f, { ...f.lines[0]!, unitPrice: 'x' }, 11, 2)).toBeNull();
  });

  it('follows the code and the amount, but leaves a typed tax alone', () => {
    const coded = change(form({ unitPrice: '100' }), 0, { taxCodeId: 'v11' });
    expect(coded.lines[0]!.taxAmount).toBe('11');
    expect(change(coded, 0, { quantity: '2' }).lines[0]!.taxAmount).toBe('22');
    const typed = change(coded, 0, { taxAmount: '10.99' });
    expect(typed.lines[0]!.taxAmount).toBe('10.99');
    expect(change(typed, 0, { description: 'Paper' }).lines[0]!.taxAmount).toBe('10.99');
    expect(change(coded, 0, { taxCodeId: 'v0' }).lines[0]!.taxAmount).toBe('');
    expect(change(coded, 0, { taxCodeId: '' }).lines[0]!.taxAmount).toBe('');
  });

  it('leaves lines without a code, and the other lines, as they are', () => {
    const f = form({ unitPrice: '100', taxAmount: '7' }, { unitPrice: '50', taxCodeId: 'v11', taxAmount: '5.49' });
    expect(change(f, 0, { quantity: '2' }).lines.map((l) => l.taxAmount)).toEqual(['7', '5.49']);
    expect(withLineTax(f, { ...f, lines: [f.lines[1]!] }, CODES, 2).lines[0]!.taxAmount).toBe('5.49');
    expect(withLineTax(f, { ...f, dueDate: '2026-07-02' }, CODES, 2).lines).toBe(f.lines);
  });
});
