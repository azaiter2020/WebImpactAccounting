/**
 * Lebanese tax codes and payroll items as public sources give them, for a company to load
 * (docs/lebanon/LEBANON_RULES_PUBLIC_SOURCES.md, collected 2026-12-26 at the owner's request, transport allowance
 * brought up to date 2026-12-30).
 *
 * NOT REVIEWED BY A CPA OR PAYROLL SPECIALIST (PD-007). Each value is loaded as company data
 * carrying its source, so the company can correct it without a release, and the app's logic
 * holds no Lebanese rule. Amounts are LBP; a company keeping its books in another currency
 * types the LBP rate it uses (PD-005: the app never picks a rate).
 */
import { Money } from '@impact-erp/domain';
import type { Bracket, ElementCalculation, ElementKind } from '../assets-tax-payroll-projects/payroll-calc.js';

export const LEBANON_PACK_VERSION = '2026-12-30';
export const LEBANON_PACK_DOCUMENT = 'docs/lebanon/LEBANON_RULES_PUBLIC_SOURCES.md';

const PWC = 'PwC Worldwide Tax Summaries, Lebanon (reviewed 1 Jul 2026)';
const DELOITTE = 'Deloitte Lebanon Highlights 2026';
const NSSF_805 = 'Decree 887 (14 Aug 2025), NSSF memo 805';
const NSSF_831 = 'Decree 2923 (24 Apr 2026), NSSF memo 831';

/** The note a loaded row carries: where it came from, and that nobody qualified has checked it. */
export const sourceNote = (reference: string) =>
  `Lebanon pack ${LEBANON_PACK_VERSION}, from public sources, not reviewed by a CPA: ${reference} (${LEBANON_PACK_DOCUMENT})`;

export type PackTaxCode = {
  code: string; nameEn: string; nameAr: string; rate: number; type: 'VAT' | 'WHT';
  recoverability: 'FULL' | 'NONE' | null; reference: string;
};

export const LEBANON_TAX_CODES: PackTaxCode[] = [
  { code: 'LB-VAT-11', nameEn: 'VAT 11%', nameAr: 'ضريبة القيمة المضافة 11%', rate: 11, type: 'VAT', recoverability: 'FULL', reference: `Law 64/2017; VAT Law 379/2001 Art. 25; ${PWC}` },
  { code: 'LB-VAT-0', nameEn: 'VAT 0%, zero-rated (exports, services used abroad)', nameAr: 'ضريبة القيمة المضافة 0% (تصدير وخدمات تُستعمل في الخارج)', rate: 0, type: 'VAT', recoverability: 'FULL', reference: 'VAT Law Arts. 19-21' },
  { code: 'LB-VAT-EX', nameEn: 'VAT exempt (input VAT not recoverable)', nameAr: 'معفى من ضريبة القيمة المضافة (لا تُسترد ضريبة المشتريات)', rate: 0, type: 'VAT', recoverability: 'NONE', reference: 'VAT Law Arts. 16-17' },
  { code: 'LB-WHT-SRV', nameEn: 'Withholding 8.5%, non-resident services, royalties, technical fees', nameAr: 'اقتطاع 8.5% على خدمات غير المقيمين', rate: 8.5, type: 'WHT', recoverability: null, reference: `Budget Law 2024 (Decision 791); ${PWC}` },
  { code: 'LB-WHT-GDS', nameEn: 'Withholding 3.4%, non-resident sale of materials and equipment', nameAr: 'اقتطاع 3.4% على بيع غير المقيمين للمواد والمعدات', rate: 3.4, type: 'WHT', recoverability: null, reference: `Budget Law 2024; ${PWC}` },
  { code: 'LB-WHT-DIV', nameEn: 'Withholding 10%, dividends', nameAr: 'اقتطاع 10% على أنصبة الأرباح', rate: 10, type: 'WHT', recoverability: null, reference: `Decisions 322/323 (2023); ${PWC}` },
  { code: 'LB-WHT-INT', nameEn: 'Withholding 7%, interest on deposits and treasury bills', nameAr: 'اقتطاع 7% على فوائد الودائع وسندات الخزينة', rate: 7, type: 'WHT', recoverability: null, reference: PWC },
];

export type PackPayrollItem = {
  /** Short: printed on payslips. */
  code: string; name: string; nameAr: string; kind: ElementKind; calculation: ElementCalculation;
  /** How to set it up for each employee, shown where the pack is loaded (none: nothing to do). */
  note?: string; noteAr?: string;
  /** LBP. A tax table's amount is its monthly tax-free allowance; an hourly item's is hours a month (not converted). */
  amount: string; rate: string;
  /** LBP. */
  ceiling: string | null;
  /** Limits in LBP. */
  brackets: Bracket[];
  /** LBP. */
  roundUpTo: string | null;
  taxable: boolean;
  /** False: left out of the pay that percent-of-gross items (NSSF) apply to. */
  inGrossBase: boolean;
  appliesToAll: boolean; sortOrder: number; reference: string;
};

