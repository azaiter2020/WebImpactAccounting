# 02_TASK_REGISTER.md — Impact Erp Phase 1 Task & Milestone Register

**Status:** Phase 1 living document  
**Source:** Phase 1 implementation plan, MVP-0 backlog  
**Date:** 2026-12-06  
**Updated:** 2026-12-07 (statuses verified against the code on branch `fix/api-typecheck`, see §0)

---

## 0. Status Snapshot (2026-12-07)

The register was last edited before any code existed. Commit `debab4e` then landed an MVP across all modules, and branch `fix/api-typecheck` fixed and tested it. Each status below was checked against the code and tests, not against commit messages:

- **DONE**: implemented *and* covered by passing automated tests.
- **IN_PROGRESS**: code exists but is partial or untested.
- **NOT_STARTED**: no code found.

Test baseline: root `npm test` passes. API: 33 integration tests (identity, tenant isolation, smoke). Domain: 56. Invariants: 9 property tests. Migrations: 6. Typecheck passes; lint has 0 errors.

**Blocking gaps found during verification** (see §13 for all of them):

1. ~~No audit events are written.~~ Fixed 2026-12-07 (G-1).
2. ~~Five permissions used by routes are not seeded.~~ Fixed 2026-12-07 (G-2).
3. **CI has never run.** The repo has no git remote. The known breakages (G-4 to G-7) were fixed 2026-12-07 and every job's steps pass when replayed on a fresh clone, but the workflow itself is unproven until it runs on GitHub.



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
| T-001 | F-01 | Git repo init, branching strategy, branch protection | Tech Lead | IN_PROGRESS | — | 8 | — | Repo and feature branches exist. No remote is configured, so branch protection can't be set up yet | N |
| T-002 | F-01 | CI pipeline: lint, typecheck, test, build, security | DevOps | IN_PROGRESS | T-001 | 8 | — | `.github/workflows/ci.yml`: lint/typecheck, unit, boundaries, integration (real DB), backup rehearsal, build (3 images), security. Fixed 2026-12-07 (`fdb6443`..`fc089e4`); steps verified on a fresh clone. Not yet run on GitHub (no remote) | N |
| T-003 | F-02 | Configure ESLint, Prettier, TypeScript strict, Husky | Tech Lead | DONE | T-001 | 8 | — | `eslint.config.js`, `.prettierrc`, strict TS (`exactOptionalPropertyTypes`, `noUncheckedIndexedAccess`), `.husky/pre-commit`. Typecheck clean; lint 0 errors (≈140 warnings) | Y |
| T-004 | F-03 | Testcontainers + Vitest + Playwright config | Backend Lead | IN_PROGRESS | T-002 | 8 | — | Vitest 5.1 in every workspace. CI uses service containers instead of Testcontainers. Playwright: `apps/web/playwright.config.ts` with the visual specs of T-042 (`*.e2e.ts`, so Vitest does not pick them up); no CI job yet (Linux baselines missing) | N |
| T-005 | F-04 | Configure pg-boss, migration runner, pgBackRest | DevOps | IN_PROGRESS | T-001 | 8 | — | pg-boss: `apps/api/src/plugins/queue.ts`. Runner with up/down/status/baseline plus tests (`d3ddcb5`); all migrations roll back and re-apply. No pgBackRest | N |
| T-006 | F-05 | Implement Money, Date, UUID, Result, Email, Currency types | Tech Lead | IN_PROGRESS | — | 8 | — | `packages/domain`, 59 tests. `Money` is decimal-based (decimal.js, half-up to 4 dp, matching NUMERIC(19,4)) and the API's posting paths use it (journals, AR/AP invoices, receipts, payments, depreciation, payroll, orders); `money.test.ts` in the API covers it end to end. Pending first CI run | N |
| T-007 | F-06 | Property test helpers, fast-check integration | Tech Lead | DONE | T-006 | 5 | — | `packages/testing/src/accounting-invariants.ts` (arbitraries, J1/J2 checks, FX policy), 9 property tests (`aa33909`) | Y |
| T-008 | F-38 | i18n foundation: next-intl, EN/AR locales, RTL CSS | Frontend Lead | IN_PROGRESS | T-001 | 8 | — | 2026-12-10, without next-intl: `lib/i18n.ts` (English and Arabic catalogues, the Arabic typed against the English so a missing key fails the build; placeholders; role names), `components/LocaleProvider.tsx`; the root layout renders `<html lang dir>` from the `impact.locale` cookie, so Arabic is right to left from the first paint; switch on the sign-in page and in the account menu. RTL CSS: logical properties throughout, mirrored arrows and chevrons, the mobile drawer from the right, Arabic font stack, codes and amounts kept left to right. Translated: the menu (all screens), header, command search (finds screens in either language), account menu, sign-in, overview; every page's title and description (`page.<screen>` keys, looked up by PageHeader), the approvals inbox (with Arabic plural forms for waiting times), the report tabs and buttons, Arabic account names on the trial balance; the financial reports in full (options, trial balance, drill-down, the four statements' labels and totals, CSV export in the chosen language, Arabic account names on statement lines from the chart, so the API output and saved-run fingerprints are unchanged); dates kept in order inside Arabic text; the journals screen (list, filters, detail and history, workflow prompts, editor and its checks; statuses and sources in `lib/journals.ts` by key; Arabic account names from the chart); the chart of accounts screen and the import panel (type, classification and check texts in `lib/accounts.ts` by key; Arabic names first in Arabic); customers and suppliers (one key per side for every sentence, `partyFormProblem` and `accountLockReason` take the language; Arabic party and account names); customer and supplier invoices, receipts and payments, and the exchange-rate field (`invoiceFormProblem`, `settlementFormProblem`, `rateProblem`, `invoiceStatusLabel`, `paymentMethodLabel` take the language); accounting periods, the close checklist and reopen requests (`periodLabel`, `periodTitle`, `stateLabel`, `actionLabel`, `describePending`, `lockBlocker`, `checklistProgress`, `stepText`, `describeCapacities` take the language; checklist steps in Arabic by their fixed code, the API's English otherwise; month-named periods in Levantine month names); fiscal years (`previewFiscalYear`, `yearEndCloseBlocker`, `lockYearBlocker`, `describeStates`, `describeResult` take the language; the shared calendar rules' date problems mapped to Arabic); users and external auditors (`statusLabel`, `roleLabel`, `managedElsewhere`, `resetBlocker`, `removeBlocker`, `newUserProblem`, `selfLockoutWarning`, `describeEngagement`, `endDateProblem` take the language; system roles by their Arabic names); currencies and exchange rates (`lockedReason`, `rateFormProblem`, `describeRateType`, `describeSource` take the language; Arabic currency names; the invoice rate field names the rate type in Arabic); custom statements (`statementLabel`, `kindLabel`, `localized`, `layoutFormProblem` take the language; starter layouts carry Arabic line labels; the editor takes an Arabic label per line; report lines show the layout's Arabic labels and the chart's Arabic account names; the reports' period picker in Arabic), cash (the subledger tiles and the reconciliation note), the change-password page and the sign-in password step (`newPasswordProblem` takes the language), the session-expiry notice and the currency picker (Arabic currency names), inventory (item types and valuation methods in Arabic), FX revaluation (policy, runs, realized FX accounts; `rateTypeLabel`, `policyProblem`, `realizedProblem`, `periodLabel`, `describeJournalStatus`, `accountLabel` take the language, account names from the chart in Arabic), consolidation and integrations (groups, members, the reporting and webhook placeholders, import and export; `methodLabel`, `groupLockReason`, `groupFormProblem`, `memberFormProblem` take the language), assets, tax, payroll and projects (asset states, tax directions and cost types in Arabic), and the platform currency catalogue and shared rates with the feed panel (`currencyFormProblem`, `decimalsLocked`, `activeLocked`, `parseRatesFile`, `describeSchedule`, `describeRun` take the language). Every screen now has Arabic; messages written by the API (errors, the feed's LBP reason) stay in English; Western digits kept in both languages. Tests: `i18n.test.ts`. Duplicate of T-023 | N |
| T-009 | F-05 | Architecture test (Madge boundaries) | Tech Lead | IN_PROGRESS | T-006 | 1 | — | `scripts/check-boundaries.mjs` (no Madge dependency): packages never import apps, domain stays pure, web stays off the DB layer, no workspace cycles, declared internal imports. Verified against planted violations; pending first CI run | N |

