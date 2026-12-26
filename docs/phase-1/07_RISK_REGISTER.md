# 07_RISK_REGISTER.md — Impact Erp Phase 1 Risk & Dependency Register

**Status:** Phase 1 living document  
**Source:** Phase 0 risk register, Phase 1 implementation plan  
**Date:** 2026-12-06  
**Code state checked:** 2026-12-26 (section 1.1)  
**Updated:** Weekly / per sprint

---

## 1. Active Risks (Phase 1)

| Risk ID | Risk | Category | Likelihood | Impact | Score | Status | Mitigation | Owner | Target Resolution |
|---------|------|----------|------------|--------|-------|--------|------------|-------|-------------------|
| **PR1-001** | Lebanese tax/VAT/NSSF rules not professionally validated | Legal/Compliance | High | Critical | **Critical** | 🔴 Active | Engage CPA before encoding any rules; no assumptions | Tax Advisor | Sprint 0 |
| **PR1-002** | FX rate policy for Lebanon undefined (multiple rates, IAS 29) | Financial | High | Critical | **Critical** | 🔴 Active | Engage IFRS specialist + Lebanese auditor; define rate hierarchy per purpose | Accounting Lead | Sprint 1 |
| **PR1-003** | IFRS/IFRS-SMES interpretation gaps in framework config | Financial | Medium | High | **High** | 🟡 Active | Framework scope doc; policy matrix; expert review | Accounting Lead | Sprint 1 |
| **PR1-004** | ADR-002 (API Framework) spike not complete before Sprint 1 | Technical | High | High | **High** | 🔴 Blocking | Complete spike TS-001 before Sprint 1 start | Backend Lead | Sprint 1 start |
| **PR1-005** | ADR-004 (Auth/OIDC) spike not complete before Sprint 1 | Technical | High | High | **High** | 🔴 Blocking | Complete spike TS-002 before Sprint 1 start | Security Lead | Sprint 1 start |
| **PR1-006** | ADR-006 (PDF Rendering) spike not complete before Sprint 3 | Technical | Medium | High | **High** | 🟡 Active | Complete spike TS-003 before Sprint 3 start | Frontend Lead | Sprint 3 start |
| **PR1-007** | Lebanese COA template not validated by Order of CPAs | Domain | Medium | High | **High** | 🟡 Active | Commission Order of CPAs; validate before Sprint 2 | Accounting Lead | Sprint 2 |
| **PR1-008** | Professional reviewers not engaged (8 review areas) | Resource | High | Critical | **Critical** | 🔴 Active | Sign engagement letters before Sprint 0 end | Product Owner | Sprint 0 |
| **PR1-009** | BDL/Sayrafa API availability unknown for FX automation | Integration | Medium | High | **High** | 🟡 Active | Technical spike; design manual fallback | Integration Lead | Sprint 1 |
| **PR1-010** | Scope creep beyond MVP-0 delaying Phase 1 | Project | High | Medium | **High** | 🟡 Active | Strict MVP prioritization; change control board | Product Owner | Ongoing |
| **PR1-011** | Migration failures in production (data loss, downtime) | Operational | Medium | High | **High** | 🟡 Active | Versioned migrations; up/down tested in CI; backup before migrate | DevOps | Ongoing |
| **PR1-012** | Arabic/RTL defects in PDF rendering and complex layouts | Technical | Medium | High | **High** | 🟡 Active | RTL-first design; Puppeteer; visual regression tests | Frontend Lead | Sprint 3 |
| **PR1-013** | Key person dependency (accounting lead, tax advisor, security lead) | Resource | Medium | High | **Medium** | 🟡 Active | Documentation-first; cross-training; external contracts | Tech Lead | Ongoing |
| **PR1-014** | Third-party dependency vulnerabilities | Security | High | Medium | **Medium** | 🟡 Active | Automated scanning; pinned versions; update policy | DevOps | Ongoing |
| **PR1-015** | Load test prototype reveals modular monolith scaling limits | Technical | Low | High | **Medium** | 🟡 Active | Load test Sprint 1; read models for reporting | Tech Lead | Sprint 1 |
| **PR1-016** | License enforcement bypass on-prem | Commercial | Low | Medium | **Low** | 🟢 Accepted | JWT with grace period; optional phone-home; tamper-evident | DevOps | Sprint 4 |
| **PR1-017** | Electronic invoicing mandate timeline unknown | Regulatory | Medium | Medium | **Medium** | 🟡 Active | Monitor Ministry; modular invoicing; fallback manual | Product Owner | Sprint 2 |
| **PR1-018** | Consolidation complexity deferred but design incomplete | Technical | Medium | Medium | **Medium** | 🟡 Active | Design in Phase 0; prototype in Phase 1 | Accounting Lead | Sprint 4 |
| **PR1-019** | Government portal API instability (VAT, NSSF, Customs) | Integration | Medium | Medium | **Medium** | 🟡 Active | Fallback manual filing; resilient integration layer | Integration Lead | Sprint 3 |
| **PR1-020** | Team hiring delays impacting Phase 1 velocity | Resource | Medium | Medium | **Medium** | 🟡 Active | Prioritized backlog; contractor options; phased onboarding | Tech Lead | Ongoing |

