/**
 * The chart of accounts of a legal entity (API: /api/v1/entities/:entityId/accounts).
 * An account's code, type, normal balance and currency are fixed once created;
 * its names, parent, dates, flags and reporting classifications can change.
 */

import { MESSAGES, translate, type Locale, type MessageKey } from './i18n';

export const ACCOUNT_TYPES = ['ASSET', 'LIABILITY', 'EQUITY', 'REVENUE', 'EXPENSE'] as const;
export type AccountType = (typeof ACCOUNT_TYPES)[number];
export type NormalBalance = 'DEBIT' | 'CREDIT';

export const TYPE_LABELS: Record<AccountType, string> = {
  ASSET: 'Asset', LIABILITY: 'Liability', EQUITY: 'Equity', REVENUE: 'Revenue', EXPENSE: 'Expense',
};
export const TYPE_PLURALS: Record<AccountType, string> = {
  ASSET: 'Assets', LIABILITY: 'Liabilities', EQUITY: 'Equity', REVENUE: 'Revenue', EXPENSE: 'Expenses',
};

/** An account type's name, one account (Asset) or the group (Assets), in the language. */
export const typeLabel = (type: AccountType, locale: Locale = 'en') => translate(locale, `acc.type.${type}`);
export const typePlural = (type: AccountType, locale: Locale = 'en') => translate(locale, `acc.types.${type}`);
/** A reporting classification's field name in the language. */
export const classificationTitle = (field: Classification, locale: Locale = 'en') => translate(locale, `acc.field.${field}`);

/** The usual side an account type grows on. Contra accounts (e.g. depreciation) take the other. */
export function defaultNormalBalance(type: AccountType): NormalBalance {
  return type === 'ASSET' || type === 'EXPENSE' ? 'DEBIT' : 'CREDIT';
}

export type Account = {
  id: string;
  code: string;
  nameEn: string;
  nameAr: string;
  accountType: AccountType;
  normalBalance: NormalBalance;
  isControlAccount: boolean;
  isActive: boolean;
  activeFrom: string;
  activeTo: string | null;
  parentId: string | null;
  /** Older APIs leave the next four out. */
  blockedForPosting?: boolean;
  reconciliationRequired?: boolean;
  currencyRestriction?: string | null;
  sortOrder?: number;
  balanceSheetClassification: string | null;
  plClassification: string | null;
  cashFlowClassification: string | null;
  ociClassification: string | null;
};

export type Classification = 'balanceSheetClassification' | 'plClassification' | 'cashFlowClassification' | 'ociClassification';
type Option = { value: string; label: string };

const BALANCE_SHEET: Option[] = [{ value: 'CURRENT', label: 'Current' }, { value: 'NON_CURRENT', label: 'Non-current' }];
const INCOME: Option[] = [
  { value: 'REVENUE', label: 'Revenue' }, { value: 'OTHER_INCOME', label: 'Other income' }, { value: 'FINANCE_INCOME', label: 'Finance income' },
];
const EXPENSES: Option[] = [
  { value: 'COST_OF_SALES', label: 'Cost of sales' }, { value: 'DISTRIBUTION', label: 'Distribution costs' },
  { value: 'ADMINISTRATIVE', label: 'Administrative expenses' }, { value: 'OTHER_EXPENSES', label: 'Other expenses' },
  { value: 'FINANCE_COSTS', label: 'Finance costs' }, { value: 'INCOME_TAX', label: 'Income tax' },
];
const CASH_FLOW: Option[] = [
  { value: 'OPERATING', label: 'Operating' }, { value: 'INVESTING', label: 'Investing' }, { value: 'FINANCING', label: 'Financing' },
];
const OCI: Option[] = [
  { value: 'NOT_RECLASSIFIED', label: 'OCI, not reclassified to profit' }, { value: 'MAY_BE_RECLASSIFIED', label: 'OCI, may be reclassified to profit' },
];