---

## 3. Sprint 1: Foundation & Tenant/Entity

| Task ID | Story | Title | Owner | Status | Deps | Est | Actual | Evidence | DoD |
|---------|-------|-------|-------|--------|------|-----|--------|----------|-----|
| T-010 | F-07 | Tenant CRUD, plan entitlements, lifecycle | Backend | IN_PROGRESS | T-001 | 8 | — | `modules/platform` has tenant create/list/get/configure; entitlement and feature-flag tables exist. Untested; `platform.tenant.read` not seeded | N |
| T-011 | F-09 | Legal entity CRUD, base currency, fiscal calendar | Backend | IN_PROGRESS | T-010 | 8 | — | `modules/organization` entity CRUD. Used by the integration tests, but CRUD itself is untested | N |
| T-012 | F-10 | Branches, departments, cost/profit centers | Backend | IN_PROGRESS | T-011 | 8 | — | Branch routes plus generic dimension CRUD in `modules/organization`. Create/list always returned 400 until 2026-12-07 (wrong params schema). Branch list now tested; create and dimensions untested | N |
| T-013 | F-11 | Fiscal year/period CRUD, states (future/open/soft-close/closed/locked) | Backend | IN_PROGRESS | T-011 | 8 | — | Period create/list/close/reopen; `period.state` defaults to FUTURE. Create/list returned 400 until 2026-12-07 (same params bug). Lifecycle (2026-12-08, `organization/periods.ts`, migration `20261208110000`): open (FUTURE), soft-close (OPEN), close (OPEN/SOFT_CLOSE; refused with 409 + counts while journals are unposted unless `force`; never FUTURE/CLOSED/LOCKED, which `force` used to allow), reopen (SOFT_CLOSE/CLOSED, reason required and kept). List adds fiscal year and unposted journal counts, ordered by date. Tested (`periods.test.ts`). Web: `/periods` screen. Fiscal years (2026-12-08, `organization/fiscal-years.ts`): list, get, create (monthly periods generated, or none), delete while untouched; period create checks the year's range, overlap and number (409). Migration `20261208120000` enforces in the database that an entity's fiscal years and a year's periods do not overlap and periods lie inside their year. Web: `/fiscal-years` screen (create with live preview of periods and gap warnings, add periods, delete). Close checklist (§7.2, 2026-12-08, `organization/close-checklist.ts`, migration `20261208130000`): GET `/periods/:id/checklist`, PUT `/periods/:id/checklist/:step` (DONE / NOT_APPLICABLE with a note / PENDING; permission `organization.period.checklist`); depreciation is checked by the system; closing (step 10) needs steps 1-9 complete, even with force; reopening clears sign-offs. Reopen approvals (§7.3, 2026-12-08, `organization/reopen-requests.ts`, migration `20261208140000`): `POST /periods/:id/reopen` is gone; reopening is a request (`POST /periods/:id/reopen-requests`, reason; evidence when LOCKED) approved per capacity (SOFT_CLOSE→OPEN: controller; CLOSED→OPEN: finance director + controller; LOCKED→CLOSED: CFO + external auditor), applied on the last approval; reject (note) / cancel; requester can't approve (SOD01); approvers and requester are notified. Web: requests and approvals on `/periods`. External auditor (2026-12-08, `identity/external-auditors.ts`, migration `20261208150000`): system role `external_auditor` = the auditor's reads + the external-auditor approval; assigned only via GET/PUT/DELETE `/external-auditors[/:userId]` (tenant admin, end date required, at most 366 days ahead; holds no other role in the tenant); approve/reject re-check grants in the database, so a withdrawn or expired engagement stops at once. Web: `/external-auditors` screen (engage an eligible member with a last day of access, renew, end now; flags engagements ending within 30 days); the end-date rule is shared in `@impact-erp/domain/engagement`. Lock (2026-12-08, migration `20261208160000`): `POST /periods/:id/lock` (CLOSED → LOCKED, permission `organization.period.lock`: finance director, tenant admin), in date order (earlier periods of the entity locked first), refused while a reopen request is pending; periods carry `lockedAt`. A trigger holds it in the database: only CLOSED becomes LOCKED; a locked period changes only back to CLOSED, and only with a fully approved unlock request. Year lock (2026-12-08, `organization/fiscal-years.ts`): `POST /entities/:entityId/fiscal-years/:fiscalYearId/lock` locks every closed period of the year at once (all or none), refusing with 409 while a period is not closed (`notClosedPeriods`), an earlier period is not locked (`unlockedEarlierPeriods`), a reopen request is pending (`reopenRequestIds`) or revenue/expense accounts still have a balance for the year, i.e. no year-end close (`unclosedAccounts`). Not built: year-end close does not lock the year itself (it needs its last period open, so locking stays a separate step); Web: `/fiscal-years` has a Lock year button (says what blocks it: periods not closed, earlier years not locked; reminds to run the year-end close first) and marks locked years; a Year-end close button (checks the year's last period takes postings and its journals are posted, picks the retained earnings account, posts the closing journal); Web: closed periods on `/periods` have a Lock button (explains why when out of order or a reopen request is pending; confirms that unlocking needs the CFO and the external auditor); locked periods show when they were locked; the checklist does not verify reconciliations itself | N |
| T-014 | F-18 | Currency CRUD, ISO 4217, precision, formatting | Backend | IN_PROGRESS | T-006 | 5 | — | Currency routes in `modules/masterdata`. Parsing/formatting tested in the domain package; routes untested | N |
| T-015 | F-19 | Exchange rate table, rate types, sources, effective dates | Backend | IN_PROGRESS | T-014 | 8 | — | Exchange-rate routes in `modules/masterdata`. Untested | N |
| T-016 | F-20 | Tax code CRUD, rates, recoverability, effective dates | Backend | IN_PROGRESS | T-006 | 8 | — | Tax-code create/list/get. No update route; untested | N |
| T-017 | F-21 | Account CRUD, hierarchy, types, normal balance, control accounts | Backend | IN_PROGRESS | T-011, T-006 | 13 | — | Account create/list in `modules/accounting`, tested (`account-classification.test.ts`). Asset and liability accounts carry a current / non-current classification, revenue and expense accounts a P&L classification, any account a cash flow classification (CASH on assets only), equity reserves an OCI classification; all set on create or with `PATCH /accounts/:id/classification` (migrations `20261207180000`, `20261207190000`, `20261207200000`, `20261207210000`). Update (2026-12-09, `account-routes.ts`, `account-update.test.ts`): `PATCH /entities/:entityId/accounts/:accountId` changes names, parent, active flag, last active day, blocked and reconciliation flags, sort order; code, type, normal balance and currency stay fixed; a parent must be of the same type (also on create) and not the account or one of its sub-accounts; an account can't be made inactive while it has active sub-accounts, active customers, suppliers or cash accounts posting to it, or a posted balance. The list now pages in code order (it paged by id while sorting by code), takes `isActive` / `isControlAccount` as text, and returns the posting flags and currency. Web: `/accounts` screen (tree by parent, type tabs, search, create, edit inline, classifications) | N |
| T-018 | F-23 | Account activation dates, blocking, reconciliation flags | Backend | IN_PROGRESS | T-017 | 5 | — | Columns stored; inactive or blocked accounts are rejected on journal create. Untested | N |
| T-019 | F-34 | Immutable audit_event table, hash chaining, retention | Backend | IN_PROGRESS | T-016 | 13 | — | Migration `20261207110100`: triggers on all 82 business tables write events in the same transaction (actor, request id, IP, redacted before/after state); per-tenant hash chain with `verify_audit_chain`; append-only; app role is read-only. Login/logout/refresh-reuse events in `services/audit.ts`. API `/api/v1/audit` (list, detail, export, verify). Tested in `audit.test.ts` (18 tests). Remaining: retention schedule (a purge mechanism exists, no policy or job) | N |
| T-020 | F-35 | RLS policies on all tenant tables, middleware context | Backend | DONE | T-010, T-011 | 13 | — | `c531433`: RLS enforced for a non-owner app role, per-request tenant context, entity-ownership check (`71371c1`). Verified by `tenant-isolation.test.ts` | Y |
| T-021 | F-36 | Negative test suite: cross-tenant, cross-entity, SoD, RLS | QA | IN_PROGRESS | T-020 | 13 | — | Cross-tenant and direct RLS tests pass (`tenant-isolation.test.ts`, smoke). Missing: cross-entity within a tenant, SoD | N |
| T-022 | F-37 | Property test suite: journal invariants, FX, reconciliation | Tech Lead | IN_PROGRESS | T-007, T-017 | 13 | — | Journal balance/one-sidedness and FX-conversion properties done. Reconciliation not started | N |
| T-023 | F-38 | i18n foundation (next-intl, EN/AR, RTL CSS) | Frontend | IN_PROGRESS | T-001 | 8 | — | See T-008 | N |
| T-024 | F-39 | Accounting glossary (EN/AR), translation key structure | Frontend | IN_PROGRESS | T-023 | 8 | — | Key structure in `lib/i18n.ts` (area.name keys). The Arabic wording (menu, statements, roles, period states) is a first draft awaiting professional review | N |
| T-025 | F-40 | UI framework (shadcn/ui), components, forms, tables, modals | Frontend | IN_PROGRESS | T-023 | 13 | — | Next.js + Tailwind pages for AR, AP, cash, inventory and phase 4/5. `packages/ui` is empty; no shadcn | N |
| T-026 | F-44 | Health endpoints, structured logs, Prometheus metrics, traces | Backend | IN_PROGRESS | T-002 | 8 | — | `/health`, `/health/ready`, `/health/startup` (tested); pino logs. `/metrics` is a static stub. OpenTelemetry is a dependency but wiring is unverified | N |

