# 01_TRACEABILITY_MATRIX.md — Impact Erp Phase 1 Requirement-to-Implementation Traceability

**Status:** Phase 1 living document  
**Source:** Phase 0 PRD, ADR register, MVP backlog, test strategy  
**Date:** 2026-12-06  
**Updated:** Per sprint

---

## 1. Traceability Overview

This matrix provides end-to-end traceability from **Product Requirements** → **Architecture Decisions** → **MVP Stories** → **Implementation Tasks** → **Automated Tests** → **Acceptance Evidence**.

### 1.1 Traceability Levels

| Level | Artifact | Document |
|-------|----------|----------|
| **L0** | Product Requirements | `docs/phase-0/01_PRODUCT_REQUIREMENTS.md` |
| **L1** | Architecture Decisions | `docs/phase-0/10_ADR_REGISTER.md` |
| **L2** | Domain Model / Specs | `docs/phase-0/02_DOMAIN_MODEL.md`, `04_ACCOUNTING_ENGINE_SPEC.md` |
| **L3** | MVP Backlog Stories | `docs/phase-0/12_MVP_BACKLOG.md` |
| **L4** | Implementation Tasks | `docs/phase-1/02_TASK_REGISTER.md` |
| **L5** | Automated Tests | `docs/phase-0/09_TEST_AND_QUALITY_STRATEGY.md` |
| **L6** | Acceptance Evidence | `docs/phase-1/07_TEST_REPORTS.md`, `10_PHASE_1_CLOSURE_RECORD.md` |

---

## 2. Product Requirements → MVP-0 Stories Traceability

### 2.1 Product Goals (PRD §1.2)

| Goal | Requirement Ref | MVP-0 Stories | ADR | Test Evidence |
|------|-----------------|---------------|-----|---------------|
| **1. Double-entry accounting foundation** | PR-1.2-1 | F-21, F-24, F-25, F-28, F-29, F-30 | ADR-008, ADR-009 | Property tests J1-J10 pass; TB balances |
| **2. Complete financial lifecycle** | PR-1.2-2 | F-21 through F-33 | ADR-009 | Integration tests: journal→TB→FS |
| **3. Operational → accounting via posting rules** | PR-1.2-3 | F-28, F-29, F-30 | ADR-005, ADR-009 | Posting service contract tests; subledger reconciliation |
| **4. Multi-entity, branch, currency** | PR-1.2-4 | F-07, F-09, F-10, F-18, F-19 | ADR-003, ADR-008 | RLS negative tests; FX property tests |
| **5. Cloud + on-prem deployment** | PR-1.2-5 | F-04, F-43, F-45 | ADR-007, ADR-012 | Docker build; pgBackRest rehearsal |
| **6. EN/AR with RTL** | PR-1.2-6 | F-38, F-39, F-40, F-41, F-42 | ADR-006, ADR-009 | Visual regression LTR/RTL; a11y |
| **7. Country packs without forking** | PR-1.2-7 | F-20, F-22 | ADR-009 | Config-driven tests; no hard-coded rules |
| **8. Auditable controls, approvals, period close** | PR-1.2-8 | F-11, F-12, F-16, F-34 | ADR-011, ADR-003 | Audit log immutable; period state machine |

### 2.2 Functional Scope (PRD §1.6) → MVP-0 Coverage

