# 07_I18N_RTL_UX_SPEC.md — Impact Erp Internationalization & RTL UX Specification

**Status:** Phase 0 design baseline  
**Source:** `01_PRODUCT_REQUIREMENTS.md §1.6, §1.8`, `02_SOLUTION_ARCHITECTURE.md §2.11`, `04_PHASE_0_DISCOVERY_AND_GATES.md §4.2 W4`  
**Date:** 2026-12-06

---

## 1. Internationalization Strategy

### 1.1 Supported Locales (MVP)

| Locale | Code | Language | Direction | Script | Status |
|--------|------|----------|-----------|--------|--------|
| **English (US)** | `en-US` | English | LTR | Latin | MVP-0 |
| **Arabic (Lebanon)** | `ar-LB` | Arabic | RTL | Arabic | MVP-0 |

> **Future locales:** `fr-FR` (French), `ar-SA` (Arabic Saudi), `en-GB` (British English) — designed for but not in MVP.

### 1.2 Architecture Principles

| Principle | Implementation |
|-----------|----------------|
| **No concatenated strings** | All UI text via translation keys; zero string interpolation in code |
| **Translation keys are semantic** | `accounting.journal.post.success` not `btn_post_journal` |
| **Locale-aware formatting** | Dates, numbers, currencies via ICU/Intl; never manual formatting |
| **RTL is not "mirror LTR"** | Logical properties (start/end), not physical (left/right) |
| **Bilingual data model** | Entity names, descriptions stored per-language (`nameEn`, `nameAr`) |
| **Per-user + per-document language** | User preference for UI; document language for prints/emails |

---

## 2. Translation Key Structure

### 2.1 Namespace Convention

```
<domain>.<feature>.<component>.<element>.<variant>

Examples:
- accounting.journal.form.header.title
- accounting.journal.form.field.account_code.label
- accounting.journal.form.field.account_code.placeholder
- accounting.journal.form.field.account_code.error.required
- accounting.journal.table.column.debit_func
- accounting.journal.action.post
- accounting.journal.action.reverse
- accounting.journal.toast.posted_success
- accounting.journal.modal.reverse_confirm.title
- accounting.journal.modal.reverse_confirm.description
- common.button.save
- common.button.cancel
- common.button.delete
- common.status.draft
- common.status.posted
- common.status.reversed
- navigation.module.accounting
- navigation.module.ar
- navigation.module.payroll
```

### 2.2 File Organization

```
packages/ui/src/locales/
├── en-US/
│   ├── common.json
│   ├── navigation.json
│   ├── accounting/
│   │   ├── journal.json
│   │   ├── coa.json
│   │   ├── period.json
│   │   └── reports.json
│   ├── ar/
│   ├── ap/
│   ├── inventory/
│   ├── payroll/
│   └── ...
├── ar-LB/
│   ├── common.json
│   ├── navigation.json
│   ├── accounting/
│   │   ├── journal.json
│   │   ├── coa.json
│   │   ├── period.json
│   │   └── reports.json
│   ├── ar/
│   ├── ap/
│   ├── inventory/
│   ├── payroll/
│   └── ...
└── index.ts                    # Exports all locales; validates completeness
```

### 2.3 Validation Rules (CI Gate)

- Every key in `en-US` must exist in `ar-LB` (and vice versa)
- No duplicate keys within a namespace
- ICU MessageFormat syntax validated
- Placeholder count matches between locales
- RTL-specific keys documented (e.g., `icon.chevron_start` vs `icon.chevron_end`)

---

## 3. English/Arabic Accounting Glossary (Core Terms)

### 3.1 Platform & Navigation

| English | Arabic (ar-LB) | Context |
|---------|----------------|---------|
| Dashboard | لوحة التحكم | Main landing |
| Modules | الوحدات | Module switcher |
| Settings | الإعدادات | Configuration |
| Reports | التقارير | Reporting menu |
| Administration | الإدارة | Admin section |
| Help & Support | المساعدة والدعم | Footer/link |
| Profile | الملف الشخصي | User menu |
| Sign Out | تسجيل الخروج | User menu |