---

## 4. Sprint 2: Auth, Authorization, Audit, COA

| Task ID | Story | Title | Owner | Status | Deps | Est | Actual | Evidence | DoD |
|---------|-------|-------|-------|--------|------|-----|--------|----------|-----|
| T-027 | F-13 | User registration, email verification, password (Argon2id) | Backend | IN_PROGRESS | T-002 | 8 | — | Argon2id passwords; admins create users; lockout tested (`identity.test.ts`). No self-registration or email verification | N |
| T-028 | F-14 | JWT auth, refresh tokens (HttpOnly cookie), session mgmt | Backend | IN_PROGRESS | T-027 | 8 | — | JWT access tokens, refresh rotation and logout tested (`9f1e4d5`). The refresh token travels in the JSON body, not an HttpOnly cookie | N |
| T-029 | F-15 | MFA: TOTP + WebAuthn, recovery codes | Backend | IN_PROGRESS | T-028 | 13 | — | TOTP enrol/verify/login and recovery codes tested. WebAuthn returns 501 | N |
| T-030 | F-16 | Roles, permissions, scopes, SoD engine | Backend | IN_PROGRESS | T-010, T-011 | 13 | — | Per-role permission bundles for the 14 system roles (migration `20261207120000`), with preparer/approver/payer split across roles; tested in `role-permissions.test.ts`. Self-approval blocked for journals and AR/AP invoices, in the API and by DB triggers (migration `20261207130000`, `segregation.test.ts`). Remaining: scopes (entity/branch), configurable `sod_rule` enforcement | N |
| T-031 | F-17 | Platform operator separation, break-glass | Backend | IN_PROGRESS | T-030 | 5 | — | Platform operators hold only `platform.*`; the `requirePermission` bypass is removed, so they get 403 on tenant data (tested). Break-glass not implemented | N |
| T-032 | F-42 | Puppeteer PDF service, Arabic fonts, template engine | Frontend | NOT_STARTED | T-023 | 13 | — | — | N |
| T-033 | F-43 | S3/MinIO abstraction, attachment metadata, access control | Backend | NOT_STARTED | T-001 | 8 | — | Document tables exist (`20261206100800`). No storage code | N |

