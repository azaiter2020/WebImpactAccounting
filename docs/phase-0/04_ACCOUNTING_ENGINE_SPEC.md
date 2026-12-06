# 04_ACCOUNTING_ENGINE_SPEC.md — Impact Erp Accounting Engine Specification

**Status:** Phase 0 approved baseline  
**Source:** `Docs/Impact_Erp_Phase_0_Blueprint/03_ACCOUNTING_AND_FINANCIAL_DESIGN.md` + Domain Model  
**Date:** 2026-12-06

---

## 1. Accounting Model Overview

The accounting engine is the **authoritative financial ledger** within each legal entity. It implements double-entry bookkeeping with support for multiple reporting frameworks through controlled configuration and reporting mappings.

### 1.1 Core Distinctions (Mandatory Separation)

| Layer | Description | Mutability |
|-------|-------------|------------|
| **Operational Document State** | Draft invoices, purchase orders, payroll runs | Mutable until approved |
| **Subledger State** | AR customer balances, AP supplier balances, inventory valuation, asset register | Derived from posted documents; reconciled to GL |
| **Posted General Ledger State** | Journal entries, account balances, trial balance | **Immutable once posted** |
| **Management Reporting Views** | P&L, balance sheet, cash flow, KPI dashboards | Derived from GL; reproducible |
| **Statutory/Tax Reporting Views** | VAT returns, tax filings, statutory formats | Derived from GL + tax rules; versioned |

> **Invariant:** A draft invoice is NOT a posted journal. A posted journal is NOT editable source data.

---

## 2. Chart of Accounts (COA)

### 2.1 Account Structure

```typescript
interface Account {
  id: UUID;
  legalEntityId: UUID;
  code: string;                    // e.g., "1000", "1000.01", "4000-10"
  nameEn: string;                  // English name
  nameAr: string;                  // Arabic name
  accountType: AccountType;        // ASSET, LIABILITY, EQUITY, REVENUE, EXPENSE
  normalBalance: NormalBalance;    // DEBIT | CREDIT
  isControlAccount: boolean;       // True = header/summary; False = postable
  isActive: boolean;
  activeFrom: Date;                // Inclusive
  activeTo?: Date;                 // Exclusive; null = open-ended
  blockedForPosting: boolean;      // Soft block (e.g., during reconciliation)
  reconciliationRequired: boolean; // Must reconcile to subledger
  currencyRestriction?: CurrencyCode; // Null = any currency allowed
  cashFlowClassification: CashFlowClass; // OPERATING, INVESTING, FINANCING
  intercompanyDesignation: boolean; // For elimination
  dimensionRequirements: DimensionRequirement[]; // Mandatory dimensions
  taxReportingMappings: TaxMapping[]; // Country-pack specific
  openingBalance?: Money;          // Migration/opening balance
  migrationMetadata?: MigrationInfo;
  parentId?: UUID;                 // Hierarchy
  sortOrder: number;               // Display ordering
  createdAt: DateTime;
  updatedAt: DateTime;
  createdBy: UserId;
  updatedBy: UserId;
}
```

### 2.2 Account Types & Normal Balances

| Account Type | Normal Balance | Financial Statement | Examples |
|--------------|----------------|---------------------|----------|
| **ASSET** | DEBIT | Balance Sheet | Cash, AR, Inventory, Fixed Assets |
| **LIABILITY** | CREDIT | Balance Sheet | AP, Loans, Accrued Expenses, Tax Payable |
| **EQUITY** | CREDIT | Balance Sheet | Share Capital, Retained Earnings, Reserves |
| **REVENUE** | CREDIT | P&L | Sales, Service Revenue, Interest Income |
| **EXPENSE** | DEBIT | P&L | COGS, Salaries, Rent, Depreciation |

### 2.3 COA Rules

