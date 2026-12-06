# 02_TASK_REGISTER.md — Impact Erp Phase 1 Task & Milestone Register

**Status:** Phase 1 living document  
**Source:** Phase 1 implementation plan, MVP-0 backlog  
**Date:** 2026-12-06  
**Updated:** Per sprint

---

## 1. Task Register Overview

| Field | Description |
|-------|-------------|
| **Task ID** | Unique identifier (T-XXX) |
| **Story** | MVP-0 story ID (F-XX) |
| **Title** | Brief task description |
| **Owner** | Assigned role/person |
| **Sprint** | Target sprint (0-4) |
| **Status** | `NOT_STARTED` \| `IN_PROGRESS` \| `IN_REVIEW` \| `DONE` \| `BLOCKED` |
| **Dependencies** | Task IDs that must complete first |
| **Estimate** | Story points (from MVP backlog) |
| **Actual** | Actual effort (tracked) |
| **Evidence** | Links to test results, PR, docs |
| **DoD** | Definition of Done met (Y/N) |

---

## 2. Sprint 0: Setup Week (7 Days)

| Task ID | Story | Title | Owner | Status | Deps | Est | Actual | Evidence | DoD |
|---------|-------|-------|-------|--------|------|-----|--------|----------|-----|
| T-001 | F-01 | Git repo init, branching strategy, branch protection | Tech Lead | NOT_STARTED | — | 8 | — | — | N |
| T-002 | F-01 | CI pipeline: lint, typecheck, test, build, security | DevOps | NOT_STARTED | T-001 | 8 | — | — | N |
| T-003 | F-02 | Configure ESLint, Prettier, TypeScript strict, Husky | Tech Lead | NOT_STARTED | T-001 | 5 | — | — | N |
| T-004 | F-03 | Testcontainers + Vitest + Playwright config | Backend Lead | NOT_STARTED | T-002 | 8 | — | — | N |
| T-005 | F-04 | Configure pg-boss, migration runner, pgBackRest | DevOps | NOT_STARTED | T-001 | 8 | — | — | N |
| T-006 | F-05 | Implement Money, Date, UUID, Result, Email, Currency types | Tech Lead | NOT_STARTED | — | 8 | — | — | N |
| T-007 | F-06 | Property test helpers, fast-check integration | Tech Lead | NOT_STARTED | T-006 | 5 | — | — | N |
| T-008 | F-38 | i18n foundation: next-intl, EN/AR locales, RTL CSS | Frontend Lead | NOT_STARTED | T-001 | 8 | — | — | N |
| T-009 | F-05 | Architecture test (Madge boundaries) | Tech Lead | NOT_STARTED | T-006 | 1 | — | — | N |

---

## 3. Sprint 1: Foundation & Tenant/Entity

| Task ID | Story | Title | Owner | Status | Deps | Est | Actual | Evidence | DoD |
|---------|-------|-------|-------|--------|------|-----|--------|----------|-----|
| T-010 | F-07 | Tenant CRUD, plan entitlements, lifecycle | Backend | NOT_STARTED | T-001 | 8 | — | — | N |
| T-011 | F-09 | Legal entity CRUD, base currency, fiscal calendar | Backend | NOT_STARTED | T-010 | 8 | — | — | N |
| T-012 | F-10 | Branches, departments, cost/profit centers | Backend | NOT_STARTED | T-011 | 8 | — | — | N |
| T-013 | F-11 | Fiscal year/period CRUD, states (future/open/soft-close/closed/locked) | Backend | NOT_STARTED | T-011 | 8 | — | — | N |
| T-014 | F-18 | Currency CRUD, ISO 4217, precision, formatting | Backend | NOT_STARTED | T-006 | 5 | — | — | N |
| T-015 | F-19 | Exchange rate table, rate types, sources, effective dates | Backend | NOT_STARTED | T-014 | 8 | — | — | N |
| T-016 | F-20 | Tax code CRUD, rates, recoverability, effective dates | Backend | NOT_STARTED | T-006 | 8 | — | — | N |
| T-017 | F-21 | Account CRUD, hierarchy, types, normal balance, control accounts | Backend | NOT_STARTED | T-011, T-006 | 13 | — | — | N |
| T-018 | F-23 | Account activation dates, blocking, reconciliation flags | Backend | NOT_STARTED | T-017 | 5 | — | — | N |
| T-019 | F-34 | Immutable audit_event table, hash chaining, retention | Backend | NOT_STARTED | T-016 | 13 | — | — | N |
| T-020 | F-35 | RLS policies on all tenant tables, middleware context | Backend | NOT_STARTED | T-010, T-011 | 13 | — | — | N |
| T-021 | F-36 | Negative test suite: cross-tenant, cross-entity, SoD, RLS | QA | NOT_STARTED | T-020 | 13 | — | — | N |
| T-022 | F-37 | Property test suite: journal invariants, FX, reconciliation | Tech Lead | NOT_STARTED | T-007, T-017 | 13 | — | — | N |
| T-023 | F-38 | i18n foundation (next-intl, EN/AR, RTL CSS) | Frontend | NOT_STARTED | T-001 | 8 | — | — | N |
| T-024 | F-39 | Accounting glossary (EN/AR), translation key structure | Frontend | NOT_STARTED | T-023 | 8 | — | — | N |
| T-025 | F-40 | UI framework (shadcn/ui), components, forms, tables, modals | Frontend | NOT_STARTED | T-023 | 13 | — | — | N |
| T-026 | F-44 | Health endpoints, structured logs, Prometheus metrics, traces | Backend | NOT_STARTED | T-002 | 8 | — | — | N |

