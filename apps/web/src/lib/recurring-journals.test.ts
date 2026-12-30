import { describe, expect, it, vi } from 'vitest';
import {
  createRecurring, describeSchedule, newScheduleForm, recurringActions, recurringStep, scheduleProblem, templateForm, templateRequest,
  type RecurringJournal,
} from './recurring-journals';

const rent: RecurringJournal = {
  id: '11111111-1111-4111-8111-111111111111', code: 'RENT', name: 'Office rent', frequency: 'MONTHLY', dayOfMonth: 31,
  startDate: '2026-12-01', endDate: null, nextDate: '2027-01-31', status: 'ACTIVE', lastError: null,
  owner: { id: 'u', name: 'Preparer' }, version: 3, amount: '250.0000', upcoming: ['2027-01-31'], updatedAt: '2026-12-20T00:00:00Z',
  template: {
    transactionCurrency: 'USD', exchangeRate: '1', description: 'Monthly rent',
    lines: [
      { accountId: 'a-rent', debitFunc: '250.0000', currency: 'USD', exchangeRate: '1', description: 'Rent', costCenterId: 'cc-1' },
      { accountId: 'a-cash', creditFunc: '250.0000', currency: 'USD', exchangeRate: '1', description: 'Paid' },
    ],
  },
};

describe('recurring journals', () => {
  it('shows a template in the journal form and saves it back the same', () => {
    const form = templateForm(rent, 'USD');
    expect(form).toMatchObject({ accountingDate: '2027-01-31', description: 'Monthly rent', currency: 'USD' });
    expect(form.lines.map((l) => [l.accountId, l.debit, l.credit])).toEqual([['a-rent', '250', ''], ['a-cash', '', '250']]);
    expect(form.lines[0]!.dimensions.costCenterId).toBe('cc-1');
    const back = templateRequest(form, 'USD');
    expect(back).not.toHaveProperty('accountingDate');
    expect(back.lines[0]).toMatchObject({ accountId: 'a-rent', debitFunc: '250', costCenterId: 'cc-1' });
    expect(back.lines[1]).toMatchObject({ accountId: 'a-cash', creditFunc: '250' });
  });

  it('checks the schedule', () => {
    const s = { ...newScheduleForm('2026-12-20'), code: 'RENT', name: 'Rent' };
    expect(s.dayOfMonth).toBe('20');
    expect(scheduleProblem(s, '2026-12-01', true)).toBeNull();
    expect(scheduleProblem({ ...s, code: ' ' }, '2026-12-01', true)?.text).toMatch(/code/);
    expect(scheduleProblem({ ...s, code: ' ' }, '2026-12-01', false)).toBeNull();
    expect(scheduleProblem({ ...s, dayOfMonth: '32' }, '2026-12-01', true)?.text).toMatch(/1 to 31/);
    expect(scheduleProblem({ ...s, endDate: '2026-11-30' }, '2026-12-01', true)?.text).toMatch(/before/);
    expect(scheduleProblem({ ...s, name: '' }, '2026-12-01', true, 'ar')?.text).toBe('أدخل اسماً للقيد المتكرر.');
  });

  it('describes the schedule and what may be done', () => {
    expect(describeSchedule(rent)).toBe('Every month on day 31 (or the month\'s last day)');
    expect(describeSchedule({ frequency: 'QUARTERLY', dayOfMonth: 15 }, 'ar')).toBe('كل ربع سنة في اليوم 15');
    expect(recurringActions(rent, true)).toEqual(['run', 'pause']);
    expect(recurringActions({ status: 'PAUSED' }, true)).toEqual(['resume']);
    expect(recurringActions({ status: 'ENDED' }, true)).toEqual([]);
    expect(recurringActions(rent, false)).toEqual([]);
  });

  it('sends the version loaded with each step, and reads refusals', async () => {
    const fetcher = vi.fn(async () => new Response(JSON.stringify({ ...rent, occurrences: [] }))) as unknown as typeof fetch;
    await recurringStep('tok', 'e-1', rent, 'resume', { nextDate: '2027-02-28' }, fetcher);
    const [url, init] = (fetcher as unknown as { mock: { calls: [string, { body?: unknown }][] } }).mock.calls[0]!;
    expect(url).toBe(`/api/v1/entities/e-1/recurring-journals/${rent.id}/resume`);
    expect(JSON.parse(String(init.body))).toEqual({ expectedVersion: 3, nextDate: '2027-02-28' });
    const refused = (async () => new Response(JSON.stringify({ error: 'x', code: 'recurring_code_taken', details: { code: 'RENT' } }), { status: 409 })) as unknown as typeof fetch;
    await expect(createRecurring('tok', 'e-1', {
      code: 'RENT', name: 'x', frequency: 'MONTHLY', dayOfMonth: 1, startDate: '2026-12-01', endDate: null, template: rent.template,
    }, refused)).rejects.toMatchObject({ code: 'recurring_code_taken' });
  });
});
