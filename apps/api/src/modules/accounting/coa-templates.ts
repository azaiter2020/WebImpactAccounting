/**
 * Starting charts of accounts an entity can be given in one step. Not the
 * Lebanese statutory chart: which template Lebanese entities use is still an
 * open professional decision (PD-006), so none is offered for it yet.
 */
import { defaultNormalBalance, type AccountType, type ChartRow } from './coa-transfer.js';

export type ChartTemplate = { code: string; name: string; description: string; framework: string; rows: ChartRow[] };

type Options = Partial<Pick<ChartRow, 'isControlAccount' | 'blockedForPosting' | 'reconciliationRequired' | 'normalBalance'>> & {
  bs?: 'CURRENT' | 'NON_CURRENT'; pl?: string; cf?: string;
};

const row = (code: string, parentCode: string | null, accountType: AccountType, nameEn: string, nameAr: string, o: Options = {}): ChartRow => ({
  code, parentCode, accountType, nameEn, nameAr,
  normalBalance: o.normalBalance ?? defaultNormalBalance(accountType),
  isControlAccount: o.isControlAccount ?? false,
  blockedForPosting: o.blockedForPosting ?? false,
  reconciliationRequired: o.reconciliationRequired ?? false,
  currencyRestriction: null,
  balanceSheetClassification: o.bs ?? null,
  plClassification: o.pl ?? null,
  cashFlowClassification: o.cf ?? null,
  ociClassification: null,
});

/** A heading: groups accounts, takes no postings. */
const H = { blockedForPosting: true } as const;
const C = 'CURRENT', N = 'NON_CURRENT';

const IFRS: ChartRow[] = [
  row('1000', null, 'ASSET', 'Assets', 'الأصول', H),
  row('1100', '1000', 'ASSET', 'Current assets', 'الأصول المتداولة', { ...H, bs: C }),
  row('1110', '1100', 'ASSET', 'Cash on hand', 'النقد في الصندوق', { bs: C, cf: 'CASH' }),
  row('1120', '1100', 'ASSET', 'Bank – current account', 'المصرف – الحساب الجاري', { bs: C, cf: 'CASH', reconciliationRequired: true }),
  row('1200', '1100', 'ASSET', 'Trade receivables', 'الذمم المدينة التجارية', { bs: C, cf: 'OPERATING', isControlAccount: true }),
  row('1300', '1100', 'ASSET', 'Inventory', 'المخزون', { bs: C, cf: 'OPERATING' }),
  row('1400', '1100', 'ASSET', 'Prepayments', 'المصاريف المدفوعة مقدماً', { bs: C, cf: 'OPERATING' }),
  row('1450', '1100', 'ASSET', 'VAT recoverable', 'ضريبة القيمة المضافة القابلة للاسترداد', { bs: C, cf: 'OPERATING' }),
  row('1500', '1000', 'ASSET', 'Non-current assets', 'الأصول غير المتداولة', { ...H, bs: N }),
  row('1510', '1500', 'ASSET', 'Property and equipment', 'الممتلكات والمعدات', { bs: N, cf: 'INVESTING' }),
  row('1590', '1500', 'ASSET', 'Accumulated depreciation', 'مجمع الاستهلاك', { bs: N, cf: 'OPERATING', normalBalance: 'CREDIT' }),

  row('2000', null, 'LIABILITY', 'Liabilities', 'الخصوم', H),
  row('2100', '2000', 'LIABILITY', 'Current liabilities', 'الخصوم المتداولة', { ...H, bs: C }),
  row('2110', '2100', 'LIABILITY', 'Trade payables', 'الذمم الدائنة التجارية', { bs: C, cf: 'OPERATING', isControlAccount: true }),
  row('2120', '2100', 'LIABILITY', 'Accrued expenses', 'المصاريف المستحقة', { bs: C, cf: 'OPERATING' }),
  row('2130', '2100', 'LIABILITY', 'VAT payable', 'ضريبة القيمة المضافة المستحقة', { bs: C, cf: 'OPERATING' }),
  row('2140', '2100', 'LIABILITY', 'Salaries payable', 'الرواتب المستحقة', { bs: C, cf: 'OPERATING' }),
  row('2500', '2000', 'LIABILITY', 'Non-current liabilities', 'الخصوم غير المتداولة', { ...H, bs: N }),
  row('2510', '2500', 'LIABILITY', 'Bank loans', 'القروض المصرفية', { bs: N, cf: 'FINANCING' }),

  row('3000', null, 'EQUITY', 'Equity', 'حقوق الملكية', H),
  row('3100', '3000', 'EQUITY', 'Share capital', 'رأس المال', { cf: 'FINANCING' }),
  row('3200', '3000', 'EQUITY', 'Retained earnings', 'الأرباح المحتجزة'),

  row('4000', null, 'REVENUE', 'Revenue', 'الإيرادات', H),
  row('4100', '4000', 'REVENUE', 'Sales of goods', 'مبيعات البضائع', { pl: 'REVENUE' }),
  row('4200', '4000', 'REVENUE', 'Services revenue', 'إيرادات الخدمات', { pl: 'REVENUE' }),
  row('4800', '4000', 'REVENUE', 'Other income', 'إيرادات أخرى', { pl: 'OTHER_INCOME' }),
  row('4850', '4000', 'REVENUE', 'Foreign exchange gains', 'أرباح فروقات العملة', { pl: 'OTHER_INCOME' }),
  row('4900', '4000', 'REVENUE', 'Finance income', 'إيرادات التمويل', { pl: 'FINANCE_INCOME' }),

  row('5000', null, 'EXPENSE', 'Cost of sales', 'تكلفة المبيعات', H),
  row('5100', '5000', 'EXPENSE', 'Cost of goods sold', 'تكلفة البضاعة المباعة', { pl: 'COST_OF_SALES' }),

  row('6000', null, 'EXPENSE', 'Operating expenses', 'المصاريف التشغيلية', H),
  row('6100', '6000', 'EXPENSE', 'Salaries and wages', 'الرواتب والأجور', { pl: 'ADMINISTRATIVE' }),
  row('6200', '6000', 'EXPENSE', 'Rent', 'الإيجار', { pl: 'ADMINISTRATIVE' }),
  row('6300', '6000', 'EXPENSE', 'Utilities', 'المرافق العامة', { pl: 'ADMINISTRATIVE' }),
  row('6400', '6000', 'EXPENSE', 'Office supplies', 'اللوازم المكتبية', { pl: 'ADMINISTRATIVE' }),
  row('6500', '6000', 'EXPENSE', 'Depreciation expense', 'مصروف الاستهلاك', { pl: 'ADMINISTRATIVE' }),
  row('6600', '6000', 'EXPENSE', 'Marketing and advertising', 'التسويق والإعلان', { pl: 'DISTRIBUTION' }),
  row('6700', '6000', 'EXPENSE', 'Foreign exchange losses', 'خسائر فروقات العملة', { pl: 'OTHER_EXPENSES' }),

  row('7000', null, 'EXPENSE', 'Finance costs and tax', 'تكاليف التمويل والضرائب', H),
  row('7100', '7000', 'EXPENSE', 'Interest expense', 'مصروف الفوائد', { pl: 'FINANCE_COSTS' }),
  row('7200', '7000', 'EXPENSE', 'Bank charges', 'العمولات المصرفية', { pl: 'FINANCE_COSTS' }),
  row('7900', '7000', 'EXPENSE', 'Income tax expense', 'مصروف ضريبة الدخل', { pl: 'INCOME_TAX' }),
];

