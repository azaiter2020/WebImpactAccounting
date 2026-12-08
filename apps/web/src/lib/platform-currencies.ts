/**
 * The currency catalogue every company chooses from (API: /api/v1/platform/currencies,
 * platform operators only). A currency is never deleted, since journals, rates and
 * accounts keep its code: it is deactivated, which takes it out of every company's
 * choice. The server keeps an entity's base currency active and a used currency's
 * decimals as they are; the helpers here say so before the request.
 */

export type CatalogueCurrency = {
  code: string;
  nameEn: string;
  nameAr: string | null;
  symbol: string | null;
  minorUnits: number;
  precision: number;
  isActive: boolean;
  /** Companies that use it (chose it, or one of their entities is based in it). */
  companies: number;
  /** Legal entities based in it. */
  entities: number;
};

export type CurrencyForm = {
  code: string;
  nameEn: string;
  nameAr: string;
  symbol: string;
  minorUnits: string;
  precision: string;
  isActive: boolean;
};

export type CurrencyChanges = Partial<{
  nameEn: string;
  nameAr: string | null;
  symbol: string | null;
  minorUnits: number;
  precision: number;
  isActive: boolean;
}>;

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

export async function listCatalogue(token: string, fetcher: Fetch = fetch): Promise<CatalogueCurrency[]> {
  const response = await fetcher('/api/v1/platform/currencies', { headers: headers(token), cache: 'no-store' });
  if (!response.ok) throw await failure(response, 'Unable to load the currency catalogue');
  return (await response.json()).currencies;
}

export async function addCurrency(token: string, form: CurrencyForm, fetcher: Fetch = fetch): Promise<CatalogueCurrency> {
  const response = await fetcher('/api/v1/platform/currencies', {
    method: 'POST', headers: headers(token, true), body: JSON.stringify(currencyInput(form)),
  });
  if (!response.ok) throw await failure(response, 'Unable to add the currency');
  return response.json();
}

export async function updateCurrency(token: string, code: string, changes: CurrencyChanges, fetcher: Fetch = fetch): Promise<CatalogueCurrency> {
  const response = await fetcher(`/api/v1/platform/currencies/${encodeURIComponent(code)}`, {
    method: 'PATCH', headers: headers(token, true), body: JSON.stringify(changes),
  });
  if (!response.ok) throw await failure(response, `Unable to change ${code}`);
  return response.json();
}

export function newCurrencyForm(): CurrencyForm {
  return { code: '', nameEn: '', nameAr: '', symbol: '', minorUnits: '2', precision: '4', isActive: true };
}

export function editForm(c: CatalogueCurrency): CurrencyForm {
  return {
    code: c.code, nameEn: c.nameEn, nameAr: c.nameAr ?? '', symbol: c.symbol ?? '',
    minorUnits: String(c.minorUnits), precision: String(c.precision), isActive: c.isActive,
  };
}

const wholeIn = (text: string, min: number, max: number) => /^\d+$/.test(text.trim()) && Number(text) >= min && Number(text) <= max;

/** What is wrong with the form, as the server would say it, or null. `existing` is the currency being edited. */
export function currencyFormProblem(form: CurrencyForm, catalogue: CatalogueCurrency[], existing: CatalogueCurrency | null = null): string | null {
  const code = form.code.trim().toUpperCase();
  if (!existing) {
    if (!/^[A-Z]{3}$/.test(code)) return 'The code is three letters, such as EUR.';
    if (catalogue.some((c) => c.code === code)) return `${code} is already in the catalogue.`;
  }
  if (!form.nameEn.trim()) return 'Give the English name.';
  if (form.nameEn.trim().length > 100 || form.nameAr.trim().length > 100) return 'A name is at most 100 characters.';
  if (form.symbol.trim().length > 10) return 'The symbol is at most 10 characters.';
  if (!wholeIn(form.minorUnits, 0, 6)) return 'Decimals are a whole number from 0 to 6.';
  if (!wholeIn(form.precision, 2, 10)) return 'Rate precision is a whole number from 2 to 10.';
  if (existing) {
    const decimalsChanged = Number(form.minorUnits) !== existing.minorUnits || Number(form.precision) !== existing.precision;
    if (decimalsChanged && decimalsLocked(existing)) return decimalsLocked(existing);
    if (!form.isActive && existing.isActive && activeLocked(existing)) return activeLocked(existing);
  }
  return null;
}

/** The body of POST /platform/currencies. */
export function currencyInput(form: CurrencyForm) {
  return {
    code: form.code.trim().toUpperCase(),
    nameEn: form.nameEn.trim(),
    ...(form.nameAr.trim() ? { nameAr: form.nameAr.trim() } : {}),
    ...(form.symbol.trim() ? { symbol: form.symbol.trim() } : {}),
    minorUnits: Number(form.minorUnits),
    precision: Number(form.precision),
    isActive: form.isActive,
  };
}

/** The PATCH body: only what differs from the currency (empty when nothing does). */
export function currencyChanges(existing: CatalogueCurrency, form: CurrencyForm): CurrencyChanges {
  const changes: CurrencyChanges = {};
  const nameAr = form.nameAr.trim() || null;
  const symbol = form.symbol.trim() || null;
  if (form.nameEn.trim() !== existing.nameEn) changes.nameEn = form.nameEn.trim();
  if (nameAr !== existing.nameAr) changes.nameAr = nameAr;
  if (symbol !== existing.symbol) changes.symbol = symbol;
  if (Number(form.minorUnits) !== existing.minorUnits) changes.minorUnits = Number(form.minorUnits);
  if (Number(form.precision) !== existing.precision) changes.precision = Number(form.precision);
  if (form.isActive !== existing.isActive) changes.isActive = form.isActive;
  return changes;
}

/** Why the decimals can't change, or null: amounts and rounding were made with them. */
export function decimalsLocked(c: CatalogueCurrency): string | null {
  return c.companies > 0 ? `${c.code} is used by ${c.companies} ${c.companies === 1 ? 'company' : 'companies'}: its decimals stay as they are.` : null;
}

/** Why the currency can't be deactivated, or null. */
export function activeLocked(c: CatalogueCurrency): string | null {
  return c.entities > 0 ? `${c.code} is the base currency of ${c.entities} legal ${c.entities === 1 ? 'entity' : 'entities'}: it stays active.` : null;
}

/** The catalogue narrowed by a search on code or name, and by active or not. */
export function filterCatalogue(catalogue: CatalogueCurrency[], search: string, show: 'all' | 'active' | 'inactive'): CatalogueCurrency[] {
  const term = search.trim().toLowerCase();
  return catalogue.filter((c) =>
    (show === 'all' || (show === 'active') === c.isActive)
    && (!term || c.code.toLowerCase().includes(term) || c.nameEn.toLowerCase().includes(term) || (c.nameAr ?? '').includes(search.trim())));
}
