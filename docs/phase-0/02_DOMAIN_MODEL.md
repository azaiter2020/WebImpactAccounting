# 02_DOMAIN_MODEL.md — Impact Erp Domain Model and Module Responsibility Map

**Status:** Phase 0 draft  
**Source:** Derived from `01_PRODUCT_REQUIREMENTS.md`, `02_SOLUTION_ARCHITECTURE.md`, `03_ACCOUNTING_AND_FINANCIAL_DESIGN.md`  
**Date:** 2026-12-06

---

## 1. Domain Boundaries (Bounded Contexts)

Per `02_SOLUTION_ARCHITECTURE.md §2.4`, the following domain boundaries are established. Each is a candidate for a module within the modular monolith.

```
┌─────────────────────────────────────────────────────────────────────────────┐
│                           IMPACT ERP MODULAR MONOLITH                       │
├─────────────────────────────────────────────────────────────────────────────┤
│                                                                             │
│  ┌──────────────┐  ┌──────────────┐  ┌──────────────┐  ┌──────────────┐   │
│  │   PLATFORM   │  │ ORGANIZATION │  │  IDENTITY &  │  │  MASTER DATA │   │
│  │              │  │              │  │    ACCESS    │  │              │   │
│  │ • Tenants    │  │ • Legal      │  │ • Users      │  │ • Customers  │   │
│  │ • Plans      │  │   Entities   │  │ • Memberships│  │ • Suppliers  │   │
│  │ • Entitle-   │  │ • Branches   │  │ • Roles      │  │ • Items      │   │
│  │   ments      │  │ • Departments│  │ • Permissions│  │ • Employees  │   │
│  │ • Operators  │  │ • Fiscal Cal │  │ • Scopes     │  │ • Tax Codes  │   │
│  └──────────────┘  │ • Settings   │  └──────────────┘  │ • Currencies │   │
│                    └──────────────┘                    │ • Dimensions │   │
│                                                       └──────────────┘   │
│                                                                             │
│  ┌──────────────┐  ┌──────────────┐  ┌──────────────┐  ┌──────────────┐   │
│  │  ACCOUNTING  │  │     AR/AP    │  │  TREASURY    │  │ SALES/PROCURE│   │
│  │              │  │              │  │              │  │   MENT       │   │
│  │ • COA        │  │ • Customer   │  │ • Cashboxes  │  │ • Quotations │   │
│  │ • Journals   │  │   Subledger  │  │ • Bank Accts │  │ • Orders     │   │
│  │ • Periods    │  │ • Supplier   │  │ • Payments   │  │ • Delivery   │   │
│  │ • Ledgers    │  │   Subledger  │  │ • Instruments│  │ • Invoicing  │   │
│  │ • Reconcil.  │  │ • Invoices   │  │ • Reconcil.  │  │ • Purchasing │   │
│  │ • Statements │  │ • Payments   │  │ • Position   │  │ • Matching   │   │
│  └──────┬───────┘  └──────┬───────┘  └──────┬───────┘  └──────┬───────┘   │
│         │                 │                 │                 │           │
│         ▼                 ▼                 ▼                 ▼           │
│  ┌──────────────────────────────────────────────────────────────────────┐  │
│  │                    POSTING SERVICE (Accounting Integration)          │  │
│  │  Event validation → Config loading → Account resolution →            │  │
│  │  Journal creation → Transactional posting → Outbox → Reference      │  │
│  └──────────────────────────────────────────────────────────────────────┘  │
│                                                                             │
│  ┌──────────────┐  ┌──────────────┐  ┌──────────────┐  ┌──────────────┐   │
│  │  INVENTORY   │  │    ASSETS    │  │   PAYROLL    │  │ TAX & LOCAL  │   │
│  │              │  │              │  │              │  │  IZATION     │   │
│  │ • Items      │  │ • Register   │  │ • Employees  │  │ • Country    │   │
│  │ • Warehouses │  │ • Classes    │  │ • Contracts  │  │   Packs      │   │
│  │ • Stock      │  │ • Depreciation│  │ • Components │  │ • Tax Codes  │   │
│  │   Ledger     │  │ • Impairment │  │ • Pay Runs   │  │ • Rates      │   │
│  │ • Valuation  │  │ • Disposal   │  │ • Liabilities│  │ • Rules      │   │
│  │ • COGS       │  │ • Roll-fwd   │  │ • Journals   │  │ • Filing     │   │
│  └──────────────┘  └──────────────┘  └──────────────┘  └──────────────┘   │
│                                                                             │
│  ┌──────────────┐  ┌──────────────┐  ┌──────────────┐  ┌──────────────┐   │
│  │  PROJECTS &  │  │  BUDGETING   │  │  REPORTING   │  │  WORKFLOW &  │   │
│  │  COSTING     │  │              │  │              │  │  NOTIFICATIONS│   │
│  │              │  │ • Budgets    │  │ • Fin. Stmts │  │              │   │
│  │ • Projects   │  │ • Versions   │  │ • Aging      │  │ • Approvals  │   │
│  │ • Contracts  │  │ • Approval   │  │ • Valuation  │  │ • State Mach.│   │
│  │ • Tasks      │  │ • vs Actual  │  │ • Dashboards │  │ • Delegation │   │
│  │ • Dimensions │  │ • Forecasts  │  │ • Consolid.  │  │ • Events     │   │
│  │ • WIP/Profit │  └──────────────┘  └──────────────┘  │ • Delivery   │   │
│  └──────────────┘                                       └──────────────┘   │
│                                                                             │
│  ┌──────────────┐  ┌──────────────┐  ┌──────────────┐                      │
│  │  DOCUMENTS   │  │   AUDIT &    │  │ INTEGRATION  │                      │
│  │              │  │ OBSERVABILITY│  │              │                      │
│  │ • Attachments│  │              │  │ • External   │                      │
│  │ • Templates  │  │ • Immutable  │  │   APIs       │                      │
│  │ • Generated  │  │   Audit Log  │  │ • Imports    │                      │
│  │   Output     │  │ • Metrics    │  │ • Exports    │                      │
│  │ • Versioning │  │ • Traces     │  │ • Webhooks   │                      │
│  └──────────────┘  │ • Health     │  │ • Job Queue  │                      │
│                    └──────────────┘  └──────────────┘                      │
│                                                                             │
└─────────────────────────────────────────────────────────────────────────────┘
```

