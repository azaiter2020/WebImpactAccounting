/**
 * Starting charts of accounts an entity can be given in one step. Which chart
 * Lebanese entities must use is still an open professional decision (PD-006):
 * the Lebanese template here is a draft laid out on the Lebanese general chart
 * of accounts (decree 4665 of 1983), and it stays marked as a draft until a
 * Lebanese CPA has reviewed it.
 */
import { defaultNormalBalance, type AccountType, type ChartRow } from './coa-transfer.js';

export type ChartTemplate = {
  code: string; name: string; nameAr: string; description: string; descriptionAr: string; framework: string;
  /** Not yet reviewed by a qualified professional: offered, but shown as a draft. */
  draft: boolean;
  rows: ChartRow[];
};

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

/**
 * DRAFT, pending PD-006: the classes of the Lebanese general chart of accounts
 * (1 permanent capital, 2 fixed assets, 3 inventories, 4 third parties,
 * 5 financial accounts, 6 expenses, 7 income) with the accounts most entities
 * need. Classes 1 and 4 mix types (equity and loans; customers and suppliers),
 * and an account sits under one of its own type, so their groups have no class
 * heading. The detail below three digits is for the reviewer to confirm.
 */
const LB: ChartRow[] = [
  row('10', null, 'EQUITY', 'Capital', 'رأس المال', H),
  row('101', '10', 'EQUITY', 'Share capital', 'رأس المال المكتتب به', { cf: 'FINANCING' }),
  row('11', null, 'EQUITY', 'Reserves', 'الاحتياطيات', H),
  row('111', '11', 'EQUITY', 'Legal reserve', 'الاحتياطي القانوني'),
  row('112', '11', 'EQUITY', 'Statutory reserves', 'الاحتياطيات النظامية'),
  row('118', '11', 'EQUITY', 'Other reserves', 'احتياطيات أخرى'),
  row('12', null, 'EQUITY', 'Results carried forward', 'النتائج المدوّرة', H),
  row('121', '12', 'EQUITY', 'Retained earnings', 'أرباح مدوّرة'),
  row('125', '12', 'EQUITY', 'Accumulated losses', 'خسائر مدوّرة', { normalBalance: 'DEBIT' }),
  row('13', null, 'EQUITY', 'Result for the year', 'نتيجة السنة المالية'),
  row('14', null, 'EQUITY', 'Investment grants', 'إعانات الاستثمار'),
  row('15', null, 'LIABILITY', 'Provisions for risks and charges', 'مؤونات المخاطر والأعباء', { ...H, bs: N }),
  row('151', '15', 'LIABILITY', 'Provisions for risks', 'مؤونات المخاطر', { bs: N, cf: 'OPERATING' }),
  row('155', '15', 'LIABILITY', 'End-of-service indemnity provision', 'مؤونة تعويض نهاية الخدمة', { bs: N, cf: 'OPERATING' }),
  row('16', null, 'LIABILITY', 'Loans and similar debts', 'القروض والديون المماثلة', { ...H, bs: N }),
  row('164', '16', 'LIABILITY', 'Bank loans', 'القروض المصرفية', { bs: N, cf: 'FINANCING' }),
  row('165', '16', 'LIABILITY', 'Deposits and guarantees received', 'ودائع وكفالات مقبوضة', { bs: N, cf: 'FINANCING' }),
  row('168', '16', 'LIABILITY', 'Other loans', 'قروض أخرى', { bs: N, cf: 'FINANCING' }),

  row('2', null, 'ASSET', 'Fixed assets', 'الأصول الثابتة', { ...H, bs: N }),
  row('21', '2', 'ASSET', 'Intangible fixed assets', 'الأصول الثابتة غير المادية', { ...H, bs: N }),
  row('211', '21', 'ASSET', 'Goodwill', 'الشهرة', { bs: N, cf: 'INVESTING' }),
  row('212', '21', 'ASSET', 'Key money (khelou)', 'الخلو', { bs: N, cf: 'INVESTING' }),
  row('213', '21', 'ASSET', 'Patents, licences and trademarks', 'براءات الاختراع والتراخيص والعلامات التجارية', { bs: N, cf: 'INVESTING' }),
  row('218', '21', 'ASSET', 'Software', 'البرمجيات', { bs: N, cf: 'INVESTING' }),
  row('22', '2', 'ASSET', 'Tangible fixed assets', 'الأصول الثابتة المادية', { ...H, bs: N }),
  row('221', '22', 'ASSET', 'Land', 'الأراضي', { bs: N, cf: 'INVESTING' }),
  row('222', '22', 'ASSET', 'Buildings', 'المباني', { bs: N, cf: 'INVESTING' }),
  row('223', '22', 'ASSET', 'Machinery and equipment', 'الآلات والمعدات', { bs: N, cf: 'INVESTING' }),
  row('224', '22', 'ASSET', 'Vehicles', 'وسائل النقل', { bs: N, cf: 'INVESTING' }),
  row('225', '22', 'ASSET', 'Furniture and office equipment', 'المفروشات والمعدات المكتبية', { bs: N, cf: 'INVESTING' }),
  row('226', '22', 'ASSET', 'Computer equipment', 'أجهزة المعلوماتية', { bs: N, cf: 'INVESTING' }),
  row('228', '22', 'ASSET', 'Leasehold improvements', 'تجهيزات وتحسينات المأجور', { bs: N, cf: 'INVESTING' }),
  row('23', '2', 'ASSET', 'Fixed assets in progress', 'أصول ثابتة قيد الإنجاز', { bs: N, cf: 'INVESTING' }),
  row('26', '2', 'ASSET', 'Participations', 'المساهمات', { bs: N, cf: 'INVESTING' }),
  row('27', '2', 'ASSET', 'Other long-term financial assets', 'أصول مالية ثابتة أخرى', { bs: N, cf: 'INVESTING' }),
  row('28', '2', 'ASSET', 'Accumulated depreciation', 'استهلاكات الأصول الثابتة', { ...H, bs: N }),
  row('281', '28', 'ASSET', 'Accumulated amortisation of intangible assets', 'استهلاكات الأصول الثابتة غير المادية', { bs: N, cf: 'OPERATING', normalBalance: 'CREDIT' }),
  row('282', '28', 'ASSET', 'Accumulated depreciation of tangible assets', 'استهلاكات الأصول الثابتة المادية', { bs: N, cf: 'OPERATING', normalBalance: 'CREDIT' }),
  row('29', '2', 'ASSET', 'Impairment of fixed assets', 'مؤونات تدني قيمة الأصول الثابتة', { bs: N, cf: 'OPERATING', normalBalance: 'CREDIT' }),

  row('3', null, 'ASSET', 'Inventories', 'المخزون', { ...H, bs: C }),
  row('31', '3', 'ASSET', 'Raw materials', 'المواد الأولية', { bs: C, cf: 'OPERATING' }),
  row('32', '3', 'ASSET', 'Other supplies', 'اللوازم والمواد الأخرى', { bs: C, cf: 'OPERATING' }),
  row('33', '3', 'ASSET', 'Work in progress', 'أشغال قيد التنفيذ', { bs: C, cf: 'OPERATING' }),
  row('35', '3', 'ASSET', 'Finished goods', 'المنتجات الجاهزة', { bs: C, cf: 'OPERATING' }),
  row('37', '3', 'ASSET', 'Goods for resale', 'البضائع', { bs: C, cf: 'OPERATING' }),
  row('39', '3', 'ASSET', 'Impairment of inventories', 'مؤونات تدني قيمة المخزون', { bs: C, cf: 'OPERATING', normalBalance: 'CREDIT' }),

  row('40', null, 'LIABILITY', 'Suppliers', 'الموردون', { ...H, bs: C }),
  row('401', '40', 'LIABILITY', 'Suppliers', 'الموردون', { bs: C, cf: 'OPERATING', isControlAccount: true }),
  row('403', '40', 'LIABILITY', 'Notes payable', 'أوراق الدفع', { bs: C, cf: 'OPERATING' }),
  row('408', '40', 'LIABILITY', 'Suppliers – invoices not yet received', 'الموردون – فواتير لم تصل بعد', { bs: C, cf: 'OPERATING' }),
  row('409', null, 'ASSET', 'Advances to suppliers', 'سلفات للموردين', { bs: C, cf: 'OPERATING' }),
  row('41', null, 'ASSET', 'Customers', 'الزبائن', { ...H, bs: C }),
  row('411', '41', 'ASSET', 'Customers', 'الزبائن', { bs: C, cf: 'OPERATING', isControlAccount: true }),
  row('413', '41', 'ASSET', 'Notes receivable', 'أوراق القبض', { bs: C, cf: 'OPERATING' }),
  row('416', '41', 'ASSET', 'Doubtful customers', 'زبائن مشكوك في تحصيل ديونهم', { bs: C, cf: 'OPERATING' }),
  row('418', '41', 'ASSET', 'Customers – invoices to issue', 'الزبائن – فواتير قيد الإصدار', { bs: C, cf: 'OPERATING' }),
  row('419', null, 'LIABILITY', 'Advances from customers', 'سلفات من الزبائن', { bs: C, cf: 'OPERATING' }),
  row('42', null, 'LIABILITY', 'Staff', 'المستخدمون', { ...H, bs: C }),
  row('421', '42', 'LIABILITY', 'Salaries payable', 'الرواتب والأجور المستحقة', { bs: C, cf: 'OPERATING' }),
  row('428', '42', 'LIABILITY', 'Accrued staff costs', 'أعباء مستخدمين مستحقة', { bs: C, cf: 'OPERATING' }),
  row('43', null, 'LIABILITY', 'NSSF and social bodies', 'الضمان الاجتماعي والهيئات الاجتماعية', { ...H, bs: C }),
  row('431', '43', 'LIABILITY', 'National Social Security Fund (NSSF)', 'الصندوق الوطني للضمان الاجتماعي', { bs: C, cf: 'OPERATING' }),
  row('438', '43', 'LIABILITY', 'Other social charges payable', 'أعباء اجتماعية أخرى مستحقة', { bs: C, cf: 'OPERATING' }),
  row('44', null, 'LIABILITY', 'State and public bodies', 'الدولة والهيئات العامة', { ...H, bs: C }),
  row('441', '44', 'LIABILITY', 'Income tax payable', 'ضريبة الدخل المستحقة', { bs: C, cf: 'OPERATING' }),
  row('442', '44', 'LIABILITY', 'Tax withheld on salaries', 'ضريبة الرواتب والأجور المقتطعة', { bs: C, cf: 'OPERATING' }),
  row('443', '44', 'LIABILITY', 'Other tax withheld at source', 'ضرائب أخرى مقتطعة من المصدر', { bs: C, cf: 'OPERATING' }),
  row('4427', '44', 'LIABILITY', 'VAT collected', 'الضريبة على القيمة المضافة المحصّلة', { bs: C, cf: 'OPERATING' }),
  row('447', '44', 'LIABILITY', 'Other taxes and duties payable', 'ضرائب ورسوم أخرى مستحقة', { bs: C, cf: 'OPERATING' }),
  row('4426', null, 'ASSET', 'VAT recoverable', 'الضريبة على القيمة المضافة القابلة للاسترداد', { bs: C, cf: 'OPERATING' }),
  row('45', null, 'LIABILITY', 'Partners', 'الشركاء', { ...H, bs: C }),
  row('455', '45', 'LIABILITY', "Partners' current accounts", 'الحسابات الجارية للشركاء', { bs: C, cf: 'FINANCING' }),
  row('457', '45', 'LIABILITY', 'Dividends payable', 'أنصبة أرباح مستحقة الدفع', { bs: C, cf: 'FINANCING' }),
  row('461', null, 'ASSET', 'Sundry debtors', 'مدينون مختلفون', { bs: C, cf: 'OPERATING' }),
  row('462', null, 'LIABILITY', 'Sundry creditors', 'دائنون مختلفون', { bs: C, cf: 'OPERATING' }),
  // What the opening balances screen loads against; at zero once everything is in.
  row('471', null, 'ASSET', 'Opening balance clearing', 'وسيط الأرصدة الافتتاحية', { bs: C, cf: 'OPERATING' }),
  row('486', null, 'ASSET', 'Prepaid expenses', 'أعباء مدفوعة مسبقاً', { bs: C, cf: 'OPERATING' }),
  row('487', null, 'LIABILITY', 'Deferred income', 'إيرادات مقبوضة مسبقاً', { bs: C, cf: 'OPERATING' }),
  row('491', null, 'ASSET', 'Provision for doubtful debts', 'مؤونة الديون المشكوك في تحصيلها', { bs: C, cf: 'OPERATING', normalBalance: 'CREDIT' }),

  row('5', null, 'ASSET', 'Financial accounts', 'الحسابات المالية', { ...H, bs: C }),
  row('50', '5', 'ASSET', 'Short-term investments', 'توظيفات مالية قصيرة الأجل', { bs: C, cf: 'INVESTING' }),
  row('512', '5', 'ASSET', 'Banks', 'المصارف', { bs: C, cf: 'CASH', reconciliationRequired: true }),
  row('531', '5', 'ASSET', 'Cash on hand', 'الصندوق', { bs: C, cf: 'CASH' }),
  row('58', '5', 'ASSET', 'Internal transfers', 'التحويلات الداخلية', { bs: C }),

  row('6', null, 'EXPENSE', 'Expenses', 'الأعباء', H),
  row('60', '6', 'EXPENSE', 'Purchases and change in inventories', 'المشتريات وتغيّر المخزون', H),
  row('601', '60', 'EXPENSE', 'Purchases of goods for resale', 'مشتريات البضائع', { pl: 'COST_OF_SALES' }),
  row('602', '60', 'EXPENSE', 'Purchases of raw materials', 'مشتريات المواد الأولية', { pl: 'COST_OF_SALES' }),
  row('603', '60', 'EXPENSE', 'Change in inventories', 'تغيّر المخزون', { pl: 'COST_OF_SALES' }),
  row('604', '60', 'EXPENSE', 'Purchases of supplies', 'مشتريات اللوازم', { pl: 'ADMINISTRATIVE' }),
  row('61', '6', 'EXPENSE', 'External services', 'الخدمات الخارجية', H),
  row('611', '61', 'EXPENSE', 'Rent', 'الإيجارات', { pl: 'ADMINISTRATIVE' }),
  row('612', '61', 'EXPENSE', 'Maintenance and repairs', 'الصيانة والتصليحات', { pl: 'ADMINISTRATIVE' }),
  row('613', '61', 'EXPENSE', 'Insurance premiums', 'أقساط التأمين', { pl: 'ADMINISTRATIVE' }),
  row('615', '61', 'EXPENSE', 'Electricity, water and fuel', 'الكهرباء والمياه والمحروقات', { pl: 'ADMINISTRATIVE' }),
  row('616', '61', 'EXPENSE', 'Telephone and internet', 'الهاتف والإنترنت', { pl: 'ADMINISTRATIVE' }),
  row('617', '61', 'EXPENSE', 'Professional fees', 'الأتعاب المهنية', { pl: 'ADMINISTRATIVE' }),
  row('618', '61', 'EXPENSE', 'Advertising', 'الإعلان', { pl: 'DISTRIBUTION' }),
  row('619', '61', 'EXPENSE', 'Travel and transport', 'السفر والنقل', { pl: 'ADMINISTRATIVE' }),
  row('63', '6', 'EXPENSE', 'Taxes and duties', 'الضرائب والرسوم', H),
  row('631', '63', 'EXPENSE', 'Municipal fees', 'الرسوم البلدية', { pl: 'ADMINISTRATIVE' }),
  row('635', '63', 'EXPENSE', 'Other taxes and duties', 'ضرائب ورسوم أخرى', { pl: 'ADMINISTRATIVE' }),
  row('64', '6', 'EXPENSE', 'Staff costs', 'أعباء المستخدمين', H),
  row('641', '64', 'EXPENSE', 'Salaries and wages', 'الرواتب والأجور', { pl: 'ADMINISTRATIVE' }),
  row('645', '64', 'EXPENSE', 'NSSF contributions', 'اشتراكات الضمان الاجتماعي', { pl: 'ADMINISTRATIVE' }),
  row('646', '64', 'EXPENSE', 'End-of-service indemnity', 'تعويض نهاية الخدمة', { pl: 'ADMINISTRATIVE' }),
  row('648', '64', 'EXPENSE', 'Other staff costs (transport, schooling)', 'أعباء مستخدمين أخرى (النقل، المنح المدرسية)', { pl: 'ADMINISTRATIVE' }),
  row('65', '6', 'EXPENSE', 'Other operating expenses', 'أعباء تشغيلية أخرى', H),
  row('651', '65', 'EXPENSE', 'Bad debts written off', 'ديون معدومة', { pl: 'ADMINISTRATIVE' }),
  row('658', '65', 'EXPENSE', 'Sundry operating expenses', 'أعباء تشغيلية مختلفة', { pl: 'OTHER_EXPENSES' }),
  row('66', '6', 'EXPENSE', 'Financial expenses', 'الأعباء المالية', H),
  row('661', '66', 'EXPENSE', 'Interest expense', 'الفوائد المدينة', { pl: 'FINANCE_COSTS' }),
  row('665', '66', 'EXPENSE', 'Bank charges', 'العمولات المصرفية', { pl: 'FINANCE_COSTS' }),
  row('666', '66', 'EXPENSE', 'Foreign exchange losses', 'خسائر فروقات القطع', { pl: 'OTHER_EXPENSES' }),
  row('67', '6', 'EXPENSE', 'Exceptional expenses', 'أعباء استثنائية', { pl: 'OTHER_EXPENSES' }),
  row('68', '6', 'EXPENSE', 'Depreciation and provisions', 'مخصصات الاستهلاكات والمؤونات', H),
  row('681', '68', 'EXPENSE', 'Depreciation and amortisation', 'مخصصات الاستهلاكات', { pl: 'ADMINISTRATIVE' }),
  row('685', '68', 'EXPENSE', 'Provisions', 'مخصصات المؤونات', { pl: 'ADMINISTRATIVE' }),
  row('69', '6', 'EXPENSE', 'Income tax', 'ضريبة الدخل', { pl: 'INCOME_TAX' }),

  row('7', null, 'REVENUE', 'Income', 'الإيرادات', H),
  row('70', '7', 'REVENUE', 'Sales', 'المبيعات', H),
  row('701', '70', 'REVENUE', 'Sales of goods', 'مبيعات البضائع', { pl: 'REVENUE' }),
  row('702', '70', 'REVENUE', 'Sales of finished products', 'مبيعات المنتجات الجاهزة', { pl: 'REVENUE' }),
  row('706', '70', 'REVENUE', 'Services rendered', 'الخدمات المقدّمة', { pl: 'REVENUE' }),
  row('709', '70', 'REVENUE', 'Discounts and rebates granted', 'الحسومات الممنوحة', { pl: 'REVENUE', normalBalance: 'DEBIT' }),
  row('74', '7', 'REVENUE', 'Operating grants', 'إعانات الاستغلال', { pl: 'OTHER_INCOME' }),
  row('75', '7', 'REVENUE', 'Other operating income', 'إيرادات تشغيلية أخرى', { pl: 'OTHER_INCOME' }),
  row('76', '7', 'REVENUE', 'Financial income', 'الإيرادات المالية', H),
  row('761', '76', 'REVENUE', 'Interest income', 'الفوائد الدائنة', { pl: 'FINANCE_INCOME' }),
  row('766', '76', 'REVENUE', 'Foreign exchange gains', 'أرباح فروقات القطع', { pl: 'OTHER_INCOME' }),
  row('77', '7', 'REVENUE', 'Exceptional income', 'إيرادات استثنائية', { pl: 'OTHER_INCOME' }),
  row('78', '7', 'REVENUE', 'Reversals of depreciation and provisions', 'استردادات الاستهلاكات والمؤونات', { pl: 'OTHER_INCOME' }),
];