### 3.2 Organization & Tenancy

| English | Arabic (ar-LB) | Context |
|---------|----------------|---------|
| Tenant | المستأجر | Multi-tenancy |
| Legal Entity | الكيان القانوني | Accounting boundary |
| Branch | الفرع | Operational unit |
| Department | القسم | Org unit |
| Cost Center | مركز التكلفة | Analytical |
| Profit Center | مركز الربح | Analytical |
| Project | المشروع | Cost/revenue |
| Fiscal Year | السنة المالية | Calendar |
| Accounting Period | الفترة المحاسبية | Period |
| Base Currency | العملة الأساسية | Currency |

### 3.3 Chart of Accounts

| English | Arabic (ar-LB) | Context |
|---------|----------------|---------|
| Chart of Accounts | دليل الحسابات | COA |
| Account | الحساب | Single account |
| Account Code | رمز الحساب | Code |
| Account Name (EN) | اسم الحساب (إنجليزي) | Bilingual |
| Account Name (AR) | اسم الحساب (عربي) | Bilingual |
| Account Type | نوع الحساب | Asset/Liability/Equity/Revenue/Expense |
| Normal Balance | الرصيد الطبيعي | Debit/Credit |
| Control Account | حساب مراقبة | Header/summary |
| Postable Account | حساب قابل للترحيل | Detail account |
| Parent Account | الحساب الأب | Hierarchy |
| Child Accounts | الحسابات الفرعية | Hierarchy |
| Opening Balance | رصيد الافتتاح | Migration |
| Active | نشط | Status |
| Inactive | غير نشط | Status |
| Blocked | محظور | Status |

### 3.4 Journal & Posting

| English | Arabic (ar-LB) | Context |
|---------|----------------|---------|
| Journal Entry | قيد محاسبي | Header |
| Journal Line | سطر القيد | Line |
| Debit | مدين | DR |
| Credit | دائن | CR |
| Debit (Functional) | مدين (عملة أساسية) | Base currency |
| Credit (Functional) | دائن (عملة أساسية) | Base currency |
| Transaction Currency | عملة المعاملة | Original currency |
| Exchange Rate | سعر الصرف | FX |
| Accounting Date | التاريخ المحاسبي | GL date |
| Document Date | تاريخ المستند | Business date |
| Reference | المرجع | Source doc |
| Description | الوصف | Narrative |
| Draft | مسودة | Status |
| Submitted | مقدم | Status |
| Approved | معتمد | Status |
| Posted | مُرحَّل | Status |
| Reversed | معاكس / ملغى | Status |
| Reversal | قيد معاكس | Action |
| Post | ترحيل | Action |
| Reverse | إلغاء / معاكسة | Action |
| Approve | اعتماد | Action |
| Reject | رفض | Action |
| Unbalanced | غير متوازن | Validation |
| Balanced | متوازن | Validation |
| Period | الفترة | Period |
| Period Closed | الفترة مقفلة | Validation |
| Period Locked | الفترة مقفلة نهائياً | Validation |

### 3.5 Accounts Receivable

| English | Arabic (ar-LB) | Context |
|---------|----------------|---------|
| Customer | العميل | Master |
| Customer Group | مجموعة العملاء | Grouping |
| Credit Limit | حد الائتمان | Control |
| Payment Terms | شروط الدفع | Terms |
| Sales Invoice | فاتورة مبيعات | Document |
| Credit Note | مذكرة دائن | Document |
| Debit Note | مذكرة مدين | Document |
| Receipt | سند قبض | Document |
| Receipt Allocation | توزيع القبض | Process |
| Unapplied Cash | قبض غير مخصص | Status |
| Customer Statement | كشف حساب عميل | Report |
| Aging | تقادم الديون | Report |
| Collection | التحصيل | Process |
| Overdue | مستحق الدفع | Status |

### 3.6 Accounts Payable