---

## 2. Core Aggregates and Entities

### 2.1 Platform Domain

| Aggregate | Key Entities | Invariants |
|-----------|-------------|------------|
| **Tenant** | Tenant, Plan, Entitlement, Subscription | Tenant is the root commercial boundary; all child entities scoped to tenant |
| **PlatformOperator** | Operator, Role, Permission | Separated from tenant data access |

### 2.2 Organization Domain

| Aggregate | Key Entities | Invariants |
|-----------|-------------|------------|
| **LegalEntity** | LegalEntity, FiscalCalendar, Period, BaseCurrency, Settings | Accounting boundary; owns COA, journals, periods |
| **Branch** | Branch, Location, LegalEntity (parent) | Operational dimension only; not a legal boundary |
| **Department** | Department, LegalEntity (parent), ParentDepartment | Hierarchical; analytical dimension |
| **CostCenter** | CostCenter, LegalEntity (parent) | Analytical dimension for cost allocation |
| **ProfitCenter** | ProfitCenter, LegalEntity (parent) | Analytical dimension for revenue allocation |
| **Project** | Project, Contract, Tasks, Budgets, LegalEntity (parent) | Cost/revenue accumulation boundary |

### 2.3 Identity & Access Domain

| Aggregate | Key Entities | Invariants |
|-----------|-------------|------------|
| **User** | User, Profile, MFA, Sessions | Global identity; memberships grant tenant access |
| **Membership** | User, Tenant, Roles, Scopes | Scoped access; denies by default |
| **Role** | Role, Permissions | Bundles of permissions; not hard-coded user types |
| **Permission** | Action, Scope (tenant/entity/branch/module/record) | Fine-grained; server-side enforcement |

### 2.4 Master Data Domain

| Aggregate | Key Entities | Invariants |
|-----------|-------------|------------|
| **Customer** | Customer, CustomerGroup, Terms, CreditLimit, Contacts | Scoped to legal entity |
| **Supplier** | Supplier, SupplierGroup, Terms, TaxInfo, Contacts | Scoped to legal entity |
| **Item** | Item, Category, UOM, Barcode, ValuationMethod | Scoped to legal entity |
| **Employee** | Employee, Contract, PayComponents, Leave, PersonalData | Sensitive fields require special permissions |
| **TaxCode** | TaxCode, Rate, EffectiveDates, Recoverability, Jurisdiction | Effective-dated; country-scoped |
| **Currency** | Currency, Code, Precision, Symbol | ISO 4217; precision for rounding |
| **Dimension** | Dimension (CostCenter, ProfitCenter, Department, Project) | Analytical; combinable |

