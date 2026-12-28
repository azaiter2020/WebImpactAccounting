/**
 * Loading the shared exchange rates (API: /api/v1/platform/exchange-rates), for
 * platform operators. Shared rates are market data every company reads and none
 * can change. A load is all or none; loading the same file again changes nothing.
 */

import { parseRate, rateString } from './amounts';
import { RATE_TYPES, type RateSource, type RateType } from './exchange-rates';
import { ApiError, apiErrorOf } from './api-error';
import { translate, type Locale } from './i18n';

/** The most rows the API takes in one load. */
export const MAX_ROWS = 1000;

export type SharedRate = {
  id: string;
  fromCurrency: string;
  toCurrency: string;
  rateType: string;
  rate: number;
  effectiveAt: string;
  source: string;
  sourceReference: string | null;
  isOfficial: boolean;
  createdAt: string;
};

/** A row of the file, ready to send, with the line it came from. */
export type RateRow = { line: number; fromCurrency: string; toCurrency: string; rateType: RateType; rate: number; effectiveAt: string };
export type LineProblem = { line: number; error: string };
export type ParsedFile = { rows: RateRow[]; problems: LineProblem[] };

/**
 * Reads a rates file: one rate per line, `from,to,type,rate,date` (comma,
 * semicolon or tab between them). An optional header line starting with
 * "from", blank lines and lines starting with # are skipped. The date is
 * YYYY-MM-DD (the rate applies from its start, UTC) or a full ISO time.
 * Rates are plain decimals with a point and no thousands separators.
 */
export function parseRatesFile(text: string, locale: Locale = 'en'): ParsedFile {
  const rows: RateRow[] = [];
  const problems: LineProblem[] = [];
  text.split(/\r?\n/).forEach((raw, index) => {
    const line = index + 1;
    const trimmed = raw.trim();
    if (!trimmed || trimmed.startsWith('#')) return;
    const cells = trimmed.split(/[,;\t]/).map((c) => c.trim().replace(/^"(.*)"$/, '$1').trim());
    if (rows.length === 0 && problems.length === 0 && /^from/i.test(cells[0] ?? '')) return; // header
    if (cells.length !== 5) {
      problems.push({ line, error: translate(locale, 'prl.count', { n: cells.length }) });
      return;
    }
    const [from, to, type, rateText, date] = cells as [string, string, string, string, string];
    const fromCurrency = from.toUpperCase();
    const toCurrency = to.toUpperCase();
    const rateType = type.toUpperCase();
    if (!/^[A-Z]{3}$/.test(fromCurrency) || !/^[A-Z]{3}$/.test(toCurrency)) {
      problems.push({ line, error: translate(locale, 'prl.codes') });
      return;
    }
    if (fromCurrency === toCurrency) {
      problems.push({ line, error: translate(locale, 'prl.same') });
      return;
    }
    if (!(RATE_TYPES as readonly string[]).includes(rateType)) {
      problems.push({ line, error: translate(locale, 'prl.type', { type, types: RATE_TYPES.join(', ') }) });
      return;
    }
    const rate = parseRate(rateText);
    if (rate === null) {
      problems.push({ line, error: translate(locale, 'prl.rate', { rate: rateText }) });
      return;
    }
    const effectiveAt = effectiveTime(date);
    if (!effectiveAt) {
      problems.push({ line, error: translate(locale, 'prl.date', { date }) });
      return;
    }
    rows.push({ line, fromCurrency, toCurrency, rateType: rateType as RateType, rate: Number(rateString(rate)), effectiveAt });
  });
  const seen = new Map<string, number>();
  for (const row of rows) {
    const key = `${row.fromCurrency}/${row.toCurrency}/${row.rateType}/${row.effectiveAt}`;
    if (seen.has(key)) problems.push({ line: row.line, error: translate(locale, 'prl.dup', { line: seen.get(key)! }) });
    else seen.set(key, row.line);
  }
  if (rows.length > MAX_ROWS) problems.push({ line: rows[MAX_ROWS]!.line, error: translate(locale, 'prl.max', { n: MAX_ROWS }) });
  return { rows, problems: problems.sort((a, b) => a.line - b.line) };
}

