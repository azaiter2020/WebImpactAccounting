/**
 * The app's screens, grouped by area, and what the shell does with them: the
 * links the user may open, the breadcrumb of the current screen and the
 * screens a search in the command menu finds.
 */
import {
  Armchair, BookMarked, FolderKanban, PiggyBank, ReceiptText, WalletCards, ArrowLeftRight, CalendarCheck2, Handshake, Target, UserPlus, BadgeDollarSign, Banknote, Bell, BellRing, Building, Building2, BookOpen, BookOpenText, ClipboardCheck, Boxes, Calculator, CalendarCheck, CalendarClock, CalendarDays, CalendarRange, FileSpreadsheet, ChartColumn,
  ChartLine, ChartPie, ClipboardList, ClipboardPen, Coins, Contact, Factory, FileInput, FileOutput, FileSignature, Fingerprint, Globe, HandCoins, History, Hourglass, KeyRound, Landmark, Layers, ListChecks, LayoutDashboard, LayoutList, ListTree, Network, Receipt,
  Gauge, Hash, Package, Percent, Repeat, Scale, Settings, ShieldAlert, ShieldCheck, ShoppingCart, Tags, TrendingUp, Truck, Users, Wallet, Waves, Webhook, Mail, Paperclip, WalletMinimal, type LucideIcon,
} from 'lucide-react';
import { canOpen, type Access } from './access';
import type { Locale } from './i18n';

export interface NavLink { key: string; href: string; label: string; icon: LucideIcon; platform?: true; keywords?: string }
/**
 * A group of the menu. Its English title is its stable name (kept in the
 * browser to remember which groups are closed); `icon` stands for the group
 * when the menu is narrowed to icons. A pinned section has no header and
 * never folds. A section with a `panel` is one entry of the menu: its first
 * link, a screen that shows the others as icons.
 */
export interface NavSection { title: string; icon: LucideIcon; pinned?: true; panel?: true; links: readonly NavLink[] }

