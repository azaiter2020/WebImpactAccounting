/**
 * Consolidation groups (API: /api/v1/consolidation/groups; PATCH .../:groupId
 * edits one or changes its status). Once a group has consolidation runs its
 * parent entity, currency and method are what those runs used, so they stay.
 * An inactive group keeps its history but takes no new members, runs or
 * intercompany entries.
 */

export type ConsolidationMethod = 'FULL' | 'PROPORTIONATE' | 'EQUITY';

export type Group = {
  id: string;
  parent_entity_id: string;
  name: string;
  functional_currency: string;
  consolidation_method: ConsolidationMethod;
  status: 'ACTIVE' | 'INACTIVE';
  /** Consolidation runs made for the group. */
  runs: number;
};

export type GroupForm = { name: string; parentEntityId: string; functionalCurrency: string; consolidationMethod: ConsolidationMethod };

export const METHOD_TEXT: Record<ConsolidationMethod, string> = { FULL: 'Full', PROPORTIONATE: 'Proportionate', EQUITY: 'Equity' };

type Fetch = typeof fetch;

const headers = (token: string, json = false): Record<string, string> => ({
  ...(json ? { 'Content-Type': 'application/json' } : {}),
  ...(token ? { Authorization: `Bearer ${token}` } : {}),
});

async function failure(response: Response, fallback: string): Promise<Error> {
  try {
    const body = await response.json();
    const message = body?.issues?.[0]?.message ?? body?.error;
    if (typeof message === 'string') return new Error(message);
  } catch {
    // Not JSON: use the fallback.
  }
  return new Error(fallback);
}

export async function listGroups(token: string, fetcher: Fetch = fetch): Promise<Group[]> {
  const response = await fetcher('/api/v1/consolidation/groups', { headers: headers(token), cache: 'no-store' });
  if (!response.ok) throw await failure(response, 'Unable to load the consolidation groups');
  return ((await response.json()).groups ?? []) as Group[];
}

export async function updateGroup(token: string, id: string, body: Record<string, unknown>, fetcher: Fetch = fetch): Promise<Group> {
  const response = await fetcher(`/api/v1/consolidation/groups/${encodeURIComponent(id)}`, {
    method: 'PATCH', headers: headers(token, true), body: JSON.stringify(body),
  });
  if (!response.ok) throw await failure(response, 'Unable to save the consolidation group');
  return response.json();
}

export function groupForm(group: Group): GroupForm {
  return {
    name: group.name,
    parentEntityId: group.parent_entity_id,
    functionalCurrency: group.functional_currency.trim(),
    consolidationMethod: group.consolidation_method,
  };
}

/** Why the parent, currency and method can't change, or null. */
export function groupLockReason(group: Group): string | null {
  if (group.runs === 0) return null;
  return `${group.runs === 1 ? 'A consolidation run uses' : `${group.runs} consolidation runs use`} this group: its parent entity, currency and method stay.`;
}

export function groupFormProblem(form: GroupForm): string | null {
  if (!form.name.trim()) return 'Give the group a name.';
  if (!form.parentEntityId) return 'Choose the parent entity.';
  if (!form.functionalCurrency) return 'Choose the currency.';
  return null;
}

/** Only what changed. */
export function groupUpdateRequest(form: GroupForm, group: Group): Record<string, unknown> {
  const before = groupForm(group);
  const changes: Record<string, unknown> = {};
  if (form.name.trim() !== before.name) changes['name'] = form.name.trim();
  if (form.parentEntityId !== before.parentEntityId) changes['parentEntityId'] = form.parentEntityId;
  if (form.functionalCurrency !== before.functionalCurrency) changes['functionalCurrency'] = form.functionalCurrency;
  if (form.consolidationMethod !== before.consolidationMethod) changes['consolidationMethod'] = form.consolidationMethod;
  return changes;
}