1. **Hierarchy:** Parent-child via `parentId`; unlimited depth
2. **Control Accounts:** `isControlAccount = true` → cannot be posted to directly (except via posting service)
3. **Posting Restriction:** Only accounts with `isControlAccount = false` AND `isActive = true` AND `blockedForPosting = false` AND `accountingDate BETWEEN activeFrom AND activeTo` can receive postings
4. **Currency:** If `currencyRestriction` set, only that currency allowed on journal lines
5. **Reconciliation:** If `reconciliationRequired = true`, subledger reconciliation is mandatory at period close
6. **Deactivation:** Never delete account with posted activity. Set `isActive = false`, `blockedForPosting = true`, `activeTo = yesterday`
7. **Templates:** COA templates (Lebanese, IFRS, Generic) importable per legal entity
8. **Versioning:** COA changes are versioned; historical postings reference account version

---

## 3. Journal Entry Lifecycle

### 3.1 States

```
┌─────────┐     ┌──────────┐     ┌─────────┐     ┌────────┐
│  DRAFT  │────▶│ SUBMITTED│────▶│ APPROVED│────▶│ POSTED │
└─────────┘     └──────────┘     └─────────┘     └────┬───┘
       │           │             │                    │
       │           │             │                    │
       ▼           ▼             ▼                    ▼
  ┌────────┐  ┌─────────┐  ┌──────────┐         ┌──────────┐
  │CANCELLED│  │ REJECTED │  │ REJECTED │         │ REVERSED │
  └────────┘  └─────────┘  └──────────┘         └──────────┘
                                                       │
                                                       ▼
                                               ┌─────────────┐
                                               │REVERSAL POST│
                                               │  (new journal)
                                               └─────────────┘
```

### 3.2 Journal Header

```typescript
interface JournalHeader {
  id: UUID;
  tenantId: UUID;
  legalEntityId: UUID;
  journalNumber: string;           // Generated per legal entity sequence
  source: JournalSource;           // MANUAL, AR_INVOICE, AP_INVOICE, PAYROLL, DEPRECIATION, FX_REVAL, OPENING, ADJUSTMENT, REVERSAL, MIGRATION
  documentReference?: DocumentRef; // { type, id, number }
  accountingDate: Date;            // GL date (period determination)
  documentDate: Date;              // Business document date
  periodId: UUID;                  // Resolved from accountingDate
  transactionCurrency: CurrencyCode;
  exchangeRate: ExchangeRateRef;   // { rate, rateType, source, effectiveAt }
  functionalCurrency: CurrencyCode; // Legal entity base currency
  description: string;
  descriptionAr?: string;
  attachmentIds: UUID[];
  status: JournalStatus;
  postingRuleVersion: string;      // Version of posting config applied
  idempotencyKey: string;          // For retry safety
  createdBy: UserId;
  createdAt: DateTime;
  submittedBy?: UserId;
  submittedAt?: DateTime;
  approvedBy?: UserId;
  approvedAt?: DateTime;
  postedBy?: UserId;
  postedAt?: DateTime;
  reversedBy?: UserId;
  reversedAt?: DateTime;
  reversalJournalId?: UUID;        // Link to reversal journal
  reversalReason?: string;
}
```

### 3.3 Journal Lines

```typescript
interface JournalLine {
  id: UUID;
  journalId: UUID;
  lineNumber: number;              // 1-based ordering
  accountId: UUID;
  // Amounts in TRANSACTION currency
  debitTxn?: Decimal;              // Null or positive
  creditTxn?: Decimal;             // Null or positive
  // Amounts in FUNCTIONAL (base) currency — ALWAYS populated
  debitFunc: Decimal;              // Null or positive
  creditFunc: Decimal;             // Null or positive
  currency: CurrencyCode;
  exchangeRate: Decimal;           // Rate used for this line
  // Subledger references (nullable, mutually exclusive per line typically)
  customerId?: UUID;
  supplierId?: UUID;
  employeeId?: UUID;
  assetId?: UUID;
  projectId?: UUID;
  // Dimensions
  costCenterId?: UUID;
  departmentId?: UUID;
  profitCenterId?: UUID;
  branchId?: UUID;
  // Tax
  taxCodeId?: UUID;
  taxAmountFunc?: Decimal;
  taxClassification?: TaxClassification;
  // Description
  description: string;
  descriptionAr?: string;
  sourceLineReference?: string;    // Link to source document line
}
```

