import { describe, expect, it } from 'vitest';
import type { ScheduleDetail } from './amortization';
import { amortizationDocument, amortizationPrintHref } from './amortization-print';

const schedule = (extra: Partial<ScheduleDetail> = {}): ScheduleDetail => ({
  id: 's1', code: 'INS-26', kind: 'PREPAID_EXPENSE', description: 'Annual insurance',
  balanceAccount: { id: 'a1', code: '1400', name: 'Prepayments' }, plAccount: { id: 'a2', code: '6200', name: 'Insurance' }, projectId: null,
  amount: '1000.0000', months: 3, startMonth: '2026-01-01', endMonth: '2026-03-01', status: 'ACTIVE',
  released: '333.3300', remaining: '666.6700', monthsPosted: 1, nextDate: '2026-02-28', lastProblem: null,
  createdBy: { id: 'u1', name: 'Rana' }, createdAt: '2025-12-20T09:00:00Z', lastEditedBy: null,
  approvedBy: { id: 'u2', name: 'Karim' }, approvedAt: '2025-12-21T09:00:00Z', cancelledBy: null, cancelledAt: null, cancelReason: null, version: 2,
  plan: [
    { instalment: 1, date: '2026-01-31', amount: '333.3300', journal: { id: 'j1', number: 'AMZ-1' } },
    { instalment: 2, date: '2026-02-28', amount: '333.3300', journal: null },
    { instalment: 3, date: '2026-03-31', amount: '333.3400', journal: null },
  ],
  ...extra,
});
const company = { name: 'Impact', legalName: 'Impact SARL', taxId: '123', registrationNumber: null };

describe('amortizationDocument', () => {
  it('runs the months with the total released and what is left', () => {
    const doc = amortizationDocument(schedule(), company, 'USD');
    expect(doc).toMatchObject({
      title: 'amzprint.titlePrepaid', kind: 'amz.kind.PREPAID_EXPENSE', status: 'amz.status.ACTIVE', stamp: null,
      balanceLabel: 'amz.balanceAccount.PREPAID_EXPENSE', balanceAccount: '1400 Prepayments', plAccount: '6200 Insurance',
      amount: '1,000.00', from: '2026-01', to: '2026-03', released: '333.33', remaining: '666.67', total: '1,000.00',
      prepared: 'Rana · 2025-12-20', approved: 'Karim · 2025-12-21', cancelled: '',
    });
    expect(doc.company).toEqual({ name: 'Impact SARL', details: ['Tax number: 123'] });
    expect(doc.rows.map((r) => [r.cumulative, r.left, r.journal, r.posted])).toEqual([
      ['333.33', '666.67', 'AMZ-1', true], ['666.66', '333.34', '', false], ['1,000.00', '0.00', '', false],
    ]);
  });

  it('stamps a schedule awaiting approval or cancelled, and names deferred income', () => {
    expect(amortizationDocument(schedule({ status: 'DRAFT', approvedBy: null }), company, 'USD')).toMatchObject({ stamp: 'amz.status.DRAFT', approved: '' });
    const cancelled = amortizationDocument(schedule({ status: 'CANCELLED', kind: 'DEFERRED_INCOME', cancelledBy: { id: 'u2', name: 'Karim' }, cancelledAt: '2026-02-01T00:00:00Z', cancelReason: 'Policy ended' }), company, 'USD');
    expect(cancelled).toMatchObject({ stamp: 'amz.status.CANCELLED', title: 'amzprint.titleDeferred', cancelled: 'Karim · 2026-02-01 · Policy ended' });
  });

  it('links to the page', () => {
    expect(amortizationPrintHref('a b')).toBe('/journals/prepayments/print?id=a%20b');
  });
});
