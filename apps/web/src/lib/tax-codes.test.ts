import { describe, expect, it, vi } from 'vitest';
import {
  addNewRate, changesFrom, dayBefore, emptyForm, filterTaxCodes, formFrom, formProblem, formatRate, listTaxCodes, newRateProblem,
  newTaxCodeBody, versionState, type TaxCode,
} from './tax-codes';

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const code = (over: Partial<TaxCode> = {}): TaxCode => ({
  id: 't1', code: 'VAT11', nameEn: 'VAT 11%', nameAr: 'ضريبة 11%', rate: 11, type: 'VAT', recoverability: 'FULL', calculationBasis: null,
  effectiveFrom: '2026-01-01', effectiveTo: null, reportingBox: null, isActive: true, inUse: false, ...over,
});
const calls = (fetcher: ReturnType<typeof vi.fn>) => fetcher.mock.calls.map((c) => {
  const init = (c as unknown[])[1] as { method?: string; body?: string } | undefined;
  return [init?.method ?? 'GET', String((c as unknown[])[0]), init?.body ? JSON.parse(init.body) : undefined];
});

describe('formProblem', () => {
  const form = { ...emptyForm(), code: 'VAT11', nameEn: 'VAT', rate: '11', effectiveFrom: '2026-01-01' };
  it('accepts a complete form and names the first problem otherwise, in the locale', () => {
    expect(formProblem(form)).toBeNull();
    expect(formProblem({ ...form, code: ' ' })?.text).toBe('Give the code, such as VAT11.');
    expect(formProblem({ ...form, rate: '101' })?.text).toMatch(/from 0 to 100/);
    expect(formProblem({ ...form, rate: '7.12345' })?.text).toMatch(/four decimals/);
    expect(formProblem({ ...form, rate: '-1' })?.text).toMatch(/from 0 to 100/);
    expect(formProblem({ ...form, effectiveTo: '2025-12-31' })?.text).toBe('The end date is before the start date.');
    expect(formProblem({ ...form, nameEn: '' }, 'ar')?.text).toBe('أدخل الاسم بالإنجليزية.');
  });
});

describe('changesFrom', () => {
  it('sends only what changed, with empty fields as null', () => {
    const current = code({ reportingBox: '5' });
    expect(changesFrom(current, formFrom(current))).toEqual({});
    expect(changesFrom(current, { ...formFrom(current), nameAr: ' ', reportingBox: '', effectiveTo: '2026-06-30', rate: '11.0' }))
      .toEqual({ nameAr: null, reportingBox: null, effectiveTo: '2026-06-30' });
  });

  it('builds a create body without empty optional fields', () => {
    expect(newTaxCodeBody({ ...emptyForm(), code: ' WHT ', nameEn: 'Withholding', rate: '7.5', type: 'WHT', recoverability: '', effectiveFrom: '2026-01-01' }))
      .toEqual({ code: 'WHT', nameEn: 'Withholding', rate: 7.5, type: 'WHT', effectiveFrom: '2026-01-01', isActive: true });
  });
});