### 3.4 Journal Invariants (MUST HOLD AT POSTING)

| # | Invariant | Violation Action |
|---|-----------|------------------|
| **J1** | `Σ(debitFunc) = Σ(creditFunc)` at configured precision | **REJECT** — unbalanced journal |
| **J2** | Each line: exactly one of `debitFunc` or `creditFunc` > 0 (conventional) | **REJECT** — double-sided or zero line |
| **J3** | All `accountId` exist, `isActive = true`, `blockedForPosting = false`, `accountingDate ∈ [activeFrom, activeTo]` | **REJECT** — invalid account |
| **J4** | `periodId` state = `OPEN` or `SOFT_CLOSE` | **REJECT** — period closed/locked |
| **J5** | All dimension references valid for `legalEntityId` | **REJECT** — invalid dimension |
| **J6** | If `reconciliationRequired` on account, subledger reference present | **REJECT** — missing reconciliation data |
| **J7** | `idempotencyKey` unique per `legalEntityId` (prevents duplicate posting) | **REJECT** — duplicate |
| **J8** | Required approvals complete per `ApprovalWorkflow` | **REJECT** — incomplete approval |
| **J9** | `exchangeRate` > 0 and sourced from approved rate table | **REJECT** — invalid rate |
| **J10** | Line amounts non-negative; precision ≤ configured decimal places | **REJECT** — over-precision/negative |

### 3.5 Posting Precision & Rounding

```typescript
interface PrecisionPolicy {
  functionalCurrencyPrecision: number;  // e.g., 4 decimal places (0.0001)
  transactionCurrencyPrecision: number; // Per currency (ISO 4217 minor units + buffer)
  roundingMode: RoundingMode;           // HALF_UP, HALF_EVEN, HALF_DOWN, UP, DOWN
  balancingTolerance: Decimal;          // Max allowed imbalance (e.g., 0.0001)
  fxRoundingMode: RoundingMode;         // For currency conversion
}
```

**Default:** `numeric(19,4)` in PostgreSQL → 4 decimal places functional currency. Transaction currency per ISO 4217 + 2 buffer digits.

---

## 4. Posting Service Specification

### 4.1 Contract (from Domain Model)

```typescript
interface PostingService {
  post(event: PostingEvent): Promise<PostingResult>;
}

interface PostingEvent {
  eventId: UUID;                    // Idempotency key (source document ID + action)
  eventType: PostingEventType;      // e.g., "supplier_invoice_approved"
  legalEntityId: UUID;
  accountingDate: Date;
  documentRef: DocumentRef;
  lines: PostingLineInput[];
  postedBy: UserId;
  approvalRef?: UUID;
}

interface PostingLineInput {
  accountHint?: AccountHint;        // Account code, type, or resolution rule
  dimensionHints?: DimensionHint[];
  amount: Decimal;                  // In transaction currency
  currency: CurrencyCode;
  taxClassification?: TaxClassification;
  description: string;
  descriptionAr?: string;
}

interface PostingResult {
  success: boolean;
  postingReference?: {
    journalId: UUID;
    journalNumber: string;
    accountingDate: Date;
  };
  appliedRuleVersion: string;
  fxRatesUsed: FxRateRef[];
  errors?: PostingError[];
}
```

### 4.2 Posting Rules (Configuration-Driven)

```typescript
interface PostingRule {
  id: UUID;
  legalEntityId: UUID;              // Or tenant-level template
  eventType: PostingEventType;
  version: string;                  // Semantic version
  effectiveFrom: Date;
  effectiveTo?: Date;
  conditions: PostingCondition[];   // When this rule applies
  accountResolution: AccountResolutionRule[];
  dimensionResolution: DimensionResolutionRule[];
  taxResolution: TaxResolutionRule[];
  fxRateSelection: FxRateSelectionRule;
  isActive: boolean;
}
```

**Example: Supplier Invoice Approved**

