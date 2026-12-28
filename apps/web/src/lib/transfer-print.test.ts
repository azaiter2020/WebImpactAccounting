import { describe, expect, it } from 'vitest';
import { amountInWords } from './amount-words';
import type { CashTransfer } from './cash-transfers';
import { transferDocument, transferPrintHref } from './transfer-print';

const base: CashTransfer = {
  id: 't1', number: 'TR-7', date: '2026-12-12', amount: '250.5000', currency: 'USD ', exchangeRate: '1', reference: ' DEP-7 ', description: null,
  journalId: 'j1', from: { id: 'a', code: 'TILL', name: 'Shop till' }, to: { id: 'b', code: 'BANK', name: 'Bank current' },
  createdBy: 'u1', createdByName: 'Rana Haddad', createdAt: '2026-12-12T10:00:00Z',
};
const company = { name: 'Impact', legalName: 'Impact SAL', taxId: '123', registrationNumber: null };

describe('transferDocument', () => {
  it('lays out the transfer: both accounts, the amount in figures and words, and who recorded it', () => {
    expect(transferDocument(base, company, 'USD')).toEqual({
      number: 'TR-7', date: '2026-12-12', currency: 'USD', amount: '250.50', inWords: amountInWords('250.5000', 'USD'), rate: null,
      from: 'TILL Shop till', to: 'BANK Bank current', reference: 'DEP-7', description: null,
      company: { name: 'Impact SAL', details: ['Tax number: 123'] }, recordedBy: 'Rana Haddad', recordedOn: '2026-12-12',
      title: 'xprint.title', cheques: [],
    });
    expect(transferPrintHref('a b')).toBe('/cash/transfers/print?id=a%20b');
  });

  it('states the rate of a foreign-currency transfer, and words it in Arabic', () => {
    const doc = transferDocument({ ...base, currency: 'EUR', exchangeRate: '1.1', createdByName: null }, company, 'USD', 'ar');
    expect(doc).toMatchObject({ rate: '1.1', recordedBy: '', inWords: amountInWords('250.5000', 'EUR', 'ar') });
    expect(doc.company.details).toEqual(['الرقم الضريبي: 123']);
  });

  it('prints a cheque deposit as the deposit slip, listing the cheques paid in', () => {
    const cheque = (n: string, amount: string, extra: Record<string, unknown> = {}) => ({
      receiptId: n, receiptNumber: `RC-${n}`, receiptDate: '2026-12-01', chequeNumber: `500${n}`, bank: ' Bank Audi ', dueDate: '2026-12-05', amount, bouncedOn: null,
      customer: { id: 'c', code: 'C-1', name: 'Cedar Shop', nameAr: 'متجر الأرز' }, ...extra,
    });
    const deposit = { ...base, cheques: [cheque('1', '200.5000'), cheque('2', '50.0000', { bank: null, bouncedOn: '2026-12-15' })] };
    const doc = transferDocument(deposit, company, 'USD');
    expect(doc.title).toBe('xprint.depositTitle');
    expect(doc.cheques).toEqual([
      { receipt: 'RC-1', cheque: '5001', bank: 'Bank Audi', dueDate: '2026-12-05', customer: 'C-1 Cedar Shop', amount: '200.50', bouncedOn: null },
      { receipt: 'RC-2', cheque: '5002', bank: '', dueDate: '2026-12-05', customer: 'C-1 Cedar Shop', amount: '50.00', bouncedOn: '2026-12-15' },
    ]);
    expect(transferDocument(deposit, company, 'USD', 'ar').cheques[0]!.customer).toBe('C-1 متجر الأرز');
  });
});