---

## 4. Sprint 2: Auth, Authorization, Audit, COA

| Task ID | Story | Title | Owner | Status | Deps | Est | Actual | Evidence | DoD |
|---------|-------|-------|-------|--------|------|-----|--------|----------|-----|
| T-027 | F-13 | User registration, email verification, password (Argon2id) | Backend | NOT_STARTED | T-002 | 8 | — | — | N |
| T-028 | F-14 | JWT auth, refresh tokens (HttpOnly cookie), session mgmt | Backend | NOT_STARTED | T-027 | 8 | — | — | N |
| T-029 | F-15 | MFA: TOTP + WebAuthn, recovery codes | Backend | NOT_STARTED | T-028 | 13 | — | — | N |
| T-030 | F-16 | Roles, permissions, scopes, SoD engine | Backend | NOT_STARTED | T-010, T-011 | 13 | — | — | N |
| T-031 | F-17 | Platform operator separation, break-glass | Backend | NOT_STARTED | T-030 | 5 | — | — | N |
| T-032 | F-42 | Puppeteer PDF service, Arabic fonts, template engine | Frontend | NOT_STARTED | T-023 | 13 | — | — | N |
| T-033 | F-43 | S3/MinIO abstraction, attachment metadata, access control | Backend | NOT_STARTED | T-001 | 8 | — | — | N |

---

## 5. Sprint 3: Journal Engine & Posting Service

| Task ID | Story | Title | Owner | Status | Deps | Est | Actual | Evidence | DoD |
|---------|-------|-------|-------|--------|------|-----|--------|----------|-----|
| T-034 | F-24 | Journal draft/submit/approve/post/reverse lifecycle | Backend | NOT_STARTED | T-011, T-013, T-017 | 13 | — | — | N |
| T-035 | F-25 | Journal invariants: balance, precision, period, account validation | Backend | NOT_STARTED | T-034 | 13 | — | — | N |
| T-036 | F-26 | Idempotency, concurrency, outbox event on post | Backend | NOT_STARTED | T-034 | 8 | — | — | N |
| T-037 | F-27 | Reversal (full/partial/adjustment), audit trail | Backend | NOT_STARTED | T-034 | 8 | — | — | N |
| T-038 | F-28 | Event-driven posting: rules, account resolution, FX conversion | Backend | NOT_STARTED | T-034, T-015 | 21 | — | — | N |
| T-039 | F-29 | Posting rule versioning, effective dates, conditions | Backend | NOT_STARTED | T-038 | 13 | — | — | N |
| T-040 | F-30 | Subledger reconciliation interfaces (AR/AP/Inv/Assets/Payroll) | Backend | NOT_STARTED | T-017, T-038 | 13 | — | — | N |
| T-041 | F-31 | Trial Balance report with drill-down to journal lines | Backend | NOT_STARTED | T-034 | 8 | — | — | N |
| T-042 | F-41 | RTL visual regression tests (Playwright + pixel diff) | Frontend | NOT_STARTED | T-025 | 8 | — | — | N |

---

## 6. Sprint 4: Financial Statements, UI, Docs, Backup

| Task ID | Story | Title | Owner | Status | Deps | Est | Actual | Evidence | DoD |
|---------|-------|-------|-------|--------|------|-----|--------|----------|-----|
| T-043 | F-32 | Balance Sheet, P&L, Cash Flow, Equity (configurable layout) | Backend | NOT_STARTED | T-041 | 13 | — | — | N |
| T-044 | F-33 | Report versioning, parameters recorded, reproducibility | Backend | NOT_STARTED | T-043 | 8 | — | — | N |
| T-045 | F-45 | pgBackRest config, PITR test, restore rehearsal script | DevOps | NOT_STARTED | T-005 | 8 | — | — | N |
| T-046 | F-08 | Subscription management, feature flags | Backend | NOT_STARTED | T-010 | 5 | — | — | N |
| T-047 | F-12 | Period close/reopen workflow with approvals | Backend | NOT_STARTED | T-013 | 8 | — | — | N |
| T-048 | F-22 | COA templates (Lebanese, IFRS, Generic), import/export | Backend | NOT_STARTED | T-017 | 8 | — | — | N |

---

## 7. Technical Spikes (Parallel)