---

## 5. Sprint 3: Journal Engine & Posting Service

| Task ID | Story | Title | Owner | Status | Deps | Est | Actual | Evidence | DoD |
|---------|-------|-------|-------|--------|------|-----|--------|----------|-----|
| T-034 | F-24 | Journal draft/submit/approve/post/reverse lifecycle | Backend | IN_PROGRESS | T-011, T-013, T-017 | 13 | — | All routes exist. Create tested (`money.test.ts`); submit → approve → post tested (`tenant-isolation.test.ts`). Create and reverse returned 500 on every call until 2026-12-07 (missing `$24` placeholder, `attachment_ids` sent as JSON); both fixed. Reverse (full and partial) tested in `reversal.test.ts`: a reversal is a DRAFT journal through the normal approval flow; the original becomes REVERSED when posted reversals cover it in full (migration `20261207140000`). Reject (reviewer: SUBMITTED/APPROVED → REJECTED, reason required) and cancel (preparer: DRAFT/SUBMITTED/REJECTED → CANCELLED) routes; a DB trigger enforces the status lifecycle (migration `20261207150000`, `journal-status.test.ts`). Edit: `PUT /journals/:id` replaces a DRAFT/REJECTED manual journal, re-running the create checks; the last editor can't approve it (migration `20261207160000`, `journal-edit.test.ts`). Edit, submit, approve, reject, cancel and post all require `expectedVersion`; a stale copy gets 409 (`journal_header.version`, raised by a trigger on every change, migration `20261207170000`) JE numbering ignored non-JE journals badly (`REV-…` made the next number `JE-NaN`) and could race; fixed with a per-entity lock. Approvals inbox (2026-12-10): the journal list returns createdBy (+ email), submittedBy, submittedAt, lastEditedBy and version (`journal-list.test.ts`); web `/approvals` (approvers and posters) lists journals others submitted (approve, approve and post, send back with a reason, one or many), approved ones to post, and the user's own waiting on someone else | N |
| T-035 | F-25 | Journal invariants: balance, precision, period, account validation | Backend | IN_PROGRESS | T-034 | 13 | — | Create checks balance (exact, on amounts rounded to 4 dp, which are the amounts stored), open period, and active/unblocked accounts. Balance and precision covered by `money.test.ts`; period and account checks untested | N |
| T-036 | F-26 | Idempotency, concurrency, outbox event on post | Backend | IN_PROGRESS | T-034 | 8 | — | Idempotency key on create; outbox row on post (tested, tenant-scoped). Concurrency behaviour untested | N |
| T-037 | F-27 | Reversal (full/partial/adjustment), audit trail | Backend | IN_PROGRESS | T-034 | 8 | — | Reverse route accepts FULL/PARTIAL/ADJUSTMENT; changes are audited by the T-019 triggers. Reversal itself untested | N |
| T-038 | F-28 | Event-driven posting: rules, account resolution, FX conversion | Backend | IN_PROGRESS | T-034, T-015 | 21 | — | Posting-rule create/list only. Subledger postings (AR/AP invoices) don't resolve accounts through rules | N |
| T-039 | F-29 | Posting rule versioning, effective dates, conditions | Backend | IN_PROGRESS | T-038 | 13 | — | Journals store a `posting_rule_version`. No versioning logic | N |
| T-040 | F-30 | Subledger reconciliation interfaces (AR/AP/Inv/Assets/Payroll) | Backend | IN_PROGRESS | T-017, T-038 | 13 | — | `ar-ap-reconciliation` and `inventory-reconciliation` endpoints. Assets and payroll missing; untested | N |
| T-041 | F-31 | Trial Balance report with drill-down to journal lines | Backend | IN_PROGRESS | T-034 | 8 | — | `GET /entities/:entityId/reports/trial-balance`. Returned 500 on every call until 2026-12-07 (entity id passed twice); fixed, and it now counts reversed journals. Window is a fiscal period, the as-of date's period-to-date, or a period up to a date; opening and closing are net balances, period movements gross; functional currency only (`trial-balance.ts`, `trial-balance.test.ts`). Drill-down: `GET …/reports/trial-balance/accounts/:accountId/lines` lists an account's posted lines in the same window with opening, running balance and closing matching its trial balance row; paged. Web (2026-12-09): `/reports/trial-balance` (period, up-to date, zero balances, balanced check, drill-down to posted lines linking to the journal, CSV export, print) | N |
| T-042 | F-41 | RTL visual regression tests (Playwright + pixel diff) | Frontend | IN_PROGRESS | T-025 | 8 | — | 2026-12-11: `apps/web/playwright.config.ts`, `apps/web/e2e/rtl.e2e.ts` (`npm run test:e2e`): overview, chart of accounts (the draft Lebanese chart), journals, the icon menu flyout and the narrow-window drawer in Arabic, and the chart in English. Each checks the layout (menu on the right, code column rightmost) and compares a screenshot. Every API call is answered from `e2e/fixtures` (anonymised dev answers) under a fixed clock; a call without a fixture fails the test. Checked: stable over 3 repeats; a CSS rule that turns the main area back to left-to-right fails all 5 Arabic tests. Not done: baselines exist for Windows only (`-win32.png`); CI needs Linux baselines made in the Playwright Docker image, then an E2E job | N |