export const LEBANON_PAYROLL_ITEMS: PackPayrollItem[] = [
  {
    code: 'LB-TRANSPORT', name: 'Transport allowance', nameAr: 'بدل النقل',
    note: 'Give each employee their monthly amount. From October 2026 a day attended is worth 5 litres of petrol at the official average price, at least 500,000 and at most 800,000 LBP; before that, 450,000 LBP.',
    noteAr: 'أعطِ كل موظف مبلغه الشهري. ابتداءً من تشرين الأول 2026 يساوي يوم الحضور ثمن 5 ليترات بنزين بمعدل السعر الرسمي، على ألا يقل عن 500,000 ل.ل. ولا يزيد على 800,000 ل.ل.؛ وقبل ذلك 450,000 ل.ل.',
    kind: 'EARNING', calculation: 'FIXED', amount: '0', rate: '0', ceiling: null, brackets: [], roundUpTo: null,
    taxable: false, inGrossBase: false, appliesToAll: false, sortOrder: 10,
    reference: 'Decree 4021 (Oct 2026, from press reports), before it Decree 12966 (from 15 Feb 2024); exempt from salary tax; left out of the NSSF base at the owner\'s decision (2026-12-26), no legal source found',
  },
  {
    code: 'LB-OVERTIME', name: 'Overtime', nameAr: 'ساعات إضافية',
    note: 'Give it to employees who may work overtime, then type their hours on each run. Paid at 150% of the hourly basic; 208 hours a month = a 48-hour week x 52 / 12.',
    noteAr: 'أعطِه للموظفين الذين قد يعملون ساعات إضافية، ثم اكتب ساعاتهم في كل مسيرة. تُدفع بنسبة 150% من الأجر الأساسي للساعة؛ 208 ساعات شهريًا = أسبوع 48 ساعة × 52 / 12.',
    kind: 'EARNING', calculation: 'HOURLY', amount: '208', rate: '50', ceiling: null, brackets: [], roundUpTo: null,
    taxable: true, inGrossBase: true, appliesToAll: false, sortOrder: 11,
    reference: 'Labour Code Arts. 31 (48-hour week) and 33 (overtime +50%); 208 hours a month derived from the 48-hour week',
  },
  {
    code: 'LB-NSSF-EE', name: 'NSSF sickness and maternity, employee 3%', nameAr: 'الضمان الاجتماعي، المرض والأمومة، حصة الأجير 3%',
    kind: 'DEDUCTION', calculation: 'PERCENT_OF_GROSS', amount: '0', rate: '3', ceiling: '120000000', brackets: [], roundUpTo: null,
    taxable: true, inGrossBase: true, appliesToAll: true, sortOrder: 20, reference: NSSF_805,
  },
  {
    code: 'LB-SALARY-TAX', name: 'Salary tax', nameAr: 'ضريبة الرواتب',
    note: 'Monthly brackets after a tax-free allowance of 37.5M for the employee. Give each employee with family their own allowance: add 18.75M for a non-working spouse and 3.75M a child (at most 5), 75M in all at most.',
    noteAr: 'شطور شهرية بعد تنزيل معفى قدره 37.5 مليون للأجير. أعطِ كل موظف له عائلة تنزيله الخاص: أضف 18.75 مليون للزوج/الزوجة غير العامل و3.75 مليون عن كل ولد (5 كحد أقصى)، و75 مليون كحد أقصى للمجموع.',
    kind: 'DEDUCTION', calculation: 'BRACKETS', amount: '37500000', rate: '0', ceiling: null,
    brackets: [
      { upTo: '30000000', rate: '2' }, { upTo: '75000000', rate: '4' }, { upTo: '150000000', rate: '7' }, { upTo: '300000000', rate: '11' },
      { upTo: '600000000', rate: '15' }, { upTo: '1125000000', rate: '20' }, { upTo: null, rate: '25' },
    ],
    roundUpTo: '10000', taxable: true, inGrossBase: true, appliesToAll: true, sortOrder: 30,
    reference: `Law 324/2024 Art. 49, MoF Decisions 959 and 1195; ${DELOITTE}`,
  },
  {
    code: 'LB-NSSF-SICK', name: 'NSSF sickness and maternity, employer 8%', nameAr: 'الضمان الاجتماعي، المرض والأمومة، حصة صاحب العمل 8%',
    kind: 'CONTRIBUTION', calculation: 'PERCENT_OF_GROSS', amount: '0', rate: '8', ceiling: '120000000', brackets: [], roundUpTo: null,
    taxable: true, inGrossBase: true, appliesToAll: true, sortOrder: 40, reference: NSSF_805,
  },
  {
    code: 'LB-NSSF-FAM', name: 'NSSF family allowances, employer 6%', nameAr: 'الضمان الاجتماعي، التقديمات العائلية، حصة صاحب العمل 6%',
    kind: 'CONTRIBUTION', calculation: 'PERCENT_OF_GROSS', amount: '0', rate: '6', ceiling: '28000000', brackets: [], roundUpTo: null,
    taxable: true, inGrossBase: true, appliesToAll: true, sortOrder: 41, reference: NSSF_831,
  },
  {
    code: 'LB-NSSF-EOS', name: 'NSSF end of service, employer 8.5%', nameAr: 'الضمان الاجتماعي، تعويض نهاية الخدمة، حصة صاحب العمل 8.5%',
    kind: 'CONTRIBUTION', calculation: 'PERCENT_OF_GROSS', amount: '0', rate: '8.5', ceiling: null, brackets: [], roundUpTo: null,
    taxable: true, inGrossBase: true, appliesToAll: true, sortOrder: 42, reference: 'Social Security Law',
  },
];