### 2.5 Accounting Domain (Core)

| Aggregate | Key Entities | Invariants |
|-----------|-------------|------------|
| **ChartOfAccounts** | Account, AccountGroup, AccountType, Hierarchy | Configurable per legal entity; template-inheritable |
| **Account** | Code, Name (EN/AR), Type, NormalBalance, ControlFlag, ActiveDates, ReconciliationReq, Mappings | Never delete if posted activity exists |
| **JournalEntry** | Header + Lines; States: Draft→Submitted→Approved→Posted; Rejected/Cancelled; Reversed | **Immutable once posted**; balanced in functional currency |
| **JournalLine** | Account, Debit/Credit (txn + functional curr), FX Rate, Dimensions, TaxClassification | Non-negative amounts; exactly one side populated |
| **Period** | FiscalYear, PeriodNumber, State (Future/Open/SoftClose/Closed/Locked) | Posting only in Open/SoftClose; reopen requires privilege |
| **Ledger** | AccountBalances (period, currency, dimension slices) | Derived from posted journals; reconciled to subledgers |
| **PostingRule** | EventType, MappingVersion, Conditions, AccountResolution, EffectiveDates | Versioned; historical postings preserve applied version |

### 2.6 AR/AP Domain

| Aggregate | Key Entities | Invariants |
|-----------|-------------|------------|
| **CustomerInvoice** | Header, Lines, Tax, State, PostingStatus | Reconciles to AR control account |
| **SupplierInvoice** | Header, Lines, Tax, MatchStatus, ApprovalState | Reconciles to AP control account; duplicate detection |
| **Receipt** | Customer, AllocationLines, UnappliedCash, BankRef | Allocation must balance |
| **Payment** | Supplier, AllocationLines, Instrument, BankRef | Batch support; partial payments |

### 2.7 Treasury Domain

| Aggregate | Key Entities | Invariants |
|-----------|-------------|------------|
| **Cashbox** | LegalEntity, Currency, Custodian, Balance | Physical cash; reconciliation required |
| **BankAccount** | LegalEntity, Currency, GL Account, StatementImportConfig | Reconciliation to bank statements |
| **PaymentInstrument** | Type (Cheque/Transfer/Card/Other), Number, Status, Dates | Configurable types; local instruments supported |
| **BankStatement** | BankAccount, Lines, ImportDate, ReconciliationStatus | Import → match → reconcile workflow |

### 2.8 Sales/Procurement Domain

| Aggregate | Key Entities | Invariants |
|-----------|-------------|------------|
| **Quotation** | Customer/Supplier, Lines, Pricing, Validity, State | Converts to Order |
| **SalesOrder** | Customer, Lines, DeliveryPlan, State, Approval | Fulfillment → Invoice |
| **PurchaseOrder** | Supplier, Lines, ReceiptPlan, State, Approval | Receipt → Invoice Match |
| **Delivery/Receipt** | OrderRef, Lines, Quantities, Warehouse, State | Updates inventory; triggers accrual |

### 2.9 Inventory Domain

| Aggregate | Key Entities | Invariants |
|-----------|-------------|------------|
| **Warehouse** | LegalEntity, Location, Type, NegativeStockPolicy | Scoped to legal entity |
| **StockLedger** | Item, Warehouse, Lot/Serial, Quantity, Value, Layer (FIFO/WA/Lot) | Valuation method per accounting policy |
| **StockMovement** | Type (Receipt/Issue/Transfer/Adjust/Count), Ref, Lines, Posting | Every movement valued; COGS posted via posting service |
| **InventoryValuation** | Method (Standard/FIFO/WeightedAvg/Lot), Policy, Revaluation | Policy-driven; integrates to GL |

### 2.10 Fixed Assets Domain

| Aggregate | Key Entities | Invariants |
|-----------|-------------|------------|
| **Asset** | Register, Class, Location, Custodian, AcquisitionCost, UsefulLife, DepreciationPolicy | Capitalization threshold; impairment testing |
| **DepreciationBook** | Asset, Policy, Method, Rate, Schedule, AccumulatedDepreciation | Multiple books (tax, reporting, group) |
| **AssetTransaction** | Acquisition, Capitalization, Depreciation, Impairment, Transfer, Disposal | Each creates journal via posting service |

### 2.11 Payroll Domain