| Condition | Account Resolution | Dimension Resolution |
|-----------|-------------------|---------------------|
| `eventType = 'supplier_invoice_approved'` AND `invoice.currency = entity.baseCurrency` | DR: Inventory/Expense (from PO line) CR: AP Control (supplier) | CostCenter from PO line; Department from requester |
| `eventType = 'supplier_invoice_approved'` AND `invoice.currency ≠ entity.baseCurrency` | DR: Inventory/Expense (converted) CR: AP Control (supplier, txn curr) + FX Gain/Loss | Same + FX rate reference |

### 4.3 Posting Algorithm

```
POSTING SERVICE EXECUTION FLOW
═══════════════════════════════

1. IDEMPOTENCY CHECK
   └─ SELECT * FROM journal_header WHERE idempotency_key = $1 AND legal_entity_id = $2
   └─ IF EXISTS → RETURN existing postingReference (success: true)

2. VALIDATE EVENT
   └─ Event type known? Legal entity exists? Accounting date valid? User authorized?

3. LOAD POSTING RULE
   └─ SELECT * FROM posting_rule
       WHERE legal_entity_id = $legalEntityId
         AND event_type = $eventType
         AND $accountingDate BETWEEN effective_from AND COALESCE(effective_to, 'infinity')
         AND is_active = true
       ORDER BY version DESC LIMIT 1
   └─ IF NO RULE → ERROR "No posting rule configured for event type"

4. RESOLVE ACCOUNTS & DIMENSIONS
   └─ For each input line:
       a. Apply accountResolution rules → target accountId
       b. Validate account postable on accountingDate
       c. Apply dimensionResolution rules → dimension IDs
       d. Validate dimensions belong to legalEntity

5. DETERMINE FX RATES
   └─ For each non-functional currency line:
       a. Apply fxRateSelectionRule → rateType (SPOT, CLOSING, AVERAGE, AGREED)
       b. Query rate table: currency, rateType, effectiveAt = accountingDate
       c. IF no rate → ERROR "Missing FX rate for {currency} on {date}"
       d. Convert: amountFunc = round(amountTxn × rate, functionalPrecision)

6. BUILD JOURNAL LINES
   └─ For each resolved line:
       a. Determine debit/credit from account.normalBalance + business logic
       b. Set debitFunc/creditFunc (functional currency)
       c. Set debitTxn/creditTxn (transaction currency)
       c. Attach subledger refs, dimensions, tax, descriptions

7. VALANCE CHECK
   └─ Σ(debitFunc) == Σ(creditFunc) within balancingTolerance?
   └─ IF NOT → ERROR "Journal unbalanced: DR {sum} ≠ CR {sum}"

8. PERSIST (Single DB Transaction)
   └─ INSERT journal_header (status = 'POSTED', posted_at = now(), posted_by = $user)
   └─ INSERT journal_line[] (all lines)
   └─ UPDATE subledger balances (AR, AP, Inventory, Assets, Payroll) — via triggers or service calls
   └─ INSERT outbox_event (type = 'journal_posted', payload = { journalId, ... })

9. RETURN PostingResult
```

### 4.4 Reversal & Correction

```typescript
interface ReversalRequest {
  journalId: UUID;
  reversalDate: Date;           // Accounting date for reversal
  reversalReason: string;
  reversalType: ReversalType;   // FULL | PARTIAL | ADJUSTMENT
  lines?: ReversalLineInput[];  // For partial/adjustment
}

enum ReversalType {
  FULL = 'FULL',           // Exact opposite entries; same accounting date logic
  PARTIAL = 'PARTIAL',     // Subset of lines reversed
  ADJUSTMENT = 'ADJUSTMENT' // Original reversed + new corrected journal
}
```

**Rules:**
- Full reversal: Creates new journal with all lines swapped (DR↔CR), same amounts, `source = REVERSAL`, references original journal
- Posted journal **never modified**; `reversedAt`, `reversedBy`, `reversalJournalId` set on original
- Reversal uses posting rules effective at `reversalDate` (may differ from original)
- Reversal requires same or higher approval level as original

---

## 5. Currency & Exchange Rate Model

