import { describe, expect, it } from 'vitest';
import { amountInWords, englishNumber, splitAmount } from './amount-words.js';

const ar = (amount: string, currency = 'LBP') => amountInWords(amount, currency, 'ar');
const en = (amount: string, currency = 'LBP') => amountInWords(amount, currency, 'en');

describe('splitAmount', () => {
  it('reads the API amount strings, rounding to hundredths half up', () => {
    expect(splitAmount('1500000.0000')).toEqual({ whole: 1500000n, cents: 0 });
    expect(splitAmount('12.5')).toEqual({ whole: 12n, cents: 50 });
    expect(splitAmount('0.0049')).toEqual({ whole: 0n, cents: 0 });
    expect(splitAmount('0.005')).toEqual({ whole: 0n, cents: 1 });
    expect(splitAmount('9.9950')).toEqual({ whole: 10n, cents: 0 });
    expect(splitAmount('1,250.75')).toEqual({ whole: 1250n, cents: 75 });
    expect(splitAmount('-3')).toEqual({ whole: 3n, cents: 0 });
    expect(splitAmount('abc')).toBeNull();
    expect(amountInWords('', 'USD')).toBeNull();
  });

  it('keeps every digit of very large amounts', () => {
    expect(splitAmount('987654321987654.12')).toEqual({ whole: 987654321987654n, cents: 12 });
  });
});

describe('English', () => {
  it('spells numbers in groups of three', () => {
    expect(englishNumber(0n)).toBe('zero');
    expect(englishNumber(15n)).toBe('fifteen');
    expect(englishNumber(21n)).toBe('twenty-one');
    expect(englishNumber(100n)).toBe('one hundred');
    expect(englishNumber(1001n)).toBe('one thousand one');
    expect(englishNumber(750000n)).toBe('seven hundred fifty thousand');
    expect(englishNumber(2000000005n)).toBe('two billion five');
    expect(englishNumber(1234567891234n)).toBe('one trillion two hundred thirty-four billion five hundred sixty-seven million eight hundred ninety-one thousand two hundred thirty-four');
  });

  it('names the currency and its cents, and ends with "only"', () => {
    expect(en('1500000.0000')).toBe('One million five hundred thousand Lebanese pounds only');
    expect(en('1', 'USD')).toBe('One US dollar only');
    expect(en('2750.25', 'USD')).toBe('Two thousand seven hundred fifty US dollars and twenty-five cents only');
    expect(en('0.01', 'EUR')).toBe('Zero euros and one cent only');
    expect(en('10.5', 'GBP')).toBe('Ten GBP and 50/100 only');
  });
});

describe('Arabic', () => {
  it('agrees small numbers with a feminine currency (ليرة)', () => {
    expect(ar('1')).toBe('فقط ليرة لبنانية واحدة لا غير');
    expect(ar('2')).toBe('فقط ليرتان لبنانيتان لا غير');
    expect(ar('3')).toBe('فقط ثلاث ليرات لبنانية لا غير');
    expect(ar('10')).toBe('فقط عشر ليرات لبنانية لا غير');
    expect(ar('11')).toBe('فقط إحدى عشرة ليرة لبنانية لا غير');
    expect(ar('12')).toBe('فقط اثنتا عشرة ليرة لبنانية لا غير');
    expect(ar('15')).toBe('فقط خمس عشرة ليرة لبنانية لا غير');
    expect(ar('21')).toBe('فقط إحدى وعشرون ليرة لبنانية لا غير');
    expect(ar('100')).toBe('فقط مئة ليرة لبنانية لا غير');
    expect(ar('200')).toBe('فقط مئتا ليرة لبنانية لا غير');
    expect(ar('305')).toBe('فقط ثلاثمئة وخمس ليرات لبنانية لا غير');
  });

  it('agrees small numbers with a masculine currency (دولار)', () => {
    expect(ar('1', 'USD')).toBe('فقط دولار أمريكي واحد لا غير');
    expect(ar('3', 'USD')).toBe('فقط ثلاثة دولارات أمريكية لا غير');
    expect(ar('11', 'USD')).toBe('فقط أحد عشر دولاراً أمريكياً لا غير');
    expect(ar('12', 'USD')).toBe('فقط اثنا عشر دولاراً أمريكياً لا غير');
    expect(ar('25', 'USD')).toBe('فقط خمسة وعشرون دولاراً أمريكياً لا غير');
    expect(ar('150', 'USD')).toBe('فقط مئة وخمسون دولاراً أمريكياً لا غير');
  });

  it('counts thousands and millions, in construct directly before the currency', () => {
    expect(ar('1000')).toBe('فقط ألف ليرة لبنانية لا غير');
    expect(ar('2000')).toBe('فقط ألفا ليرة لبنانية لا غير');
    expect(ar('3000')).toBe('فقط ثلاثة آلاف ليرة لبنانية لا غير');
    expect(ar('11000')).toBe('فقط أحد عشر ألف ليرة لبنانية لا غير');
    expect(ar('500000')).toBe('فقط خمسمئة ألف ليرة لبنانية لا غير');
    expect(ar('750000.0000')).toBe('فقط سبعمئة وخمسون ألف ليرة لبنانية لا غير');
    expect(ar('200000')).toBe('فقط مئتا ألف ليرة لبنانية لا غير');
    expect(ar('101000')).toBe('فقط مئة ألف وألف ليرة لبنانية لا غير');
    expect(ar('1500000')).toBe('فقط مليون وخمسمئة ألف ليرة لبنانية لا غير');
    expect(ar('2500000')).toBe('فقط مليونان وخمسمئة ألف ليرة لبنانية لا غير');
    expect(ar('2000000')).toBe('فقط مليونا ليرة لبنانية لا غير');
    expect(ar('3000000000')).toBe('فقط ثلاثة مليارات ليرة لبنانية لا غير');
  });

  it('puts a thousand in the accusative when more follows', () => {
    expect(ar('25300')).toBe('فقط خمسة وعشرون ألفاً وثلاثمئة ليرة لبنانية لا غير');
    expect(ar('12000005')).toBe('فقط اثنا عشر مليوناً وخمس ليرات لبنانية لا غير');
    expect(ar('1001')).toBe('فقط ألف وليرة لبنانية واحدة لا غير');
    expect(ar('1002', 'USD')).toBe('فقط ألف ودولاران أمريكيان لا غير');
    expect(ar('1050', 'USD')).toBe('فقط ألف وخمسون دولاراً أمريكياً لا غير');
  });

  it('adds the cents, and writes them as a fraction for a currency it has no names for', () => {
    expect(ar('12.50', 'USD')).toBe('فقط اثنا عشر دولاراً أمريكياً وخمسون سنتاً لا غير');
    expect(ar('0.01', 'USD')).toBe('فقط صفر دولار أمريكي وسنت واحد لا غير');
    expect(ar('10.5', 'GBP')).toBe('فقط عشرة GBP و50/100 لا غير');
  });
});
