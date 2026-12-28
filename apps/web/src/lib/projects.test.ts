import { describe, expect, it, vi } from 'vitest';
import { budgetUse, changeProject, changeProjectTask, createProjectTask, listProjectTasks, listProjectCosts, loadProjectLines, loadProjectProfit, projectName, projectProfitCsv, type ProjectProfit } from './projects';

const reply = (body: unknown, status = 200) => vi.fn(async () => new globalThis.Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } }));

describe('projects', () => {
  it('lists, adds and changes a project\'s tasks at their addresses', async () => {
    const list = reply({ tasks: [{ id: 't1', code: 'DES' }] });
    expect(await listProjectTasks('tok', 'e1', 'p1', list as unknown as typeof fetch)).toEqual([{ id: 't1', code: 'DES' }]);
    expect(String((list.mock.calls[0] as unknown[])[0])).toBe('/api/v1/entities/e1/projects/p1/tasks');
    const add = reply({ id: 't2' }, 201);
    await createProjectTask('tok', 'e1', 'p1', { code: 'BLD', name: 'Build', budgetAmount: '500' }, add as unknown as typeof fetch);
    const [, init] = add.mock.calls[0] as unknown as [string, { method: string; body: string }];
    expect(init).toMatchObject({ method: 'POST', body: JSON.stringify({ code: 'BLD', name: 'Build', budgetAmount: '500' }) });
    const change = reply({ id: 't2', status: 'CLOSED' });
    await changeProjectTask('tok', 'e1', 'p1', 't2', { status: 'CLOSED' }, change as unknown as typeof fetch);
    expect(String((change.mock.calls[0] as unknown[])[0])).toBe('/api/v1/entities/e1/projects/p1/tasks/t2');
    await expect(createProjectTask('tok', 'e1', 'p1', { code: 'BLD', name: 'B', budgetAmount: '0' }, reply({ error: 'x', code: 'project_task_code_taken' }, 409) as unknown as typeof fetch))
      .rejects.toMatchObject({ code: 'project_task_code_taken' });
  });

  it("loads one project's posted lines for the dates, and says why when refused", async () => {
    const fetcher = reply({ count: 0, max: 1000, lines: [] });
    await loadProjectLines('tok', 'e1', 'p/1', '2026-01-01', '2026-12-31', fetcher as unknown as typeof fetch);
    expect(String((fetcher.mock.calls[0] as unknown[])[0])).toBe('/api/v1/entities/e1/project-profit/p%2F1/lines?fromDate=2026-01-01&toDate=2026-12-31');
    await expect(loadProjectLines('tok', 'e1', 'p', '2026-01-01', '2026-12-31', reply({ error: 'Project not found', code: 'project_not_found' }, 404) as unknown as typeof fetch))
      .rejects.toMatchObject({ code: 'project_not_found' });
  });

  it('loads the project profit for the dates, and writes it as a spreadsheet', async () => {
    const report: ProjectProfit = {
      fromDate: '2026-01-01', toDate: '2026-12-31', currency: 'USD',
      projects: [{ projectId: 'p', code: 'FIT', name: 'Fit-out, phase 1', nameAr: 'تجهيز', status: 'ACTIVE', income: '900.0000', costs: '300.0000', profit: '600.0000', budget: '250.0000', costsToDate: '300.0000', budgetLeft: '-50.0000' }],
      totals: { income: '900.0000', costs: '300.0000', profit: '600.0000' },
    };
    const fetcher = reply(report);
    expect(await loadProjectProfit('tok', 'e1', '2026-01-01', '2026-12-31', fetcher as unknown as typeof fetch)).toEqual(report);
    expect(String((fetcher.mock.calls[0] as unknown[])[0])).toBe('/api/v1/entities/e1/project-profit?fromDate=2026-01-01&toDate=2026-12-31');
    const csv = projectProfitCsv(report, (k) => k, 'en').split('\r\n');
    expect(csv[1]).toBe('FIT,"Fit-out, phase 1",900.0000,300.0000,600.0000,250.0000,300.0000,-50.0000');
    expect(csv[2]).toBe('p4.sch.total,,900.0000,300.0000,600.0000,,,');
    expect(projectProfitCsv(report, (k) => k, 'ar').split('\r\n')[1]).toContain('تجهيز');
  });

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
