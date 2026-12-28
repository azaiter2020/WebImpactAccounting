# 05_MIGRATION_REGISTER.md — Impact Erp Phase 1 Database Migration Register

**Status:** Phase 1 living document  
**Source:** Phase 0 ADR-003, ADR-008, ADR-009, ADR-011, domain model  
**Date:** 2026-12-06  
**Updated:** Per migration execution

---

## 1. Migration Strategy (Per ADR-012, ADR-001)

| Rule | Specification |
|------|---------------|
| **Tool** | golang-migrate (or Flyway) — versioned, reversible |
| **Naming** | `YYYYMMDDHHMMSS_description.sql` (e.g., `20261206143000_create_tenant_table.sql`) |
| **Transaction** | Each migration runs in single transaction |
| **Lock Timeout** | 30s for DDL |
| **Statement Timeout** | 10min |
| **Up/Down Required** | Every migration must have rollback |
| **Checksum** | SHA256 of up+down recorded |
| **Pre-Checks** | Disk space > 2x migration size; no long-running queries; replication lag < 10s |
| **Post-Checks** | Row counts match; indexes valid; RLS policies active; health checks pass |
| **Rollback Trigger** | Health check fail / data integrity fail / timeout |

---

## 2. Migration Inventory (MVP-0 Scope)

| # | Version | Name | Description | Tables | Est. Duration | Sprint | Status |
|---|---------|------|-------------|--------|---------------|--------|--------|
| 1 | 20261206100000 | `create_extensions` | Enable uuid-ossp, pgcrypto, citext | — | 30s | 0 | PLANNED |
| 2 | 20261206100100 | `create_platform_tables` | tenant, plan, entitlement, subscription | 4 | 1min | 1 | PLANNED |
| 3 | 20261206100200 | `create_organization_tables` | legal_entity, branch, department, cost_center, profit_center, project, fiscal_calendar, period | 8 | 2min | 1 | PLANNED |
| 4 | 20261206100300 | `create_identity_tables` | user, membership, role, permission, role_assignment, sod_rule | 6 | 2min | 1 | PLANNED |
| 5 | 20261206100400 | `create_masterdata_tables` | currency, exchange_rate, tax_code | 3 | 1min | 1 | PLANNED |
| 6 | 20261206100500 | `create_accounting_core_tables` | chart_of_accounts, account, journal_header, journal_line, posting_rule | 5 | 2min | 1 | PLANNED |
| 7 | 20261206100600 | `create_audit_tables` | audit_event (partitioned) | 1 | 1min | 2 | PLANNED |
| 8 | 20261206100700 | `create_outbox_table` | outbox_event | 1 | 30s | 1 | PLANNED |
| 9 | 20261206100800 | `create_document_tables` | attachment, template, generated_document | 3 | 1min | 4 | PLANNED |
| 10 | 20261206100900 | `create_rls_policies` | RLS policies on all tenant-scoped tables | — | 1min | 1 | PLANNED |
| 11 | 20261206101000 | `create_indexes_and_constraints` | FKs, unique constraints, performance indexes | — | 2min | 1 | PLANNED |
| 12 | 20261206101100 | `seed_reference_data` | ISO currencies, default plans, system roles | — | 30s | 1 | PLANNED |
| 13 | 20261206101200 | `create_reporting_tables` | report_definition, financial_statement_layout, account_mapping | 3 | 1min | 4 | PLANNED |
| 14 | 20261206101300 | `create_ar_ap_cash_tables` | customers, suppliers, AR/AP invoices and payments, cash accounts, statements | 14 | 2min | Phase 2 | IMPLEMENTED |
| 15 | 20261206101400 | `create_sales_procurement_inventory_tables` | items, warehouses, inventory movements, sales/purchase orders, goods receipts | 13 | 2min | Phase 3 | IMPLEMENTED |
| 16 | 20261206101500 | `create_phase4_assets_tax_payroll_projects_tables` | assets, depreciation, tax, payroll, projects, budgets | 13 | 2min | Phase 4 | IMPLEMENTED |
| 17 | 20261206101600 | `create_phase5_consolidation_reporting_integrations_tables` | consolidation, eliminations, reports, webhooks, imports and exports | 14 | 2min | Phase 5 | IMPLEMENTED |

### 2.1 Full inventory

Generated on 2026-12-26 from the `migrations/` folder and the development database's `schema_migrations` table: 184 migrations, each with a `-- DOWN` part that undoes it. The purpose is the migration's own header comment. The table above is the original MVP-0 plan; this list is what exists. The runner's tests roll every migration back and apply it again (see T-005 in the task register).

