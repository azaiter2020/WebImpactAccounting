# 00_PHASE_1_IMPLEMENTATION_PLAN.md — Impact Erp Phase 1 Implementation Plan

**Status:** Phase 1 authorized baseline  
**Source:** Phase 0 deliverables, MVP backlog, ADR register, test strategy  
**Date:** 2026-12-06  
**Authorization:** Explicit owner approval per Phase 0 closure record Gate G13

---

## 1. Phase 1 Scope & Objectives

### 1.1 Authorized Scope
**MVP-0 only** (Sprints 1-4): Foundation — Tenant, Entity, Users, COA, Journal Engine, Trial Balance, Financial Statements

| MVP | Theme | Sprints | Status |
|-----|-------|---------|--------|
| **MVP-0** | Foundation | 1-4 | ✅ **AUTHORIZED** |
| MVP-1 | AR, AP, Cash, Reconciliation | 5-8 | ⏳ Pending MVP-0 |
| MVP-2 | Sales, Purchasing, Inventory | 9-12 | ⏳ Pending MVP-1 |
| MVP-3 | Assets, Tax, Payroll, Projects | 13-18 | ⏳ Pending MVP-2 |
| MVP-4 | Consolidation, Reporting, Integrations | 19+ | ⏳ Pending MVP-3 |

### 1.2 Phase 1 Objectives
1. Establish clean Git baseline with branching strategy and CI/CD pipeline
2. Implement repository, domain primitives, and application foundation
3. Build tenant/organization foundations with multi-tenancy and RLS
4. Implement authentication, authorization, and audit infrastructure
5. Deliver accounting foundations: COA, journal engine, posting service, trial balance, financial statements
6. Implement i18n/RTL foundation (EN/AR)
7. Execute all Phase 0 quality gates (12 CI gates)
8. Produce Phase 1 closure record with evidence

---

## 2. Sprint Plan

### Sprint 0: Setup Week (Pre-Sprint 1) — 7 Days
| Task | Owner | Days | Dependencies |
|------|-------|------|--------------|
| Git repo init, branching, branch protection | Tech Lead | 1 | None |
| CI pipeline (lint, typecheck, test, build) | DevOps | 2 | Git repo |
| Testcontainers + Vitest + Playwright config | Backend Lead | 1 | CI pipeline |
| Domain primitives package (Money, Date, UUID, Result) | Tech Lead | 2 | None |
| Architecture test (Madge boundaries) | Tech Lead | 1 | Domain primitives |

### Sprint 1: Foundation & Tenant/Entity (Sprint 1 of 4)
| Story | Points | Priority | Dependencies |
|-------|--------|----------|--------------|
| F-01: Initialize git repo, branching strategy, CI pipeline | 8 | P0 | Sprint 0 |
| F-02: Configure ESLint, Prettier, TypeScript strict, Husky | 5 | P0 | F-01 |
| F-03: Set up Testcontainers, Vitest, Playwright, coverage | 8 | P0 | F-02 |
| F-04: Configure pg-boss, migration runner, pgBackRest | 8 | P0 | F-01 |
| F-05: Implement Money, Date, UUID, Result, Email, Currency types | 8 | P0 | None |
| F-06: Property test helpers, fast-check integration | 5 | P0 | F-05 |
| F-07: Tenant CRUD, plan entitlements, lifecycle | 8 | P0 | F-01 |
| F-09: Legal entity CRUD, base currency, fiscal calendar | 8 | P0 | F-07 |
| F-10: Branches, departments, cost/profit centers | 8 | P0 | F-09 |
| F-11: Fiscal year/period CRUD, states | 8 | P0 | F-09 |
| F-18: Currency CRUD, ISO 4217, precision, formatting | 5 | P0 | F-05 |
| F-38: i18n foundation (next-intl, EN/AR, RTL CSS) | 8 | P0 | F-01 |

### Sprint 2: Auth, Authorization, Audit, COA (Sprint 2 of 4)
| Story | Points | Priority | Dependencies |
|-------|--------|----------|--------------|
| F-13: User registration, email verification, password (Argon2id) | 8 | P0 | F-01 |
| F-14: JWT auth, refresh tokens (HttpOnly cookie), session mgmt | 8 | P0 | F-13 |
| F-16: Roles, permissions, scopes, SoD engine | 13 | P0 | F-07, F-09 |
| F-19: Exchange rate table, rate types, sources, effective dates | 8 | P0 | F-18 |
| F-20: Tax code CRUD, rates, recoverability, effective dates | 8 | P0 | F-05 |
| F-21: Account CRUD, hierarchy, types, normal balance, control accounts | 13 | P0 | F-09, F-05 |
| F-23: Account activation dates, blocking, reconciliation flags | 5 | P0 | F-21 |
| F-34: Immutable audit_event table, hash chaining, retention | 13 | P0 | F-16 |
| F-35: RLS policies on all tenant tables, middleware context | 13 | P0 | F-07, F-09 |
| F-39: Accounting glossary (EN/AR), translation key structure | 8 | P0 | F-38 |
| F-44: Health endpoints, structured logs, Prometheus metrics, traces | 8 | P0 | F-01 |

