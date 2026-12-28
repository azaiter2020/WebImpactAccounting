import { describe, expect, it } from 'vitest';
import type { ReconciliationSide } from './reconciliation';
import { subledgerReconciliationDocument, subledgerReconciliationHref } from './subledger-reconciliation-print';

const side = (extra: Partial<ReconciliationSide> = {}): ReconciliationSide => ({
  invoiceCount: 2, openBalance: '1000', ledgerBalance: '1000', difference: '0', accounts: [], otherEntries: [], otherEntriesTotal: '0', unexplained: '0', ...extra,
});
const company = { name: 'Impact', legalName: 'Impact SARL', taxId: null, registrationNumber: null };

describe('subledgerReconciliationDocument', () => {
  it('states each side, its totals, accounts and the entries that explain the difference', () => {
    const doc = subledgerReconciliationDocument({
      asOfDate: '2026-12-31', currency: 'LBP',
      ar: side({
        ledgerBalance: '1250', difference: '-250', otherEntriesTotal: '-250',
        accounts: [{ accountId: 'a', code: '1200', name: 'Receivables', subledger: '1000', ledger: '1250', difference: '-250' }],
        otherEntries: [
          { journalId: 'j2', journalNumber: 'JE-2', accountingDate: '2026-12-20', source: 'MANUAL', description: null, accountCode: '1200', amount: '-50' },
          { journalId: 'j1', journalNumber: 'JE-1', accountingDate: '2026-12-10', source: 'MANUAL', description: 'Opening', accountCode: '1200', amount: '-200' },
        ],
      }),
      ap: side({ ledgerBalance: '900', difference: '100', unexplained: '100',
        accounts: [{ accountId: 'b', code: '2100', name: 'Payables', subledger: '1000', ledger: '900', difference: '0' }] }),
    }, company);
    expect(doc).toMatchObject({ asOf: '2026-12-31', currency: 'LBP', company: { name: 'Impact SARL', details: [] } });
    const [ar, ap] = doc.sides;
    expect(ar).toMatchObject({ title: 'cash.ar', state: 'cash.state.explained', attention: false, invoices: 2 });
    expect(ar.totals.map((x) => x.amount)).toEqual(['1,000.00', '1,250.00', '-250.00', '-250.00', '0.00']);
    expect(ar.accounts[0]).toMatchObject({ account: '1200 Receivables', difference: '-250.00' });
    expect(ar.entries.map((e) => [e.journal, e.source, e.description])).toEqual([['JE-1', 'Manual', 'Opening'], ['JE-2', 'Manual', '']]);
    expect(ap).toMatchObject({ title: 'cash.ap', state: 'cash.state.unexplained', attention: true });
    expect(ap.accounts[0]!.difference).toBe('');
  });

  it('links to the page for a date', () => {
    expect(subledgerReconciliationHref('2026-12-31')).toBe('/cash/reconciliation?asOf=2026-12-31');
  });
});