/**
 * Annual leave: 15 days on full pay after 12 months' service (Labour Code Art. 39). The seniority
 * scale (17, 19, 21 days) is Ministry guidance, not law, so it is not loaded.
 */
export const LEBANON_ANNUAL_LEAVE = { days: '15', minimumServiceMonths: 12, reference: 'Labour Code of 23 Sep 1946, Art. 39' } as const;

/**
 * The minimum monthly wage for full-time work, in LBP: 28,000,000 from 1 Aug 2025 (was 18,000,000).
 * A payroll run flags a basic pay below it; it never refuses one.
 */
export const LEBANON_MINIMUM_WAGE = { amount: '28000000', effectiveFrom: '2025-08-01', reference: 'Decree 699 (2025), minimum wage' } as const;

/**
 * Notice of termination for a contract of indefinite term, by full years of service (Labour Code Art. 50):
 * under 3 years 1 month, 3 to under 6 years 2, 6 to under 12 years 3, 12 or more 4. Shown as guidance
 * when a contract is ended; nothing is checked or worked out from it.
 */
export const LEBANON_NOTICE = {
  reference: 'Labour Code of 23 Sep 1946, Art. 50',
  scale: [
    { serviceYearsBelow: 3, months: 1 },
    { serviceYearsBelow: 6, months: 2 },
    { serviceYearsBelow: 12, months: 3 },
    { serviceYearsBelow: null, months: 4 },
  ],
} as const;

/**
 * Sick leave a year by months of service (Labour Code Art. 40), as months on full pay and as many on half pay:
 * from 3 months' service 0.5, from 2 years 1, from 4 years 1.5 (sources disagree: some say 1), from 6 years 2,
 * from 10 years 2.5. Shown as guidance when sick leave is recorded; nothing is checked or worked out from it.
 */
export const LEBANON_SICK_LEAVE = {
  reference: 'Labour Code of 23 Sep 1946, Art. 40',
  scale: [
    { serviceMonthsFrom: 3, fullPayMonths: '0.5', halfPayMonths: '0.5', disputed: false },
    { serviceMonthsFrom: 24, fullPayMonths: '1', halfPayMonths: '1', disputed: false },
    { serviceMonthsFrom: 48, fullPayMonths: '1.5', halfPayMonths: '1.5', disputed: true },
    { serviceMonthsFrom: 72, fullPayMonths: '2', halfPayMonths: '2', disputed: false },
    { serviceMonthsFrom: 120, fullPayMonths: '2.5', halfPayMonths: '2.5', disputed: false },
  ],
} as const;

/**
 * End-of-service indemnity (Social Security Law): one month of the last wage for each year of service, the
 * employer paying any shortfall over what the NSSF end-of-service branch holds (8.5% contributions). Reduced
 * when an employee leaves work early: to 50% with 5 years or less, 65% up to 10, 75% up to 15, 85% up to 20.
 * Shown as an estimate when a contract is ended; nothing is posted or worked out in pay from it.
 */
export const LEBANON_END_OF_SERVICE = {
  reference: 'Social Security Law, end-of-service indemnity',
  wageMonthsPerYear: 1,
  earlyLeaving: [
    { serviceYearsUpTo: 5, percent: 50 },
    { serviceYearsUpTo: 10, percent: 65 },
    { serviceYearsUpTo: 15, percent: 75 },
    { serviceYearsUpTo: 20, percent: 85 },
  ],
} as const;

/** Maternity leave: 10 weeks (70 days) on full pay, paid by the employer (Labour Code Art. 28, Law 267 of 2014). Guidance only. */
export const LEBANON_MATERNITY = { weeks: 10, days: 70, fullPay: true, reference: 'Labour Code Art. 28 (Law 267 of 2014)' } as const;

/** An LBP amount in the company's currency: as it is for LBP, else divided by the LBP rate the company typed, to the cent. */
export function fromLbp(amount: string, lbpPerUnit: string | null): string {
  if (lbpPerUnit === null) return amount;
  return Money.toString(Money.round(Money.div(amount, lbpPerUnit), 2));
}

/** The pack's payroll items in the company's currency. */
export function payrollItemsIn(lbpPerUnit: string | null): PackPayrollItem[] {
  const convert = (v: string | null) => (v === null ? null : fromLbp(v, lbpPerUnit));
  return LEBANON_PAYROLL_ITEMS.map((item) => ({
    ...item,
    amount: item.calculation === 'HOURLY' ? item.amount : fromLbp(item.amount, lbpPerUnit),
    ceiling: convert(item.ceiling),
    roundUpTo: convert(item.roundUpTo),
    brackets: item.brackets.map((b) => ({ upTo: convert(b.upTo), rate: b.rate })),
  }));
}