### Sprint 3: Journal Engine & Posting Service (Sprint 3 of 4)
| Story | Points | Priority | Dependencies |
|-------|--------|----------|--------------|
| F-24: Journal draft/submit/approve/post/reverse lifecycle | 13 | P0 | F-09, F-11, F-21 |
| F-25: Journal invariants: balance, precision, period, account validation | 13 | P0 | F-24 |
| F-26: Idempotency, concurrency, outbox event on post | 8 | P0 | F-24 |
| F-27: Reversal (full/partial/adjustment), audit trail | 8 | P0 | F-24 |
| F-28: Event-driven posting: rules, account resolution, FX conversion | 21 | P0 | F-24, F-19 |
| F-29: Posting rule versioning, effective dates, conditions | 13 | P0 | F-28 |
| F-30: Subledger reconciliation interfaces (AR/AP/Inv/Assets/Payroll) | 13 | P1 | F-21, F-28 |
| F-36: Negative test suite (cross-tenant, cross-entity, SoD, RLS) | 13 | P0 | F-35 |
| F-37: Property test suite (journal invariants, FX, reconciliation) | 13 | P0 | F-06, F-24 |

### Sprint 4: Financial Statements, UI, Docs, Backup (Sprint 4 of 4)
| Story | Points | Priority | Dependencies |
|-------|--------|----------|--------------|
| F-31: Trial Balance report with drill-down | 8 | P0 | F-24 |
| F-32: Balance Sheet, P&L, Cash Flow, Equity (configurable layout) | 13 | P0 | F-31 |
| F-33: Report versioning, parameters recorded, reproducibility | 8 | P0 | F-32 |
| F-40: UI framework (shadcn/ui), components, forms, tables, modals | 13 | P0 | F-38 |
| F-41: RTL visual regression tests (Playwright + pixel diff) | 8 | P1 | F-40 |
| F-42: Puppeteer PDF service, Arabic fonts, template engine | 13 | P1 | F-38 |
| F-43: S3/MinIO abstraction, attachment metadata, access control | 8 | P1 | F-01 |
| F-45: pgBackRest config, PITR test, restore rehearsal script | 8 | P1 | F-04 |
| F-08: Subscription management, feature flags | 5 | P1 | F-07 |
| F-12: Period close/reopen workflow with approvals | 8 | P0 | F-11 |
| F-15: MFA: TOTP + WebAuthn, recovery codes | 13 | P1 | F-14 |
| F-17: Platform operator separation, break-glass | 5 | P1 | F-16 |
| F-22: COA templates (Lebanese, IFRS, Generic), import/export | 8 | P1 | F-21 |

---

## 3. Traceability Matrix

### 3.1 Requirement → ADR → MVP Story → Test Mapping

| Req ID | Requirement | ADR | MVP Stories | Test Types | Evidence |
|--------|-------------|-----|-------------|------------|----------|
| **PR-1.2-1** | Double-entry accounting foundation | ADR-008, ADR-009 | F-21, F-24, F-25, F-28 | Property, Integration | Journal invariants pass |
| **PR-1.2-2** | Complete financial lifecycle | ADR-009 | F-21 through F-33 | Integration, E2E | TB balanced, FS reproducible |
| **PR-1.2-3** | Operational → accounting via posting rules | ADR-009, ADR-005 | F-28, F-29, F-30 | Integration, Contract | Posting service contract tests |
| **PR-1.2-4** | Multi-entity, branch, currency support | ADR-003, ADR-008 | F-07, F-09, F-10, F-18, F-19 | RLS, Negative, Property | Cross-entity/tenant denied |
| **PR-1.2-5** | Cloud + on-prem deployment | ADR-007, ADR-012 | F-04, F-43, F-45 | Build, Deploy | Docker build passes |
| **PR-1.2-6** | EN/AR with RTL | ADR-006, ADR-009 | F-38, F-39, F-40, F-41, F-42 | Visual, a11y, E2E | RTL regression pass |
| **PR-1.2-7** | Country packs without forking | ADR-009 | F-20, F-22, X-03 (later) | Unit, Integration | Config-driven tests |
| **PR-1.2-8** | Auditable controls, approvals, period close | ADR-011, ADR-003 | F-11, F-12, F-16, F-34 | Integration, Audit | Audit log immutable |