---

## 6. Sprint 4: Financial Statements, UI, Docs, Backup

| Task ID | Story | Title | Owner | Status | Deps | Est | Actual | Evidence | DoD |
|---------|-------|-------|-------|--------|------|-----|--------|----------|-----|
| T-043 | F-32 | Balance Sheet, P&L, Cash Flow, Equity (configurable layout) | Backend | IN_PROGRESS | T-041 | 13 | — | Balance sheet: Assets = Liabilities + Equity incl. unclosed earnings, contra balances kept, as of a date or period end, functional currency (`balance-sheet.ts`, `balance-sheet.test.ts`). Assets and liabilities grouped current / non-current / unclassified by account classification. P&L (`profit-and-loss.ts`, `profit-and-loss.test.ts`): IAS 1 by function (revenue, cost of sales, gross profit, other income, distribution, administrative, other and unclassified expenses, operating profit, finance income and costs, profit before tax, income tax, net profit) from each account's P&L classification; net profit tied to the balance sheet's unclosed earnings; a period, period- or year-to-date, or a custom range. Cash flow (`cash-flow.ts`, `cash-flow.test.ts`): indirect method from net profit, by each account's cash flow classification (CASH accounts, operating / investing / financing, income and expenses reclassified out of operating); reconciles opening to closing cash; same windows as the P&L. Changes in equity (`changes-in-equity.ts`, `changes-in-equity.test.ts`): each equity account and unclosed earnings from opening to closing (profit, OCI, comprehensive income, contributions and distributions with owners, transfers between components), tied to the balance sheet and P&L; a year-end close shows as a transfer. The P&L ends with OCI (grouped not reclassified / may be reclassified) and total comprehensive income. Comparison column on all four statements (`compareTo`: PREVIOUS_YEAR, PREVIOUS_PERIOD for a whole fiscal period, PREVIOUS_YEAR_END for the balance sheet): `comparativeAmount` on every account line, accounts in either window listed in both, and the full comparative statement (`statements.ts`, `statements.test.ts`). Variance: `variance` and `variancePercent` on every line, and `variance` for every total and subtotal keyed by path; each changes-in-equity component gets its `comparative` movements and a `variance` per movement; on the P&L, `varianceFavourable` on lines and `favourable` on totals (by the effect on profit). The P&L and cash flow leave closing journals out; the balance sheet and trial balance are post-closing. Configurable layouts (`statement-layout.ts`, `statement-layout-routes.ts`, `statement-layout.test.ts`, migration `20261207220000`): an entity's own balance sheet or P&L lines (headings, account lines by code range or account id on a debit or credit side, totals of other lines), validated on save (no loops, no account on two lines); versioned and immutable (saving a code again adds a version); run by code at the latest or a given version, with compareTo, accounts with a balance that no line picks up listed and `complete` false. Cash flow layouts (migration `20261207230000`): lines take the cash effect (credit - debit) of non-cash accounts' movements (indirect method), CASH_BALANCE lines the opening and closing cash, with a cash check. Changes in equity layouts: lines are columns grouping equity components (one may take the unclosed earnings), each with the statement's movements. Tenant templates (migration `20261207240000`): a layout with no entity, saved at `/statement-layout-templates`, picks accounts by code range only; every entity of the tenant runs it unless it has its own layout of the code; a code stays on one statement across template and entity layouts; layouts carry `scope` (ENTITY or TENANT). Effective dates (migration `20261207250000`): a version may carry `effectiveFrom` / `effectiveTo`; without `?version=` a report runs the latest version in force on its date (balance sheet date, or the window's last day), the entity's own when one is in force, else the template; the comparison uses the same version. Copy a template into an entity layout (`POST /entities/:entityId/statement-layouts/from-template`, migration `20261207260000`): its lines, statement, names, framework and dates (unless given) as the entity's next version of the code (the template's by default), recording `copiedFromTemplateId`. Web (2026-12-09, `components/ReportsScreen.tsx`, `lib/reports.ts`): `/reports/balance-sheet`, `/reports/profit-and-loss`, `/reports/cash-flow`, `/reports/changes-in-equity` with period / year-to-date / custom windows, comparison columns with variance (favourable / unfavourable on the P&L), balance and cash checks, CSV export and print; custom layouts at `/reports/custom` (2026-12-10, `lib/statement-layouts.ts`, `components/LayoutEditor.tsx`): list the entity's layouts and company templates, create one from an example per statement on the IFRS template's code ranges (checked to save and run complete on a chart from the template), edit lines (headings, account ranges with a side, totals by formula, cash balances, equity columns), save as a new version, run for a period or year to date with a comparison, flag accounts on no line and the cash check, save runs and reproduce them | N |
| T-044 | F-33 | Report versioning, parameters recorded, reproducibility | Backend | IN_PROGRESS | T-043 | 8 | — | Report definition/schedule/run routes in `modules/consolidation-reporting-integrations`. Saved statement runs (`statement-run.ts`, `statement-run.test.ts`, routes in `statement-layout-routes.ts`, migration `20261207270000`): `POST /entities/:entityId/reports/statement-layouts/:code/runs` saves a layout statement's run with its layout version, the options given and the dates they came to (report and comparison), and the output with a SHA-256 of its canonical JSON; runs are immutable, listed and read back as produced; `POST .../statement-runs/:runId/reproduce` reruns the same version on the same dates and reports whether the output matches, with the paths that differ. Fixed statements too (`standard-statements.ts`, `statement-run-routes.ts`, migration `20261207280000`): `POST /entities/:entityId/reports/:statement/runs` for balance-sheet, profit-and-loss, cash-flow and changes-in-equity, with no layout; the GET report routes and runs share one prepare/build, so a run reproduces exactly (a changed account classification shows as differences). Management report runs (`consolidation-reporting-integrations/management-report-run.ts`, migration `20261207290000`): a run records its definition as it was (`definition_snapshot`); a STATEMENT definition (layout `{statement}` or `{statementLayoutCode}`) runs in the worker as the requesting user (`fastify.pg.asTenant`) and links the statement run it saved (output, hash, layout version, dates); other report types fail saying they have no engine; `GET /reports/runs`, `GET /reports/runs/:runId` (with the report). Not yet: engines for DASHBOARD, KPI, CONSOLIDATED and CUSTOM reports; scheduled runs | N |
| T-045 | F-45 | pgBackRest config, PITR test, restore rehearsal script | DevOps | IN_PROGRESS | T-005 | 8 | — | `scripts/backup-restore-rehearsal.sh`: pg_dump/restore with table, sequence and audit-chain verification, run in CI on a seeded database. No pgBackRest or PITR yet | N |
| T-046 | F-08 | Subscription management, feature flags | Backend | IN_PROGRESS | T-010 | 5 | — | Entitlement/feature-flag tables in the platform migration. No management API beyond tenant configure | N |
| T-047 | F-12 | Period close/reopen workflow with approvals | Backend | IN_PROGRESS | T-013 | 8 | — | Close needs the checklist (T-013); reopening needs approvals per §7.3 (`reopen-requests.ts`, tested in `reopen-requests.test.ts`). Year-end close: `POST /entities/:entityId/fiscal-years/:fiscalYearId/close` posts a `YEAR_END_CLOSE` journal taking revenue and expenses to retained earnings; refuses while journals of the year are unposted or the year-end period is closed; closing again closes only what is left; closing journals can't be reversed (`year-end-close.ts`, `year-end-close.test.ts`) | N |
| T-048 | F-22 | COA templates (Lebanese, IFRS, Generic), import/export | Backend | IN_PROGRESS | T-017 | 8 | — | 2026-12-10 (`coa-transfer.ts`, `coa-templates.ts`, `coa-transfer-routes.ts`; `coa-transfer.test.ts`, `coa-import.test.ts`): templates IFRS (42 accounts, by function, classifications set) and GENERIC (22) at `GET /coa-templates[/:code]`; `POST /entities/:entityId/accounts/import` adds accounts from a template or CSV, all or none, parents first, from the start of the first fiscal year (or `activeFrom`); `dryRun` reports what would be added or every problem by line (codes repeated or taken, parents missing / of another type / looping, classifications not fitting, currencies not used); a template given to an empty chart is recorded as the entity's `coa_template`; `GET …/accounts/export` gives the chart as CSV that imports back. Web: `/accounts` offers the templates on an empty chart, Import (CSV with a checked preview) and Export CSV. 2026-12-11: a DRAFT Lebanese template (`LEBANON`, 131 accounts on the seven classes of the general chart, decree 4665/1983, Arabic and English names; NSSF, VAT 4426/4427, end-of-service indemnity, key money) is offered with a Draft badge, and the import panel is in Arabic. Not done: the reviewed Lebanese template: PD-006 stays open until a Lebanese CPA confirms or corrects the draft | N |

