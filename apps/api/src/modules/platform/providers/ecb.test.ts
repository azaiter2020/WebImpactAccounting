import { describe, expect, it, vi } from 'vitest';
import { configuredRateProvider } from '../rate-feed.js';
import { ECB_90_DAY_URL, ECB_DAILY_URL, ecbCrossRates, ecbProvider, ecbPublicationTime, parseEcbRates } from './ecb.js';

// As the ECB serves them: ' quotes in the daily file, " in the 90-day file.
const DAILY = `<?xml version="1.0" encoding="UTF-8"?>
<gesmes:Envelope xmlns:gesmes="http://www.gesmes.org/xml/2002-08-01" xmlns="http://www.ecb.int/vocabulary/2002-08-01/eurofxref">
	<gesmes:subject>Reference rates</gesmes:subject>
	<Cube>
		<Cube time='2026-12-07'>
			<Cube currency='USD' rate='1.0865'/>
			<Cube currency='JPY' rate='174.31'/>
			<Cube currency='GBP' rate='0.83670'/>
		</Cube>
	</Cube>
</gesmes:Envelope>`;
const NINETY_DAYS = `<?xml version="1.0" encoding="UTF-8"?><gesmes:Envelope><Cube>`
  + `<Cube time="2026-12-07"><Cube currency="USD" rate="1.0865"/></Cube>`
  + `<Cube time="2026-12-04"><Cube currency="USD" rate="1.0811"/><Cube currency="CHF" rate="0.9301"/></Cube>`
  + `</Cube></gesmes:Envelope>`;

const answering = (files: Record<string, string | number>) => vi.fn(async (url: string) => {
  const file = files[url];
  return typeof file === 'number' ? new Response('', { status: file }) : new Response(file ?? '', { status: file === undefined ? 404 : 200 });
});

describe('ECB reference rates', () => {
  it('reads both of the ECB file styles', () => {
    expect([...parseEcbRates(DAILY)]).toEqual([['2026-12-07', [
      { fromCurrency: 'EUR', toCurrency: 'USD', rate: '1.0865' },
      { fromCurrency: 'EUR', toCurrency: 'JPY', rate: '174.31' },
      { fromCurrency: 'EUR', toCurrency: 'GBP', rate: '0.83670' },
    ]]]);
    const days = parseEcbRates(NINETY_DAYS);
    expect([...days.keys()]).toEqual(['2026-12-07', '2026-12-04']);
    expect(days.get('2026-12-04')).toHaveLength(2);
    expect(parseEcbRates('<html>not the file</html>').size).toBe(0);
  });

  it('works out every other pair from the same EUR rates, to 8 decimals', () => {
    const derived = ecbCrossRates([
      { fromCurrency: 'EUR', toCurrency: 'USD', rate: '1.0865' },
      { fromCurrency: 'EUR', toCurrency: 'GBP', rate: '0.83670' },
      { fromCurrency: 'EUR', toCurrency: 'JPY', rate: '174.31' },
    ]);
    const rate = (from: string, to: string) => derived.find((r) => r.fromCurrency === from && r.toCurrency === to);
    expect(derived).toHaveLength(9);
    expect(derived.every((r) => r.source === 'CALCULATED')).toBe(true);
    expect(rate('USD', 'EUR')?.rate).toBe('0.92038656');  // 1 / 1.0865
    expect(rate('GBP', 'USD')?.rate).toBe('1.29855384');  // 1.0865 / 0.8367
    expect(rate('USD', 'GBP')?.rate).toBe('0.77008744');  // 0.8367 / 1.0865
    expect(rate('JPY', 'USD')?.rate).toBe('0.00623315');  // 1.0865 / 174.31
    expect(rate('USD', 'JPY')?.rate).toBe('160.43258168'); // 174.31 / 1.0865
    expect(rate('EUR', 'USD')).toBeUndefined();            // published, not derived
    // Nothing from a rate that isn't above zero; nothing that rounds to zero.
    expect(ecbCrossRates([{ fromCurrency: 'EUR', toCurrency: 'USD', rate: '0' }, { fromCurrency: 'EUR', toCurrency: 'GBP', rate: '1' }]))
      .toEqual([{ fromCurrency: 'GBP', toCurrency: 'EUR', rate: '1.00000000', source: 'CALCULATED' }]);
    expect(ecbCrossRates([{ fromCurrency: 'EUR', toCurrency: 'AAA', rate: '1' }, { fromCurrency: 'EUR', toCurrency: 'BBB', rate: '0.000000001' }])
      .map((r) => `${r.fromCurrency}/${r.toCurrency}`)).toEqual(['AAA/EUR', 'BBB/EUR', 'BBB/AAA']);
  });

  it('dates the rates at 16:00 in Frankfurt', () => {
    expect(ecbPublicationTime('2026-12-07')).toBe('2026-12-07T15:00:00.000Z');
    expect(ecbPublicationTime('2026-07-01')).toBe('2026-07-01T14:00:00.000Z');
  });

  it("gives the day's rates from the daily file", async () => {
    const fetcher = answering({ [ECB_DAILY_URL]: DAILY });
    const result = await ecbProvider(fetcher as unknown as typeof fetch).fetchRates('2026-12-07');
    // 3 published, 3 back to EUR, 6 crosses.
    expect(result.rates).toHaveLength(12);
    expect(result.rates.filter((r) => !r.source)).toHaveLength(3);
    expect(result.effectiveAt).toBe('2026-12-07T15:00:00.000Z');
    expect(result.sourceReference).toBe(`ECB euro reference rates 2026-12-07 (${ECB_DAILY_URL}); other pairs calculated from them`);
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it('gives an earlier day from the 90-day file', async () => {
    const fetcher = answering({ [ECB_DAILY_URL]: DAILY, [ECB_90_DAY_URL]: NINETY_DAYS });
    const result = await ecbProvider(fetcher as unknown as typeof fetch).fetchRates('2026-12-04');
    expect(result.rates.filter((r) => !r.source).map((r) => `${r.toCurrency} ${r.rate}`)).toEqual(['USD 1.0811', 'CHF 0.9301']);
    expect(result.sourceReference).toContain(ECB_90_DAY_URL);
  });

  it('says why there are no rates', async () => {
    const provider = (files: Record<string, string | number>) => ecbProvider(answering(files) as unknown as typeof fetch);
    await expect(provider({ [ECB_DAILY_URL]: DAILY }).fetchRates('2026-12-08'))
      .rejects.toThrow('the ECB has not published rates for 2026-12-08 (latest: 2026-12-07)');
    await expect(provider({ [ECB_DAILY_URL]: DAILY, [ECB_90_DAY_URL]: NINETY_DAYS }).fetchRates('2026-12-05'))
      .rejects.toThrow('the ECB published no rates for 2026-12-05 (a weekend, a TARGET holiday, or more than 90 days ago)');
    await expect(provider({ [ECB_DAILY_URL]: 503 }).fetchRates('2026-12-07')).rejects.toThrow(`the ECB answered 503 for ${ECB_DAILY_URL}`);
    await expect(provider({ [ECB_DAILY_URL]: '<html/>' }).fetchRates('2026-12-07')).rejects.toThrow('the ECB daily file has no rates in it');
  });

  it('is built in, as "ecb", saved as central bank rates not marked official', () => {
    expect(configuredRateProvider('ecb')).toMatchObject({ name: 'ecb', source: 'CENTRAL_BANK', isOfficial: false });
  });
});