### 3.2 ADR → Implementation Status

| ADR | Title | Status | Sprint | Implementation Tasks | Blocking |
|-----|-------|--------|--------|---------------------|----------|
| ADR-001 | Modular Monolith | ✅ Accepted | 0-4 | Module structure, boundaries | No |
| ADR-002 | API Framework | 🟡 Proposed | 1-2 | **SPIKE REQUIRED** before F-13 | Yes — F-13, F-14, F-28 |
| ADR-003 | Tenant Isolation/RLS | ✅ Accepted | 1-2 | RLS policies, middleware | No |
| ADR-004 | Auth/OIDC/MFA | 🟡 Proposed | 1-2 | **SPIKE REQUIRED** before F-13 | Yes — F-13, F-14, F-15, F-16 |
| ADR-005 | Background Jobs/Outbox | ✅ Accepted | 1,3 | pg-boss, outbox table | No |
| ADR-006 | File Storage/PDF | 🟡 Proposed | 3-4 | **SPIKE REQUIRED** before F-42 | Yes — F-42 |
| ADR-007 | Cloud/On-Prem Packaging | 🟡 Proposed | 4 | Config layering | No (config only) |
| ADR-008 | Financial Precision | ✅ Accepted | 0-1 | Money type, decimal.js | No |
| ADR-009 | Accounting Standards | ✅ Accepted | 1-3 | Framework profiles, country packs | No |
| ADR-010 | Reporting/Consolidation | 🟡 Proposed | MVP-3+ | Read models, consolidation | No (later) |
| ADR-011 | Audit Log | ✅ Accepted | 2 | audit_event table, hash chain | No |
| ADR-012 | Backup/Restore | 🟡 Proposed | 4 | pgBackRest, rehearsal | No (ops) |

### 3.3 MVP-0 Story → Acceptance Criteria → Test Evidence

| Story | Acceptance Criteria | Test Type | Test Location | Evidence Required |
|-------|---------------------|-----------|---------------|-------------------|
| F-01 to F-04 | Git repo with CI passing | Build | CI pipeline | Green pipeline badge |
| F-05, F-06 | Domain primitives with property tests | Property | `packages/domain/__tests__` | fast-check passes |
| F-07, F-09 | Tenant/Entity CRUD with RLS | Integration + RLS | `packages/modules/platform`, `organization` | 100% negative tests pass |
| F-10 | Branches, departments, centers | Integration | `packages/modules/organization` | CRUD + scoping tests |
| F-11, F-12 | Period states + close/reopen | Integration | `packages/modules/organization` | State machine tests |
| F-13, F-14 | Auth with JWT + refresh | Integration + Security | `packages/modules/identity` | Token rotation, expiry tests |
| F-16 | Roles, permissions, SoD | Integration + Unit | `packages/modules/identity` | Permission matrix tests |
| F-18, F-19 | Currency + FX rates | Unit + Property | `packages/modules/masterdata` | FX determinism property |
| F-20 | Tax codes effective-dated | Unit | `packages/modules/masterdata` | Effective date tests |
| F-21, F-23 | COA with hierarchy, control | Integration | `packages/modules/accounting` | COA validation tests |
| F-24, F-25 | Journal lifecycle + invariants | Property + Integration | `packages/modules/accounting` | 10 invariants pass |
| F-26 | Idempotency + outbox | Integration | `packages/modules/accounting` | Duplicate post returns original |
| F-27 | Reversal preserves audit | Property + Integration | `packages/modules/accounting` | Reversal links to original |
| F-28, F-29 | Posting service + rules | Integration + Contract | `packages/modules/accounting` | Posting contract tests |
| F-30 | Subledger reconciliation | Integration | `packages/modules/accounting` | AR/AP/Inv/Assets reconcile |
| F-31 | Trial Balance drill-down | Integration + E2E | `packages/modules/reporting` | TB balanced, drill to journal |
| F-32, F-33 | Financial statements | Integration + E2E | `packages/modules/reporting` | Reproducible, traceable |
| F-34 | Audit log immutable + hash chain | Property + Integration | `packages/modules/audit` | Tamper detection |
| F-35, F-36 | RLS + negative tests | RLS + Negative | `packages/testing/rls` | 100% cross-tenant/entity denied |
| F-37 | Property test suite | Property | `packages/testing/accounting` | All 10 invariants pass |
| F-38, F-39 | i18n + glossary | Unit + Visual | `packages/ui/locales`, `e2e` | Translation completeness, RTL |
| F-40, F-41 | UI framework + RTL regression | Visual + a11y | `packages/ui`, `e2e` | Pixel diff pass, axe pass |
| F-42 | PDF rendering RTL | Visual + Integration | `packages/modules/documents` | Arabic invoice PDF correct |
| F-43 | File storage abstraction | Integration | `packages/modules/documents` | S3 + MinIO tests |
| F-44 | Observability | Integration | `packages/modules/observability` | Metrics, traces, logs |
| F-45 | Backup/restore rehearsal | Operational | `scripts/backup-restore` | Successful PITR test |