| # | Version | Name | Purpose | Dev database |
|---|---------|------|---------|--------------|
| 1 | 20261206100000 | `create_extensions` | Create Extensions | APPLIED |
| 2 | 20261206100100 | `create_platform_tables` | Create Platform Tables | APPLIED |
| 3 | 20261206100200 | `create_organization_tables` | Create Organization Tables | APPLIED |
| 4 | 20261206100300 | `create_identity_tables` | Create Identity Tables | APPLIED |
| 5 | 20261206100400 | `create_masterdata_tables` | Create Master Data Tables | APPLIED |
| 6 | 20261206100500 | `create_accounting_core_tables` | Create Accounting Core Tables | APPLIED |
| 7 | 20261206100600 | `create_audit_tables` | Create Audit Tables | APPLIED |
| 8 | 20261206100700 | `create_outbox_table` | Create Outbox Table | APPLIED |
| 9 | 20261206100800 | `create_document_tables` | Create Document Tables | APPLIED |
| 10 | 20261206100900 | `create_rls_policies` | Create RLS Policies | APPLIED |
| 11 | 20261206101000 | `create_indexes_and_constraints` | Create Indexes and Constraints | APPLIED |
| 12 | 20261206101100 | `seed_reference_data` | Seed Reference Data | APPLIED |
| 13 | 20261206101300 | `create_ar_ap_cash_tables` | Create AR, AP, and Cash tables | APPLIED |
| 14 | 20261206101400 | `create_sales_procurement_inventory_tables` | Create Sales, Procurement, and Inventory tables | APPLIED |
| 15 | 20261206101500 | `create_phase4_assets_tax_payroll_projects_tables` | Create Phase 4 Assets, Tax, Payroll, and Project tables | APPLIED |
| 16 | 20261206101600 | `create_phase5_consolidation_reporting_integrations_tables` | Create Phase 5 Consolidation, Reporting, and Integration tables | APPLIED |
| 17 | 20261207100000 | `enforce_rls_for_app_role` | Enforce RLS for the application role | APPLIED |
| 18 | 20261207110000 | `seed_missing_route_permissions` | Seed permissions that API routes require but the seed never created | APPLIED |
| 19 | 20261207110100 | `write_audit_trail` | Write the audit trail | APPLIED |
| 20 | 20261207120000 | `system_role_permission_matrix` | Give each system role its own permission set | APPLIED |
| 21 | 20261207130000 | `prevent_self_approval` | Prevent self-approval (segregation of duties) | APPLIED |
| 22 | 20261207140000 | `journal_reversal_lifecycle` | Journal reversal lifecycle | APPLIED |
| 23 | 20261207150000 | `journal_reject_cancel` | Journal rejection and cancellation | APPLIED |
| 24 | 20261207160000 | `journal_edit` | Journal editing | APPLIED |
| 25 | 20261207170000 | `journal_version` | Journal version (optimistic concurrency) | APPLIED |
| 26 | 20261207180000 | `account_classification` | Current / non-current account classification | APPLIED |
| 27 | 20261207190000 | `account_pl_classification` | Profit and loss classification (expenses by function) | APPLIED |
| 28 | 20261207200000 | `account_cash_flow_classification` | Cash flow classification, including cash and cash equivalents | APPLIED |
| 29 | 20261207210000 | `account_oci_classification` | Other comprehensive income classification | APPLIED |
| 30 | 20261207220000 | `statement_layout` | Configurable statement layouts | APPLIED |
| 31 | 20261207230000 | `statement_layout_cash_flow_equity` | Cash flow and changes in equity statement layouts | APPLIED |
| 32 | 20261207240000 | `statement_layout_templates` | Tenant-wide statement layout templates | APPLIED |
| 33 | 20261207250000 | `statement_layout_effective_dates` | Statement layout effective dates | APPLIED |
| 34 | 20261207260000 | `statement_layout_copied_from_template` | Statement layouts copied from a template | APPLIED |
| 35 | 20261207270000 | `statement_run` | Saved statement runs | APPLIED |
| 36 | 20261207280000 | `statement_run_standard` | Saved runs of the fixed statements | APPLIED |
| 37 | 20261207290000 | `report_run_output` | What a management report run produced | APPLIED |
| 38 | 20261207300000 | `depreciation_run_per_period` | One depreciation run per period, and book value = cost - accumulated depreciation | APPLIED |
| 39 | 20261207310000 | `declining_balance_factor` | Declining-balance rate on asset categories | APPLIED |
| 40 | 20261207320000 | `asset_usage` | Units-of-production depreciation | APPLIED |
| 41 | 20261207330000 | `journal_posted_outbox_trigger` | Record journal_posted in the outbox for every journal that posts | APPLIED |
| 42 | 20261208100000 | `notification` | In-app notifications | APPLIED |
| 43 | 20261208110000 | `period_reopen_reason` | Period opening and reopening | APPLIED |
| 44 | 20261208120000 | `fiscal_calendar_integrity` | Fiscal calendar integrity | APPLIED |
| 45 | 20261208130000 | `period_close_checklist` | Period close checklist | APPLIED |
| 46 | 20261208140000 | `period_reopen_approval` | Period reopen approvals | APPLIED |
| 47 | 20261208150000 | `external_auditor_role` | External auditor system role | APPLIED |
| 48 | 20261208160000 | `period_lock` | Locking periods | APPLIED |
| 49 | 20261208170000 | `password_reset` | Password reset by a tenant administrator | APPLIED |
| 50 | 20261208180000 | `email_outbox` | Email delivery for notifications (period close reminders first) | APPLIED |
| 51 | 20261208190000 | `fx_revaluation` | Period-end FX revaluation (unrealized gains and losses) | APPLIED |
| 52 | 20261208200000 | `exchange_rate_tenant` | Exchange rates owned by a tenant, or shared | APPLIED |
| 53 | 20261208210000 | `platform_exchange_rates` | Platform operators load the shared exchange rates | APPLIED |
| 54 | 20261208220000 | `tenant_currencies` | Currencies a company uses; the catalogue is the platform's | APPLIED |
| 55 | 20261208230000 | `ar_ap_exchange_rates` | Exchange rates on AR/AP documents; realized FX gains and losses | APPLIED |
| 56 | 20261208235000 | `invoice_draft_edit` | Editing draft AR/AP invoices | APPLIED |
| 57 | 20261208235500 | `exchange_rate_feed` | Automatic exchange-rate feed (framework) | APPLIED |
| 58 | 20261211120000 | `journal_line_same_company` | A journal line uses only its own company's records | APPLIED |
| 59 | 20261212090000 | `post_only_to_open_periods` | Nothing is posted to a closed period | APPLIED |
| 60 | 20261212120000 | `inventory_weighted_average` | Inventory at moving weighted average cost, reconcilable to the ledger | APPLIED |
| 61 | 20261214120000 | `payroll_posting` | Payroll posted in full and reconcilable to the ledger | APPLIED |
| 62 | 20261214150000 | `asset_disposals` | Disposing of a fixed asset | APPLIED |
| 63 | 20261214180000 | `grni_matching` | Matching supplier invoices to goods receipts (GRNI) | APPLIED |
| 64 | 20261214210000 | `post_only_to_postable_accounts` | Nothing is posted to an account that cannot take it | APPLIED |
| 65 | 20261214230000 | `budgets` | Budgets for a fiscal year, approved, and compared with actuals | APPLIED |
| 66 | 20261215090000 | `department_code_once` | A department code is used once per company | APPLIED |
| 67 | 20261215120000 | `attachments` | Attachments on journals and documents | APPLIED |
| 68 | 20261215140000 | `inactive_company` | An inactive company's journals do not change | APPLIED |
| 69 | 20261215160000 | `inactive_dimensions` | Nothing is posted to an inactive branch, department, cost or profit centre | APPLIED |
| 70 | 20261215180000 | `report_schedule_runs` | Report schedules run | APPLIED |
| 71 | 20261215200000 | `webauthn_challenge` | WebAuthn (security keys, passkeys) as a second sign-in factor: each registration or sign-in asks the authenticator to sign a fresh random challenge. The server keeps the challen... | APPLIED |
| 72 | 20261215210000 | `report_run_emailed` | Scheduled report runs are emailed to their recipients | APPLIED |
| 73 | 20261215220000 | `password_reset` | "Forgot your password?": a person asks for a reset link by email and chooses a new password with it (identity/password-reset-link.ts). The link carries a random token; only its... | APPLIED |
| 74 | 20261215230000 | `user_invitation` | A user added without a password is emailed an invitation: a link to choose one (identity/password-reset-link.ts), kept with the reset links and working the same way, but for sev... | APPLIED |
| 75 | 20261216100000 | `user_session` | One row per signed-in device (identity/sessions.ts). Until now a user had a single refresh token (user.refresh_token_hash), so signing in on a second device silently signed the... | APPLIED |
| 76 | 20261216110000 | `report_csv_attachment` | A scheduled report can email its figures as a CSV file (report-schedules.ts), when whoever sets the schedule up asks for it: off by default, since an email leaves the app's acce... | APPLIED |
| 77 | 20261216120000 | `webhook_delivery` | Webhooks that actually deliver (modules/consolidation-reporting-integrations/webhooks.ts). Until now a subscription could be saved, but nothing turned outbox events into deliver... | APPLIED |
| 78 | 20261216130000 | `document_outbox_events` | Record invoice, receipt and payment events in the outbox | APPLIED |
| 79 | 20261216140000 | `sod_rules` | Configurable segregation-of-duties rules | APPLIED |
| 80 | 20261217100000 | `project_rules` | Migration: Project rules Version: 20261217100000 Created: 2026-12-17 Projects took any code twice in a company, an end date before the start date, a budget with no currency, and... | APPLIED |
| 81 | 20261217120000 | `order_read` | Migration: Reading sales and purchase orders Version: 20261217120000 Created: 2026-12-17 Orders could be created but not listed or read back. Reading them is its own permission:... | APPLIED |
| 82 | 20261218100000 | `order_status` | Migration: Order status Version: 20261218100000 Created: 2026-12-18 An order is DRAFT while it stands. One no longer wanted is CANCELLED (a purchase order only while nothing has... | APPLIED |
| 83 | 20261218110000 | `invoice_sales_order_line` | Migration: Customer invoice lines that bill a sales order line Version: 20261218110000 Created: 2026-12-18 A customer invoice line may name the sales order line it bills. How mu... | APPLIED |
| 84 | 20261219100000 | `settlement_cash_account` | Migration: Receipts and payments name their cash or bank account Version: 20261219100000 Created: 2026-12-19 A receipt or payment recorded which ledger account its journal hit,... | APPLIED |
| 85 | 20261219110000 | `cash_transfer` | Migration: Transfers between the company's own cash and bank accounts Version: 20261219110000 Created: 2026-12-19 Moving money from one cash or bank account to another (cash ban... | APPLIED |
| 86 | 20261219120000 | `sales_order_delivery` | Migration: Delivering sales orders from stock Version: 20261219120000 Created: 2026-12-19 A purchase order line counts what is received against it; a sales order line counted no... | APPLIED |
| 87 | 20261219130000 | `bank_reconciliation` | Migration: Bank statements matched to receipts, payments and transfers Version: 20261219130000 Created: 2026-12-19 bank_statement and bank_statement_line existed but nothing wro... | APPLIED |
| 88 | 20261219140000 | `bank_entry` | Migration: Booking bank charges and interest from a statement line Version: 20261219140000 Created: 2026-12-19 A statement line the books did not have (bank charges, interest) c... | APPLIED |
| 89 | 20261219150000 | `report_run_output` | Migration: Report runs keep what a KPI report produced Version: 20261219150000 Created: 2026-12-19 A STATEMENT run saves its statement as a statement_run, which the report run l... | APPLIED |
| 90 | 20261219160000 | `email_confirmation` | Confirming an email address (identity/email-confirmation.ts): a signed-in person asks for a link to their address; opening it marks the address confirmed (user.email_verified).... | APPLIED |
| 91 | 20261219170000 | `credit_notes` | Migration: Customer and supplier credit notes Version: 20261219170000 Created: 2026-12-19 A posted invoice could not be reduced or corrected by any document. A credit note names... | APPLIED |
| 92 | 20261219190000 | `credit_note_unapplied` | A credit note may credit more than its invoice still has open (an invoice already paid, in part or in full): the part beyond what is open is left on the customer's or supplier's... | APPLIED |
| 93 | 20261219210000 | `later_applications` | Using what is left on a customer's or supplier's account against another of their invoices later (ar-ap-cash/applications.ts): a receipt's or payment's unapplied cash, or the pa... | APPLIED |
| 94 | 20261219230000 | `party_refunds` | Refunding what is left on a customer's or supplier's account (ar-ap-cash/refunds.ts): paying a customer back their unapplied cash or credit note credit, or receiving it back fro... | APPLIED |
| 95 | 20261220090000 | `customer_returns` | Goods a customer sends back (inventory movement type RETURN, inventory-routes.ts): recorded against the sales order line they were delivered on, back into stock at what they cos... | APPLIED |
| 96 | 20261220110000 | `supplier_returns` | Goods sent back to a supplier (inventory movement type SUPPLIER_RETURN, inventory-routes.ts), against the goods receipt they came in on and at that receipt's cost (decided 2026-... | APPLIED |
| 97 | 20261220130000 | `supplier_return_credits` | A supplier credit note line can name the goods sent back after the invoice (a SUPPLIER_RETURN): posting credits GRNI at the return's receipt value. Each return is credited once. | APPLIED |
| 98 | 20261220150000 | `payroll_complete` | Payroll worked out from pay items, approved by someone else, paid over to the authorities | APPLIED |
| 99 | 20261220170000 | `manufacturing` | Manufacturing: bills of materials and production orders | APPLIED |
| 100 | 20261220190000 | `recurring_journals` | Recurring journals | APPLIED |
| 101 | 20261221090000 | `recurring_invoices` | Recurring customer invoices | APPLIED |
| 102 | 20261221100000 | `recurring_supplier_invoices` | Recurring supplier invoices | APPLIED |
| 103 | 20261221110000 | `customer_credit_limits` | Customer credit limits enforced at posting | APPLIED |
| 104 | 20261221120000 | `ap_payment_runs` | Supplier payment runs | APPLIED |
| 105 | 20261221130000 | `payment_reminders` | Payment reminders for overdue customer invoices | APPLIED |
| 106 | 20261221140000 | `supplier_bank_details` | UP Where a supplier is paid: bank, account holder, IBAN or local account number, SWIFT/BIC. Changing a supplier's bank details is the classic way to divert a payment, so whoever... | APPLIED |
| 107 | 20261221150000 | `payment_reminder_email` | UP A recorded payment reminder may be emailed to the customer's address, once (again only if that email failed or was cancelled). The email goes through the email_message outbox... | APPLIED |
| 108 | 20261221160000 | `payment_advice_email` | UP A supplier payment may be followed by a payment advice emailed to the supplier's address (what was paid, for which invoices, to which account), once (again only if that email... | APPLIED |
| 109 | 20261221170000 | `invoice_email` | UP A posted customer invoice may be emailed to the customer's address, in English or Arabic, through the email_message outbox as kind 'customer_invoice', under the person who se... | APPLIED |
| 110 | 20261221180000 | `customer_statement_email` | UP | APPLIED |
| 111 | 20261221190000 | `receipt_email` | UP A posted customer receipt may be emailed to the customer's address, in English or Arabic, through the email_message outbox as kind 'customer_receipt', under the person who se... | APPLIED |
| 112 | 20261221200000 | `email_outbox_permissions` | UP | APPLIED |
| 113 | 20261222100000 | `invoice_line_project` | Migration: Customer and supplier invoice lines tagged with a project Version: 20261222100000 Created: 2026-12-22 An invoice line may name the company's project it is income or c... | APPLIED |
| 114 | 20261222110000 | `credit_note_line_project` | Migration: Customer and supplier credit note lines tagged with a project Version: 20261222110000 Created: 2026-12-22 A credit note line may name the company's project whose inco... | APPLIED |
| 115 | 20261222120000 | `budget_line_dimensions` | Migration: Budget lines by department and cost centre Version: 20261222120000 Created: 2026-12-22 budget_line has had department_id and cost_center_id since it was made, but not... | APPLIED |
| 116 | 20261222140000 | `report_run_error_code` | Migration: Report run failure codes Version: 20261222140000 Created: 2026-12-22 A failed management report run kept only its reason in English (error_message). It now also keeps... | APPLIED |
| 117 | 20261222150000 | `report_schedule_error_code` | Migration: Report schedule stop codes Version: 20261222150000 Created: 2026-12-22 A schedule that stops itself (its creator lost the right to run reports, its definition was ret... | APPLIED |
| 118 | 20261222160000 | `asset_impairment` | UP | APPLIED |
| 119 | 20261222170000 | `asset_impairment_reversal` | UP | APPLIED |
| 120 | 20261222180000 | `inventory_write_down_standing` | Inventory write-downs that can be reversed (IAS 2.33-34). Each warehouse's stock of an item keeps how much of its value was written down to net realisable value and still stands... | APPLIED |
| 121 | 20261222190000 | `credit_loss_allowance` | Allowance for expected credit losses on customer receivables (IFRS 9.5.5.15, the simplified approach with a provision matrix). A run is made as of a date with a loss rate (a per... | APPLIED |
| 122 | 20261222200000 | `ar_write_off` | Bad debts written off (IFRS 9.5.4.4): a customer invoice that will not be collected is written off as a customer credit note marked write_off, with one line to the allowance for... | APPLIED |
| 123 | 20261222210000 | `landed_costs` | Landed costs (IAS 2.10-11): freight, import duties, insurance and handling on goods bought are part of their cost. A landed cost voucher spreads an amount over chosen goods rece... | APPLIED |
| 124 | 20261222220000 | `reorder_levels` | Reorder levels: for an item in a warehouse, the stock level at which more should be bought (reorder point) and how much to buy at a time (reorder quantity), with the supplier us... | APPLIED |
| 125 | 20261222230000 | `stock_counts` | Stock counts (stock takes): a sheet for one warehouse on a day listing the items expected there (the quantity on hand when the sheet was made). The counter enters what was found... | APPLIED |
| 126 | 20261223100000 | `sales_quotations` | Sales quotations: an offer to a customer of items at prices, valid until a date. It posts nothing. It is drafted, sent, then accepted (which makes a sales order with the same li... | APPLIED |
| 127 | 20261223110000 | `quotation_email` | An open sales quotation may be emailed to the customer's address, in English or Arabic, through the email_message outbox as kind 'customer_quotation', under the person who sent... | APPLIED |
| 128 | 20261223120000 | `purchase_requisitions` | Purchase requisitions: a request to buy items (how many, for which warehouse, by when, at a guessed price, perhaps from a suggested supplier). It posts nothing. The requester dr... | APPLIED |
| 129 | 20261223130000 | `purchase_order_email` | An open (draft) purchase order may be emailed to the supplier's address, in English or Arabic, through the email_message outbox as kind 'supplier_purchase_order', under the pers... | APPLIED |
| 130 | 20261223140000 | `sales_order_email` | An open (draft) sales order may be emailed to the customer's address as an order confirmation, in English or Arabic, through the email_message outbox as kind 'customer_sales_ord... | APPLIED |
| 131 | 20261223150000 | `price_lists` | Sales price lists: the price of each item in one currency, from a date on (the price on a day is the one with the latest valid_from on or before it). A customer may follow one l... | APPLIED |
| 132 | 20261223160000 | `order_delivery_dates` | The day the goods are expected: promised to the customer on a sales order, expected from the supplier on a purchase order. Optional; the order book counts an open line late afte... | APPLIED |
| 133 | 20261223170000 | `document_line_items` | The item an invoice or credit note line is for, when it is for one: what sales and purchases by item add up. Optional (a line may be a service or a charge with no item). A custo... | APPLIED |
| 134 | 20261223180000 | `invoice_line_discounts` | A discount on a customer invoice line: an amount off quantity x unit price, before tax. The line's total stays net of it (quantity x price - discount + tax), so postings, sales... | APPLIED |
| 135 | 20261223190000 | `cheque_details` | A receipt or payment by cheque: the cheque's number, its bank and the date it is drawn for (a post-dated cheque's later date). Recorded beside the document; the posting is uncha... | APPLIED |
| 136 | 20261223200000 | `cheque_bounce` | A customer's cheque that came back unpaid. The bounce is a cash movement of type BOUNCE: money out of the account the receipt went into, on the day it bounced, back onto the cus... | APPLIED |
| 137 | 20261223210000 | `cheque_deposit` | A customer's cheque taken into a "cheques on hand" account and later paid into the bank: the transfer that carried it there. One transfer can carry several cheques (one deposit... | APPLIED |
| 138 | 20261223220000 | `cheque_void` | A cheque the company issued that will not be paid (lost, spoiled, stale or returned): cancelled. Like a customer's bounced cheque, a BOUNCE cash movement, here money back into t... | APPLIED |
| 139 | 20261223230000 | `supplier_reference_once` | The same supplier bill entered twice: a supplier's own invoice number (supplier_reference) is used once per supplier in a company, compared without case or surrounding spaces. | APPLIED |
| 140 | 20261224090000 | `journal_reverse_on` | Accruals that undo themselves: a manual journal may name the day its full reversal is posted (usually the first day of the next period). The reversal is posted on that day by th... | APPLIED |
| 141 | 20261224100000 | `amortization_schedules` | Prepayments and deferred income spread over the months they cover. A schedule names an amount already sitting on a balance sheet account (a prepaid expense asset, or deferred in... | APPLIED |
| 142 | 20261224110000 | `expense_claims` | Employee expense claims: what an employee spent for the company, paid back to them. A claim lists the expenses (date, expense account, amount, optionally a project) in the compa... | APPLIED |
| 143 | 20261224120000 | `expense_claim_attachments` | Receipts attached to employee expense claims: an expense claim can hold files like a journal or an invoice, removable while the claim is a draft or sent back, kept once it is su... | APPLIED |
| 144 | 20261224130000 | `employee_advances` | Employee advances: money given to an employee before they spend it for the company, settled later against their expense claims. An advance is prepared, approved by someone who n... | APPLIED |
| 145 | 20261224140000 | `employee_advance_returns` | An employee hands back what they did not spend of an advance: a cash_transaction of type ADVANCE_RETURN (money in) to a cash or bank account in the company's currency, DR cash,... | APPLIED |
| 146 | 20261224150000 | `payroll_advance_recovery` | Recovering an employee's open advance through payroll: on a draft run the preparer says how much of which paid advance comes out of the employee's net pay. The run's journal the... | APPLIED |
| 147 | 20261224160000 | `employee_advance_instalment` | How much of an advance comes out of each pay, agreed when the advance is prepared (and so approved with it). Payroll runs propose it as the advance's recovery; the preparer can... | APPLIED |
| 148 | 20261224170000 | `fixed_asset_placement` | Where a fixed asset sits and who looks after it: its branch, department and cost centre, and the employee holding it (custodian). Each move is a row from its effective date; the... | APPLIED |
| 149 | 20261224180000 | `asset_verification` | Asset counts (physical verification): a sheet for a day, for one branch or the whole company, listing every asset not disposed of that should be there (placed at the branch that... | APPLIED |
| 150 | 20261224190000 | `employee_leave` | Employee leave: days off recorded for an employee (annual, sick, unpaid, other), approved or refused by someone who neither recorded nor last changed the request. Each employee... | APPLIED |
| 151 | 20261225090000 | `party_contact` | The people to deal with at a customer or supplier: name, job title, email, phone. At most one is the main contact. Readable and changed by those who read and change the customer... | APPLIED |
| 152 | 20261225110000 | `project_time` | Hours employees worked on a project (and one of its tasks), day by day. Someone who neither recorded nor last changed an entry approves or refuses it. Nothing is posted: no labo... | APPLIED |
| 153 | 20261225130000 | `document_series` | Numbering series for the documents a company issues to customers: a prefix, the next number and how many digits it is written with. A customer invoice or credit note saved witho... | APPLIED |
| 154 | 20261225150000 | `document_series_orders` | Numbering series also for sales quotations, sales orders and purchase orders: one saved (or made from a quotation or a requisition) without a number takes the next free one of i... | APPLIED |
| 155 | 20261225170000 | `document_series_receipts` | Numbering series also for customer receipts and supplier payments: one recorded without a number takes the next free one of its series. Typed numbers (and those payment runs giv... | APPLIED |
| 156 | 20261225190000 | `document_series_stock` | Numbering series also for stock movements recorded on the inventory screen (receipts, issues, transfers, adjustments...): one recorded without a number takes the next free one.... | APPLIED |
| 157 | 20261225210000 | `document_series_requisitions_transfers` | Numbering series also for purchase requisitions and cash transfers: one saved without a number takes the next free one of its series. Typed numbers (and cash transaction numbers... | APPLIED |
| 158 | 20261226100000 | `document_series_employee_cash` | A numbering series for the cash paid to and taken back from employees: advances paid, advances handed back and expense claims paid. One saved without a number takes the next fre... | APPLIED |
| 159 | 20261226110000 | `document_series_refunds_runs` | Numbering series also for refunds (cash paid back to a customer or received back from a supplier) and supplier payment runs. One saved without a number takes the next free one;... | APPLIED |
| 160 | 20261226120000 | `document_series_operations` | Numbering series also for stock counts, landed costs, production orders and payroll runs. One saved without a number takes the next free one; numbers already used are skipped. | APPLIED |
| 161 | 20261226130000 | `document_series_asset_count` | Numbering series also for asset counts. A sheet saved without a number takes the next free one. | APPLIED |
| 162 | 20261226140000 | `document_series_employee` | Numbering series also for employee numbers. An employee added without a number takes the next free one. | APPLIED |
| 163 | 20261226150000 | `document_series_parties` | Numbering series also for customer and supplier codes. One added without a code takes the next free one. | APPLIED |
| 164 | 20261226160000 | `document_series_items` | Numbering series also for item codes. An item added without a code takes the next free one. | APPLIED |
| 165 | 20261226170000 | `document_series_assets_projects` | Numbering series also for fixed asset numbers and project codes. One added without a number takes the next free one. | APPLIED |
| 166 | 20261226180000 | `supplier_payment_hold` | A supplier can be put on payment hold (a disputed invoice, missing documents, a fraud check): while held, nothing is paid to it, by a single payment or by a payment run, until t... | APPLIED |
| 167 | 20261226190000 | `customer_sales_hold` | A customer can be put on sales hold (an unpaid balance in dispute, a credit check): while held, no sales order is made for it (directly or from a quotation) and no customer invo... | APPLIED |
| 168 | 20261226200000 | `party_order_attachments` | Files on customers and suppliers (a contract, a registration certificate), removable at any time, and on sales and purchase orders (the customer's order, the supplier's quotatio... | APPLIED |
| 169 | 20261226210000 | `quotation_requisition_attachments` | Files on sales quotations (the customer's request), removable while the quotation is a draft, and on purchase requisitions (a supplier's quote, a specification), removable while... | APPLIED |
| 170 | 20261226220000 | `credit_note_attachments` | Files on customer and supplier credit notes (the customer's return letter, the supplier's credit advice), removable while the credit note is a draft; deleting a draft removes them. | APPLIED |
| 171 | 20261226230000 | `project_attachments` | Files on projects (the client's contract, the scope, change orders), removable while the project is active and kept once it is closed. | APPLIED |
| 172 | 20261226240000 | `bank_statement_attachments` | Files on imported bank statements (the bank's own statement), removable while none of its lines is matched; deleting the statement removes them. | APPLIED |
| 173 | 20261226250000 | `cash_transaction_attachments` | Files on cash transfers (the bank's advice), kept with the transfer once made. | APPLIED |
| 174 | 20261226260000 | `bank_statement_mt940` | Statements read from a bank's MT940 (SWIFT) export, recorded as such. | APPLIED |
| 175 | 20261226270000 | `bank_statement_camt053` | Statements read from a bank's ISO 20022 camt.053 (XML) export, recorded as such. | APPLIED |
| 176 | 20261226280000 | `bank_statement_ofx` | Statements read from a bank's OFX (or QFX) download, recorded as such. | APPLIED |
| 177 | 20261226290000 | `posted_journal_immutable` | A posted or reversed journal's lines, amounts, accounts, date, period, currency and rate cannot be changed or deleted by any path (invariant J3); only a reversal undoes it. | APPLIED |
| 178 | 20261226300000 | `posted_invoice_immutable` | A posted customer or supplier invoice and its lines cannot be changed or deleted by any path, except what settling and e-mailing it change; a credit note corrects it. | APPLIED |
| 179 | 20261226310000 | `posted_settlement_immutable` | A posted receipt or payment cannot be changed by any path, except what settling, bouncing, depositing and e-mailing it change. | APPLIED |
| 180 | 20261226320000 | `posted_credit_note_cash_immutable` | A posted credit note (and its lines) or cash transaction cannot be changed by any path; posted invoices and credit notes are deleted only with their tenant or company. | APPLIED |
| 181 | 20261226330000 | `posted_stock_assets_payroll_immutable` | Posted stock movements, depreciation runs (and lines) and payroll runs (and lines) cannot be changed by any path, except what paying a payroll run records. | APPLIED |
| 182 | 20261226340000 | `posted_records_immutable` | Amortization postings, impairments, credit loss runs, FX revaluations, landed costs, payroll remittances, project costs, goods receipts, elimination entries and settlement allocations cannot be changed once they have their journal. | APPLIED |
| 183 | 20261226350000 | `posted_journal_balances` | A posted or reversed journal must balance in the functional currency; checked when the transaction commits, for any writer. | APPLIED |
| 184 | 20261226360000 | `posted_claims_production_assets_immutable` | Approved expense claims and their lines, completed production orders, capitalised fixed assets (cost, dates, category, number) and recurring-journal runs that made a journal cannot be changed; paying, depreciating, impairing and disposing still update their own columns. | APPLIED |
| 185 | 20261226370000 | `journal_number_index` | Partial expression index on journal_header (company, JE number as a number) for JE-n numbers of up to 18 digits, so the next JE number is read from one index entry instead of every JE journal of the company while the numbering lock is held. Found by the load test (apps/api/src/load). | APPLIED |
| 186 | 20261226380000 | `payroll_tax_allowance` | Pay items gain `taxable` (an earning left out of the income-tax base, such as a transport allowance) and `round_up_to` (a table's tax rounded up to a multiple). A tax table's amount is now its monthly tax-free allowance, and an employee's own amount on it is their allowance with family deductions. For the Lebanese salary tax from public sources (docs/lebanon/LEBANON_RULES_PUBLIC_SOURCES.md). | APPLIED |
| 187 | 20261226390000 | `rule_source` | `tax_code.source` and `payroll_element.source`: where a row's values came from when loaded from a rule pack (the Lebanese one, from public sources and not reviewed by a CPA). Screens mark such rows "Not reviewed" until the company accepts them, which clears it. NULL: entered or accepted by the company. | APPLIED |
| 188 | 20261226400000 | `payroll_gross_base` | `payroll_element.in_gross_base`: an earning that is false is paid but left out of the pay that percent-of-gross items (social security) apply to. The owner decided on 2026-12-26 that the Lebanese transport allowance is outside the NSSF base. | APPLIED |
| 189 | 20261226410000 | `payroll_settings` | `payroll_settings`, one row per company: the minimum monthly wage (company currency) a payroll run compares each line's basic pay with, flagging a line below it, never refusing it; `source` while it is a value loaded from the Lebanese pack (28,000,000 LBP, Decree 699) not yet accepted. RLS by tenant and entity, audited. | APPLIED |
| 190 | 20261226420000 | `payroll_hourly` | `payroll_element.calculation` may be HOURLY: an earning paid for hours typed on a run line (`payroll_line.details.hours`) at the basic salary divided by the item's hours a month (or an employee's own), plus the item's rate as a premium (overtime +50%, Labour Code Art. 33). Only an earning, with hours a month above zero (constraint `payroll_element_hourly_earning`). | APPLIED |
| 191 | 20261227100000 | `leave_maternity` | `employee_leave.leave_type` may be MATERNITY, counted apart in the year's balances (paid leave, not among a run's unpaid leave). The Lebanese pack gives 10 weeks on full pay as guidance (Labour Code Art. 28). | APPLIED |

---

## 3. Migration Details

### Migration 1: Extensions
```sql
-- 20261206100000_create_extensions.up.sql
CREATE EXTENSION IF NOT EXISTS "uuid-ossp";
CREATE EXTENSION IF NOT EXISTS "pgcrypto";
CREATE EXTENSION IF NOT EXISTS "citext";

-- 20261206100000_create_extensions.down.sql
DROP EXTENSION IF EXISTS "citext";
DROP EXTENSION IF EXISTS "pgcrypto";
DROP EXTENSION IF EXISTS "uuid-ossp";
```

### Migration 2: Platform Tables
```sql
-- 20261206100100_create_platform_tables.up.sql
CREATE TABLE tenant (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name VARCHAR(255) NOT NULL,
  legal_name VARCHAR(255),
  plan VARCHAR(50) NOT NULL DEFAULT 'STARTER',
  status VARCHAR(20) NOT NULL DEFAULT 'ACTIVE',
  settings JSONB DEFAULT '{}',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE plan (
  id VARCHAR(50) PRIMARY KEY,
  name VARCHAR(100) NOT NULL,
  description TEXT,
  features JSONB DEFAULT '{}',
  limits JSONB DEFAULT '{}',
  price_monthly_cents INT NOT NULL DEFAULT 0,
  is_active BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE entitlement (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  module VARCHAR(50) NOT NULL,
  enabled BOOLEAN NOT NULL DEFAULT true,
  limits JSONB DEFAULT '{}',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, module)
);

CREATE TABLE subscription (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  plan_id VARCHAR(50) NOT NULL REFERENCES plan(id),
  status VARCHAR(20) NOT NULL DEFAULT 'ACTIVE',
  current_period_start TIMESTAMPTZ NOT NULL,
  current_period_end TIMESTAMPTZ NOT NULL,
  cancel_at_period_end BOOLEAN NOT NULL DEFAULT false,
  canceled_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
```

### Migration 3: Organization Tables
```sql
-- 20261206100200_create_organization_tables.up.sql
CREATE TABLE legal_entity (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  name VARCHAR(255) NOT NULL,
  legal_name VARCHAR(255) NOT NULL,
  registration_number VARCHAR(100),
  tax_id VARCHAR(100),
  base_currency CHAR(3) NOT NULL REFERENCES currency(code),
  fiscal_year_start SMALLINT NOT NULL DEFAULT 1, -- 1=Jan
  coa_template VARCHAR(50),
  status VARCHAR(20) NOT NULL DEFAULT 'ACTIVE',
  settings JSONB DEFAULT '{}',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  created_by UUID,
  updated_by UUID
);

CREATE TABLE branch (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  legal_entity_id UUID NOT NULL REFERENCES legal_entity(id) ON DELETE CASCADE,
  name VARCHAR(255) NOT NULL,
  name_ar VARCHAR(255),
  address JSONB,
  is_active BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE department (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  legal_entity_id UUID NOT NULL REFERENCES legal_entity(id) ON DELETE CASCADE,
  parent_id UUID REFERENCES department(id),
  name VARCHAR(255) NOT NULL,
  name_ar VARCHAR(255),
  code VARCHAR(50),
  is_active BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE cost_center (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  legal_entity_id UUID NOT NULL REFERENCES legal_entity(id) ON DELETE CASCADE,
  name VARCHAR(255) NOT NULL,
  name_ar VARCHAR(255),
  code VARCHAR(50) NOT NULL,
  department_id UUID REFERENCES department(id),
  is_active BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (legal_entity_id, code)
);

CREATE TABLE profit_center (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  legal_entity_id UUID NOT NULL REFERENCES legal_entity(id) ON DELETE CASCADE,
  name VARCHAR(255) NOT NULL,
  name_ar VARCHAR(255),
  code VARCHAR(50) NOT NULL,
  is_active BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (legal_entity_id, code)
);

CREATE TABLE project (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  legal_entity_id UUID NOT NULL REFERENCES legal_entity(id) ON DELETE CASCADE,
  name VARCHAR(255) NOT NULL,
  name_ar VARCHAR(255),
  code VARCHAR(50),
  contract_id UUID,
  start_date DATE,
  end_date DATE,
  budget_amount NUMERIC(19,4),
  budget_currency CHAR(3) REFERENCES currency(code),
  revenue_recognition_method VARCHAR(50),
  status VARCHAR(20) NOT NULL DEFAULT 'ACTIVE',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE fiscal_calendar (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  legal_entity_id UUID NOT NULL REFERENCES legal_entity(id) ON DELETE CASCADE,
  name VARCHAR(100) NOT NULL,
  year SMALLINT NOT NULL,
  start_date DATE NOT NULL,
  end_date DATE NOT NULL,
  is_active BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (legal_entity_id, year)
);

CREATE TABLE period (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  fiscal_calendar_id UUID NOT NULL REFERENCES fiscal_calendar(id) ON DELETE CASCADE,
  period_number SMALLINT NOT NULL, -- 1-12 or 1-13
  name VARCHAR(100),
  start_date DATE NOT NULL,
  end_date DATE NOT NULL,
  state VARCHAR(20) NOT NULL DEFAULT 'FUTURE', -- FUTURE, OPEN, SOFT_CLOSE, CLOSED, LOCKED
  closed_at TIMESTAMPTZ,
  closed_by UUID,
  locked_at TIMESTAMPTZ,
  locked_by UUID,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (fiscal_calendar_id, period_number)
);
```

### Migration 4: Identity & Access Tables
```sql
-- 20261206100300_create_identity_tables.up.sql
CREATE TABLE "user" (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  email CITEXT NOT NULL UNIQUE,
  email_verified BOOLEAN NOT NULL DEFAULT false,
  password_hash TEXT, -- Argon2id; null if SSO-only
  mfa_enabled BOOLEAN NOT NULL DEFAULT false,
  mfa_methods JSONB DEFAULT '[]', -- [{type: 'totp', secret: '...'}, {type: 'webauthn', credential_id: '...'}]
  recovery_codes TEXT[], -- Hashed
  status VARCHAR(20) NOT NULL DEFAULT 'PENDING_VERIFICATION', -- ACTIVE, LOCKED, SUSPENDED, PENDING_VERIFICATION
  profile JSONB DEFAULT '{}', -- {firstName, lastName, firstNameAr, lastNameAr, language, timezone}
  last_login_at TIMESTAMPTZ,
  failed_login_attempts INT NOT NULL DEFAULT 0,
  locked_until TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE membership (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  tenant_id UUID NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  status VARCHAR(20) NOT NULL DEFAULT 'INVITED', -- ACTIVE, INVITED, SUSPENDED, REVOKED
  invited_by UUID REFERENCES "user"(id),
  invited_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  accepted_at TIMESTAMPTZ,
  expires_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (user_id, tenant_id)
);

CREATE TABLE role (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID REFERENCES tenant(id) ON DELETE CASCADE, -- NULL = platform role
  name VARCHAR(100) NOT NULL,
  description TEXT,
  is_system BOOLEAN NOT NULL DEFAULT false,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, name)
);

CREATE TABLE permission (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  module VARCHAR(50) NOT NULL,
  action VARCHAR(50) NOT NULL, -- create, read, update, delete, approve, post, reverse, export, configure
  description TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (module, action)
);

CREATE TABLE role_permission (
  role_id UUID NOT NULL REFERENCES role(id) ON DELETE CASCADE,
  permission_id UUID NOT NULL REFERENCES permission(id) ON DELETE CASCADE,
  scope_type VARCHAR(20) NOT NULL, -- TENANT, LEGAL_ENTITY, BRANCH, DEPARTMENT, MODULE, RECORD_OWNER, GLOBAL
  scope_id UUID, -- NULL for TENANT/GLOBAL
  granted_by UUID,
  granted_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at TIMESTAMPTZ,
  PRIMARY KEY (role_id, permission_id, scope_type, scope_id)
);

CREATE TABLE role_assignment (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  tenant_id UUID NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  role_id UUID NOT NULL REFERENCES role(id) ON DELETE CASCADE,
  scope_type VARCHAR(20) NOT NULL, -- TENANT, LEGAL_ENTITY, BRANCH, DEPARTMENT, MODULE, RECORD_OWNER
  scope_id UUID, -- entity/branch/dept ID
  granted_by UUID NOT NULL REFERENCES "user"(id),
  granted_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at TIMESTAMPTZ,
  UNIQUE (user_id, tenant_id, role_id, scope_type, scope_id)
);

CREATE TABLE sod_rule (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  name VARCHAR(255) NOT NULL,
  description TEXT,
  conflicting_permissions JSONB NOT NULL, -- [{"module":"ap","action":"invoice.create"},{"module":"ap","action":"invoice.approve"}]
  severity VARCHAR(10) NOT NULL DEFAULT 'ERROR', -- ERROR, WARNING
  applies_to VARCHAR(10) NOT NULL DEFAULT 'BOTH', -- USER, ROLE, BOTH
  is_active BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
```

### Migration 5: Master Data Tables
```sql
-- 20261206100400_create_masterdata_tables.up.sql
CREATE TABLE currency (
  code CHAR(3) PRIMARY KEY, -- ISO 4217
  name_en VARCHAR(100) NOT NULL,
  name_ar VARCHAR(100),
  symbol VARCHAR(10),
  minor_units SMALLINT NOT NULL DEFAULT 2, -- ISO 4217 minor units
  precision SMALLINT NOT NULL DEFAULT 4, -- Buffer digits for calculations
  is_active BOOLEAN NOT NULL DEFAULT true,
  is_base BOOLEAN NOT NULL DEFAULT false, -- Only one per system
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE exchange_rate (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  from_currency CHAR(3) NOT NULL REFERENCES currency(code),
  to_currency CHAR(3) NOT NULL REFERENCES currency(code),
  rate_type VARCHAR(20) NOT NULL, -- SPOT, CLOSING, AVERAGE, AGREED, HISTORICAL
  rate NUMERIC(19,8) NOT NULL, -- 1 from_currency = X to_currency
  effective_at TIMESTAMPTZ NOT NULL,
  source VARCHAR(50) NOT NULL, -- CENTRAL_BANK, PROVIDER, MANUAL, CALCULATED
  source_reference TEXT, -- URL, file, agreement ID
  is_official BOOLEAN NOT NULL DEFAULT false,
  created_by UUID,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (from_currency, to_currency, rate_type, effective_at)
);

CREATE TABLE tax_code (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  legal_entity_id UUID REFERENCES legal_entity(id) ON DELETE CASCADE, -- NULL = tenant template
  code VARCHAR(50) NOT NULL,
  name_en VARCHAR(255) NOT NULL,
  name_ar VARCHAR(255),
  rate NUMERIC(19,4) NOT NULL, -- Percentage (e.g., 11.0000 for 11%)
  type VARCHAR(20) NOT NULL, -- VAT, WHT, INCOME, CUSTOM
  recoverability VARCHAR(20), -- FULL, PARTIAL, NONE
  calculation_basis VARCHAR(50), -- NET, GROSS, QUANTITY
  effective_from DATE NOT NULL,
  effective_to DATE,
  reporting_box VARCHAR(50), -- For tax return mapping
  is_active BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (legal_entity_id, code, effective_from)
);
```

### Migration 6: Accounting Core Tables
```sql
-- 20261206100500_create_accounting_core_tables.up.sql
CREATE TABLE chart_of_accounts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  legal_entity_id UUID NOT NULL REFERENCES legal_entity(id) ON DELETE CASCADE,
  name VARCHAR(255) NOT NULL,
  name_ar VARCHAR(255),
  description TEXT,
  version VARCHAR(20) NOT NULL DEFAULT '1.0.0',
  is_active BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (legal_entity_id, name)
);

CREATE TABLE account (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  chart_of_accounts_id UUID NOT NULL REFERENCES chart_of_accounts(id) ON DELETE CASCADE,
  parent_id UUID REFERENCES account(id),
  code VARCHAR(50) NOT NULL,
  name_en VARCHAR(255) NOT NULL,
  name_ar VARCHAR(255) NOT NULL,
  account_type VARCHAR(20) NOT NULL, -- ASSET, LIABILITY, EQUITY, REVENUE, EXPENSE
  normal_balance VARCHAR(10) NOT NULL, -- DEBIT, CREDIT
  is_control_account BOOLEAN NOT NULL DEFAULT false,
  is_active BOOLEAN NOT NULL DEFAULT true,
  active_from DATE NOT NULL DEFAULT CURRENT_DATE,
  active_to DATE,
  blocked_for_posting BOOLEAN NOT NULL DEFAULT false,
  reconciliation_required BOOLEAN NOT NULL DEFAULT false,
  currency_restriction CHAR(3) REFERENCES currency(code),
  cash_flow_classification VARCHAR(20), -- OPERATING, INVESTING, FINANCING
  intercompany_designation BOOLEAN NOT NULL DEFAULT false,
  dimension_requirements JSONB DEFAULT '[]', -- [{"dimension":"cost_center","required":true}]
  tax_reporting_mappings JSONB DEFAULT '[]',
  opening_balance NUMERIC(19,4) DEFAULT 0,
  opening_balance_currency CHAR(3) REFERENCES currency(code),
  migration_metadata JSONB,
  sort_order INT NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  created_by UUID,
  updated_by UUID,
  UNIQUE (chart_of_accounts_id, code)
);

CREATE TABLE journal_header (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  legal_entity_id UUID NOT NULL REFERENCES legal_entity(id) ON DELETE CASCADE,
  journal_number VARCHAR(100) NOT NULL,
  source VARCHAR(50) NOT NULL, -- MANUAL, AR_INVOICE, AP_INVOICE, PAYROLL, DEPRECIATION, FX_REVAL, OPENING, ADJUSTMENT, REVERSAL, MIGRATION
  document_reference JSONB, -- {type, id, number}
  accounting_date DATE NOT NULL,
  document_date DATE NOT NULL,
  period_id UUID NOT NULL REFERENCES period(id),
  transaction_currency CHAR(3) NOT NULL REFERENCES currency(code),
  exchange_rate NUMERIC(19,8) NOT NULL,
  functional_currency CHAR(3) NOT NULL REFERENCES currency(code),
  description TEXT,
  description_ar TEXT,
  attachment_ids UUID[],
  status VARCHAR(20) NOT NULL DEFAULT 'DRAFT', -- DRAFT, SUBMITTED, APPROVED, POSTED, REJECTED, CANCELLED, REVERSED
  posting_rule_version VARCHAR(50),
  idempotency_key VARCHAR(255) NOT NULL,
  created_by UUID NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  submitted_by UUID,
  submitted_at TIMESTAMPTZ,
  approved_by UUID,
  approved_at TIMESTAMPTZ,
  posted_by UUID,
  posted_at TIMESTAMPTZ,
  reversed_by UUID,
  reversed_at TIMESTAMPTZ,
  reversal_journal_id UUID REFERENCES journal_header(id),
  reversal_reason TEXT,
  UNIQUE (legal_entity_id, journal_number),
  UNIQUE (legal_entity_id, idempotency_key)
);

CREATE TABLE journal_line (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  journal_id UUID NOT NULL REFERENCES journal_header(id) ON DELETE CASCADE,
  line_number INT NOT NULL,
  account_id UUID NOT NULL REFERENCES account(id),
  debit_txn NUMERIC(19,6), -- Transaction currency
  credit_txn NUMERIC(19,6),
  debit_func NUMERIC(19,4) NOT NULL DEFAULT 0, -- Functional currency
  credit_func NUMERIC(19,4) NOT NULL DEFAULT 0,
  currency CHAR(3) NOT NULL REFERENCES currency(code),
  exchange_rate NUMERIC(19,8) NOT NULL,
  customer_id UUID REFERENCES customer(id),
  supplier_id UUID REFERENCES supplier(id),
  employee_id UUID REFERENCES employee(id),
  asset_id UUID REFERENCES asset(id),
  project_id UUID REFERENCES project(id),
  cost_center_id UUID REFERENCES cost_center(id),
  department_id UUID REFERENCES department(id),
  profit_center_id UUID REFERENCES profit_center(id),
  branch_id UUID REFERENCES branch(id),
  tax_code_id UUID REFERENCES tax_code(id),
  tax_amount_func NUMERIC(19,4),
  tax_classification VARCHAR(50),
  description TEXT,
  description_ar TEXT,
  source_line_reference VARCHAR(255),
  CHECK (
    (debit_func > 0 AND credit_func = 0) OR
    (debit_func = 0 AND credit_func > 0) OR
    (debit_func = 0 AND credit_func = 0)
  ),
  CHECK (debit_func >= 0 AND credit_func >= 0)
);

CREATE TABLE posting_rule (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  legal_entity_id UUID REFERENCES legal_entity(id) ON DELETE CASCADE, -- NULL = tenant template
  event_type VARCHAR(100) NOT NULL,
  version VARCHAR(20) NOT NULL,
  effective_from DATE NOT NULL,
  effective_to DATE,
  conditions JSONB NOT NULL DEFAULT '[]',
  account_resolution JSONB NOT NULL DEFAULT '[]',
  dimension_resolution JSONB NOT NULL DEFAULT '[]',
  tax_resolution JSONB NOT NULL DEFAULT '[]',
  fx_rate_selection JSONB NOT NULL DEFAULT '{}',
  is_active BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (legal_entity_id, event_type, version)
);
```

### Migration 7: Audit Event Table (Partitioned)
```sql
-- 20261206100600_create_audit_tables.up.sql
CREATE TABLE audit_event (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  timestamp TIMESTAMPTZ NOT NULL DEFAULT now(),
  correlation_id UUID,
  actor_type VARCHAR(20) NOT NULL, -- USER, SYSTEM, API_KEY, PLATFORM_OP
  actor_id UUID,
  actor_ip INET,
  actor_user_agent TEXT,
  action VARCHAR(100) NOT NULL,
  subject_type VARCHAR(100) NOT NULL,
  subject_id UUID,
  tenant_id UUID NOT NULL,
  legal_entity_id UUID,
  before_state JSONB,
  after_state JSONB,
  result VARCHAR(20) NOT NULL, -- SUCCESS, FAILURE, DENIED
  error_code VARCHAR(50),
  metadata JSONB DEFAULT '{}',
  previous_hash BYTEA,
  row_hash BYTEA NOT NULL
) PARTITION BY RANGE (tenant_id, timestamp);

-- Monthly partitions (example for first year)
CREATE TABLE audit_event_2026_12 PARTITION OF audit_event
  FOR VALUES FROM ('00000000-0000-0000-0000-000000000000', '2026-12-01') TO ('ffffffff-ffff-ffff-ffff-ffffffffffff', '2027-01-01');

CREATE TABLE audit_event_2027_01 PARTITION OF audit_event
  FOR VALUES FROM ('00000000-0000-0000-0000-000000000000', '2027-01-01') TO ('ffffffff-ffff-ffff-ffff-ffffffffffff', '2027-02-01');
-- ... continue for each month

CREATE INDEX idx_audit_tenant_time ON audit_event (tenant_id, timestamp DESC);
CREATE INDEX idx_audit_entity_time ON audit_event (legal_entity_id, timestamp DESC);
CREATE INDEX idx_audit_actor_time ON audit_event (actor_id, timestamp DESC);
CREATE INDEX idx_audit_correlation ON audit_event (correlation_id);
CREATE INDEX idx_audit_action ON audit_event (action);
```

### Migration 8: Outbox Table
```sql
-- 20261206100700_create_outbox_table.up.sql
CREATE TABLE outbox_event (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  aggregate_type VARCHAR(100) NOT NULL,
  aggregate_id UUID NOT NULL,
  event_type VARCHAR(100) NOT NULL,
  payload JSONB NOT NULL,
  metadata JSONB DEFAULT '{}',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  published_at TIMESTAMPTZ,
  attempts INT NOT NULL DEFAULT 0,
  last_error TEXT
);

CREATE INDEX idx_outbox_unpublished ON outbox_event (created_at)
  WHERE published_at IS NULL;
```

### Migration 10: RLS Policies (Applied After All Tables Created)
```sql
-- 20261206100900_create_rls_policies.up.sql
-- Function to get current tenant/entity from session
CREATE OR REPLACE FUNCTION get_current_tenant_id() RETURNS UUID AS $$
  SELECT current_setting('app.current_tenant_id')::UUID;
$$ LANGUAGE sql STABLE SECURITY DEFINER;

CREATE OR REPLACE FUNCTION get_current_entity_id() RETURNS UUID AS $$
  SELECT current_setting('app.current_entity_id')::UUID;
$$ LANGUAGE sql STABLE SECURITY DEFINER;

-- Apply to all tenant-scoped tables
-- Example for journal_header (repeat for all tables in section 4.2 of ADR-003)
ALTER TABLE journal_header ENABLE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation ON journal_header
  USING (tenant_id = get_current_tenant_id());

CREATE POLICY entity_isolation ON journal_header
  USING (legal_entity_id = get_current_entity_id());

-- Repeat for: journal_line, account, chart_of_accounts, period, fiscal_calendar,
-- customer, supplier, item, employee, warehouse, cashbox, bank_account,
-- asset, project, budget, tax_code, posting_rule, audit_event, attachment, etc.

-- Application role (no BYPASSRLS)
CREATE ROLE impact_erp_app NOINHERIT NOBYPASSRLS;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO impact_erp_app;

-- Maintenance role (audited)
CREATE ROLE impact_erp_maintenance BYPASSRLS;
-- Granted only via break-glass procedure
```

### Migration 12: Seed Reference Data
```sql
-- 20261206101100_seed_reference_data.up.sql
-- Insert base currencies
INSERT INTO currency (code, name_en, name_ar, symbol, minor_units, precision, is_base) VALUES
  ('USD', 'US Dollar', 'دولار أمريكي', '$', 2, 4, false),
  ('LBP', 'Lebanese Pound', 'ليرة لبنانية', 'ل.ل.', 0, 4, false),
  ('EUR', 'Euro', 'يورو', '€', 2, 4, false),
  ('GBP', 'British Pound', 'جنيه إسترليني', '£', 2, 4, false);

-- Insert default plans
INSERT INTO plan (id, name, description, features, limits, price_monthly_cents) VALUES
  ('STARTER', 'Starter', 'Basic accounting for small businesses', '{"accounting":true,"ar":true,"ap":true}', '{"users":5,"entities":1}', 0),
  ('PROFESSIONAL', 'Professional', 'Full ERP for growing businesses', '{"accounting":true,"ar":true,"ap":true,"inventory":true,"assets":true,"projects":true}', '{"users":25,"entities":5}', 29900),
  ('ENTERPRISE', 'Enterprise', 'Complete ERP for large organizations', '{"all":true}', '{"users":-1,"entities":-1}', 99900);

-- Insert system roles
INSERT INTO role (id, name, description, is_system) VALUES
  ('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaa1', 'platform_operator', 'Platform operations', true),
  ('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaa2', 'tenant_admin', 'Tenant administration', true),
  ('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaa3', 'finance_director', 'Finance director/controller', true),
  ('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaa4', 'chief_accountant', 'Chief accountant', true),
  ('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaa5', 'general_accountant', 'General accountant', true),
  ('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaa6', 'ap_clerk', 'AP clerk', true),
  ('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaa7', 'ar_clerk', 'AR clerk', true),
  ('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaa8', 'cashier', 'Cashier/treasury', true),
  ('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaa9', 'procurement_officer', 'Procurement officer', true),
  ('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaa10', 'sales_officer', 'Sales officer', true),
  ('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaa11', 'warehouse_operator', 'Warehouse operator', true),
  ('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaa12', 'payroll_officer', 'Payroll officer', true),
  ('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaa13', 'auditor', 'Auditor/read-only', true),
  ('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaa14', 'executive', 'Executive', true);

-- Insert all permissions
INSERT INTO permission (module, action, description) VALUES
  -- Platform
  ('platform','tenant.configure','Manage tenant settings'),
  ('platform','tenant.lifecycle','Manage tenant lifecycle'),
  ('platform','user.manage','Manage platform users'),
  -- Organization
  ('organization','entity.create','Create legal entities'),
  ('organization','entity.read','Read legal entities'),
  ('organization','entity.update','Update legal entities'),
  ('organization','entity.delete','Delete legal entities'),
  ('organization','period.manage','Manage fiscal periods'),
  ('organization','period.close','Close fiscal periods'),
  ('organization','period.reopen','Reopen fiscal periods'),
  -- Identity
  ('identity','user.create','Create users'),
  ('identity','user.read','Read users'),
  ('identity','user.update','Update users'),
  ('identity','user.delete','Delete users'),
  ('identity','role.assign','Assign roles'),
  ('identity','permission.manage','Manage permissions'),
  -- Accounting
  ('accounting','coa.manage','Manage chart of accounts'),
  ('accounting','journal.create','Create journal entries'),
  ('accounting','journal.read','Read journal entries'),
  ('accounting','journal.update','Update journal entries'),
  ('accounting','journal.delete','Delete journal entries'),
  ('accounting','journal.submit','Submit journal for approval'),
  ('accounting','journal.approve','Approve journal entries'),
  ('accounting','journal.post','Post journal entries'),
  ('accounting','journal.reverse','Reverse journal entries'),
  ('accounting','period.close','Close accounting periods'),
  ('accounting','period.reopen','Reopen accounting periods'),
  ('accounting','report.view','View financial reports'),
  ('accounting','report.export','Export financial reports'),
  -- AR
  ('ar','customer.create','Create customers'),
  ('ar','customer.read','Read customers'),
  ('ar','customer.update','Update customers'),
  ('ar','invoice.create','Create invoices'),
  ('ar','invoice.read','Read invoices'),
  ('ar','invoice.approve','Approve invoices'),
  ('ar','receipt.create','Create receipts'),
  ('ar','receipt.allocate','Allocate receipts'),
  -- AP
  ('ap','supplier.create','Create suppliers'),
  ('ap','supplier.read','Read suppliers'),
  ('ap','supplier.update','Update suppliers'),
  ('ap','invoice.create','Create supplier invoices'),
  ('ap','invoice.read','Read supplier invoices'),
  ('ap','invoice.approve','Approve supplier invoices'),
  ('ap','payment.create','Create payments'),
  ('ap','payment.release','Release payments'),
  -- ... continue for all modules
;
```

---

## 4. Migration Execution Log

Development database (`impact_erp`), read from `schema_migrations` on 2026-12-26. No staging or production database exists yet.

| Migration | Applied at (UTC) | Applied by | Duration | Checksum (first 12) | Status |
|-----------|------------------|------------|----------|---------------------|--------|
| 20261206100000 | 2026-12-07 07:44 | migration runner (dev) | 4 ms | 3205b052b21a | APPLIED |
| 20261206100100 | 2026-12-07 15:32 | migration runner (dev) | 0 ms | c2609d243df4 | APPLIED |
| 20261206100200 | 2026-12-07 15:32 | migration runner (dev) | 0 ms | aa0d6d000fed | APPLIED |
| 20261206100300 | 2026-12-07 15:32 | migration runner (dev) | 0 ms | d70835c3f01c | APPLIED |
| 20261206100400 | 2026-12-07 15:32 | migration runner (dev) | 0 ms | da9599134d51 | APPLIED |
| 20261206100500 | 2026-12-07 15:32 | migration runner (dev) | 0 ms | 61c1f3f07f90 | APPLIED |
| 20261206100600 | 2026-12-07 15:32 | migration runner (dev) | 0 ms | c065ca4256e1 | APPLIED |
| 20261206100700 | 2026-12-07 15:32 | migration runner (dev) | 0 ms | 8884dd33a8d7 | APPLIED |
| 20261206100800 | 2026-12-07 15:32 | migration runner (dev) | 0 ms | 27802d107eef | APPLIED |
| 20261206100900 | 2026-12-07 15:32 | migration runner (dev) | 0 ms | 4e1a6b8125fb | APPLIED |
| 20261206101000 | 2026-12-07 15:32 | migration runner (dev) | 0 ms | 06c7d2f53e78 | APPLIED |
| 20261206101100 | 2026-12-07 15:32 | migration runner (dev) | 0 ms | 6aa82cdb2f61 | APPLIED |
| 20261206101300 | 2026-12-07 15:32 | migration runner (dev) | 0 ms | 1b8026407526 | APPLIED |
| 20261206101400 | 2026-12-07 15:32 | migration runner (dev) | 0 ms | 1a94e37f799d | APPLIED |
| 20261206101500 | 2026-12-07 15:32 | migration runner (dev) | 0 ms | bdb142417711 | APPLIED |
| 20261206101600 | 2026-12-07 15:32 | migration runner (dev) | 0 ms | 7a2eac5386af | APPLIED |
| 20261207100000 | 2026-12-07 15:32 | migration runner (dev) | 0 ms | c04e65194a85 | APPLIED |
| 20261207110000 | 2026-12-07 15:52 | migration runner (dev) | 20 ms | 189066ed1b5a | APPLIED |
| 20261207110100 | 2026-12-07 15:52 | migration runner (dev) | 39 ms | 8ec0558d0e10 | APPLIED |
| 20261207120000 | 2026-12-07 16:15 | migration runner (dev) | 30 ms | fc4e0bf972b5 | APPLIED |
| 20261207130000 | 2026-12-07 16:32 | migration runner (dev) | 3 ms | 8948a377c5fc | APPLIED |
| 20261207140000 | 2026-12-07 18:09 | migration runner (dev) | 15 ms | 73763b14dc59 | APPLIED |
| 20261207150000 | 2026-12-07 18:17 | migration runner (dev) | 5 ms | 1dd18cac1549 | APPLIED |
| 20261207160000 | 2026-12-07 18:25 | migration runner (dev) | 5 ms | 99ec8aa29f3c | APPLIED |
| 20261207170000 | 2026-12-07 18:31 | migration runner (dev) | 5 ms | dbbb302229f4 | APPLIED |
| 20261207180000 | 2026-12-07 18:55 | migration runner (dev) | 6 ms | 6c07d38e7a84 | APPLIED |
| 20261207190000 | 2026-12-07 19:05 | migration runner (dev) | 4 ms | 3872cb88917e | APPLIED |
| 20261207200000 | 2026-12-07 19:17 | migration runner (dev) | 3 ms | d97dd8e4fd0d | APPLIED |
| 20261207210000 | 2026-12-07 19:33 | migration runner (dev) | 4 ms | 9281cd27a501 | APPLIED |
| 20261207220000 | 2026-12-07 20:09 | migration runner (dev) | 13 ms | 700a01d26b68 | APPLIED |
| 20261207230000 | 2026-12-07 20:18 | migration runner (dev) | 4 ms | 41dc41b5bc21 | APPLIED |
| 20261207240000 | 2026-12-07 20:23 | migration runner (dev) | 10 ms | 9b41957e1d76 | APPLIED |
| 20261207250000 | 2026-12-07 20:26 | migration runner (dev) | 4 ms | 4e4ce378510b | APPLIED |
| 20261207260000 | 2026-12-07 20:28 | migration runner (dev) | 3 ms | fb909e72edd5 | APPLIED |
| 20261207270000 | 2026-12-07 20:32 | migration runner (dev) | 12 ms | 1b1cc7b99af0 | APPLIED |
| 20261207280000 | 2026-12-07 20:37 | migration runner (dev) | 4 ms | 88a9226a5c0f | APPLIED |
| 20261207290000 | 2026-12-07 20:46 | migration runner (dev) | 4 ms | 6ec72e30fd0b | APPLIED |
| 20261207300000 | 2026-12-07 21:07 | migration runner (dev) | 12 ms | 5499b355329b | APPLIED |
| 20261207310000 | 2026-12-07 21:10 | migration runner (dev) | 7 ms | 67eeb4192a5b | APPLIED |
| 20261207320000 | 2026-12-07 21:15 | migration runner (dev) | 22 ms | 7caebd713d77 | APPLIED |
| 20261207330000 | 2026-12-07 21:24 | migration runner (dev) | 7 ms | cd6bd43ed180 | APPLIED |
| 20261208100000 | 2026-12-08 05:24 | migration runner (dev) | 14 ms | 6c638f15d338 | APPLIED |
| 20261208110000 | 2026-12-08 05:35 | migration runner (dev) | 3 ms | d233ccb830cf | APPLIED |
| 20261208120000 | 2026-12-08 05:41 | migration runner (dev) | 23 ms | dd55c027175d | APPLIED |
| 20261208130000 | 2026-12-08 06:04 | migration runner (dev) | 27 ms | dc8c37133a26 | APPLIED |
| 20261208140000 | 2026-12-08 06:26 | migration runner (dev) | 29 ms | a8044f0c3e72 | APPLIED |
| 20261208150000 | 2026-12-08 06:33 | migration runner (dev) | 6 ms | ee3bd9e5262a | APPLIED |
| 20261208160000 | 2026-12-08 06:42 | migration runner (dev) | 7 ms | 9431453cca76 | APPLIED |
| 20261208170000 | 2026-12-08 07:14 | migration runner (dev) | 7 ms | 78bfec4555a7 | APPLIED |
| 20261208180000 | 2026-12-08 08:12 | migration runner (dev) | 16 ms | 9129467a9f1d | APPLIED |
| 20261208190000 | 2026-12-08 08:20 | migration runner (dev) | 37 ms | 81d799575e21 | APPLIED |
| 20261208200000 | 2026-12-08 09:29 | migration runner (dev) | 12 ms | f9030aab0dd2 | APPLIED |
| 20261208210000 | 2026-12-08 09:35 | migration runner (dev) | 6 ms | 6a9263d0f842 | APPLIED |
| 20261208220000 | 2026-12-08 09:52 | migration runner (dev) | 27 ms | 76e5e4300104 | APPLIED |
| 20261208230000 | 2026-12-08 10:44 | migration runner (dev) | 15 ms | b29805408fd2 | APPLIED |
| 20261208235000 | 2026-12-08 12:05 | migration runner (dev) | 4 ms | 7125c4a88f64 | APPLIED |
| 20261208235500 | 2026-12-08 12:33 | migration runner (dev) | 15 ms | a5c3ae6d8e8c | APPLIED |
| 20261211120000 | 2026-12-11 23:35 | migration runner (dev) | 6 ms | c154e07606a9 | APPLIED |
| 20261212090000 | 2026-12-11 23:38 | migration runner (dev) | 7 ms | 7f00e336bb1e | APPLIED |
| 20261212120000 | 2026-12-12 13:36 | migration runner (dev) | 23 ms | dcd1be2b67f4 | APPLIED |
| 20261214120000 | 2026-12-14 14:37 | migration runner (dev) | 17 ms | 0c1597958d51 | APPLIED |
| 20261214150000 | 2026-12-14 14:56 | migration runner (dev) | 10 ms | 952cae2d6211 | APPLIED |
| 20261214180000 | 2026-12-14 15:14 | migration runner (dev) | 12 ms | 06126b062c5f | APPLIED |
| 20261214210000 | 2026-12-14 15:57 | migration runner (dev) | 7 ms | 748262706526 | APPLIED |
| 20261214230000 | 2026-12-14 16:14 | migration runner (dev) | 14 ms | c4380676e3b0 | APPLIED |
| 20261215090000 | 2026-12-14 17:51 | migration runner (dev) | 7 ms | 072b149dd06b | APPLIED |
| 20261215120000 | 2026-12-14 18:38 | migration runner (dev) | 19 ms | a389f71662eb | APPLIED |
| 20261215140000 | 2026-12-14 19:38 | migration runner (dev) | 4 ms | e515c3c44d16 | APPLIED |
| 20261215160000 | 2026-12-14 19:43 | migration runner (dev) | 4 ms | c397db2a9d25 | APPLIED |
| 20261215180000 | 2026-12-15 18:05 | migration runner (dev) | 13 ms | 23ef9766173b | APPLIED |
| 20261215200000 | 2026-12-15 19:41 | migration runner (dev) | 26 ms | b891f78b5ca9 | APPLIED |
| 20261215210000 | 2026-12-15 20:45 | migration runner (dev) | 4 ms | 9a5c7d474f1b | APPLIED |
| 20261215220000 | 2026-12-15 21:11 | migration runner (dev) | 37 ms | 1a329658d7b4 | APPLIED |
| 20261215230000 | 2026-12-15 21:34 | migration runner (dev) | 5 ms | 20768ad142a4 | APPLIED |
| 20261216100000 | 2026-12-16 05:25 | migration runner (dev) | 26 ms | 9580b8f95e31 | APPLIED |
| 20261216110000 | 2026-12-16 05:47 | migration runner (dev) | 5 ms | b75910dc4da2 | APPLIED |
| 20261216120000 | 2026-12-16 06:11 | migration runner (dev) | 306 ms | 24a85a2a3f3f | APPLIED |
| 20261216130000 | 2026-12-16 09:31 | migration runner (dev) | 11 ms | 14b86e710ad7 | APPLIED |
| 20261216140000 | 2026-12-16 20:41 | migration runner (dev) | 46 ms | 1dba30714719 | APPLIED |
| 20261217100000 | 2026-12-17 04:23 | migration runner (dev) | 43 ms | a77c59fc4907 | APPLIED |
| 20261217120000 | 2026-12-17 08:19 | migration runner (dev) | 19 ms | a737155aa00b | APPLIED |
| 20261218100000 | 2026-12-18 20:54 | migration runner (dev) | 16 ms | 36ad6ffbd459 | APPLIED |
| 20261218110000 | 2026-12-18 21:33 | migration runner (dev) | 12 ms | f6ec4994c7be | APPLIED |
| 20261219100000 | 2026-12-18 22:25 | migration runner (dev) | 18 ms | 91913de5a6a9 | APPLIED |
| 20261219110000 | 2026-12-19 07:18 | migration runner (dev) | 11 ms | 3cfd0643b276 | APPLIED |
| 20261219120000 | 2026-12-19 07:28 | migration runner (dev) | 5 ms | 66ba41c6baa1 | APPLIED |
| 20261219130000 | 2026-12-19 07:40 | migration runner (dev) | 18 ms | 6cb7881f6170 | APPLIED |
| 20261219140000 | 2026-12-19 07:52 | migration runner (dev) | 7 ms | 9e20f227c0a9 | APPLIED |
| 20261219150000 | 2026-12-19 16:57 | migration runner (dev) | 5 ms | 42027931102c | APPLIED |
| 20261219160000 | 2026-12-19 17:49 | migration runner (dev) | 45 ms | 1c7c748a5610 | APPLIED |
| 20261219170000 | 2026-12-19 18:21 | migration runner (dev) | 91 ms | 69b4a2491010 | APPLIED |
| 20261219190000 | 2026-12-19 18:46 | migration runner (dev) | 10 ms | d09d373cfaeb | APPLIED |
| 20261219210000 | 2026-12-19 19:02 | migration runner (dev) | 41 ms | 0f680d0a3a0e | APPLIED |
| 20261219230000 | 2026-12-19 19:17 | migration runner (dev) | 32 ms | c95b51b2d14d | APPLIED |
| 20261220090000 | 2026-12-19 19:36 | migration runner (dev) | 5 ms | d4160f9f0036 | APPLIED |
| 20261220110000 | 2026-12-19 20:00 | migration runner (dev) | 11 ms | a8cbde0e177e | APPLIED |
| 20261220130000 | 2026-12-19 20:25 | migration runner (dev) | 13 ms | 7e5e12a382f7 | APPLIED |
| 20261220150000 | 2026-12-19 21:55 | migration runner (dev) | 45 ms | f554448a98c4 | APPLIED |
| 20261220170000 | 2026-12-19 22:23 | migration runner (dev) | 48 ms | a8f6c41dff87 | APPLIED |
| 20261220190000 | 2026-12-20 09:13 | migration runner (dev) | 40 ms | d32e698613d4 | APPLIED |
| 20261221090000 | 2026-12-20 10:58 | migration runner (dev) | 29 ms | d8d5c8eab30a | APPLIED |
| 20261221100000 | 2026-12-20 11:17 | migration runner (dev) | 10 ms | 11dceaae4469 | APPLIED |
| 20261221110000 | 2026-12-20 11:31 | migration runner (dev) | 11 ms | c1904d05853c | APPLIED |
| 20261221120000 | 2026-12-20 11:52 | migration runner (dev) | 25 ms | fb7bf21526eb | APPLIED |
| 20261221130000 | 2026-12-20 12:13 | migration runner (dev) | 19 ms | 65cbcc175f9d | APPLIED |
| 20261221140000 | 2026-12-20 12:51 | migration runner (dev) | 5 ms | f419c632c495 | APPLIED |
| 20261221150000 | 2026-12-20 13:35 | migration runner (dev) | 9 ms | 625b51cc7db5 | APPLIED |
| 20261221160000 | 2026-12-20 13:46 | migration runner (dev) | 7 ms | c35af9a8f188 | APPLIED |
| 20261221170000 | 2026-12-20 14:00 | migration runner (dev) | 6 ms | cd58d91f3a63 | APPLIED |
| 20261221180000 | 2026-12-20 14:10 | migration runner (dev) | 18 ms | 6eb41987cc2a | APPLIED |
| 20261221190000 | 2026-12-20 14:43 | migration runner (dev) | 13 ms | bb9b782261b0 | APPLIED |
| 20261221200000 | 2026-12-20 15:00 | migration runner (dev) | 11 ms | 0bed1c00eaff | APPLIED |
| 20261222100000 | 2026-12-20 17:51 | migration runner (dev) | 11 ms | 298f567cf823 | APPLIED |
| 20261222110000 | 2026-12-20 18:24 | migration runner (dev) | 11 ms | c8c2928fb440 | APPLIED |
| 20261222120000 | 2026-12-20 19:52 | migration runner (dev) | 10 ms | 388101e6bd69 | APPLIED |
| 20261222140000 | 2026-12-22 17:53 | migration runner (dev) | 7 ms | c18df7f1fe08 | APPLIED |
| 20261222150000 | 2026-12-22 18:13 | migration runner (dev) | 4 ms | cb681103d38c | APPLIED |
| 20261222160000 | 2026-12-22 18:21 | migration runner (dev) | 58 ms | 36214261660e | APPLIED |
| 20261222170000 | 2026-12-22 18:35 | migration runner (dev) | 8 ms | 3620348e1a0c | APPLIED |
| 20261222180000 | 2026-12-22 19:07 | migration runner (dev) | 6 ms | 018b49760130 | APPLIED |
| 20261222190000 | 2026-12-22 19:46 | migration runner (dev) | 35 ms | f59df70b4b69 | APPLIED |
| 20261222200000 | 2026-12-22 19:58 | migration runner (dev) | 9 ms | df28f8c5e790 | APPLIED |
| 20261222210000 | 2026-12-22 20:12 | migration runner (dev) | 34 ms | fc8a8d4b8c25 | APPLIED |
| 20261222220000 | 2026-12-22 20:29 | migration runner (dev) | 17 ms | 7a2307def8f9 | APPLIED |
| 20261222230000 | 2026-12-22 20:48 | migration runner (dev) | 47 ms | 3a96a7303688 | APPLIED |
| 20261223100000 | 2026-12-23 04:18 | migration runner (dev) | 39 ms | ee4ab5745cb6 | APPLIED |
| 20261223110000 | 2026-12-23 04:35 | migration runner (dev) | 7 ms | a0e3bdd532f4 | APPLIED |
| 20261223120000 | 2026-12-23 05:09 | migration runner (dev) | 48 ms | 5c524c59faa5 | APPLIED |
| 20261223130000 | 2026-12-23 05:29 | migration runner (dev) | 11 ms | 2b02287aa9d8 | APPLIED |
| 20261223140000 | 2026-12-23 05:39 | migration runner (dev) | 13 ms | 95d92fbe7aff | APPLIED |
| 20261223150000 | 2026-12-23 05:53 | migration runner (dev) | 60 ms | 839fd581ca68 | APPLIED |
| 20261223160000 | 2026-12-23 07:10 | migration runner (dev) | 11 ms | 9541fb5f8043 | APPLIED |
| 20261223170000 | 2026-12-23 08:04 | migration runner (dev) | 35 ms | 1dec2a13ad9a | APPLIED |
| 20261223180000 | 2026-12-23 10:44 | migration runner (dev) | 6 ms | da6458b58be8 | APPLIED |
| 20261223190000 | 2026-12-23 11:04 | migration runner (dev) | 9 ms | 18b357425583 | APPLIED |
| 20261223200000 | 2026-12-23 11:39 | migration runner (dev) | 10 ms | 2bf0c91ad92d | APPLIED |
| 20261223210000 | 2026-12-23 11:55 | migration runner (dev) | 12 ms | 090440259708 | APPLIED |
| 20261223220000 | 2026-12-23 12:23 | migration runner (dev) | 13 ms | db49da476bf3 | APPLIED |
| 20261223230000 | 2026-12-23 13:18 | migration runner (dev) | 6 ms | e0721195434a | APPLIED |
| 20261224090000 | 2026-12-23 13:31 | migration runner (dev) | 9 ms | 63d2c90a434d | APPLIED |
| 20261224100000 | 2026-12-23 13:44 | migration runner (dev) | 49 ms | 3f41cc86a527 | APPLIED |
| 20261224110000 | 2026-12-23 14:26 | migration runner (dev) | 42 ms | 7945aa30348e | APPLIED |
| 20261224120000 | 2026-12-23 15:02 | migration runner (dev) | 5 ms | 420105e4ad31 | APPLIED |
| 20261224130000 | 2026-12-23 15:26 | migration runner (dev) | 40 ms | 7672849baaaf | APPLIED |
| 20261224140000 | 2026-12-23 15:56 | migration runner (dev) | 19 ms | 9f672549408b | APPLIED |
| 20261224150000 | 2026-12-23 16:35 | migration runner (dev) | 74 ms | 24e551006fe5 | APPLIED |
| 20261224160000 | 2026-12-23 17:05 | migration runner (dev) | 9 ms | bc3585747b40 | APPLIED |
| 20261224170000 | 2026-12-23 17:17 | migration runner (dev) | 26 ms | 75c6a59fe4ce | APPLIED |
| 20261224180000 | 2026-12-23 18:18 | migration runner (dev) | 32 ms | f4ab9d658a46 | APPLIED |
| 20261224190000 | 2026-12-23 18:56 | migration runner (dev) | 21 ms | 6fe07c966fca | APPLIED |
| 20261225090000 | 2026-12-24 13:14 | migration runner (dev) | 57 ms | 62cb5feb4150 | APPLIED |
| 20261225110000 | 2026-12-24 13:34 | migration runner (dev) | 493 ms | f1e60af4f839 | APPLIED |
| 20261225130000 | 2026-12-24 13:53 | migration runner (dev) | 28 ms | 4bc2575794f9 | APPLIED |
| 20261225150000 | 2026-12-24 14:11 | migration runner (dev) | 13 ms | 280917920111 | APPLIED |
| 20261225170000 | 2026-12-24 14:30 | migration runner (dev) | 33 ms | a9986beeda59 | APPLIED |
| 20261225190000 | 2026-12-24 14:42 | migration runner (dev) | 11 ms | cd81ee189013 | APPLIED |
| 20261225210000 | 2026-12-24 14:59 | migration runner (dev) | 11 ms | 93c699e722ec | APPLIED |
| 20261226100000 | 2026-12-24 20:01 | migration runner (dev) | 15 ms | d5340e044974 | APPLIED |
| 20261226110000 | 2026-12-24 20:20 | migration runner (dev) | 12 ms | f9bd5f127d90 | APPLIED |
| 20261226120000 | 2026-12-24 20:33 | migration runner (dev) | 9 ms | f50207d4c8bd | APPLIED |
| 20261226130000 | 2026-12-25 07:57 | migration runner (dev) | 26 ms | 6d08988c79d2 | APPLIED |
| 20261226140000 | 2026-12-25 08:07 | migration runner (dev) | 7 ms | 8b03a174f72c | APPLIED |
| 20261226150000 | 2026-12-25 08:16 | migration runner (dev) | 5 ms | 47944c8f11ee | APPLIED |
| 20261226160000 | 2026-12-25 08:27 | migration runner (dev) | 7 ms | 49edcfea257c | APPLIED |
| 20261226170000 | 2026-12-25 09:00 | migration runner (dev) | 15 ms | fe4e1c85d987 | APPLIED |
| 20261226180000 | 2026-12-25 09:19 | migration runner (dev) | 24 ms | 7ffedf142f11 | APPLIED |
| 20261226190000 | 2026-12-25 09:32 | migration runner (dev) | 18 ms | 7ac9c947e3d9 | APPLIED |
| 20261226200000 | 2026-12-25 10:18 | migration runner (dev) | 11 ms | 7a2d1278c68e | APPLIED |
| 20261226210000 | 2026-12-25 10:27 | migration runner (dev) | 6 ms | fd5b4a52ee19 | APPLIED |
| 20261226220000 | 2026-12-25 11:39 | migration runner (dev) | 5 ms | a0379c36f66a | APPLIED |
| 20261226230000 | 2026-12-25 12:06 | migration runner (dev) | 5 ms | 8051e4cad5fb | APPLIED |
| 20261226240000 | 2026-12-25 12:28 | migration runner (dev) | 6 ms | 2853c4cf5afb | APPLIED |
| 20261226250000 | 2026-12-25 13:12 | migration runner (dev) | 3 ms | e27a7d56267c | APPLIED |
| 20261226260000 | 2026-12-25 21:21 | migration runner (dev) | 74 ms | 8c488558246b | APPLIED |
| 20261226270000 | 2026-12-25 21:46 | migration runner (dev) | 31 ms | 7fdd1991e3dc | APPLIED |
| 20261226280000 | 2026-12-25 23:23 | migration runner (dev) | 7 ms | 97e37a538aba | APPLIED |
| 20261226290000 | 2026-12-26 00:21 | migration runner (dev) | 11 ms | 31e2adf7c2d7 | APPLIED |
| 20261226300000 | 2026-12-26 05:58 | migration runner (dev) | 7 ms | 5c4fc7876c1d | APPLIED |
| 20261226310000 | 2026-12-26 06:13 | migration runner (dev) | 6 ms | 6b1f091eb1cc | APPLIED |
| 20261226320000 | 2026-12-26 06:48 | migration runner (dev) | 8 ms | f57551f7c476 | APPLIED |
| 20261226330000 | 2026-12-26 07:15 | migration runner (dev) | 5 ms | 41f5035b1f47 | APPLIED |
| 20261226340000 | 2026-12-26 07:36 | migration runner (dev) | 6 ms | 901599f02b8e | APPLIED |
| 20261226350000 | 2026-12-26 08:01 | migration runner (dev) | 12 ms | fc28ffe94b15 | APPLIED |
| 20261226360000 | 2026-12-26 08:13 | migration runner (dev) | 9 ms | 0b9ba3ddf323 | APPLIED |
| 20261226370000 | 2026-12-26 18:06 | migration runner (dev) | 29 ms | b382fc86c155 | APPLIED |
| 20261226380000 | 2026-12-26 20:56 | migration runner (dev) | 14 ms | dad1345bcc4b | APPLIED |
| 20261226390000 | 2026-12-26 21:08 | migration runner (dev) | 4 ms | 86dcd1a244c6 | APPLIED |
| 20261226400000 | 2026-12-26 21:42 | migration runner (dev) | 5 ms | baaf1fe4d72f | APPLIED |
| 20261226410000 | 2026-12-26 22:56 | migration runner (dev) | 36 ms | c4dd2395f1a0 | APPLIED |
| 20261226420000 | 2026-12-26 23:54 | migration runner (dev) | 10 ms | 9e69bbe8418e | APPLIED |
| 20261227100000 | 2026-12-27 00:23 | migration runner (dev) | 10 ms | 9869597378b5 | APPLIED |

---

## 5. Migration Testing Protocol

| Test | Description | When |
|------|-------------|------|
| **Up Migration** | Apply all migrations to clean DB | Every PR |
| **Down Migration** | Rollback each migration in reverse | Every PR |
| **Data Integrity** | Verify row counts, FK constraints, checksums | Every PR |
| **RLS Verification** | Test tenant/entity isolation after migration | Every PR |
| **Seed Data** | Verify reference data inserted correctly | Every PR |
| **Performance** | Migration duration within timeout | Every PR |

---

*This register is updated each time a migration is created, tested, or applied. At Phase 1 closure, every migration must be tested up/down with data integrity verified.*