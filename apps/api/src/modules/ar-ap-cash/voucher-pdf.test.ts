import { describe, expect, it } from 'vitest';
import { voucherPdfHtml, type VoucherPdfData } from './voucher-pdf.js';

const data: VoucherPdfData = {
  kind: 'ar',
  number: 'RC-7', date: '2026-12-20', currency: 'USD', amount: '1500.0000', unapplied: '200.0000', method: 'CHEQUE', reference: 'TT <77>',
  cheque: { number: '100234', bank: 'Bank Audi', dueDate: '2027-01-15' }, account: { name: 'Main bank', bank: 'BLOM' }, returned: null,
  seller: { name: 'Cedar Trading SAL', taxId: '123-456', registrationNumber: 'CR 9' },
  party: { name: 'Acme', nameAr: 'أكمي', taxId: '998877' },
  allocations: [{ invoiceNumber: 'INV-1', amount: '1000.0000' }, { invoiceNumber: 'INV-2', amount: '300.0000' }],
};

describe('a receipt voucher as a PDF', () => {
  it('says what the printed voucher says, escaped', () => {
    const page = voucherPdfHtml(data, 'en');
    expect(page).toContain('<title>Receipt RC-7</title>');
    expect(page).toContain('Registration number: <bdi>CR 9</bdi>');
    expect(page).toContain('<bdi class="money" dir="ltr">1,500.00 USD</bdi>');
    expect(page).toContain('One thousand five hundred US dollars only');
    expect(page).toContain('<dd>Cheque</dd>');
    expect(page).toContain('<bdi>TT &lt;77&gt;</bdi>');
    expect(page).toContain('<bdi>No. 100234, Bank Audi, dated 2027-01-15</bdi>');
    expect(page).toContain('<bdi>Main bank (BLOM)</bdi>');
    expect(page).toContain('Invoice INV-1: <bdi class="money" dir="ltr">1,000.00 USD</bdi>');
    expect(page).toContain('Kept on account: <bdi class="money" dir="ltr">200.00 USD</bdi>');
    expect(page).toContain('<div>Received by</div><div>Signature</div>');
    expect(page).not.toContain('class="returned"');
  });

  it('is right to left in Arabic', () => {
    const page = voucherPdfHtml({ ...data, method: 'CASH', cheque: null, reference: null }, 'ar');
    expect(page).toContain('<html lang="ar" dir="rtl">');
    expect(page).toContain('<title>سند قبض RC-7</title>');
    expect(page).toContain('<bdi>أكمي</bdi>');
    expect(page).toContain('<dd>نقداً</dd>');
    expect(page).toContain('فقط ألف وخمسمئة دولار أمريكي لا غير');
    expect(page).not.toContain('الشيك');
  });

  it('says when its cheque bounced, and when nothing was applied', () => {
    const page = voucherPdfHtml({ ...data, returned: { date: '2027-01-20', reason: 'No funds' }, allocations: [], unapplied: '0' }, 'en');
    expect(page).toContain('<strong>Cheque bounced on <bdi>2027-01-20</bdi>: this receipt no longer stands</strong> · No funds');
    expect(page).toContain('Kept on account\n');
  });
});


describe('a payment voucher as a PDF', () => {
  const payment: VoucherPdfData = {
    ...data, kind: 'ap', number: 'PV-3', method: 'BANK_TRANSFER', cheque: null, unapplied: '0',
    party: { name: 'Olive Supply', nameAr: 'زيتون للتوريد', taxId: null }, allocations: [{ invoiceNumber: 'SUP-9', amount: '1500.0000' }],
  };

  it('says paid to, paid from and the payment words, in English or Arabic', () => {
    const page = voucherPdfHtml(payment, 'en');
    expect(page).toContain('<title>Payment voucher PV-3</title>');
    expect(page).toContain('<div class="label">Amount paid</div>');
    expect(page).toContain('<dt>Paid to</dt><dd><strong><bdi>Olive Supply</bdi></strong></dd>');
    expect(page).toContain('<dt>Paid from</dt>');
    expect(page).toContain('<dd>Bank transfer</dd>');
    expect(page).toContain('<div>Approved by</div><div>Received by</div>');
    const ar = voucherPdfHtml({ ...payment, returned: { date: '2027-01-20', reason: null } }, 'ar');
    expect(ar).toContain('<title>سند صرف PV-3</title>');
    expect(ar).toContain('<bdi>زيتون للتوريد</bdi>');
    expect(ar).toContain('<strong>أُلغي الشيك في <bdi>2027-01-20</bdi>: هذا السند لم يعد قائماً</strong>');
  });
});
