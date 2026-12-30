/**
 * The company's structure: branches, departments, cost centres and profit centres
 * (/entities/:entityId/branches, …/departments, …/cost_centers, …/profit_centers).
 * Each can be renamed and retired (inactive: no new postings name it, posted lines
 * keep it) or brought back; none is deleted, since journal lines refer to them.
 * A department can sit under another department; a cost centre under a department.
 */
import { readApiError, type ApiError } from './api-error';
import { can, type Access } from './access';
import type { Locale } from './i18n';
import { problemIn, type Problem } from './form-problem';

type Fetch = typeof fetch;

export type StructureKind = 'branches' | 'departments' | 'cost_centers' | 'profit_centers';
export const STRUCTURE_KINDS: readonly StructureKind[] = ['branches', 'departments', 'cost_centers', 'profit_centers'];

/** What each kind takes: a code (required or optional, or none), a department. */
export const KIND_RULES: Record<StructureKind, { code: 'none' | 'optional' | 'required'; department: boolean }> = {
  branches: { code: 'none', department: false },
  departments: { code: 'optional', department: true },
  cost_centers: { code: 'required', department: true },
  profit_centers: { code: 'required', department: false },
};

export type StructureItem = {
  id: string;
  name: string;
  nameAr: string | null;
  code: string | null;
  departmentId: string | null;
  isActive: boolean;
};

export type StructureForm = { name: string; nameAr: string; code: string; departmentId: string };

export const emptyStructureForm = (): StructureForm => ({ name: '', nameAr: '', code: '', departmentId: '' });

export const formFromItem = (item: StructureItem): StructureForm => ({
  name: item.name, nameAr: item.nameAr ?? '', code: item.code ?? '', departmentId: item.departmentId ?? '',
});

const PROBLEMS = {
  en: { name: 'Give it a name.', code: 'Give it a code.', self: 'A department cannot sit under itself or one of its own sub-departments.' },
  ar: { name: 'أدخل اسمًا.', code: 'أدخل رمزًا.', self: 'لا يمكن أن يتبع القسم نفسه أو أحد أقسامه الفرعية.' },
} as const;

/** The ids under a department (its sub-departments, theirs, …), the department itself included. */
export function departmentAndBelow(departments: StructureItem[], id: string): Set<string> {
  const below = new Set([id]);
  let grew = true;
  while (grew) {
    grew = false;
    for (const d of departments) {
      if (d.departmentId && below.has(d.departmentId) && !below.has(d.id)) { below.add(d.id); grew = true; }
    }
  }
  return below;
}

/** Departments the item can sit under: for a department, none of its own tree. */
export function departmentChoices(kind: StructureKind, departments: StructureItem[], editing: StructureItem | null): StructureItem[] {
  if (!KIND_RULES[kind].department) return [];
  const excluded = kind === 'departments' && editing ? departmentAndBelow(departments, editing.id) : new Set<string>();
  return departments.filter((d) => !excluded.has(d.id) && (d.isActive || d.id === editing?.departmentId));
}

/** Why the form can't be saved, or null. */
export function structureFormProblem(kind: StructureKind, form: StructureForm, departments: StructureItem[], editing: StructureItem | null, locale: Locale = 'en'): Problem | null {
  const text = PROBLEMS[locale];
  if (!form.name.trim()) return problemIn('name', text.name);
  if (KIND_RULES[kind].code === 'required' && !form.code.trim()) return problemIn('code', text.code);
  if (kind === 'departments' && editing && form.departmentId && departmentAndBelow(departments, editing.id).has(form.departmentId)) return problemIn('dept', text.self);
  return null;
}

/** The request body to create one. */
export function createBody(kind: StructureKind, form: StructureForm): Record<string, unknown> {
  const rules = KIND_RULES[kind];
  return {
    name: form.name.trim(),
    ...(form.nameAr.trim() ? { nameAr: form.nameAr.trim() } : {}),
    ...(rules.code !== 'none' && form.code.trim() ? { code: form.code.trim() } : {}),
    ...(rules.department && form.departmentId ? { departmentId: form.departmentId } : {}),
  };
}

/** Only what changed, for PATCH (empty: nothing to send). */
export function changedFields(kind: StructureKind, item: StructureItem, form: StructureForm): Record<string, unknown> {
  const rules = KIND_RULES[kind];
  const change: Record<string, unknown> = {};
  if (form.name.trim() !== item.name) change['name'] = form.name.trim();
  if ((form.nameAr.trim() || null) !== item.nameAr) change['nameAr'] = form.nameAr.trim() || null;
  if (rules.code !== 'none' && (form.code.trim() || null) !== item.code) change['code'] = form.code.trim() || null;
  if (rules.department && (form.departmentId || null) !== item.departmentId) change['departmentId'] = form.departmentId || null;
  return change;
}

