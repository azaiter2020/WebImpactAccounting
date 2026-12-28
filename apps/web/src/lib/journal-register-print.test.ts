import { describe, expect, it } from 'vitest';
import type { JournalPage, JournalSummary } from './journals';
import { collectJournals, journalRegisterDocument, journalRegisterHref } from './journal-register-print';

const j = (id: string, date: string, number: string, total: string, extra: Partial<JournalSummary> = {}): JournalSummary => ({
  id, journalNumber: number, accountingDate: date, documentDate: date, status: 'POSTED', source: 'MANUAL', description: `${number} text`,
  transactionCurrency: 'USD', exchangeRate: '1', totalDebitFunc: total, totalCreditFunc: total, createdAt: `${date}T08:00:00Z`, createdBy: 'u1', createdByEmail: 'clerk@x.test', ...extra,
});
const company = { name: 'Impact', legalName: '', taxId: null, registrationNumber: null };

describe('collectJournals', () => {
  it('reads every page, once each', async () => {
    const pages: Record<string, JournalPage> = {
      start: { journals: [j('1', '2026-12-02', 'JV-2', '10'), j('2', '2026-12-01', 'JV-1', '5')], nextCursor: 'c2' },
      c2: { journals: [j('2', '2026-12-01', 'JV-1', '5'), j('3', '2026-12-03', 'JV-3', '1')], nextCursor: null },
    };
    const got = await collectJournals(async (cursor) => pages[cursor ?? 'start']!);
    expect(got.more).toBe(false);
    expect(got.journals.map((x) => x.id)).toEqual(['1', '2', '3']);
  });

  it('stops at the limit and says there are more', async () => {
    const got = await collectJournals(async (cursor) => ({ journals: [j(cursor ?? 'a', '2026-12-01', 'JV', '1'), j(`${cursor}-b`, '2026-12-01', 'JV', '1')], nextCursor: cursor ? null : 'x' }), 3);
    expect(got).toMatchObject({ more: true });
    expect(got.journals).toHaveLength(3);
  });
});

describe('journalRegisterDocument', () => {
  it('lists journals oldest first with source, status, preparer and the total', () => {
    const doc = journalRegisterDocument([j('1', '2026-12-02', 'JV-2', '10.5000', { source: 'AR_INVOICE' }), j('2', '2026-12-01', 'JV-1', '1000')],
      { from: '2026-12-01', to: '2026-12-31', status: 'POSTED' }, company, 'USD ');
    expect(doc).toMatchObject({ from: '2026-12-01', to: '2026-12-31', status: 'Posted', currency: 'USD', count: 2, total: '1,010.50' });
    expect(doc.rows.map((r) => r.number)).toEqual(['JV-1', 'JV-2']);
    expect(doc.rows[1]).toMatchObject({ source: 'Customer invoice', status: 'Posted', total: '10.50', by: 'clerk@x.test', description: 'JV-2 text' });
  });

  it('links to the page with the filter', () => {
    expect(journalRegisterHref({})).toBe('/journals/register');
    expect(journalRegisterHref({ from: '2026-12-01', to: '2026-12-31', status: 'POSTED' })).toBe('/journals/register?from=2026-12-01&to=2026-12-31&status=POSTED');
    expect(journalRegisterHref({ files: 'without' })).toBe('/journals/register?files=without');
    expect(journalRegisterDocument([], { files: 'without' }, { name: 'Co', legalName: '', taxId: '', registrationNumber: '' } as never, 'USD').files).toBe('Without files');
    expect(journalRegisterHref({ files: 'without', source: 'MANUAL' })).toBe('/journals/register?files=without&source=MANUAL');
    const doc = journalRegisterDocument([], { source: 'MANUAL' }, { name: 'Co', legalName: '', taxId: '', registrationNumber: '' } as never, 'USD');
    expect(doc.source).not.toBe('');
    expect(journalRegisterDocument([], {}, { name: 'Co', legalName: '', taxId: '', registrationNumber: '' } as never, 'USD').source).toBe('');
  });
});
