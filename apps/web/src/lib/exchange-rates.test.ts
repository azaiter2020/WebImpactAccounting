import { describe, expect, it, vi } from 'vitest';
import {
  bigMove, createRate, deleteRate, describeRateType, describeSource, inverseRate, listRates, newRateForm, rateFormProblem, rateInput,
  type RateForm,
} from './exchange-rates';

const reply = (status: number, body?: unknown) =>
  new Response(body === undefined ? null : JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

describe('API calls', () => {
  it('lists with filters, cursor and limit', async () => {
    const fetcher = vi.fn().mockResolvedValue(reply(200, { rates: [], nextCursor: null }));
    await listRates('tok', { fromCurrency: 'EUR', toCurrency: undefined, rateType: 'SPOT' }, 'c1', 1, fetcher);
    expect(fetcher.mock.calls[0]![0]).toBe('/api/v1/exchange-rates?limit=1&fromCurrency=EUR&rateType=SPOT&cursor=c1');
  });

  it('records and deletes rates, passing the API refusals on', async () => {
    const fetcher = vi.fn()
      .mockResolvedValueOnce(reply(201, { id: 'r1' }))
      .mockResolvedValueOnce(reply(409, { error: 'A SPOT rate from EUR to USD is already recorded at 2026-12-08T00:00:00.000Z' }))
      .mockResolvedValueOnce(reply(204))
      .mockResolvedValueOnce(reply(409, { error: 'An FX revaluation used this rate' }));
    const input = rateInput({ ...newRateForm('2026-12-08', 'USD'), fromCurrency: 'EUR', rate: '1.15' });
    expect(await createRate('tok', input, fetcher)).toEqual({ id: 'r1' });
    await expect(createRate('tok', input, fetcher)).rejects.toThrow(/already recorded/);
    await deleteRate('tok', 'r1', fetcher);
    await expect(deleteRate('tok', 'r1', fetcher)).rejects.toThrow(/revaluation used this rate/);
    expect(fetcher.mock.calls.map((c) => [c[1]?.method, c[0]])).toEqual([
      ['POST', '/api/v1/exchange-rates'], ['POST', '/api/v1/exchange-rates'],
      ['DELETE', '/api/v1/exchange-rates/r1'], ['DELETE', '/api/v1/exchange-rates/r1'],
    ]);
  });
});

describe('the entry form', () => {
  const form = (over: Partial<RateForm> = {}): RateForm => ({ ...newRateForm('2026-12-08', 'USD'), fromCurrency: 'EUR', rate: '1.15', ...over });

  it('starts as a spot rate typed in today, quoted in the given currency', () => {
    expect(newRateForm('2026-12-08', 'LBP')).toEqual({
      fromCurrency: '', toCurrency: 'LBP', rateType: 'SPOT', rate: '', date: '2026-12-08', source: 'MANUAL', sourceReference: '', isOfficial: false,
    });
  });

  it('names what is missing or wrong', () => {
    expect(rateFormProblem(form())).toBeNull();
    expect(rateFormProblem(form({ fromCurrency: '' }))?.text).toMatch(/currency the rate is for/);
    expect(rateFormProblem(form({ toCurrency: '' }))?.text).toMatch(/quoted in/);
    expect(rateFormProblem(form({ toCurrency: 'EUR' }))?.text).toMatch(/two different currencies/);
    expect(rateFormProblem(form({ date: '' }))?.text).toMatch(/date/);
    for (const rate of ['', '0', '-1', '1.12345678901234567', 'abc']) expect(rateFormProblem(form({ rate }))?.text).toMatch(/Give the rate/);
  });

  it('sends the rate from the start of its date, with a reference only when given', () => {
    expect(rateInput(form({ rate: '89500.00', sourceReference: '  BDL 12 ', isOfficial: true, source: 'CENTRAL_BANK' }))).toEqual({
      fromCurrency: 'EUR', toCurrency: 'USD', rateType: 'SPOT', rate: 89500, effectiveAt: '2026-12-08T00:00:00.000Z',
      source: 'CENTRAL_BANK', sourceReference: 'BDL 12', isOfficial: true,
    });
    expect(rateInput(form())).not.toHaveProperty('sourceReference');
  });

  it('shows the rate the other way round', () => {
    expect(inverseRate('1.25')).toBe('0.8');
    expect(inverseRate('89500')).toBe('0.000011173184');
    expect(inverseRate('x')).toBeNull();
  });

  it('flags a rate more than 10% from the last one', () => {
    expect(bigMove('1.15', 1.1)).toBeNull();
    expect(bigMove('11.5', 1.15)).toBeCloseTo(9);
    expect(bigMove('1', 1.15)).toBeCloseTo(-0.1304, 3);
    expect(bigMove('1.15', null)).toBeNull();
  });

  it('describes types and sources', () => {
    expect(describeRateType('CLOSING')).toBe('Closing');
    expect(describeSource('CENTRAL_BANK')).toBe('Central bank');
    expect(describeSource('toString')).toBe('toString');
  });
});

describe('exchange rates in Arabic', () => {
  it('names rate types, sources and form problems in Arabic', () => {
    expect(describeRateType('CLOSING', 'ar')).toBe('إقفال');
    expect(describeRateType('ODD', 'ar')).toBe('ODD');
    expect(describeSource('CENTRAL_BANK', 'ar')).toBe('المصرف المركزي');
    const form = { ...newRateForm('2026-12-11', 'LBP'), fromCurrency: 'LBP' };
    expect(rateFormProblem(form, 'ar')?.text).toBe('اختر عملتين مختلفتين.');
  });
});
