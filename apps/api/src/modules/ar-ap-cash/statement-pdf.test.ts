import { describe, expect, it } from 'vitest';
import { statementPdfHtml, type Statement } from './statement-pdf.js';

const statement = {
  party: { id: 'p', code: 'C1', name: 'Acme <Ltd>', nameAr: 'أكمي', taxId: '998877', email: 'ap@acme.test', phone: null },
  currency: 'USD', from: '2026-12-01', to: '2026-12-31', openingBalance: '1000.0000',
  entries: [
    { type: 'INVOICE' as const, id: 'i', number: 'INV-1', date: '2026-12-03', dueDate: '2027-01-02', invoiced: '500.0000', paid: '0.0000', balance: '1500.0000' },
    { type: 'RECEIPT' as const, id: 'r', number: 'RC-1', date: '2026-12-10', reference: 'TT 77', invoiced: '0.0000', paid: '1700.0000', balance: '-200.0000' },
  ],
  totals: { invoiced: '500.0000', paid: '1700.0000', credited: '0.0000', refunded: '0.0000', bounced: '0.0000' },
  closingBalance: '-200.0000',
  ageing: { current: '500.0000', days1to30: '0.0000', days31to60: '0.0000', days61to90: '0.0000', over90: '0.0000', unapplied: '700.0000', total: '-200.0000' },
} as unknown as Statement;
const seller = { name: 'Cedar Trading SAL', taxId: '123-456', registrationNumber: null };

describe('a statement of account as a PDF', () => {
  it('says what the printed statement says, escaped', () => {
    const page = statementPdfHtml(statement, seller, 'en');
    expect(page).toContain('<title>Statement of account Acme &lt;Ltd&gt; 2026-12-31</title>');
    expect(page).toContain('<bdi>Acme &lt;Ltd&gt;</bdi>');
    expect(page).toContain('<dt>In credit</dt><dd><bdi dir="ltr">-200.00 USD</bdi></dd>');
    expect(page).toContain('<td colspan="4">Balance brought forward</td><td class="number"><bdi dir="ltr">1,000.00</bdi></td>');
    expect(page).toContain('<td>Invoice INV-1</td>');
    expect(page).toContain('<td class="muted">Due 2027-01-02</td>');
    expect(page).toContain('<td>Receipt RC-1</td>');
    expect(page).toContain('<td class="muted"><bdi>TT 77</bdi></td>');
    // Totals added and taken off, then the closing balance.
    expect(page).toMatch(/Closing balance<\/td>\s*<td class="number"><bdi dir="ltr">500.00<\/bdi><\/td><td class="number"><bdi dir="ltr">1,700.00<\/bdi><\/td><td class="number"><bdi dir="ltr">-200.00<\/bdi>/);
    expect(page).toContain('What is owed, by age, on <bdi>2026-12-31</bdi>');
    expect(page).toContain('<th class="number">Paid, not yet applied</th>');
    expect(page).toContain('<td class="number"><bdi dir="ltr">-700.00</bdi></td>');
  });

  it('is right to left in Arabic, and says when there is nothing in the period', () => {
    const page = statementPdfHtml({ ...statement, entries: [], closingBalance: '1000.0000', ageing: { ...statement.ageing, unapplied: '0', total: '1000' } }, seller, 'ar');
    expect(page).toContain('<html lang="ar" dir="rtl">');
    expect(page).toContain('<bdi>أكمي</bdi>');
    expect(page).toContain('لا فواتير ولا مقبوضات في هذه الفترة.');
    expect(page).toContain('<dt>الرصيد المستحق</dt>');
    expect(page).not.toContain('مدفوع غير مخصص');
  });

  it('names the supplier side in its own words', () => {
    const page = statementPdfHtml({ ...statement, entries: [{ ...statement.entries[1]!, type: 'PAYMENT' }] } as Statement, seller, 'en', 'supplier');
    expect(page).toContain('<div class="label">Supplier</div>');
    expect(page).toContain('<dt>Supplier code</dt>');
    expect(page).toContain('<td>Payment RC-1</td>');
    expect(page).toContain('<dt>Paid in advance</dt>');
    const ar = statementPdfHtml(statement, seller, 'ar', 'supplier');
    expect(ar).toContain('<td>سند صرف RC-1</td>');
    expect(ar).toContain('<dt>مدفوع مقدمًا</dt>');
  });
});