describe('new rates', () => {
  it('counts the day before in the calendar', () => {
    expect(dayBefore('2026-07-01')).toBe('2026-06-30');
    expect(dayBefore('2026-03-01')).toBe('2026-02-28');
    expect(dayBefore('2027-01-01')).toBe('2026-12-31');
  });

  it('starts a new rate after the current version', () => {
    expect(newRateProblem(code(), '12', '2026-07-01')).toBeNull();
    expect(newRateProblem(code(), '12', '2026-01-01')?.text).toMatch(/after 2026-01-01/);
    expect(newRateProblem(code({ effectiveTo: '2026-06-30' }), '12', '2026-06-30')?.text).toMatch(/until 2026-06-30/);
    expect(newRateProblem(code(), '', '2026-07-01')?.text).toMatch(/percentage/);
  });

  it('ends the current version the day before, then adds the new one', async () => {
    const fetcher = vi.fn(async () => json(200, {}));
    await addNewRate('tok', 'e1', code(), 12, '2026-07-01', { nameEn: ' VAT 12% ', nameAr: 'ضريبة 12%' }, fetcher);
    expect(calls(fetcher)).toEqual([
      ['PATCH', '/api/v1/entities/e1/tax-codes/t1', { effectiveTo: '2026-06-30' }],
      ['POST', '/api/v1/entities/e1/tax-codes', {
        code: 'VAT11', nameEn: 'VAT 12%', nameAr: 'ضريبة 12%', rate: 12, type: 'VAT', recoverability: 'FULL', effectiveFrom: '2026-07-01', isActive: true,
      }],
    ]);
  });

  it('gives the current version its open end back when adding fails', async () => {
    const fetcher = vi.fn()
      .mockResolvedValueOnce(json(200, {}))
      .mockResolvedValueOnce(json(409, { error: 'Tax code VAT11 already has a version from 2026-08-01 with no end date: versions of a code must not overlap' }))
      .mockResolvedValueOnce(json(200, {}));
    await expect(addNewRate('tok', 'e1', code(), 12, '2026-07-01', undefined, fetcher)).rejects.toThrow(/already has a version/);
    expect(calls(fetcher).map(([method, , body]) => [method, body])).toEqual([
      ['PATCH', { effectiveTo: '2026-06-30' }], ['POST', expect.anything()], ['PATCH', { effectiveTo: null }],
    ]);
  });

  it('leaves an already ended version as it is', async () => {
    const fetcher = vi.fn(async () => json(201, { id: 't2' }));
    await addNewRate('tok', 'e1', code({ effectiveTo: '2026-06-30' }), 12, '2026-07-01', undefined, fetcher);
    expect(calls(fetcher).map(([method]) => method)).toEqual(['POST']);
  });
});

describe('listing', () => {
  it('loads every page', async () => {
    const fetcher = vi.fn()
      .mockResolvedValueOnce(json(200, { taxCodes: [code()], nextCursor: 't1' }))
      .mockResolvedValueOnce(json(200, { taxCodes: [code({ id: 't2', code: 'WHT' })], nextCursor: null }));
    expect((await listTaxCodes('tok', 'e1', fetcher)).map((t) => t.code)).toEqual(['VAT11', 'WHT']);
    expect(calls(fetcher).map(([, url]) => url)).toEqual([
      '/api/v1/entities/e1/tax-codes?limit=100', '/api/v1/entities/e1/tax-codes?limit=100&cursor=t1',
    ]);
  });

  it('places each version in time, and hides ended ones unless asked', () => {
    const today = '2026-12-11';
    expect(versionState(code(), today)).toBe('current');
    expect(versionState(code({ effectiveFrom: '2027-01-01' }), today)).toBe('future');
    expect(versionState(code({ effectiveTo: '2026-12-10' }), today)).toBe('ended');
    expect(versionState(code({ effectiveTo: '2026-12-11' }), today)).toBe('current');
    expect(versionState(code({ isActive: false }), today)).toBe('inactive');
    const list = [code(), code({ id: 'old', effectiveTo: '2025-12-31' }), code({ id: 'w', code: 'WHT', type: 'WHT', nameEn: 'Withholding', nameAr: null, reportingBox: '12' })];
    expect(filterTaxCodes(list, '', '', false, today).map((t) => t.id)).toEqual(['t1', 'w']);
    expect(filterTaxCodes(list, '', '', true, today).map((t) => t.id)).toEqual(['t1', 'old', 'w']);
    expect(filterTaxCodes(list, '12', '', false, today).map((t) => t.id)).toEqual(['w']);
    expect(filterTaxCodes(list, 'ضريبة', 'VAT', true, today).map((t) => t.id)).toEqual(['t1', 'old']);
  });

  it('shows rates as percentages, Western digits in Arabic too', () => {
    expect(formatRate(11)).toBe('11%');
    expect(formatRate(7.5)).toBe('7.5%');
    expect(formatRate(1234.5)).toBe('1,234.5%');
  });
});