| Aggregate | Key Entities | Invariants |
|-----------|-------------|------------|
| **Employee** | PersonalData (protected), Contract, PayComponents, LeaveBalance | Field-level permissions for sensitive data |
| **PayrollRun** | Period, Employees, Inputs, Calculations, Approvals, Journals, Payments | Country-pack calculations; evidence retention |
| **PayrollComponent** | Type (Earning/Deduction/Benefit), TaxTreatment, NSSF, CalculationRule | Effective-dated; localization pack |

### 2.12 Tax & Localization Domain

| Aggregate | Key Entities | Invariants |
|-----------|-------------|------------|
| **CountryPack** | Jurisdiction, Version, EffectiveDate, TaxTypes, Rules, Forms, FilingCalendar | Versioned; never overwrite historical logic |
| **TaxRule** | Trigger, Condition, Calculation, RateRef, Recoverability, ReportingBox | Deterministic; testable |
| **TaxFiling** | Period, Jurisdiction, Data, ExportFormat, Status | Supporting schedules; audit trail |

### 2.13 Projects & Costing Domain

| Aggregate | Key Entities | Invariants |
|-----------|-------------|------------|
| **Project** | Contract, Tasks, Budgets, Dimensions, RevenueRecognitionMethod | WIP calculation; profitability reporting |
| **CostBudget** | Project, Dimension, Period, Amounts, Versions, Approval | Commitment tracking |
| **TimeExpenseEntry** | Project, Task, Employee, Date, Hours, Amount, State | Captures costs for WIP |

### 2.14 Budgeting Domain

| Aggregate | Key Entities | Invariants |
|-----------|-------------|------------|
| **Budget** | LegalEntity, FiscalYear, Version, Accounts, Dimensions, Amounts, State | Annual + periodic; revisions approved |
| **BudgetLine** | Account, Dimension(s), Period, Amount, Currency | Commitment vs actual reporting |

### 2.15 Reporting Domain

| Aggregate | Key Entities | Invariants |
|-----------|-------------|------------|
| **FinancialStatement** | Layout, Mapping, Framework, LegalEntity, Period, Currency, Parameters | Traceable to ledger; drill-down to journal lines |
| **ReportDefinition** | Query, Parameters, Layout, Permissions, ExportFormats | Versioned; reproducible |
| **Consolidation** | GroupStructure, Ownership, Mapping, Eliminations, NCI, CurrencyTranslation | Reporting layer only; never mutates entity ledgers |

### 2.16 Workflow & Notifications Domain

| Aggregate | Key Entities | Invariants |
|-----------|-------------|------------|
| **ApprovalWorkflow** | Steps, Roles, Conditions, Delegation, Escalation, SeparationOfDuties | Configurable; auditable |
| **WorkflowInstance** | WorkflowRef, SubjectRef, CurrentStep, History, State | State machine; traceable |
| **Notification** | Recipient, Channel, Template, Data, DeliveryStatus, Retry | Multi-channel; idempotent |

### 2.17 Documents Domain

| Aggregate | Key Entities | Invariants |
|-----------|-------------|------------|
| **Attachment** | OwnerRef, FileRef, Metadata, Version, AccessControl | Linked to source transaction |
| **Template** | Type, Layout, Language, Version, Variables, Preview | Versioned; bilingual |
| **GeneratedDocument** | TemplateRef, Data, Output, Format, Status, Recipients | Print/PDF/email; audit trail |

### 2.18 Audit & Observability Domain

| Aggregate | Key Entities | Invariants |
|-----------|-------------|------------|
| **AuditEvent** | Actor, Action, Subject, Before/After, Timestamp, CorrelationId, Tenant, Entity | Immutable; append-only; retention policy |
| **Metric/Trace/Log** | Structured; correlated; sampled | Operational telemetry |

### 2.19 Integration Domain

| Aggregate | Key Entities | Invariants |
|-----------|-------------|------------|
| **IntegrationEndpoint** | Type, Config, Auth, RateLimits, CircuitBreaker | External system contract |
| **ImportJob** | Source, Mapping, Schedule, State, History, Errors | Idempotent; replayable |
| **ExportJob** | Destination, Query, Format, Schedule, State, History | Permission-checked |
| **Webhook** | EventFilter, TargetURL, Secret, RetryPolicy, DeliveryLog | At-least-once; idempotency keys |
| **BackgroundJob** | Type, Payload, IdempotencyKey, Priority, State, Attempts, Result | Durable queue; exactly-once semantics |

---

## 3. Module Responsibility Map (RACI)