### 5.1 Currency Configuration per Legal Entity

```typescript
interface CurrencyConfig {
  legalEntityId: UUID;
  functionalCurrency: CurrencyCode;     // Base currency (e.g., "LBP", "USD")
  presentationCurrencies: CurrencyCode[]; // For reporting
  permittedTransactionCurrencies: CurrencyCode[]; // Allowed in documents
  rateTypes: RateTypeConfig[];
  roundingPolicy: RoundingPolicy;
}
```

### 5.2 Rate Types

| Rate Type | Code | Use Case | Source |
|-----------|------|----------|--------|
| **Spot** | SPOT | Daily transactions, invoice posting | Central bank, Bloomberg, configured provider |
| **Closing** | CLOSING | Period-end revaluation, balance sheet | Central bank end-of-day |
| **Average** | AVERAGE | Income statement translation (IFRS) | Monthly/quarterly average |
| **Agreed/Custom** | AGREED | Contractual rates, intercompany | Manual entry, approved agreement |
| **Historical** | HISTORICAL | Opening balances, migration | Fixed at migration date |

### 5.3 Exchange Rate Table

```typescript
interface ExchangeRate {
  id: UUID;
  fromCurrency: CurrencyCode;
  toCurrency: CurrencyCode;           // Typically functional currency
  rateType: RateType;                 // SPOT, CLOSING, AVERAGE, AGREED, HISTORICAL
  rate: Decimal;                      // 1 fromCurrency = X toCurrency
  effectiveAt: DateTime;              // UTC timestamp
  source: RateSource;                 // CENTRAL_BANK, PROVIDER, MANUAL, CALCULATED
  sourceReference?: string;           // URL, file, agreement ID
  isOfficial: boolean;                // For audit
  createdBy: UserId;
  createdAt: DateTime;
  // Unique constraint: (fromCurrency, toCurrency, rateType, effectiveAt)
}
```

### 5.4 FX Gain/Loss Handling

| Scenario | Recognition | Account |
|----------|-------------|---------|
| **Realized** (settlement) | At payment/receipt | Realized FX Gain / Loss (P&L) |
| **Unrealized** (revaluation) | Period-end (per policy) | Unrealized FX Gain / Loss (P&L or OCI per framework) |
| **Translation** (consolidation) | Group reporting | Cumulative Translation Adjustment (Equity) |

**Lebanon Specific:** Multiple rate sources (Sayrafa, market, official) require **effective-dated rate sources** with source attribution. Never assume single rate.

---

## 6. Subledger & Control Account Reconciliation

### 6.1 Control Account Mapping

| Subledger | Control Account Type | Reconciliation Frequency |
|-----------|---------------------|--------------------------|
| **AR** | Accounts Receivable (Asset) | Monthly (period close) |
| **AP** | Accounts Payable (Liability) | Monthly (period close) |
| **Inventory** | Inventory (Asset) — by valuation class | Monthly (period close) |
| **Fixed Assets** | Gross Asset (Asset) + Accum. Depreciation (Contra-Asset) | Monthly (depreciation run) |
| **Payroll** | Payroll Liabilities (Liability) | Per payroll run |
| **Treasury** | Bank Accounts (Asset) | Per bank statement (daily/weekly) |

### 6.2 Reconciliation Interface

```typescript
interface SubledgerReconciliation {
  // Returns control account balance from GL
  getControlAccountBalance(
    legalEntityId: UUID,
    accountCode: string,
    asOfDate: Date,
    currency: CurrencyCode
  ): Promise<Decimal>;

  // Returns subledger detail balance
  getSubledgerDetailBalance(
    legalEntityId: UUID,
    criteria: SubledgerCriteria,
    asOfDate: Date,
    currency: CurrencyCode
  ): Promise<Decimal>;

  // Returns unreconciled items for investigation
  getUnreconciledItems(
    legalEntityId: UUID,
    accountCode: string,
    asOfDate: Date
  ): Promise<UnreconciledItem[]>;

  // Generates formal reconciliation report
  generateReconciliationReport(
    legalEntityId: UUID,
    periodId: UUID
  ): Promise<ReconciliationReport>;
}
```

