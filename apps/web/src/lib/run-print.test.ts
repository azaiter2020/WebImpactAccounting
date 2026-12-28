import { describe, expect, it } from 'vitest';
import { amountInWords } from './amount-words';
import type { PaymentRunDetail } from './payment-runs';
import { runDocument, runPrintHref } from './run-print';

const acme = { id: 's1', code: 'S001', name: 'Acme' };
const beta = { id: 's2', code: 'S002', name: 'Beta' };
const line = (supplier: typeof acme, invoiceNumber: string, amount: string, payment: { id: string; number: string } | null = null) => ({
  invoiceId: invoiceNumber, invoiceNumber, invoiceDate: '2026-11-01', dueDate: '2026-12-01', supplier, amount, open: amount, invoiceStatus: 'POSTED', payment,
});
const base: PaymentRunDetail = {
  id: 'r1', runNumber: 'PR-7', paymentDate: '2026-12-20', dueBy: '2026-12-31',
  cashAccount: { id: 'c', code: '1020', name: 'Bank Audi' }, currency: 'USD', paymentMethod: 'BANK_TRANSFER', note: ' December run ', status: 'RELEASED',
  total: '350.0000', invoiceCount: 3, supplierCount: 2,
  preparedBy: { id: 'u1', name: 'Rana Haddad' }, updatedBy: { id: 'u1', name: 'Rana Haddad' }, releasedBy: { id: 'u2', name: 'Sami Khoury' }, cancelledBy: null,
  createdAt: '2026-12-18T08:00:00Z', releasedAt: '2026-12-20T09:00:00Z', cancelledAt: null, exchangeRate: null, version: 3,
  lines: [line(acme, 'BILL-1', '100.0000', { id: 'p1', number: 'PR-7-1' }), line(beta, 'BILL-2', '50.0000', { id: 'p2', number: 'PR-7-2' }), line(acme, 'BILL-3', '200.0000', { id: 'p1', number: 'PR-7-1' })],
  payees: [
    { supplier: acme, amount: '300.0000', invoiceCount: 2, bankChangedAt: null, bankChangedBy: null, bankChangedRecently: false, payment: { id: 'p1', number: 'PR-7-1' },
      bank: { bankName: 'BLOM', accountName: ' Acme SAL ', accountNumber: null, iban: 'LB62099900000001001901229114', swiftBic: 'BLOMLBBX' } },
    { supplier: beta, amount: '50.0000', invoiceCount: 1, bankChangedAt: null, bankChangedBy: null, bankChangedRecently: false, payment: { id: 'p2', number: 'PR-7-2' }, bank: null },
  ],
};
const company = { name: 'Impact', legalName: 'Impact SAL', taxId: 'T-1', registrationNumber: null };

describe('runDocument', () => {
  it('lays out a run by supplier with where each is paid, the total in words, and who prepared and released it', () => {
    const doc = runDocument(base, company);
    expect(doc).toMatchObject({
      number: 'PR-7', date: '2026-12-20', status: 'Released', currency: 'USD', account: '1020 Bank Audi', dueBy: '2026-12-31', note: 'December run',
      total: '350.00', inWords: amountInWords('350.0000', 'USD'), invoices: 3, rate: null, stamp: null,
      company: { name: 'Impact SAL', details: ['Tax number: T-1'] },
    });
    expect(doc.suppliers).toEqual([
      { name: 'S001 Acme', total: '300.00', payment: 'PR-7-1', lines: [
        { invoice: 'BILL-1', invoiceDate: '2026-11-01', dueDate: '2026-12-01', amount: '100.00' },
        { invoice: 'BILL-3', invoiceDate: '2026-11-01', dueDate: '2026-12-01', amount: '200.00' }] },
      { name: 'S002 Beta', total: '50.00', payment: 'PR-7-2', lines: [{ invoice: 'BILL-2', invoiceDate: '2026-11-01', dueDate: '2026-12-01', amount: '50.00' }] },
    ]);
    expect(doc.payees).toEqual([
      { name: 'S001 Acme', holder: 'Acme SAL', bank: 'BLOM · BLOMLBBX', account: 'LB62 0999 0000 0001 0019 0122 9114', amount: '300.00', missing: false },
      { name: 'S002 Beta', holder: '', bank: '', account: '', amount: '50.00', missing: true },
    ]);
    expect(doc.steps).toEqual([
      { label: 'prun.preparedBy', name: 'Rana Haddad', on: '2026-12-18' },
      { label: 'prun.changedBy', name: 'Rana Haddad', on: '' },
      { label: 'prun.releasedBy', name: 'Sami Khoury', on: '2026-12-20' },
    ]);
    expect(runPrintHref('a b')).toBe('/ap/payment-runs/print?id=a%20b');
  });

  it('stamps a run not yet released or cancelled, and shows the rate only once released', () => {
    const draft = runDocument({ ...base, status: 'DRAFT', releasedBy: null, releasedAt: null, exchangeRate: '89500', payees: [] }, company, 'ar');
    expect(draft).toMatchObject({ stamp: 'runprint.stamp.waiting', rate: null, payees: [], status: 'بانتظار الاعتماد' });
    expect(runDocument({ ...base, currency: 'EUR', exchangeRate: '1.08' }, company).rate).toBe('1.08');
    expect(runDocument({ ...base, status: 'CANCELLED', note: null }, company)).toMatchObject({ stamp: 'runprint.stamp.cancelled', note: null });
  });
});