export const SECTIONS: readonly NavSection[] = [
  {
    title: 'Workspace',
    icon: LayoutDashboard,
    pinned: true,
    links: [
      { key: 'overview', href: '/overview', label: 'Overview', icon: LayoutDashboard, keywords: 'dashboard home kpi summary' },
      { key: 'approvals', href: '/approvals', label: 'Approvals', icon: ClipboardCheck, keywords: 'inbox approve post review queue waiting' },
    ],
  },
  {
    title: 'Customer relations',
    icon: Handshake,
    links: [
      { key: 'crm-leads', href: '/crm/leads', label: 'Leads', icon: UserPlus, keywords: 'crm lead prospect enquiry potential customer contact' },
      { key: 'crm-opportunities', href: '/crm/opportunities', label: 'Opportunities', icon: Target, keywords: 'crm pipeline deal opportunity stage expected sale forecast' },
      { key: 'crm-follow-ups', href: '/crm/follow-ups', label: 'Follow-ups', icon: CalendarCheck2, keywords: 'crm follow up reminder call meeting task activity to do' },
    ],
  },
  {
    title: 'Sales',
    icon: BadgeDollarSign,
    links: [
      { key: 'ar', href: '/ar', label: 'Customers', icon: Contact, keywords: 'receivables ar clients' },
      { key: 'ar-quotations', href: '/ar/quotations', label: 'Quotations', icon: FileSignature, keywords: 'quote quotation offer estimate proposal price' },
      { key: 'ar-price-lists', href: '/ar/price-lists', label: 'Price lists', icon: Tags, keywords: 'price list prices selling tariff rate card customer pricing' },
      { key: 'ar-orders', href: '/ar/orders', label: 'Sales orders', icon: ClipboardList, keywords: 'so sales orders customer orders' },
      { key: 'ar-invoices', href: '/ar/invoices', label: 'Customer invoices', icon: FileOutput, keywords: 'sales invoices billing ar' },
      { key: 'ar-recurring', href: '/ar/recurring', label: 'Recurring invoices', icon: Repeat, keywords: 'recurring invoices subscription retainer monthly billing template schedule' },
      { key: 'ar-receipts', href: '/ar/receipts', label: 'Receipts', icon: HandCoins, keywords: 'collections ar payments received' },
      { key: 'ar-ageing', href: '/ar/ageing', label: 'Receivables ageing', icon: Hourglass, keywords: 'aging overdue late debtors owed collections' },
      { key: 'ar-sales', href: '/ar/sales', label: 'Sales by customer', icon: TrendingUp, keywords: 'sales analysis revenue turnover top customers period compare' },
      { key: 'ar-reminders', href: '/ar/reminders', label: 'Payment reminders', icon: BellRing, keywords: 'dunning overdue reminder letter collections chase late' },
    ],
  },
  {
    title: 'Purchases',
    icon: ShoppingCart,
    links: [
      { key: 'ap', href: '/ap', label: 'Suppliers', icon: Truck, keywords: 'payables ap vendors' },
      { key: 'ap-requisitions', href: '/ap/requisitions', label: 'Requisitions', icon: ClipboardPen, keywords: 'requisition request purchase need approve buy' },
      { key: 'ap-orders', href: '/ap/orders', label: 'Purchase orders', icon: ClipboardList, keywords: 'po purchase orders procurement buy' },
      { key: 'ap-invoices', href: '/ap/invoices', label: 'Supplier invoices', icon: FileInput, keywords: 'bills purchase invoices ap' },
      { key: 'ap-recurring', href: '/ap/recurring', label: 'Recurring supplier invoices', icon: Repeat, keywords: 'recurring bills rent utilities subscription monthly template schedule' },
      { key: 'ap-payments', href: '/ap/payments', label: 'Payments', icon: Wallet, keywords: 'ap pay suppliers' },
      { key: 'ap-payment-runs', href: '/ap/payment-runs', label: 'Payment runs', icon: Banknote, keywords: 'payment run batch pay suppliers due release bulk' },
      { key: 'ap-expense-claims', href: '/ap/expense-claims', label: 'Expense claims', icon: Receipt, keywords: 'expense claim employee staff reimburse reimbursement out of pocket travel mileage' },
      { key: 'ap-employee-advances', href: '/ap/employee-advances', label: 'Employee advances', icon: WalletMinimal, keywords: 'advance employee staff float imprest cash advance travel' },
      { key: 'ap-ageing', href: '/ap/ageing', label: 'Payables ageing', icon: Hourglass, keywords: 'aging overdue creditors owe due' },
      { key: 'ap-purchases', href: '/ap/purchases', label: 'Purchases by supplier', icon: TrendingUp, keywords: 'purchase analysis spend top suppliers period compare' },
    ],
  },
  {
    title: 'Accounting',
    icon: Calculator,
    links: [
      { key: 'accounts', href: '/accounts', label: 'Chart of accounts', icon: ListTree, keywords: 'coa ledger accounts gl' },
      { key: 'journals', href: '/journals', label: 'Journals', icon: BookOpen, keywords: 'journal entries je gl' },
      { key: 'recurring-journals', href: '/journals/recurring', label: 'Recurring journals', icon: Repeat, keywords: 'recurring template schedule monthly accrual rent standing' },
      { key: 'amortization', href: '/journals/prepayments', label: 'Prepayments & deferrals', icon: CalendarRange, keywords: 'prepaid prepayment deferred income amortization amortisation insurance spread release' },
      { key: 'opening-balances', href: '/journals/opening-balances', label: 'Opening balances', icon: FileSpreadsheet, keywords: 'opening balance start go live import csv migration' },
      { key: 'fx-revaluation', href: '/fx-revaluation', label: 'FX revaluation', icon: TrendingUp, keywords: 'foreign exchange unrealized' },
      { key: 'phase5', href: '/phase5', label: 'Consolidation', icon: Network, keywords: 'group eliminations integrations' },
    ],
  },
  {
    title: 'Reports',
    icon: ChartPie,
    links: [
      { key: 'trial-balance', href: '/reports/trial-balance', label: 'Trial balance', icon: Scale, keywords: 'tb' },
      { key: 'general-ledger', href: '/reports/general-ledger', label: 'General ledger', icon: BookOpenText, keywords: 'gl ledger postings account lines running balance' },
      { key: 'balance-sheet', href: '/reports/balance-sheet', label: 'Balance sheet', icon: Layers, keywords: 'financial position' },
      { key: 'profit-and-loss', href: '/reports/profit-and-loss', label: 'Profit and loss', icon: ChartColumn, keywords: 'income statement p&l pnl' },
      { key: 'cash-flow', href: '/reports/cash-flow', label: 'Cash flow', icon: Waves, keywords: 'cash flows statement' },
      { key: 'changes-in-equity', href: '/reports/changes-in-equity', label: 'Changes in equity', icon: ChartLine, keywords: 'equity statement' },
      { key: 'kpis', href: '/reports/kpis', label: 'Key ratios', icon: Gauge, keywords: 'kpi ratios current quick margin liquidity leverage dso dpo' },
      { key: 'custom-statements', href: '/reports/custom', label: 'Custom statements', icon: LayoutList, keywords: 'layout designer presentation runs reproduce' },
      { key: 'scheduled-reports', href: '/reports/scheduled', label: 'Scheduled reports', icon: CalendarClock, keywords: 'schedule cron email recurring automatic' },
    ],
  },
  {
    title: 'Operations',
    icon: Package,
    links: [
      { key: 'cash', href: '/cash', label: 'Cash', icon: Landmark, keywords: 'bank cash accounts reconciliation' },
      { key: 'bank-reconciliation', href: '/cash/bank', label: 'Bank reconciliation', icon: ListChecks, keywords: 'bank statement match reconcile cleared' },
      { key: 'cash-forecast', href: '/cash/forecast', label: 'Cash forecast', icon: TrendingUp, keywords: 'cash flow forecast projection liquidity expected receipts payments weekly' },
      { key: 'inventory', href: '/inventory', label: 'Inventory', icon: Boxes, keywords: 'stock items warehouse' },
      { key: 'manufacturing', href: '/manufacturing', label: 'Manufacturing', icon: Factory, keywords: 'production bill of materials bom work in progress wip raw materials finished goods' },
      { key: 'assets', href: '/assets', label: 'Fixed assets', icon: Armchair, keywords: 'operations assets fixed depreciation register equipment' },
      { key: 'payroll', href: '/payroll', label: 'Payroll', icon: WalletCards, keywords: 'operations salaries wages employees leave payslips nssf' },
      { key: 'projects', href: '/projects', label: 'Projects', icon: FolderKanban, keywords: 'operations jobs costs time timesheet profit' },
      { key: 'budgets', href: '/budgets', label: 'Budgets', icon: PiggyBank, keywords: 'operations budget plan actual spending' },
      { key: 'tax', href: '/tax', label: 'Tax summary', icon: ReceiptText, keywords: 'operations vat tax return collected paid' },
    ],
  },
  {
    title: 'Period close',
    icon: CalendarCheck,
    links: [
      { key: 'periods', href: '/periods', label: 'Periods', icon: CalendarDays, keywords: 'close open lock checklist' },
      { key: 'fiscal-years', href: '/fiscal-years', label: 'Fiscal years', icon: CalendarRange, keywords: 'financial year calendar' },
    ],
  },
  {
    title: 'Settings',
    icon: Settings,
    panel: true,
    links: [
      { key: 'settings', href: '/settings', label: 'Settings', icon: Settings, keywords: 'control panel options preferences configuration setup' },
      { key: 'currencies', href: '/currencies', label: 'Currencies', icon: Coins, keywords: 'fx' },
      { key: 'exchange-rates', href: '/exchange-rates', label: 'Exchange rates', icon: ArrowLeftRight, keywords: 'fx rates' },
      { key: 'tax-codes', href: '/tax-codes', label: 'Tax codes', icon: Percent, keywords: 'vat wht withholding income tax rates' },
      { key: 'default-accounts', href: '/settings/default-accounts', label: 'Default accounts', icon: BookMarked, keywords: 'revenue income sales tax vat expense purchase inventory cost of sales account default invoice item' },
      { key: 'numbering', href: '/settings/numbering', label: 'Document numbering', icon: Hash, keywords: 'invoice number series sequence credit note prefix automatic code item master data restart reset year month' },
      { key: 'entities', href: '/entities', label: 'Legal entities', icon: Building, keywords: 'companies company deactivate inactive registration tax id' },
      { key: 'structure', href: '/structure', label: 'Company structure', icon: Building2, keywords: 'branches departments cost centres centers profit dimensions' },
      { key: 'users', href: '/users', label: 'Users', icon: Users, keywords: 'people roles permissions team' },
      { key: 'roles', href: '/settings/roles', label: 'Roles and permissions', icon: KeyRound, keywords: 'role permission access rights field sensitive who can do' },
      { key: 'external-auditors', href: '/external-auditors', label: 'External auditors', icon: ShieldCheck, keywords: 'audit engagement' },
      { key: 'sod-rules', href: '/settings/sod-rules', label: 'Duty separation', icon: ShieldAlert, keywords: 'segregation of duties sod conflicts permissions roles controls' },
      { key: 'audit', href: '/audit', label: 'Audit trail', icon: History, keywords: 'audit log history changes who sign-ins events evidence' },
      { key: 'files', href: '/settings/files', label: 'Attached files', icon: Paperclip, keywords: 'attachments documents evidence uploads scans contracts pdf register' },
      { key: 'webhooks', href: '/settings/webhooks', label: 'Webhooks', icon: Webhook, keywords: 'integrations events api endpoint signing' },
      { key: 'emails', href: '/settings/emails', label: 'Emails sent', icon: Mail, keywords: 'email outbox mail sent failed bounced delivery retry' },
    ],
  },
  {
    // Platform screens: shown only once the user's access is known to open them.
    title: 'Platform',
    icon: Globe,
    links: [
      { key: 'platform-rates', href: '/platform/exchange-rates', label: 'Shared rates', icon: Globe, platform: true, keywords: 'ecb feed exchange rates' },
      { key: 'platform-currencies', href: '/platform/currencies', label: 'Currency catalogue', icon: Coins, platform: true, keywords: 'currencies iso' },
      { key: 'platform-tenants', href: '/platform/tenants', label: 'Tenants', icon: Building, platform: true, keywords: 'customers subscriptions plans suspend cancel' },
    ],
  },
];

