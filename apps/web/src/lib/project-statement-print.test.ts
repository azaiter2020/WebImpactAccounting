import { describe, expect, it } from 'vitest';
import { projectStatementDocument, projectStatementHref, statementComplete } from './project-statement-print';
import type { ProjectLines, ProjectProfitRow } from './projects';

const line = (n: number, type: 'REVENUE' | 'EXPENSE', debit: string, credit: string, source = 'MANUAL'): ProjectLines['lines'][number] => ({
  journalId: `j${n}`, journalNumber: `JV-${n}`, source, accountingDate: `2026-03-0${n}`, lineNumber: 1,
  accountCode: type === 'REVENUE' ? '7011' : '6011', accountNameEn: type === 'REVENUE' ? 'Sales' : 'Purchases', accountNameAr: type === 'REVENUE' ? 'المبيعات' : null,
  accountType: type, description: n === 1 ? 'Phase 1' : null, debit, credit,
});
const data: ProjectLines = {
  fromDate: '2026-01-01', toDate: '2026-12-25', currency: 'USD ', count: 4, max: 500,
  project: { projectId: 'p', code: 'PRJ-1', name: 'Fit-out', nameAr: 'تجهيز' },
  lines: [line(1, 'REVENUE', '0', '1000.5000'), line(2, 'REVENUE', '100.0000', '0'), line(3, 'EXPENSE', '400.0000', '0'), line(4, 'EXPENSE', '0', '50.2500')],
};
const row: ProjectProfitRow = {
  projectId: 'p', code: 'PRJ-1', name: 'Fit-out', nameAr: null, status: 'CLOSED',
  income: '900.5000', costs: '349.7500', profit: '550.7500', budget: '0', costsToDate: '349.7500', budgetLeft: '-349.7500',
};
const company = { name: 'Impact', legalName: '', taxId: null, registrationNumber: 'R-9' };

describe('projectStatementDocument', () => {
  it('splits the posted lines into income and costs with subtotals and the profit', () => {
    const doc = projectStatementDocument(data, row, company);
    expect(doc).toMatchObject({ project: 'PRJ-1 Fit-out', closed: true, currency: 'USD', profit: '550.75', fromDate: '2026-01-01', toDate: '2026-12-25' });
    expect(doc.company.details).toEqual(['Registration number: R-9']);
    const [income, costs] = doc.sections;
    expect(income.lines.map((l) => l.amount)).toEqual(['1,000.50', '-100.00']);
    expect(income.total).toBe('900.50');
    expect(costs.lines.map((l) => l.amount)).toEqual(['400.00', '-50.25']);
    expect(costs.total).toBe('349.75');
    expect(income.lines[0]).toEqual({ key: 'j1-1', date: '2026-03-01', journal: 'JV-1', source: null, account: '7011 Sales', description: 'Phase 1', amount: '1,000.50' });
  });

  it('shows the budget as a dash when there is none, and no summary without a row', () => {
    const doc = projectStatementDocument(data, row, company);
    expect(doc.summary?.map((s) => s.value)).toEqual(['900.50', '349.75', '550.75', '—', '349.75', '—']);
    expect(projectStatementDocument(data, null, company).summary).toBeNull();
  });

  it('uses Arabic names, labels the source and links to the page', () => {
    const doc = projectStatementDocument({ ...data, lines: [line(1, 'REVENUE', '0', '10', 'AR_INVOICE')] }, row, company, 'ar');
    expect(doc.project).toBe('PRJ-1 تجهيز');
    expect(doc.sections[0].lines[0]!.account).toBe('7011 المبيعات');
    expect(doc.sections[0].lines[0]!.source).not.toBeNull();
    expect(projectStatementHref('p 1', '2026-01-01', '2026-12-25')).toBe('/phase4/project-statement?id=p%201&from=2026-01-01&to=2026-12-25');
  });

  it('knows a list the server cut short', () => {
    expect(statementComplete(data)).toBe(true);
    expect(statementComplete({ ...data, count: 600 })).toBe(false);
  });
});
