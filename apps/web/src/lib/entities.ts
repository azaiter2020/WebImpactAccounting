/**
 * The tenant's legal entities (API: /api/v1/entities): list, add, change, and
 * deactivate or reactivate. An inactive company's books are read-only: the API
 * refuses changes to it until it is reactivated.
 */

import { readApiError, type ApiError } from './api-error';
import { translate, type Locale, type MessageKey } from './i18n';
import { problemIn, type Problem } from './form-problem';

export type EntityStatus = 'ACTIVE' | 'INACTIVE';

export type EntitySummary = { id: string; name: string; legalName: string; baseCurrency: string; status: string; createdAt: string };

export type EntityDetail = EntitySummary & {
  registrationNumber: string | null;
  taxId: string | null;
  fiscalYearStart: number;
  coaTemplate: string | null;
  updatedAt: string;
};

/** The add/edit form as typed. */
export type EntityForm = { name: string; legalName: string; registrationNumber: string; taxId: string; baseCurrency: string; fiscalYearStart: string };

export const emptyEntityForm = (baseCurrency = ''): EntityForm =>
  ({ name: '', legalName: '', registrationNumber: '', taxId: '', baseCurrency, fiscalYearStart: '1' });

export const formFromEntity = (e: EntityDetail): EntityForm => ({
  name: e.name, legalName: e.legalName, registrationNumber: e.registrationNumber ?? '', taxId: e.taxId ?? '',
  baseCurrency: e.baseCurrency, fiscalYearStart: String(e.fiscalYearStart),
});

/** What stops the form being sent (the API checks the same and more), or null. */
export function entityFormProblem(form: EntityForm, locale: Locale = 'en'): Problem | null {
  const T = (key: MessageKey) => translate(locale, key);
  if (!form.name.trim()) return problemIn('name', T('ent.err.name'));
  if (!form.legalName.trim()) return problemIn('legal', T('ent.err.legalName'));
  if (form.name.trim().length > 255 || form.legalName.trim().length > 255) return problemIn(form.name.trim().length > 255 ? 'name' : 'legal', T('ent.err.long'));
  if (form.registrationNumber.trim().length > 100 || form.taxId.trim().length > 100) return problemIn(form.registrationNumber.trim().length > 100 ? 'reg' : 'tax', T('ent.err.idLong'));
  if (!/^[A-Z]{3}$/.test(form.baseCurrency)) return problemIn('currency', T('ent.err.currency'));
  const month = Number(form.fiscalYearStart);
  if (!Number.isInteger(month) || month < 1 || month > 12) return problemIn('month', T('ent.err.month'));
  return null;
}

/** The body that adds a company. */
export function createEntityBody(form: EntityForm): Record<string, unknown> {
  return {
    name: form.name.trim(),
    legalName: form.legalName.trim(),
    ...(form.registrationNumber.trim() ? { registrationNumber: form.registrationNumber.trim() } : {}),
    ...(form.taxId.trim() ? { taxId: form.taxId.trim() } : {}),
    baseCurrency: form.baseCurrency,
    fiscalYearStart: Number(form.fiscalYearStart),
  };
}

/** Only what changed, so an unchanged base currency or year start is never sent (the API locks them once used). */
export function changedEntityFields(entity: EntityDetail, form: EntityForm): Record<string, unknown> {
  const change: Record<string, unknown> = {};
  if (form.name.trim() !== entity.name) change['name'] = form.name.trim();
  if (form.legalName.trim() !== entity.legalName) change['legalName'] = form.legalName.trim();
  if (form.registrationNumber.trim() !== (entity.registrationNumber ?? '')) change['registrationNumber'] = form.registrationNumber.trim() || null;
  if (form.taxId.trim() !== (entity.taxId ?? '')) change['taxId'] = form.taxId.trim() || null;
  if (form.baseCurrency !== entity.baseCurrency) change['baseCurrency'] = form.baseCurrency;
  if (Number(form.fiscalYearStart) !== entity.fiscalYearStart) change['fiscalYearStart'] = Number(form.fiscalYearStart);
  return change;
}

/** Active companies first, then by name. */
export function sortEntities<T extends Pick<EntitySummary, 'name' | 'status'>>(list: T[]): T[] {
  return [...list].sort((a, b) => Number(b.status === 'ACTIVE') - Number(a.status === 'ACTIVE') || a.name.localeCompare(b.name));
}

/** A month (1-12) by name in the language, e.g. 1 -> January / كانون الثاني. */
export function monthName(month: number, locale: Locale): string {
  return new Intl.DateTimeFormat(locale === 'ar' ? 'ar-LB-u-nu-latn' : 'en-GB', { month: 'long', timeZone: 'UTC' })
    .format(new Date(Date.UTC(2026, month - 1, 1)));
}

type Fetch = typeof fetch;

const headers = (token: string | null, json = false): Record<string, string> => ({
  ...(token ? { Authorization: `Bearer ${token}` } : {}),
  ...(json ? { 'Content-Type': 'application/json' } : {}),
});

const failure = (response: Response, fallback: string): Promise<ApiError> => readApiError(response, fallback);

/** Every company of the tenant, active or not. */
export async function listAllEntities(token: string | null, fetcher: Fetch = fetch): Promise<EntitySummary[]> {
  const all: EntitySummary[] = [];
  let cursor: string | null = null;
  do {
    const query: string = `?limit=100${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`;
    const response = await fetcher(`/api/v1/entities${query}`, { headers: headers(token), cache: 'no-store' });
    if (!response.ok) throw await failure(response, 'Unable to load the legal entities');
    const page: { entities: EntitySummary[]; nextCursor: string | null } = await response.json();
    all.push(...page.entities);
    cursor = page.nextCursor;
  } while (cursor);
  return all;
}

export async function getEntity(token: string | null, id: string, fetcher: Fetch = fetch): Promise<EntityDetail> {
  const response = await fetcher(`/api/v1/entities/${encodeURIComponent(id)}`, { headers: headers(token), cache: 'no-store' });
  if (!response.ok) throw await failure(response, 'Unable to load the legal entity');
  return response.json();
}

export async function createEntity(token: string | null, body: Record<string, unknown>, fetcher: Fetch = fetch): Promise<EntitySummary> {
  const response = await fetcher('/api/v1/entities', { method: 'POST', headers: headers(token, true), body: JSON.stringify(body) });
  if (!response.ok) throw await failure(response, 'Unable to add the legal entity');
  return response.json();
}

export async function updateEntity(token: string | null, id: string, change: Record<string, unknown>, fetcher: Fetch = fetch): Promise<void> {
  const response = await fetcher(`/api/v1/entities/${encodeURIComponent(id)}`, { method: 'PATCH', headers: headers(token, true), body: JSON.stringify(change) });
  if (!response.ok) throw await failure(response, 'Unable to save the legal entity');
}
