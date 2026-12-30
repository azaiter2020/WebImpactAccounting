/**
 * Consolidation groups (API: /api/v1/consolidation/groups; PATCH .../:groupId
 * edits one or changes its status). Once a group has consolidation runs its
 * parent entity, currency and method are what those runs used, so they stay.
 * An inactive group keeps its history but takes no new members, runs or
 * intercompany entries.
 */
import { readApiError } from './api-error';
import { translate, type Locale } from './i18n';
import { problemIn, type Problem } from './form-problem';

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
export const METHODS = Object.keys(METHOD_TEXT) as ConsolidationMethod[];

/** A consolidation method's name; an unknown one as given. */
export function methodLabel(method: string, locale: Locale = 'en'): string {
  return Object.hasOwn(METHOD_TEXT, method) ? translate(locale, `grp.method.${method as ConsolidationMethod}`) : method;
}

type Fetch = typeof fetch;

const headers = (token: string, json = false): Record<string, string> => ({
  ...(json ? { 'Content-Type': 'application/json' } : {}),
  ...(token ? { Authorization: `Bearer ${token}` } : {}),
});

const failure = (response: Response, fallback: string): Promise<Error> => readApiError(response, fallback);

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
export function groupLockReason(group: Group, locale: Locale = 'en'): string | null {
  if (group.runs === 0) return null;
  return group.runs === 1 ? translate(locale, 'grp.lockOne') : translate(locale, 'grp.lockMany', { n: group.runs });
}

export function groupFormProblem(form: GroupForm, locale: Locale = 'en'): Problem | null {
  if (!form.name.trim()) return problemIn('name', translate(locale, 'grp.pv.name'));
  if (!form.parentEntityId) return problemIn('parent', translate(locale, 'grp.pv.parent'));
  if (!form.functionalCurrency) return problemIn('currency', translate(locale, 'grp.pv.currency'));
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

// ---------- Members ----------

export type Member = {
  id: string;
  legal_entity_id: string;
  entity_name: string;
  ownership_percentage: string;
  control_percentage: string;
  consolidation_method: ConsolidationMethod;
  is_active: boolean;
  /** The group's parent entity. */
  is_parent: boolean;
};

export type MemberForm = { legalEntityId: string; ownershipPercentage: string; controlPercentage: string; consolidationMethod: ConsolidationMethod };

const membersUrl = (groupId: string, memberId?: string) =>
  `/api/v1/consolidation/groups/${encodeURIComponent(groupId)}/members${memberId ? `/${encodeURIComponent(memberId)}` : ''}`;

export async function listMembers(token: string, groupId: string, fetcher: Fetch = fetch): Promise<Member[]> {
  const response = await fetcher(membersUrl(groupId), { headers: headers(token), cache: 'no-store' });
  if (!response.ok) throw await failure(response, 'Unable to load the members');
  return ((await response.json()).members ?? []) as Member[];
}

export async function addMember(token: string, groupId: string, body: Record<string, unknown>, fetcher: Fetch = fetch): Promise<void> {
  const response = await fetcher(membersUrl(groupId), { method: 'POST', headers: headers(token, true), body: JSON.stringify(body) });
  if (!response.ok) throw await failure(response, 'Unable to add the member');
}

export async function updateMember(token: string, groupId: string, memberId: string, body: Record<string, unknown>, fetcher: Fetch = fetch): Promise<Member> {
  const response = await fetcher(membersUrl(groupId, memberId), { method: 'PATCH', headers: headers(token, true), body: JSON.stringify(body) });
  if (!response.ok) throw await failure(response, 'Unable to save the member');
  return response.json();
}

export async function removeMember(token: string, groupId: string, memberId: string, fetcher: Fetch = fetch): Promise<void> {
  const response = await fetcher(membersUrl(groupId, memberId), { method: 'DELETE', headers: headers(token) });
  if (!response.ok) throw await failure(response, 'Unable to remove the member');
}

/** A stored percentage as typed text ('60.000000' -> '60'). */
const plainPercent = (value: string) => (value.includes('.') ? value.replace(/0+$/, '').replace(/\.$/, '') : value);

export const newMemberForm = (): MemberForm => ({ legalEntityId: '', ownershipPercentage: '100', controlPercentage: '100', consolidationMethod: 'FULL' });

export function memberForm(member: Member): MemberForm {
  return {
    legalEntityId: member.legal_entity_id,
    ownershipPercentage: plainPercent(member.ownership_percentage),
    controlPercentage: plainPercent(member.control_percentage),
    consolidationMethod: member.consolidation_method,
  };
}

const percent = (text: string) => {
  const trimmed = text.trim();
  if (!/^\d+(\.\d{1,6})?$/.test(trimmed)) return null;
  const value = Number(trimmed);
  return value <= 100 ? value : null;
};

export function memberFormProblem(form: MemberForm, adding: boolean, locale: Locale = 'en'): Problem | null {
  if (adding && !form.legalEntityId) return problemIn('entity', translate(locale, 'grp.pv.entity'));
  if (percent(form.ownershipPercentage) === null) return problemIn('ownership', translate(locale, 'grp.pv.ownership'));
  if (percent(form.controlPercentage) === null) return problemIn('control', translate(locale, 'grp.pv.control'));
  return null;
}

export function addMemberRequest(form: MemberForm) {
  return {
    legalEntityId: form.legalEntityId,
    ownershipPercentage: percent(form.ownershipPercentage)!,
    controlPercentage: percent(form.controlPercentage)!,
    consolidationMethod: form.consolidationMethod,
  };
}

/** Only what changed. */
export function memberUpdateRequest(form: MemberForm, member: Member): Record<string, unknown> {
  const before = memberForm(member);
  const changes: Record<string, unknown> = {};
  if (percent(form.ownershipPercentage) !== percent(before.ownershipPercentage)) changes['ownershipPercentage'] = percent(form.ownershipPercentage);
  if (percent(form.controlPercentage) !== percent(before.controlPercentage)) changes['controlPercentage'] = percent(form.controlPercentage);
  if (form.consolidationMethod !== before.consolidationMethod) changes['consolidationMethod'] = form.consolidationMethod;
  return changes;
}
