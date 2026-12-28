/**
 * Item categories (API: /api/v1/entities/:id/item-categories): groups of items, one under another
 * if wished. Items take one when made or changed; a retired category takes no more.
 */
import { readApiError } from './api-error';
import type { Locale } from './i18n';

type Fetch = typeof fetch;

export type ItemCategory = { id: string; code: string; name: string; nameAr: string | null; parentId: string | null; isActive: boolean; items: number };
export type CategoryInput = { code: string; name: string; nameAr?: string; parentId?: string };
export type CategoryChange = { name?: string; nameAr?: string | null; parentId?: string | null; isActive?: boolean };

const root = (entityId: string) => `/api/v1/entities/${encodeURIComponent(entityId)}/item-categories`;

async function call<T>(fetcher: Fetch, url: string, token: string | null, method: string, body: unknown, fallback: string): Promise<T> {
  const response = await fetcher(url, {
    method,
    headers: { ...(body === undefined ? {} : { 'Content-Type': 'application/json' }), ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    cache: 'no-store',
  });
  if (!response.ok) throw await readApiError(response, fallback);
  return response.json() as Promise<T>;
}

export async function listCategories(token: string | null, entityId: string, fetcher: Fetch = fetch): Promise<ItemCategory[]> {
  return (await call<{ categories: ItemCategory[] }>(fetcher, root(entityId), token, 'GET', undefined, 'Unable to load the item categories')).categories;
}

export function createCategory(token: string | null, entityId: string, input: CategoryInput, fetcher: Fetch = fetch): Promise<ItemCategory> {
  return call(fetcher, root(entityId), token, 'POST', input, 'Unable to add the item category');
}

export function updateCategory(token: string | null, entityId: string, id: string, change: CategoryChange, fetcher: Fetch = fetch): Promise<ItemCategory> {
  return call(fetcher, `${root(entityId)}/${encodeURIComponent(id)}`, token, 'PATCH', change, 'Unable to change the item category');
}

/** A category's name in the language, with the categories above it: 'FOOD Food › CAKES Cakes'. */
export function categoryPath(categories: ItemCategory[], id: string | null | undefined, locale: Locale = 'en'): string {
  const byId = new Map(categories.map((c) => [c.id, c]));
  const parts: string[] = [];
  const seen = new Set<string>();
  for (let c = id ? byId.get(id) : undefined; c && !seen.has(c.id); c = c.parentId ? byId.get(c.parentId) : undefined) {
    seen.add(c.id);
    parts.unshift(`${c.code} ${locale === 'ar' && c.nameAr ? c.nameAr : c.name}`);
  }
  return parts.join(' › ');
}

/** The categories an item or sub-category may be put in: active ones, plus the one it has now. */
export function categoryChoices(categories: ItemCategory[], current: string | null | undefined): ItemCategory[] {
  return categories.filter((c) => c.isActive || c.id === current);
}

/** The categories a category may go under: not itself and not any under it. */
export function parentChoices(categories: ItemCategory[], id: string): ItemCategory[] {
  const under = new Set([id]);
  let grew = true;
  while (grew) {
    grew = false;
    for (const c of categories) if (c.parentId && under.has(c.parentId) && !under.has(c.id)) { under.add(c.id); grew = true; }
  }
  return categories.filter((c) => !under.has(c.id) && c.isActive);
}

/** Whether an item is in the category or one under it (for finding items by category). */
export function inCategory(categories: ItemCategory[], itemCategoryId: string | null | undefined, wanted: string): boolean {
  const byId = new Map(categories.map((c) => [c.id, c]));
  const seen = new Set<string>();
  for (let c = itemCategoryId ? byId.get(itemCategoryId) : undefined; c && !seen.has(c.id); c = c.parentId ? byId.get(c.parentId) : undefined) {
    if (c.id === wanted) return true;
    seen.add(c.id);
  }
  return false;
}