export const CLASSIFICATION_LABELS: Record<Classification, string> = {
  balanceSheetClassification: 'Current / non-current',
  plClassification: 'Profit and loss line',
  cashFlowClassification: 'Cash flow',
  ociClassification: 'Other comprehensive income',
};

/** The reporting classifications an account type takes, with their choices (the server refuses others), labelled in the language. */
export function classificationOptions(type: AccountType, locale: Locale = 'en'): Partial<Record<Classification, Option[]>> {
  const options = englishClassificationOptions(type);
  if (locale === 'en') return options;
  return Object.fromEntries(Object.entries(options).map(([field, list]) => [
    field, list!.map((o) => ({ value: o.value, label: translate(locale, `acc.cls.${o.value}` as MessageKey) })),
  ])) as Partial<Record<Classification, Option[]>>;
}

function englishClassificationOptions(type: AccountType): Partial<Record<Classification, Option[]>> {
  switch (type) {
    case 'ASSET': return { balanceSheetClassification: BALANCE_SHEET, cashFlowClassification: [{ value: 'CASH', label: 'Cash and cash equivalents' }, ...CASH_FLOW] };
    case 'LIABILITY': return { balanceSheetClassification: BALANCE_SHEET, cashFlowClassification: CASH_FLOW };
    case 'EQUITY': return { cashFlowClassification: CASH_FLOW, ociClassification: OCI };
    case 'REVENUE': return { plClassification: INCOME, cashFlowClassification: CASH_FLOW };
    case 'EXPENSE': return { plClassification: EXPENSES, cashFlowClassification: CASH_FLOW };
  }
}

/** The label of a classification value, for the list, in the language. */
export function classificationLabel(value: string | null, locale: Locale = 'en'): string | null {
  if (!value) return null;
  if (locale !== 'en') {
    const key = `acc.cls.${value}`;
    return Object.hasOwn(MESSAGES.en, key) ? translate(locale, key as MessageKey) : value;
  }
  const all = [...BALANCE_SHEET, ...INCOME, ...EXPENSES, ...CASH_FLOW, ...OCI, { value: 'CASH', label: 'Cash and cash equivalents' }];
  return all.find((o) => o.value === value)?.label ?? value;
}

/**
 * Account codes in chart order: digit by digit, as the reports sort them, so a
 * prefix comes first and its sub-codes follow (1, 10, 101, 2; 40, 409, 41).
 * Same-length codes, as in the IFRS template, order as numbers anyway.
 */
export const compareCodes = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

export type TreeRow = { account: Account; depth: number; hasChildren: boolean; matches: boolean };

/**
 * The accounts as an indented tree: each under its parent, siblings by code. With a
 * search, the accounts whose code or names contain it, plus their parents for context
 * (`matches` false). An account whose parent is not in the list sits at the top.
 */
export function accountTree(accounts: Account[], search = ''): TreeRow[] {
  const byId = new Map(accounts.map((a) => [a.id, a]));
  const children = new Map<string | null, Account[]>();
  for (const account of accounts) {
    const parent = account.parentId && byId.has(account.parentId) ? account.parentId : null;
    children.set(parent, [...(children.get(parent) ?? []), account]);
  }
  for (const list of children.values()) list.sort((a, b) => compareCodes(a.code, b.code));

  const term = search.trim().toLowerCase();
  const matches = (a: Account) => !term || [a.code, a.nameEn, a.nameAr].some((text) => text.toLowerCase().includes(term));
  // Show an account when it or one of its sub-accounts matches.
  const shown = new Set<string>();
  for (const account of accounts) {
    if (!matches(account)) continue;
    for (let at: Account | undefined = account; at && !shown.has(at.id); at = at.parentId ? byId.get(at.parentId) : undefined) shown.add(at.id);
  }

  const rows: TreeRow[] = [];
  const visit = (parent: string | null, depth: number, seen: Set<string>) => {
    for (const account of children.get(parent) ?? []) {
      if (!shown.has(account.id) || seen.has(account.id)) continue;
      const kids = children.get(account.id) ?? [];
      rows.push({ account, depth, hasChildren: kids.length > 0, matches: matches(account) });
      visit(account.id, depth + 1, new Set(seen).add(account.id));
    }
  };
  visit(null, 0, new Set());
  return rows;
}