/** The name in the locale (Arabic when there is one). */
export const itemName = (item: Pick<StructureItem, 'name' | 'nameAr'>, locale: Locale) => (locale === 'ar' && item.nameAr ? item.nameAr : item.name);

/** Active ones first, then by code (or name), as people look for them. */
export function sortItems(items: StructureItem[]): StructureItem[] {
  return [...items].sort((a, b) => Number(b.isActive) - Number(a.isActive)
    || (a.code ?? a.name).localeCompare(b.code ?? b.name, 'en', { numeric: true }));
}

/** What a record can be tagged with: the active items, and the one it already has even if retired since. */
export function activeChoices(items: StructureItem[], current: string): StructureItem[] {
  return sortItems(items.filter((i) => i.isActive || i.id === current));
}

/** The company's branches and dimensions, by kind; a kind the user may not read, or that failed to load, is left out. */
/** What a journal line can be tagged with: the company structure, and projects. */
export type TagKind = StructureKind | 'projects';
export type TagLists = Partial<Record<TagKind, StructureItem[]>>;

export async function loadTagLists(token: string, entityId: string, access: Access | null, fetcher: Fetch = fetch): Promise<TagLists> {
  const lists = await Promise.all(STRUCTURE_KINDS.map(async (kind) => {
    if (!can(access, kind === 'branches' ? 'readBranches' : 'readDimensions')) return null;
    try {
      return [kind, await listStructure(token, entityId, kind, fetcher)] as const;
    } catch {
      return null;
    }
  }));
  const projects = can(access, 'readProjects') ? await listProjectTags(token, entityId, fetcher).catch(() => null) : null;
  return Object.fromEntries([...lists, projects && (['projects', projects] as const)].filter((l) => l !== null));
}

/** An item as a picker or report shows it: its code (if any) and name. */
export const itemLabel = (item: StructureItem, locale: Locale) => [item.code, itemName(item, locale)].filter(Boolean).join(' ');

const base = (entityId: string, kind: StructureKind) => `/api/v1/entities/${encodeURIComponent(entityId)}/${kind}`;
const headers = (token: string | null, json = false): Record<string, string> => ({
  ...(token ? { Authorization: `Bearer ${token}` } : {}),
  ...(json ? { 'Content-Type': 'application/json' } : {}),
});

const failure = (response: Response, fallback: string): Promise<ApiError> => readApiError(response, fallback);

type Raw = { id: string; name: string; nameAr: string | null; code?: string | null; departmentId?: string | null; isActive: boolean };
const item = (r: Raw): StructureItem => ({
  id: r.id, name: r.name, nameAr: r.nameAr, code: r.code ?? null, departmentId: r.departmentId ?? null, isActive: r.isActive,
});

/** The company's projects as tags: open ones can be chosen, closed ones still named on old lines. */
export async function listProjectTags(token: string | null, entityId: string, fetcher: Fetch = fetch): Promise<StructureItem[]> {
  const response = await fetcher(`/api/v1/entities/${encodeURIComponent(entityId)}/project-costs`, { headers: headers(token) });
  if (!response.ok) throw await failure(response, 'The projects could not be loaded');
  const body = await response.json() as { projects: Array<{ id: string; code: string | null; name: string; name_ar: string | null; status: string }> };
  return body.projects.map((p) => ({ id: p.id, name: p.name, nameAr: p.name_ar, code: p.code, departmentId: null, isActive: p.status === 'ACTIVE' }));
}

export async function listStructure(token: string | null, entityId: string, kind: StructureKind, fetcher: Fetch = fetch): Promise<StructureItem[]> {
  const response = await fetcher(base(entityId, kind), { headers: headers(token) });
  if (!response.ok) throw await failure(response, 'The list could not be loaded');
  const body = await response.json();
  return ((kind === 'branches' ? body.branches : body.items) as Raw[]).map(item);
}

export async function createStructureItem(token: string | null, entityId: string, kind: StructureKind, body: Record<string, unknown>, fetcher: Fetch = fetch): Promise<void> {
  const response = await fetcher(base(entityId, kind), { method: 'POST', headers: headers(token, true), body: JSON.stringify(body) });
  if (!response.ok) throw await failure(response, 'It could not be added');
}

export async function updateStructureItem(
  token: string | null, entityId: string, kind: StructureKind, id: string, change: Record<string, unknown>, fetcher: Fetch = fetch
): Promise<void> {
  const response = await fetcher(`${base(entityId, kind)}/${encodeURIComponent(id)}`, { method: 'PATCH', headers: headers(token, true), body: JSON.stringify(change) });
  if (!response.ok) throw await failure(response, 'It could not be saved');
}