export type SidebarKey =
  | 'crm-leads' | 'crm-opportunities' | 'crm-follow-ups'
  | 'overview' | 'ar' | 'ar-invoices' | 'ar-receipts' | 'ap' | 'ap-invoices' | 'ap-payments' | 'ar-ageing' | 'ap-ageing' | 'ar-sales' | 'ap-purchases' | 'ar-orders' | 'ar-quotations' | 'ar-price-lists' | 'ap-orders' | 'ap-requisitions' | 'ar-recurring' | 'ap-recurring' | 'ap-payment-runs' | 'ap-expense-claims' | 'ap-employee-advances' | 'ar-reminders' | 'cash-forecast'
  | 'accounts' | 'journals' | 'recurring-journals' | 'amortization' | 'opening-balances' | 'approvals' | 'fx-revaluation' | 'phase5' | 'cash' | 'bank-reconciliation' | 'inventory' | 'manufacturing' | 'assets' | 'payroll' | 'projects' | 'budgets' | 'tax'
  | 'trial-balance' | 'general-ledger' | 'balance-sheet' | 'profit-and-loss' | 'cash-flow' | 'changes-in-equity' | 'kpis' | 'custom-statements' | 'scheduled-reports'
  | 'periods' | 'fiscal-years' | 'currencies' | 'exchange-rates' | 'tax-codes' | 'default-accounts' | 'entities' | 'structure' | 'users' | 'roles' | 'external-auditors' | 'sod-rules' | 'audit' | 'files' | 'webhooks' | 'emails' | 'numbering'
  | 'settings' | 'platform-rates' | 'platform-currencies' | 'platform-tenants' | 'notifications' | 'account' | 'security';