| Task ID | Spike | ADR | Owner | Status | Est | Deadline | Evidence |
|---------|-------|-----|-------|--------|-----|----------|----------|
| TS-001 | Fastify vs Next.js API Routes | ADR-002 | Backend Lead | NOT_STARTED | 5d | Sprint 1 start | Benchmark report |
| TS-002 | Keycloak vs Auth0 vs Local IdP | ADR-004 | Security Lead | NOT_STARTED | 5d | Sprint 1 start | Evaluation matrix |
| TS-003 | Puppeteer vs @react-pdf/renderer | ADR-006 | Frontend Lead | NOT_STARTED | 5d | Sprint 3 start | RTL PDF comparison |
| TS-004 | pg-boss vs BullMQ vs River | ADR-005 | Backend Lead | NOT_STARTED | 3d | Sprint 1 start | Queue benchmark |
| TS-005 | Kysely vs Prisma vs Drizzle | ADR-001 | Tech Lead | NOT_STARTED | 3d | Sprint 1 start | ORM evaluation |

---

## 8. Professional Reviews (External)

| Task ID | Review Area | Professional | Status | Target Date | Evidence |
|---------|-------------|--------------|--------|-------------|----------|
| PR-001 | VAT Law & Compliance | Lebanese CPA | NOT_STARTED | Sprint 2 | Engagement letter |
| PR-002 | Corporate Income Tax | Lebanese CPA | NOT_STARTED | Sprint 3 | Engagement letter |
| PR-003 | Withholding Tax | Lebanese CPA | NOT_STARTED | Sprint 2 | Engagement letter |
| PR-004 | NSSF / Payroll / Labor Law | Lebanese Payroll Specialist | NOT_STARTED | Sprint 3 | Engagement letter |
| PR-005 | FX & Hyperinflation (IAS 21/29) | IFRS Specialist + Lebanese Auditor | NOT_STARTED | Sprint 2 | Engagement letter |
| PR-006 | Invoicing & E-Invoicing | Lebanese CPA | NOT_STARTED | Sprint 1 | Engagement letter |
| PR-007 | Statutory Reporting Forms | Lebanese CPA | NOT_STARTED | Sprint 3 | Engagement letter |
| PR-008 | Chart of Accounts Template | Order of CPAs | NOT_STARTED | Sprint 2 | Engagement letter |

---

## 9. Pending Product Decisions

| Task ID | Decision | Source | Status | Required By | Owner |
|---------|----------|--------|--------|-------------|-------|
| PD-001 | Product legal name/brand | PRD §4.8 #1 | NOT_STARTED | Sprint 0 | Product Owner |
| PD-002 | Pilot industry/customer | PRD §4.8 #2 | NOT_STARTED | Sprint 0 | Product Owner |
| PD-003 | Accounting frameworks at release | PRD §4.8 #3 | PROPOSED | Sprint 1 | Product Owner |
| PD-004 | IFRS for SMEs in MVP-0 | PRD §4.8 #4 | PROPOSED | Sprint 1 | Product Owner |
| PD-005 | Functional currency per pilot entity | PRD §4.8 #5 | NOT_STARTED | Sprint 1 | Product Owner |
| PD-006 | Lebanese COA template | PRD §4.8 #6 / A-007 | NOT_STARTED | Sprint 2 | Product Owner |
| PD-007 | Tax/payroll reviewers | PRD §4.8 #7 / A-020 | NOT_STARTED | Sprint 0 | Product Owner |
| PD-008 | SaaS tenancy tier | PRD §4.8 #9 | NOT_STARTED | Sprint 2 | Product Owner |
| PD-009 | External integrations | PRD §4.8 #12 | NOT_STARTED | Sprint 4 | Product Owner |

---

## 10. Milestone Tracker

| Milestone | Target Date | Criteria | Status |
|-----------|-------------|----------|--------|
| **M0: Git + CI Baseline** | End of Sprint 0 | Repo init, CI green, domain primitives | NOT_STARTED |
| **M1: Tenant/Entity + Auth** | End of Sprint 1 | CRUD, RLS, JWT, periods, currency, COA | NOT_STARTED |
| **M2: Accounting Core + Audit** | End of Sprint 2 | Journal engine, posting service, audit log, RLS tests | NOT_STARTED |
| **M3: Financial Statements** | End of Sprint 3 | TB, Balance Sheet, P&L, Cash Flow, Equity | NOT_STARTED |
| **M4: MVP-0 Complete** | End of Sprint 4 | All 45 stories DoD, 12 gates green, backup rehearsal | NOT_STARTED |
| **M5: Phase 1 Closure** | Post-Sprint 4 | Closure record signed, Phase 2 authorized | NOT_STARTED |

---

## 11. Task Status Summary

| Status | Count |
|--------|-------|
| NOT_STARTED | 48 |
| IN_PROGRESS | 0 |
| IN_REVIEW | 0 |
| DONE | 0 |
| BLOCKED | 0 |
| **Total** | **48** |

---

## 12. Update Protocol

- **Daily**: Owner updates task status in standup
- **Per Sprint**: Sprint review updates milestone status
- **Per ADR Decision**: Update related task dependencies
- **Per Professional Review**: Update PR status and evidence
- **Per Product Decision**: Update PD status and unblock tasks

---

*This register is updated daily. At sprint boundaries, it feeds the progress report and closure record.*