| PRD Section | Module | MVP-0 Coverage | Stories |
|-------------|--------|----------------|---------|
| **A. Platform & Administration** | Platform, Organization, Identity | ✅ Complete | F-01 to F-17, F-38, F-44 |
| **B. Accounting Foundation** | Accounting (Core) | ✅ Complete | F-18 to F-37 |
| **C. Accounts Receivable** | AR | ⏳ MVP-1 | A-01 to A-04 |
| **D. Accounts Payable** | AP | ⏳ MVP-1 | A-05 to A-08, A-14 |
| **E. Cash and Treasury** | Treasury | ⏳ MVP-1 | A-09 to A-12, A-13 |
| **F. Sales & Customer Ops** | Sales | ⏳ MVP-2 | S-01 to S-03 |
| **G. Procurement & Supplier Ops** | Procurement | ⏳ MVP-2 | S-04 to S-06 |
| **H. Inventory & Warehouse** | Inventory | ⏳ MVP-2 | S-07 to S-12 |
| **I. Fixed Assets** | Assets | ⏳ MVP-3 | X-01, X-02 |
| **J. Payroll & HR** | Payroll | ⏳ MVP-3 | X-05 to X-07 |
| **K. Tax & Localization** | Tax | ⏳ MVP-3 | X-03, X-04 |
| **L. Projects & Costing** | Projects | ⏳ MVP-3 | X-08 |
| **M. Budgeting & Planning** | Budgeting | ⏳ MVP-3 | X-09 |
| **N. Reporting & Analytics** | Reporting | ✅ Partial (TB, FS) | F-31, F-32, F-33 |
| **O. Document & Workflow** | Documents, Workflow | ✅ Partial (PDF, audit) | F-34, F-42, F-43 |

### 2.3 Product Acceptance Principles (PRD §1.9) → Test Coverage

| Principle | Requirement | Test Type | Test Location | MVP-0 Status |
|-----------|-------------|-----------|---------------|--------------|
| **No unbalanced journal posted** | J1 invariant | Property | `accounting-invariants.ts:J1` | ✅ Planned |
| **Posted journal immutable** | J3 invariant | Property | `accounting-invariants.ts:J3` | ✅ Planned |
| **Traceable to source/user** | Journal header fields | Integration | `posting.integration.test.ts` | ✅ Planned |
| **Subledger reconciles to control** | J7 invariant | Property | `accounting-invariants.ts:J7` | ✅ Planned |
| **Exact decimal arithmetic** | J6 invariant | Property | `accounting-invariants.ts:J6` | ✅ Planned |
| **Tax rules effective-dated** | TaxCode entity | Unit | `tax-determination.test.ts` | ✅ Planned |
| **Tenant/entity access enforced** | RLS + app checks | RLS/Negative | `rls-test-harness.ts` | ✅ Planned |
| **EN/AR RTL works** | i18n + RTL CSS | E2E + Visual | `rtl-visual.test.ts` | ✅ Planned |
| **No compliance claim w/o sign-off** | Lebanon register | Documentation | `LEBANON_LOCALIZATION_REGISTER.md` | ✅ Tracked |

---

## 3. ADR → Implementation Traceability

| ADR | Decision | Implementation Components | Sprint | Status |
|-----|----------|---------------------------|--------|--------|
| **ADR-001** | Modular Monolith | `src/modules/<domain>/` structure; shared kernel `packages/domain/` | 0-4 | ✅ Implemented |
| **ADR-002** | API Framework (Fastify + Zod) | `apps/api/` Fastify server; `packages/api-contracts/` OpenAPI | 1-2 | 🟡 Spike needed |
| **ADR-003** | Tenant Isolation/RLS | RLS policies on all tenant tables; middleware `SET LOCAL app.current_tenant_id` | 1-2 | ✅ Specified |
| **ADR-004** | Auth/OIDC/MFA | JWT + refresh tokens; Keycloak/local IdP; TOTP/WebAuthn | 1-2 | 🟡 Spike needed |
| **ADR-005** | Background Jobs/Outbox | `outbox_event` table; pg-boss workers; cron jobs | 1,3 | ✅ Specified |
| **ADR-006** | File Storage/PDF | S3/MinIO abstraction; Puppeteer PDF service | 3-4 | 🟡 Spike needed |
| **ADR-007** | Cloud/On-Prem Packaging | Layered config (default/cloud/onprem/local); offline license JWT | 4 | ✅ Specified |
| **ADR-008** | Financial Precision | `Money` branded type; `decimal.js`; `numeric(19,4)` | 0-1 | ✅ Specified |
| **ADR-009** | Accounting Standards | Framework profiles; versioned country packs; no hard-coded rules | 1-3 | ✅ Specified |
| **ADR-010** | Reporting/Consolidation | CQRS read models; consolidation layer (MVP-3+) | MVP-3+ | ⏳ Later |
| **ADR-011** | Audit Log | `audit_event` table with hash chain; 7/10yr retention | 2 | ✅ Specified |
| **ADR-012** | Backup/Restore | pgBackRest to S3; PITR; restore rehearsal scripts | 4 | ✅ Specified |

