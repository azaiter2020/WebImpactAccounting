import { describe, expect, it } from 'vitest';
import type { Account } from './accounts';
import { chartDocument, chartPrintHref } from './chart-print';

const account = (id: string, code: string, type: Account['accountType'], extra: Partial<Account> = {}): Account => ({
  id, code, nameEn: `${code} en`, nameAr: `${code} ع`, accountType: type, normalBalance: type === 'ASSET' || type === 'EXPENSE' ? 'DEBIT' : 'CREDIT',
  isControlAccount: false, isActive: true, activeFrom: '2026-01-01', activeTo: null, parentId: null,
  balanceSheetClassification: null, plClassification: null, cashFlowClassification: null, ociClassification: null, ...extra,
});
const accounts: Account[] = [
  account('e1', '6000', 'EXPENSE'),
  account('a1', '1000', 'ASSET'),
  account('a2', '1100', 'ASSET', { parentId: 'a1', isControlAccount: true, reconciliationRequired: true, currencyRestriction: 'USD' }),
  account('a3', '1190', 'ASSET', { parentId: 'a1', normalBalance: 'CREDIT', blockedForPosting: true, activeTo: '2026-12-31' }),
  account('a4', '1200', 'ASSET', { isActive: false }),
];
const company = { name: 'Impact', legalName: 'Impact SAL', taxId: null, registrationNumber: null };

describe('chartDocument', () => {
  it('lists active accounts by type as a tree, with both names, normal balance and flags', () => {
    const doc = chartDocument(accounts, company, false);
    expect(doc.count).toBe(4);
    expect(doc.sections.map((s) => [s.type, s.title, s.rows.map((r) => `${r.depth}:${r.code}`)])).toEqual([
      ['ASSET', 'Assets', ['0:1000', '1:1100', '1:1190']], ['EXPENSE', 'Expenses', ['0:6000']],
    ]);
    const [parent, control, contra] = doc.sections[0]!.rows;
    expect(parent).toMatchObject({ heading: true, nameEn: '1000 en', nameAr: '1000 ع', normal: 'Debit', flags: [] });
    expect(control!.flags).toEqual(['Control', 'Reconcile', expect.stringContaining('USD')]);
    expect(contra!.normal).toBe('Credit');
    expect(contra!.flags).toEqual([expect.any(String), 'Blocked', expect.stringContaining('2026-12-31')]);
  });

  it('includes inactive accounts when asked, and links to the page', () => {
    const doc = chartDocument(accounts, company, true, 'ar');
    expect(doc.count).toBe(5);
    expect(doc.sections[0]!.rows.at(-1)).toMatchObject({ code: '1200', flags: [expect.any(String)] });
    expect(chartPrintHref(false)).toBe('/accounts/print');
    expect(chartPrintHref(true)).toBe('/accounts/print?inactive=1');
  });
});
