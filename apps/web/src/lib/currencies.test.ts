import { describe, expect, it, vi } from 'vitest';
import { arrangeCatalogue, listCatalogue, listCurrencies, lockedReason, setCurrencyUse, type Currency } from './currencies';

const reply = (status: number, body?: unknown) =>
  new Response(body === undefined ? null : JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

const currency = (code: string, over: Partial<Currency> = {}): Currency => ({
  code, nameEn: `${code} name`, nameAr: null, symbol: null, minorUnits: 2, precision: 4,
  isActive: true, enabled: false, entityCurrency: false, restrictedAccounts: 0, cashAccounts: 0, ...over,
});

describe('currencies', () => {
  it('lists the currencies the company uses over every page', async () => {
    const fetcher = vi.fn()
      .mockResolvedValueOnce(reply(200, { currencies: [currency('USD', { enabled: true, entityCurrency: true })], nextCursor: 'USD' }))
      .mockResolvedValueOnce(reply(200, { currencies: [currency('EUR', { enabled: true }), currency('XXX', { enabled: true, isActive: false })], nextCursor: null }));
    expect((await listCurrencies('tok', fetcher)).map((c) => c.code)).toEqual(['EUR', 'USD']);
    expect(fetcher.mock.calls.map((c) => c[0])).toEqual([
      '/api/v1/currencies?limit=100&enabled=true',
      '/api/v1/currencies?limit=100&enabled=true&cursor=USD',
    ]);
  });

  it('lists the whole catalogue for choosing, in use or not', async () => {
    const fetcher = vi.fn().mockResolvedValueOnce(reply(200, { currencies: [currency('USD', { enabled: true }), currency('EUR')], nextCursor: null }));
    expect((await listCatalogue('tok', fetcher)).map((c) => [c.code, c.enabled])).toEqual([['EUR', false], ['USD', true]]);
    expect(fetcher.mock.calls[0]![0]).toBe('/api/v1/currencies?limit=100');
  });

  it("says why a currency can't be stopped", async () => {
    const fetcher = vi.fn().mockResolvedValueOnce(reply(409, { error: "USD is the base currency of one of the company's legal entities: it stays in use" }));
    await expect(setCurrencyUse('tok', 'USD', false, fetcher)).rejects.toThrow(/base currency/);
    expect(fetcher.mock.calls[0]![0]).toBe('/api/v1/currencies/USD');
    expect(fetcher.mock.calls[0]![1]).toMatchObject({ method: 'PUT', body: JSON.stringify({ enabled: false }) });
    expect(lockedReason(currency('USD', { entityCurrency: true, enabled: true }))).toMatch(/always in use/);
    expect(lockedReason(currency('EUR', { enabled: true }))).toBeNull();
    expect(lockedReason(currency('CHF', { enabled: true, restrictedAccounts: 2 }))).toBe('2 active accounts take only CHF: deactivate them first');
    expect(lockedReason(currency('EUR', { enabled: true, cashAccounts: 1 }))).toBe('1 active cash account is in EUR: deactivate it first');
    expect(lockedReason(currency('EUR', { enabled: true, consolidationGroups: 2 }))).toBe('2 active consolidation groups report in EUR');
    expect(lockedReason(currency('EUR', { enabled: true, consolidationGroups: 0 }))).toBeNull();
  });

  it('puts the currencies in use first and searches code and names', () => {
    const catalogue = [currency('AED'), currency('EUR', { enabled: true, nameEn: 'Euro' }), currency('SAR', { nameAr: 'ريال سعودي' }), currency('USD', { enabled: true })];
    expect(arrangeCatalogue(catalogue, '').map((c) => c.code)).toEqual(['EUR', 'USD', 'AED', 'SAR']);
    expect(arrangeCatalogue(catalogue, 'eur').map((c) => c.code)).toEqual(['EUR']);
    expect(arrangeCatalogue(catalogue, 'euro').map((c) => c.code)).toEqual(['EUR']);
    expect(arrangeCatalogue(catalogue, 'ريال').map((c) => c.code)).toEqual(['SAR']);
  });
});

describe('currencies in Arabic', () => {
  it('explains a locked currency in Arabic', () => {
    expect(lockedReason(currency('LBP', { entityCurrency: true }), 'ar')).toBe('العملة الأساسية لكيان قانوني: مستخدمة دائماً');
    expect(lockedReason(currency('USD', { restrictedAccounts: 2 }), 'ar')).toBe('حسابات نشطة لا تقبل إلا USD (2): أوقفها أولاً');
  });
});
