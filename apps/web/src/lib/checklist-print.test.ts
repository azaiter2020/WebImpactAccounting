import { describe, expect, it } from 'vitest';
import { checklistDocument, checklistPrintHref } from './checklist-print';
import type { Checklist, ChecklistStep, Period } from './periods';

const step = (number: number, code: string, status: ChecklistStep['status'], extra: Partial<ChecklistStep> = {}): ChecklistStep => ({
  number, code, kind: 'MANUAL', title: `${code} title`, description: `${code} description`, status, note: null, completedBy: null, completedAt: null, ...extra,
});
const checklist: Checklist = {
  periodId: 'p11', periodState: 'OPEN', editable: true, complete: false, remaining: 1,
  steps: [
    step(1, 'BANK_RECONCILIATION', 'DONE', { note: 'Both banks agree', completedBy: { id: 'u1', email: 'chief@x.test', name: 'Chief Accountant' }, completedAt: '2026-12-08T10:00:00.000Z' }),
    step(2, 'FX_REVALUATION', 'NOT_APPLICABLE', { note: 'USD only', completedBy: { id: 'u2', email: 'old@x.test' }, completedAt: '2026-12-09T10:00:00.000Z' }),
    step(3, 'TRIAL_BALANCE', 'PENDING', { kind: 'AUTOMATIC' }),
  ],
};
const period = { id: 'p11', periodNumber: 11, name: 'November', startDate: '2026-11-01', endDate: '2026-11-30', state: 'OPEN', fiscalYear: 2026 } as unknown as Period;
const company = { name: 'Impact', legalName: '', taxId: null, registrationNumber: null };

describe('checklistDocument', () => {
  it('lists each step with its status, note, who signed it off and the day', () => {
    const doc = checklistDocument(checklist, period, company);
    expect(doc).toMatchObject({ period: 'November', range: { from: '2026-11-01', to: '2026-11-30' }, fiscalYear: '2026', state: 'Open', progress: '2 of 3 steps complete', complete: false });
    expect(doc.rows.map((r) => [r.number, r.status, r.note, r.by, r.on, r.automatic])).toEqual([
      [1, 'DONE', 'Both banks agree', 'Chief Accountant', '2026-12-08', false],
      [2, 'NOT_APPLICABLE', 'USD only', 'old@x.test', '2026-12-09', false],
      [3, 'PENDING', '', '', '', true],
    ]);
    expect(doc.rows[0]!.title).toBe('BANK_RECONCILIATION title');
    expect(doc.signatures).toEqual(['valprint.sign.prepared', 'rordprint.approved']);
  });

  it('prints without the period details, in Arabic, and links to the page', () => {
    const doc = checklistDocument(checklist, null, company, 'ar');
    expect(doc.period).toBe('');
    expect(doc.range).toBeNull();
    expect(doc.rows[0]!.statusText).not.toBe('DONE');
    expect(checklistPrintHref('p 11')).toBe('/periods/checklist?id=p%2011');
  });
});
