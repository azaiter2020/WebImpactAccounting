import { describe, expect, it, vi } from 'vitest';
import { LoadRefusedError, MAX_ROWS, deleteSharedRate, listSharedRates, loadSharedRates, parseRatesFile } from './platform-rates';

const reply = (status: number, body?: unknown) =>
  new Response(body === undefined ? null : JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

describe('parseRatesFile', () => {
  it('reads rates with a header, comments, blank lines and any of three separators', () => {
    const { rows, problems } = parseRatesFile([
      'From,To,Type,Rate,Date',
      '# central bank bulletin 48',
      'eur,usd,closing,1.0821,2026-11-30',
      '',
      'USD;LBP;CLOSING;89500;2026-11-30',
      'GBP\tUSD\tSPOT\t1.26330000\t2026-12-01T09:30:00+02:00',
      '"CHF","USD","AVERAGE","1.13","2026-11-30"',
    ].join('\r\n'));
    expect(problems).toEqual([]);
    expect(rows).toEqual([
      { line: 3, fromCurrency: 'EUR', toCurrency: 'USD', rateType: 'CLOSING', rate: 1.0821, effectiveAt: '2026-11-30T00:00:00.000Z' },
      { line: 5, fromCurrency: 'USD', toCurrency: 'LBP', rateType: 'CLOSING', rate: 89500, effectiveAt: '2026-11-30T00:00:00.000Z' },
      { line: 6, fromCurrency: 'GBP', toCurrency: 'USD', rateType: 'SPOT', rate: 1.2633, effectiveAt: '2026-12-01T07:30:00.000Z' },
      { line: 7, fromCurrency: 'CHF', toCurrency: 'USD', rateType: 'AVERAGE', rate: 1.13, effectiveAt: '2026-11-30T00:00:00.000Z' },
    ]);
  });

  it('names each bad line', () => {
    const { rows, problems } = parseRatesFile([
      'EUR,USD,CLOSING,1.08',
      'EURO,USD,CLOSING,1.08,2026-11-30',
      'EUR,EUR,CLOSING,1,2026-11-30',
      'EUR,USD,DAILY,1.08,2026-11-30',
      'EUR,USD,CLOSING,-1,2026-11-30',
      'EUR,USD,CLOSING,1.12345678901234567,2026-11-30',
      'EUR,USD,CLOSING,1.08,2026-02-30',
      'EUR,USD,CLOSING,1.08,30/11/2026',
      'EUR,USD,SPOT,1.08,2026-11-30',
      'EUR,USD,SPOT,1.09,2026-11-30',
    ].join('\n'));
    expect(rows).toHaveLength(2);
    expect(problems).toEqual([
      { line: 1, error: 'Expected 5 values (from, to, type, rate, date), found 4' },
      { line: 2, error: 'Currencies are three-letter codes, such as EUR' },
      { line: 3, error: 'A rate is between two different currencies' },
      { line: 4, error: 'Unknown rate type "DAILY": use SPOT, CLOSING, AVERAGE, AGREED, HISTORICAL' },
      { line: 5, error: '"-1" is not a positive rate with at most sixteen decimals' },
      { line: 6, error: '"1.12345678901234567" is not a positive rate with at most sixteen decimals' },
      { line: 7, error: '"2026-02-30" is not a date (YYYY-MM-DD) or an ISO time' },
      { line: 8, error: '"30/11/2026" is not a date (YYYY-MM-DD) or an ISO time' },
      { line: 10, error: 'The same rate as line 9' },
    ]);
  });

  it('treats a first line starting with "from" as a header only before any rate', () => {
    expect(parseRatesFile('EUR,USD,SPOT,1,2026-11-30\nfrom,to,type,rate,date').problems).toHaveLength(1);
  });

  it(`refuses more than ${MAX_ROWS} rates in one load`, () => {
    const lines = Array.from({ length: MAX_ROWS + 1 }, (_, i) =>
      `EUR,USD,SPOT,1.08,${new Date(Date.UTC(2020, 0, 1) + i * 86_400_000).toISOString().slice(0, 10)}`);
    expect(parseRatesFile(lines.join('\n')).problems).toEqual([{ line: MAX_ROWS + 1, error: `At most ${MAX_ROWS} rates in one load: split the file` }]);
  });
});

describe('API calls', () => {
  const { rows } = parseRatesFile('# file\nEUR,USD,CLOSING,1.0821,2026-11-30\nGBP,USD,CLOSING,1.2633,2026-11-30');

  it('loads the rows without their line numbers', async () => {
    const fetcher = vi.fn().mockResolvedValue(reply(201, { created: 2, unchanged: 0, rates: [] }));
    expect(await loadSharedRates('tok', rows, { source: 'CENTRAL_BANK', sourceReference: ' bulletin 48 ', isOfficial: true }, fetcher))
      .toMatchObject({ created: 2 });
    expect(fetcher.mock.calls[0]![0]).toBe('/api/v1/platform/exchange-rates');
    expect(JSON.parse(fetcher.mock.calls[0]![1].body)).toEqual({
      rates: [
        { fromCurrency: 'EUR', toCurrency: 'USD', rateType: 'CLOSING', rate: 1.0821, effectiveAt: '2026-11-30T00:00:00.000Z' },
        { fromCurrency: 'GBP', toCurrency: 'USD', rateType: 'CLOSING', rate: 1.2633, effectiveAt: '2026-11-30T00:00:00.000Z' },
      ],
      source: 'CENTRAL_BANK', sourceReference: 'bulletin 48', isOfficial: true,
    });
  });

  it('maps a refusal back to the lines of the file', async () => {
    const fetcher = vi.fn().mockResolvedValue(reply(409, {
      error: '1 rate(s) differ from the shared rates on file; nothing was loaded',
      problems: [{ index: 1, error: 'A shared CLOSING rate GBP/USD at 2026-11-30T00:00:00.000Z is already 1.26, not 1.2633' }],
    }));
    const error = await loadSharedRates('tok', rows, { source: 'PROVIDER', sourceReference: '', isOfficial: false }, fetcher).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(LoadRefusedError);
    expect((error as LoadRefusedError).problems).toEqual([{ line: 3, error: expect.stringMatching(/already 1.26/) }]);
    expect(JSON.parse(fetcher.mock.calls[0]![1].body)).not.toHaveProperty('sourceReference');
  });

  it('lists and deletes shared rates', async () => {
    const fetcher = vi.fn().mockResolvedValueOnce(reply(200, { rates: [], nextCursor: null })).mockResolvedValueOnce(reply(204))
      .mockResolvedValueOnce(reply(409, { error: "A company's FX revaluation used this rate" }));
    await listSharedRates('tok', { fromCurrency: 'EUR', rateType: 'CLOSING' }, 'c1', fetcher);
    await deleteSharedRate('tok', 'r1', fetcher);
    await expect(deleteSharedRate('tok', 'r1', fetcher)).rejects.toThrow(/revaluation used this rate/);
    expect(fetcher.mock.calls.map((c) => c[0])).toEqual([
      '/api/v1/platform/exchange-rates?limit=50&fromCurrency=EUR&rateType=CLOSING&cursor=c1',
      '/api/v1/platform/exchange-rates/r1',
      '/api/v1/platform/exchange-rates/r1',
    ]);
  });
});

describe('parseRatesFile in Arabic', () => {
  it('explains a bad line', () => {
    const { problems } = parseRatesFile('EUR,EUR,CLOSING,1,2026-11-30', 'ar');
    expect(problems).toEqual([{ line: 1, error: 'السعر يكون بين عملتين مختلفتين' }]);
  });
});
