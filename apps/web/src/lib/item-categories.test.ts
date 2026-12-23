import { describe, expect, it, vi } from 'vitest';
import { categoryChoices, categoryPath, createCategory, inCategory, listCategories, parentChoices, updateCategory, type ItemCategory } from './item-categories';

const cat = (id: string, code: string, parentId: string | null = null, isActive = true): ItemCategory => ({ id, code, name: code.toLowerCase(), nameAr: `ع${code}`, parentId, isActive, items: 0 });
const all = [cat('f', 'FOOD'), cat('c', 'CAKES', 'f'), cat('t', 'TARTS', 'c'), cat('o', 'OLD', null, false)];

describe('item categories', () => {
  it('names a category with those above it, in the language', () => {
    expect(categoryPath(all, 't')).toBe('FOOD food › CAKES cakes › TARTS tarts');
    expect(categoryPath(all, 'c', 'ar')).toBe('FOOD عFOOD › CAKES عCAKES');
    expect(categoryPath(all, null)).toBe('');
  });

  it('offers active categories (and the current one), and never a category under itself', () => {
    expect(categoryChoices(all, null).map((c) => c.code)).toEqual(['FOOD', 'CAKES', 'TARTS']);
    expect(categoryChoices(all, 'o').map((c) => c.code)).toContain('OLD');
    expect(parentChoices(all, 'f').map((c) => c.code)).toEqual([]);
    expect(parentChoices(all, 'c').map((c) => c.code)).toEqual(['FOOD']);
  });

  it('finds items in a category or any under it', () => {
    expect(inCategory(all, 't', 'f')).toBe(true);
    expect(inCategory(all, 'f', 't')).toBe(false);
    expect(inCategory(all, null, 'f')).toBe(false);
  });

  it('lists, adds and changes through the API', async () => {
    const fetcher = vi.fn(async () => new Response(JSON.stringify({ categories: [] }), { status: 200 }));
    await listCategories('tok', 'e1', fetcher as unknown as typeof fetch);
    await createCategory('tok', 'e1', { code: 'A', name: 'A' }, fetcher as unknown as typeof fetch);
    await updateCategory('tok', 'e1', 'c1', { isActive: false }, fetcher as unknown as typeof fetch);
    const calls = fetcher.mock.calls as unknown as Array<[string, { method: string; body?: string }]>;
    expect(calls.map(([url, init]) => [url, init.method])).toEqual([
      ['/api/v1/entities/e1/item-categories', 'GET'], ['/api/v1/entities/e1/item-categories', 'POST'], ['/api/v1/entities/e1/item-categories/c1', 'PATCH'],
    ]);
    expect(JSON.parse(calls[2]![1].body!)).toEqual({ isActive: false });
  });
});
