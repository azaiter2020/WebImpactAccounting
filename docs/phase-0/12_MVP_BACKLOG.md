# 12_MVP_BACKLOG.md — Impact Erp MVP Backlog

**Status:** Phase 0 prioritized backlog — requires owner approval  
**Source:** `04_PHASE_0_DISCOVERY_AND_GATES.md §4.4`, `01_PRODUCT_REQUIREMENTS.md`, All Phase 0 specs  
**Date:** 2026-12-06

---

## 1. MVP Sequencing Overview

| MVP | Theme | Target | Dependencies |
|-----|-------|--------|--------------|
| **MVP-0** | Foundation: Tenant, Entity, Users, COA, Journal Engine, Trial Balance, Financial Statements | Sprint 1-4 | None (start here) |
| **MVP-1** | AR, AP, Cash/Bank, Receipts, Payments, Reconciliation | Sprint 5-8 | MVP-0 complete |
| **MVP-2** | Sales, Purchasing, Inventory, Accounting Integration | Sprint 9-12 | MVP-1 complete |
| **MVP-3** | Fixed Assets, Tax/Localization, Payroll Accounting, Projects, Budgeting | Sprint 13-18 | MVP-2 complete |
| **MVP-4** | Consolidation, Advanced Reporting, Integrations, Commercial Ecosystem | Sprint 19+ | MVP-3 complete |

> **Note:** This sequencing is a proposal from Blueprint §4.4. Phase 0 must validate against pilot workflows and statutory dependencies.

---

## 2. MVP-0: Foundation (Sprints 1-4)

### 2.1 Epics & Stories