/** Screens outside the menu: reached from the header instead. */
const OTHER_SCREENS: Record<string, { section: string; label: string; href?: string }> = {
  notifications: { section: 'Workspace', label: 'Notifications' },
  account: { section: 'My account', label: 'Change password', href: '/account/password' },
  security: { section: 'My account', label: 'Two-step sign-in', href: '/account/security' },
};

/** How the settings screen groups its icons. Every screen of the Settings section is in one of these. */
export const SETTINGS_CATEGORIES = [
  { id: 'company', keys: ['entities', 'structure', 'numbering'] },
  { id: 'money', keys: ['currencies', 'exchange-rates', 'tax-codes', 'default-accounts'] },
  { id: 'people', keys: ['users', 'roles', 'external-auditors', 'sod-rules'] },
  { id: 'records', keys: ['audit', 'files', 'emails', 'webhooks'] },
  { id: 'account', keys: ['account', 'security'] },
] as const satisfies readonly { id: string; keys: readonly SidebarKey[] }[];
export type SettingsKey = (typeof SETTINGS_CATEGORIES)[number]['keys'][number];

/** The menu in Arabic: section titles and screen labels by key (a first draft, see lib/i18n.ts). */
const SECTION_AR: Record<string, string> = {
  Workspace: 'مساحة العمل', 'Customer relations': 'علاقات العملاء', Sales: 'المبيعات', Purchases: 'المشتريات', Accounting: 'المحاسبة', Reports: 'التقارير', Operations: 'العمليات',
  'Period close': 'إقفال الفترات', Settings: 'الإعدادات', Platform: 'المنصة', 'My account': 'حسابي',
};
const LABEL_AR: Record<string, string> = {
  overview: 'نظرة عامة', 'crm-leads': 'العملاء المحتملون', 'crm-opportunities': 'الفرص', 'crm-follow-ups': 'المتابعات', ar: 'العملاء', 'ar-invoices': 'فواتير العملاء', 'ar-receipts': 'المقبوضات', ap: 'الموردون',
  'ap-invoices': 'فواتير الموردين', 'ap-payments': 'المدفوعات', 'ar-ageing': 'أعمار ذمم العملاء', 'ap-ageing': 'أعمار ذمم الموردين', 'ar-sales': 'المبيعات حسب العميل', 'ap-purchases': 'المشتريات حسب المورّد', 'ar-orders': 'أوامر البيع', 'ar-quotations': 'عروض الأسعار', 'ar-price-lists': 'قوائم الأسعار', 'ar-recurring': 'الفواتير المتكررة', 'ap-orders': 'أوامر الشراء', 'ap-requisitions': 'طلبات الشراء', 'ap-recurring': 'فواتير الموردين المتكررة', 'ap-payment-runs': 'الدفعات الجماعية', 'ap-expense-claims': 'مطالبات المصاريف', 'ap-employee-advances': 'سلف الموظفين', 'ar-reminders': 'تذكيرات الدفع', 'cash-forecast': 'توقعات النقدية', accounts: 'دليل الحسابات', journals: 'القيود اليومية', 'recurring-journals': 'القيود المتكررة', amortization: 'المصاريف المدفوعة مقدماً والإيرادات المؤجلة', 'opening-balances': 'الأرصدة الافتتاحية', approvals: 'الموافقات',
  'fx-revaluation': 'إعادة تقييم العملات', phase5: 'التوحيد والتكامل', 'trial-balance': 'ميزان المراجعة', 'general-ledger': 'دفتر الأستاذ العام', 'balance-sheet': 'الميزانية العمومية',
  'profit-and-loss': 'الأرباح والخسائر', 'cash-flow': 'التدفقات النقدية', 'changes-in-equity': 'التغيرات في حقوق الملكية', kpis: 'النسب الرئيسية',
  'custom-statements': 'القوائم المخصصة', 'scheduled-reports': 'التقارير المجدولة', cash: 'النقدية', 'bank-reconciliation': 'التسوية المصرفية', inventory: 'المخزون', manufacturing: 'التصنيع', assets: 'الأصول الثابتة', payroll: 'الرواتب', projects: 'المشاريع', budgets: 'الموازنات', tax: 'ملخص الضرائب', periods: 'الفترات المحاسبية',
  'fiscal-years': 'السنوات المالية', settings: 'الإعدادات', currencies: 'العملات', 'exchange-rates': 'أسعار الصرف', 'tax-codes': 'رموز الضرائب', 'default-accounts': 'الحسابات الافتراضية', numbering: 'ترقيم المستندات', entities: 'الكيانات القانونية', structure: 'هيكل الشركة', users: 'المستخدمون', 'external-auditors': 'المدققون الخارجيون', 'sod-rules': 'فصل المهام', roles: 'الأدوار والصلاحيات', audit: 'سجل التدقيق', files: 'الملفات المرفقة', webhooks: 'خطافات الويب', emails: 'الرسائل المرسلة',
  'platform-rates': 'الأسعار المشتركة', 'platform-currencies': 'دليل العملات', 'platform-tenants': 'الجهات المشتركة', notifications: 'الإشعارات', account: 'تغيير كلمة المرور', security: 'التحقق بخطوتين',
};

