/**
 * The Lebanese tax codes and payroll items from public sources (API: /entities/:id/rule-packs/lebanon).
 * Not reviewed by a CPA: each loaded row carries its source until the company accepts it.
 */
import { amountString, parseAmount } from './amounts';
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
  /** Notice of termination by full years of service; the last step has no upper bound. Older APIs leave it out. */
  notice?: NoticeRule;
  /** Sick leave a year by months of service. Older APIs leave it out. */
  sickLeave?: SickLeaveRule;
  /** End-of-service indemnity. Older APIs leave it out. */
  endOfService?: EndOfServiceRule;
  /** Maternity leave length. Older APIs leave it out. */
  maternity?: { weeks: number; days: number; fullPay: boolean; reference: string };
};
export type SickLeaveRule = {
  reference: string;
  scale: Array<{ serviceMonthsFrom: number; fullPayMonths: string; halfPayMonths: string; disputed: boolean }>;
};
export type EndOfServiceRule = {
  reference: string; wageMonthsPerYear: number; earlyLeaving: Array<{ serviceYearsUpTo: number; percent: number }>;
};
export type NoticeRule = { reference: string; scale: Array<{ serviceYearsBelow: number | null; months: number }> };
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

/** Full years from one ISO date to another (0 when the end is not after the start), or null for a date that is not one. */
export function fullYears(start: string, end: string): number | null {
  const a = /^(\d{4})-(\d{2})-(\d{2})$/.exec(start);
  const b = /^(\d{4})-(\d{2})-(\d{2})$/.exec(end);
  if (!a || !b) return null;
  let years = Number(b[1]) - Number(a[1]);
  if (b[2]! + b[3]! < a[2]! + a[3]!) years -= 1;
  return Math.max(years, 0);
}

/** Full months from one ISO date to another (0 when the end is not after the start), or null for a date that is not one. */
export function fullMonths(start: string, end: string): number | null {
  const a = /^(\d{4})-(\d{2})-(\d{2})$/.exec(start);
  const b = /^(\d{4})-(\d{2})-(\d{2})$/.exec(end);
  if (!a || !b) return null;
  const months = (Number(b[1]) - Number(a[1])) * 12 + Number(b[2]) - Number(a[2]) - (Number(b[3]) < Number(a[3]) ? 1 : 0);
  return Math.max(months, 0);
}

/** The sick leave step for service from `start` to `onDate`: the step (null before the first) and the months served. */
export function sickLeaveFor(start: string, onDate: string, rule: SickLeaveRule): { months: number; step: SickLeaveRule['scale'][number] | null } | null {
  const months = fullMonths(start, onDate);
  if (months === null) return null;
  return { months, step: [...rule.scale].reverse().find((s) => months >= s.serviceMonthsFrom) ?? null };
}

/**
 * The end-of-service indemnity for service from `start` to `end` at a monthly wage: the rule's months of wage for
 * each year, counting full months as twelfths, exact to the ten-thousandth (half up); with the share if the employee
 * leaves work early (null past the last step). Null when a date or the wage cannot be read.
 */
export function indemnityFor(start: string, end: string, monthlyWage: string, rule: EndOfServiceRule):
  { months: number; amount: string; early: { percent: number; amount: string } | null } | null {
  const months = fullMonths(start, end);
  const wage = parseAmount(monthlyWage);
  if (months === null || wage === null) return null;
  const share = (scaled: bigint, num: bigint, den: bigint) => (scaled * num * BigInt(2) + den) / (den * BigInt(2));
  const full = share(wage, BigInt(months * rule.wageMonthsPerYear), BigInt(12));
  const step = rule.earlyLeaving.find((s) => months <= s.serviceYearsUpTo * 12);
  return {
    months, amount: amountString(full),
    early: step ? { percent: step.percent, amount: amountString(share(full, BigInt(step.percent), BigInt(100))) } : null,
  };
}

/** The notice for a contract that ends on `end` after starting on `start`, from the rule's scale; null when it cannot be told. */
export function noticeFor(start: string, end: string, rule: NoticeRule): { years: number; months: number } | null {
  const years = fullYears(start, end);
  if (years === null) return null;
  const step = rule.scale.find((s) => s.serviceYearsBelow === null || years < s.serviceYearsBelow);
  return step ? { years, months: step.months } : null;
}

/** The rate typed for converting LBP, or a problem: a number above zero, at most 8 decimals. */
export function lbpRateProblem(typed: string): boolean {
  const value = typed.trim();
  return !/^\d+(\.\d{1,8})?$/.test(value) || !(Number(value) > 0);
}
