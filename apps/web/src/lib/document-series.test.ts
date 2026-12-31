import { describe, expect, it, vi } from 'vitest';
import {
  SERIES_GROUPS, SERIES_TYPES, bulkForms, saveSeries, seriesFor, seriesPreview, seriesProblem, withReset, type Series, type SeriesForm,
} from './document-series';
import { creditNoteProblem } from './credit-notes';

describe('document numbering', () => {
  it('shows every series in exactly one group', () => {
    const grouped = SERIES_GROUPS.flatMap((g) => g.types);
    expect([...grouped].sort()).toEqual([...SERIES_TYPES].sort());
    expect(new Set(grouped).size).toBe(grouped.length);
  });

  const f: SeriesForm = { prefix: 'INV-{YYYY}-', startNumber: '1', nextNumber: '42', digits: '5', reset: 'YEARLY' };
  const row = (over: Partial<Series>): Series => ({
    type: 'AR_INVOICE', document: true, alwaysOn: false, saved: true, active: true, prefix: 'INV-', startNumber: 1, digits: 5, reset: 'NEVER',
    period: '', nextNumber: 42, next: 'INV-00042', ...over,
  });

  it('checks the series and shows the next number', () => {
    expect(seriesProblem(f)).toBeNull();
    expect(seriesPreview(f, '2026-12-31', 1)).toBe('INV-2026-00042');
    // A fiscal year is named by the year it starts in.
    expect(seriesPreview(f, '2027-02-01', 7)).toBe('INV-2026-00042');
    expect(seriesPreview({ ...f, prefix: '', reset: 'NEVER' }, '2026-12-31', 1)).toBe('00042');
    expect(seriesProblem({ ...f, prefix: 'INV 1' })).toBe('prefix');
    expect(seriesProblem({ ...f, prefix: 'INV-' })).toBe('period');
    expect(seriesProblem({ ...f, reset: 'MONTHLY' })).toBe('period');
    expect(seriesProblem({ ...f, startNumber: '0' })).toBe('start');
    expect(seriesProblem({ ...f, nextNumber: '0' })).toBe('next');
    expect(seriesProblem({ ...f, nextNumber: '1.5' })).toBe('next');
    expect(seriesProblem({ ...f, digits: '13' })).toBe('digits');
    expect(seriesPreview({ ...f, digits: '' }, '2026-12-31', 1)).toBeNull();
  });

  it('writes the year or month into the prefix when the restart changes, and begins at the first number', () => {
    const monthly = withReset({ ...f, prefix: 'INV-', startNumber: '100', reset: 'NEVER' }, 'MONTHLY');
    expect(monthly.nextNumber).toBe('100');
    expect(seriesProblem(monthly)).toBeNull();
    expect(seriesPreview(monthly, '2026-12-31', 1)).toContain('00100');
  });

  it('changes only the documents that do not restart that way yet', () => {
    const changes = bulkForms([
      row({}), row({ type: 'SALES_ORDER', reset: 'YEARLY', prefix: 'SO-{YYYY}-' }), row({ type: 'ITEM', document: false }), row({ type: 'REFUND', active: false }),
    ], 'YEARLY', '1');
    expect(changes.map((c) => c.type)).toEqual(['AR_INVOICE']);
    expect(changes.every((c) => seriesProblem(c.form) === null)).toBe(true);
    expect(bulkForms([row({ type: 'SALES_ORDER', reset: 'YEARLY', prefix: 'SO-{YYYY}-' })], 'YEARLY', '1001')).toHaveLength(1);
  });

  it('sends numbers as numbers, the next one only when changed, and finds no series when the list fails', async () => {
    const fetcher = vi.fn(async (_url: string, _init?: { method?: string; body?: unknown }) => new Response(JSON.stringify({ series: [row({})], date: '2026-12-31', fiscalYearStart: 1 }), { status: 200 }));
    const fetching = fetcher as unknown as typeof fetch;
    const sent = () => JSON.parse(String(fetcher.mock.lastCall![1]?.body));
    await saveSeries('tok', 'ent', 'AR_INVOICE', { ...f, prefix: ' INV-{YYYY}- ' }, false, fetching);
    expect(fetcher.mock.lastCall![0]).toBe('/api/v1/entities/ent/document-series/AR_INVOICE');
    expect(sent()).toEqual({ prefix: 'INV-{YYYY}-', startNumber: 1, digits: 5, reset: 'YEARLY' });
    await saveSeries('tok', 'ent', 'AR_INVOICE', f, true, fetching);
    expect(sent().nextNumber).toBe(42);
    expect((await seriesFor('tok', 'ent', 'AR_INVOICE', '2026-03-05', fetching))?.next).toBe('INV-00042');
    expect(fetcher.mock.lastCall![0]).toBe('/api/v1/entities/ent/document-series?type=AR_INVOICE&date=2026-03-05');
    const failing = vi.fn(async () => new Response('{}', { status: 403 }));
    expect(await seriesFor('tok', 'ent', 'AR_INVOICE', null, failing as unknown as typeof fetch)).toBeNull();
  });

  it('lets a numbered credit note leave its number empty', () => {
    const form = { creditNumber: '', creditDate: '2026-12-04', reason: 'Returned', supplierReference: '', lines: [] };
    const invoice = { invoiceDate: '2026-12-01', creditable: '100' };
    expect(creditNoteProblem(form, invoice)?.key).toBe('cn.needNumber');
    expect(creditNoteProblem(form, invoice, true)?.key).not.toBe('cn.needNumber');
  });
});