| English | Arabic (ar-LB) | Context |
|---------|----------------|---------|
| Supplier | المورد | Master |
| Supplier Group | مجموعة الموردين | Grouping |
| Purchase Invoice | فاتورة مشتريات | Document |
| Payment Request | طلب دفع | Document |
| Payment Batch | دفعة دفعات | Process |
| Payment | سند صرف | Document |
| Supplier Allocation | توزيع الدفع | Process |
| Supplier Statement | كشف حساب مورد | Report |
| Withholding Tax | ضريبة مستقطعة | Tax |
| Duplicate Invoice | فاتورة مكررة | Validation |

### 3.7 Cash & Treasury

| English | Arabic (ar-LB) | Context |
|---------|----------------|---------|
| Cashbox | الصندوق | Physical cash |
| Bank Account | الحساب البنكي | Bank |
| Receipt | قبض | Transaction |
| Disbursement | صرف | Transaction |
| Transfer | تحويل | Transaction |
| Cheque | شيك | Instrument |
| Bank Reconciliation | مطابقة البنك | Process |
| Bank Statement | كشف حساب بنكي | Document |
| Cash Position | المركز النقدي | Report |
| Liquidity Forecast | توقعات السيولة | Report |

### 3.8 Inventory

| English | Arabic (ar-LB) | Context |
|---------|----------------|---------|
| Item | الصنف | Master |
| Category | الفئة | Grouping |
| Unit of Measure | وحدة القياس | UOM |
| Warehouse | المستودع | Location |
| Stock Receipt | إذن استلام | Document |
| Stock Issue | إذن صرف | Document |
| Stock Transfer | إذن تحويل | Document |
| Stock Adjustment | إذن تسوية | Document |
| Stock Count | الجرد | Process |
| Lot/Batch | الدفعة / التشغيلة | Tracking |
| Serial Number | الرقم التسلسلي | Tracking |
| Valuation Method | طريقة التقييم | FIFO/WA/Standard |
| Cost of Goods Sold | تكلفة البضاعة المباعة | COGS |
| Negative Stock | مخزون سالب | Policy |

### 3.9 Fixed Assets

| English | Arabic (ar-LB) | Context |
|---------|----------------|---------|
| Asset | الأصل الثابت | Register |
| Asset Class | فئة الأصول | Grouping |
| Acquisition | الاستحواذ | Event |
| Capitalization | الرسملة | Event |
| Depreciation | الإهلاك | Process |
| Impairment | انخفاض القيمة | Event |
| Disposal | التخلص | Event |
| Useful Life | العمر الإنتاجي | Policy |
| Depreciation Book | دفتر الإهلاك | Book |
| Accumulated Depreciation | الإهلاك المتراكم | Account |
| Net Book Value | القيمة الدفترية الصافية | Calculation |

### 3.10 Payroll

| English | Arabic (ar-LB) | Context |
|---------|----------------|---------|
| Employee | الموظف | Master |
| Contract | العقد | Employment |
| Payroll Component | عنصر الراتب | Earning/Deduction |
| Earning | استحقاق | Component |
| Deduction | استقطاع | Component |
| Benefit | ميزة / بدل | Component |
| Leave | إجازة | Time off |
| Payroll Run | تشغيل الراتب | Process |
| Gross Salary | الراتب الإجمالي | Calculation |
| Net Salary | الراتب الصافي | Calculation |
| NSSF | الصندوق الوطني للضمان الاجتماعي | Social Security |
| Income Tax | ضريبة الدخل | Tax |
| End of Service | مكافأة نهاية الخدمة | Indemnity |

### 3.11 Tax

| English | Arabic (ar-LB) | Context |
|---------|----------------|---------|
| VAT | ضريبة القيمة المضافة | Tax |
| VAT Rate | نسبة الضريبة | Rate |
| Taxable | خاضع للضريبة | Classification |
| Exempt | معفي | Classification |
| Zero-Rated | صفر في المئة | Classification |
| Input VAT | ضريبة مشتريات | Credit |
| Output VAT | ضريبة مبيعات | Debit |
| Tax Return | الإقرار الضريبي | Filing |
| Withholding Tax | الضريبة المستقطعة | WHT |

### 3.12 Reporting

