import { describe, expect, it, vi } from 'vitest';
import { budgetUse, changeProject, listProjectCosts, projectName } from './projects';

const reply = (body: unknown, status = 200) => vi.fn(async () => new globalThis.Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } }));

describe('projects', () => {
  it('works out what is left of the budget', () => {
    expect(budgetUse({ budget_amount: '1000.0000', actual_cost: '250.5' })).toEqual({ remaining: 749.5, usedPercent: 25 });
    expect(budgetUse({ budget_amount: '100', actual_cost: '130' })).toEqual({ remaining: -30, usedPercent: 130 });
    expect(budgetUse({ budget_amount: '0', actual_cost: '10' })).toEqual({ remaining: -10, usedPercent: null });
  });

  it('names the project in Arabic when it has an Arabic name', () => {
    expect(projectName({ name: 'Fit-out', name_ar: 'تجهيز' }, 'ar')).toBe('تجهيز');
    expect(projectName({ name: 'Fit-out', name_ar: null }, 'ar')).toBe('Fit-out');
    expect(projectName({ name: 'Fit-out', name_ar: 'تجهيز' }, 'en')).toBe('Fit-out');
  });

  it('lists a project costs and closes a project', async () => {
    const list = reply({ costs: [{ id: 'c1' }] });
    expect(await listProjectCosts('tok', 'e1', 'p1', list)).toEqual([{ id: 'c1' }]);
    expect(list).toHaveBeenCalledWith('/api/v1/entities/e1/projects/p1/costs', expect.objectContaining({ cache: 'no-store' }));
    const patch = reply({ id: 'p1', status: 'CLOSED' });
    await changeProject('tok', 'e1', 'p1', { status: 'CLOSED' }, patch);
    expect(patch).toHaveBeenCalledWith('/api/v1/entities/e1/projects/p1', expect.objectContaining({ method: 'PATCH', body: '{"status":"CLOSED"}' }));
  });

  it('passes on a refusal', async () => {
    await expect(changeProject('tok', 'e1', 'p1', { endDate: '2020-01-01' }, reply({ code: 'project_dates', error: 'A project cannot end before it starts' }, 422)))
      .rejects.toThrow('A project cannot end before it starts');
  });
});
