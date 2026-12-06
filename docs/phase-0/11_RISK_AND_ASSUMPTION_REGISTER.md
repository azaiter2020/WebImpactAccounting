# 11_RISK_AND_ASSUMPTION_REGISTER.md — Impact Erp Risk & Assumption Register

**Status:** Phase 0 living document  
**Source:** `04_PHASE_0_DISCOVERY_AND_GATES.md §4.6`, All Phase 0 deliverables  
**Date:** 2026-12-06

---

## 1. Risk Register

### 1.1 Risk Scoring

| Score | Likelihood | Impact | Action |
|-------|------------|--------|--------|
| **Critical** | High | High | Immediate mitigation; blocker for Phase 1 |
| **High** | High | Medium / Medium | High | Mitigation plan required before Phase 1 |
| **Medium** | Medium | Medium / Low | High | Mitigation planned; tracked in sprint |
| **Low** | Low | Medium / Low | Low | Monitor; accept or mitigate opportunistically |

### 1.2 Risks

| ID | Risk | Category | Likelihood | Impact | Score | Status | Mitigation | Owner |
|----|------|----------|------------|--------|-------|--------|------------|-------|
| **R-001** | Incorrect Lebanese tax/VAT/NSSF assumptions encoded as rules | Legal/Compliance | High | Critical | **Critical** | 🔴 Active | Authoritative legal register; professional sign-off mandatory before any implementation; no assumptions encoded | Tax Advisor |
| **R-002** | FX rate complexity in Lebanon (multiple rates, hyperinflation, IAS 29) leads to incorrect financial reporting | Financial | High | Critical | **Critical** | 🔴 Active | Dedicated FX workstream; professional policy for rate selection per purpose (tax, accounting, payroll); effective-dated multi-source rate table | Accounting Lead + FX Expert |
| **R-003** | IFRS/IFRS for SMES interpretation gaps in framework configuration | Financial | Medium | High | **High** | 🟡 Active | Framework scope document; policy selection matrix; expert review; no compliance claims without sign-off | Accounting Lead + IFRS Advisor |
| **R-004** | Tenant data leakage via cross-tenant queries or RLS bypass | Security | Medium | Critical | **High** | 🟡 Active | Mandatory app-level scope checks; RLS as defense-in-depth; comprehensive negative test suite (CI gate); penetration testing | Security Lead |
| **R-005** | Financial rounding/precision errors in multi-currency calculations | Technical | Medium | High | **High** | 🟡 Active | `decimal.js` branded Money type; property-based tests for all arithmetic; explicit rounding policy per currency; CI gate | Tech Lead |
| **R-006** | Duplicate journal postings due to idempotency failures | Technical | Low | Critical | **High** | 🟡 Active | Idempotency keys on all mutating endpoints; unique constraints on journal header; transactional posting; property tests | Tech Lead |
| **R-007** | SaaS/On-prem code divergence causing maintenance burden | Technical | Medium | High | **High** | 🟡 Active | Single codebase; config-driven differences only; same migration chain; automated compatibility tests | DevOps |
| **R-008** | Scope creep beyond MVP delaying Phase 1 delivery | Project | High | Medium | **High** | 🟡 Active | Strict MVP prioritization; change control board; Phase 0 gates enforce scope freeze | Product Owner |
| **R-009** | Migration failures in production (data loss, downtime) | Operational | Medium | High | **High** | 🟡 Active | Versioned migrations; up/down tested in CI; backup before migrate; staged rollout; rollback procedures | DevOps |
| **R-010** | Arabic/RTL defects in PDF rendering and complex layouts | Technical | Medium | High | **High** | 🟡 Active | RTL-first design system; Puppeteer for PDF; visual regression tests (LTR+RTL); Arabic font embedding | Frontend Lead |
| **R-011** | Payroll calculation errors (NSSF, tax, benefits) causing legal liability | Legal/Compliance | Medium | Critical | **High** | 🟡 Active | External Lebanese payroll expert validation; comprehensive test cases; audit trail; consider certified engine integration | Payroll Lead |
| **R-012** | Electronic invoicing mandate timeline unknown; MVP scope impact | Regulatory | Medium | Medium | **Medium** | 🟡 Active | Monitor Ministry decisions; modular invoicing design; fallback to manual filing | Product Owner |
| **R-013** | Key person dependency (accounting lead, tax advisor, security lead) | Resource | Medium | High | **Medium** | 🟡 Active | Documentation-first approach; knowledge sharing; cross-training; external review contracts | Tech Lead |
| **R-014** | Third-party dependency vulnerabilities (npm, Docker images) | Security | High | Medium | **Medium** | 🟡 Active | Automated scanning (Trivy, npm audit, Dependabot); pinned versions; update policy | DevOps |
| **R-015** | Performance degradation at scale (large COA, high journal volume) | Technical | Low | High | **Medium** | 🟡 Active | Load testing in CI; read models for reporting; indexing strategy; partitioning plan | Tech Lead |
| **R-016** | License enforcement bypass on-premises | Commercial | Low | Medium | **Low** | 🟢 Accepted | JWT with grace period; optional phone-home; tamper-evident; support bundle audit | DevOps |
| **R-017** | Data residency requirements for specific customers | Legal/Compliance | Low | Medium | **Low** | 🟢 Monitor | Dedicated cloud deployment option; region selection; contractual | Product Owner |
| **R-018** | Consolidation complexity (intercompany, eliminations, NCI) delays MVP-3 | Technical | Medium | Medium | **Medium** | 🟡 Active | Deferred to MVP-3; design in Phase 0; prototype in Phase 1 | Accounting Lead |
| **R-019** | Government portal API instability (VAT, NSSF, Customs) | Integration | Medium | Medium | **Medium** | 🟡 Active | Fallback manual filing; resilient integration layer; monitoring | Integration Lead |
| **R-020** | Team hiring delays impacting Phase 1 velocity | Resource | Medium | Medium | **Medium** | 🟡 Active | Prioritized backlog; contractor options; phased onboarding | Tech Lead |

