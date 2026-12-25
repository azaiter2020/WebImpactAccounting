import { describe, expect, it } from 'vitest';
import type { Cheque, ChequeRegister } from './cheques';
import { chequeRegisterDocument, chequeRegisterHref } from './cheque-register-print';

const cheque = (id: string, dueDate: string, amount: string, currency: string, extra: Partial<Cheque> = {}): Cheque => ({
  documentId: id, documentNumber: `RC-${id}`, documentDate: '2026-12-01', dueDate, postDated: dueDate > '2026-12-01',
  chequeNumber: `CHQ-${id}`, bank: 'BLOM', party: { id: 'p', code: 'C001', name: 'Cedar Foods', nameAr: 'أغذية الأرز' },
  amount, currency, cashAccount: { id: 'a', code: '1110', name: 'Cheques in hand' }, ...extra,
});
const register: ChequeRegister = {
  kind: 'received', from: '2026-12-01', to: '2027-03-31', totals: [],
  cheques: [
    cheque('1', '2026-12-10', '100.0000', 'USD', { clearedOn: '2026-12-12' }),
    cheque('2', '2026-12-20', '50.0000', 'USD', { bouncedOn: '2026-12-21' }),
    cheque('3', '2027-02-15', '200.0000', 'USD'),
    cheque('4', '2026-12-24', '5000000.0000', 'LBP', { deposit: { id: 'd', number: 'TR-9', date: '2026-12-24', account: { id: 'b', code: '1120', name: 'Bank' } } }),
    cheque('5', '2026-12-01', '30.0000', 'USD', { postDated: false, bank: null, cashAccount: null }),
  ],
};
const company = { name: 'Impact', legalName: '', taxId: null, registrationNumber: null };

describe('chequeRegisterDocument', () => {
  it('lists each cheque with where it stands, and totals per currency without bounced ones', () => {
    const doc = chequeRegisterDocument(register, false, '2026-12-25', company);
    expect(doc.rows.map((r) => [r.number, r.status, r.settled])).toEqual([
      ['CHQ-1', 'Cleared 2026-12-12', true],
      ['CHQ-2', 'Bounced 2026-12-21', true],
      ['CHQ-3', 'Post-dated', false],
      ['CHQ-4', expect.stringContaining('TR-9'), false],
      ['CHQ-5', 'Outstanding', false],
    ]);
    expect(doc.rows[4]).toMatchObject({ bank: '', account: '', party: 'C001 Cedar Foods', document: 'RC-5', amount: '30.00' });
    expect(doc.totals).toEqual([
      { currency: 'LBP', count: 1, amount: '5,000,000.00', outstandingCount: 1, outstanding: '5,000,000.00' },
      { currency: 'USD', count: 3, amount: '330.00', outstandingCount: 2, outstanding: '230.00' },
    ]);
  });

  it('keeps only outstanding cheques when asked, names parties in Arabic, and links to the page', () => {
    const doc = chequeRegisterDocument(register, true, '2026-12-25', company, 'ar');
    expect(doc.rows.map((r) => r.number)).toEqual(['CHQ-3', 'CHQ-4', 'CHQ-5']);
    expect(doc.rows[0]!.party).toBe('C001 أغذية الأرز');
    expect(chequeRegisterHref('issued', '2026-12-01', '2027-03-31', true)).toBe('/cash/cheques?kind=issued&from=2026-12-01&to=2027-03-31&outstanding=1');
  });
});