---

## 7. Technical Spikes (Parallel)

The code has already settled four of these five choices without a spike record. Each spike should either be closed by recording that choice in `03_ADR_STATUS.md` or be run on purpose.

| Task ID | Spike | ADR | Owner | Status | Est | Deadline | Evidence |
|---------|-------|-----|-------|--------|-----|----------|----------|
| TS-001 | Fastify vs Next.js API Routes | ADR-002 | Backend Lead | NOT_STARTED | 5d | Sprint 1 start | Code uses Fastify (`apps/api`) |
| TS-002 | Keycloak vs Auth0 vs Local IdP | ADR-004 | Security Lead | NOT_STARTED | 5d | Sprint 1 start | Code uses a local IdP (`modules/identity`) |
| TS-003 | Puppeteer vs @react-pdf/renderer | ADR-006 | Frontend Lead | NOT_STARTED | 5d | Sprint 3 start | No PDF code yet |
| TS-004 | pg-boss vs BullMQ vs River | ADR-005 | Backend Lead | NOT_STARTED | 3d | Sprint 1 start | Code uses pg-boss |
| TS-005 | Kysely vs Prisma vs Drizzle | ADR-001 | Tech Lead | NOT_STARTED | 3d | Sprint 1 start | Code uses raw `pg` SQL, no ORM |

---

## 8. Professional Reviews (External)

