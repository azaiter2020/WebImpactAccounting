/**
 * The currency catalogue every company chooses from (API: /api/v1/platform/currencies,
 * platform operators only). A currency is never deleted, since journals, rates and
 * accounts keep its code: it is deactivated, which takes it out of every company's
 * choice. The server keeps an entity's base currency active and a used currency's
 * decimals as they are; the helpers here say so before the request.
 */
import { readApiError } from './api-error';
import { translate, type Locale } from './i18n';
import { problemIn, type Problem } from './form-problem';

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

const failure = (response: Response, fallback: string): Promise<Error> => readApiError(response, fallback);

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
export function currencyFormProblem(
  form: CurrencyForm, catalogue: CatalogueCurrency[], existing: CatalogueCurrency | null = null, locale: Locale = 'en',
): Problem | null {
  const code = form.code.trim().toUpperCase();
  if (!existing) {
    if (!/^[A-Z]{3}$/.test(code)) return problemIn('code', translate(locale, 'pcur.pv.code'));
    if (catalogue.some((c) => c.code === code)) return problemIn('code', translate(locale, 'pcur.pv.exists', { code }));
  }
  if (!form.nameEn.trim()) return problemIn('name', translate(locale, 'pcur.pv.name'));
  if (form.nameEn.trim().length > 100 || form.nameAr.trim().length > 100) return problemIn(form.nameEn.trim().length > 100 ? 'name' : 'name-ar', translate(locale, 'pcur.pv.nameLong'));
  if (form.symbol.trim().length > 10) return problemIn('symbol', translate(locale, 'pcur.pv.symbol'));
  if (!wholeIn(form.minorUnits, 0, 6)) return problemIn('minor', translate(locale, 'pcur.pv.decimals'));
  if (!wholeIn(form.precision, 2, 10)) return problemIn('precision', translate(locale, 'pcur.pv.precision'));
  if (existing) {
    const decimalsChanged = Number(form.minorUnits) !== existing.minorUnits || Number(form.precision) !== existing.precision;
    const decimals = decimalsChanged && decimalsLocked(existing, locale);
    if (decimals) return { text: decimals };
    const active = !form.isActive && existing.isActive && activeLocked(existing, locale);
    if (active) return { text: active };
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
export function decimalsLocked(c: CatalogueCurrency, locale: Locale = 'en'): string | null {
  if (c.companies === 0) return null;
  return translate(locale, c.companies === 1 ? 'pcur.decLockOne' : 'pcur.decLockMany', { code: c.code, n: c.companies });
}

/** Why the currency can't be deactivated, or null. */
export function activeLocked(c: CatalogueCurrency, locale: Locale = 'en'): string | null {
  if (c.entities === 0) return null;
  return translate(locale, c.entities === 1 ? 'pcur.activeLockOne' : 'pcur.activeLockMany', { code: c.code, n: c.entities });
}

/** The catalogue narrowed by a search on code or name, and by active or not. */
export function filterCatalogue(catalogue: CatalogueCurrency[], search: string, show: 'all' | 'active' | 'inactive'): CatalogueCurrency[] {
  const term = search.trim().toLowerCase();
  return catalogue.filter((c) =>
    (show === 'all' || (show === 'active') === c.isActive)
    && (!term || c.code.toLowerCase().includes(term) || c.nameEn.toLowerCase().includes(term) || (c.nameAr ?? '').includes(search.trim())));
}