| ID | Epic | Story | Points | Priority | Dependencies | Risk |
|----|------|-------|--------|----------|--------------|------|
| **F-01** | **Repository & CI Setup** | Initialize git repo, branching strategy, CI pipeline | 8 | P0 | None | Low |
| **F-02** | **Repository & CI Setup** | Configure ESLint, Prettier, TypeScript strict, Husky | 5 | P0 | F-01 | Low |
| **F-03** | **Repository & CI Setup** | Set up Testcontainers, Vitest, Playwright, coverage | 8 | P0 | F-02 | Medium |
| **F-04** | **Repository & CI Setup** | Configure pg-boss, migration runner, pgBackRest | 8 | P0 | F-01 | Medium |
| **F-05** | **Domain Primitives** | Implement Money, Date, UUID, Result, Email, Currency types | 8 | P0 | None | Low |
| **F-06** | **Domain Primitives** | Property test helpers, fast-check integration | 5 | P0 | F-05 | Low |
| **F-07** | **Platform: Tenant** | Tenant CRUD, plan entitlements, lifecycle | 8 | P0 | F-01 | Low |
| **F-08** | **Platform: Tenant** | Subscription management, feature flags | 5 | P1 | F-07 | Low |
| **F-09** | **Organization: Legal Entity** | Legal entity CRUD, base currency, fiscal calendar | 8 | P0 | F-07 | Low |
| **F-10** | **Organization: Legal Entity** | Branches, departments, cost/profit centers | 8 | P0 | F-09 | Low |
| **F-11** | **Organization: Periods** | Fiscal year/period CRUD, states (future/open/soft-close/closed/locked) | 8 | P0 | F-09 | Medium |
| **F-12** | **Organization: Periods** | Period close/reopen workflow with approvals | 8 | P0 | F-11 | Medium |
| **F-13** | **Identity & Access** | User registration, email verification, password (Argon2id) | 8 | P0 | F-01 | Low |
| **F-14** | **Identity & Access** | JWT auth, refresh tokens (HttpOnly cookie), session mgmt | 8 | P0 | F-13 | Medium |
| **F-15** | **Identity & Access** | MFA: TOTP + WebAuthn, recovery codes | 13 | P1 | F-14 | High |
| **F-16** | **Identity & Access** | Roles, permissions, scopes, SoD engine | 13 | P0 | F-07, F-09 | High |
| **F-17** | **Identity & Access** | Platform operator separation, break-glass | 5 | P1 | F-16 | Medium |
| **F-18** | **Master Data: Currencies** | Currency CRUD, ISO 4217, precision, formatting | 5 | P0 | F-05 | Low |
| **F-19** | **Master Data: Currencies** | Exchange rate table, rate types, sources, effective dates | 8 | P0 | F-18 | High |
| **F-20** | **Master Data: Tax Codes** | Tax code CRUD, rates, recoverability, effective dates | 8 | P0 | F-05 | Medium |
| **F-21** | **COA** | Account CRUD, hierarchy, types, normal balance, control accounts | 13 | P0 | F-09, F-05 | Medium |
| **F-22** | **COA** | COA templates (Lebanese, IFRS, Generic), import/export | 8 | P1 | F-21 | Medium |
| **F-23** | **COA** | Account activation dates, blocking, reconciliation flags | 5 | P0 | F-21 | Low |
| **F-24** | **Journal Engine** | Journal draft/submit/approve/post/reverse lifecycle | 13 | P0 | F-09, F-11, F-21 | Critical |
| **F-25** | **Journal Engine** | Journal invariants: balance, precision, period, account validation | 13 | P0 | F-24 | Critical |
| **F-26** | **Journal Engine** | Idempotency, concurrency, outbox event on post | 8 | P0 | F-24 | High |
| **F-27** | **Journal Engine** | Reversal (full/partial/adjustment), audit trail | 8 | P0 | F-24 | High |
| **F-28** | **Posting Service** | Event-driven posting: rules, account resolution, FX conversion | 21 | P0 | F-24, F-19 | Critical |
| **F-29** | **Posting Service** | Posting rule versioning, effective dates, conditions | 13 | P0 | F-28 | High |
| **F-30** | **Subledger Reconciliation** | AR/AP/Inventory/Assets/Payroll control account interfaces | 13 | P1 | F-21, F-28 | High |
| **F-31** | **Trial Balance** | TB report: account balances, drill-down to journal lines | 8 | P0 | F-24 | Medium |
| **F-32** | **Financial Statements** | Balance Sheet, P&L, Cash Flow, Equity Changes (configurable layout) | 13 | P0 | F-31 | High |
| **F-33** | **Financial Statements** | Report versioning, parameters recorded, reproducibility | 8 | P0 | F-32 | Medium |
| **F-34** | **Audit Log** | Immutable audit_event table, hash chaining, retention | 13 | P0 | F-16 | High |
| **F-35** | **RLS & Tenant Isolation** | RLS policies on all tenant tables, middleware context | 13 | P0 | F-07, F-09 | Critical |
| **F-36** | **Negative Test Suite** | Cross-tenant, cross-entity, cross-branch, SoD, RLS bypass tests | 13 | P0 | F-35 | Critical |
| **F-37** | **Property Test Suite** | Journal invariants, FX determinism, reconciliation, idempotency | 13 | P0 | F-06, F-24 | Critical |
| **F-38** | **i18n Foundation** | next-intl setup, EN/AR locales, RTL CSS logical properties | 8 | P0 | F-01 | Medium |
| **F-39** | **i18n Foundation** | Accounting glossary (EN/AR), translation key structure | 8 | P0 | F-38 | Medium |
| **F-40** | **UI Framework** | Design system (shadcn/ui), components, forms, tables, modals | 13 | P0 | F-38 | Medium |
| **F-41** | **UI Framework** | RTL visual regression tests (Playwright + pixel diff) | 8 | P1 | F-40 | Medium |
| **F-42** | **Document Rendering** | Puppeteer PDF service, Arabic fonts, template engine | 13 | P1 | F-38 | High |
| **F-43** | **File Storage** | S3/MinIO abstraction, attachment metadata, access control | 8 | P1 | F-01 | Medium |
| **F-44** | **Health & Observability** | /health endpoints, structured logs, Prometheus metrics, traces | 8 | P0 | F-01 | Medium |
| **F-45** | **Backup/Restore** | pgBackRest config, PITR test, restore rehearsal script | 8 | P1 | F-04 | High |

### 2.2 MVP-0 Acceptance Criteria

| Criterion | Verification |
|-----------|--------------|
| Create tenant → legal entity → fiscal periods → COA → journal → post → TB balanced | E2E test |
| Cross-tenant access denied at API, service, DB layers | Negative test suite 100% pass |
| Journal posting: balanced, immutable, idempotent, audited | Property tests + integration tests |
| Financial statements reproducible, traceable to GL | Report test + drill-down test |
| RTL layout correct for all MVP-0 pages | Visual regression tests |
| Backup restore rehearsal successful | Restore script + validation |

