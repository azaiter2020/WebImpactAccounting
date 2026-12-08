declare const _currencyCodeBrand: unique symbol;
export type CurrencyCode = string & { readonly [_currencyCodeBrand]: 'CurrencyCode' };

export interface CurrencyInfo {
  code: CurrencyCode;
  nameEn: string;
  nameAr: string;
  symbol: string;
  minorUnits: number;
  precision: number;
  isActive: boolean;
}

const CURRENCIES: Record<string, CurrencyInfo> = {
  USD: { code: 'USD' as CurrencyCode, nameEn: 'US Dollar', nameAr: 'دولار أمريكي', symbol: '$', minorUnits: 2, precision: 4, isActive: true },
  LBP: { code: 'LBP' as CurrencyCode, nameEn: 'Lebanese Pound', nameAr: 'ليرة لبنانية', symbol: 'ل.ل.', minorUnits: 0, precision: 4, isActive: true },
  EUR: { code: 'EUR' as CurrencyCode, nameEn: 'Euro', nameAr: 'يورو', symbol: '€', minorUnits: 2, precision: 4, isActive: true },
  GBP: { code: 'GBP' as CurrencyCode, nameEn: 'British Pound', nameAr: 'جنيه إسترليني', symbol: '£', minorUnits: 2, precision: 4, isActive: true },
  SAR: { code: 'SAR' as CurrencyCode, nameEn: 'Saudi Riyal', nameAr: 'ريال سعودي', symbol: 'ر.س', minorUnits: 2, precision: 4, isActive: true },
  AED: { code: 'AED' as CurrencyCode, nameEn: 'UAE Dirham', nameAr: 'درهم إماراتي', symbol: 'د.إ', minorUnits: 2, precision: 4, isActive: true },
  KWD: { code: 'KWD' as CurrencyCode, nameEn: 'Kuwaiti Dinar', nameAr: 'دينار كويتي', symbol: 'د.ك', minorUnits: 3, precision: 6, isActive: true },
  QAR: { code: 'QAR' as CurrencyCode, nameEn: 'Qatari Riyal', nameAr: 'ريال قطري', symbol: 'ر.ق', minorUnits: 2, precision: 4, isActive: true },
  BHD: { code: 'BHD' as CurrencyCode, nameEn: 'Bahraini Dinar', nameAr: 'دينار بحريني', symbol: 'ب.د', minorUnits: 3, precision: 6, isActive: true },
  OMR: { code: 'OMR' as CurrencyCode, nameEn: 'Omani Rial', nameAr: 'ريال عماني', symbol: 'ر.ع', minorUnits: 3, precision: 6, isActive: true },
  JOD: { code: 'JOD' as CurrencyCode, nameEn: 'Jordanian Dinar', nameAr: 'دينار أردني', symbol: 'د.أ', minorUnits: 3, precision: 6, isActive: true },
  EGP: { code: 'EGP' as CurrencyCode, nameEn: 'Egyptian Pound', nameAr: 'جنيه مصري', symbol: 'ج.م', minorUnits: 2, precision: 4, isActive: true },
  TRY: { code: 'TRY' as CurrencyCode, nameEn: 'Turkish Lira', nameAr: 'ليرة تركية', symbol: '₺', minorUnits: 2, precision: 4, isActive: true },
  CHF: { code: 'CHF' as CurrencyCode, nameEn: 'Swiss Franc', nameAr: 'فرنك سويسري', symbol: 'CHF', minorUnits: 2, precision: 4, isActive: true },
  CNY: { code: 'CNY' as CurrencyCode, nameEn: 'Chinese Yuan', nameAr: '人民币', symbol: '¥', minorUnits: 2, precision: 4, isActive: true },
  JPY: { code: 'JPY' as CurrencyCode, nameEn: 'Japanese Yen', nameAr: 'ين ياباني', symbol: '¥', minorUnits: 0, precision: 4, isActive: true },
};

export function createCurrencyCode(code: string): CurrencyCode {
  const upper = code.toUpperCase();
  if (!(upper in CURRENCIES)) {
    throw new Error(`Unsupported currency code: ${code}`);
  }
  return upper as CurrencyCode;
}

export function getCurrencyInfo(code: CurrencyCode): CurrencyInfo {
  const info = CURRENCIES[code];
  if (!info) {
    throw new Error(`Currency not found: ${code}`);
  }
  return info;
}

export function getCurrencyPrecision(code: CurrencyCode): number {
  return CURRENCIES[code]?.precision ?? 4;
}

export function getCurrencyMinorUnits(code: CurrencyCode): number {
  return CURRENCIES[code]?.minorUnits ?? 2;
}

export function getCurrencySymbol(code: CurrencyCode): string {
  return CURRENCIES[code]?.symbol ?? code;
}

export function getCurrencyName(code: CurrencyCode, locale = 'en'): string {
  const info = CURRENCIES[code];
  if (!info) return code;
  return locale === 'ar' ? info.nameAr : info.nameEn;
}

export function isValidCurrencyCode(code: string): boolean {
  return code.toUpperCase() in CURRENCIES;
}

export function listActiveCurrencies(): CurrencyInfo[] {
  return Object.values(CURRENCIES).filter(c => c.isActive);
}

export function formatCurrencyAmount(amount: number, code: CurrencyCode, locale = 'en-US'): string {
  const info = CURRENCIES[code];
  if (!info) return new Intl.NumberFormat(locale, { style: 'currency', currency: code }).format(amount);
  return new Intl.NumberFormat(locale, {
    style: 'currency',
    currency: code,
    minimumFractionDigits: info.minorUnits,
    maximumFractionDigits: info.minorUnits,
  }).format(amount);
}

/**
 * Parses a user-entered amount such as "1,234.56", "1.234,56", "$ 1 234.5" or "-12,5".
 * When both separators appear, the last one is the decimal separator. A lone comma
 * is a thousands separator only in groups of three ("1,234" / "1,234,567"),
 * otherwise it is the decimal separator ("12,5").
 */
export function parseCurrencyAmount(value: string, _code: CurrencyCode): number {
  const negative = /^\s*[-(]|-\s*$|\)\s*$/.test(value.replace(/[^\d.,()\-\s]/g, '').trim());
  let digits = value.replace(/[^\d.,]/g, '');

  const lastDot = digits.lastIndexOf('.');
  const lastComma = digits.lastIndexOf(',');
  if (lastDot !== -1 && lastComma !== -1) {
    const decimalSep = lastDot > lastComma ? '.' : ',';
    const groupSep = decimalSep === '.' ? ',' : '.';
    digits = digits.split(groupSep).join('').replace(decimalSep, '.');
  } else if (lastComma !== -1) {
    digits = /^\d{1,3}(,\d{3})+$/.test(digits) ? digits.split(',').join('') : digits.replace(',', '.');
  } else if (/^\d{1,3}(\.\d{3}){2,}$/.test(digits)) {
    digits = digits.split('.').join(''); // "1.234.567" — dots as thousands separators
  }

  if (!/^\d+(\.\d+)?$|^\.\d+$/.test(digits)) {
    throw new Error(`Invalid currency amount: ${value}`);
  }
  const parsed = parseFloat(digits);
  return negative ? -parsed : parsed;
}