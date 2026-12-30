/**
 * A legal entity's tax codes (API: /api/v1/entities/:entityId/tax-codes). A code
 * that something already names (inUse) keeps what it charged: its code, rate,
 * type, start date, recoverability and calculation basis. A new rate is a new
 * version of the code: the current one ends the day before, the new one starts
 * then. Versions of a code never overlap. Which rates apply is for the tax
 * reviewer (PD-007); this screen only records them.
 */

import { readApiError, type ApiError } from './api-error';
import { translate, type Locale, type MessageKey } from './i18n';
import { problemIn, type Problem } from './form-problem';

export const TAX_TYPES = ['VAT', 'WHT', 'INCOME', 'CUSTOM'] as const;
export type TaxType = (typeof TAX_TYPES)[number];
export const RECOVERABILITY = ['FULL', 'PARTIAL', 'NONE'] as const;
export type Recoverability = (typeof RECOVERABILITY)[number];

export type TaxCode = {
  id: string;
  code: string;
  nameEn: string;
  nameAr: string | null;
  rate: number;
  type: TaxType;
  recoverability: Recoverability | null;
  calculationBasis: string | null;
  effectiveFrom: string;
  effectiveTo: string | null;
  reportingBox: string | null;
  isActive: boolean;
  /** Something names it: what it charged can no longer change. */
  inUse: boolean;
  /** Loaded from public sources and not yet accepted by the company (older APIs leave it out). */
  source?: string | null;
};

/** The form's fields, as typed. */
export type TaxCodeForm = {
  code: string; nameEn: string; nameAr: string; rate: string; type: TaxType; recoverability: Recoverability | '';
  calculationBasis: string; effectiveFrom: string; effectiveTo: string; reportingBox: string; isActive: boolean;
};

type Fetch = typeof fetch;

const headers = (token: string, json = false): Record<string, string> => ({
  ...(json ? { 'Content-Type': 'application/json' } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}),
});

const failure = (response: Response, fallback: string): Promise<ApiError> => readApiError(response, fallback);

const base = (entityId: string) => `/api/v1/entities/${encodeURIComponent(entityId)}/tax-codes`;

/** Every tax code of the entity, every version, by code then start date. */
export async function listTaxCodes(token: string, entityId: string, fetcher: Fetch = fetch): Promise<TaxCode[]> {
  const all: TaxCode[] = [];
  let cursor: string | null = null;
  do {
    const query = new globalThis.URLSearchParams({ limit: '100' });
    if (cursor) query.set('cursor', cursor);
    const response = await fetcher(`${base(entityId)}?${query.toString()}`, { headers: headers(token), cache: 'no-store' });
    if (!response.ok) throw await failure(response, 'Unable to load the tax codes');
    const page: { taxCodes: TaxCode[]; nextCursor: string | null } = await response.json();
    all.push(...page.taxCodes);
    cursor = page.nextCursor;
  } while (cursor);
  return all;
}

export async function createTaxCode(token: string, entityId: string, body: Record<string, unknown>, fetcher: Fetch = fetch): Promise<{ id: string }> {
  const response = await fetcher(base(entityId), { method: 'POST', headers: headers(token, true), body: JSON.stringify(body) });
  if (!response.ok) throw await failure(response, 'Unable to add the tax code');
  return response.json();
}

export async function updateTaxCode(token: string, entityId: string, id: string, change: Record<string, unknown>, fetcher: Fetch = fetch): Promise<TaxCode> {
  const response = await fetcher(`${base(entityId)}/${encodeURIComponent(id)}`, { method: 'PATCH', headers: headers(token, true), body: JSON.stringify(change) });
  if (!response.ok) throw await failure(response, 'Unable to save the tax code');
  return response.json();
}

export const emptyForm = (): TaxCodeForm => ({
  code: '', nameEn: '', nameAr: '', rate: '', type: 'VAT', recoverability: 'FULL', calculationBasis: '',
  effectiveFrom: '', effectiveTo: '', reportingBox: '', isActive: true,
});

export const formFrom = (t: TaxCode): TaxCodeForm => ({
  code: t.code, nameEn: t.nameEn, nameAr: t.nameAr ?? '', rate: String(t.rate), type: t.type, recoverability: t.recoverability ?? '',
  calculationBasis: t.calculationBasis ?? '', effectiveFrom: t.effectiveFrom, effectiveTo: t.effectiveTo ?? '', reportingBox: t.reportingBox ?? '',
  isActive: t.isActive,
});

const DATE = /^\d{4}-\d{2}-\d{2}$/;

/** What stops the form from being saved, in the locale (null: nothing). */
export function formProblem(form: TaxCodeForm, locale: Locale = 'en'): Problem | null {
  const t = (key: MessageKey) => translate(locale, key);
  if (!form.code.trim()) return problemIn('code', t('tax.pv.code'));
  if (form.code.trim().length > 50) return problemIn('code', t('tax.pv.codeLong'));
  if (!form.nameEn.trim()) return problemIn('name', t('tax.pv.name'));
  if (form.nameEn.trim().length > 255 || form.nameAr.trim().length > 255) return problemIn(form.nameEn.trim().length > 255 ? 'name' : 'name-ar', t('tax.pv.nameLong'));
  const rate = Number(form.rate);
  if (form.rate.trim() === '' || !Number.isFinite(rate) || rate < 0 || rate > 100 || !/^\d+(\.\d{1,4})?$/.test(form.rate.trim())) return problemIn('rate', t('tax.pv.rate'));
  if (!DATE.test(form.effectiveFrom)) return problemIn('from', t('tax.pv.from'));
  if (form.effectiveTo && !DATE.test(form.effectiveTo)) return problemIn('to', t('tax.pv.to'));
  if (form.effectiveTo && form.effectiveTo < form.effectiveFrom) return problemIn('to', t('tax.pv.order'));
  return null;
}