### 6.3 Manual Posting to Control Accounts

- **Restricted:** Only users with `accounting.control_account.manual_post` permission
- **Flagged:** All manual posts to control accounts tagged `MANUAL_CONTROL_POST` for reconciliation review
- **Reconciliation:** Must be explained/resolved at period close

---

## 7. Period & Year-End Control

### 7.1 Period States

```typescript
enum PeriodState {
  FUTURE = 'FUTURE',       // Not yet open
  OPEN = 'OPEN',           // Normal posting allowed
  SOFT_CLOSE = 'SOFT_CLOSE', // Posting allowed with warning/extra approval
  CLOSED = 'CLOSED',       // No posting; reopening requires privilege
  LOCKED = 'LOCKED'        // Year-end locked; no reopening without audit trail
}
```

### 7.2 Period Close Checklist (Mandatory)

| Step | Description | Validation |
|------|-------------|------------|
| 1 | Subledger reconciliation (AR, AP, Inventory, Assets, Payroll) | All control accounts match subledger |
| 2 | Bank reconciliation (all accounts) | Statement balance = book balance |
| 3 | Inventory valuation & count adjustments | Valuation posted; variances recorded |
| 4 | Depreciation run (all books) | All assets depreciated for period |
| 5 | FX revaluation (per policy) | Unrealized gains/losses posted |
| 6 | Accruals & deferrals | Period-cutoff entries posted |
| 7 | Tax review & provision | Tax liabilities recorded |
| 8 | Trial balance review | Balances reviewed; anomalies resolved |
| 9 | Financial statement preview | Draft statements generated |
| 10 | Approval & close | Finance Director sign-off |

### 7.3 Reopening Rules

| From State | To State | Requires | Audit Trail |
|------------|----------|----------|-------------|
| CLOSED | OPEN | Finance Director + Controller approval | Reason, approvers, timestamp |
| LOCKED | CLOSED | CFO + External Auditor approval | Full justification, evidence |
| SOFT_CLOSE | OPEN | Controller approval | Reason |

> **Never** reopen without documented reason, approvals, and immutable audit record.

### 7.4 Year-End Closing

- Generates **Retained Earnings** closing entries per accounting policy
- Transfers P&L account balances to Retained Earnings
- Creates opening balances for next fiscal year
- Locks prior year periods (`LOCKED` state)

---

## 8. Financial Statements & Reporting

### 8.1 Core Reports (MVP-0)

| Report | Source | Key Requirement |
|--------|--------|-----------------|
| **Trial Balance** | GL Account Balances | Dr = Cr at all levels |
| **General Ledger** | Journal Lines | Filter by account, period, dimension |
| **Account Activity** | Journal Lines | Opening + movements + closing per account |
| **Balance Sheet / Statement of Financial Position** | GL + Mapping | Assets = Liabilities + Equity |
| **Profit & Loss / Statement of Comprehensive Income** | GL + Mapping | Revenue - Expenses = Net Income |
| **Cash Flow Statement** | GL + Cash Flow Classification | Direct or indirect method |
| **Statement of Changes in Equity** | GL + Equity Movements | All equity movements shown |

### 8.2 Report Layout & Mapping

```typescript
interface ReportLayout {
  id: UUID;
  legalEntityId?: UUID;           // Null = tenant template
  framework: FrameworkProfile;    // IFRS, IFRS_SMES, LOCAL_GAAP
  version: string;
  name: string;
  nameAr?: string;
  sections: ReportSection[];
  accountMappings: AccountMapping[]; // Account → line item
  calculationRules: CalculationRule[]; // Derived lines (totals, ratios)
  effectiveFrom: Date;
  effectiveTo?: Date;
}

interface AccountMapping {
  accountId: UUID;
  lineItemCode: string;           // e.g., "BS.ASSETS.CURRENT.CASH"
  sign: +1 | -1;                  // Flip for contra accounts
  displayOrder: number;
}
```

### 8.3 Report Execution Requirements

