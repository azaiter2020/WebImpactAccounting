import { Money, type MoneyInput } from '@impact-erp/domain';

/**
 * Working out an employee's pay from their basic salary and pay items
 * (migration 20261220150000). Pure: the routes read the items and store the
 * result on the payroll line (details), so a payslip shows how each amount
 * was reached.
 *
 * Order: basic; earnings (fixed, or a percentage of basic) make gross pay;
 * deductions and contributions that are fixed or a percentage of basic or
 * gross (up to a ceiling); then BRACKETS deductions on the taxable pay: gross less
 * the earnings marked not taxable and the pre-tax deductions, less the item's
 * tax-free allowance (its amount, or the employee's own: family deductions), with
 * the result rounded up to a multiple when the item says so (migration
 * 20261226380000). Rates are the company's (PD-007, docs/lebanon): nothing here
 * knows a tax rate.
 *
 * A draft run can override an item's amount for one employee (overtime this
 * month, a one-off bonus): the amount given is used as it is.
 */

export const ELEMENT_KINDS = ['EARNING', 'DEDUCTION', 'CONTRIBUTION'] as const;
export type ElementKind = (typeof ELEMENT_KINDS)[number];
/**
 * HOURLY: an earning paid for hours typed on the run (overtime): the basic salary divided by the hours a month it
 * covers (the item's amount, or the employee's own), times the hours, plus the item's rate as a premium (50: +50%).
 */
export const ELEMENT_CALCULATIONS = ['FIXED', 'PERCENT_OF_BASIC', 'PERCENT_OF_GROSS', 'BRACKETS', 'HOURLY'] as const;
export type ElementCalculation = (typeof ELEMENT_CALCULATIONS)[number];

/** One step of a progressive table: the rate on the part of the base up to upTo (null: everything above). */
export type Bracket = { upTo: string | null; rate: string };

export type PayElement = {
  id: string; code: string; name: string; nameAr: string | null;
  kind: ElementKind; calculation: ElementCalculation;
  amount: MoneyInput; rate: MoneyInput; ceiling: MoneyInput | null; brackets: Bracket[];
  preTax: boolean; sortOrder: number;
  /** An earning left out of the tax base when false (a transport allowance). */
  taxable?: boolean | undefined;
  /** An earning left out of the pay that percent-of-gross items apply to when false (a transport allowance outside social security). */
  inGrossBase?: boolean | undefined;
  /** A table's result is rounded up to a multiple of this (null: to the cent). */
  roundUpTo?: MoneyInput | null | undefined;
};

/** An item as it applies to one employee: their own amount or rate, when they have one. */
export type EmployeeElement = PayElement & { ownAmount?: MoneyInput | null; ownRate?: MoneyInput | null };

export type PayDetail = {
  /** null for the basic salary. */
  elementId: string | null;
  code: string; name: string; nameAr: string | null;
  kind: 'BASIC' | ElementKind;
  calculation: ElementCalculation | 'BASIC';
  /** What a percentage or table was applied to. */
  base: string | null;
  rate: string | null;
  amount: string;
  /** The amount was typed on the run, not worked out. */
  overridden: boolean;
  /** A table's tax-free allowance, taken off before the brackets (older lines leave it out). */
  allowance?: string | null;
  /** An hourly item's hours typed on the run; its base is then the hourly basic and its rate the premium. */
  hours?: string | null;
};

export type PayResult = { gross: string; deductions: string; contributions: string; net: string; details: PayDetail[] };

/** Amounts on a payslip are in the currency's cents. */
const PLACES = 2;
const round = (m: MoneyInput) => Money.round(m, PLACES);
const text = (m: MoneyInput) => Money.toString(m);

