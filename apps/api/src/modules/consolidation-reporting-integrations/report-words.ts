/**
 * Arabic words for what a scheduled report run sends by email: why a run
 * failed (by its code and facts), and the headings and line names of its CSV
 * file. The screens word the same things from the web catalogue
 * (apps/web/src/lib/i18n.ts: err.*, st.*, eq.*, kpi.*); these copy that wording,
 * because the email and its file are made on the server.
 */

export type ReportLanguage = 'en' | 'ar';

/** Why a run failed, in Arabic, by refusal code. {name} is filled from the run's facts. */
const FAILURE_AR: Record<string, string> = {
  report_no_definition: 'لا يحمل التشغيل تعريف تقرير',
  report_no_engine: 'لا يوجد بعد محرك لتقارير من نوع {type}: تعمل تقارير القوائم المالية والنسب الرئيسية فقط',
  report_no_user: 'لا يحدد التشغيل مستخدمًا يُشغَّل باسمه',
  report_kpi_invalid: 'يحدد التشغيل نسبًا غير موجودة، أو معاملاته غير صالحة',
  report_statement_invalid: 'لا يحدد التشغيل قائمة مالية، أو معاملاته غير صالحة',
  report_failed: 'تعذّر إكمال التشغيل',
  report_no_statement: 'التقرير {report} لا يحدد قائمة مالية لعرضها',
  report_kpi_layout: 'التقرير {report} يحدد نسبًا غير موجودة',
  report_parameters_invalid: 'معاملات التشغيل غير صالحة: {problems}',
  report_entity_needed: 'يحتاج هذا التقرير إلى شركة: في تعريفه أو في معاملات التشغيل',
  report_entity_fixed: 'التقرير {report} مخصص لشركة أخرى',
  entity_not_found: 'لم يُعثر على الشركة',
  period_not_found: 'لم يُعثر على الفترة',
  no_period_covers: 'لا توجد فترة مالية تشمل {day}',
  date_outside_period: '{day} خارج الفترة ({from} إلى {to})',
  window_from_after_to: 'تاريخ البداية {from} بعد تاريخ النهاية {to}',
  statement_functional_currency: 'القوائم متاحة بالعملة الوظيفية للشركة فقط ({currency})',
  balance_sheet_as_of: 'تُعد الميزانية العمومية في تاريخ محدد: اختر فترة أو تاريخًا، لا نطاقًا',
  statement_layout_not_found: 'لا يوجد نموذج قائمة {code}',
  statement_layout_missing: 'لم يُعثر على نموذج القائمة',
};

/**
 * A failed run's reason in the language: the Arabic wording of its code with
 * the facts filled in. Without Arabic for the code, or with a fact missing, the
 * English words recorded with the run are kept.
 */
export function failureReason(
  language: ReportLanguage, english: string | null, code: string | null, details: Record<string, unknown> | null
): string | null {
  if (language !== 'ar' || !code) return english;
  const template = FAILURE_AR[code];
  if (!template) return english;
  let missing = false;
  const text = template.replace(/\{(\w+)\}/g, (_, name: string) => {
    const value = details?.[name];
    if (value === undefined || value === null) { missing = true; return ''; }
    return String(value);
  });
  return missing ? english : text;
}

/** A statement output's keys (sections, totals, movements) in Arabic; other keys keep their English words. */
export const STATEMENT_WORDS_AR: Record<string, string> = {
  assets: 'الأصول', liabilities: 'الخصوم', equity: 'حقوق الملكية',
  current: 'متداولة', nonCurrent: 'غير متداولة', unclassified: 'غير مصنفة', total: 'المجموع',
  currentEarnings: 'أرباح لم تُقفل بعد في حقوق الملكية', totalLiabilitiesAndEquity: 'مجموع الخصوم وحقوق الملكية', difference: 'الفرق',
  revenue: 'الإيرادات', costOfSales: 'تكلفة المبيعات', grossProfit: 'مجمل الربح', otherIncome: 'إيرادات أخرى',
  distributionCosts: 'تكاليف التوزيع', administrativeExpenses: 'المصاريف الإدارية', otherExpenses: 'مصاريف أخرى',
  unclassifiedExpenses: 'مصاريف غير مصنفة', operatingProfit: 'الربح التشغيلي', financeIncome: 'إيرادات التمويل',
  financeCosts: 'تكاليف التمويل', profitBeforeTax: 'الربح قبل الضريبة', incomeTax: 'ضريبة الدخل', netProfit: 'صافي الربح',
  otherComprehensiveIncome: 'الدخل الشامل الآخر', notReclassified: 'لا يُعاد تصنيفه إلى الربح',
  mayBeReclassified: 'قد يُعاد تصنيفه إلى الربح', totalComprehensiveIncome: 'مجموع الدخل الشامل',
  operating: 'الأنشطة التشغيلية', reclassified: 'تسويات لبنود معروضة في مكان آخر',
  changes: 'التغيرات في رأس المال العامل وبنود أخرى', investing: 'الأنشطة الاستثمارية', financing: 'الأنشطة التمويلية',
  netChange: 'صافي التغير في النقد', openingCash: 'النقد في بداية الفترة', closingCash: 'النقد في نهاية الفترة',
  components: 'بنود حقوق الملكية', opening: 'الرصيد الافتتاحي', profit: 'ربح الفترة',
  comprehensiveIncome: 'مجموع الدخل الشامل', contributions: 'مساهمات المالكين', distributions: 'التوزيعات على المالكين',
  transfers: 'تحويلات بين البنود', closing: 'الرصيد الختامي',
};

/** The CSV files' fixed words. */
export const CSV_WORDS: Record<ReportLanguage, Record<
  'report' | 'company' | 'asOf' | 'period' | 'to' | 'comparedWith' | 'currency' | 'section' | 'code' | 'line' | 'amount'
  | 'comparative' | 'variance' | 'ratio' | 'value' | 'unit' | 'numerator' | 'denominator' | 'unclassified', string>> = {
  en: {
    report: 'Report', company: 'Company', asOf: 'As of', period: 'Period', to: 'to', comparedWith: 'Compared with', currency: 'Currency',
    section: 'Section', code: 'Code', line: 'Line', amount: 'Amount', comparative: 'Comparative', variance: 'Variance',
    ratio: 'Ratio', value: 'Value', unit: 'Unit', numerator: 'Numerator', denominator: 'Denominator',
    unclassified: 'Left out of current ratios (not classified)',
  },
  ar: {
    report: 'التقرير', company: 'الشركة', asOf: 'في تاريخ', period: 'الفترة', to: 'إلى', comparedWith: 'مقارنة مع', currency: 'العملة',
    section: 'القسم', code: 'الرمز', line: 'البند', amount: 'المبلغ', comparative: 'المقارنة', variance: 'الفرق',
    ratio: 'النسبة', value: 'القيمة', unit: 'الوحدة', numerator: 'البسط', denominator: 'المقام',
    unclassified: 'مستبعدة من نسب التداول لأنها غير مصنفة متداولة أو غير متداولة',
  },
};
