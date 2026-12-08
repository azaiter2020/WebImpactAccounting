import { ecbProvider } from './providers/ecb.js';
import { insertSharedRates, sharedRateProblems, type SharedRateRow } from './shared-rates.js';

/**
 * The automatic exchange-rate feed: a provider gives a day's rates, which are
 * loaded as shared rates (exchange_rate.tenant_id NULL), each as SPOT and as
 * CLOSING, all or none, as a platform operator's load is. Each attempt is
 * recorded in exchange_rate_feed_run.
 *
 * Built in: 'ecb' (providers/ecb.ts, European Central Bank reference rates).
 * EXCHANGE_RATE_FEED_PROVIDER names the one to use (registered with
 * registerRateProvider); unset, the feed does nothing. LBP is never taken from
 * a feed (NEVER_FROM_FEED) until the official/Sayrafa/market choice is made
 * (PD-005, PD-007, LEB-FX-001..004): LBP rates are entered by hand.
 */

type Queryable = { query: (sql: string, params?: unknown[]) => Promise<{ rows: any[] }> };
type System = Queryable & { transaction: <T>(work: (client: Queryable) => Promise<T>) => Promise<T> };

export type FeedRate = {
  fromCurrency: string;
  toCurrency: string;
  rate: number | string;
  /** A rate the provider worked out from its own published rates (a cross or inverse rate): saved as CALCULATED. */
  source?: 'CALCULATED';
};

export type FeedResult = {
  rates: FeedRate[];
  /** When the rates apply (ISO date-time), as the provider publishes them. */
  effectiveAt: string;
  /** Where they come from: the bulletin or response the provider names. */
  sourceReference?: string;
};

export interface RateProvider {
  /** The name EXCHANGE_RATE_FEED_PROVIDER uses. */
  readonly name: string;
  /** exchange_rate.source of its rates. */
  readonly source: 'CENTRAL_BANK' | 'PROVIDER';
  /** Whether its rates are an official publication (FX revaluation policies may require official rates). */
  readonly isOfficial: boolean;
  /** The rates for `rateDate` (YYYY-MM-DD). Throws when they can't be had. */
  fetchRates(rateDate: string): Promise<FeedResult>;
}

/** Each feed rate is saved as these types: FX revaluation policies set to either pick them up. */
export const FEED_RATE_TYPES = ['SPOT', 'CLOSING'] as const;
/** Currencies never taken from a feed, with why. */
export const NEVER_FROM_FEED: Record<string, string> = {
  LBP: 'Which LBP rate applies (official, Sayrafa or market) is not decided yet (PD-005, PD-007): enter LBP rates by hand',
};

const providers = new Map<string, RateProvider>();
const BUILT_IN: RateProvider[] = [ecbProvider()];
for (const provider of BUILT_IN) providers.set(provider.name, provider);

/** Makes a provider available to EXCHANGE_RATE_FEED_PROVIDER. None is registered by the app itself. */
export function registerRateProvider(provider: RateProvider): () => void {
  providers.set(provider.name, provider);
  return () => { if (providers.get(provider.name) === provider) providers.delete(provider.name); };
}

export function registeredRateProviders(): string[] {
  return [...providers.keys()].sort();
}

/** The configured provider, or null (none set). A name with no registered provider is an error, not silence. */
export function configuredRateProvider(setting: string | undefined): RateProvider | null {
  const name = setting?.trim();
  if (!name || name === 'none') return null;
  const provider = providers.get(name);
  if (!provider) throw new Error(`EXCHANGE_RATE_FEED_PROVIDER names "${name}", which is not a registered rate provider`);
  return provider;
}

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

export const FEED_RUN_COLUMNS = `id, provider, rate_date::text AS rate_date, status, rates_created, rates_unchanged, skipped_currencies,
  error, source_reference, requested_by, started_at, finished_at`;

class FeedFailure extends Error {}

/**
 * Asks the provider for `rateDate`'s rates and loads them; records the run
 * either way. `requestedBy`: the operator who ran it, or null for the schedule.
 */