export const CHART_TEMPLATES: readonly ChartTemplate[] = [
  {
    code: 'IFRS',
    name: 'IFRS – by function',
    nameAr: 'المعايير الدولية – حسب الوظيفة',
    description: 'Current and non-current assets and liabilities, equity, and income and expenses by function (IAS 1), with reporting classifications set.',
    descriptionAr: 'الأصول والخصوم المتداولة وغير المتداولة، وحقوق الملكية، والإيرادات والمصاريف حسب الوظيفة (معيار المحاسبة الدولي 1)، مع تصنيفات التقارير.',
    framework: 'IFRS',
    draft: false,
    rows: IFRS,
  },
  {
    code: 'GENERIC',
    name: 'Generic – small business',
    nameAr: 'عام – مؤسسة صغيرة',
    description: 'A short chart for a small business: cash and bank, receivables and payables, equity, sales and a few expense lines.',
    descriptionAr: 'دليل حسابات قصير لمؤسسة صغيرة: النقد والمصرف، والذمم المدينة والدائنة، وحقوق الملكية، والمبيعات وبعض بنود المصاريف.',
    framework: 'IFRS_SMES',
    draft: false,
    rows: GENERIC,
  },
  {
    code: 'LEBANON',
    name: 'Lebanese general chart of accounts',
    nameAr: 'دليل الحسابات العام اللبناني',
    description: 'The seven classes of the Lebanese general chart (decree 4665/1983) with the common accounts: NSSF, VAT, end-of-service indemnity, key money. Not yet reviewed by a Lebanese CPA (PD-006): check it before you rely on it.',
    descriptionAr: 'الصفوف السبعة لدليل الحسابات العام اللبناني (المرسوم 4665/1983) مع الحسابات الشائعة: الضمان الاجتماعي، الضريبة على القيمة المضافة، تعويض نهاية الخدمة، الخلو. لم يراجعه بعد محاسب لبناني مجاز (PD-006): تحقّق منه قبل الاعتماد عليه.',
    framework: 'LOCAL_GAAP',
    draft: true,
    rows: LB,
  },
];

export const findTemplate = (code: string) => CHART_TEMPLATES.find((t) => t.code === code.toUpperCase());