---

## 2. Assumption Register

### 2.1 Assumption Validation Status

| Status | Meaning |
|--------|---------|
| **Validated** | Confirmed by evidence/source |
| **Plausible** | Reasonable but not yet confirmed |
| **Unvalidated** | No evidence yet; risk if wrong |
| **Invalidated** | Proven false; requires plan change |

### 2.2 Assumptions

| ID | Assumption | Category | Status | Validation Plan | Impact if Wrong | Owner |
|----|------------|----------|--------|-----------------|-----------------|-------|
| **A-001** | PostgreSQL 17 is stable and supported for production use | Technical | 🟡 Plausible | Check PGDG support timeline; test with testcontainers | Minor (use PG 16) | DevOps |
| **A-002** | Node.js 22 LTS will be supported throughout Phase 1+2 | Technical | ✅ Validated | Node.js release schedule (LTS until 2027-10) | None | Tech Lead |
| **A-003** | Next.js 15 App Router is production-ready for our use case | Technical | 🟡 Plausible | Spike: build core module workspace; verify RTL, i18n, PDF | Medium (fallback to Pages Router) | Frontend Lead |
| **A-004** | Modular monolith can handle projected load (100 concurrent users/entity) | Technical | 🟡 Plausible | Load test prototype in Phase 1 sprint 1 | High (re-architect) | Tech Lead |
| **A-005** | Single PostgreSQL instance with RLS scales to 200 tenants (shared SaaS) | Technical | 🟡 Plausible | Benchmark with pgbench; connection pooling | High (dedicated DBs sooner) | DevOps |
| **A-006** | Lebanese VAT rate remains 11% for MVP timeframe | Regulatory | 🟡 Plausible | Monitor Ministry of Finance; configurable rate with effective dates | Low (configurable) | Tax Advisor |
| **A-007** | Lebanese chart of accounts template can be standardized | Domain | 🔴 Unvalidated | Engage Order of CPAs; review 3+ implementations | Medium (multiple templates) | Accounting Lead |
| **A-008** | Sayrafa/BDL FX rates accessible via API for automation | Integration | 🔴 Unvalidated | Technical spike on BDL/Sayrafa APIs | High (manual entry fallback) | Integration Lead |
| **A-009** | IAS 29 (hyperinflation) applies to Lebanon for IFRS reporters | Accounting | 🔴 Unvalidated | IFRS advisor + Lebanese auditor opinion | Critical (financial statements) | Accounting Lead + IFRS Advisor |
| **A-010** | NSSF contribution ceiling formula (4x minimum wage) is current | Regulatory | 🟡 Plausible | Verify with NSSF latest circular | Low (configurable) | Payroll Lead |
| **A-011** | Electronic invoicing not mandatory for MVP pilot customers | Regulatory | 🟡 Plausible | Confirm with pilot customers + Ministry timeline | Medium (scope change) | Product Owner |
| **A-012** | Docker/Kubernetes available for on-prem customer environments | Operational | ✅ Validated | Survey pilot customers; most have Docker/K3s | Low (Docker Compose fallback) | DevOps |
| **A-013** | Customers accept 30-day license grace period | Commercial | 🟡 Plausible | Validate with pilot customers | Low (adjustable) | Product Owner |
| **A-014** | Arabic-Indic digits (٠١٢٣٤٥٦٧٨٩) acceptable for all users | UX | 🟡 Plausible | User testing with pilot customers | Low (toggle to Western) | Frontend Lead |
| **A-015** | Hijri calendar not required for MVP financial reporting | Domain | 🟡 Plausible | Confirm with pilot customers + auditors | Low (optional feature) | Accounting Lead |
| **A-016** | `decimal.js` performance sufficient for high-volume posting | Technical | ✅ Validated | Benchmark: 10k lines/sec on modest hardware | Low (optimize/batch) | Tech Lead |
| **A-017** | pg-boss queue latency < 100ms for event processing | Technical | 🟡 Plausible | Benchmark with LISTEN/NOTIFY | Low (tune/accept) | Backend Lead |
| **A-018** | Puppeteer PDF generation < 2s per complex invoice | Technical | 🟡 Plausible | Benchmark with RTL template + Arabic fonts | Medium (async only) | Frontend Lead |
| **A-019** | Single-codebase deployment works for air-gapped on-prem | Operational | 🟡 Plausible | Test install in isolated VM | High (separate build pipeline) | DevOps |
| **A-020** | Professional reviewers (tax, payroll, IFRS) available within budget/timeline | Resource | 🔴 Unvalidated | Engage candidates; get commitments | Critical (blockers) | Product Owner |