---

## 3. MVP-1: AR, AP, Cash, Reconciliation (Sprints 5-8)

### 3.1 Epics & Stories

| ID | Epic | Story | Points | Priority | Dependencies | Risk |
|----|------|-------|--------|----------|--------------|------|
| **A-01** | **AR: Customer** | Customer master, groups, terms, credit limits, contacts | 8 | P0 | MVP-0 | Low |
| **A-02** | **AR: Invoicing** | Sales invoice, credit/debit note, validation, posting rules | 13 | P0 | A-01, F-28 | Medium |
| **A-03** | **AR: Receipts** | Receipt entry, allocation (auto/manual), unapplied cash, refunds | 13 | P0 | A-02 | Medium |
| **A-04** | **AR: Statements** | Customer statement, aging, collection follow-up | 8 | P1 | A-03 | Low |
| **A-05** | **AP: Supplier** | Supplier master, groups, terms, tax info, contacts | 8 | P0 | MVP-0 | Low |
| **A-06** | **AP: Invoicing** | Supplier invoice, debit/credit note, duplicate detection | 13 | P0 | A-05, F-28 | Medium |
| **A-07** | **AP: Approval** | Invoice approval workflow, 3-way match (PO/Receipt/Invoice) | 13 | P0 | A-06 | High |
| **A-08** | **AP: Payments** | Payment batch, partial payments, prepayments, instruments | 13 | P0 | A-07 | Medium |
| **A-09** | **Cash/Treasury** | Cashboxes, bank accounts, payment methods, instruments | 8 | P0 | MVP-0 | Low |
| **A-10** | **Cash/Treasury** | Receipts, disbursements, transfers, cheque management | 8 | P0 | A-09 | Medium |
| **A-11** | **Bank Reconciliation** | Statement import (MT940/CSV), auto-match, manual match, reconciliation report | 13 | P0 | A-10 | High |
| **A-12** | **Cash Position** | Daily cash position, liquidity forecast, cash controls | 8 | P1 | A-11 | Medium |
| **A-13** | **Subledger Reconciliation** | AR→Control, AP→Control, Bank→Book reconciliation reports | 8 | P0 | A-03, A-08, A-11 | High |
| **A-14** | **Withholding Tax** | WHT configuration, calculation on AP payments, reporting | 8 | P1 | A-08, F-20 | Medium |

### 3.2 MVP-1 Acceptance Criteria

| Criterion | Verification |
|-----------|--------------|
| Customer invoice → receipt → allocation → AR reconciles to control | Integration test |
| Supplier invoice → 3-way match → payment → AP reconciles to control | Integration test |
| Bank statement import → auto-match → reconcile → zero difference | Integration test |
| All AR/AP subledgers reconcile to GL at period close | Reconciliation report test |

---

## 4. MVP-2: Sales, Purchasing, Inventory (Sprints 9-12)

### 4.1 Epics & Stories

| ID | Epic | Story | Points | Priority | Dependencies | Risk |
|----|------|-------|--------|----------|--------------|------|
| **S-01** | **Sales: Quotes/Orders** | Quotation, sales order, delivery, pricing, discounts, approvals | 13 | P0 | MVP-1 | Medium |
| **S-02** | **Sales: Invoicing** | Order → delivery → invoice → posting rules (revenue, tax, AR) | 13 | P0 | S-01 | Medium |
| **S-03** | **Sales: Returns** | Return order, credit note, restock, posting | 8 | P1 | S-02 | Medium |
| **S-04** | **Procurement: PR/PO** | Purchase request, RFQ, quotation, PO, approval workflow | 13 | P0 | MVP-1 | Medium |
| **S-05** | **Procurement: Receipt** | Goods receipt, PO matching, quality check, posting | 13 | P0 | S-04 | Medium |
| **S-06** | **Procurement: Invoice Match** | 3-way match (PO/Receipt/Invoice), variance handling | 13 | P0 | S-05 | High |
| **S-07** | **Inventory: Items** | Item master, categories, UOM, barcodes, valuation methods | 8 | P0 | MVP-0 | Low |
| **S-08** | **Inventory: Warehouses** | Multi-warehouse, locations, negative stock policy | 8 | P0 | S-07 | Low |
| **S-09** | **Inventory: Movements** | Receipt, issue, transfer, adjustment, count, lot/serial | 13 | P0 | S-08 | Medium |
| **S-10** | **Inventory: Valuation** | FIFO/WA/Standard/Lot, layer costing, COGS posting | 21 | P0 | S-09 | Critical |
| **S-11** | **Inventory: COGS** | COGS journal at issue/sale, variance posting, revaluation | 13 | P0 | S-10 | High |
| **S-12** | **Inventory: Reconciliation** | Stock valuation → GL reconciliation, count adjustments | 8 | P0 | S-11 | High |

