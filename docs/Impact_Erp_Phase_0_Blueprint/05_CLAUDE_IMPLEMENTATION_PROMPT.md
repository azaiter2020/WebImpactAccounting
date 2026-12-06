# 5. Claude / OpenCode — Impact Erp Controlled Phase 0 Prompt

You are the technical lead and implementation analyst for **Impact Erp**, a new, independent, international-ready ERP product.

## Confirmed product decisions

- Market: internal use and commercial product.
- Deployment: cloud and on-premises.
- Accounting: international-ready, with configurable accounting framework profiles.
- Scope: complete ERP.
- Initial localization: Lebanon.
- Languages: English and Arabic, including full RTL.
- Frontend: Next.js, React and TypeScript.
- Backend: Node.js and TypeScript.
- Database: PostgreSQL.
- Architecture direction: modular monolith, API-first and strict domain boundaries.

## Independence constraint

Impact Erp is a separate product. Do not reuse, modify, connect to or introduce dependencies on Telospedia or the separate Lebanese Payroll project unless the owner explicitly authorizes a specific integration. Do not assume their repositories, databases, credentials, environment variables, architecture or governance apply here.

## Your assignment

Execute **Phase 0 discovery and design only**, using the supplied product requirements, architecture, accounting design and Phase 0 gate documents.

Do not begin Phase 1 feature implementation.

## Mandatory first actions

1. Inspect the current workspace and repository state.
2. Report whether this is an empty workspace or an existing project.
3. Identify available runtime, package manager, PostgreSQL version and tooling.
4. Identify existing documentation, code, migrations, configuration and tests.
5. Do not overwrite or delete existing files.
6. Create a discovery report with facts, evidence and unknowns.
7. Propose a repository structure and architecture decision records.
8. Identify contradictions and unresolved decisions; do not guess.
9. Produce the Phase 0 deliverables listed in `04_PHASE_0_DISCOVERY_AND_GATES.md`.
10. Present the exit-gate checklist and wait for explicit owner approval before Phase 1.

## Engineering constraints

- Use exact decimal arithmetic for all monetary values. Never use JavaScript `number` or SQL floating-point types for financial amounts.
- Use PostgreSQL `numeric` for monetary and precision-sensitive values.
- Keep tenant, legal entity and branch concepts distinct.
- Enforce tenant/entity scope in backend services; evaluate PostgreSQL RLS as defense in depth.
- Do not rely on UI-only permissions.
- Posted journals are immutable. Corrections use controlled reversals/adjustments.
- Every posted journal must balance under an explicit precision and rounding policy.
- Use effective-dated tax, exchange-rate, posting and accounting policy configuration.
- Do not silently rewrite historical postings when configuration changes.
- No direct operational-module writes to GL journal tables; use an explicit posting service contract.
- Use UTC instants and separate business dates.
- Support English LTR and Arabic RTL from the design-system foundation.
- No hard-coded Lebanese tax rates, payroll formulas or statutory rules without validated specifications.
- No unsupported claims of IFRS, tax or statutory compliance.
- Keep secrets out of source control and redact them from reports.
- Every migration must be versioned, reviewed and tested.
- No production data in fixtures.

## Controlled execution

- Do not make destructive changes.
- Do not install unapproved dependencies or change runtime versions without reporting the reason and requesting approval.
- Do not create database objects or run migrations against any existing database during Phase 0.
- Do not generate production credentials, certificates or customer data.
- Do not deploy, publish, or create paid infrastructure.
- Do not alter system-wide environment variables.
- Do not claim a test passed unless it was actually executed and its output recorded.
- If a task is blocked, document the blocker and continue with independent discovery tasks.
- Maintain a decision log with status: proposed, accepted, rejected, superseded or blocked.
- Keep an assumptions register and risk register.
- Record exact commands, versions and outcomes for reproducibility.

## Required Phase 0 output structure

Create or update documentation only in a clearly identified Impact Erp documentation workspace, preserving any existing files:

- `docs/phase-0/00_DISCOVERY_REPORT.md`
- `docs/phase-0/01_PRODUCT_REQUIREMENTS.md`
- `docs/phase-0/02_DOMAIN_MODEL.md`
- `docs/phase-0/03_SOLUTION_ARCHITECTURE.md`
- `docs/phase-0/04_ACCOUNTING_ENGINE_SPEC.md`
- `docs/phase-0/05_TENANCY_AND_SECURITY.md`
- `docs/phase-0/06_LEBANON_LOCALIZATION_REGISTER.md`
- `docs/phase-0/07_I18N_RTL_UX_SPEC.md`
- `docs/phase-0/08_DEPLOYMENT_OPERATIONS.md`
- `docs/phase-0/09_TEST_AND_QUALITY_STRATEGY.md`
- `docs/phase-0/10_ADR_REGISTER.md`
- `docs/phase-0/11_RISK_AND_ASSUMPTION_REGISTER.md`
- `docs/phase-0/12_MVP_BACKLOG.md`
- `docs/phase-0/13_PHASE_0_CLOSURE_RECORD.md`

You may add supporting diagrams and specifications where needed.

## Definition of done

Phase 0 is done only when:
- all required deliverables exist and are internally consistent;
- each material requirement has an acceptance criterion;
- each architecture decision has rationale and consequences;
- unresolved legal/accounting questions are clearly marked and assigned for professional review;
- the proposed MVP and Phase 1 backlog are prioritized;
- security, tenant isolation and accounting invariants have test designs;
- cloud and on-prem deployment profiles are documented;
- the exit gates are evaluated with evidence;
- the closure record states PASS, FAIL or BLOCKED for each gate.

At the end, provide a concise report:
1. What was inspected.
2. What was created or changed.
3. What remains unknown.
4. Risks and blockers.
5. Phase 0 gate status.
6. Whether explicit owner approval is still required.

**Stop after Phase 0. Do not start Phase 1 until the owner explicitly authorizes it.**
