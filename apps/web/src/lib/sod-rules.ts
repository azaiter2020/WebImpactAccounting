/**
 * Settings › Duty separation: permissions that one person (or one role) must not hold
 * all at once (API: /api/v1/sod-rules). A blocking rule is enforced by the database:
 * no role may be given that completes the combination. People and roles that already
 * hold it are listed as conflicts, for blocking and warning rules alike.
 */
import { hasMessage, readApiError } from './api-error';
import type { MessageKey, Translate } from './i18n';

type Fetch = typeof fetch;

export type SodSeverity = 'ERROR' | 'WARNING';
export type SodAppliesTo = 'USER' | 'ROLE' | 'BOTH';

export interface SodRule {
  id: string;
  name: string;
  description: string | null;
  permissions: string[];
  severity: SodSeverity;
  appliesTo: SodAppliesTo;
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
  conflicts: {
    users: Array<{ id: string; email: string; firstName: string; lastName: string }>;
    roles: Array<{ id: string; name: string; isSystem: boolean }>;
  };
}

export interface Permission { id: string; module: string; action: string; description: string | null }

export interface SodForm {
  name: string;
  description: string;
  permissions: string[];
  severity: SodSeverity;
  appliesTo: SodAppliesTo;
  isActive: boolean;
}

export type SodInput = Omit<SodForm, 'description'> & { description: string | null };

function headers(token: string, json = false): Record<string, string> {
  return { ...(json ? { 'Content-Type': 'application/json' } : {}), Authorization: `Bearer ${token}` };
}

async function send<T>(fetcher: Fetch, url: string, token: string, fallback: string, method = 'GET', body?: unknown): Promise<T> {
  const response = await fetcher(url, {
    method, headers: headers(token, body !== undefined), cache: 'no-store',
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  if (!response.ok) throw await readApiError(response, fallback);
  return response.status === 204 ? (undefined as T) : response.json();
}

const BASE = '/api/v1/sod-rules';
const one = (id: string) => `${BASE}/${encodeURIComponent(id)}`;

export const listSodRules = async (token: string, fetcher: Fetch = fetch) =>
  (await send<{ rules: SodRule[] }>(fetcher, BASE, token, 'Unable to load the rules')).rules;

/** Every permission a tenant member can hold, by module (platform permissions left out). */
export async function listTenantPermissions(token: string, fetcher: Fetch = fetch): Promise<Permission[]> {
  const { permissions } = await send<{ permissions: Permission[] }>(fetcher, '/api/v1/permissions', token, 'Unable to load the permissions');
  return permissions.filter((p) => p.module !== 'platform');
}

export const createSodRule = (token: string, input: SodInput, fetcher: Fetch = fetch) =>
  send<SodRule>(fetcher, BASE, token, 'Unable to add the rule', 'POST', input);

export const updateSodRule = (token: string, id: string, change: Partial<SodInput>, fetcher: Fetch = fetch) =>
  send<SodRule>(fetcher, one(id), token, 'Unable to change the rule', 'PATCH', change);

export const removeSodRule = (token: string, id: string, fetcher: Fetch = fetch) =>
  send<void>(fetcher, one(id), token, 'Unable to remove the rule', 'DELETE');

export const permissionName = (p: Pick<Permission, 'module' | 'action'>) => `${p.module}.${p.action}`;

/** What a permission lets someone do, in the user's language; the API's English words for one the screen does not know. */
export function permissionText(name: string, t: Translate, fallback: string | null = null): string | null {
  const key = `perm.${name}`;
  return hasMessage(key) ? t(key as MessageKey) : fallback;
}

export const newSodForm = (): SodForm => ({
  name: '', description: '', permissions: [], severity: 'ERROR', appliesTo: 'USER', isActive: true,
});

export const editSodForm = (rule: SodRule): SodForm => ({
  name: rule.name, description: rule.description ?? '', permissions: [...rule.permissions],
  severity: rule.severity, appliesTo: rule.appliesTo, isActive: rule.isActive,
});

export const sodInput = (form: SodForm): SodInput => ({
  ...form, name: form.name.trim(), description: form.description.trim() || null, permissions: [...new Set(form.permissions)].sort(),
});

/** Only what changed, so an unchanged rule sends nothing. */
export function sodChanges(rule: SodRule, form: SodForm): Partial<SodInput> {
  const next = sodInput(form);
  const change: Partial<SodInput> = {};
  if (next.name !== rule.name) change.name = next.name;
  if (next.description !== rule.description) change.description = next.description;
  if (next.permissions.join() !== [...rule.permissions].sort().join()) change.permissions = next.permissions;
  if (next.severity !== rule.severity) change.severity = next.severity;
  if (next.appliesTo !== rule.appliesTo) change.appliesTo = next.appliesTo;
  if (next.isActive !== rule.isActive) change.isActive = next.isActive;
  return change;
}

/** Why the form can't be saved yet, as an i18n key, or null. */
export function sodFormProblem(form: SodForm): 'sod.pv.name' | 'sod.pv.permissions' | null {
  if (!form.name.trim()) return 'sod.pv.name';
  if (new Set(form.permissions).size < 2) return 'sod.pv.permissions';
  return null;
}

/** Permissions grouped by module, each group and its permissions in name order, narrowed by a search. */
export function permissionGroups(
  permissions: Permission[], search = '', describe: (p: Permission) => string | null = (p) => p.description,
): Array<{ module: string; permissions: Permission[] }> {
  const words = search.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const groups = new Map<string, Permission[]>();
  for (const p of permissions) {
    const text = `${permissionName(p)} ${describe(p) ?? ''}`.toLowerCase();
    if (!words.every((w) => text.includes(w))) continue;
    groups.set(p.module, [...(groups.get(p.module) ?? []), p]);
  }
  return [...groups.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([module, list]) => ({ module, permissions: list.sort((a, b) => a.action.localeCompare(b.action)) }));
}

/** Whether anyone (or any role) holds every permission of the rule now. */
export const hasConflicts = (rule: SodRule) => rule.conflicts.users.length + rule.conflicts.roles.length > 0;

export interface SodConflict { id: string; name: string; severity: SodSeverity; permissions: string[] }

/** The active rules for people that one person holding all these roles would break, blocking ones first. */
export const checkSodRoles = async (token: string, roleIds: string[], fetcher: Fetch = fetch) =>
  (await send<{ conflicts: SodConflict[] }>(fetcher, `${BASE}/check`, token, 'Unable to check the roles', 'POST', { roleIds })).conflicts;