| English | Arabic (ar-LB) | Context |
|---------|----------------|---------|
| Trial Balance | ميزان المراجعة | Report |
| General Ledger | دفتر الأستاذ العام | Report |
| Balance Sheet | ميزانية الوضع المالي / الميزانية العمومية | Statement |
| Profit & Loss | قائمة الدخل / الأرباح والخسائر | Statement |
| Cash Flow | قائمة التدفقات النقدية | Statement |
| Equity Changes | قائمة التغيرات في حقوق الملكية | Statement |
| Drill Down | التفصيل / الحفر | Action |
| Export | تصدير | Action |
| Print | طباعة | Action |

---

## 4. RTL Behavior Specification

### 4.1 Layout Mirroring Rules

| LTR Element | RTL Behavior | CSS Approach |
|-------------|--------------|--------------|
| **Page flow** | Right-to-left | `dir="rtl"` on `<html>`; logical properties |
| **Navigation** | Sidebar on right | `margin-inline-start/end` |
| **Tables** | First column on right | `text-align: start`; column order reversed |
| **Forms** | Labels right of inputs | `flex-direction: row-reverse` or logical |
| **Buttons** | Primary on left (start) | Logical: `margin-inline-start` |
| **Icons** | Directional icons flipped | `transform: scaleX(-1)` for directional only |
| **Numbers** | Stay LTR (Arabic-Indic or Western) | `dir="ltr"` on number elements |
| **Dates** | Stay LTR | `dir="ltr"` on date inputs |
| **Code/IDs** | Stay LTR | `dir="ltr"` + `font-family: monospace` |
| **Mixed content** | Unicode Bidi Algorithm + explicit isolates | `<bdi>`, `unicode-bidi: isolate` |

### 4.2 Logical Properties (Mandatory)

```css
/* NEVER use physical properties for layout */
/* ❌ BAD */
margin-left: 16px;
padding-right: 8px;
border-left: 1px solid #ccc;
float: left;
text-align: left;

/* ✅ GOOD */
margin-inline-start: 16px;
padding-inline-end: 8px;
border-inline-start: 1px solid #ccc;
/* float: inline-start (avoid flex/grid instead) */
text-align: start;

/* Flexbox/Grid are RTL-aware by default */
.container { display: flex; gap: 16px; }  /* Automatically reverses in RTL */
.grid { display: grid; grid-template-columns: 1fr 2fr; }  /* Column 1 on right in RTL */
```

### 4.3 Component RTL Patterns

#### Navigation Sidebar
```
LTR: [Logo] [Menu Items............] [User Menu]
RTL: [User Menu] [............Menu Items] [Logo]
     (sidebar on right, items right-aligned)
```

#### Data Table
```
LTR: | ID | Name          | Debit    | Credit   | Actions |
RTL: | Actions | Credit   | Debit    | Name          | ID |
     (column order reversed; numbers stay LTR-aligned)
```

#### Form Field
```
LTR: [Label          ] [ Input Field                    ]
RTL: [ Input Field                    ] [ Label          ]
     (label on right; input grows from right)
```

#### Modal/Dialog
```
LTR: [ Title                    ][×]
     [ Content                                                          ]
     [ Cancel ] [ Save ] (primary on right)

RTL: [×][ Title                    ]
     [ Content                                                          ]
     [ Save ] [ Cancel ] (primary on left/start)
```

#### Breadcrumbs
```
LTR: Home > Accounting > Journals > New
RTL: New > Journals > Accounting > Home
     (separator: "/" or ">" flipped)
```

#### Pagination
```
LTR: [← Prev] 1 2 3 ... 10 [Next →]
RTL: [← Next] 10 ... 3 2 1 [Prev →]
     (order reversed; arrows flipped)
```

### 4.4 Number & Date Formatting

