import { describe, expect, it, vi } from 'vitest';
import {
  activeChoices, changedFields, createBody, departmentAndBelow, departmentChoices, emptyStructureForm, formFromItem, listStructure, sortItems,
  structureFormProblem, updateStructureItem, type StructureItem,
} from './structure';
import { listProjectTags, loadTagLists } from './structure';
import { describeTags } from './journals';

const dept = (id: string, parent: string | null, isActive = true, code: string | null = id.toUpperCase()): StructureItem =>
  ({ id, name: `Dept ${id}`, nameAr: null, code, departmentId: parent, isActive });

// group > treasury > payments; sales on its own; old retired.
const departments = [dept('group', null), dept('treasury', 'group'), dept('payments', 'treasury'), dept('sales', null), dept('old', null, false)];

describe('company structure', () => {
  it('finds a department and everything under it', () => {
    expect([...departmentAndBelow(departments, 'group')].sort()).toEqual(['group', 'payments', 'treasury']);
    expect([...departmentAndBelow(departments, 'payments')]).toEqual(['payments']);
  });

  it('offers a department only departments outside its own tree, and only active ones', () => {
    const treasury = departments[1]!;
    expect(departmentChoices('departments', departments, treasury).map((d) => d.id)).toEqual(['group', 'sales']);
    expect(departmentChoices('cost_centers', departments, null).map((d) => d.id)).toEqual(['group', 'treasury', 'payments', 'sales']);
    const onRetired = { ...dept('cc', 'old'), code: 'CC-1' };
    expect(departmentChoices('cost_centers', departments, onRetired).map((d) => d.id)).toContain('old');
    expect(departmentChoices('profit_centers', departments, null)).toEqual([]);
  });

  it('offers active items to tag a record with, and keeps the one it already has', () => {
    expect(activeChoices(departments, '').map((d) => d.id)).not.toContain('old');
    expect(activeChoices(departments, 'old').map((d) => d.id)).toContain('old');
  });

  it('checks the form before sending it', () => {
    const form = { ...emptyStructureForm(), name: 'Desk' };
    expect(structureFormProblem('cost_centers', form, departments, null)?.text).toBe('Give it a code.');
    expect(structureFormProblem('departments', form, departments, null)).toBeNull();
    expect(structureFormProblem('branches', { ...form, name: '  ' }, departments, null, 'ar')?.text).toBe('أدخل اسمًا.');
    expect(structureFormProblem('departments', { ...form, departmentId: 'payments' }, departments, departments[0]!)?.text)
      .toBe('A department cannot sit under itself or one of its own sub-departments.');
  });

  it('sends only what the kind takes and what changed', () => {
    const form = { name: ' Tripoli ', nameAr: 'طرابلس', code: 'X', departmentId: 'group' };
    expect(createBody('branches', form)).toEqual({ name: 'Tripoli', nameAr: 'طرابلس' });
    expect(createBody('cost_centers', form)).toEqual({ name: 'Tripoli', nameAr: 'طرابلس', code: 'X', departmentId: 'group' });
    expect(createBody('profit_centers', { ...form, nameAr: '' })).toEqual({ name: 'Tripoli', code: 'X' });

    const item: StructureItem = { id: 'c1', name: 'Desk', nameAr: null, code: 'CC-1', departmentId: 'group', isActive: true };
    expect(changedFields('cost_centers', item, formFromItem(item))).toEqual({});
    expect(changedFields('cost_centers', item, { ...formFromItem(item), nameAr: 'مكتب', departmentId: '' }))
      .toEqual({ nameAr: 'مكتب', departmentId: null });
    expect(changedFields('branches', { ...item, code: null }, { ...formFromItem(item), code: 'ignored', name: 'Front desk' })).toEqual({ name: 'Front desk' });
  });

  it('lists active ones first, then by code in number order', () => {
    const items = [dept('b', null, false, 'CC-2'), dept('c', null, true, 'CC-10'), dept('a', null, true, 'CC-2')];
    expect(sortItems(items).map((i) => i.id)).toEqual(['a', 'c', 'b']);
  });

  it('reads branches and dimensions from their routes and patches one', async () => {
    const fetcher = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ branches: [{ id: 'b1', name: 'Beirut', nameAr: 'بيروت', isActive: true, createdAt: 'x' }] })))
      .mockResolvedValueOnce(new Response(JSON.stringify({ items: [{ id: 'c1', name: 'Desk', nameAr: null, code: 'CC-1', departmentId: null, isActive: false }] })))
      .mockResolvedValueOnce(new Response(JSON.stringify({ error: 'Cost centre code CC-2 is already used' }), { status: 409 }));
    expect(await listStructure('tok', 'e1', 'branches', fetcher)).toEqual([{ id: 'b1', name: 'Beirut', nameAr: 'بيروت', code: null, departmentId: null, isActive: true }]);
    expect((await listStructure('tok', 'e1', 'cost_centers', fetcher))[0]).toMatchObject({ code: 'CC-1', isActive: false });
    expect(fetcher.mock.calls[1]![0]).toBe('/api/v1/entities/e1/cost_centers');
    await expect(updateStructureItem('tok', 'e1', 'cost_centers', 'c1', { code: 'CC-2' }, fetcher)).rejects.toThrow('Cost centre code CC-2 is already used');
    expect(fetcher.mock.calls[2]).toEqual(['/api/v1/entities/e1/cost_centers/c1', {
      method: 'PATCH', headers: { Authorization: 'Bearer tok', 'Content-Type': 'application/json' }, body: '{"code":"CC-2"}',
    }]);
  });
});

describe('projects as line tags', () => {
  const reply = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });
  const projects = { projects: [
    { id: 'p1', code: 'P1', name: 'Fit-out', name_ar: 'تجهيز', status: 'ACTIVE' },
    { id: 'p2', code: 'P2', name: 'Old job', name_ar: null, status: 'CLOSED' },
  ] };

  it('lists open projects as choosable and closed ones as retired', async () => {
    const fetcher = vi.fn().mockResolvedValue(reply(projects));
    const tags = await listProjectTags('tok', 'ent', fetcher);
    expect(fetcher).toHaveBeenCalledWith('/api/v1/entities/ent/project-costs', expect.anything());
    expect(tags.map((p) => [p.id, p.isActive])).toEqual([['p1', true], ['p2', false]]);
    expect(describeTags({ projectId: 'p1' }, { projects: tags }, 'ar', (k) => k)).toBe('projects: P1 تجهيز');
  });

  it('loads projects only for someone who may read them', async () => {
    const fetcher = vi.fn().mockImplementation(async (url: string) => reply(url.endsWith('/project-costs') ? projects : { items: [], branches: [] }));
    expect(Object.keys(await loadTagLists('tok', 'ent', { roles: [], permissions: ['projects.project.read'] }, fetcher))).toEqual(['projects']);
    expect(await loadTagLists('tok', 'ent', { roles: [], permissions: [] }, fetcher)).toEqual({});
  });
});
