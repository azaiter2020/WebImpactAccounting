import { describe, expect, it, vi } from 'vitest';
import { chequeDue, chequeWindow, chequesCsv, getCheques, type ChequeRegister } from './cheques';

const register: ChequeRegister = {
  kind: 'received', from: '2027-01-01', to: '2027-01-31',
  cheques: [{
    documentId: 'd1', documentNumber: 'R-1', documentDate: '2026-12-20', dueDate: '2027-01-15', postDated: true, chequeNumber: '=100234', bank: 'Bank Audi',
    party: { id: 'c1', code: 'C1', name: 'Cedar', nameAr: 'الأرز' }, amount: '500.0000', currency: 'USD', cashAccount: { id: 'a', code: 'CHQ', name: 'Cheques on hand' },
  }],
  totals: [{ currency: 'USD', count: 1, amount: '500.0000' }],
};

describe('cheque register', () => {
  it('opens on this month and the next', () => {
    expect(chequeWindow('2026-12-23')).toEqual({ from: '2026-12-01', to: '2027-01-31' });
    expect(chequeWindow('2027-01-31')).toEqual({ from: '2027-01-01', to: '2027-02-28' });
  });

  it('knows when a cheque can be banked', () => {
    expect(chequeDue({ dueDate: '2027-01-15' }, '2027-01-14')).toBe(false);
    expect(chequeDue({ dueDate: '2027-01-15' }, '2027-01-15')).toBe(true);
  });

  it('writes the CSV in the reader\'s words, defusing formulas', () => {
    const headings = { dueDate: 'Due', chequeNumber: 'Cheque', bank: 'Bank', party: 'Customer', document: 'Receipt', date: 'Date', amount: 'Amount', currency: 'Currency', account: 'Account' };
    expect(chequesCsv(register, headings, true).split('\r\n').slice(0, 2)).toEqual([
      'Due,Cheque,Bank,Customer,Receipt,Date,Amount,Currency,Account',
      "2027-01-15,'=100234,Bank Audi,C1 الأرز,R-1,2026-12-20,500.0000,USD,CHQ Cheques on hand",
    ]);
  });

  it('asks the API for one side and a window', async () => {
    const fetcher = vi.fn(async () => new Response(JSON.stringify(register), { status: 200 }));
    await getCheques('t', 'e1', 'issued', '2026-12-01', '2026-12-31', fetcher as unknown as typeof fetch);
    expect(fetcher).toHaveBeenCalledWith('/api/v1/entities/e1/cheques/issued?from=2026-12-01&to=2026-12-31', expect.anything());
  });
});