| Type | English (en-US) | Arabic (ar-LB) | Implementation |
|------|-----------------|----------------|----------------|
| **Currency** | $1,234.56 | ١٬٢٣٤٫٥٦ ل.ل. أو $1,234.56 | `Intl.NumberFormat(locale, {style:'currency', currency})` |
| **Number** | 1,234.56 | ١٬٢٣٤٫٥٦ | `Intl.NumberFormat(locale)` |
| **Percent** | 11% | ١١٪ | `Intl.NumberFormat(locale, {style:'percent'})` |
| **Date (short)** | 12/6/2026 | ٦/١٢/٢٠٢٦ | `Intl.DateTimeFormat(locale, {dateStyle:'short'})` |
| **Date (long)** | Dec 6, 2026 | ٦ كانون الأول ٢٠٢٦ | `Intl.DateTimeFormat(locale, {dateStyle:'long'})` |
| **DateTime** | 12/6/2026, 2:30 PM | ٦/١٢/٢٠٢٦، ٢:٣٠ م | `Intl.DateTimeFormat(locale, {dateStyle:'short', timeStyle:'short'})` |

> **Arabic-Indic digits (٠١٢٣٤٥٦٧٨٩)** used for `ar-LB` by default. Option for Western digits (0123456789) per user preference.

### 4.5 Font & Typography

| Requirement | Specification |
|-------------|---------------|
| **Arabic Font** | Noto Sans Arabic / IBM Plex Sans Arabic / Tadheb (variable font) |
| **English Font** | Inter / IBM Plex Sans (same family for harmony) |
| **Font Loading** | `font-display: swap`; preload critical weights |
| **Line Height** | Arabic: ≥1.6 (diacritics); English: ≥1.5 |
| **Letter Spacing** | Arabic: slight positive (0.02em) for readability |
| **Mixed Script** | `font-family: 'IBM Plex Sans Arabic', 'IBM Plex Sans', system-ui` |

---

## 5. UI Wireframes (Textual Specification)

### 5.1 Global Layout

```
┌─────────────────────────────────────────────────────────────────────────────┐
│  LTR: [Logo] [Search............................] [Notif] [User ▼]          │
│  RTL: [User ▼] [Notif] [Search............................] [Logo]          │
├─────────────────────────────────────────────────────────────────────────────┤
│  LTR: [Sidebar] [.............................. Main Content ..............] │
│  RTL: [.............................. Main Content ..............] [Sidebar] │
│       (collapsible)                                                         │
├─────────────────────────────────────────────────────────────────────────────┤
│  Footer: [Links] [Version] [Locale: EN | AR]                                │
└─────────────────────────────────────────────────────────────────────────────┘
```

### 5.2 Module Workspace (e.g., Accounting → Journals)

```
┌─────────────────────────────────────────────────────────────────────────────┐
│  Header: [← Back] Journal Entries                          [+ New Journal]  │
│  RTL:    [+ New Journal]                          Journal Entries [Back →]  │
├─────────────────────────────────────────────────────────────────────────────┤
│  Toolbar: [Filter ▼] [Period ▼] [Status ▼] [Search............] [Export]   │
│  RTL:     [Export] [Search............] [Status ▼] [Period ▼] [Filter ▼]   │
├─────────────────────────────────────────────────────────────────────────────┤
│  Table:                                                                     │
│  LTR: | # | Date       | Number    | Description    | Debit     | Credit   │
│       |   |            |           |                | (Func)    | (Func)   │
│       | 1 | 2026-12-01 | JE-2026001| Opening Balance| 100,000.00|          │
│       | 2 | 2026-12-02 | JE-2026002| Sales Invoice  |           |  50,000.00│
│                                                                             │
│  RTL: | Debit (Func) | Credit (Func) | Description    | Number    | Date    │
│       |              |               |                |           |         │
│       | 100,000.00   |               | Opening Balance| JE-2026001| 2026-12-01│
│       |              |  50,000.00    | Sales Invoice  | JE-2026002| 2026-12-02│
│       | (numbers stay LTR-aligned within cells)                              │
├─────────────────────────────────────────────────────────────────────────────┤
│  Pagination: [← Prev] 1 2 3 ... 10 [Next →]  |  Showing 1-20 of 245        │
│  RTL:        [← Next] 10 ... 3 2 1 [Prev →]  |  Showing 1-20 of 245        │
└─────────────────────────────────────────────────────────────────────────────┘
```

### 5.3 Journal Entry Form