const trimmedOrNull = (s: string) => (s.trim() ? s.trim() : null);

/** The body to create a tax code from the form. */
export function newTaxCodeBody(form: TaxCodeForm): Record<string, unknown> {
  return {
    code: form.code.trim(), nameEn: form.nameEn.trim(), ...(form.nameAr.trim() ? { nameAr: form.nameAr.trim() } : {}),
    rate: Number(form.rate), type: form.type, ...(form.recoverability ? { recoverability: form.recoverability } : {}),
    ...(form.calculationBasis.trim() ? { calculationBasis: form.calculationBasis.trim() } : {}),
    effectiveFrom: form.effectiveFrom, ...(form.effectiveTo ? { effectiveTo: form.effectiveTo } : {}),
    ...(form.reportingBox.trim() ? { reportingBox: form.reportingBox.trim() } : {}), isActive: form.isActive,
  };
}

/** Only what the form changes on the tax code (empty: nothing to save). */
export function changesFrom(current: TaxCode, form: TaxCodeForm): Record<string, unknown> {
  const next: Record<string, unknown> = {
    code: form.code.trim(), nameEn: form.nameEn.trim(), nameAr: trimmedOrNull(form.nameAr), rate: Number(form.rate), type: form.type,
    recoverability: form.recoverability || null, calculationBasis: trimmedOrNull(form.calculationBasis), effectiveFrom: form.effectiveFrom,
    effectiveTo: form.effectiveTo || null, reportingBox: trimmedOrNull(form.reportingBox), isActive: form.isActive,
  };
  return Object.fromEntries(Object.entries(next).filter(([key, value]) => (current as Record<string, unknown>)[key] !== value));
}

/** The day before a date (YYYY-MM-DD), in the calendar, not a time zone. */
export function dayBefore(date: string): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - 1);
  return d.toISOString().slice(0, 10);
}

/** What stops a new rate from starting on `from` (null: nothing). */
export function newRateProblem(current: TaxCode, rate: string, from: string, locale: Locale = 'en'): Problem | null {
  const t = (key: MessageKey, vars?: Record<string, string>) => translate(locale, key, vars);
  const value = Number(rate);
  if (rate.trim() === '' || !Number.isFinite(value) || value < 0 || value > 100 || !/^\d+(\.\d{1,4})?$/.test(rate.trim())) return problemIn('rate', t('tax.pv.rate'));
  if (!DATE.test(from)) return problemIn('from', t('tax.pv.from'));
  if (from <= current.effectiveFrom) return problemIn('from', t('tax.nr.after', { date: current.effectiveFrom }));
  if (current.effectiveTo && from <= current.effectiveTo) return problemIn('from', t('tax.nr.afterEnd', { date: current.effectiveTo }));
  return null;
}

/**
 * A new rate for the code from `from`: ends the current version the day before
 * (if it has no end yet), then adds the new version with everything else the
 * same but its names (a name often states the rate). If adding fails, the
 * current version gets its end back.
 */
export async function addNewRate(
  token: string, entityId: string, current: TaxCode, rate: number, from: string,
  names: { nameEn: string; nameAr: string } = { nameEn: current.nameEn, nameAr: current.nameAr ?? '' }, fetcher: Fetch = fetch,
): Promise<void> {
  const endsBefore = !current.effectiveTo;
  if (endsBefore) await updateTaxCode(token, entityId, current.id, { effectiveTo: dayBefore(from) }, fetcher);
  try {
    await createTaxCode(token, entityId, newTaxCodeBody({ ...formFrom(current), ...names, rate: String(rate), effectiveFrom: from, effectiveTo: '' }), fetcher);
  } catch (e) {
    if (endsBefore) await updateTaxCode(token, entityId, current.id, { effectiveTo: null }, fetcher).catch(() => undefined);
    throw e;
  }
}

/** Where a version stands on `today`. */
export function versionState(t: TaxCode, today: string): 'inactive' | 'future' | 'current' | 'ended' {
  if (!t.isActive) return 'inactive';
  if (t.effectiveFrom > today) return 'future';
  if (t.effectiveTo && t.effectiveTo < today) return 'ended';
  return 'current';
}

export const typeLabel = (type: TaxType, locale: Locale = 'en') => translate(locale, `tax.type.${type}` as MessageKey);
export const recoverabilityLabel = (r: Recoverability, locale: Locale = 'en') => translate(locale, `tax.rec.${r}` as MessageKey);

/** The rate as a percentage, up to four decimals (11%, 7.5%): amounts read the same in every language here. */
export const formatRate = (rate: number) => `${rate.toLocaleString('en-US', { maximumFractionDigits: 4 })}%`;

/** The tax codes whose code, names or reporting box contain the search, and of the type, if chosen. */
export function filterTaxCodes(list: TaxCode[], search: string, type: TaxType | '', showEnded: boolean, today: string): TaxCode[] {
  const term = search.trim().toLowerCase();
  return list.filter((t) => (!type || t.type === type)
    && (showEnded || versionState(t, today) !== 'ended')
    && (!term || [t.code, t.nameEn, t.nameAr ?? '', t.reportingBox ?? ''].some((s) => s.toLowerCase().includes(term))));
}
