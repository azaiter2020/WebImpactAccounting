import { describe, expect, it } from 'vitest';
import { MESSAGES, dirOf, localeCookie, localeOr, roleName, translate, type MessageKey } from './i18n';
import { breadcrumb, searchScreens, screenLabel, sectionTitle, SECTIONS } from './navigation';

describe('translate', () => {
  it('fills {placeholders} and leaves unknown ones as they are', () => {
    expect(translate('en', 'search.none', { query: 'xyz' })).toBe('No screen matches “xyz”.');
    expect(translate('ar', 'overview.margin', { value: '47.0' })).toBe('هامش 47.0% من الإيرادات');
    expect(translate('en', 'overview.toPost')).toBe('{count} approved, waiting to post');
  });

  it('keeps dates in order inside Arabic text, and leaves plain numbers and English as they are', () => {
    expect(translate('ar', 'rep.at', { date: '2026-12-10' })).toBe('في \u20662026-12-10\u2069');
    expect(translate('en', 'rep.at', { date: '2026-12-10' })).toBe('At 2026-12-10');
    expect(translate('ar', 'overview.daysLeft', { count: 22 })).toBe('الأيام المتبقية: 22');
  });

  it('keeps a signed amount, or an amount with its currency, in order inside Arabic text', () => {
    expect(translate('ar', 'bank.rec.differs')).toBe('غير متطابق');
    expect(translate('ar', 'bank.csv.column', { n: '-2,500.00' })).toBe('العمود \u2066-2,500.00\u2069');
    expect(translate('ar', 'bank.csv.column', { n: '0.00 LBP' })).toBe('العمود \u20660.00 LBP\u2069');
    expect(translate('ar', 'bank.csv.column', { n: '(15)' })).toBe('العمود \u2066(15)\u2069');
    expect(translate('ar', 'bank.csv.column', { n: 3 })).toBe('العمود 3');
    expect(translate('en', 'bank.csv.column', { n: '-2,500.00' })).toBe('Column -2,500.00');
  });

  it('has Arabic text for every key, with the same placeholders', () => {
    const placeholders = (text: string) => [...text.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();
    for (const key of Object.keys(MESSAGES.en) as MessageKey[]) {
      expect(MESSAGES.ar[key].trim(), key).not.toBe('');
      expect(placeholders(MESSAGES.ar[key]), key).toEqual(placeholders(MESSAGES.en[key]));
    }
  });
});

describe('locale helpers', () => {
  it('reads a locale or falls back to English, and gives its direction and cookie', () => {
    expect(localeOr('ar')).toBe('ar');
    expect(localeOr('fr')).toBe('en');
    expect(localeOr(undefined)).toBe('en');
    expect(dirOf('ar')).toBe('rtl');
    expect(dirOf('en')).toBe('ltr');
    expect(localeCookie('ar')).toMatch(/^impact\.locale=ar; path=\/; max-age=\d+; samesite=lax$/);
  });

  it('names roles in either language, and unknown roles in words', () => {
    expect(roleName('ar', 'chief_accountant')).toBe('رئيس المحاسبين');
    expect(roleName('en', 'chief_accountant')).toBe('Chief accountant');
    expect(roleName('ar', 'night_auditor')).toBe('night auditor');
  });
});

describe('the menu in Arabic', () => {
  it('has an Arabic label for every screen and section', () => {
    for (const section of SECTIONS) {
      expect(sectionTitle(section.title, 'ar'), section.title).not.toBe(section.title);
      for (const link of section.links) expect(screenLabel(link.key, link.label, 'ar'), link.key).not.toBe(link.label);
    }
  });

  it('gives the breadcrumb and finds screens by their Arabic or English names', () => {
    expect(breadcrumb('trial-balance', 'ar')).toEqual({ section: 'التقارير', label: 'ميزان المراجعة' });
    // Like "balance" in English: the label starting with it first, then the one containing it.
    expect(searchScreens(SECTIONS, 'ميزان', 'ar').map((m) => m.label)).toEqual(['ميزان المراجعة', 'الميزانية العمومية']);
    const english = searchScreens(SECTIONS, 'trial', 'ar');
    expect(english[0]).toMatchObject({ label: 'ميزان المراجعة', section: 'التقارير' });
  });
});