const GENERIC: ChartRow[] = [
  row('100', null, 'ASSET', 'Assets', 'الأصول', H),
  row('110', '100', 'ASSET', 'Cash', 'النقد', { bs: C, cf: 'CASH' }),
  row('120', '100', 'ASSET', 'Bank', 'المصرف', { bs: C, cf: 'CASH', reconciliationRequired: true }),
  row('130', '100', 'ASSET', 'Accounts receivable', 'الذمم المدينة', { bs: C, cf: 'OPERATING', isControlAccount: true }),
  row('140', '100', 'ASSET', 'Inventory', 'المخزون', { bs: C, cf: 'OPERATING' }),
  row('150', '100', 'ASSET', 'Fixed assets', 'الأصول الثابتة', { bs: N, cf: 'INVESTING' }),
  row('200', null, 'LIABILITY', 'Liabilities', 'الخصوم', H),
  row('210', '200', 'LIABILITY', 'Accounts payable', 'الذمم الدائنة', { bs: C, cf: 'OPERATING', isControlAccount: true }),
  row('220', '200', 'LIABILITY', 'Taxes payable', 'الضرائب المستحقة', { bs: C, cf: 'OPERATING' }),
  row('230', '200', 'LIABILITY', 'Loans', 'القروض', { bs: N, cf: 'FINANCING' }),
  row('300', null, 'EQUITY', 'Equity', 'حقوق الملكية', H),
  row('310', '300', 'EQUITY', "Owner's capital", 'رأس مال المالك', { cf: 'FINANCING' }),
  row('320', '300', 'EQUITY', 'Retained earnings', 'الأرباح المحتجزة'),
  row('400', null, 'REVENUE', 'Income', 'الإيرادات', H),
  row('410', '400', 'REVENUE', 'Sales', 'المبيعات', { pl: 'REVENUE' }),
  row('420', '400', 'REVENUE', 'Other income', 'إيرادات أخرى', { pl: 'OTHER_INCOME' }),
  row('500', null, 'EXPENSE', 'Expenses', 'المصاريف', H),
  row('510', '500', 'EXPENSE', 'Cost of sales', 'تكلفة المبيعات', { pl: 'COST_OF_SALES' }),
  row('520', '500', 'EXPENSE', 'Salaries', 'الرواتب', { pl: 'ADMINISTRATIVE' }),
  row('530', '500', 'EXPENSE', 'Rent and utilities', 'الإيجار والمرافق', { pl: 'ADMINISTRATIVE' }),
  row('540', '500', 'EXPENSE', 'General expenses', 'مصاريف عامة', { pl: 'ADMINISTRATIVE' }),
  row('550', '500', 'EXPENSE', 'Bank charges and interest', 'العمولات المصرفية والفوائد', { pl: 'FINANCE_COSTS' }),
];

export const CHART_TEMPLATES: readonly ChartTemplate[] = [
  {
    code: 'IFRS',
    name: 'IFRS – by function',
    description: 'Current and non-current assets and liabilities, equity, and income and expenses by function (IAS 1), with reporting classifications set.',
    framework: 'IFRS',
    rows: IFRS,
  },
  {
    code: 'GENERIC',
    name: 'Generic – small business',
    description: 'A short chart for a small business: cash and bank, receivables and payables, equity, sales and a few expense lines.',
    framework: 'IFRS_SMES',
    rows: GENERIC,
  },
];

export const findTemplate = (code: string) => CHART_TEMPLATES.find((t) => t.code === code.toUpperCase());
