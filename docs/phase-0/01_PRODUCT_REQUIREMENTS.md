# 01_PRODUCT_REQUIREMENTS.md — Impact Erp Approved Product Requirements Document

**Status:** Approved baseline for Phase 0  
**Source:** `Docs/Impact_Erp_Phase_0_Blueprint/01_PRODUCT_REQUIREMENTS.md`  
**Date:** 2026-12-06

---

## 1.1 Product Vision

Impact Erp is a complete, international-ready enterprise resource planning platform for organizations that need controlled accounting, financial management and integrated business operations. It will serve the owner's own business requirements and be packaged as a commercial product for multiple independent customers.

Lebanon is the first localization target. The core product must not hard-code Lebanese tax, payroll, chart-of-account or document rules into universal accounting logic.

## 1.2 Product Goals

1. Deliver a dependable double-entry accounting foundation.
2. Cover the complete financial lifecycle: general ledger, receivables, payables, cash, banking, fixed assets, tax, budgeting and reporting.
3. Connect operational activity—sales, purchasing, inventory, projects and payroll—to accounting through controlled posting rules.
4. Support multiple legal entities, branches, departments, cost centers and currencies.
5. Support cloud-hosted and customer-managed on-premises deployments.
6. Provide English and Arabic experiences, including full RTL behavior.
7. Enable country packs and accounting-framework configurations without forking the core product.
8. Provide auditable controls, permissions, approvals and period close processes.

## 1.3 Non-Goals for the First Release

- Building a bank, payment processor or statutory tax filing gateway.
- Claiming automated legal compliance without approved country-specific specifications.
- Allowing users to modify posted journal lines in place.
- Building a microservices architecture before scale or organizational needs justify it.
- Supporting every country's tax/payroll rules in the initial Lebanon release.
- Treating a chart of accounts as an accounting standard. COA templates are configurable mappings, not the standard itself.

## 1.4 Customer and Deployment Model

### Customer Types

- Single-company businesses.
- Multi-branch businesses.
- Groups with multiple legal entities.
- Accounting firms or service providers managing separate client organizations (subject to explicit authorization and data isolation).
- Commercial SaaS subscribers.
- Customers running a dedicated on-premises installation.

### Deployment Profiles

- **Shared SaaS:** shared application and database infrastructure with strict tenant isolation.
- **Dedicated cloud:** isolated customer environment where commercially justified.
- **On-premises:** customer-managed infrastructure with documented sizing, backup, upgrade and support procedures.

> **Key Distinction:** A tenant is a security and commercial boundary. A legal entity is an accounting and statutory boundary. A branch is an operational dimension and must not automatically be treated as a separate legal entity.

## 1.5 User Roles

| Role | Scope |
|------|-------|
| Platform operator | Platform-level tenants, subscriptions, deployment operations; no routine access to customer financial content |
| Tenant owner / administrator | Tenant configuration and users |
| Company administrator | Legal entity settings |
| Finance director / controller | Accounting policies, periods, approvals, reports |
| Chief accountant | Accounting setup and review |
| General accountant | Permitted transactions and journals |
| AP clerk | Supplier invoices and payments within assigned limits |
| AR clerk | Customer invoices and receipts within assigned limits |
| Cashier / treasury user | Cash and bank operations |
| Procurement officer | Purchasing lifecycle |
| Sales officer | Sales lifecycle |
| Warehouse operator | Inventory operations |
| HR / payroll officer | Employee and payroll processes, restricted sensitive access |
| Auditor / read-only reviewer | Scoped read-only access and audit evidence |
| Executive | Dashboards and approved drill-down access |

> All roles are permission bundles, not hard-coded user types. Access is scoped by tenant, legal entity, branch, department, module, action and—where required—record ownership.

## 1.6 Functional Scope

### A. Platform and Administration
- Tenant onboarding, subscription entitlements and tenant lifecycle
- Legal entities, branches, departments and locations
- Fiscal calendars and accounting periods
- Languages, date/number formats, timezone and base currency
- Users, roles, permissions, session policy and MFA integration
- Configurable approval workflows and delegation
- Document numbering, templates and attachment policies
- Audit logs, notification preferences and system configuration
- Import/export and migration tools

### B. Accounting Foundation
- Configurable chart of accounts with parent-child hierarchy
- Account types, normal balances, control accounts and posting restrictions
- Journal entry creation, validation, approval, posting and reversal
- Recurring, accrual, deferral and adjusting journals
- Opening balances and controlled migration balances
- General ledger, account activity and trial balance
- Fiscal year, period close, lock and controlled reopening
- Subledger-to-general-ledger reconciliation
- Multi-currency accounting and realized/unrealized FX handling
- Financial statement layouts and account mappings

### C. Accounts Receivable
- Customer master and customer groups
- Customer terms, credit limits and collection settings
- Sales invoices, credit notes, debit notes and receipts
- Receipt allocation, unapplied cash and refunds
- Customer statements, aging and collection follow-up
- Revenue, tax, receivable and discount posting rules

### D. Accounts Payable
- Supplier master and supplier groups
- Supplier invoices, debit/credit notes and payment requests
- Payment batches, partial payments and prepayments
- Supplier allocations, statements and aging
- Withholding tax configuration where legally applicable
- Duplicate invoice detection and approval controls

### E. Cash and Treasury
- Cashboxes, bank accounts and payment methods
- Receipts, disbursements and transfers
- Cheques and other locally relevant instruments through configurable instrument types
- Bank statement import and reconciliation
- Cash position, liquidity forecasts and cash controls

