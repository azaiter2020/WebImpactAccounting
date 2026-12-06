# 3. Impact Erp — Accounting and Financial Design

## 3.1 Accounting model

The accounting engine is the authoritative financial ledger within each legal entity. It uses double-entry bookkeeping and supports multiple reporting frameworks through controlled configuration and reporting mappings.

The product must distinguish:
- operational document state;
- subledger state;
- posted general-ledger state;
- management reporting views;
- statutory/tax reporting views.

A draft invoice is not a posted journal. A posted journal is not editable source data.

## 3.2 Accounting framework configuration

Support configurable framework profiles, initially designed for:
- Full IFRS.
- IFRS for SMEs.
- Other local GAAP profiles through future mappings and rules.

The software must not state that a company complies with a framework merely because the profile is selected. Compliance depends on entity eligibility, accounting policies, complete recognition/measurement/disclosure treatment and professional judgment.

Framework profile contains:
- framework identifier and edition/version;
- effective dates;
- accounting policy selections;
- financial statement presentation mappings;
- disclosure checklist metadata;
- transition configuration;
- jurisdictional adoption notes and approved deviations, if legally permitted.

IFRS content is copyrighted/licensed. Do not embed proprietary standard text or reproduce official standards without appropriate rights. Implement rules from approved specifications and retain links/references to authoritative publications.

## 3.3 Chart of accounts

The COA is configurable per legal entity or inherited from a tenant template. It must support:
- account code and bilingual names;
- hierarchy and account group;
- account type and financial statement classification;
- normal debit/credit balance;
- posting vs header/control account;
- active dates and blocked status;
- currency restrictions where needed;
- reconciliation requirement;
- tax/reporting mappings;
- cash flow classification;
- intercompany designation;
- dimension requirements;
- opening balance and migration metadata.

Provide import/export, templates, versioned changes and controlled account deactivation. Never delete an account with posted activity.

Do not hard-code a single Lebanese chart of accounts as the universal system chart. Provide a Lebanese template as a localization/configuration deliverable after professional validation.

## 3.4 Journal entry lifecycle

States: Draft → Submitted → Approved (if required) → Posted; Rejected/Cancelled before posting; Reversed after posting.

Journal header fields include:
- journal number, source, document reference;
- tenant and legal entity;
- accounting date and document date;
- period;
- transaction currency and exchange rate context;
- description and attachment references;
- creator, approver and posting actor;
- posting rule/version and idempotency key.

Journal lines include:
- account;
- debit/credit in transaction currency;
- debit/credit in functional/base currency;
- currency and FX rate reference;
- customer/supplier/employee/asset/project/dimension references as applicable;
- tax classification if relevant;
- line description and source reference.

Invariants:
- total debits equal total credits in functional currency at the configured precision;
- line amounts are non-negative and exactly one side is populated for conventional journal lines;
- account is active and postable on accounting date;
- period is open;
- legal entity and all dimensions are valid;
- required approvals are complete;
- posting is idempotent;
- posted journal and lines are immutable;
- reversal references the original posting and preserves audit history.

## 3.5 Currency model

Define per legal entity:
- functional currency;
- presentation currency per report;
- transaction currencies;
- permitted currencies;
- rate types (e.g. spot, closing, average, agreed/custom);
- source and effective date/time of each rate;
- rounding policy and precision.

Store original transaction currency amount and functional-currency equivalent. Never overwrite historical rates or recalculate historical postings silently.

Support:
- realized FX gain/loss on settlement;
- unrealized revaluation where required by selected framework/policy;
- revaluation journals with source-rate references;
- foreign currency bank and cash balances;
- customer/supplier balances in transaction and functional currencies;
- group reporting translation and cumulative translation treatment where required.

Lebanon's economic and accounting currency treatment, multiple exchange-rate sources and historical periods require a dedicated professional discovery workstream. Do not assume a single rate source or rate type is valid for every tax, accounting and commercial purpose.

## 3.6 Subledgers and control accounts

AR, AP, inventory, fixed assets and payroll have supporting subledgers. Their control accounts are configured and posting is routed through the accounting service.

Reconciliation controls:
- AR customer balances to AR control account;
- AP supplier balances to AP control account;
- inventory valuation to inventory control accounts;
- fixed asset register to asset and accumulated depreciation accounts;
- payroll liabilities to payroll control accounts;
- bank book to bank statement reconciliation.

Manual postings to control accounts should be restricted and flagged for reconciliation.

## 3.7 Period and year-end control

- Fiscal calendar and periods are configurable.
- Period states: future, open, soft-close, closed, locked.
- Closing checklist includes subledger reconciliation, bank reconciliation, inventory valuation, depreciation, FX revaluation, accruals, tax review and trial balance review.
- Reopening requires privileged approval, reason and audit record.
- Year-end closing supports retained earnings/closing entries according to selected accounting policy.
- Prior-period adjustments must be explicitly classified and reported.

## 3.8 Financial statements and reporting

Core reports:
- trial balance;
- general ledger and account activity;
- balance sheet / statement of financial position;
- profit or loss and other comprehensive income, where applicable;
- statement of changes in equity;
- cash flow statement;
- AR/AP aging and statements;
- bank reconciliation;
- inventory valuation;
- fixed asset register and depreciation schedule;
- tax reports and supporting schedules;
- budget vs actual;
- project/cost-center profitability.

Report layouts and mappings must be versioned. Reports must identify framework, basis, legal entity, period, currency, and filters. Financial statement totals must be traceable to ledger accounts and drill down to journal lines.

## 3.9 Tax and country localization

Country packs are separate versioned modules/configuration bundles containing:
- jurisdiction and effective date;
- tax types and tax codes;
- rates and calculation basis;
- recoverability/deductibility rules;
- tax point/time-of-supply logic where relevant;
- invoice/document requirements;
- tax return boxes and mappings;
- withholding rules;
- statutory exports and filing calendar;
- test cases and professional approval record.

Lebanon initial discovery must verify current VAT legislation/rates, registration thresholds, filing frequency, invoice requirements, income tax, withholding tax, payroll income tax, NSSF and any electronic invoicing/reporting obligations. No rate or rule is to be hard-coded based on informal assumptions.

## 3.10 Payroll accounting boundary

Payroll calculation is a dedicated domain and country-pack responsibility. It sends approved payroll posting summaries to accounting. Sensitive employee details should not be exposed to general ledger users.

Lebanese payroll calculations, NSSF and tax rules must be reviewed by a qualified Lebanese payroll/tax professional. The ERP should retain calculation inputs, rule version, approvals and output evidence.

## 3.11 Consolidation and intercompany

Each legal entity owns its own books. Group consolidation is a reporting/consolidation layer:
- group structure and effective-dated ownership;
- account mapping to group COA;
- reporting currency translation;
- intercompany partner tagging and matching;
- elimination entries;
- non-controlling interests where applicable;
- consolidation journal audit trail.

Never combine tenant data without explicit group ownership, permissions and contractual authorization. Consolidation does not permit a group user to edit an entity's source ledger.

## 3.12 Accounting test scenarios

Minimum scenarios:
- balanced and unbalanced journal;
- zero/negative/overprecision amounts;
- closed-period posting;
- inactive/non-postable account;
- duplicate/idempotent posting;
- reversal and reversal-of-reversal policy;
- foreign currency invoice and settlement;
- realized and unrealized FX;
- partial receipts/payments;
- tax rounding and credit note;
- subledger/control account mismatch;
- period close and approved reopen;
- source transaction posting retry/failure;
- concurrent posting to same document;
- financial report reproducibility;
- cross-entity and cross-tenant access attempts.
