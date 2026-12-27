import { describe, expect, it } from 'vitest';
import { invoicePdfHtml, type InvoicePdfData } from './invoice-pdf.js';

const data: InvoicePdfData = {
  number: 'INV-7', date: '2026-12-01', dueDate: '2026-12-31', currency: 'USD', status: 'POSTED',
  subtotal: '1250.0000', tax: '137.5000', total: '1387.5000', paid: '387.5000', baseCurrency: 'LBP', exchangeRate: '89500.00000000', totalFunc: '124181250.0000',
  seller: { name: 'Cedar <Trading> SAL', taxId: '123-456', registrationNumber: null },
  customer: { name: 'Acme', nameAr: 'أكمي', taxId: null, email: 'ap@acme.test', phone: null },
  lines: [
    { number: 1, item: null, description: 'Consulting <b>days</b>', quantity: '2.5000', unitPrice: '500.0000', discount: '0.0000', tax: '137.5000', total: '1387.5000' },
  ],
};

describe('an invoice as a PDF', () => {
  it('says what the printed invoice says, escaped', () => {
    const page = invoicePdfHtml(data, 'en');
    expect(page).toMatch(/^<!doctype html>\n<html lang="en" dir="ltr">/);
    expect(page).toContain('<title>Tax invoice INV-7</title>');
    expect(page).toContain('Cedar &lt;Trading&gt; SAL');
    expect(page).toContain('Consulting &lt;b&gt;days&lt;/b&gt;');
    expect(page).not.toContain('<b>days');
    expect(page).toContain('Tax number: <bdi>123-456</bdi>');
    expect(page).not.toContain('Registration number');
    // 2.5 x 500 = 1,250.00 net, then tax, total, paid and the balance.
    for (const text of ['<td class="number">2.5</td>', '<td class="number">1,250.00</td>', '1,387.50 USD', '<dd>387.50</dd>', '1,000.00 USD']) expect(page).toContain(text);
    expect(page).toContain('One thousand three hundred eighty-seven US dollars and fifty cents only');
    expect(page).toContain('Total in <bdi>LBP</bdi>: <bdi>124,181,250.00</bdi> at a rate of <bdi>89500</bdi>');
    // No item and no discount on any line: no such columns.
    expect(page).not.toContain('>Item<');
    expect(page).not.toContain('>Discount<');
    expect(page).not.toContain('watermark"');
  });

  it('is right to left in Arabic, with the customer’s Arabic name', () => {
    const page = invoicePdfHtml(data, 'ar');
    expect(page).toContain('<html lang="ar" dir="rtl">');
    expect(page).toContain('<title>فاتورة ضريبية INV-7</title>');
    expect(page).toContain('<bdi>أكمي</bdi>');
    expect(page).toContain('الرصيد المستحق');
    expect(page).toContain('فقط ألف وثلاثمئة وسبعة وثمانون دولاراً أمريكياً وخمسون سنتاً لا غير');
  });

  it('marks a draft, and leaves off what does not apply', () => {
    const page = invoicePdfHtml({ ...data, status: 'DRAFT', tax: '0', paid: '0', currency: 'LBP', exchangeRate: null, totalFunc: null }, 'en');
    expect(page).toContain('<title>Invoice INV-7</title>');
    expect(page).toContain('<div class="watermark" aria-hidden="true">Draft</div>');
    expect(page).toContain('This is a draft. It is not an invoice until it is posted.');
    expect(page).not.toContain('Balance due');
    expect(page).not.toContain('Total in');
  });
});