/** The accounts an account may sit under: same type, not itself and not one of its own sub-accounts. */
export function parentChoices(accounts: Account[], type: AccountType, accountId?: string): Account[] {
  const below = new Set<string>();
  if (accountId) {
    below.add(accountId);
    let grew = true;
    while (grew) {
      grew = false;
      for (const a of accounts) {
        if (a.parentId && below.has(a.parentId) && !below.has(a.id)) { below.add(a.id); grew = true; }
      }
    }
  }
  return accounts
    .filter((a) => a.accountType === type && !below.has(a.id))
    .sort((a, b) => compareCodes(a.code, b.code));
}

export type NewAccountForm = {
  code: string;
  name: string;
  nameAr: string;
  accountType: AccountType;
  normalBalance: NormalBalance;
  parentId: string;
  activeFrom: string;
  currencyRestriction: string;
  isControlAccount: boolean;
  reconciliationRequired: boolean;
  balanceSheetClassification: string;
  plClassification: string;
  cashFlowClassification: string;
  ociClassification: string;
};

export function newAccountForm(today: string, accountType: AccountType = 'ASSET'): NewAccountForm {
  return {
    code: '', name: '', nameAr: '', accountType, normalBalance: defaultNormalBalance(accountType), parentId: '',
    activeFrom: today, currencyRestriction: '', isControlAccount: false, reconciliationRequired: false,
    balanceSheetClassification: '', plClassification: '', cashFlowClassification: '', ociClassification: '',
  };
}

/** What stops the form from being sent, or null. Mirrors the server's own checks. */
export function newAccountProblem(form: NewAccountForm, accounts: Account[], locale: Locale = 'en'): string | null {
  const code = form.code.trim();
  if (!code) return translate(locale, 'acc.problem.code');
  if (code.length > 50) return translate(locale, 'acc.problem.codeLong');
  if (accounts.some((a) => a.code === code)) return translate(locale, 'acc.problem.exists', { code });
  if (!form.name.trim()) return translate(locale, 'acc.problem.name');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(form.activeFrom)) return translate(locale, 'acc.problem.from');
  if (form.parentId && !parentChoices(accounts, form.accountType).some((a) => a.id === form.parentId)) {
    const type = typeLabel(form.accountType, locale);
    return translate(locale, 'acc.problem.parent', { type: locale === 'en' ? type.toLowerCase() : type });
  }
  return null;
}

/** The create request: blank optional fields left out, the Arabic name falling back to the English one. */
export function newAccountInput(form: NewAccountForm): Record<string, unknown> {
  const options = classificationOptions(form.accountType);
  const input: Record<string, unknown> = {
    code: form.code.trim(),
    name: form.name.trim(),
    nameAr: form.nameAr.trim() || form.name.trim(),
    accountType: form.accountType,
    normalBalance: form.normalBalance,
    activeFrom: form.activeFrom,
    isControlAccount: form.isControlAccount,
    reconciliationRequired: form.reconciliationRequired,
  };
  if (form.parentId) input['parentId'] = form.parentId;
  if (form.currencyRestriction) input['currencyRestriction'] = form.currencyRestriction;
  for (const field of Object.keys(options) as Classification[]) {
    if (form[field]) input[field] = form[field];
  }
  return input;
}

export type AccountEdit = {
  name: string;
  nameAr: string;
  parentId: string;
  isActive: boolean;
  activeTo: string;
  blockedForPosting: boolean;
  reconciliationRequired: boolean;
  balanceSheetClassification: string;
  plClassification: string;
  cashFlowClassification: string;
  ociClassification: string;
};

export function accountEdit(account: Account): AccountEdit {
  return {
    name: account.nameEn,
    nameAr: account.nameAr,
    parentId: account.parentId ?? '',
    isActive: account.isActive,
    activeTo: account.activeTo ?? '',
    blockedForPosting: account.blockedForPosting ?? false,
    reconciliationRequired: account.reconciliationRequired ?? false,
    balanceSheetClassification: account.balanceSheetClassification ?? '',
    plClassification: account.plClassification ?? '',
    cashFlowClassification: account.cashFlowClassification ?? '',
    ociClassification: account.ociClassification ?? '',
  };
}