---

## 4. MVP-0 Stories → Implementation Tasks → Tests

### 4.1 Sprint 0: Setup (7 days)

| Task | Story | Implementation | Test | Evidence |
|------|-------|----------------|------|----------|
| Git repo init | F-01 | `git init`, branching strategy, branch protection | N/A | Repo exists |
| CI pipeline | F-01 | GitHub Actions: lint, typecheck, test, build, security | Build passes | Green badge |
| Testcontainers config | F-03 | PostgreSQL 17, Redis 7 containers | Integration tests run | CI log |
| Domain primitives | F-05 | `packages/domain/src/money.ts`, `date.ts`, `uuid.ts`, `result.ts` | Property tests | Coverage 100% |
| Architecture boundaries | F-06 | Madge config; `packages/*` boundary rules | Boundary tests | Zero circular deps |

### 4.2 Sprint 1: Foundation & Tenant/Entity

| Task | Story | Implementation | Test | Evidence |
|------|-------|----------------|------|----------|
| ESLint/Prettier/TS strict | F-02 | `eslint.config.js`, `prettier.config.js`, `tsconfig.json` strict | Lint/typecheck pass | CI log |
| Husky pre-commit | F-02 | `husky` hooks for lint, typecheck, test | Pre-commit runs | Local verify |
| pg-boss + migrations | F-04 | `packages/db/migrations/`; pg-boss setup | Migration up/down | CI log |
| pgBackRest config | F-04 | `pgbackrest.conf` for S3 | Backup test | Restore rehearsal |
| Tenant CRUD | F-07 | `packages/modules/platform/src/tenant/` | CRUD + RLS | Integration tests |
| Legal Entity CRUD | F-09 | `packages/modules/organization/src/legal-entity/` | CRUD + RLS | Integration tests |
| Branches/Departments/Centers | F-10 | `packages/modules/organization/src/dimensions/` | CRUD + scoping | Integration tests |
| Fiscal periods + states | F-11 | `packages/modules/organization/src/periods/` | State machine | Integration tests |
| Currency CRUD + ISO 4217 | F-18 | `packages/modules/masterdata/src/currency/` | CRUD + formatting | Unit tests |
| i18n foundation | F-38 | `next-intl` config; EN/AR locales; RTL CSS | Translation completeness | CI check |

### 4.3 Sprint 2: Auth, Authorization, Audit, COA

| Task | Story | Implementation | Test | Evidence |
|------|-------|----------------|------|----------|
| User registration + Argon2id | F-13 | `packages/modules/identity/src/user/` | Auth flow tests | Integration tests |
| JWT + refresh tokens | F-14 | Access (15m) + refresh (7d, HttpOnly); rotation | Token lifecycle | Integration tests |
| Roles, permissions, SoD | F-16 | `packages/modules/identity/src/rbac/` | Permission matrix | Unit + integration |
| Exchange rate table | F-19 | `packages/modules/masterdata/src/fx-rate/` | CRUD + effective dates | Unit + property |
| Tax code CRUD | F-20 | `packages/modules/masterdata/src/tax-code/` | Effective-dated | Unit tests |
| Account CRUD + hierarchy | F-21 | `packages/modules/accounting/src/coa/` | Control accounts | Integration tests |
| Account activation/blocking | F-23 | `isActive`, `blockedForPosting`, dates | Validation tests | Unit tests |
| Audit event table + hash chain | F-34 | `packages/modules/audit/src/audit-event/` | Tamper detection | Property tests |
| RLS policies + middleware | F-35 | Migration templates; middleware context | 100% negative tests | RLS test harness |
| Accounting glossary | F-39 | `packages/ui/src/locales/` EN/AR JSON | Completeness check | CI validation |
| Health/observability | F-44 | `/api/health`, `/api/health/ready`, Prometheus metrics | Health checks | Integration tests |

