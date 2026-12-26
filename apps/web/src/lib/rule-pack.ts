/**
 * The Lebanese tax codes and payroll items from public sources (API: /entities/:id/rule-packs/lebanon).
 * Not reviewed by a CPA: each loaded row carries its source until the company accepts it.
 */
import { readApiError } from './api-error';

type Fetch = typeof fetch;

export type PackTaxCode = { code: string; nameEn: string; nameAr: string; rate: number; type: string; reference: string; present: boolean };
export type PackPayrollItem = { code: string; name: string; nameAr: string; kind: string; reference: string; present: boolean; note?: string; noteAr?: string };
export type LebanonPack = {
  version: string; document: string; reviewed: boolean; companyCurrency: string; packCurrency: string;
  taxCodes: PackTaxCode[]; payrollItems: PackPayrollItem[];
};
export type Loaded = { created: string[]; skipped: string[] };

const id = (entityId: string) => encodeURIComponent(entityId);

async function send<T>(token: string | null, target: string, method: string, body: unknown, fallback: string, fetcher: Fetch): Promise<T> {
  const response = await fetcher(target, {
    method,
    headers: { ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    cache: 'no-store',
  });
  if (!response.ok) throw await readApiError(response, fallback);
  return (await response.json()) as T;
}

export const getLebanonPack = (token: string | null, entityId: string, fetcher: Fetch = fetch) =>
  send<LebanonPack>(token, `/api/v1/entities/${id(entityId)}/rule-packs/lebanon`, 'GET', undefined, 'Unable to load the Lebanese rules', fetcher);

export const loadLebanonTaxCodes = (token: string | null, entityId: string, effectiveFrom: string, fetcher: Fetch = fetch) =>
  send<Loaded>(token, `/api/v1/entities/${id(entityId)}/rule-packs/lebanon/tax-codes`, 'POST', { effectiveFrom }, 'Unable to load the tax codes', fetcher);

/** `lbpPerUnit`: the LBP for one unit of the company's currency, as the company types it; null for an LBP company. */
export const loadLebanonPayrollItems = (token: string | null, entityId: string, lbpPerUnit: string | null, fetcher: Fetch = fetch) =>
  send<Loaded>(token, `/api/v1/entities/${id(entityId)}/rule-packs/lebanon/payroll-items`, 'POST', lbpPerUnit === null ? {} : { lbpPerUnit }, 'Unable to load the payroll items', fetcher);

/** The rate typed for converting LBP, or a problem: a number above zero, at most 8 decimals. */
export function lbpRateProblem(typed: string): boolean {
  const value = typed.trim();
  return !/^\d+(\.\d{1,8})?$/.test(value) || !(Number(value) > 0);
}
