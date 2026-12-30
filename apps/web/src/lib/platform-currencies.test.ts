import { describe, expect, it, vi } from 'vitest';
import {
  activeLocked, addCurrency, currencyChanges, currencyFormProblem, currencyInput, decimalsLocked, editForm, filterCatalogue,
  listCatalogue, newCurrencyForm, updateCurrency, type CatalogueCurrency,
} from './platform-currencies';

const reply = (status: number, body?: unknown) =>
  new Response(body === undefined ? null : JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

const currency = (code: string, over: Partial<CatalogueCurrency> = {}): CatalogueCurrency => ({
  code, nameEn: `${code} name`, nameAr: null, symbol: null, minorUnits: 2, precision: 4, isActive: true, companies: 0, entities: 0, ...over,
});
const catalogue = [currency('EUR', { nameEn: 'Euro', companies: 3 }), currency('USD', { companies: 5, entities: 2 }), currency('XAU', { isActive: false })];

describe('platform currency catalogue', () => {
  it('loads, adds and changes currencies', async () => {
    const fetcher = vi.fn()
      .mockResolvedValueOnce(reply(200, { currencies: catalogue }))
      .mockResolvedValueOnce(reply(201, currency('KES')))
      .mockResolvedValueOnce(reply(409, { error: 'USD is the base currency of a legal entity: it stays active' }));
    expect(await listCatalogue('tok', fetcher)).toEqual(catalogue);
    await addCurrency('tok', { ...newCurrencyForm(), code: ' kes ', nameEn: ' Kenyan shilling ', symbol: 'KSh' }, fetcher);
    expect(fetcher.mock.calls[1]![0]).toBe('/api/v1/platform/currencies');
    expect(JSON.parse(fetcher.mock.calls[1]![1].body)).toEqual({ code: 'KES', nameEn: 'Kenyan shilling', symbol: 'KSh', minorUnits: 2, precision: 4, isActive: true });
    await expect(updateCurrency('tok', 'USD', { isActive: false }, fetcher)).rejects.toThrow(/stays active/);
    expect(fetcher.mock.calls[2]![1]).toMatchObject({ method: 'PATCH', body: '{"isActive":false}' });
  });

  it('checks a new currency as the server would', () => {
    const form = { ...newCurrencyForm(), code: 'kes', nameEn: 'Kenyan shilling' };
    expect(currencyFormProblem(form, catalogue)).toBeNull();
    expect(currencyFormProblem({ ...form, code: 'KE' }, catalogue)?.text).toMatch(/three letters/);
    expect(currencyFormProblem({ ...form, code: 'eur' }, catalogue)?.text).toBe('EUR is already in the catalogue.');
    expect(currencyFormProblem({ ...form, nameEn: ' ' }, catalogue)?.text).toMatch(/English name/);
    expect(currencyFormProblem({ ...form, minorUnits: '7' }, catalogue)?.text).toMatch(/0 to 6/);
    expect(currencyFormProblem({ ...form, minorUnits: '1.5' }, catalogue)?.text).toMatch(/0 to 6/);
    expect(currencyFormProblem({ ...form, precision: '1' }, catalogue)?.text).toMatch(/2 to 10/);
    expect(currencyInput({ ...form, nameAr: ' ', symbol: '' })).toEqual({ code: 'KES', nameEn: 'Kenyan shilling', minorUnits: 2, precision: 4, isActive: true });
  });

  it("keeps a used currency's decimals and a base currency active", () => {
    const usd = catalogue[1]!;
    expect(decimalsLocked(usd)).toBe('USD is used by 5 companies: its decimals stay as they are.');
    expect(activeLocked(usd)).toBe('USD is the base currency of 2 legal entities: it stays active.');
    expect(decimalsLocked(catalogue[2]!)).toBeNull();
    expect(activeLocked(catalogue[0]!)).toBeNull();
    expect(currencyFormProblem({ ...editForm(usd), minorUnits: '3' }, catalogue, usd)?.text).toMatch(/decimals stay/);
    expect(currencyFormProblem({ ...editForm(usd), isActive: false }, catalogue, usd)?.text).toMatch(/stays active/);
    expect(currencyFormProblem({ ...editForm(usd), nameEn: 'US dollar' }, catalogue, usd)).toBeNull();
  });

  it('sends only what changed', () => {
    const eur = catalogue[0]!;
    expect(currencyChanges(eur, editForm(eur))).toEqual({});
    expect(currencyChanges(eur, { ...editForm(eur), nameAr: 'يورو', symbol: '€', isActive: false }))
      .toEqual({ nameAr: 'يورو', symbol: '€', isActive: false });
    expect(currencyChanges({ ...eur, symbol: '€' }, { ...editForm(eur), symbol: ' ' })).toEqual({ symbol: null });
  });

  it('filters by search and by active', () => {
    expect(filterCatalogue(catalogue, '', 'all').map((c) => c.code)).toEqual(['EUR', 'USD', 'XAU']);
    expect(filterCatalogue(catalogue, '', 'inactive').map((c) => c.code)).toEqual(['XAU']);
    expect(filterCatalogue(catalogue, 'euro', 'active').map((c) => c.code)).toEqual(['EUR']);
  });
});

describe('in Arabic', () => {
  it('explains locks and form problems', () => {
    const usd = catalogue[1]!;
    expect(decimalsLocked(usd, 'ar')).toBe('تستخدم USD شركاتٌ عددها 5: تبقى خاناتها العشرية كما هي.');
    expect(activeLocked(usd, 'ar')).toBe('USD العملة الأساسية لكيانات قانونية عددها 2: تبقى نشطة.');
    expect(currencyFormProblem({ ...newCurrencyForm(), code: 'KE' }, catalogue, null, 'ar')?.text).toBe('الرمز ثلاثة أحرف، مثل EUR.');
  });
});
