# 4. Impact Erp — Phase 0 Discovery and Implementation Gates

## 4.1 Phase 0 objective

Phase 0 is a controlled discovery, specification and technical validation phase. It does not authorize production implementation. Its outcome is an approved, testable baseline for Phase 1.

## 4.2 Workstreams

### W0 — Repository and environment discovery
- Confirm Windows/development environment, Node, package manager, PostgreSQL and Git.
- Inspect existing repositories and determine whether Impact Erp starts in a new repository.
- Confirm no code, database or configuration is shared with Telospedia or the separate Lebanese Payroll project unless explicitly approved.
- Record versions and current support status.
- Establish branch strategy, coding conventions and CI checks.

### W1 — Business discovery
- Identify initial target industries and company sizes.
- Map single-entity, multi-branch and multi-company operating models.
- Define SaaS plans, on-prem license model, support boundaries and upgrade entitlement.
- Prioritize MVP workflows and distinguish must-have from later scope.
- Define first pilot organization and representative business scenarios.

### W2 — Accounting and international framework
- Determine target entity types and public-accountability considerations.
- Define framework selection and edition management.
- Map core accounting policies and financial statement layouts.
- Specify COA templates and migration/opening balance process.
- Review multi-currency requirements, rate sources and historic data.
- Obtain professional review for framework and Lebanon accounting/tax assumptions.

### W3 — Lebanon localization
- Create a legal/tax requirements register with source, effective date, owner and reviewer.
- Verify VAT, income tax, withholding, payroll tax, NSSF, invoice rules, record retention and filing requirements.
- Verify local currency/exchange-rate treatment and applicable reporting expectations.
- Identify any required government integrations, formats, portals or certificates.
- Record unresolved issues as blockers; do not encode assumptions as rules.

### W4 — UX, language and accessibility
- Define navigation, module workspace and role-based dashboards.
- Create English/Arabic glossary for accounting and tax terms.
- Define RTL/LTR behavior and mixed-direction field rules.
- Prototype master data, transaction entry, approval, posting, reporting and print preview.
- Test PDF and spreadsheet output in both languages.

### W5 — Architecture and security
- Approve modular monolith and domain boundaries.
- Decide tenant isolation, RLS and dedicated deployment options.
- Define identity, MFA, authorization and privileged support access.
- Define audit evidence, secrets, encryption, backup and restore.
- Define API, job queue, outbox and file storage.
- Threat-model tenant boundary, payroll data and financial posting.

### W6 — Operations and commercial readiness
- Define cloud/on-prem installation and upgrade lifecycle.
- Establish monitoring, logging, backup and support diagnostics.
- Define subscription/entitlement behavior and offline on-prem operation.
- Estimate hosting and customer deployment profiles.
- Define data import, migration, backup restore and disaster recovery testing.

## 4.3 Required Phase 0 deliverables

1. Approved Product Requirements Document.
2. Prioritized MVP backlog and release scope.
3. Domain model and module responsibility map.
4. Architecture diagram and approved ADRs.
5. Tenant/entity/branch security model.
6. Initial logical data model and ERD.
7. Accounting engine specification and journal invariants.
8. COA template strategy and migration design.
9. Currency and exchange-rate policy specification.
10. IFRS/IFRS for SMEs framework configuration strategy.
11. Lebanon legal/tax requirements register with authoritative sources and professional review status.
12. UX wireframes and English/Arabic terminology glossary.
13. API contract strategy and integration inventory.
14. Threat model and security requirements.
15. Deployment profiles for SaaS, dedicated cloud and on-premises.
16. Backup/restore and upgrade strategy.
17. Test strategy, acceptance criteria and traceability matrix.
18. MVP backlog with dependencies, estimates and risks.
19. Phase 1 implementation plan.
20. Signed Phase 0 closure record.

## 4.4 Proposed MVP sequencing

MVP-0: company/tenant setup, users, permissions, currencies, fiscal periods, COA, journal engine, trial balance and basic financial statements.

MVP-1: AR, AP, cash/bank, receipts, payments and reconciliation.

MVP-2: sales, purchasing, inventory and accounting integration.

MVP-3: fixed assets, tax/localization, payroll accounting, projects and budgeting.

MVP-4: consolidation, advanced reporting, integrations and commercial ecosystem.

This sequencing is a proposal. Phase 0 must validate it against pilot-customer workflows and statutory dependencies.

## 4.5 Quality strategy

Required automated gates:
1. format/lint;
2. typecheck;
3. unit tests;
4. domain and architecture boundary tests;
5. database migration tests;
6. integration tests against PostgreSQL;
7. tenant isolation/RLS tests;
8. accounting invariant/property tests;
9. API contract tests;
10. build;
11. security/dependency checks;
12. backup and restore rehearsal for release candidates.

Test data must be synthetic or approved and anonymized. Never put production customer data or credentials in test fixtures.

## 4.6 High-risk items and mitigations

| Risk | Mitigation |
|---|---|
| Incorrect Lebanese tax assumptions | Authoritative legal register and local professional sign-off |
| Incorrect IFRS interpretation | Framework scope, policy configuration and expert review |
| Tenant data leakage | Server-side scope checks, RLS, negative tests and privileged-role review |
| Financial rounding errors | Decimal model, explicit rounding policy and property tests |
| Duplicate postings | Idempotency keys, unique constraints and transactional posting |
| FX complexity in Lebanon | Effective-dated rate sources, preserved historical rates and expert-approved policy |
| SaaS/on-prem divergence | Same code/migrations; deployment adapters only |
| Scope expansion | MVP prioritization and change control |
| Upgrade failures | Versioned migrations, backup and restore rehearsals |
| Arabic/PDF defects | RTL design system and bilingual document regression tests |

## 4.7 Phase 0 exit gates

Phase 0 is complete only when all are true:

- Product scope and MVP are approved.
- Accounting and entity model are approved.
- Framework profile strategy is approved.
- Tenant isolation and security model are reviewed.
- Core accounting invariants are testable and approved.
- Lebanon requirements register identifies verified, unverified and out-of-scope rules.
- English/Arabic UX direction is approved.
- Cloud and on-prem deployment models are documented.
- Data model and migration approach are reviewed.
- Test and release gates are defined.
- Phase 1 backlog is ready and dependencies are understood.
- Open decisions have owners and due dates.
- Explicit authorization is granted to begin Phase 1.

## 4.8 Decisions still requiring owner confirmation

These are not silently assumed:
- Product/company legal name and brand registration.
- Initial pilot industry and customer profile.
- Exact accounting framework(s) supported at first release.
- Whether IFRS for SMEs is included in MVP or the first subsequent release.
- Functional currency and multiple-currency behavior for each pilot legal entity.
- Lebanese chart of accounts template and local reporting requirements.
- Tax and payroll rule owners/reviewers.
- On-prem supported operating systems and minimum hardware.
- SaaS tenancy tier and data residency commitments.
- Subscription licensing and offline entitlement policy.
- User counts, concurrency and performance targets.
- First external integrations and migration sources.