### 4.2 MVP-2 Acceptance Criteria

| Criterion | Verification |
|-----------|--------------|
| Sales order → delivery → invoice → revenue posted → AR updated | E2E test |
| Purchase order → receipt → supplier invoice → 3-way match → AP updated | E2E test |
| Inventory receipt → valuation layer → issue → COGS posted → GL updated | Integration test |
| Inventory valuation reconciles to GL control accounts | Reconciliation test |

---

## 5. MVP-3: Assets, Tax, Payroll, Projects, Budgeting (Sprints 13-18)

### 5.1 Epics & Stories

| ID | Epic | Story | Points | Priority | Dependencies | Risk |
|----|------|-------|--------|----------|--------------|------|
| **X-01** | **Fixed Assets** | Asset register, classes, locations, custodians, acquisition | 13 | P0 | MVP-2 | Medium |
| **X-02** | **Fixed Assets: Depreciation** | Depreciation books, policies, run, posting, impairment, disposal | 21 | P0 | X-01 | High |
| **X-03** | **Tax: Lebanon Pack** | VAT determination, WHT, invoice rules, filing forms (TVA-1, TVA-2) | 21 | P0 | MVP-0, R-001 | Critical |
| **X-04** | **Tax: CIT** | Corporate tax calculation, advance payments, return | 13 | P1 | X-03 | High |
| **X-05** | **Payroll: Core** | Employee master, contracts, components, leave, runs | 21 | P0 | MVP-2 | High |
| **X-06** | **Payroll: Lebanon** | NSSF, income tax, benefits, EOS, transportation, filing | 21 | P0 | X-05, R-011 | Critical |
| **X-07** | **Payroll: Posting** | Payroll journal generation, reconciliation, sensitive field ACL | 13 | P0 | X-06 | High |
| **X-08** | **Projects** | Projects, contracts, tasks, budgets, WIP, profitability | 13 | P1 | MVP-2 | Medium |
| **X-09** | **Budgeting** | Annual/periodic budgets, versions, approval, vs actual, commitment | 13 | P1 | MVP-2 | Medium |

### 5.2 MVP-3 Acceptance Criteria

| Criterion | Verification |
|-----------|--------------|
| Asset acquisition → depreciation run → GL posted → roll-forward reconciles | Integration test |
| VAT return (TVA-1) generated from posted data, matches manual calc | Professional review |
| Payroll run → NSSF/tax calculated → journal posted → control accounts reconcile | Professional review |
| Project costs accumulated → WIP valued → profitability report | Integration test |

---

## 6. MVP-4: Consolidation, Advanced Reporting, Integrations (Sprint 19+)

### 6.1 Epics & Stories

| ID | Epic | Story | Points | Priority | Dependencies | Risk |
|----|------|-------|--------|----------|--------------|------|
| **C-01** | **Consolidation** | Group structure, ownership %, account mapping, currency translation | 21 | P1 | MVP-3 | High |
| **C-02** | **Consolidation: Eliminations** | Intercompany matching, elimination journals, NCI | 21 | P1 | C-01 | High |
| **C-03** | **Advanced Reporting** | Management dashboards, KPIs, drill-down, export, scheduling | 13 | P1 | MVP-3 | Medium |
| **C-04** | **Integrations** | REST API v1, webhooks, import/export, migration tools | 13 | P1 | MVP-3 | Medium |
| **C-05** | **Commercial** | Marketplace, partner portal, white-label, billing integration | 13 | P2 | MVP-3 | Low |

