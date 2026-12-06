declare const _businessDateBrand: unique symbol;
export type BusinessDate = string & { readonly [_businessDateBrand]: 'BusinessDate' };

declare const _utcDateTimeBrand: unique symbol;
export type UtcDateTime = string & { readonly [_utcDateTimeBrand]: 'UtcDateTime' };

const ISO_DATE_REGEX = /^\d{4}-\d{2}-\d{2}$/;
const ISO_DATETIME_REGEX = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{3})?Z$/;

export function createBusinessDate(date: Date | string): BusinessDate {
  const d = date instanceof Date ? date : new Date(date);
  if (Number.isNaN(d.getTime())) {
    throw new Error('Invalid date');
  }
  const iso = d.toISOString().split('T')[0] ?? '';
  if (!ISO_DATE_REGEX.test(iso)) {
    throw new Error('Invalid business date format');
  }
  return iso as BusinessDate;
}

export function createUtcDateTime(date: Date | string): UtcDateTime {
  const d = date instanceof Date ? date : new Date(date);
  if (Number.isNaN(d.getTime())) {
    throw new Error('Invalid date');
  }
  const iso = d.toISOString();
  if (!ISO_DATETIME_REGEX.test(iso)) {
    throw new Error('Invalid UTC date-time format');
  }
  return iso as UtcDateTime;
}

export function nowUtc(): UtcDateTime {
  return createUtcDateTime(new Date());
}

export function todayBusiness(): BusinessDate {
  return createBusinessDate(new Date());
}

export function parseBusinessDate(value: string): BusinessDate {
  if (!ISO_DATE_REGEX.test(value)) {
    throw new Error(`Invalid business date format: ${value}. Expected YYYY-MM-DD`);
  }
  const d = new Date(value + 'T00:00:00.000Z');
  if (Number.isNaN(d.getTime())) {
    throw new Error(`Invalid business date: ${value}`);
  }
  return value as BusinessDate;
}

export function parseUtcDateTime(value: string): UtcDateTime {
  if (!ISO_DATETIME_REGEX.test(value)) {
    throw new Error(`Invalid UTC date-time format: ${value}. Expected YYYY-MM-DDTHH:mm:ss.sssZ`);
  }
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) {
    throw new Error(`Invalid UTC date-time: ${value}`);
  }
  return value as UtcDateTime;
}

export function addBusinessDays(date: BusinessDate, days: number): BusinessDate {
  const d = new Date(date + 'T00:00:00.000Z');
  d.setUTCDate(d.getUTCDate() + days);
  return createBusinessDate(d);
}

export function diffBusinessDays(from: BusinessDate, to: BusinessDate): number {
  const fromDate = new Date(from + 'T00:00:00.000Z');
  const toDate = new Date(to + 'T00:00:00.000Z');
  const diffMs = toDate.getTime() - fromDate.getTime();
  return Math.round(diffMs / (1000 * 60 * 60 * 24));
}

export function isBefore(a: BusinessDate, b: BusinessDate): boolean {
  return a < b;
}

export function isAfter(a: BusinessDate, b: BusinessDate): boolean {
  return a > b;
}

export function isSameDay(a: BusinessDate, b: BusinessDate): boolean {
  return a === b;
}

export function startOfMonth(date: BusinessDate): BusinessDate {
  return createBusinessDate(date.slice(0, 8) + '01');
}

export function endOfMonth(date: BusinessDate): BusinessDate {
  const d = new Date(date + 'T00:00:00.000Z');
  d.setUTCMonth(d.getUTCMonth() + 1, 0);
  return createBusinessDate(d);
}

export function formatBusinessDate(date: BusinessDate, locale = 'en-US'): string {
  return new Date(date + 'T00:00:00.000Z').toLocaleDateString(locale);
}

export function formatUtcDateTime(date: UtcDateTime, locale = 'en-US'): string {
  return new Date(date).toLocaleString(locale);
}