import { describe, expect, it, vi } from 'vitest';
import { groupForm, groupFormProblem, groupLockReason, groupUpdateRequest, listGroups, updateGroup, type Group } from './consolidation';

const group = (over: Partial<Group> = {}): Group => ({
  id: 'g1', parent_entity_id: 'e1', name: 'Holding', functional_currency: 'USD', consolidation_method: 'FULL', status: 'ACTIVE', runs: 0, ...over,
});

describe('consolidation groups', () => {
  it('sends only what changed', () => {
    const g = group();
    expect(groupUpdateRequest(groupForm(g), g)).toEqual({});
    expect(groupUpdateRequest({ ...groupForm(g), name: ' Holding group ', consolidationMethod: 'EQUITY', functionalCurrency: 'EUR' }, g))
      .toEqual({ name: 'Holding group', consolidationMethod: 'EQUITY', functionalCurrency: 'EUR' });
  });

  it('says what stops the form', () => {
    expect(groupFormProblem(groupForm(group()))).toBeNull();
    expect(groupFormProblem({ ...groupForm(group()), name: ' ' })).toBe('Give the group a name.');
    expect(groupFormProblem({ ...groupForm(group()), parentEntityId: '' })).toBe('Choose the parent entity.');
  });

  it('explains why a group with runs keeps its parent, currency and method', () => {
    expect(groupLockReason(group())).toBeNull();
    expect(groupLockReason(group({ runs: 1 }))).toBe('A consolidation run uses this group: its parent entity, currency and method stay.');
    expect(groupLockReason(group({ runs: 3 }))).toBe('3 consolidation runs use this group: its parent entity, currency and method stay.');
  });

  it('lists and patches groups, reporting the API error', async () => {
    const fetcher = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ groups: [group()] }), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify(group({ status: 'INACTIVE' })), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ error: 'Not a currency this company uses: EUR' }), { status: 400 }));
    expect(await listGroups('tok', fetcher)).toHaveLength(1);
    expect((await updateGroup('tok', 'g1', { status: 'INACTIVE' }, fetcher)).status).toBe('INACTIVE');
    expect(fetcher).toHaveBeenLastCalledWith('/api/v1/consolidation/groups/g1', expect.objectContaining({ method: 'PATCH' }));
    await expect(updateGroup('tok', 'g1', { status: 'ACTIVE' }, fetcher)).rejects.toThrow('Not a currency this company uses: EUR');
  });
});
