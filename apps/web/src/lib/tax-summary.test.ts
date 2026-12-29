import { describe, expect, it, vi } from 'vitest';
import { loadTaxSummary, quarterOf } from './tax-summary';

describe('tax summary', () => {
  it('starts on the calendar quarter of the day', () => {
    expect(quarterOf('2026-12-29')).toEqual({ from: '2026-10-01', to: '2026-12-31' });
    expect(quarterOf('2028-02-29')).toEqual({ from: '2028-01-01', to: '2028-03-31' });
    expect(quarterOf('2026-04-01')).toEqual({ from: '2026-04-01', to: '2026-06-30' });
  });

  it('asks for the period, and fills in what an answer leaves out', async () => {
    const fetcher = vi.fn().mockResolvedValue(new Response(JSON.stringify({ summary: [], byCode: [] }), { status: 200 }));
    expect(await loadTaxSummary('tok', 'e1', '2026-01-01', '2026-03-31', fetcher)).toEqual({ summary: [], byCode: [], withoutCode: [], untaxed: [] });
    expect(fetcher.mock.calls[0]![0]).toBe('/api/v1/entities/e1/tax-summary?dateFrom=2026-01-01&dateTo=2026-03-31');
  });
});