---

## 7. Dependency Graph

```mermaid
graph TD
    F01[F-01 Repo] --> F02[F-02 Lint]
    F02 --> F03[F-03 Test Setup]
    F01 --> F04[F-04 Infra]
    F01 --> F05[F-05 Primitives]
    F05 --> F06[F-06 Prop Test Helpers]
    F01 --> F07[F-07 Tenant]
    F07 --> F08[F-08 Subscription]
    F07 --> F09[F-09 Legal Entity]
    F09 --> F10[F-10 Branches/Dims]
    F09 --> F11[F-11 Periods]
    F11 --> F12[F-12 Period Close]
    F01 --> F13[F-13 Users]
    F13 --> F14[F-14 JWT Auth]
    F14 --> F15[F-15 MFA]
    F14 --> F16[F-16 Roles/Perms]
    F16 --> F17[F-17 Platform Ops]
    F05 --> F18[F-18 Currencies]
    F18 --> F19[F-19 FX Rates]
    F05 --> F20[F-20 Tax Codes]
    F09 --> F21[F-21 COA]
    F21 --> F22[F-22 Templates]
    F21 --> F23[F-23 Activation]
    F09 --> F24[F-24 Journal Lifecycle]
    F11 --> F24
    F21 --> F24
    F24 --> F25[F-25 Invariants]
    F24 --> F26[F-26 Idempotency]
    F24 --> F27[F-27 Reversal]
    F24 --> F28[F-28 Posting Service]
    F19 --> F28
    F21 --> F28
    F28 --> F29[F-29 Rule Versioning]
    F28 --> F30[F-30 Subledger Recon]
    F24 --> F31[F-31 Trial Balance]
    F31 --> F32[F-32 Fin Statements]
    F32 --> F33[F-33 Report Versioning]
    F16 --> F34[F-34 Audit Log]
    F07 --> F35[F-35 RLS]
    F09 --> F35
    F35 --> F36[F-36 Negative Tests]
    F06 --> F37[F-37 Prop Tests]
    F24 --> F37
    F01 --> F38[F-38 i18n]
    F38 --> F39[F-39 Glossary]
    F38 --> F40[F-40 UI Framework]
    F40 --> F41[F-41 Visual Regression]
    F38 --> F42[F-42 PDF Rendering]
    F01 --> F43[F-43 File Storage]
    F01 --> F44[F-44 Observability]
    F04 --> F45[F-45 Backup]
    
    F24 -.-> A01[A-01 AR Customer]
    A01 --> A02[A-02 AR Invoicing]
    A02 --> A03[A-03 AR Receipts]
    A03 --> A04[A-04 Statements]
    F24 -.-> A05[A-05 AP Supplier]
    A05 --> A06[A-06 AP Invoicing]
    A06 --> A07[A-07 AP Approval]
    A07 --> A08[A-08 AP Payments]
    F24 -.-> A09[A-09 Cash/Bank]
    A09 --> A10[A-10 Transfers]
    A10 --> A11[A-11 Bank Recon]
    A11 --> A12[A-12 Cash Position]
    A03 -.-> A13[A-13 Subledger Recon]
    A08 -.-> A13
    A11 -.-> A13
    A08 -.-> A14[A-14 WHT]
    
    A02 -.-> S01[S-01 Sales Orders]
    S01 --> S02[S-02 Sales Invoicing]
    S02 --> S03[S-03 Returns]
    A06 -.-> S04[S-04 Procurement]
    S04 --> S05[S-05 Receipt]
    S05 --> S06[S-06 Invoice Match]
    F21 -.-> S07[S-07 Items]
    S07 --> S08[S-08 Warehouses]
    S08 --> S09[S-09 Movements]
    S09 --> S10[S-10 Valuation]
    S10 --> S11[S-11 COGS]
    S11 --> S12[S-12 Inv Recon]
```

---

## 8. Effort Summary by MVP

| MVP | Stories | Story Points | Sprints | Team Capacity (pts/sprint) |
|-----|---------|--------------|---------|----------------------------|
| **MVP-0** | 45 | 421 | 4 | 105 |
| **MVP-1** | 14 | 140 | 4 | 35 |
| **MVP-2** | 12 | 143 | 4 | 36 |
| **MVP-3** | 9 | 149 | 6 | 25 |
| **MVP-4** | 5 | 81 | 4+ | 20 |
| **Total** | 85 | 934 | 22+ | — |

