import { describe, expect, it } from 'vitest';
import { journalPrintHref, journalVoucher } from './journal-print';
import type { Journal, JournalLine } from './journals';

const line = (n: number, over: Partial<JournalLine>): JournalLine => ({
  id: `l${n}`, lineNumber: n, accountId: `a${n}`, accountCode: `${n}000`, accountNameEn: `Account ${n}`, debitTxn: null, creditTxn: null,
  debitFunc: '0.0000', creditFunc: '0.0000', currency: 'USD', exchangeRate: '1', description: null, ...over,
});

const base: Journal = {
  id: 'j1', journalNumber: 'JE-000012', accountingDate: '2026-12-10', documentDate: '2026-12-09T00:00:00Z', periodId: 'p1',
  transactionCurrency: 'USD', exchangeRate: '1', functionalCurrency: 'USD', description: ' December rent ', status: 'POSTED', source: 'MANUAL',
  createdBy: 'u1', createdAt: '2026-12-10T08:00:00Z', submittedBy: 'u1', submittedAt: '2026-12-10T08:05:00Z',
  approvedBy: 'u2', approvedAt: '2026-12-11T09:00:00Z', postedBy: 'u2', postedAt: '2026-12-11T09:01:00Z',
  reversedAt: null, reversalJournalId: null, reversalReason: null, reversesJournalId: null,
  rejectedBy: null, rejectedAt: null, rejectionReason: null, cancelledAt: null, cancellationReason: null, lastEditedBy: null, lastEditedAt: null, version: 4,
  people: { u1: 'Rana Haddad', u2: 'Sami Khoury' },
  lines: [
    line(1, { debitTxn: '1500.0000', debitFunc: '1500.0000', description: ' Rent ' }),
    line(2, { creditTxn: '1500.0000', creditFunc: '1500.0000' }),
  ],
};
const company = { name: 'Impact', legalName: 'Impact SAL', taxId: '123', registrationNumber: null };

describe('journalVoucher', () => {
  it('lays out the entry, its totals and who prepared, approved and posted it', () => {
    const doc = journalVoucher(base, company);
    expect(doc).toMatchObject({
      number: 'JE-000012', accountingDate: '2026-12-10', documentDate: '2026-12-09', status: 'Posted', description: 'December rent',
      company: { name: 'Impact SAL', details: ['Tax number: 123'] }, currency: 'USD', foreign: null, originals: false,
      totalDebit: '1,500.00', totalCredit: '1,500.00', stamp: null,
    });
    expect(doc.lines).toEqual([
      { number: 1, account: '1000 Account 1', description: 'Rent', debit: '1,500.00', credit: '', original: '' },
      { number: 2, account: '2000 Account 2', description: '', debit: '', credit: '1,500.00', original: '' },
    ]);
    expect(doc.steps).toEqual([
      { label: 'jvprint.preparedBy', name: 'Rana Haddad', on: '2026-12-10' },
      { label: 'jvprint.approvedBy', name: 'Sami Khoury', on: '2026-12-11' },
      { label: 'jvprint.postedBy', name: 'Sami Khoury', on: '2026-12-11' },
    ]);
    expect(journalPrintHref('a b')).toBe('/journals/print?id=a%20b');
  });

  it('shows original amounts of a foreign journal, Arabic account names, and stamps what is not a standing entry', () => {
    const eur: Journal = {
      ...base, status: 'SUBMITTED', transactionCurrency: 'EUR', exchangeRate: '1.1', approvedBy: null, approvedAt: null, postedBy: null, postedAt: null, people: {},
      lines: [
        line(1, { currency: 'EUR', debitTxn: '100.0000', debitFunc: '110.0000' }),
        line(2, { currency: 'EUR', creditTxn: '100.0000', creditFunc: '110.0000' }),
      ],
    };
    const doc = journalVoucher(eur, company, 'ar', [{ id: 'a1', code: '1000', nameEn: 'Account 1', nameAr: 'الحساب الأول', accountType: 'ASSET', isActive: true }]);
    expect(doc).toMatchObject({ foreign: { currency: 'EUR', rate: '1.1' }, originals: true, stamp: 'jvprint.stamp.unposted', totalDebit: '110.00' });
    expect(doc.lines[0]).toMatchObject({ account: '1000 الحساب الأول', debit: '110.00', original: '100.00 EUR' });
    expect(doc.lines[1]!.account).toBe('2000 Account 2');
    // Without a name for someone, the step still shows, unnamed.
    expect(doc.steps).toEqual([{ label: 'jvprint.preparedBy', name: '', on: '2026-12-10' }]);
    expect(journalVoucher({ ...base, status: 'DRAFT' }, company).stamp).toBe('jvprint.stamp.draft');
    expect(journalVoucher({ ...base, status: 'REVERSED' }, company).stamp).toBe('jvprint.stamp.reversed');
  });
});
