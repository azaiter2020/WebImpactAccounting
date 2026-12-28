import { describe, expect, it } from 'vitest';
import { tradePdfHtml, type TradePdfData } from './order-pdf.js';

const order: TradePdfData = {
  kind: 'purchase', number: 'PO-12', date: '2026-12-20', currency: 'USD', validUntil: null, note: null,
  subtotal: '1000.0000', tax: '110.0000', total: '1110.0000', stamp: null,
  seller: { name: 'Cedar Trading SAL', taxId: '123-456', registrationNumber: null },
  party: { name: 'Olive <Supply>', nameAr: 'زيتون للتوريد', taxId: null, email: 'po@olive.test', phone: null },
  lines: [
    { number: 1, description: 'OIL-1 Olive oil 1L', place: 'W1 Main store', quantity: '100.0000', unitPrice: '10.0000', discount: '0', tax: '110.0000', total: '1110.0000' },
  ],
};

describe('orders and quotations as PDFs', () => {
  it('lays out a purchase order as the printed one, escaped', () => {
    const page = tradePdfHtml(order, 'en');
    expect(page).toContain('<title>Purchase order PO-12</title>');
    expect(page).toContain('<div class="label">Supplier</div><div class="buyer"><bdi>Olive &lt;Supply&gt;</bdi></div>');
    expect(page).toContain('<th>Deliver to</th>');
    expect(page).toContain('<td><bdi>W1 Main store</bdi></td>');
    expect(page).toContain('<td class="number">100</td><td class="number">10.00</td>');
    expect(page).not.toContain('>Discount<');
    expect(page).toContain('<bdi>1,110.00 USD</bdi>');
    expect(page).toContain('One thousand one hundred ten US dollars only');
    expect(page).toContain('Please quote the order number on your delivery note and invoice');
    expect(page).not.toContain('watermark"');
  });

  it('confirms a sales order in Arabic, with discounts and a stamp once it no longer stands', () => {
    const page = tradePdfHtml({ ...order, kind: 'sales', stamp: 'cancelled', lines: [{ ...order.lines[0]!, discount: '50.0000' }] }, 'ar');
    expect(page).toContain('<html lang="ar" dir="rtl">');
    expect(page).toContain('<title>تأكيد طلبية PO-12</title>');
    expect(page).toContain('<div class="label">العميل</div><div class="buyer"><bdi>زيتون للتوريد</bdi></div>');
    expect(page).toContain('<th>من</th>');
    expect(page).toContain('<th class="number">الخصم</th>');
    expect(page).toContain('<div class="watermark" aria-hidden="true">ملغى</div>');
  });

  it('offers a quotation with its validity and note, and stamps it expired', () => {
    const page = tradePdfHtml({ ...order, kind: 'quotation', validUntil: '2027-01-19', note: 'Prices <firm> for 30 days', stamp: 'expired',
      lines: [{ ...order.lines[0]!, place: null }] }, 'en');
    expect(page).toContain('<title>Quotation PO-12</title>');
    expect(page).toContain('<div class="label">Prepared for</div>');
    expect(page).toContain('<dt>Valid until</dt><dd><bdi>2027-01-19</bdi></dd>');
    expect(page).toContain('<span class="label">Note</span> <bdi>Prices &lt;firm&gt; for 30 days</bdi>');
    expect(page).toContain('To accept this offer, reply quoting its number and we will confirm your order.');
    expect(page).toContain('<div class="watermark" aria-hidden="true">Expired</div>');
    expect(page).not.toContain('<th>Deliver to</th>');
  });
});