> **Note:** Points are relative (Fibonacci: 1,2,3,5,8,13,21). Actual velocity TBD after Sprint 1.

---

## 9. Critical Path Items (Must Complete First)

| Item | Why Critical | Blocking |
|------|--------------|----------|
| **F-01 to F-04** | Foundation for all work | Everything |
| **F-05, F-06** | Domain primitives used everywhere | All domain code |
| **F-07, F-09** | Tenant/Entity model = security boundary | All scoped features |
| **F-16** | Permissions = access control | All UI/API |
| **F-19** | FX rates = multi-currency | Journal, AR, AP, Assets, Payroll |
| **F-21, F-24** | COA + Journal = accounting core | All financial features |
| **F-28** | Posting service = integration point | AR, AP, Inventory, Assets, Payroll |
| **F-35, F-36** | RLS + negative tests = tenant isolation | Production readiness |
| **F-37** | Property tests = financial correctness | Accounting engine confidence |
| **X-03, X-06** | Lebanon tax/payroll = compliance | Lebanon MVP |

---

## 10. Resource Assumptions

| Role | Count (MVP-0) | Count (MVP-1+) |
|------|---------------|----------------|
| Technical Lead | 1 | 1 |
| Backend Engineers | 2 | 3 |
| Frontend Engineers | 1 | 2 |
| DevOps/Platform | 0.5 | 1 |
| QA/Automation | 0.5 | 1 |
| Accounting Domain Expert | 0.5 (consultant) | 1 (consultant) |
| Lebanese Tax/Payroll Advisor | 0.5 (consultant) | 1 (consultant) |

---

## 11. Definition of Ready (Story)

- [ ] Acceptance criteria defined (Given/When/Then)
- [ ] Dependencies identified and ordered
- [ ] UI/UX wireframes for user-facing stories
- [ ] API contract (OpenAPI) for backend stories
- [ ] Test strategy outlined (unit/integration/property)
- [ ] Estimated by team
- [ ] No blocking dependencies

## 12. Definition of Done (Story)

- [ ] Code complete, self-reviewed
- [ ] Unit tests pass (≥80% coverage, 100% accounting)
- [ ] Property tests pass (accounting domain)
- [ ] Integration tests pass (Testcontainers)
- [ ] Negative tests pass (RLS, permissions)
- [ ] Visual regression pass (LTR + RTL)
- [ ] Accessibility pass (axe-core)
- [ ] Code review approved
- [ ] Merged to main, CI green
- [ ] Deployed to staging, smoke test pass

---

## 13. Sprint 0 (Pre-Phase 1) — Setup Week

| Task | Owner | Days |
|------|-------|------|
| Git repo init, branching, branch protection | Tech Lead | 1 |
| CI pipeline (lint, typecheck, test, build) | DevOps | 2 |
| Testcontainers + Vitest + Playwright config | Backend Lead | 1 |
| Domain primitives package (Money, Date, UUID) | Tech Lead | 2 |
| Architecture test (Madge boundaries) | Tech Lead | 1 |
| **Total** | | **7 days** |

---

## 14. Open Decisions Affecting Backlog

| Decision | Impact on Backlog | Status |
|----------|-------------------|--------|
| **Fastify vs Next.js API** (ADR-002) | F-24, F-28, all API stories | 🟡 Proposed |
| **Keycloak vs Auth0** (ADR-004) | F-14, F-15, F-16 | 🟡 Proposed |
| **Puppeteer vs @react-pdf** (ADR-006) | F-42, all document stories | 🟡 Proposed |
| **Lebanese COA template** (A-007) | F-22, X-03 | 🔴 Unvalidated |
| **FX rate sources** (A-008) | F-19, F-28, X-03, X-06 | 🔴 Unvalidated |
| **IAS 29 applicability** (A-009) | X-03, C-01 | 🔴 Unvalidated |

---

*This backlog is the Phase 0 proposal. Sprint planning in Phase 1 will refine estimates, split stories, and adjust sequencing based on team velocity and validated assumptions. Owner approval required before Phase 1 sprint planning.*