### 4.4 Sprint 3: Journal Engine & Posting Service

| Task | Story | Implementation | Test | Evidence |
|------|-------|----------------|------|----------|
| Journal lifecycle (states) | F-24 | `packages/modules/accounting/src/journal/` | State machine | Integration tests |
| Journal invariants (J1-J10) | F-25 | Validation in `JournalHeader/Line` entities | Property tests | 10 invariants pass |
| Idempotency + outbox | F-26 | `idempotencyKey` unique constraint; outbox event | Duplicate returns original | Integration + property |
| Reversal (full/partial/adjustment) | F-27 | `ReversalType` enum; audit trail links | Reversal links original | Property + integration |
| Posting service + rules | F-28 | `PostingService.post()`; rule resolution; FX | Contract tests | Integration tests |
| Posting rule versioning | F-29 | Effective-dated rules; conditions | Version isolation | Integration tests |
| Subledger reconciliation | F-30 | `SubledgerReconciliation` interface | AR/AP/Inv/Assets/Payroll | Integration tests |
| Negative test suite | F-36 | Cross-tenant, cross-entity, SoD, RLS bypass | 100% denied | RLS test harness |
| Property test suite | F-37 | J1-J10, FX determinism, reconciliation | fast-check | Zero shrunk failures |

### 4.5 Sprint 4: Financial Statements, UI, Docs, Backup

| Task | Story | Implementation | Test | Evidence |
|------|-------|----------------|------|----------|
| Trial Balance report | F-31 | `packages/modules/reporting/src/trial-balance/` | Drill-down to journal | Integration + E2E |
| Financial statements | F-32 | Balance Sheet, P&L, Cash Flow, Equity | Reproducible, traceable | Integration + E2E |
| Report versioning | F-33 | Layout/mapping/framework version recorded | Parameter capture | Integration tests |
| UI framework (shadcn/ui) | F-40 | `packages/ui/src/components/` | Component tests | Visual regression |
| RTL visual regression | F-41 | Playwright pixel diff LTR/RTL | Pixel diff pass | CI artifact |
| Puppeteer PDF + Arabic fonts | F-42 | `packages/modules/documents/src/pdf/` | Arabic invoice correct | Visual + integration |
| S3/MinIO abstraction | F-43 | `FileStorage` interface + implementations | S3 + MinIO tests | Integration tests |
| Backup/restore rehearsal | F-45 | `scripts/backup-restore-rehearsal.sh` | PITR + logical restore | Script output |

---

## 5. Test Traceability

### 5.1 Test → Requirement → Story Mapping