export async function runRateFeed(
  pg: System, provider: RateProvider, { rateDate, requestedBy }: { rateDate: string; requestedBy: string | null },
): Promise<FeedRun> {
  const startedAt = new Date();
  let created = 0;
  let unchanged = 0;
  let skipped: string[] = [];
  let sourceReference: string | null = null;
  let error: string | null = null;
  try {
    let result: FeedResult;
    try {
      result = await provider.fetchRates(rateDate);
    } catch (e) {
      throw new FeedFailure(`The provider did not give the rates: ${e instanceof Error ? e.message : String(e)}`);
    }
    sourceReference = result.sourceReference?.trim() || `${provider.name} ${rateDate}`;
    const effectiveAt = new Date(result.effectiveAt);
    if (Number.isNaN(effectiveAt.getTime())) throw new FeedFailure(`The provider gave no valid date for its rates: ${result.effectiveAt}`);

    // Leave out what a feed may not set, and what the catalogue doesn't have (reported, not an error).
    const catalogue = new Set((await pg.query('SELECT code FROM currency WHERE is_active')).rows.map((c: any) => String(c.code).trim()));
    const skippedSet = new Set<string>();
    const kept: FeedRate[] = [];
    for (const r of result.rates ?? []) {
      const pair = [String(r.fromCurrency).toUpperCase(), String(r.toCurrency).toUpperCase()];
      const left = pair.filter((c) => c in NEVER_FROM_FEED || !catalogue.has(c));
      if (left.length > 0) { left.forEach((c) => skippedSet.add(c)); continue; }
      const value = Number(r.rate);
      if (!Number.isFinite(value) || value <= 0) throw new FeedFailure(`The provider gave ${pair.join('/')} a rate that is not above zero: ${r.rate}`);
      kept.push({ fromCurrency: pair[0]!, toCurrency: pair[1]!, rate: r.rate, ...(r.source ? { source: r.source } : {}) });
    }
    skipped = [...skippedSet].sort();
    if (kept.length === 0) throw new FeedFailure('The provider gave no rates for the currencies in the catalogue');

    const rows: SharedRateRow[] = FEED_RATE_TYPES.flatMap((rateType) => kept.map((r) => ({
      fromCurrency: r.fromCurrency, toCurrency: r.toCurrency, rateType, rate: r.rate, effectiveAt: effectiveAt.toISOString(),
      ...(r.source ? { source: r.source } : {}),
    })));
    const problems = await sharedRateProblems(pg, rows);
    if (problems.length > 0) throw new FeedFailure(`The provider's rates cannot be loaded: ${problems.slice(0, 3).map((p) => p.error).join('; ')}`);

    const outcome = await pg.transaction(async (client) => {
      const loaded = await insertSharedRates(client, rows, {
        source: provider.source, sourceReference, isOfficial: provider.isOfficial, createdBy: requestedBy,
      });
      if (loaded.conflicts.length > 0) {
        // Rolls the load back: shared rates on file are not overwritten.
        throw new FeedFailure(`${loaded.conflicts.length} rate(s) differ from the shared rates on file; nothing was loaded. `
          + loaded.conflicts.slice(0, 3).map((c) => c.error).join('; '));
      }
      return loaded;
    });
    created = outcome.created.length;
    unchanged = outcome.unchanged;
  } catch (e) {
    if (!(e instanceof FeedFailure)) throw e;
    error = e.message;
  }

  const run = await pg.query(
    `INSERT INTO exchange_rate_feed_run (provider, rate_date, status, rates_created, rates_unchanged, skipped_currencies, error,
                                         source_reference, requested_by, started_at, finished_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, NOW())
     RETURNING ${FEED_RUN_COLUMNS}`,
    [provider.name, rateDate, error ? 'FAILED' : 'SUCCEEDED', created, unchanged, skipped, error, sourceReference, requestedBy, startedAt]
  );
  return run.rows[0];
}