### F. Sales and Customer Operations
- Quotations, orders, delivery/fulfillment and invoicing
- Price lists, discounts, customer-specific pricing and approvals
- Returns, credit notes and sales commissions where enabled
- Sales analysis and margin reporting

### G. Procurement and Supplier Operations
- Purchase requests, RFQs, quotations and purchase orders
- Goods receipt and supplier invoice matching
- Purchase returns and supplier claims
- Purchase approvals, commitments and spend analysis

### H. Inventory and Warehouse
- Items, categories, units of measure and barcodes
- Multiple warehouses and locations
- Receipts, issues, transfers, adjustments and counts
- Lot/batch and serial tracking as configurable capabilities
- Inventory valuation methods supported by the selected accounting policy
- Cost of goods sold and inventory accounting integration
- Negative stock policy as an explicit tenant setting with controls

### I. Fixed Assets
- Asset register, classes, locations and custodians
- Acquisition, capitalization, depreciation, impairment and disposal
- Depreciation books/policies and useful lives
- Asset roll-forward and reconciliation to the GL

### J. Payroll and HR
- Employee master, contracts and payroll components
- Earnings, deductions, benefits, leave and payroll runs
- Country-specific statutory deductions and employer contributions through localization packs
- Payroll journal generation and reconciliation
- Strong field-level access controls for personal and compensation data
- **Payroll is included in product scope, but Lebanon legal calculations must be validated independently before production use.**

### K. Tax and Statutory Localization
- Tax codes, rates, effective dates and recoverability
- Tax determination rules and tax reporting classifications
- VAT/sales tax reports, withholding and income tax support as country-pack capabilities
- Statutory invoice/document numbering and required fields
- Filing-period tracking and exportable supporting schedules
- Rule versioning and effective dates; never overwrite historical tax logic

### L. Projects, Jobs and Cost Accounting
- Projects, contracts, tasks and cost budgets
- Cost centers, profit centers, departments and dimensions
- Time/expense capture where enabled
- Project revenue, cost, WIP and profitability reporting

### M. Budgeting and Planning
- Annual and periodic budgets
- Budget versions, revisions and approval
- Actual vs budget and commitment reporting
- Optional forecast scenarios

### N. Reporting and Analytics
- Trial balance, general ledger and account analysis
- Balance sheet / statement of financial position
- Profit or loss and other comprehensive income as configured
- Cash flow statement
- Changes in equity
- Notes/disclosure support and report packs
- AR/AP aging, cash position, stock valuation and fixed asset schedules
- Management dashboards, drill-down and export
- Consolidated reporting and eliminations as a later controlled capability

### O. Document and Workflow Management
- Attachments linked to source transactions
- Versioned templates and print layouts
- Configurable approvals and separation of duties
- Email and in-app notifications
- Complete event history and evidence trail

## 1.7 Core End-to-End Workflows

1. **Procure-to-pay:** request → approval → purchase order → receipt → supplier invoice → match → approval → payment → bank reconciliation → GL
2. **Order-to-cash:** quotation → sales order → delivery → invoice → receipt → allocation → bank reconciliation → GL
3. **Record-to-report:** source transactions → subledger validation → journals → period-end adjustments → reconciliations → close → financial statements
4. **Inventory-to-cost:** receipt → valuation → issue/transfer → count/adjustment → COGS/variance posting → reconciliation
5. **Hire-to-pay:** employee setup → payroll inputs → calculation → review/approval → payroll posting → payment → statutory liabilities
6. **Asset lifecycle:** acquisition → capitalization → depreciation → impairment/transfer → disposal → GL reconciliation

> Every workflow must define states, allowed transitions, permissions, approval rules, accounting events, reversal behavior and audit evidence.

## 1.8 Non-Functional Requirements

- **Security:** least privilege, tenant isolation, MFA support, secure secrets, encryption in transit and at rest where supported
- **Availability:** targets defined by deployment tier; do not promise an SLA until hosting and operations are designed
- **Performance:** baseline and load-test targets defined in Phase 0
- **Reliability:** transactional posting, idempotent integrations, retry-safe background jobs and recoverable failures
- **Scalability:** horizontal application scaling and database capacity planning
- **Accessibility:** keyboard support, semantic controls and readable contrast
- **Localization:** no concatenated UI strings; translation keys and locale-aware formats
- **Maintainability:** strict module boundaries, typed contracts and automated tests
- **Observability:** structured logs, metrics, traces, health checks and audit events
- **Backup/DR:** documented RPO/RTO per deployment tier and tested restore procedures
- **Upgradeability:** versioned migrations, compatibility checks and rollback/forward-fix procedures

## 1.9 Product Acceptance Principles

- No unbalanced journal can be posted.
- A posted journal is immutable; correction uses reversal and replacement/adjustment.
- Every posting is traceable to its source and user/action.
- Every subledger control account reconciles to its supporting detail.
- Every financial amount uses exact decimal arithmetic.
- Every tax rule is effective-dated and country-scoped.
- Tenant and legal-entity access is enforced server-side and tested.
- English and Arabic screens work correctly in LTR and RTL.
- No compliance claim is made without an approved ruleset, test evidence and professional sign-off.

---

## Approval Record

| Role | Name | Date | Signature |
|------|------|------|-----------|
| Product Owner | | | |
| Technical Lead | | | |
| Finance/Accounting Lead | | | |

> This document is the approved baseline for Phase 0. Changes require change control.