/**
 * What changed, split into the two requests the server takes: the account's own fields
 * and its classifications. Unchanged fields are left out; an empty object needs no request.
 */
export function accountChanges(account: Account, edit: AccountEdit): { fields: Record<string, unknown>; classifications: Record<string, string | null> } {
  const before = accountEdit(account);
  const fields: Record<string, unknown> = {};
  if (edit.name.trim() !== before.name) fields['name'] = edit.name.trim();
  if (edit.nameAr.trim() !== before.nameAr) fields['nameAr'] = edit.nameAr.trim();
  if (edit.parentId !== before.parentId) fields['parentId'] = edit.parentId || null;
  if (edit.isActive !== before.isActive) fields['isActive'] = edit.isActive;
  if (edit.activeTo !== before.activeTo) fields['activeTo'] = edit.activeTo || null;
  if (edit.blockedForPosting !== before.blockedForPosting) fields['blockedForPosting'] = edit.blockedForPosting;
  if (edit.reconciliationRequired !== before.reconciliationRequired) fields['reconciliationRequired'] = edit.reconciliationRequired;
  const classifications: Record<string, string | null> = {};
  for (const field of Object.keys(classificationOptions(account.accountType)) as Classification[]) {
    if (edit[field] !== before[field]) classifications[field] = edit[field] || null;
  }
  return { fields, classifications };
}

type Fetch = typeof fetch;

const base = (entityId: string) => `/api/v1/entities/${encodeURIComponent(entityId)}/accounts`;

function headers(token: string, json = false): Record<string, string> {
  return { ...(json ? { 'Content-Type': 'application/json' } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}) };
}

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

/** Every account of the entity, active or not, by code. */
export async function listAccounts(token: string, entityId: string, fetcher: Fetch = fetch): Promise<Account[]> {
  const accounts = new Map<string, Account>();
  let cursor: string | null = null;
  do {
    const query = new globalThis.URLSearchParams({ limit: '100' });
    if (cursor) query.set('cursor', cursor);
    const response = await fetcher(`${base(entityId)}?${query.toString()}`, { headers: headers(token), cache: 'no-store' });
    if (!response.ok) throw await failure(response, 'Unable to load the chart of accounts');
    const page: { accounts: Account[]; nextCursor: string | null } = await response.json();
    for (const account of page.accounts) accounts.set(account.id, account);
    cursor = page.nextCursor;
  } while (cursor);
  return [...accounts.values()].sort((a, b) => compareCodes(a.code, b.code));
}

export async function createAccount(token: string, entityId: string, input: Record<string, unknown>, fetcher: Fetch = fetch): Promise<{ id: string }> {
  const response = await fetcher(base(entityId), { method: 'POST', headers: headers(token, true), body: JSON.stringify(input) });
  if (!response.ok) throw await failure(response, 'Unable to create the account');
  return response.json();
}

/** Saves an edit: the fields first, then the classifications; each only when something changed. */
export async function saveAccount(token: string, entityId: string, account: Account, edit: AccountEdit, fetcher: Fetch = fetch): Promise<void> {
  const { fields, classifications } = accountChanges(account, edit);
  const url = `${base(entityId)}/${encodeURIComponent(account.id)}`;
  if (Object.keys(fields).length > 0) {
    const response = await fetcher(url, { method: 'PATCH', headers: headers(token, true), body: JSON.stringify(fields) });
    if (!response.ok) throw await failure(response, 'Unable to save the account');
  }
  if (Object.keys(classifications).length > 0) {
    const response = await fetcher(`${url}/classification`, { method: 'PATCH', headers: headers(token, true), body: JSON.stringify(classifications) });
    if (!response.ok) throw await failure(response, 'Unable to save the classifications');
  }
}