### 1.1 Where the code stands (checked 2026-12-26)

This section records what the code and the CI pipeline do today for each risk. It does not change any status, score or owner above: closing or rescoring a risk is the owners' call. Checked by Claude Code (an automated reading, not an independent review).

| Risk ID | What the code does today | Evidence |
|---------|--------------------------|----------|
| PR1-001 | No Lebanese tax, VAT or NSSF rate is written into the code. Rates are entered as data by the company and wait for the tax reviewer (PD-007) | Tax code and payroll settings screens; pending decision PD-007 |
| PR1-002 | An optional feed can load European Central Bank reference rates as shared spot and closing rates (off unless a provider is configured). The Lebanese pound is never taken from a feed: its rates are entered by hand until PD-005 and PD-007 choose between the official, Sayrafa and market rates | `modules/platform/rate-feed.ts` (`NEVER_FROM_FEED`), `rate-feed.test.ts`; pending decisions PD-005, PD-007 |
| PR1-004 | The API is built on Fastify with zod request schemas. Spike TS-001 was not run and ADR-002 is still Proposed, so the risk is now "chosen in code, not ratified" rather than "blocking" | `apps/api/src/app.ts`; 03_ADR_STATUS.md section 1.1 |
| PR1-005 | Sign-in is local (Argon2id passwords, short JWT access tokens, refresh token in an HttpOnly cookie, TOTP and WebAuthn second factors). No OIDC provider. Spike TS-002 was not run and ADR-004 is still Proposed | `modules/identity`; 06_SECURITY_VERIFICATION.md section 2 |
| PR1-006 | Documents print from browser print pages. Puppeteer PDF rendering awaits approval to install the package | Print pages in `apps/web`; task register TS-003 |
| PR1-007 | The Lebanese chart-of-accounts template is marked DRAFT in the code and waits for PD-006 | `modules/accounting/coa-templates.ts` |
| PR1-009 | No BDL or Sayrafa feed is connected. Feed providers plug in by name (`registerRateProvider`); the only built-in one is the ECB. Lebanese pound rates are entered by hand, which is the fallback the mitigation asks for | `modules/platform/rate-feed.ts`, `providers/ecb.ts` |
| PR1-011 | CI applies every migration, rolls back to the first one, applies them again, and runs a backup-and-restore rehearsal. Every migration has a DOWN part | `.github/workflows/ci.yml` (integration and backup/restore jobs); 05_MIGRATION_REGISTER.md |
| PR1-012 | CI runs Playwright visual tests of the Arabic right-to-left screens against Linux baselines | `.github/workflows/ci.yml` (Visual (RTL) Tests job) |
| PR1-014 | CI runs `npm audit --audit-level=high`, a Trivy file-system scan and a TruffleHog secret scan on each pull request | `.github/workflows/ci.yml` (Security Scans job) |
| PR1-015 | A load test exists (2026-12-26, `apps/api/src/load/load.test.ts`, run with `LOAD_TEST=1`, not in CI): over HTTP, its own test tenant with 80 accounts and 300 posted journals, 20 users. First run on a developer laptop: reads (user, chart, journal list, one journal) p95 120 to 188 ms; trial balance, balance sheet and profit and loss p95 189 to 218 ms; submitting, approving and posting a journal p95 71 to 88 ms. Writing a journal p95 1.1 s with 20 people saving at once in one company (52 ms with one): journals of a company are numbered one at a time, gap-free, so concurrent saves wait for each other. The next-number lookup no longer scans the company's journals (migration 20261226370000); the next run gave 0.68 s p95 for writing (everything ran faster on that run, so part of the drop is the machine). The run fails on writing until this is settled; whether to keep gap-free JE numbers at save time is open | `apps/api/src/load/` |
| PR1-016 | On-premises licence enforcement is not built | — |
| PR1-018 | Group consolidation (G-28) is not built; it waits for a decision | Task register |

---

## 2. Risk Heat Map (Phase 1)

