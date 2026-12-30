import { describe, expect, it, vi } from 'vitest';
import {
  addMemberRequest, groupForm, groupFormProblem, groupLockReason, groupUpdateRequest, listGroups, listMembers, memberForm, memberFormProblem,
  memberUpdateRequest, methodLabel, newMemberForm, removeMember, updateGroup, type Group, type Member,
} from './consolidation';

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
    expect(groupFormProblem({ ...groupForm(group()), name: ' ' })?.text).toBe('Give the group a name.');
    expect(groupFormProblem({ ...groupForm(group()), parentEntityId: '' })?.text).toBe('Choose the parent entity.');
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

describe('consolidation group members', () => {
  const m: Member = {
    id: 'm1', legal_entity_id: 'e2', entity_name: 'Subsidiary', ownership_percentage: '60.000000', control_percentage: '51.500000',
    consolidation_method: 'FULL', is_active: true, is_parent: false,
  };

  it('fills the form and sends only what changed', () => {
    expect(memberForm(m)).toEqual({ legalEntityId: 'e2', ownershipPercentage: '60', controlPercentage: '51.5', consolidationMethod: 'FULL' });
    expect(memberUpdateRequest(memberForm(m), m)).toEqual({});
    expect(memberUpdateRequest({ ...memberForm(m), ownershipPercentage: '75.25', consolidationMethod: 'EQUITY' }, m))
      .toEqual({ ownershipPercentage: 75.25, consolidationMethod: 'EQUITY' });
  });

  it('checks the percentages', () => {
    expect(memberFormProblem(newMemberForm(), true)?.text).toBe('Choose the entity.');
    expect(memberFormProblem({ ...newMemberForm(), legalEntityId: 'e2' }, true)).toBeNull();
    expect(memberFormProblem({ ...memberForm(m), ownershipPercentage: '100.5' }, false)?.text).toBe('Ownership is a percentage from 0 to 100, with at most 6 decimals.');
    expect(memberFormProblem({ ...memberForm(m), controlPercentage: '-1' }, false)?.text).toBe('Control is a percentage from 0 to 100, with at most 6 decimals.');
    expect(addMemberRequest({ ...newMemberForm(), legalEntityId: 'e2', ownershipPercentage: '80' }))
      .toEqual({ legalEntityId: 'e2', ownershipPercentage: 80, controlPercentage: 100, consolidationMethod: 'FULL' });
  });

  it('calls the member routes and reports the API error', async () => {
    const fetcher = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ members: [m] }), { status: 200 }))
      .mockResolvedValueOnce(new Response(null, { status: 204 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ error: 'Subsidiary stays a member' }), { status: 409 }));
    expect(await listMembers('tok', 'g1', fetcher)).toEqual([m]);
    await removeMember('tok', 'g1', 'm1', fetcher);
    expect(fetcher).toHaveBeenLastCalledWith('/api/v1/consolidation/groups/g1/members/m1', expect.objectContaining({ method: 'DELETE' }));
    await expect(removeMember('tok', 'g1', 'm1', fetcher)).rejects.toThrow('Subsidiary stays a member');
  });
});

describe('in Arabic', () => {
  it('names methods and explains locks and form problems', () => {
    expect(methodLabel('EQUITY')).toBe('Equity');
    expect(methodLabel('EQUITY', 'ar')).toBe('حقوق الملكية');
    expect(methodLabel('ODD', 'ar')).toBe('ODD');
    expect(groupLockReason(group({ runs: 1 }), 'ar')).toMatch(/^تستخدم عملية توحيد واحدة/);
    expect(groupLockReason(group({ runs: 3 }), 'ar')).toContain('3');
    expect(groupFormProblem({ ...groupForm(group()), name: ' ' }, 'ar')?.text).toBe('أدخل اسماً للمجموعة.');
    expect(memberFormProblem(newMemberForm(), true, 'ar')?.text).toBe('اختر الكيان.');
  });
});
