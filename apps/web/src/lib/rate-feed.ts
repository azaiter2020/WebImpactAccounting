/**
 * The automatic exchange-rate feed (API: /api/v1/platform/exchange-rate-feed).
 * A configured provider's rates are loaded each weekday as shared SPOT and
 * CLOSING rates. No provider is set up yet; LBP is never taken from a feed.
 */
import { translate, type Locale } from './i18n';

export type FeedRun = {
  id: string;
  provider: string;
  rate_date: string;
  status: 'SUCCEEDED' | 'FAILED';
  rates_created: number;
  rates_unchanged: number;
  skipped_currencies: string[];
  error: string | null;
  source_reference: string | null;
  requested_by: string | null;
  started_at: string;
  finished_at: string;
};

export type FeedStatus = {
  provider: { name: string; source: string; isOfficial: boolean } | null;
  /** The setting names no registered provider. */
  problem: string | null;
  availableProviders: string[];
  rateTypes: string[];
  neverFromFeed: Array<{ currency: string; reason: string }>;
  schedule: string;
  runs: FeedRun[];
};

type Fetch = typeof fetch;
const BASE = '/api/v1/platform/exchange-rate-feed';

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

export async function getFeedStatus(token: string, fetcher: Fetch = fetch): Promise<FeedStatus> {
  const response = await fetcher(BASE, { headers: { Authorization: `Bearer ${token}` }, cache: 'no-store' });
  if (!response.ok) throw await failure(response, 'Unable to load the exchange-rate feed');
  return response.json();
}

/** Runs the feed now for `rateDate` (YYYY-MM-DD; the API's today when left out). */
export async function runFeedNow(token: string, rateDate?: string, fetcher: Fetch = fetch): Promise<FeedRun> {
  const response = await fetcher(`${BASE}/runs`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify(rateDate ? { rateDate } : {}),
  });
  if (!response.ok) throw await failure(response, 'Unable to run the exchange-rate feed');
  return response.json();
}

/** The cron schedule in words, for the ones the feed uses. */
export function describeSchedule(cron: string, locale: Locale = 'en'): string {
  const match = /^(\d+) (\d+) \* \* 1-5$/.exec(cron.trim());
  if (!match) return cron;
  return translate(locale, 'feed.weekdays', { time: `${match[2]!.padStart(2, '0')}:${match[1]!.padStart(2, '0')}` });
}

/** One line on what a run did. */
export function describeRun(run: FeedRun, locale: Locale = 'en'): string {
  const sep = translate(locale, 'per.sep');
  const skipped = run.skipped_currencies.length > 0 ? translate(locale, 'feed.leftOut', { list: run.skipped_currencies.join(sep) }) : '';
  if (run.status === 'FAILED') return `${translate(locale, 'feed.failed', { error: run.error ?? translate(locale, 'feed.noReason') })}${skipped}`;
  const parts = [translate(locale, run.rates_created === 1 ? 'feed.newOne' : 'feed.newMany', { n: run.rates_created })];
  if (run.rates_unchanged > 0) parts.push(translate(locale, 'feed.onFile', { n: run.rates_unchanged }));
  return `${parts.join(sep)}.${skipped}`;
}