The repository can't show progress on these; the statuses are unchanged.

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
| **M0: Git + CI Baseline** | End of Sprint 0 | Repo init, CI green, domain primitives | IN_PROGRESS: tests pass locally; CI has never run (no remote) |
| **M1: Tenant/Entity + Auth** | End of Sprint 1 | CRUD, RLS, JWT, periods, currency, COA | IN_PROGRESS: RLS and auth done; most CRUD untested |
| **M2: Accounting Core + Audit** | End of Sprint 2 | Journal engine, posting service, audit log, RLS tests | IN_PROGRESS: audit log written and tested; posting rules not applied |
| **M3: Financial Statements** | End of Sprint 3 | TB, Balance Sheet, P&L, Cash Flow, Equity | IN_PROGRESS: TB and balance sheet only |
| **M4: MVP-0 Complete** | End of Sprint 4 | All 45 stories DoD, 12 gates green, backup rehearsal | NOT_STARTED |
| **M5: Phase 1 Closure** | Post-Sprint 4 | Closure record signed, Phase 2 authorized | NOT_STARTED |

---

## 11. Task Status Summary

Counts cover the 48 engineering tasks (T-001 to T-048).

| Status | Count |
|--------|-------|
| NOT_STARTED | 7 |
| IN_PROGRESS | 38 |
| IN_REVIEW | 0 |
| DONE | 3 |
| BLOCKED | 0 |
| **Total** | **48** |

---

## 12. Update Protocol

- **Daily**: Owner updates task status in standup
- **Per Sprint**: Sprint review updates milestone status
- **Per ADR Decision**: Update related task dependencies
- **Per Professional Review**: Update PR status and evidence
- **Per Product Decision**: Update PD status and unblock tasks
- **Status rule**: mark a task DONE only when automated tests cover it and they pass in CI. Code without tests stays IN_PROGRESS.

---

## 13. Gaps and Out-of-Plan Work (found 2026-12-07)

### Gaps to schedule