/** A screen's label in the locale. */
export const screenLabel = (key: string, english: string, locale: Locale = 'en') => (locale === 'ar' ? LABEL_AR[key] ?? english : english);
/** A menu section's title in the locale. */
export const sectionTitle = (title: string, locale: Locale = 'en') => (locale === 'ar' ? SECTION_AR[title] ?? title : title);

/**
 * The sections and links the user's access opens (all of them until it is
 * known; platform screens only once it is), plus the one being shown.
 */
export function visibleSections(active: string, access: Access | null): NavSection[] {
  const visible = (link: NavLink) => link.key === active || (canOpen(link.href, access) && (!link.platform || access !== null));
  return SECTIONS
    .map((section) => ({ ...section, links: section.links.filter(visible) }))
    .filter((section) => section.links.length > 0);
}

/** An icon of the settings screen. */
export interface SettingsTile { key: SettingsKey; href: string; label: string; icon: LucideIcon }

/** The settings screen: its categories with the screens the user's access opens, without empty categories. */
export function settingsPanel(access: Access | null, locale: Locale = 'en') {
  const links = visibleSections('settings', access).find((s) => s.panel)?.links ?? [];
  const tile = (key: SettingsKey): SettingsTile[] => {
    const found = links.find((l) => l.key === key) ?? OTHER_SCREENS[key];
    return found?.href ? [{ key, href: found.href, label: screenLabel(key, found.label, locale), icon: screenIcon(key) }] : [];
  };
  return SETTINGS_CATEGORIES
    .map(({ id, keys }) => ({ id, tiles: keys.flatMap(tile) }))
    .filter((category) => category.tiles.length > 0);
}