- **Reproducibility:** Same parameters → identical output
- **Traceability:** Every line → account → journal lines
- **Drill-down:** Click any amount → GL → journal → source document
- **Versioning:** Layout, mapping, framework version recorded with report run
- **Parameters recorded:** Legal entity, period, currency, framework, basis, filters, run timestamp

---

## 9. Framework Profiles (IFRS, IFRS for SMEs, Local GAAP)

### 9.1 Framework Profile Structure

```typescript
interface FrameworkProfile {
  id: string;                     // e.g., "IFRS_2024", "IFRS_SMES_2024", "LBP_GAAP_2024"
  name: string;
  edition: string;                // e.g., "2024", "2023"
  effectiveFrom: Date;
  effectiveTo?: Date;
  policySelections: AccountingPolicySelection[]; // Choices where standard allows alternatives
  presentationMappings: PresentationMapping[];   // Statement layouts
  disclosureChecklist: DisclosureRequirement[];  // Required disclosures
  transitionConfig?: TransitionConfig;           // First-time adoption
  jurisdictionalNotes: JurisdictionalNote[];     // Local deviations (if legally permitted)
  approvedBy: ProfessionalReviewer;
  approvedAt: DateTime;
}
```

### 9.2 Policy Selections (Examples)

| Policy Area | IFRS Options | Selection Stored |
|-------------|--------------|------------------|
| **Inventory Valuation** | FIFO, Weighted Average | `inventory.valuation_method = 'FIFO'` |
| **Depreciation Method** | Straight-line, Diminishing balance, Units of production | Per asset class |
| **Revenue Recognition** | IFRS 15 five-step | Configurable per revenue stream |
| **Lease Accounting** | IFRS 16 (lessee) | Right-of-use asset + lease liability |
| **FX Translation** | IAS 21 | Functional vs presentation currency |
| **Cash Flow Method** | Direct, Indirect | `cashflow.method = 'INDIRECT'` |

### 9.3 Compliance Disclaimer

> **The software does NOT claim compliance.** Selecting a framework profile enables configuration aligned with that framework. Actual compliance depends on:
> - Entity eligibility for the framework
> - Complete and correct policy selections
> - Proper recognition, measurement, and disclosure
> - Professional judgment and audit opinion

---

## 10. Opening Balances & Migration

### 10.1 Migration Journal

```typescript
interface MigrationJournal {
  legalEntityId: UUID;
  migrationDate: Date;            // First day in Impact Erp
  sourceSystem: string;
  validationReport: MigrationValidationReport;
  journals: MigrationJournalEntry[]; // Balanced opening entries
  subledgerBalances: SubledgerOpeningBalance[]; // AR, AP, Inventory, Assets, Payroll
  coaMapping: CoaMapping[];       // Source accounts → Impact Erp accounts
  approvedBy: MigrationApprover;
  approvedAt: DateTime;
}
```

### 10.2 Migration Rules

1. **Single balanced journal** per legal entity for GL opening balances
2. **Subledger balances** imported separately; must reconcile to GL control accounts
3. **COA mapping** documented and versioned
4. **Historical rates** preserved for FX balances
5. **Audit trail:** Migration journal is a normal posted journal with `source = MIGRATION`
6. **Validation:** Trial balance pre/post migration must match (within rounding)

---

## 11. Test Scenarios (Acceptance Criteria)

From `03_ACCOUNTING_AND_FINANCIAL_DESIGN.md §3.12` — Minimum test scenarios:

