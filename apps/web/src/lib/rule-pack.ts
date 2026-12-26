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
  /** Older APIs leave it out. */
  annualLeave?: { days: string; minimumServiceMonths: number; reference: string };
  /** In LBP; present: the company already has a minimum wage. Older APIs leave it out. */
  minimumWage?: { amount: string; effectiveFrom: string; reference: string; present: boolean };
};
/** set false: the company already had a minimum wage, kept as it was. */
export type MinimumWageLoaded = { set: boolean; minimumMonthlyWage: string | null; source: string | null };
/** Employee numbers: given the days, already with an entitlement (kept), not yet served the minimum. */
export type LeaveLoaded = { set: string[]; kept: string[]; tooNew: string[] };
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

/** Sets the company's minimum monthly wage from the pack, unless it has one. `lbpPerUnit` as for the payroll items. */
export const loadLebanonMinimumWage = (token: string | null, entityId: string, lbpPerUnit: string | null, fetcher: Fetch = fetch) =>
  send<MinimumWageLoaded>(token, `/api/v1/entities/${id(entityId)}/rule-packs/lebanon/minimum-wage`, 'POST', lbpPerUnit === null ? {} : { lbpPerUnit }, 'Unable to set the minimum wage', fetcher);

/** Gives the labour-law annual leave to active employees with no entitlement who have served the minimum by `asOf`. */
export const loadLebanonAnnualLeave = (token: string | null, entityId: string, asOf: string, fetcher: Fetch = fetch) =>
  send<LeaveLoaded>(token, `/api/v1/entities/${id(entityId)}/rule-packs/lebanon/annual-leave`, 'POST', { asOf }, 'Unable to set the annual leave', fetcher);

/** The rate typed for converting LBP, or a problem: a number above zero, at most 8 decimals. */
export function lbpRateProblem(typed: string): boolean {
  const value = typed.trim();
  return !/^\d+(\.\d{1,8})?$/.test(value) || !(Number(value) > 0);
}