```
┌─────────────────────────────────────────────────────────────────────────────┐
│  LTR: [← Cancel]                    Create Journal Entry          [Save]    │
│  RTL: [Save]               Create Journal Entry                    [Cancel →]│
├─────────────────────────────────────────────────────────────────────────────┤
│  Header Section:                                                            │
│  LTR: [Accounting Date *] [Document Date] [Reference] [Currency ▼]         │
│  RTL: [Currency ▼] [Reference] [Document Date] [Accounting Date *]         │
│                                                                             │
│  Lines Section:                                                             │
│  LTR: | # | Account *        | Description | Debit (Func) | Credit (Func) │
│       |   | [Search......]   | [..........] | [ 1000.00 ]  | [            ] │
│       |   | [Search......]   | [..........] | [          ] | [ 1000.00 ]  │
│                                                                             │
│  RTL: | Credit (Func) | Debit (Func) | Description | Account *            │
│       | [            ]  | [ 1000.00 ]  | [..........] | [Search......]   # │
│       | [ 1000.00 ]   | [          ] | [..........] | [Search......]   # │
│       (Add Line button on right/start)                                      │
│                                                                             │
│  Footer: [Totals: Debit 1,000.00 | Credit 1,000.00 | Balanced ✓]          │
│  RTL:    [Balanced ✓ | Credit 1,000.00 | Debit 1,000.00 : Totals]         │
│                                                                             │
│  Actions: [← Back to List] [Save as Draft] [Submit for Approval] [Post]    │
│  RTL:     [Post] [Submit for Approval] [Save as Draft] [Back to List →]    │
└─────────────────────────────────────────────────────────────────────────────┘
```

### 5.4 Financial Statement Report (Balance Sheet)

```
┌─────────────────────────────────────────────────────────────────────────────┐
│  LTR: [← Back] Balance Sheet — Acme Lebanon SAL — 2026-12-31    [Export ▼]  │
│  RTL: [Export ▼]    Balance Sheet — Acme Lebanon SAL — 2026-12-31    [Back →]│
├─────────────────────────────────────────────────────────────────────────────┤
│  Parameters: [Legal Entity ▼] [Period ▼] [Currency ▼] [Framework ▼] [Run]  │
│  RTL:        [Run] [Framework ▼] [Currency ▼] [Period ▼] [Legal Entity ▼]  │
├─────────────────────────────────────────────────────────────────────────────┤
│  Report Body (drill-down on any amount):                                    │
│                                                                             │
│  ASSETS                                              LTR: Amount | RTL: |Amt│
│  ┌─────────────────────────────────────────────────────────────────────────┐│
│  │ Current Assets                                                            ││
│  │   Cash and Cash Equivalents                    1,250,000.00              ││
│  │   Accounts Receivable                            3,500,000.00              ││
│  │   Inventory                                    2,100,000.00              ││
│  │   Total Current Assets                         6,850,000.00              ││
│  │ Non-Current Assets                                                           │
│  │   Property, Plant & Equipment                 12,000,000.00              ││
│  │   Total Non-Current Assets                    12,000,000.00              ││
│  │ TOTAL ASSETS                                  18,850,000.00              ││
│  └─────────────────────────────────────────────────────────────────────────┘│
│                                                                             │
│  LIABILITIES & EQUITY                                                       │
│  ┌─────────────────────────────────────────────────────────────────────────┐│
│  │ Current Liabilities                                                        │
│  │   Accounts Payable                             1,800,000.00              ││
│  │   Tax Payable                                    500,000.00              ││
│  │   Total Current Liabilities                   2,300,000.00              ││
│  │ Equity                                                             │
│  │   Share Capital                               10,000,000.00             ││
│  │   Retained Earnings                            6,550,000.00             ││
│  │   Total Equity                                16,550,000.00             ││
│  │ TOTAL LIABILITIES & EQUITY                  18,850,000.00              ││
│  └─────────────────────────────────────────────────────────────────────────┘│
│                                                                             │
│  RTL: Column order reversed; amounts stay LTR; labels right-aligned        │
└─────────────────────────────────────────────────────────────────────────────┘
```