/** The address of a screen in the menu, or null for screens outside it. */
export function screenHref(key: string): string | null {
  return SECTIONS.flatMap((s) => s.links).find((l) => l.key === key)?.href ?? null;
}

/** The screen's menu icon (screens outside the menu have their own). */
export function screenIcon(key: SidebarKey): LucideIcon {
  if (key === 'notifications') return Bell;
  if (key === 'account') return KeyRound;
  if (key === 'security') return Fingerprint;
  return SECTIONS.flatMap((s) => s.links).find((l) => l.key === key)?.icon ?? LayoutDashboard;
}

/** Where the current screen sits, for the header's breadcrumb; `href` leads back to the section's own screen, if it has one. */
export function breadcrumb(active: string, locale: Locale = 'en'): { section: string; label: string; href?: string } | null {
  for (const section of SECTIONS) {
    const link = section.links.find((l) => l.key === active);
    if (link) {
      return {
        section: sectionTitle(section.title, locale), label: screenLabel(link.key, link.label, locale),
        ...(section.panel ? { href: section.links[0]!.href } : {}),
      };
    }
  }
  const other = OTHER_SCREENS[active];
  return other ? { section: sectionTitle(other.section, locale), label: screenLabel(active, other.label, locale) } : null;
}

/** A screen found by the search, with its label and section in the locale. */
export interface ScreenMatch { link: NavLink; section: string; label: string }

/**
 * The screens a command-menu search finds, best first: a label starting with
 * the query, then a word of the label starting with it, then a match in the
 * section's name or the screen's keywords, in either language. Every word of
 * the query must match. An empty query lists every screen in menu order.
 */
export function searchScreens(sections: readonly NavSection[], query: string, locale: Locale = 'en'): ScreenMatch[] {
  const all = sections.flatMap((section) => section.links.map((link) => ({
    link, section: sectionTitle(section.title, locale), label: screenLabel(link.key, link.label, locale),
  })));
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return all;
  const scored = all.flatMap((match, index) => {
    const label = match.label.toLowerCase();
    const labelWords = [...label.split(/\s+/), ...match.link.label.toLowerCase().split(/\s+/)];
    const haystack = [label, match.link.label.toLowerCase(), match.section.toLowerCase(), LABEL_AR[match.link.key] ?? '', match.link.keywords ?? ''].join(' ');
    if (!words.every((w) => haystack.includes(w))) return [];
    const first = words[0]!;
    const score = label.startsWith(first) ? 0 : labelWords.some((w) => w.startsWith(first)) ? 1 : 2;
    return [{ match, score, index }];
  });
  return scored.sort((a, b) => a.score - b.score || a.index - b.index).map((s) => s.match);
}

/** Where the browser keeps whether the menu is collapsed to icons. */
export const SIDEBAR_COLLAPSED_KEY = 'impact.sidebarCollapsed';

/** Where the browser keeps which menu group is open: its English title, or nothing when all are closed. */
export const SIDEBAR_GROUP_KEY = 'impact.sidebarGroup';

/** The title of the menu group that holds a screen, or null for a screen outside the menu. */
export function sectionOf(key: string): string | null {
  return SECTIONS.find((s) => s.links.some((l) => l.key === key))?.title ?? null;
}

/**
 * The one menu group that is open when a screen shows: the group holding the
 * screen, or the one already open for a screen without a group that folds.
 */
export function openGroupFor(active: string, open: string | null): string | null {
  const section = SECTIONS.find((s) => s.links.some((l) => l.key === active));
  return section && !section.pinned && !section.panel ? section.title : open;
}