| Test ID | Test Type | Requirement | MVP Stories | Location |
|---------|-----------|-------------|-------------|----------|
| T-001 | Property | J1: Journal balances | F-25, F-37 | `accounting-invariants.ts` |
| T-002 | Property | J2: Single-sided lines | F-25, F-37 | `accounting-invariants.ts` |
| T-003 | Property | J3: Immutable posted journal | F-25, F-37 | `accounting-invariants.ts` |
| T-004 | Property | J4: Reversal audit trail | F-27, F-37 | `accounting-invariants.ts` |
| T-005 | Property | J5: Idempotency | F-26, F-37 | `accounting-invariants.ts` |
| T-006 | Property | J6: FX determinism | F-19, F-37 | `accounting-invariants.ts` |
| T-007 | Property | J7: Subledger reconciliation | F-30, F-37 | `accounting-invariants.ts` |
| T-008 | Property | J8: Period close blocks | F-12, F-37 | `accounting-invariants.ts` |
| T-009 | Negative | Cross-tenant denied | F-35, F-36 | `rls-test-harness.ts` |
| T-010 | Negative | Cross-entity denied | F-35, F-36 | `rls-test-harness.ts` |
| T-011 | Negative | RLS bypass returns empty | F-35, F-36 | `rls-test-harness.ts` |
| T-012 | Integration | Posting service contract | F-28, F-29 | `posting.integration.test.ts` |
| T-013 | Integration | Subledger reconciliation | F-30 | `reconciliation.integration.test.ts` |
| T-014 | Integration | Journal lifecycle | F-24 | `journal.integration.test.ts` |
| T-015 | Integration | Auth flow | F-13, F-14 | `auth.integration.test.ts` |
| T-016 | Contract | API OpenAPI spec | F-13 to F-33 | `api-contract.test.ts` |
| T-017 | Contract | Pact consumer contracts | F-13 to F-33 | `pact.verify.test.ts` |
| T-018 | E2E | Login → Journal → TB | F-01 to F-31 | `e2e/journal-flow.test.ts` |
| T-019 | E2E | RTL layout all pages | F-38 to F-42 | `e2e/rtl-visual.test.ts` |
| T-020 | Visual | RTL pixel diff | F-41 | `e2e/rtl-visual.test.ts` |
| T-021 | a11y | WCAG 2.1 AA | F-40 | `e2e/accessibility.test.ts` |
| T-022 | Visual | Arabic PDF rendering | F-42 | `e2e/pdf-rendering.test.ts` |
| T-023 | Operational | Backup/restore rehearsal | F-45 | `scripts/backup-restore-rehearsal.sh` |
| T-024 | Migration | Up/down + data integrity | F-04 | `migration.test.ts` |
| T-025 | Boundary | No circular deps | F-06 | `boundary.test.ts` |

### 5.1.1 Where these tests are today (checked 2026-12-26)

The table above names the files planned in Phase 0. The tests were written under other names. This is where each one is today. Checked by Claude Code (an automated reading of the repository, not an independent review). 🟢 found and passing in the last full run; 🟠 partly; 🔴 not found.