| # | Scenario | Expected Result |
|---|----------|-----------------|
| 1 | Balanced journal (multi-line, multi-currency) | Posted successfully |
| 2 | Unbalanced journal (DR ≠ CR) | Rejected with precise error |
| 3 | Zero amount line | Rejected |
| 4 | Negative amount line | Rejected |
| 5 | Over-precision amount (5 decimals when 4 configured) | Rejected or rounded per policy |
| 6 | Post to closed period | Rejected |
| 7 | Post to locked period | Rejected (even with approval) |
| 8 | Post to inactive/non-postable account | Rejected |
| 9 | Duplicate idempotency key | Returns original posting (no duplicate) |
| 10 | Full reversal of posted journal | New reversal journal created; original marked reversed |
| 11 | Reversal of reversal | Allowed; creates new journal |
| 12 | Foreign currency invoice + settlement at different rate | Realized FX gain/loss posted |
| 13 | Period-end FX revaluation | Unrealized FX gain/loss posted per policy |
| 14 | Partial receipt/payment on invoice | Remaining balance tracked; allocation balances |
| 15 | Tax rounding on credit note | Tax reversed correctly; rounding handled |
| 16 | Subledger/control account mismatch | Reconciliation report shows discrepancy |
| 17 | Period close with unreconciled items | Blocked or flagged per configuration |
| 18 | Approved period reopen | Allowed with audit trail; requires privilege |
| 19 | Source transaction posting retry (network failure) | Idempotent; no duplicate |
| 20 | Concurrent posting to same document | Serialized; one succeeds, other returns existing |
| 21 | Financial report reproducibility | Same params → identical output |
| 22 | Cross-entity access attempt | Denied (403) |
| 23 | Cross-tenant access attempt | Denied (403) |

---

## 12. Property-Based Testing Invariants

For automated property testing (fast-check, rapid):

```typescript
// Journal Invariants
property("journal always balances in functional currency", (journal) => {
  const sumDr = journal.lines.reduce((s, l) => s + l.debitFunc, 0);
  const sumCr = journal.lines.reduce((s, l) => s + l.creditFunc, 0);
  return Math.abs(sumDr - sumCr) <= policy.balancingTolerance;
});

property("posted journal is immutable", (journal) => {
  if (journal.status === 'POSTED') {
    // Any attempt to modify lines/header should throw
    expect(() => journal.lines[0].debitFunc = 100).toThrow();
  }
});

property("reversal preserves audit trail", (journal) => {
  const reversal = postingService.reverse(journal.id, ...);
  expect(reversal.reversalJournalId).toBe(journal.id);
  expect(journal.reversedAt).not.toBeNull();
  expect(journal.reversalJournalId).toBe(reversal.journalId);
});

property("FX conversion is deterministic", (amount, rate) => {
  const result1 = convert(amount, rate, policy);
  const result2 = convert(amount, rate, policy);
  expect(result1).toEqual(result2);
});

property("subledger reconciles to control account", (legalEntity, period) => {
  const glBalance = getControlBalance(legalEntity, 'AR', period.endDate);
  const slBalance = getSubledgerBalance(legalEntity, 'AR', period.endDate);
  expect(glBalance).toEqual(slBalance);
});
```

---

## 13. Open Decisions / Professional Review Required

| # | Decision | Requires | Status |
|---|----------|----------|--------|
| 1 | Default functional currency precision (4 vs 6 decimals) | Accounting Lead | ❓ Pending |
| 2 | Rounding mode (HALF_UP vs HALF_EVEN) for functional currency | Accounting Lead | ❓ Pending |
| 3 | Balancing tolerance (0.0001 vs 0.001 vs 0.01) | Accounting Lead | ❓ Pending |
| 4 | Lebanon FX rate sources (Sayrafa, official, market) & hierarchy | Lebanese Tax Advisor | ❓ Pending |
| 5 | Unrealized FX: P&L vs OCI per framework selection | Accounting Lead + IFRS Advisor | ❓ Pending |
| 6 | Year-end retained earnings automation rules | Accounting Lead | ❓ Pending |
| 7 | COA code format (numeric, alphanumeric, segmented) | Accounting Lead | ❓ Pending |
| 8 | Journal number format & sequencing (per entity? per tenant?) | Accounting Lead | ❓ Pending |
| 9 | Negative inventory policy default (allow/block) | Inventory Specialist | ❓ Pending |
| 10 | Consolidation elimination automation level | Group Accounting Lead | ❓ Pending |

---

*This specification is the Phase 0 baseline for the accounting engine. Implementation in Phase 1 will follow these rules exactly. Any deviation requires ADR and approval.*