### 5.5 Print Preview (Bilingual Document)

```
┌─────────────────────────────────────────────────────────────────────────────┐
│  INVOICE / فاتورة مبيعات                                                    │
│  ─────────────────────────────────────────────────────────────────────────  │
│  LTR Layout:                              RTL Layout:                       │
│  ┌─────────────────────────────────────┐  ┌────────────────────────────────┐ │
│  │ Acme Lebanon SAL                    │  │                    Acme Lebanon SAL │
│  │ Beirut, Lebanon                     │  │                    بيروت، لبنان     │
│  │ VAT: LB123456789                    │  │                    الرقم الضريبي    │
│  │                                     │  │                                     │
│  │ Invoice No: INV-2026-00123          │  │                    رقم الفاتورة    │
│  │ Date: 2026-12-06                    │  │                    التاريخ         │
│  │ Due: 2027-01-05                     │  │                    استحقاق         │
│  ├─────────────────────────────────────┤  ├────────────────────────────────┤ │
│  │ Bill To:                            │  │                    الفوترة لـ:     │
│  │ Customer Name                       │  │                    اسم العميل       │
│  │ Address                             │  │                    العنوان         │
│  ├─────────────────────────────────────┤  ├────────────────────────────────┤ │
│  │ Description      | Qty | Price | Amt │  │ Amt | Price | Qty | Description  │
│  │ Consulting       | 10  | 500   |5000 │  │5000 | 500   | 10  | استشارات    │
│  │ Development      | 20  | 300   |6000 │  │6000 | 300   | 20  | تطوير       │
│  ├─────────────────────────────────────┤  ├────────────────────────────────┤ │
│  │ Subtotal:                     11,000 │  │ 11,000 : المجموع الفرعي          │
│  │ VAT (11%):                     1,210 │  │ 1,210 : الضريبة (١١٪)          │
│  │ TOTAL:                        12,210 │  │ 12,210 : الإجمالي                │
│  └─────────────────────────────────────┘  └────────────────────────────────┘ │
└─────────────────────────────────────────────────────────────────────────────┘
```

---

## 6. Document & Template Localization

### 6.1 Template Structure

```typescript
interface DocumentTemplate {
  id: UUID;
  name: string;
  nameAr?: string;
  type: 'INVOICE' | 'CREDIT_NOTE' | 'PAYMENT' | 'STATEMENT' | 'REPORT' | 'PAYSLIP';
  locale: LocaleCode;              // Primary locale
  translations: TemplateTranslation[]; // Per-locale overrides
  layout: TemplateLayout;          // React/HTML template
  variables: TemplateVariable[];   // Data bindings
  pageSettings: PageSettings;      // Margins, size, orientation
}

interface TemplateTranslation {
  locale: LocaleCode;
  staticText: Record<string, string>; // Key → translated string
  direction: 'ltr' | 'rtl';
  fontFamily: string;
  numberFormat: NumberFormatOptions;
}
```

### 6.2 Rendering Pipeline (RTL-Aware)

```
Template (React/HTML) + Data (JSON) + Locale (ar-LB)
         │
         ▼
┌──────────────────────────────────────────┐
│ 1. Resolve locale-specific template      │
│    - Static text translations            │
│    - Direction (dir="rtl")               │
│    - Font family                         │
│    - Number/date formatters              │
└────────────────┬─────────────────────────┘
                 │
                 ▼
┌──────────────────────────────────────────┐
│ 2. Render with logical CSS properties    │
│    - Flexbox/Grid (auto RTL)             │
│    - margin-inline-start/end             │
│    - text-align: start/end               │
│    - bdi for mixed content               │
└────────────────┬─────────────────────────┘
                 │
                 ▼
┌──────────────────────────────────────────┐
│ 3. PDF Generation (Puppeteer/Playwright) │
│    - Arabic font loaded                  │
│    - printBackground: true               │
│    - @page { margin: ...; size: A4 }     │
└────────────────┬─────────────────────────┘
                 │
                 ▼
           PDF Output
```

---

## 7. Accessibility (a11y) + RTL

