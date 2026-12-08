/**
 * The currencies a company uses (API: /api/v1/currencies). The catalogue is the
 * platform's, the same for every company; each company chooses from it the
 * currencies it works in. Its legal entities' base currencies are always in use.
 * Journals and rates take only the currencies in use, so pickers list those.
 */

export type Currency = {
  code: string;
  nameEn: string;
  nameAr: string | null;
  symbol: string | null;
  minorUnits: number;
  precision: number;
  isActive: boolean;
  /** The company uses it. */
  enabled: boolean;
  /** The base currency of one of the company's legal entities: always in use. */
  entityCurrency: boolean;
  /** Active accounts limited to it: it stays in use while there are any. */
  restrictedAccounts: number;
  /** Active cash and bank accounts in it: it stays in use while there are any. */
  cashAccounts: number;
  /** Active consolidation groups reporting in it (older APIs leave it out). */
  consolidationGroups?: number;
};

type Fetch = typeof fetch;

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

async function allPages(token: string, enabledOnly: boolean, fetcher: Fetch): Promise<Currency[]> {
  const currencies = new Map<string, Currency>();
  let cursor: string | null = null;
  do {
    const query = new globalThis.URLSearchParams({ limit: '100' });
    if (enabledOnly) query.set('enabled', 'true');
    if (cursor) query.set('cursor', cursor);
    const response = await fetcher(`/api/v1/currencies?${query.toString()}`, { headers: headers(token), cache: 'no-store' });
    if (!response.ok) throw await failure(response, 'Unable to load the currencies');
    const page: { currencies: Currency[]; nextCursor: string | null } = await response.json();
    for (const c of page.currencies) currencies.set(c.code, c);
    cursor = page.nextCursor;
  } while (cursor);
  return [...currencies.values()].sort((a, b) => a.code.localeCompare(b.code));
}

/** The currencies the company uses, by code: what journals and rates can be in. */
export function listCurrencies(token: string, fetcher: Fetch = fetch): Promise<Currency[]> {
  return allPages(token, true, fetcher).then((list) => list.filter((c) => c.isActive && c.enabled));
}

/** The whole active catalogue, each marked with whether the company uses it. */
export function listCatalogue(token: string, fetcher: Fetch = fetch): Promise<Currency[]> {
  return allPages(token, false, fetcher);
}

/** Starts or stops the company using a currency. */
export async function setCurrencyUse(token: string, code: string, enabled: boolean, fetcher: Fetch = fetch): Promise<Currency> {
  const response = await fetcher(`/api/v1/currencies/${encodeURIComponent(code)}`, {
    method: 'PUT',
    headers: headers(token, true),
    body: JSON.stringify({ enabled }),
  });
  if (!response.ok) throw await failure(response, `Unable to change ${code}`);
  return response.json();
}

/** Why the company can't stop using the currency, or null when it can. */
export function lockedReason(currency: Currency): string | null {
  if (currency.entityCurrency) return 'Base currency of a legal entity: always in use';
  if (currency.restrictedAccounts > 0) {
    const n = currency.restrictedAccounts;
    return `${n} active ${n === 1 ? 'account takes' : 'accounts take'} only ${currency.code}: deactivate ${n === 1 ? 'it' : 'them'} first`;
  }
  if (currency.cashAccounts > 0) {
    const n = currency.cashAccounts;
    return `${n} active cash ${n === 1 ? 'account is' : 'accounts are'} in ${currency.code}: deactivate ${n === 1 ? 'it' : 'them'} first`;
  }
  if ((currency.consolidationGroups ?? 0) > 0) {
    const n = currency.consolidationGroups!;
    return `${n} active consolidation ${n === 1 ? 'group reports' : 'groups report'} in ${currency.code}`;
  }
  return null;
}

/** The catalogue narrowed by a search on code or name; the ones in use first. */
export function arrangeCatalogue(catalogue: Currency[], search: string): Currency[] {
  const term = search.trim().toLowerCase();
  const matches = term
    ? catalogue.filter((c) => c.code.toLowerCase().includes(term) || c.nameEn.toLowerCase().includes(term) || (c.nameAr ?? '').includes(search.trim()))
    : catalogue;
  return [...matches].sort((a, b) => Number(b.enabled) - Number(a.enabled) || a.code.localeCompare(b.code));
}
