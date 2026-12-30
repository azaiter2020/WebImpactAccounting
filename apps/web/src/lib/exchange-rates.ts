/**
 * Exchange rates (API: /api/v1/exchange-rates). A rate is the company's own,
 * entered here, or shared market data (read-only). Journal entry suggests the
 * latest one and FX revaluation uses them, so a rate is not edited: one entered
 * by mistake is deleted (unless a revaluation used it) and entered again.
 */

import { readApiError, type ApiError } from './api-error';
import { translate, type Locale } from './i18n';

import { RATE_SCALE, parseRate, rateString } from './amounts';
import { problemIn, type Problem } from './form-problem';

export const RATE_TYPES = ['SPOT', 'CLOSING', 'AVERAGE', 'AGREED', 'HISTORICAL'] as const;
export type RateType = (typeof RATE_TYPES)[number];
export const RATE_SOURCES = ['CENTRAL_BANK', 'PROVIDER', 'MANUAL', 'CALCULATED'] as const;
export type RateSource = (typeof RATE_SOURCES)[number];

export const RATE_TYPE_TEXT: Record<RateType, string> = {
  SPOT: 'Spot',
  CLOSING: 'Closing',
  AVERAGE: 'Average',
  AGREED: 'Agreed',
  HISTORICAL: 'Historical',
};
export const SOURCE_TEXT: Record<RateSource, string> = {
  CENTRAL_BANK: 'Central bank',
  PROVIDER: 'Rate provider',
  MANUAL: 'Typed in',
  CALCULATED: 'Calculated',
};

export type ExchangeRate = {
  id: string;
  fromCurrency: string;
  toCurrency: string;
  rateType: string;
  rate: number;
  effectiveAt: string;
  source: string;
  sourceReference: string | null;
  isOfficial: boolean;
  /** Shared market data, not entered by this company: read-only. */
  shared: boolean;
  createdAt: string;
};

export type RateFilter = { fromCurrency?: string | undefined; toCurrency?: string | undefined; rateType?: string | undefined };
export type RatePage = { rates: ExchangeRate[]; nextCursor: string | null };

export type NewRate = {
  fromCurrency: string;
  toCurrency: string;
  rateType: RateType;
  rate: number;
  effectiveAt: string;
  source: RateSource;
  sourceReference?: string;
  isOfficial: boolean;
};

type Fetch = typeof fetch;

function headers(token: string, json = false): Record<string, string> {
  return { ...(json ? { 'Content-Type': 'application/json' } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}) };
}

const failure = (response: Response, fallback: string): Promise<ApiError> => readApiError(response, fallback);

/** One page of rates, latest first (the company's own before a shared one at the same time). */
export async function listRates(token: string, filter: RateFilter = {}, cursor: string | null = null, limit = 50, fetcher: Fetch = fetch): Promise<RatePage> {
  const query = new globalThis.URLSearchParams({ limit: String(limit) });
  if (filter.fromCurrency) query.set('fromCurrency', filter.fromCurrency);
  if (filter.toCurrency) query.set('toCurrency', filter.toCurrency);
  if (filter.rateType) query.set('rateType', filter.rateType);
  if (cursor) query.set('cursor', cursor);
  const response = await fetcher(`/api/v1/exchange-rates?${query}`, { headers: headers(token), cache: 'no-store' });
  if (!response.ok) throw await failure(response, 'Unable to load the exchange rates');
  return response.json();
}

export async function createRate(token: string, rate: NewRate, fetcher: Fetch = fetch): Promise<ExchangeRate> {
  const response = await fetcher('/api/v1/exchange-rates', { method: 'POST', headers: headers(token, true), body: JSON.stringify(rate) });
  if (!response.ok) throw await failure(response, 'Unable to record the rate');
  return response.json();
}

export async function deleteRate(token: string, id: string, fetcher: Fetch = fetch): Promise<void> {
  const response = await fetcher(`/api/v1/exchange-rates/${encodeURIComponent(id)}`, { method: 'DELETE', headers: headers(token) });
  if (!response.ok) throw await failure(response, 'Unable to delete the rate');
}

// ---------- The entry form ----------

export type RateForm = {
  fromCurrency: string;
  toCurrency: string;
  rateType: RateType;
  rate: string;
  date: string;
  source: RateSource;
  sourceReference: string;
  isOfficial: boolean;
};

export function newRateForm(today: string, toCurrency: string): RateForm {
  return { fromCurrency: '', toCurrency, rateType: 'SPOT', rate: '', date: today, source: 'MANUAL', sourceReference: '', isOfficial: false };
}

/** What stops the form being saved, or null. */
export function rateFormProblem(form: RateForm, locale: Locale = 'en'): Problem | null {
  if (!form.fromCurrency) return problemIn('from', translate(locale, 'xr.pv.from'));
  if (!form.toCurrency) return problemIn('to', translate(locale, 'xr.pv.to'));
  if (form.fromCurrency === form.toCurrency) return problemIn('to', translate(locale, 'xr.pv.same'));
  if (!/^\d{4}-\d{2}-\d{2}$/.test(form.date)) return problemIn('date', translate(locale, 'xr.pv.date'));
  if (parseRate(form.rate) === null) return problemIn('rate', translate(locale, 'xr.pv.rate'));
  if (form.sourceReference.trim().length > 500) return problemIn('ref', translate(locale, 'xr.pv.reference'));
  return null;
}

/** The API body. The rate applies from the start of its date (UTC), which is how revaluation and journals read it. */
export function rateInput(form: RateForm): NewRate {
  const reference = form.sourceReference.trim();
  return {
    fromCurrency: form.fromCurrency,
    toCurrency: form.toCurrency,
    rateType: form.rateType,
    rate: Number(rateString(parseRate(form.rate)!)),
    effectiveAt: `${form.date}T00:00:00.000Z`,
    source: form.source,
    ...(reference ? { sourceReference: reference } : {}),
    isOfficial: form.isOfficial,
  };
}

/** The rate the other way round, to eight significant places: what 1 of `to` is worth in `from`. */
export function inverseRate(rate: string): string | null {
  const parsed = parseRate(rate);
  if (parsed === null) return null;
  const inverse = 1 / (Number(parsed) / 10 ** RATE_SCALE);
  return Number(inverse.toPrecision(8)).toString();
}

/** The share by which a new rate moves from the last one, when that is more than `limit` (10%): a likely typo. */
export function bigMove(rate: string, previous: number | null, limit = 0.1): number | null {
  const parsed = parseRate(rate);
  if (parsed === null || !previous) return null;
  const change = Number(parsed) / 10 ** RATE_SCALE / previous - 1;
  return Math.abs(change) > limit ? change : null;
}

export function describeRateType(type: string, locale: Locale = 'en'): string {
  if (!Object.hasOwn(RATE_TYPE_TEXT, type)) return type;
  return locale === 'en' ? RATE_TYPE_TEXT[type as RateType] : translate(locale, `xr.type.${type as RateType}`);
}

export function describeSource(source: string, locale: Locale = 'en'): string {
  if (!Object.hasOwn(SOURCE_TEXT, source)) return source;
  return locale === 'en' ? SOURCE_TEXT[source as RateSource] : translate(locale, `xr.source.${source as RateSource}`);
}