| Domain Module | Responsible (Implementation) | Accountable (Architecture) | Consulted (Domain Expert) | Informed (Stakeholders) |
|--------------|------------------------------|----------------------------|---------------------------|-------------------------|
| Platform | Backend Team | Tech Lead | Product Owner | All |
| Organization | Backend Team | Tech Lead | Product Owner | Finance, Operations |
| Identity & Access | Backend Team | Security Lead | Security Reviewer | All |
| Master Data | Backend Team | Tech Lead | Business Analyst | Operations, Sales, Procurement |
| **Accounting (Core)** | **Backend Team** | **Tech Lead + Accounting Lead** | **Qualified Accountant** | **Finance, Auditors** |
| AR/AP | Backend Team | Tech Lead | AR/AP Specialist | Finance, Sales, Procurement |
| Treasury | Backend Team | Tech Lead | Treasury Specialist | Finance |
| Sales/Procurement | Backend Team | Tech Lead | Business Analyst | Sales, Procurement, Warehouse |
| Inventory | Backend Team | Tech Lead | Inventory Specialist | Warehouse, Finance |
| Fixed Assets | Backend Team | Tech Lead | Asset Accountant | Finance |
| Payroll | Backend Team | Tech Lead | **Lebanese Payroll Expert** | HR, Finance |
| Tax & Localization | Backend Team | Tech Lead | **Lebanese Tax Advisor** | Finance, Compliance |
| Projects & Costing | Backend Team | Tech Lead | Project Controller | PM, Finance |
| Budgeting | Backend Team | Tech Lead | FP&A | Finance, Management |
| Reporting | Backend Team | Tech Lead | Accounting Lead, BI | Finance, Management, Auditors |
| Workflow & Notifications | Backend Team | Tech Lead | Process Owners | All |
| Documents | Backend Team | Tech Lead | Business Analyst | All |
| Audit & Observability | Backend Team | Tech Lead | Security, Compliance | Ops, Security |
| Integration | Backend Team | Tech Lead | External Partners | All |

> **Critical:** Accounting, Payroll, and Tax modules require qualified professional consultation and sign-off before production.

---

## 4. Cross-Module Integration Contracts

### 4.1 Posting Service Contract (Accounting Integration)

All operational modules that create financial impact **must** use the Posting Service. Direct writes to journal tables are forbidden.

```
┌─────────────────────────────────────────────────────────────────────────────┐
│                         POSTING SERVICE CONTRACT                            │
├─────────────────────────────────────────────────────────────────────────────┤
│                                                                             │
│  INPUT (Business Event):                                                    │
│  ┌─────────────────────────────────────────────────────────────────────┐   │
│  │ {                                                                   │   │
│  │   eventId: UUID,              // idempotency key                   │   │
│  │   eventType: String,          // e.g. "supplier_invoice_approved" │   │
│  │   legalEntityId: UUID,        // accounting boundary               │   │
│  │   accountingDate: Date,       // posting date                      │   │
│  │   documentRef: {              // source document traceability      │   │
│  │     type: String,             // "supplier_invoice"               │   │
│  │     id: UUID,                 // document aggregate ID             │   │
│  │     number: String            // human-readable number             │   │
│  │   },                                                                     │
│  │   lines: [                    // pre-resolved or resolution hints  │   │
│  │     { accountHint?, dimensionHint?, amount, currency, taxClass? } │   │
│  │   ],                                                                     │
│  │   postedBy: UserId,           // audit                             │   │
│  │   approvalRef?: UUID          // if approval required              │   │
│  │ }                                                                   │   │
│  └─────────────────────────────────────────────────────────────────────┘   │
│                                    │                                        │
│                                    ▼                                        │
│  PROCESSING:                                                                 │
│  1. Validate eventId uniqueness (idempotency)                              │
│  2. Load effective-dated PostingRule for eventType + legalEntity           │
│  3. Resolve accounts & dimensions from rule + hints                        │
│  4. Convert amounts to functional currency (FX rate from rate service)     │
│  5. Build balanced JournalEntry (header + lines)                           │
│  6. Validate: balance, account active/postable, period open, approvals     │
│  7. Persist JournalEntry + Lines in single DB transaction                  │
│  8. Write outbox event for downstream consumers                            │
│  9. Return postingReference (journalNumber, journalId)                     │
│                                                                             │
│  OUTPUT:                                                                    │
│  ┌─────────────────────────────────────────────────────────────────────┐   │
│  │ {                                                                   │   │
│  │   success: boolean,                                                 │   │
│  │   postingReference: { journalId, journalNumber, accountingDate },  │   │
│  │   appliedRuleVersion: String,                                       │   │
│  │   fxRatesUsed: [{ currency, rate, rateType, source, effectiveAt }] │   │
│  │ }                                                                   │   │
│  └─────────────────────────────────────────────────────────────────────┘   │
│                                                                             │
└─────────────────────────────────────────────────────────────────────────────┘
```