| Test ID | Found in | State |
|---------|----------|-------|
| T-001 | `packages/testing/src/accounting-invariants.test.ts` (J1 cases, fast-check); `apps/api/src/modules/accounting/money.test.ts` (one-unit imbalance refused); `apps/api/src/modules/accounting/reversal.test.ts` (the database refuses at commit a posted journal that does not balance, whoever writes it) | 🟢 |
| T-002 | `packages/testing/src/accounting-invariants.test.ts` (J2 cases); `apps/api/src/modules/accounting/money.test.ts` (2026-12-26, fast-check over the API: a balanced journal with random sides is accepted only when each line has exactly one side above zero as stored, rounded to four places, and no negative amount) | 🟢 |
| T-003 | `apps/api/src/modules/accounting/reversal.test.ts` ("keeps a posted journal's figures in the database…", migration `20261226290000`); `journal-status.test.ts` (status transitions refused in the database) | 🟢 |
| T-004 | `apps/api/src/modules/accounting/reversal-properties.test.ts` (fast-check: a full reversal mirrors and nets each account to zero; later reversals take exactly what is left; partial reversals within what is left and balanced, others refused); `reversal.test.ts`, `auto-reversal.test.ts` | 🟢 |
| T-005 | `apps/api/src/modules/accounting/money.test.ts` (2026-12-26, fast-check over the API: random waves of simultaneous saves naming keys from a small pool make exactly one journal per key, one 201 and otherwise 200 with the same journal); `reversal.test.ts` ("makes one journal per idempotency key…", repeated and simultaneous); `journal-import.test.ts`; `cheque-deposit.test.ts`; `payroll.test.ts` | 🟢 |
| T-006 | `packages/testing/src/accounting-invariants.test.ts` (convert: half-up rounding to functional precision); `packages/domain/src/money.test.ts` | 🟠 rounding is tested; rate selection is not automatic (PD-005) |
| T-007 | `apps/api/src/modules/subledger-properties.test.ts`, `reconciliation-properties.test.ts` (fast-check) | 🟢 |
| T-008 | `apps/api/src/modules/accounting/journal-period.test.ts`; `ar-ap-cash/closed-period.test.ts` (refused in the database whatever writes it) | 🟢 |
| T-009 | `apps/api/src/modules/accounting/tenant-isolation.test.ts`; `apps/api/src/integration.test.ts` | 🟢 |
| T-010 | `apps/api/src/modules/accounting/cross-company.test.ts`; journal line same-company rule (JLC01) tests | 🟢 |
| T-011 | `apps/api/src/modules/accounting/tenant-isolation.test.ts` ("row-level security, as the API database role": no bypass, fail closed) | 🟢 |
| T-012 | Each document's posting is tested in its own module (invoices, receipts, payments, stock, assets, payroll) | 🟠 the rule-driven posting service (T-038/T-039) waits for a decision |
| T-013 | `apps/api/src/modules/ar-ap-cash/reconciliation.test.ts`; `assets-tax-payroll-projects/asset-reconciliation.test.ts` | 🟢 |
| T-014 | `apps/api/src/modules/accounting/journal-status.test.ts`, `journal-edit.test.ts` | 🟢 |
| T-015 | `apps/api/src/modules/identity/identity.test.ts`, `sessions.test.ts`, `refresh-cookie.test.ts`, `webauthn.test.ts` | 🟢 |
| T-016 | `apps/api/src/contract/api-contract.test.ts` (2026-12-26): the published contract `apps/api/src/contract/openapi-contract.json` (576 operations: parameters, request fields required or optional, and the fields each response status always has) is compared with the OpenAPI description the API serves; a change that would break a client (operation, status or always-present response field gone; input removed or newly required) fails, and any other change fails until the file is updated (`UPDATE_API_CONTRACT=1`), so it shows in review. Rules tested on planted faults (`summary.test.ts`). The served description itself was wrong until then: zod schemas came out as zod objects and path parameters as `def` and `type`; `plugins/swagger.ts` now converts them to JSON Schema, and the test checks it stays so. `route-guards.test.ts` checks every route's permission guard | 🟢 |
| T-017 | `scripts/check-web-api-calls.mjs` (2026-12-26, CI "Architecture Boundaries" job): every API address the web app builds or its unit tests expect (456) must be a route in the published contract (T-016), so a route renamed or removed while the web still calls it fails. Paths only, not methods or bodies; an address held whole in a variable is not seen. Tested in `check-web-api-calls.test.mjs`. In the browser tests (2026-12-26, `apps/web/e2e/contract.ts`): every call a screen makes, on all 59 menu screens, the accessibility screens and the journal flow (sign-in, create, submit, approve, post), must be a method and path the contract publishes, so a wrong method fails too; query names and body fields are checked where the operation publishes a schema for them (required fields present, no unknown fields), and every fixture or fake answer must carry the fields the API always returns for that status, so the fixtures cannot drift from the real API (it found 5 that had). Many routes read their query or body in the handler without a published schema; those are not checked. No Pact (a package to approve) | 🟠 paths and methods checked; shapes checked where the API publishes them |
| T-018 | `apps/web/e2e/journal-flow.e2e.ts`: in the browser, a preparer signs in, writes a two-line journal, saves and submits it (and is not offered its approval); someone else signs in, approves and posts it after the confirmation; the trial balance shows both accounts. The API is an in-memory fake that keeps the journals and works the trial balance out from the posted ones; any call it cannot answer fails the test. Checked to fail when posting does not reach the trial balance. API-level flows are tested in `apps/api` (journals, `trial-balance.test.ts`) | 🟠 the browser half runs against a fake API; no flow against the real API and database |
| T-019 | `apps/web/e2e/rtl.e2e.ts` (Arabic screens with fixtures, screenshots); `apps/web/e2e/rtl-all-screens.e2e.ts` (2026-12-26): every tenant screen in the menu (59) opened in Arabic: reads right to left, menu on the right, heading at the right, no sideways scrolling, nothing thrown in the page (checked on a planted too-wide panel). It found the print date on Approvals and Company structure rendered on the server, breaking hydration when the server's date differs; now taken in the browser (`lib/use-today.ts`) | 🟢 menu screens; detail pages and platform screens not walked |
| T-020 | `apps/web/e2e/rtl.e2e.ts` with `e2e/__screenshots__` baselines; CI "Visual (RTL) Tests" job | 🟢 |
| T-021 | `apps/web/e2e/a11y.e2e.ts` with `e2e/a11y.ts` (in-page checks, no checker package): page language and direction, a level-one heading, names for every button, link and form field, image alternatives, unique ids, table headers and AA text contrast, on six screens in English and Arabic and the icon menu; a self-test plants one fault of each kind and expects it found. Runs in the CI e2e job | 🟠 a set of screens, not all pages; not a full WCAG audit (no focus order or screen-reader pass) |
| T-022 | — (documents print from browser print pages; Puppeteer awaits approval) | 🔴 |
| T-023 | `scripts/backup-restore-rehearsal.sh`; CI "Backup/Restore Rehearsal" job | 🟢 (logical restore; no PITR, pgBackRest not set up) |
| T-024 | `packages/db/src/migrate.test.ts`; CI applies, rolls back and re-applies every migration | 🟢 |
| T-025 | `scripts/check-boundaries.mjs`; CI "Architecture Boundaries" job | 🟢 |