---

## 4. Technical Spikes Required (Blockers)

| Spike | ADR | Owner | Duration | Deliverable | Deadline |
|-------|-----|-------|----------|-------------|----------|
| Fastify vs Next.js API Routes | ADR-002 | Backend Lead | 5 days | Benchmark report + decision | Before Sprint 1 |
| Keycloak vs Auth0 vs Local IdP | ADR-004 | Security Lead | 5 days | Evaluation matrix + decision | Before Sprint 1 |
| Puppeteer vs @react-pdf/renderer | ADR-006 | Frontend Lead | 5 days | RTL PDF comparison + decision | Before Sprint 3 |
| pg-boss vs BullMQ vs River | ADR-005 | Backend Lead | 3 days | Queue benchmark + decision | Sprint 1 |
| Kysely vs Prisma vs Drizzle | ADR-001 | Tech Lead | 3 days | ORM evaluation + decision | Sprint 1 |

---

## 5. Pending Decisions Tracker

| Decision | Source | Status | Required By | Impact if Delayed |
|----------|--------|--------|-------------|-------------------|
| Product legal name/brand | PRD §4.8 #1 | 🔴 PENDING | Sprint 0 | Branding, contracts |
| Pilot industry/customer | PRD §4.8 #2 | 🔴 PENDING | Sprint 0 | Test scenarios, validation |
| Accounting frameworks at release | PRD §4.8 #3 | 🟡 PROPOSED | Sprint 1 | Framework config scope |
| IFRS for SMEs in MVP-0 | PRD §4.8 #4 | 🟡 PROPOSED | Sprint 1 | MVP-0 scope |
| Functional currency per pilot entity | PRD §4.8 #5 | 🔴 PENDING | Sprint 1 | FX, posting, reporting |
| Lebanese COA template | PRD §4.8 #6 / A-007 | 🔴 PENDING | Sprint 2 | COA migration, FS |
| Tax/payroll reviewers | PRD §4.8 #7 / A-020 | 🔴 PENDING | Sprint 0 | **BLOCKS** Lebanon pack |
| SaaS tenancy tier | PRD §4.8 #9 | 🔴 PENDING | Sprint 2 | Pricing, contracts |
| External integrations | PRD §4.8 #12 | 🔴 PENDING | Sprint 4 | Migration tooling |

---

## 6. Professional Review Dependencies

| Review Area | Professional | Engagement Status | Required For | Target Date |
|-------------|--------------|-------------------|--------------|-------------|
| VAT Law & Compliance | Lebanese CPA | 🔴 Not engaged | X-03, A-006, A-007 | Before Sprint 3 |
| Corporate Income Tax | Lebanese CPA | 🔴 Not engaged | X-04 | Before Sprint 4 |
| Withholding Tax | Lebanese CPA | 🔴 Not engaged | A-14 | Before Sprint 2 |
| NSSF/Payroll/Labor Law | Lebanese Payroll Specialist | 🔴 Not engaged | X-06, A-010 | Before Sprint 3 |
| FX & Hyperinflation (IAS 21/29) | IFRS Specialist + Lebanese Auditor | 🔴 Not engaged | R-002, A-009, F-19, F-28 | Before Sprint 2 |
| Invoicing & E-Invoicing | Lebanese CPA | 🔴 Not engaged | AR/AP | Before Sprint 1 |
| Statutory Reporting Forms | Lebanese CPA | 🔴 Not engaged | X-03 | Before Sprint 3 |
| COA Template | Order of CPAs | 🔴 Not engaged | F-22, A-007 | Before Sprint 2 |