| Requirement | RTL Consideration |
|-------------|-------------------|
| **Keyboard navigation** | Tab order follows visual order (right-to-left in RTL) |
| **Focus indicators** | Visible on all interactive elements; logical properties |
| **Screen readers** | `lang="ar"` on Arabic pages; `dir="rtl"` announced |
| **ARIA labels** | Translated; `aria-label` in current locale |
| **Live regions** | Announcements in current locale; RTL-aware positioning |
| **Skip links** | "Skip to main content" → "تخطي للمحتوى الرئيسي" (start of page) |
| **Color contrast** | Tested in both themes; Arabic text rendering verified |

---

## 8. Testing Strategy

### 8.1 Automated Tests (CI)

| Test | Tool | Scope |
|------|------|-------|
| **Translation completeness** | Custom script | All keys exist in all locales |
| **ICU syntax validation** | `intl-messageformat` parser | No syntax errors |
| **RTL layout regression** | Playwright + pixel diff | Key pages in LTR + RTL |
| **Number/date formatting** | Vitest | `Intl` output matches spec |
| **Font loading** | Lighthouse CI | No CLS from font swap |
| **Bidi isolation** | Custom | Mixed content renders correctly |

### 8.2 Manual QA Checklist (Per Release)

- [ ] All module workspaces in Arabic (RTL)
- [ ] All forms: labels, errors, placeholders translated
- [ ] Tables: column order, number alignment, sorting
- [ ] Modals/dialogs: button order, focus trap
- [ ] Navigation: sidebar, breadcrumbs, pagination
- [ ] Reports: drill-down, export (PDF/Excel) in Arabic
- [ ] Print templates: invoices, statements, payslips
- [ ] Mixed content: account codes in LTR, names in RTL
- [ ] Date pickers: Hijri/Gregorian toggle (future)
- [ ] Number inputs: Arabic-Indic ↔ Western digit entry

---

## 9. Implementation Stack (Proposed)

| Layer | Technology | RTL Support |
|-------|------------|-------------|
| **i18n Framework** | `next-intl` (App Router native) | Built-in RTL, locale routing |
| **Translation Format** | JSON + ICU MessageFormat | Standard |
| **Validation** | `intl-messageformat` + custom CI | Syntax + completeness |
| **Date/Number** | `Intl` API (native) | Full locale support |
| **Fonts** | `@fontsource/ibm-plex-sans-arabic` + `ibm-plex-sans` | Variable, self-hosted |
| **CSS** | Tailwind CSS (logical properties) | `rtl` variant, logical utilities |
| **Components** | shadcn/ui (Radix) + custom RTL variants | Radix is RTL-aware |
| **PDF** | Puppeteer (Chromium) | Full RTL rendering |
| **Testing** | Playwright (chromium, firefox, webkit) | Visual regression LTR/RTL |

---

## 10. Open Decisions

| # | Decision | Options | Recommendation | Status |
|---|----------|---------|----------------|--------|
| 1 | Hijri calendar support | Umm al-Qura / Tabular / Library | `hijri-date` library; optional per entity | ❓ Pending |
| 2 | Arabic-Indic vs Western digits | Per-user preference | Default Arabic-Indic; toggle in settings | ❓ Pending |
| 3 | Number input behavior | Type Arabic-Indic → store Western | Input mask + auto-convert | ❓ Pending |
| 4 | Date input format | Gregorian + Hijri picker | Dual calendar component | ❓ Pending |
| 5 | Font fallback strategy | System fonts vs self-hosted | Self-hosted (consistency, offline) | ❓ Pending |
| 6 | Translation management | In-repo JSON vs external (Crowdin/Lokalise) | In-repo for MVP; external later | ❓ Pending |
| 7 | RTL testing browsers | Chrome + Firefox + Safari | All three; Safari for iOS RTL bugs | ❓ Pending |
| 8 | Document language vs UI language | Per-document setting | Document has `locale` field; UI follows user | ❓ Pending |

---

*This specification provides the foundation for bilingual RTL/LTR implementation. All components must be built with logical properties from day one. Visual regression testing in both directions is a release gate.*