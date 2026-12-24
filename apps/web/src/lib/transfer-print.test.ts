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
    });
    expect(transferPrintHref('a b')).toBe('/cash/transfers/print?id=a%20b');
  });

  it('states the rate of a foreign-currency transfer, and words it in Arabic', () => {
    const doc = transferDocument({ ...base, currency: 'EUR', exchangeRate: '1.1', createdByName: null }, company, 'USD', 'ar');
    expect(doc).toMatchObject({ rate: '1.1', recordedBy: '', inWords: amountInWords('250.5000', 'EUR', 'ar') });
    expect(doc.company.details).toEqual(['الرقم الضريبي: 123']);
  });
});