---

## 7. Quality Gate Checklist (MVP-0)

| Gate | Tool | Sprint | Pass Criteria | Evidence |
|------|------|--------|---------------|----------|
| Format/Lint | ESLint + Prettier | Every | Zero errors | CI log |
| TypeCheck | tsc --noEmit | Every | Zero errors | CI log |
| Unit Tests | Vitest | Every | ≥80% coverage, 100% accounting | Coverage report |
| Boundary Tests | Madge | Every | Zero circular deps | CI log |
| Integration Tests | Testcontainers | Every PR | All pass against PG | CI log |
| RLS/Tenant Tests | Custom | Every PR | 100% negative tests pass | CI log |
| Accounting Invariants | Vitest + fast-check | Every PR | Zero shrunk failures | CI log |
| API Contract | Pact/OpenAPI | Every PR | Contracts match | CI log |
| Build | docker + next build | Every PR | Successful | CI log |
| Security | npm audit + Trivy | Every PR | Zero critical/high | CI log |
| Migration Tests | Custom | Every PR | Up/down + data integrity | CI log |
| Backup/Restore Rehearsal | Custom | RC | Successful restore | Script output |

---

## 8. Risk Register (Phase 1 Active)

| Risk | Mitigation | Owner | Status |
|------|------------|-------|--------|
| R-001: Lebanese tax assumptions | Professional review before encoding | Tax Advisor | 🔴 Not started |
| R-002: FX complexity | Dedicated FX workstream + expert policy | Accounting Lead | 🔴 Not started |
| R-004: Tenant leakage | RLS + app enforcement + negative tests | Security Lead | ✅ Specified |
| R-005: Rounding errors | decimal.js + property tests + explicit policy | Tech Lead | ✅ Specified |
| R-010: Arabic/PDF defects | RTL-first + Puppeteer + visual regression | Frontend Lead | 🟡 Specified |
| R-011: Payroll errors | External validation + test cases | Payroll Lead | 🔴 Not started |

---

## 9. Phase 1 Documentation Requirements

| Document | Location | Updated |
|----------|----------|---------|
| Phase 1 implementation plan | `docs/phase-1/00_PHASE_1_IMPLEMENTATION_PLAN.md` | Sprint 0 |
| Requirement-to-implementation traceability | `docs/phase-1/01_TRACEABILITY_MATRIX.md` | Sprint 0 |
| Phase 1 task/milestone register | `docs/phase-1/02_TASK_REGISTER.md` | Sprint 0 |
| ADR implementation status | `docs/phase-1/03_ADR_STATUS.md` | Per sprint |
| Pending decision register | `docs/phase-1/04_PENDING_DECISIONS.md` | Per sprint |
| Technical spike reports | `docs/phase-1/spikes/` | Per spike |
| Database/migration register | `docs/phase-1/05_MIGRATION_REGISTER.md` | Per migration |
| Security/authorization verification | `docs/phase-1/06_SECURITY_VERIFICATION.md` | Sprint 2 |
| Test execution reports | `docs/phase-1/07_TEST_REPORTS.md` | Per sprint |
| Risk/dependency register | `docs/phase-1/08_RISK_REGISTER.md` | Weekly |
| Phase 1 progress report | `docs/phase-1/09_PROGRESS_REPORT.md` | Per sprint |
| Phase 1 closure record | `docs/phase-1/10_PHASE_1_CLOSURE_RECORD.md` | Sprint 4 end |

---

## 10. Definition of Phase 1 Complete

Phase 1 is complete when **ALL** of the following are met:

- [ ] All 45 MVP-0 stories implemented and meeting DoD
- [ ] All 12 CI gates passing on main branch
- [ ] All 10 accounting invariants verified via property tests
- [ ] Cross-tenant/entity/branch negative tests 100% pass
- [ ] RTL visual regression tests pass for all MVP-0 pages
- [ ] Accessibility (WCAG 2.1 AA) passes for MVP-0 pages
- [ ] Backup/restore rehearsal successful (PITR + logical)
- [ ] All technical spikes resolved with decisions documented
- [ ] All professional reviews engaged (engagement letters signed)
- [ ] Pending product decisions confirmed (7 items)
- [ ] Phase 1 closure record with PASS/FAIL/BLOCKED for all criteria
- [ ] Explicit owner authorization for Phase 2 (if proceeding)

---

*This plan is the authorized Phase 1 baseline. Deviations require ADR or owner approval. All work must maintain traceability to Phase 0 requirements.*