```
IMPACT
  ↑
Critical│  PR1-001  PR1-002  PR1-008
        │
High    │  PR1-003  PR1-004  PR1-005  PR1-006  PR1-007  PR1-009  PR1-010  PR1-011
        │
Medium  │  PR1-012  PR1-013  PR1-014  PR1-015  PR1-017  PR1-018  PR1-019  PR1-020
        │
Low     │  PR1-016
        │
        └──────────────────────────────────→ LIKELIHOOD
           Low     Medium     High
```

---

## 3. Critical Path Risks (Must Resolve Before Sprint 1)

| Risk | Blocking | Resolution Required | Owner | Deadline |
|------|----------|---------------------|-------|----------|
| **PR1-008** Professional reviewers not engaged | All Lebanon localization, tax, payroll work | 8 engagement letters signed | Product Owner | Sprint 0 end |
| **PR1-004** ADR-002 spike incomplete | Sprint 1 API stories (F-13, F-14, F-28) | Spike TS-001 complete + decision | Backend Lead | Sprint 1 start |
| **PR1-005** ADR-004 spike incomplete | Sprint 1 Auth stories (F-13, F-14, F-15, F-16) | Spike TS-002 complete + decision | Security Lead | Sprint 1 start |
| **PR1-001** Lebanese tax rules unvalidated | X-03, A-014, all tax config | CPA engagement + review | Tax Advisor | Sprint 0 end |
| **PR1-002** FX/IAS 29 policy undefined | F-19, F-28, X-03, X-06 | IFRS specialist + Lebanese auditor opinion | Accounting Lead | Sprint 1 |

---

## 4. Dependency Register

### 4.1 Internal Dependencies (Task → Task)

| Dependent Task | Dependency | Type | Status |
|----------------|------------|------|--------|
| T-027 (F-13 User reg) | T-002 (CI pipeline) | Hard | — |
| T-028 (F-14 JWT) | T-027 (User reg) | Hard | — |
| T-029 (F-15 MFA) | T-028 (JWT) | Hard | — |
| T-030 (F-16 Roles) | T-010, T-011 (Tenant/Entity) | Hard | — |
| T-034 (F-24 Journal) | T-011, T-013, T-017 | Hard | — |
| T-038 (F-28 Posting) | T-034, T-015 | Hard | — |
| T-041 (F-31 TB) | T-034 (Journal) | Hard | — |
| T-043 (F-32 FS) | T-041 (TB) | Hard | — |
| T-038 (F-28 Posting) | T-015 (FX rates) | Hard | — |
| T-019 (F-34 Audit) | T-016 (Tax codes) | Hard | — |
| T-020 (F-35 RLS) | T-010, T-011 (Tenant/Entity) | Hard | — |

### 4.2 External Dependencies

| Dependency | Required For | Status | Owner |
|------------|--------------|--------|-------|
| Lebanese CPA engagement | PD-007, PR1-001, PR1-008 | 🔴 Not engaged | Product Owner |
| IFRS specialist + Lebanese auditor | PR1-002, PD-005 | 🔴 Not engaged | Product Owner |
| Lebanese payroll specialist | PR1-011, PD-007 | 🔴 Not engaged | Product Owner |
| Order of CPAs (COA template) | PD-006, PR1-007 | 🔴 Not engaged | Product Owner |
| BDL/Sayrafa API access | PR1-009, F-019 | 🔴 Unknown | Integration Lead |

---

## 5. Risk Review Cadence

| Cadence | Participants | Focus | Output |
|---------|--------------|-------|--------|
| **Daily** | Sprint team | Sprint-blocking risks | Standup updates |
| **Weekly** | Tech Lead, Product Owner | Critical path risks, assumption validation | Risk register update |
| **Sprint Review** | Full team | Sprint risks, new risks, mitigation effectiveness | Updated register |
| **Monthly** | Leadership | Strategic risks, resource risks, compliance risks | Risk report |
| **Pre-release** | All leads | Release-specific risks, rollback readiness | Go/no-go decision |

---

## 6. Escalation Protocol

| Level | Trigger | Action | Timeline |
|-------|---------|--------|----------|
| **Team** | Risk score ≥ Medium, mitigation not progressing 3 days | Team lead assigns owner, adds to sprint | 1 day |
| **Product** | Risk score High, blocks MVP scope | Product Owner re-prioritizes, engages stakeholders | 2 days |
| **Leadership** | Risk score Critical, existential threat | CTO/CEO decision: descscope, delay, invest | 1 day |

---

## 7. Risk Closure Log

| Risk ID | Closed Date | Resolution | Verified By |
|---------|-------------|------------|-------------|
| — | — | — | — |

---

*This register is reviewed weekly during Phase 1. All Critical/High risks must have active mitigations with owners and target dates.*