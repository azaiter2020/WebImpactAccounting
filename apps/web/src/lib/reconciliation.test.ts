import { describe, expect, it } from 'vitest';
import { loadReconciliation, reconciliationState, today, type ReconciliationSide } from './reconciliation';

const side = (difference: string, unexplained: string): ReconciliationSide => ({
  invoiceCount: 0, openBalance: '0.0000', ledgerBalance: difference, difference, accounts: [], otherEntries: [],
  otherEntriesTotal: '0.0000', unexplained,
});

describe('reconciliationState', () => {
  it('agrees when the ledger and the subledger are the same', () => {
    expect(reconciliationState(side('0.0000', '0.0000'))).toBe('agrees');
  });

  it('is explained when entries without a document make the whole difference', () => {
    expect(reconciliationState(side('5.0000', '0.0000'))).toBe('explained');
  });

  it('is unexplained when they do not, either way', () => {
    expect(reconciliationState(side('5.0000', '-1.0000'))).toBe('unexplained');
    expect(reconciliationState(side('0.0000', '0.0100'))).toBe('unexplained');
  });
});

describe('today', () => {
  it('is the local date, not the UTC one', () => {
    const lateEvening = new Date(2026, 11, 31, 23, 30);
    expect(today(lateEvening)).toBe('2026-12-31');
  });
});

describe('loadReconciliation', () => {
  it('asks for the date and the company, signed in', async () => {
    let asked = '';
    let auth = '';
    const fetcher = (async (url: string, init: { headers?: unknown }) => {
      asked = url;
      auth = (init.headers as Record<string, string>)['Authorization'] ?? '';
      return new Response(JSON.stringify({ asOfDate: '2026-12-31' }), { status: 200 });
    }) as unknown as typeof fetch;
    expect(await loadReconciliation('tok', 'e1', '2026-12-31', fetcher)).toEqual({ asOfDate: '2026-12-31' });
    expect(asked).toBe('/api/v1/entities/e1/ar-ap-reconciliation?asOfDate=2026-12-31');
    expect(auth).toBe('Bearer tok');
  });

  it('gives null when it cannot be loaded', async () => {
    const fetcher = (async () => new Response('{}', { status: 403 })) as unknown as typeof fetch;
    expect(await loadReconciliation('tok', 'e1', '2026-12-31', fetcher)).toBeNull();
  });
});
