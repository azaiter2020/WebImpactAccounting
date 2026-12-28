import { describe, expect, it } from 'vitest';
import type { Remittance } from './payroll';
import { remittanceDocument, remittancePrintHref } from './remittance-print';

const r: Remittance = {
  id: 'r1', kind: 'DEDUCTIONS', payment_date: '2026-12-30', amount: '230.0000', reference: 'NSSF Dec', journal_id: 'j1', journal_number: 'JV-0099',
  liability_account_code: '2210', liability_account_name: 'Payroll deductions payable', liability_account_name_ar: 'اقتطاعات الرواتب المستحقة',
  paid_from_account_code: '1000', paid_from_account_name: 'Bank', paid_from_account_name_ar: null,
  created_by_name: 'Payroll Officer', created_at: '2026-12-30T09:00:00.000Z',
};
const company = { name: 'Impact', legalName: '', taxId: null, registrationNumber: null };

describe('remittanceDocument', () => {
  it('shows the amount in words, the payable settled, the account paid from and who recorded it', () => {
    const doc = remittanceDocument(r, company, 'USD');
    expect(doc).toMatchObject({ number: 'JV-0099', date: '2026-12-30', kind: 'rm.kind.DEDUCTIONS', currency: 'USD', amount: '230.00' });
    expect(doc.inWords).toBeTruthy();
    expect(doc.facts).toEqual([
      { label: 'rm.kind', value: 'Employee deductions' },
      { label: 'rmprint.settles', value: '2210 Payroll deductions payable' },
      { label: 'pay.pay.from', value: '1000 Bank' },
      { label: 'rm.reference', value: 'NSSF Dec' },
      { label: 'cash.col.journal', value: 'JV-0099' },
      { label: 'rmprint.recordedBy', value: 'Payroll Officer · 2026-12-30' },
    ]);
  });

  it('copes with an older API and Arabic names, and links to the page', () => {
    const older: Remittance = { id: 'r2', kind: 'CONTRIBUTIONS', payment_date: '2026-12-31', amount: '10', reference: null, journal_id: 'j2', journal_number: 'JV-1' };
    expect(remittanceDocument(older, company, '').facts.map((f) => f.label)).toEqual(['rm.kind', 'cash.col.journal']);
    expect(remittanceDocument(older, company, '').inWords).toBeNull();
    expect(remittanceDocument(r, company, 'USD', 'ar').facts[1]!.value).toBe('2210 اقتطاعات الرواتب المستحقة');
    expect(remittancePrintHref('r 1')).toBe('/phase4/remittance?id=r%201');
  });
});