/** A date (start of day, UTC) or an ISO time, as the API's ISO string; null when neither. */
function effectiveTime(text: string): string | null {
  if (/^\d{4}-\d{2}-\d{2}$/.test(text)) {
    const at = new Date(`${text}T00:00:00.000Z`);
    return Number.isNaN(at.getTime()) || at.toISOString().slice(0, 10) !== text ? null : at.toISOString();
  }
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/.test(text)) return null;
  const at = new Date(text);
  return Number.isNaN(at.getTime()) ? null : at.toISOString();
}

export type LoadOptions = { source: RateSource; sourceReference: string; isOfficial: boolean };
export type LoadResult = { created: number; unchanged: number; rates: SharedRate[] };

/** The API refused the load (nothing was loaded): the problems, by line of the file. */
export class LoadRefusedError extends ApiError {
  constructor(message: string, readonly problems: LineProblem[], code?: string, details: Record<string, string | number> = {}) {
    super(message, code, details);
    this.name = 'LoadRefusedError';
  }
}

type Fetch = typeof fetch;

function headers(token: string, json = false): Record<string, string> {
  return { ...(json ? { 'Content-Type': 'application/json' } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}) };
}

async function failure(response: Response, fallback: string, rows: RateRow[] = []): Promise<Error> {
  try {
    const body = await response.json();
    const message = body?.issues?.[0]?.message ?? body?.error;
    const text = typeof message === 'string' ? message : fallback;
    if (Array.isArray(body?.problems)) {
      const coded = apiErrorOf(body, text);
      return new LoadRefusedError(text, body.problems.map((p: { index: number; error: string }) => ({ line: rows[p.index]?.line ?? p.index + 1, error: p.error })), coded.code, coded.details);
    }
    return apiErrorOf(body, text);
  } catch {
    return new ApiError(fallback);
  }
}

const BASE = '/api/v1/platform/exchange-rates';

export async function loadSharedRates(token: string, rows: RateRow[], options: LoadOptions, fetcher: Fetch = fetch): Promise<LoadResult> {
  const reference = options.sourceReference.trim();
  const response = await fetcher(BASE, {
    method: 'POST',
    headers: headers(token, true),
    body: JSON.stringify({
      rates: rows.map(({ line: _line, ...rate }) => rate),
      source: options.source,
      ...(reference ? { sourceReference: reference } : {}),
      isOfficial: options.isOfficial,
    }),
  });
  if (!response.ok) throw await failure(response, 'Unable to load the rates', rows);
  return response.json();
}

export type SharedFilter = { fromCurrency?: string | undefined; toCurrency?: string | undefined; rateType?: string | undefined };

export async function listSharedRates(
  token: string, filter: SharedFilter = {}, cursor: string | null = null, fetcher: Fetch = fetch
): Promise<{ rates: SharedRate[]; nextCursor: string | null }> {
  const query = new globalThis.URLSearchParams({ limit: '50' });
  if (filter.fromCurrency) query.set('fromCurrency', filter.fromCurrency);
  if (filter.toCurrency) query.set('toCurrency', filter.toCurrency);
  if (filter.rateType) query.set('rateType', filter.rateType);
  if (cursor) query.set('cursor', cursor);
  const response = await fetcher(`${BASE}?${query}`, { headers: headers(token), cache: 'no-store' });
  if (!response.ok) throw await failure(response, 'Unable to load the shared rates');
  return response.json();
}

export async function deleteSharedRate(token: string, id: string, fetcher: Fetch = fetch): Promise<void> {
  const response = await fetcher(`${BASE}/${encodeURIComponent(id)}`, { method: 'DELETE', headers: headers(token) });
  if (!response.ok) throw await failure(response, 'Unable to delete the rate');
}