### 4.2 Subledger Reconciliation Contract

Each subledger module exposes a reconciliation interface:

```
Interface: SubledgerReconciliation
  getControlAccountBalance(legalEntityId, accountCode, asOfDate, currency) → Decimal
  getSubledgerDetailBalance(legalEntityId, criteria, asOfDate, currency) → Decimal
  getUnreconciledItems(legalEntityId, accountCode, asOfDate) → List<UnreconciledItem>
  generateReconciliationReport(legalEntityId, period) → ReconciliationReport
```

Modules implementing: AR, AP, Inventory, Fixed Assets, Payroll, Treasury

---

## 5. Data Model — Key Relationships (ERD Summary)

```
Tenant 1──* LegalEntity *──1 FiscalCalendar 1──* Period
Tenant 1──* User (via Membership)
LegalEntity 1──* Branch
LegalEntity 1──* Department
LegalEntity 1──* CostCenter
LegalEntity 1──* ProfitCenter
LegalEntity 1──* Project
LegalEntity 1──* ChartOfAccounts 1──* Account
LegalEntity 1──* Customer
LegalEntity 1──* Supplier
LegalEntity 1──* Item
LegalEntity 1──* Employee
LegalEntity 1──* Warehouse
LegalEntity 1──* Cashbox
LegalEntity 1──* BankAccount
LegalEntity 1──* JournalEntry *──* JournalLine *──1 Account
JournalLine *──1 Customer/Supplier/Employee/Asset/Project/Dimension (nullable)
Period 1──* JournalEntry (accountingDate within period)
CountryPack 1──* TaxCode
CountryPack 1──* TaxRule
PayrollRun 1──* PayrollLine *──1 Employee
Asset 1──* DepreciationBook
Asset 1──* AssetTransaction
StockLedger *──1 Item, *──1 Warehouse, *──1 Lot/Serial
StockMovement *──1 StockLedger
Budget 1──* BudgetLine *──1 Account, *──1 Dimension
FinancialStatement *──1 Layout, *──1 Mapping, *──1 Framework
ConsolidationGroup 1──* ConsolidationEntity *──1 LegalEntity
```

---

## 6. Module Communication Rules

| Rule | Description |
|------|-------------|
| **No Direct GL Writes** | Operational modules emit events → Posting Service creates journals |
| **Event-Driven Integration** | Use transactional outbox for reliable async; no distributed transactions |
| **Explicit Contracts** | All cross-module calls use typed contracts (OpenAPI/TypeScript interfaces) |
| **Scope Validation** | Every request validated for tenant + legal entity + branch scope |
| **Idempotency** | All mutating operations require idempotency keys |
| **Effective Dating** | Configuration (rates, rules, policies) always effective-dated |
| **Versioning** | Posting rules, report layouts, COA versions stored with transactions |

---

## 7. Open Questions / Decisions Needed

| # | Question | Impact | Status |
|---|----------|--------|--------|
| 1 | Exact Account code format (length, segments, separators) | COA design, import/export | ❓ Pending |
| 2 | Dimension combination rules (mandatory/optional per module) | Posting rule resolution | ❓ Pending |
| 3 | Journal number format and sequencing (per legal entity? per tenant?) | Audit traceability | ❓ Pending |
| 4 | Multi-currency: functional currency per legal entity or per tenant? | FX, consolidation | ❓ Pending |
| 5 | Consolidation: separate consolidation database or same schema? | Architecture, performance | ❓ Pending |
| 6 | Document numbering: global, per legal entity, per branch? | Statutory compliance | ❓ Pending |
| 7 | Negative inventory: allowed by default or explicit opt-in? | Inventory valuation, COGS | ✅ Decided 2026-12-12: refused; an issue beyond what is on hand is rejected (T-040) |
| 8 | Payroll: integrated in core or separate bounded context? | Data isolation, localization | ❓ Pending |

---

*This domain model is a Phase 0 design artifact. It will be refined during Phase 1 implementation based on detailed requirements and technical spikes.*