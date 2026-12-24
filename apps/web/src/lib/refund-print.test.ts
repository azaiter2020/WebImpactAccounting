import { describe, expect, it } from 'vitest';
import { amountInWords } from './amount-words';
import { refundDocument, refundPrintHref } from './refund-print';
import type { RefundDetail } from './refunds';

const refund: RefundDetail = {
  id: 'r1', number: 'RF-4', date: '2026-12-05', amount: '30.0000', currency: 'USD', exchangeRate: '1', creditFunc: '30.0000', realizedFx: '0.0000',
  reference: ' Cheque 77 ', journalNumber: 'JE-50', party: { id: 'c', code: 'C-1', name: 'Cedar Foods', nameAr: 'أغذية الأرز' }, cashAccount: 'B-USD Bank USD',
  sourceType: 'SETTLEMENT', sourceId: 's', sourceNumber: 'RC-9', createdByName: 'Rana', createdAt: '2026-12-05T09:00:00.000Z',
};
const company = { name: 'Impact', legalName: 'Impact SAL', taxId: null, registrationNumber: null };

describe('refundDocument', () => {
  it('prints a customer refund as money paid out, from the receipt it came from', () => {
    expect(refundDocument(refund, 'ar', company, 'USD')).toEqual({
      kind: 'ar', title: 'rfprint.title.ar', partyLabel: 'rfprint.party.ar', sourceLabel: 'rfprint.source.ar',
      number: 'RF-4', date: '2026-12-05', currency: 'USD', amount: '30.00', inWords: amountInWords('30.0000', 'USD'),
      party: 'C-1 Cedar Foods', cashAccount: 'B-USD Bank USD', source: 'RC-9', reference: 'Cheque 77', rate: null, journal: 'JE-50',
      company: { name: 'Impact SAL', details: [] }, recordedBy: 'Rana', recordedOn: '2026-12-05',
      signatures: ['rfprint.sign.paidBy', 'rfprint.sign.receivedBy'],
    });
    expect(refundPrintHref('a b', 'ar')).toBe('/ar/refunds/print?id=a%20b');
  });

  it('prints a supplier refund as money received, states a foreign rate, and names a credit note source', () => {
    const doc = refundDocument({ ...refund, currency: 'EUR', exchangeRate: '1.1', sourceType: 'CREDIT_NOTE', sourceNumber: 'APCN-2' }, 'ap', company, 'USD', 'ar');
    expect(doc).toMatchObject({ title: 'rfprint.title.ap', partyLabel: 'rfprint.party.ap', sourceLabel: 'rfprint.source.credit', rate: '1.1', party: 'C-1 أغذية الأرز' });
    expect(doc.signatures).toEqual(['rfprint.sign.receivedByUs', 'rfprint.sign.approvedBy']);
  });
});
