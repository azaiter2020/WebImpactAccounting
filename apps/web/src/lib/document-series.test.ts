import { describe, expect, it, vi } from 'vitest';
import { SERIES_GROUPS, SERIES_TYPES, blankSeries, saveSeries, seriesFor, seriesPreview, seriesProblem } from './document-series';
import { creditNoteProblem } from './credit-notes';

describe('document numbering', () => {
  it('shows every series in exactly one group', () => {
    const grouped = SERIES_GROUPS.flatMap((g) => g.types);
    expect([...grouped].sort()).toEqual([...SERIES_TYPES].sort());
    expect(new Set(grouped).size).toBe(grouped.length);
  });

  it('checks the series and shows the next number', () => {
    const f = { prefix: 'INV-', nextNumber: '42', digits: '5' };
    expect(seriesProblem(f)).toBeNull();
    expect(seriesPreview(f)).toBe('INV-00042');
    expect(seriesPreview({ ...f, prefix: '' })).toBe('00042');
    expect(seriesProblem({ ...f, prefix: 'INV 1' })).toBe('prefix');
    expect(seriesProblem({ ...f, nextNumber: '0' })).toBe('next');
    expect(seriesProblem({ ...f, nextNumber: '1.5' })).toBe('next');
    expect(seriesProblem({ ...f, digits: '13' })).toBe('digits');
    expect(seriesPreview({ ...f, digits: '' })).toBeNull();
    expect(blankSeries('AR_CREDIT_NOTE').prefix).toBe('CN-');
    expect(['SALES_QUOTATION', 'SALES_ORDER', 'PURCHASE_ORDER'].map((t) => blankSeries(t as 'SALES_ORDER').prefix)).toEqual(['Q-', 'SO-', 'PO-']);
    expect([blankSeries('AR_RECEIPT').prefix, blankSeries('AP_PAYMENT').prefix]).toEqual(['RV-', 'PV-']);
    expect(blankSeries('STOCK_MOVEMENT').prefix).toBe('SM-');
    expect([blankSeries('PURCHASE_REQUISITION').prefix, blankSeries('CASH_TRANSFER').prefix]).toEqual(['PR-', 'TR-']);
    expect(blankSeries('EMPLOYEE_CASH').prefix).toBe('EP-');
    expect([blankSeries('REFUND').prefix, blankSeries('PAYMENT_RUN').prefix]).toEqual(['RF-', 'RUN-']);
    expect((['STOCK_COUNT', 'LANDED_COST', 'PRODUCTION_ORDER', 'PAYROLL_RUN'] as const).map((t) => blankSeries(t).prefix)).toEqual(['SC-', 'LC-', 'MO-', 'PAY-']);
    expect([blankSeries('ASSET_COUNT').prefix, blankSeries('EMPLOYEE').prefix]).toEqual(['AV-', 'EMP-']);
    expect([blankSeries('CUSTOMER').prefix, blankSeries('SUPPLIER').prefix]).toEqual(['C', 'S']);
    expect([blankSeries('ITEM').prefix, blankSeries('FIXED_ASSET').prefix, blankSeries('PROJECT').prefix]).toEqual(['IT-', 'FA-', 'PRJ-']);
  });

  it('sends numbers as numbers, and finds no series when the list fails', async () => {
    const fetcher = vi.fn(async (_url: string, _init?: { method?: string; body?: unknown }) =>
      new Response(JSON.stringify({ type: 'AR_INVOICE', prefix: 'INV-', nextNumber: 7, digits: 3, next: 'INV-007' }), { status: 200 }));
    await saveSeries('tok', 'ent', 'AR_INVOICE', { prefix: ' INV- ', nextNumber: '7', digits: '3' }, fetcher as unknown as typeof fetch);
    expect(fetcher.mock.calls[0]![0]).toBe('/api/v1/entities/ent/document-series/AR_INVOICE');
    expect(JSON.parse(String(fetcher.mock.calls[0]![1]?.body))).toEqual({ prefix: 'INV-', nextNumber: 7, digits: 3 });
    const failing = vi.fn(async () => new Response('{}', { status: 403 }));
    expect(await seriesFor('tok', 'ent', 'AR_INVOICE', failing as unknown as typeof fetch)).toBeNull();
  });

  it('lets a numbered credit note leave its number empty', () => {
    const form = { creditNumber: '', creditDate: '2026-12-04', reason: 'Returned', supplierReference: '', lines: [] };
    const invoice = { invoiceDate: '2026-12-01', creditable: '100' };
    expect(creditNoteProblem(form, invoice)?.key).toBe('cn.needNumber');
    expect(creditNoteProblem(form, invoice, true)?.key).not.toBe('cn.needNumber');
  });
});