| # | Gap | Affects | Notes |
|---|-----|---------|-------|
| G-1 | ~~No audit events are ever written~~ | T-019, T-037, M2 | **Fixed 2026-12-07**: DB triggers + hash chain (migration `20261207110100`), auth events, audit API fixes (it was mounted at `/api/v1` instead of `/api/v1/audit`, and its paging was broken) |
| G-2 | ~~Route permissions missing from seed~~ | T-010, T-013, T-017, T-019 | **Fixed 2026-12-07**: migration `20261207110000`. A test now fails if any route requires an unseeded permission |
| G-3 | ~~`Money` uses JS number arithmetic~~ | T-006 | **Fixed 2026-12-07**: decimal `Money` in the domain; API money maths and NUMERIC writes go through it; balance checks are exact (the old 0.0001 tolerance accepted unbalanced journals, and invoice headers could disagree with their lines) |
| G-4 | ~~CI: no committed lockfile~~ | T-002 | **Fixed 2026-12-07**: root lockfile committed, `npm ci` everywhere |
| G-5 | ~~CI: `test:boundaries` missing~~ | T-002, T-009 | **Fixed 2026-12-07**: `scripts/check-boundaries.mjs` |
| G-6 | ~~CI: backup rehearsal script missing~~ | T-002, T-045 | **Fixed 2026-12-07**: self-contained rehearsal job |
| G-7 | ~~CI: test aliases re-ran the full suite~~ | T-002 | **Fixed 2026-12-07**: `test:unit` / `test:integration`. Also fixed: fresh checkouts couldn't typecheck or build (unbuilt packages), coverage upload needed an uninstalled provider, high/critical `npm audit` findings (vitest 1.6), install failed under npm's default peer handling, worker image crashed at startup, no API image |
| G-12 | Docker builds can't download packages on networks that intercept TLS (seen on the dev machine) | T-002 | Dockerfiles keep TLS verification on. To build locally there, trust the proxy's CA in the build (e.g. a build secret) rather than disabling verification |
| G-8 | ~~No self-approval check on journals~~ | T-030 | **Fixed 2026-12-07**: journal approver ≠ creator/submitter; invoice approver ≠ creator. Configurable `sod_rule` rules still not enforced |
| G-9 | ~~Consolidation routes have no `:entityId`, so they get no entity-ownership check~~ | T-021 | **Fixed 2026-12-07**: each route checks what it names is the tenant's: the group (404), the run (404), intercompany entities must be different active members of the group (400; foreign keys don't apply RLS, so another tenant's entity could be referenced before), and an elimination's intercompany transaction must be in the run's group (400). Malformed ids answer 400 |
| G-10 | ~~Every system role is granted every permission~~ | T-030 | **Fixed 2026-12-07**: per-role bundles (migration `20261207120000`); platform operator bypass removed |
| G-11 | Audit appends are serialized per tenant until commit (advisory lock for the hash chain) | T-019 | Fine at current volumes; revisit if write throughput per tenant becomes a bottleneck |
| G-13 | ~~Balance sheet `balanced` flag uses the wrong identity (adds liabilities to assets, ignores current-year profit, drops contra-balances)~~ | T-043 | **Fixed 2026-12-07**: also honours the as-of date/period, reports in the entity's currency, and counts REVERSED journals (reports used to count only `status = 'POSTED'`, dropping a reversed original but keeping its reversal) |
| G-14 | Amounts travel as JSON numbers, which hold ~15-16 significant digits | T-006, API contracts | Fine below ~10^11 at 4 dp. To carry larger LBP amounts exactly, accept and return decimal strings (needs a web-app change) |
| G-15 | ~~Partial journal reversals take amounts from the request with no balance check, and don't swap debit/credit~~ | T-034 | **Fixed 2026-12-07**: `modules/accounting/reversal.ts`. Each line must belong to the journal, appear once, stay on its side and not exceed it; the reversal must balance exactly; transaction amounts and tax scale with the share reversed. Checked before anything is written |
| G-16 | ~~Reversal marked the original `REVERSED` when the DRAFT reversal was created, so a journal could be reversed only once~~ | T-034 | **Fixed 2026-12-07**: the original stays POSTED until posted reversals cover every line (checked when a reversal posts, in the same transaction). Several partial reversals allowed; amounts in reversals still in progress are reserved, cancelled/rejected ones release theirs. `reverses_journal_id` links a reversal to its original. The reverse response now returns `reversesJournalId` (it used to return the original's id as `reversalJournalId`). Reject/cancel routes added the same day |
| G-17 | ~~No route to edit a DRAFT or REJECTED journal~~ | T-034 | **Fixed 2026-12-07**: `PUT /journals/:id` (full replacement, `accounting.journal.update`), same checks as create, manual journals only. New SoD rule: the last editor can't approve (API + trigger) |
| ~~G-18~~ | ~~Trial balance opening/period columns compare each journal's date with its own period, so opening is always 0 and a `periodId` filter shows that period only~~ | T-041 | Fixed 2026-12-07: opening is everything posted before the window start |
| ~~G-19~~ | ~~Accounts have no current/non-current classification, so the balance sheet lists each section flat~~ | T-043, T-017 | Fixed 2026-12-07: `account.balance_sheet_classification`; the balance sheet groups by it |
| ~~G-20~~ | ~~Expense accounts have no function / nature classification (cost of sales, distribution, admin), so the P&L shows revenue and expenses flat: no gross profit or operating profit lines (IAS 1.99)~~ | T-043, T-017 | Fixed 2026-12-07: `account.pl_classification`; the P&L lays out by function |
| ~~G-21~~ | ~~No other comprehensive income and no year-end close: equity movements can't be split into transactions with owners and OCI (IAS 1.106)~~ | T-043, T-034 | Fixed 2026-12-07: year-end close (closing journals are transfers), and `account.oci_classification` on equity reserves; OCI shows in the P&L and the equity statement |
| ~~G-22~~ | ~~Background jobs never ran: routes queue with pg-boss `publish` (which only reaches queues subscribed to the event; none are) instead of `send`, and every `boss.work` handler reads `job.data` though pg-boss 10+ passes an array of jobs~~ | T-044, T-005 | Fixed 2026-12-07: every producer uses `send`; every worker goes through `eachJob`, which takes the batch; `teamSize` (gone in v12) is now `localConcurrency`, and the ignored v12 constructor options (pollInterval, retention) were removed. The FX, payroll and period-close schedules now reach their handlers, which still only log; depreciation runs for real (G-23) |
| ~~G-23~~ | ~~Depreciation ran only by hand and was wrong: book value was created as cost - residual, so the residual was taken off twice; each month charged (book value - residual) / life, which never reaches the residual; the whole total was posted to the first asset's category accounts; assets were written down even when no journal was posted; a period could be depreciated any number of times; and declining-balance / units-of-production categories were depreciated as straight-line~~ | — | Fixed 2026-12-07: `depreciation.ts` shared by `POST .../depreciation-runs` and a nightly `depreciation_run` job (each ended, open period without a run, oldest first, as the system actor). Straight-line to date: (cost - residual) x months in service / life, rounded to the currency, less what is charged, so missed months catch up. One run per period (unique index), runs only in OPEN / SOFT_CLOSE periods, one journal per run with a line pair per account pair, assets without accounts or on other methods are skipped and listed. Declining balance added 2026-12-07: `asset_category.declining_balance_factor` (default 2), factor / life of the carrying amount a month, switching to straight-line when that is more so the asset ends on its residual. Units of production added 2026-12-07: `fixed_asset.total_units` and per-period `asset_usage` (PUT/GET `.../assets/:assetId/usage`, `assets.usage.record`); a run charges (cost - residual) x units to date / total units, less what is charged; a period's usage is locked once the period is depreciated |
| ~~G-24~~ | ~~Invalid request bodies return 500 instead of 400 in 31 routes: they call `Schema.parse(request.body)` and the global error handler does not map `ZodError` (ar-ap-cash 7, assets-tax-payroll-projects 9, consolidation-reporting-integrations 10, sales-procurement-inventory 5)~~ | T-005 | Fixed 2026-12-07: the routes use `parseRequest` (utils/request-validation.ts), which answers 400 `{error, issues: [{path, message}]}`. Root cause found on the way: the app's error handler was set after the routes were registered, so it never ran for any route (Fastify's default handler answered instead, sending internal messages on 500 and skipping the SOD01 → 403 and JST01 → 409 mappings); it is now set first |
| ~~G-25~~ | ~~Only the journal post route and year-end close wrote the `journal_posted` outbox event; subledger journals (AR, AP, inventory, assets, depreciation, payroll) wrote none, and the queue's `journal_posted` worker was never sent a job~~ | T-005 | Fixed 2026-12-07: a trigger on `journal_header` writes it whenever a journal becomes POSTED, by any path (migration `20261207330000`); the route inserts and the unused worker are gone. Payload adds `source`. Nothing publishes the outbox yet (no dispatcher) |
| ~~G-26~~ | ~~The weekday `period_close_reminder` job only logged: no one was told that an ended period was still open, and there was nowhere to tell them~~ | T-044 | Fixed 2026-12-08: in-app notifications (`notification` table, migration `20261208100000`; `GET /notifications`, `POST /notifications/:id/read`, `POST /notifications/read-all`, the caller's own only). Each weekday at 09:00 every ended OPEN / SOFT_CLOSE period gets one reminder per user holding `organization.period.close` or `accounting.period.close` tenant-wide: when it ended and how many of its journals are draft / awaiting approval / approved but not posted. Later runs update it; a read reminder comes back unread after a week; closing the period removes it. Email delivery is not built (no mail provider chosen) |

### Built beyond the Phase 1 plan (commit `debab4e`)

These modules exist in code but have no Phase 1 tasks. They are covered only by the smoke suite (create/list) and the RLS policies:

- **AR/AP/cash**: customers, suppliers, cash accounts, invoices, receipts, payments, reconciliation
- **Sales/procurement/inventory**: items, warehouses, movements, sales and purchase orders, reconciliation
- **Assets/tax/payroll/projects**: asset categories, assets, depreciation, tax transactions, payroll, projects, budgets
- **Consolidation/reporting/integrations**: groups, members, runs, intercompany, eliminations, report definitions and schedules, webhooks, imports and exports
- **Web pages**: AR, AP, cash, inventory and phase 4/5 screens

Decide whether to bring them into the plan (stories, DoD, tests) or freeze them until MVP-0 closes.