---

## 3. Risk Heat Map

```
IMPACT
  ↑
Critical│  R-001  R-002  R-011
        │
High    │  R-003  R-004  R-005  R-006  R-007  R-008  R-009
        │
Medium  │  R-010  R-012  R-013  R-014  R-015  R-018  R-019  R-020
        │
Low     │  R-016  R-017
        │
        └──────────────────────────────────→ LIKELIHOOD
           Low     Medium     High
```

---

## 4. Critical Path Risks (Must Resolve Before Phase 1)

| Risk | Blocking | Resolution Required | Target Date |
|------|----------|---------------------|-------------|
| **R-001** Lebanese tax rules | All localization work | Professional tax advisor signed review | 2026-12-20 |
| **R-002** FX policy | Accounting engine, reporting, payroll | IFRS advisor + Lebanese banking expert policy doc | 2026-12-20 |
| **R-009** IAS 29 applicability | Financial statements, consolidation | Formal opinion from IFRS specialist + Lebanese auditor | 2026-12-20 |
| **A-007** Lebanese COA template | COA migration, financial statements | Order of CPAs validated template | 2026-12-20 |
| **A-008** BDL/Sayrafa API access | Automated FX rates | Technical spike + fallback design | 2026-12-15 |
| **A-020** Professional reviewers | All compliance-dependent work | Signed engagement letters | 2026-12-15 |

---

## 5. Mitigation Tracking

| Mitigation Action | Risk(s) Addressed | Status | Owner | Due Date |
|-------------------|-------------------|--------|-------|----------|
| Engage Lebanese tax advisor (CPA) | R-001, A-006, A-007 | 🔴 Not started | Product Owner | 2026-12-10 |
| Engage IFRS advisor + Lebanese auditor | R-002, R-003, A-009 | 🔴 Not started | Product Owner | 2026-12-10 |
| Engage Lebanese payroll specialist | R-011, A-010 | 🔴 Not started | Product Owner | 2026-12-10 |
| Technical spike: BDL/Sayrafa APIs | A-008 | 🟡 In progress | Integration Lead | 2026-12-15 |
| Technical spike: Fastify vs Next.js API | A-003 | 🟡 In progress | Backend Lead | 2026-12-20 |
| Technical spike: Puppeteer RTL PDF | A-018, R-010 | 🟡 In progress | Frontend Lead | 2026-12-20 |
| Load test prototype (100 users) | A-004, A-005, R-015 | 🔴 Not started | Tech Lead | 2027-01-15 |
| Order of CPAs COA template validation | A-007 | 🔴 Not started | Accounting Lead | 2026-12-20 |
| Negative test suite implementation | R-004 | 🔴 Not started | Security Lead | 2027-01-15 |
| Property test suite for accounting | R-005, R-006 | 🔴 Not started | Tech Lead | 2027-01-15 |
| Visual regression test setup (LTR/RTL) | R-010 | 🔴 Not started | Frontend Lead | 2027-01-15 |

---

## 6. Decision Dependencies

```mermaid
graph TD
    A[Professional Tax Review] --> B[Lebanon Country Pack Config]
    C[IFRS/IAS 29 Opinion] --> D[Framework Profiles]
    C --> E[FX Revaluation Policy]
    E --> B
    E --> F[Accounting Engine Spec]
    F --> G[MVP-0 Implementation]
    B --> G
    D --> G
    H[BDL/Sayrafa API Spike] --> E
    I[COA Template] --> B
    J[Payroll Specialist] --> K[Payroll Country Pack]
    K --> L[MVP-3 Scope]
```

---

## 7. Risk Review Cadence

| Cadence | Participants | Focus |
|---------|--------------|-------|
| **Weekly** (Phase 0) | Tech Lead, Product Owner | Critical path risks, assumption validation progress |
| **Bi-weekly** (Phase 1+) | Full team | Sprint risks, new risks, mitigation effectiveness |
| **Monthly** | Leadership | Strategic risks, resource risks, compliance risks |
| **Pre-release** | All leads | Release-specific risks, rollback readiness |

---

## 8. Escalation Path

| Level | Trigger | Action | Timeline |
|-------|---------|--------|----------|
| **Team** | Risk score ≥ Medium, mitigation not progressing | Team lead assigns owner, adds to sprint | 1 week |
| **Product** | Risk score High, blocks MVP scope | Product Owner re-prioritizes, engages stakeholders | 3 days |
| **Leadership** | Risk score Critical, existential threat | CTO/CEO decision: desccope, delay, invest | 1 day |

---

*This register is reviewed weekly during Phase 0 and at each sprint planning during Phase 1+. All Critical/High risks must have active mitigations before Phase 1 authorization.*