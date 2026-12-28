/**
 * The printable item list: the entity's items as a master list to check or file, by code, with
 * category, type, unit, valuation method, standard cost, inventory account and whether it is in use.
 * Active items only unless asked for all. Worked out from GET items, item categories and accounts;
 * the page (app/inventory/items) only lays it out.
 */
import { formatAmount } from './amounts';
import { readApiError } from './api-error';
import type { Account } from './fx-revaluation';
import { translate, type Locale, type MessageKey } from './i18n';
import type { Item } from './inventory';
import type { PrintSeller } from './invoice-print';
import { categoryPath, type ItemCategory } from './item-categories';

type Fetch = typeof fetch;

export async function listItems(token: string, entityId: string, fetcher: Fetch = fetch): Promise<Item[]> {
  const response = await fetcher(`/api/v1/entities/${encodeURIComponent(entityId)}/items`, {
    headers: token ? { Authorization: `Bearer ${token}` } : {}, cache: 'no-store',
  });
  if (!response.ok) throw await readApiError(response, 'Unable to load the items');
  return (await response.json()).items ?? [];
}

const TYPES = ['STOCK', 'NON_STOCK', 'SERVICE'];
const VALUATIONS = ['WEIGHTED_AVERAGE', 'FIFO', 'STANDARD', 'LOT'];

export type ItemListRow = {
  key: string; code: string; name: string; otherName: string; category: string; type: string; unit: string;
  valuation: string; standardCost: string; account: string; missingAccount: boolean; active: boolean;
};
export type ItemListDocument = {
  company: { name: string; details: string[] }; asOf: string; all: boolean;
  rows: ItemListRow[]; inactive: number; noAccount: number;
};

const present = (value: string | null | undefined): value is string => !!value && value.trim() !== '';

export function itemListDocument(
  items: Item[], categories: ItemCategory[], accounts: Account[], company: PrintSeller, asOf: string, all: boolean, locale: Locale = 'en',
): ItemListDocument {
  const T = (key: MessageKey, params?: Record<string, string>) => translate(locale, key, params);
  const ar = locale === 'ar';
  const accountName = (id: string | null | undefined) => {
    const a = id ? accounts.find((x) => x.id === id) : undefined;
    return a ? `${a.code} ${ar && a.nameAr ? a.nameAr : a.nameEn}` : '';
  };
  const rows = items
    .filter((i) => all || i.is_active)
    .sort((a, b) => a.code.localeCompare(b.code))
    .map((i) => ({
      key: i.id, code: i.code,
      name: ar && present(i.name_ar) ? i.name_ar : i.name, otherName: ar ? (present(i.name_ar) ? i.name : '') : (i.name_ar ?? ''),
      category: i.category_id ? categoryPath(categories, i.category_id, locale) : '',
      type: TYPES.includes(i.item_type) ? T(`stk.type.${i.item_type}` as MessageKey) : i.item_type,
      unit: i.base_uom,
      valuation: i.item_type === 'STOCK' ? (VALUATIONS.includes(i.valuation_method) ? T(`stk.val.${i.valuation_method}` as MessageKey) : i.valuation_method) : '',
      standardCost: formatAmount(String(i.standard_cost)),
      account: i.item_type === 'STOCK' ? accountName(i.inventory_account_id) : '',
      missingAccount: i.item_type === 'STOCK' && !i.inventory_account_id,
      active: i.is_active,
    }));
  return {
    company: {
      name: company.legalName || company.name,
      details: [present(company.taxId) ? T('print.taxId', { value: company.taxId }) : null,
        present(company.registrationNumber) ? T('print.registration', { value: company.registrationNumber }) : null].filter(present),
    },
    asOf, all, rows,
    inactive: rows.filter((r) => !r.active).length,
    noAccount: items.filter((i) => (all || i.is_active) && i.item_type === 'STOCK' && !i.inventory_account_id).length,
  };
}

export const itemListHref = (all: boolean) => `/inventory/items${all ? '?all=1' : ''}`;