**Two numberings.** J1-J8 above follow the test strategy (`docs/phase-0/09_TEST_AND_QUALITY_STRATEGY.md`), and the code's test names follow it. The accounting engine spec (`docs/phase-0/04_ACCOUNTING_ENGINE_SPEC.md` 3.4) numbers ten posting checks differently. Where those stand: J1 balance, J2 one side, J10 no negative amounts as above (amounts over four places are rounded half-up and the rounded value is checked and stored, not refused); J3 postable account (JAP01, `account-posting.test.ts`); J4 open period (T-008); J5 dimensions of the same company and active (JLC01, JDI01, `cross-company.test.ts`, `dimension-update.test.ts`); J7 idempotency (T-005); J8 approvals (posting only from APPROVED, JST01; the preparer cannot approve, SOD01; `journal-status.test.ts`, `segregation.test.ts`); J9 a rate above zero (database checks), the rate itself is entered, not taken from a table (PD-005). **J6 is not enforced**: the spec asks for a subledger reference on lines of accounts marked "reconciliation required", but the chart templates mark bank accounts with that flag (bank reconciliation), and manual journals on receivable and payable control accounts are allowed and shown as reconciling items (`ar-ap-reconciliation.ts`); awaiting a decision.

### 5.2 Coverage Targets

| Domain | Unit Coverage | Property Tests | Integration Coverage | E2E Coverage |
|--------|---------------|----------------|---------------------|--------------|
| Accounting (Core) | 100% | 10 invariants | 100% critical paths | J1, J4, J7 |
| Tenant/Organization | 80% | N/A | 100% CRUD + RLS | N/A |
| Identity/Access | 80% | N/A | 100% auth flows | J1, J8 |
| Master Data | 80% | FX determinism | 80% | N/A |
| Reporting | 80% | Reproducibility | 80% | J1, J7 |
| UI/i18n | N/A | N/A | N/A | 100% MVP-0 pages |