/** Why an item cannot be set up this way, or null. */
export function elementProblem(e: Pick<PayElement, 'kind' | 'calculation' | 'rate' | 'brackets' | 'preTax' | 'taxable' | 'roundUpTo' | 'inGrossBase'> & { amount?: MoneyInput }): { code: string; problem: string } | null {
  if (e.calculation === 'HOURLY' && e.kind !== 'EARNING') {
    return { code: 'payroll_element_hourly_earning', problem: 'Only an earning is paid by the hour' };
  }
  if (e.calculation === 'HOURLY' && !Money.isPositive(e.amount ?? 0)) {
    return { code: 'payroll_element_hourly_hours', problem: 'Give the hours a month the basic salary covers' };
  }
  if (e.taxable === false && e.kind !== 'EARNING') {
    return { code: 'payroll_element_taxable_earning', problem: 'Only an earning can be left out of the tax base' };
  }
  if (e.inGrossBase === false && e.kind !== 'EARNING') {
    return { code: 'payroll_element_gross_base_earning', problem: 'Only an earning can be left out of the pay that percentages of gross apply to' };
  }
  if (e.roundUpTo !== null && e.roundUpTo !== undefined && e.calculation !== 'BRACKETS') {
    return { code: 'payroll_element_round_up_table', problem: 'Only a table of brackets is rounded up' };
  }
  if (e.kind === 'EARNING' && (e.calculation === 'PERCENT_OF_GROSS' || e.calculation === 'BRACKETS')) {
    return { code: 'payroll_element_earning_calculation', problem: 'An earning is a fixed amount, a percentage of basic salary or paid by the hour' };
  }
  if (e.calculation === 'BRACKETS' && e.kind !== 'DEDUCTION') {
    return { code: 'payroll_element_brackets_deduction', problem: 'Only a deduction can be worked out from a table of brackets' };
  }
  if (e.preTax && (e.kind !== 'DEDUCTION' || e.calculation === 'BRACKETS')) {
    return { code: 'payroll_element_pre_tax', problem: 'Only a deduction that is not itself a table can be taken before tax' };
  }
  if ((e.calculation === 'PERCENT_OF_BASIC' || e.calculation === 'PERCENT_OF_GROSS') && !Money.isPositive(e.rate)) {
    return { code: 'payroll_element_rate_missing', problem: 'Give the percentage' };
  }
  if (e.calculation === 'BRACKETS') {
    if (e.brackets.length === 0) return { code: 'payroll_element_brackets_missing', problem: 'Give the brackets of the table' };
    let previous = Money.orZero(0);
    for (const [i, b] of e.brackets.entries()) {
      const last = i === e.brackets.length - 1;
      if (b.upTo === null && !last) return { code: 'payroll_element_brackets_order', problem: 'Only the last bracket can be open-ended' };
      if (b.upTo !== null && !Money.gt(b.upTo, previous)) return { code: 'payroll_element_brackets_order', problem: 'Each bracket must go higher than the one before' };
      if (Money.isNegative(b.rate) || Money.gt(b.rate, 100)) return { code: 'payroll_element_brackets_rate', problem: 'A bracket rate is between 0 and 100' };
      if (b.upTo !== null) previous = Money.orZero(b.upTo);
    }
  }
  return null;
}

/** Progressive amount: each bracket's rate on the part of the base inside it. */
export function bracketAmount(base: MoneyInput, brackets: Bracket[]): string {
  let total = Money.orZero(0);
  let floor = Money.orZero(0);
  for (const b of brackets) {
    if (!Money.gt(base, floor)) break;
    const top = b.upTo === null ? Money.orZero(base) : Money.min(base, b.upTo);
    total = Money.add(total, Money.div(Money.mul(Money.sub(top, floor), b.rate), 100));
    if (b.upTo === null) break;
    floor = Money.orZero(b.upTo);
  }
  return text(round(total));
}

/** Rounded up to a multiple of `step` (none: as it is). */
export function roundUp(amount: MoneyInput, step: MoneyInput | null): string {
  if (step === null || !Money.isPositive(step)) return text(round(amount));
  const steps = Money.div(amount, step);
  const whole = Money.round(steps, 0);
  const up = Money.lt(whole, steps) ? Money.add(whole, 1) : whole;
  return text(round(Money.mul(up, step)));
}

const capped = (base: MoneyInput, ceiling: MoneyInput | null) => (ceiling === null || ceiling === undefined ? Money.orZero(base) : Money.min(base, ceiling));
const percentOf = (base: MoneyInput, rate: MoneyInput) => round(Money.div(Money.mul(base, rate), 100));

/**
 * An employee's pay for a run. `overrides` maps an item id to the amount typed
 * on the run. Items are worked out in their sort order within each step.
 */
