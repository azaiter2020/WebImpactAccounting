import { describe, expect, it } from 'vitest';
import type { Item } from './inventory';
import { itemListDocument, itemListHref, listItems } from './item-list-print';

const item = (id: string, code: string, extra: Partial<Item> = {}): Item => ({
  id, code, name: `${code} name`, name_ar: null, item_type: 'STOCK', valuation_method: 'WEIGHTED_AVERAGE', standard_cost: '2.5', is_active: true, base_uom: 'kg',
  inventory_account_id: 'acc', category_id: null, ...extra,
});
const accounts = [{ id: 'acc', code: '1300', nameEn: 'Inventory', nameAr: 'المخزون', accountType: 'ASSET', isActive: true }];
const categories = [{ id: 'c1', code: 'RAW', name: 'Raw materials', nameAr: 'مواد أولية', parentId: null, isActive: true, items: 1 }];
const company = { name: 'Impact', legalName: '', taxId: null, registrationNumber: null };

describe('itemListDocument', () => {
  it('lists active items by code with their labels, leaving stock-only fields empty for services', () => {
    const doc = itemListDocument([
      item('2', 'B-2', { item_type: 'SERVICE', inventory_account_id: null }),
      item('1', 'A-1', { category_id: 'c1', name_ar: 'دقيق' }),
      item('3', 'C-3', { is_active: false }),
      item('4', 'D-4', { inventory_account_id: null }),
    ], categories, accounts, company, '2026-12-25', false);
    expect(doc.rows.map((r) => r.code)).toEqual(['A-1', 'B-2', 'D-4']);
    expect(doc.rows[0]).toMatchObject({ name: 'A-1 name', otherName: 'دقيق', category: 'RAW Raw materials', type: 'Stock', valuation: 'Weighted average', standardCost: '2.50', account: '1300 Inventory', active: true });
    expect(doc.rows[1]).toMatchObject({ type: 'Service', valuation: '', account: '', missingAccount: false });
    expect(doc.rows[2]).toMatchObject({ account: '', missingAccount: true });
    expect(doc).toMatchObject({ inactive: 0, noAccount: 1, all: false });
  });

  it('includes inactive items when asked and shows Arabic names first in Arabic', () => {
    const doc = itemListDocument([item('1', 'A-1', { name_ar: 'دقيق' }), item('3', 'C-3', { is_active: false })], categories, accounts, company, '2026-12-25', true, 'ar');
    expect(doc.rows.map((r) => [r.code, r.name, r.otherName])).toEqual([['A-1', 'دقيق', 'A-1 name'], ['C-3', 'C-3 name', '']]);
    expect(doc.rows[0]!.account).toBe('1300 المخزون');
    expect(doc.inactive).toBe(1);
  });

  it('links to the page and reads the items', async () => {
    expect(itemListHref(false)).toBe('/inventory/items');
    expect(itemListHref(true)).toBe('/inventory/items?all=1');
    const fetcher = (async () => new Response(JSON.stringify({ items: [item('1', 'A-1')] }))) as unknown as typeof fetch;
    expect((await listItems('t', 'e', fetcher)).map((i) => i.code)).toEqual(['A-1']);
  });
});