---

## 6. Acceptance Evidence Checklist (Per Story)

For each MVP-0 story, the following evidence must be recorded at completion:

| Evidence Type | Format | Location |
|---------------|--------|----------|
| **Implementation** | Source files | `src/modules/<domain>/` |
| **Unit Tests** | Vitest results | CI artifacts / `coverage/` |
| **Property Tests** | fast-check output | CI log (numRuns, shrinks) |
| **Integration Tests** | Testcontainers results | CI log |
| **RLS/Negative Tests** | Test harness output | CI log (100% pass) |
| **Contract Tests** | Pact/OpenAPI validation | CI log |
| **E2E Tests** | Playwright report | `playwright-report/` |
| **Visual Regression** | Pixel diff screenshots | `e2e/snapshots/` |
| **Accessibility** | axe-core violations | CI log (zero) |
| **Build** | Docker + Next.js build | CI log (success) |
| **Security Scan** | npm audit + Trivy | CI log (zero critical/high) |
| **Migration Test** | Up/down + data check | CI log |

---

## 7. Traceability Maintenance

### 7.1 Update Cadence
- **Per Sprint**: Update story status, test results, evidence links
- **Per ADR Decision**: Update ADR status, link to implementation tasks
- **Per Professional Review**: Update Lebanon register status, link to config values
- **Per Release**: Generate traceability report for closure record

### 7.2 Traceability Report Template (Phase 1 Closure)

```
Phase 1 Traceability Summary
============================
Requirements Traced: XX/XX (100%)
ADRs Implemented: X/12 (X Accepted, X Proposed)
MVP-0 Stories Complete: 45/45 (100%)
Tests Passing: XXXX/XXXX (100%)
- Property: XX/XX
- Integration: XX/XX
- RLS/Negative: XX/XX
- Contract: XX/XX
- E2E: XX/XX
- Visual: XX/XX
- a11y: XX/XX
Coverage: XX% overall, 100% accounting
Evidence Collected: All stories have complete evidence package
Blockers: [List any remaining]
```

---

## 8. Cross-Reference Index

| From | To | Document |
|------|----|----------|
| PRD Goal 1 | ADR-008, ADR-009 | `01_PRODUCT_REQUIREMENTS.md` → `10_ADR_REGISTER.md` |
| PRD Goal 3 | ADR-005, ADR-009 | `01_PRODUCT_REQUIREMENTS.md` → `10_ADR_REGISTER.md` |
| PRD Principle 1 | F-25, T-001 | `01_PRODUCT_REQUIREMENTS.md` → `12_MVP_BACKLOG.md` → `09_TEST_AND_QUALITY_STRATEGY.md` |
| ADR-003 | F-35, F-36, T-009 | `10_ADR_REGISTER.md` → `12_MVP_BACKLOG.md` → `09_TEST_AND_QUALITY_STRATEGY.md` |
| ADR-008 | F-05, T-006 | `10_ADR_REGISTER.md` → `12_MVP_BACKLOG.md` → `09_TEST_AND_QUALITY_STRATEGY.md` |
| ADR-009 | F-20, F-21, F-28, F-29 | `10_ADR_REGISTER.md` → `12_MVP_BACKLOG.md` |
| ADR-011 | F-34, T-003, T-004 | `10_ADR_REGISTER.md` → `12_MVP_BACKLOG.md` → `09_TEST_AND_QUALITY_STRATEGY.md` |
| Lebanon Register | X-03, X-06, F-19, F-28 | `06_LEBANON_LOCALIZATION_REGISTER.md` → `12_MVP_BACKLOG.md` |

---

*This traceability matrix is updated each sprint. At Phase 1 closure, it becomes the authoritative evidence map for the Phase 1 closure record.*