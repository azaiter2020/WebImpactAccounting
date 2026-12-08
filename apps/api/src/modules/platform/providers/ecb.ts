import { Decimal } from 'decimal.js';
import type { FeedRate, FeedResult, RateProvider } from '../rate-feed.js';

/**
 * European Central Bank euro foreign exchange reference rates: published on
 * TARGET working days at about 16:00 CET, as 1 EUR = rate X, for about 30
 * currencies (no LBP, none of the Gulf currencies). Free and without a key.
 *
 * Saved as given (EUR -> X), with source CENTRAL_BANK. From the same day's
 * rates it also works out every other pair, X -> EUR (1 / rate) and X -> Y
 * (rate Y / rate X), rounded half-up to the 8 decimals a rate is stored with,
 * saved with source CALCULATED: a revaluation policy limited to CENTRAL_BANK
 * rates takes only what the ECB published. None is marked official: the ECB
 * publishes them "for information purposes only", so a policy requiring
 * official rates does not take them.
 *
 * The day's file is read first; an earlier day comes from the 90-day file.
 * EXCHANGE_RATE_FEED_PROVIDER=ecb turns it on.
 */

export const ECB_DAILY_URL = 'https://www.ecb.europa.eu/stats/eurofxref/eurofxref-daily.xml';
export const ECB_90_DAY_URL = 'https://www.ecb.europa.eu/stats/eurofxref/eurofxref-hist-90d.xml';
const TIMEOUT_MS = 20_000;

type Fetch = typeof fetch;

/** The days in an ECB reference rate file: date -> rates (EUR -> currency). */
export function parseEcbRates(xml: string): Map<string, FeedRate[]> {
  const days = new Map<string, FeedRate[]>();
  // <Cube time='2026-12-07'> ... </Cube>: the ECB quotes with ' in the daily file and " in the others.
  const dayPattern = /<Cube\s+time=["'](\d{4}-\d{2}-\d{2})["']\s*>([\s\S]*?)<\/Cube>/g;
  const ratePattern = /<Cube\s+currency=["']([A-Z]{3})["']\s+rate=["']([0-9.]+)["']\s*\/>/g;
  for (const day of xml.matchAll(dayPattern)) {
    const rates: FeedRate[] = [];
    for (const r of day[2]!.matchAll(ratePattern)) rates.push({ fromCurrency: 'EUR', toCurrency: r[1]!, rate: r[2]! });
    days.set(day[1]!, rates);
  }
  return days;
}

/** 16:00 in Frankfurt on `date`, as a UTC instant (15:00Z in winter, 14:00Z in summer). */
export function ecbPublicationTime(date: string): string {
  const [y, m, d] = date.split('-').map(Number) as [number, number, number];
  const guess = new Date(Date.UTC(y, m - 1, d, 15, 0, 0));
  const berlinHour = Number(new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Berlin', hour: '2-digit', hourCycle: 'h23' }).format(guess));
  return new Date(guess.getTime() + (16 - berlinHour) * 3_600_000).toISOString();
}

const RATE_PLACES = 8;

/**
 * The inverse and cross rates of a day's EUR rates: X -> EUR and X -> Y for
 * every pair of published currencies, each from that day's two EUR rates.
 */
export function ecbCrossRates(published: FeedRate[]): FeedRate[] {
  const perEuro = published
    .filter((r) => r.fromCurrency === 'EUR' && r.toCurrency !== 'EUR' && new Decimal(r.rate).gt(0))
    .map((r) => ({ currency: r.toCurrency, rate: new Decimal(r.rate) }));
  const derived: FeedRate[] = [];
  const add = (fromCurrency: string, toCurrency: string, value: Decimal) => {
    const rate = value.toDecimalPlaces(RATE_PLACES, Decimal.ROUND_HALF_UP);
    // Too small for 8 decimals: better none than a rate of zero.
    if (rate.gt(0)) derived.push({ fromCurrency, toCurrency, rate: rate.toFixed(RATE_PLACES), source: 'CALCULATED' });
  };
  for (const from of perEuro) {
    add(from.currency, 'EUR', new Decimal(1).div(from.rate));
    for (const to of perEuro) {
      if (to.currency !== from.currency) add(from.currency, to.currency, to.rate.div(from.rate));
    }
  }
  return derived;
}

async function read(url: string, fetcher: Fetch): Promise<string> {
  const response = await fetcher(url, { signal: globalThis.AbortSignal.timeout(TIMEOUT_MS), headers: { Accept: 'application/xml' } });
  if (!response.ok) throw new Error(`the ECB answered ${response.status} for ${url}`);
  return response.text();
}

export function ecbProvider(fetcher: Fetch = fetch): RateProvider {
  return {
    name: 'ecb',
    source: 'CENTRAL_BANK',
    isOfficial: false,
    async fetchRates(rateDate: string): Promise<FeedResult> {
      let url = ECB_DAILY_URL;
      let days = parseEcbRates(await read(url, fetcher));
      if (days.size === 0) throw new Error('the ECB daily file has no rates in it');
      if (!days.has(rateDate)) {
        const latest = [...days.keys()].sort().at(-1)!;
        if (rateDate > latest) {
          throw new Error(`the ECB has not published rates for ${rateDate} (latest: ${latest}); it publishes on TARGET working days at about 16:00 CET`);
        }
        url = ECB_90_DAY_URL;
        days = parseEcbRates(await read(url, fetcher));
      }
      const rates = days.get(rateDate);
      if (!rates) throw new Error(`the ECB published no rates for ${rateDate} (a weekend, a TARGET holiday, or more than 90 days ago)`);
      if (rates.length === 0) throw new Error(`the ECB file for ${rateDate} has no rates in it`);
      return {
        rates: [...rates, ...ecbCrossRates(rates)],
        effectiveAt: ecbPublicationTime(rateDate),
        sourceReference: `ECB euro reference rates ${rateDate} (${url}); other pairs calculated from them`,
      };
    },
  };
}