export function calculatePay(
  basic: MoneyInput, items: EmployeeElement[], overrides: Record<string, MoneyInput> = {},
  basicName = { name: 'Basic salary', nameAr: 'الراتب الأساسي' },
  /** Hours typed on the run for hourly items, by item id; none is 0. */
  hours: Record<string, MoneyInput> = {},
): PayResult | { code: string; problem: string } {
  const basicAmount = round(basic);
  if (Money.isNegative(basicAmount)) return { code: 'payroll_amount_negative', problem: 'Payroll amounts cannot be negative' };
  const details: PayDetail[] = [{
    elementId: null, code: 'BASIC', name: basicName.name, nameAr: basicName.nameAr, kind: 'BASIC', calculation: 'BASIC',
    base: null, rate: null, amount: text(basicAmount), overridden: false,
  }];
  const ordered = [...items].sort((a, b) => a.sortOrder - b.sortOrder || a.code.localeCompare(b.code));
  const rateOf = (e: EmployeeElement) => (e.ownRate !== null && e.ownRate !== undefined ? e.ownRate : e.rate);
  const add = (e: EmployeeElement, amount: MoneyInput, base: MoneyInput | null, rate: MoneyInput | null, allowance: MoneyInput | null = null, worked: MoneyInput | null = null) => {
    const override = overrides[e.id];
    details.push({
      elementId: e.id, code: e.code, name: e.name, nameAr: e.nameAr, kind: e.kind, calculation: e.calculation,
      base: override === undefined && base !== null ? text(base) : null,
      rate: override === undefined && rate !== null ? text(rate) : null,
      amount: text(override === undefined ? amount : round(override)),
      overridden: override !== undefined,
      ...(allowance !== null ? { allowance: override === undefined ? text(round(allowance)) : null } : {}),
      ...(worked !== null ? { hours: text(worked) } : {}),
    });
  };
  const fixedOrPercent = (e: EmployeeElement, basicBase: MoneyInput, grossBase: MoneyInput) => {
    if (e.calculation === 'FIXED') return add(e, round(e.ownAmount ?? e.amount), null, null);
    if (e.calculation === 'HOURLY') {
      const covered = e.ownAmount ?? e.amount;
      const worked = Money.orZero(hours[e.id] ?? 0);
      // No hours a month to divide by pays nothing (the API refuses setting it so).
      const exact = Money.isPositive(covered) ? Money.div(basicBase, covered) : Money.orZero(0);
      return add(e, round(Money.div(Money.mul(Money.mul(exact, worked), Money.add(100, rateOf(e))), 100)), Money.round(exact, 4), rateOf(e), null, worked);
    }
    const base = capped(e.calculation === 'PERCENT_OF_BASIC' ? basicBase : grossBase, e.ceiling);
    return add(e, percentOf(base, rateOf(e)), base, rateOf(e));
  };

  for (const e of ordered.filter((x) => x.kind === 'EARNING')) fixedOrPercent(e, basicAmount, basicAmount);
  const sumOf = (kind: PayDetail['kind']) => Money.sum(details.filter((d) => d.kind === kind).map((d) => d.amount));
  const gross = Money.add(basicAmount, sumOf('EARNING'));

  const earningsWhere = (left: (e: EmployeeElement | undefined) => boolean) =>
    Money.sum(details.filter((d) => d.kind === 'EARNING' && left(ordered.find((e) => e.id === d.elementId))).map((d) => d.amount));
  const grossBase = Money.sub(gross, earningsWhere((e) => e?.inGrossBase === false));
  for (const e of ordered.filter((x) => x.kind !== 'EARNING' && x.calculation !== 'BRACKETS')) fixedOrPercent(e, basicAmount, grossBase);
  const preTax = Money.sum(details.filter((d) => d.kind === 'DEDUCTION' && ordered.find((e) => e.id === d.elementId)?.preTax).map((d) => d.amount));
  const untaxed = earningsWhere((e) => e?.taxable === false);
  const taxable = Money.max(Money.sub(Money.sub(gross, untaxed), preTax), 0);
  for (const e of ordered.filter((x) => x.calculation === 'BRACKETS')) {
    // The item's amount is its tax-free allowance for the period; an employee's own replaces it.
    const allowance = e.ownAmount !== null && e.ownAmount !== undefined ? e.ownAmount : e.amount;
    const base = Money.max(Money.sub(taxable, Money.orZero(allowance ?? 0)), 0);
    add(e, roundUp(bracketAmount(base, e.brackets), e.roundUpTo ?? null), base, null, Money.orZero(allowance ?? 0));
  }

  if (details.some((d) => Money.isNegative(d.amount))) return { code: 'payroll_amount_negative', problem: 'Payroll amounts cannot be negative' };
  const deductions = sumOf('DEDUCTION');
  const contributions = sumOf('CONTRIBUTION');
  const net = Money.sub(gross, deductions);
  if (Money.isNegative(net)) return { code: 'payroll_deductions_exceed', problem: 'An employee\'s deductions cannot be more than their gross pay' };
  return { gross: text(gross), deductions: text(deductions), contributions: text(contributions), net: text(net), details };
}
