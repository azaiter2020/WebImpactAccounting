# 04_PENDING_DECISIONS.md — Impact Erp Phase 1 Pending Decision Register

**Status:** Phase 1 living document  
**Source:** Phase 0 PRD §4.8, ADR register, risk register, Lebanon localization register  
**Date:** 2026-12-06  
**Updated:** Per decision / sprint boundary

---

## 1. Decision Register Overview

| ID | Decision | Category | Status | Required By | Impact if Delayed | Owner |
|----|----------|----------|--------|-------------|-------------------|-------|
| PD-001 | Product legal name & brand registration | Legal/Branding | 🔴 PENDING | Sprint 0 | Branding, contracts, legal entities | Product Owner |
| PD-002 | Initial pilot industry & customer profile | Product | 🔴 PENDING | Sprint 0 | Test scenarios, validation scope | Product Owner |
| PD-003 | Exact accounting framework(s) at first release | Accounting | 🟡 PROPOSED (IFRS + IFRS-SMES) | Sprint 1 | Framework config scope, MVP-0 scope | Product Owner |
| PD-004 | IFRS for SMEs in MVP-0 or later | Accounting | 🟡 PROPOSED (MVP-0) | Sprint 1 | MVP-0 scope, framework profiles | Product Owner |
| PD-005 | Functional currency & multi-currency per pilot entity | Accounting/FX | 🔴 PENDING | Sprint 1 | FX rates, posting, reporting, consolidation | Product Owner |
| PD-006 | Lebanese COA template & local reporting | Accounting/Localization | 🔴 PENDING (A-007) | Sprint 2 | COA migration, financial statements, tax forms | Product Owner |
| PD-007 | Tax & payroll rule owners/reviewers | Compliance | 🔴 PENDING (A-020) | Sprint 0 | **BLOCKS** Lebanon country pack | Product Owner |
| PD-008 | On-prem supported OS & minimum hardware | Operations | 🟡 DEFINED (Ubuntu 22.04+, Docker) | Sprint 2 | On-prem deployment validation | DevOps |
| PD-009 | SaaS tenancy tier & data residency commitments | Commercial | 🔴 PENDING | Sprint 2 | Pricing, contracts, infrastructure | Product Owner |
| PD-010 | Subscription licensing & offline entitlement policy | Commercial | 🟡 DEFINED (30-day grace JWT) | Sprint 2 | On-prem license enforcement | Product Owner |
| PD-011 | User counts, concurrency, performance targets | Technical | 🟡 DEFINED (100 concurrent/entity) | Sprint 2 | Capacity planning, load testing | Tech Lead |
| PD-012 | First external integrations & migration sources | Integration | 🔴 PENDING | Sprint 4 | Migration tooling scope | Integration Lead |

---

## 2. Decision Detail Sheets

### PD-001: Product Legal Name & Brand Registration
| Field | Value |
|-------|-------|
| **Decision** | Official product name, legal entity name for IP/trademark, brand assets |
| **Context** | Required for contracts, terms of service, privacy policy, trademark filing, marketing |
| **Options** | 1. "Impact ERP" (current working name) 2. "Impact Erp" 3. New name |
| **Dependencies** | Legal counsel for trademark search; domain registration |
| **Acceptance Criteria** | Name approved by legal; trademark filed; domain secured; brand guide created |
| **Owner** | Product Owner |
| **Required By** | Sprint 0 |
| **Status** | 🔴 PENDING |

### PD-002: Initial Pilot Industry & Customer Profile
| Field | Value |
|-------|-------|
| **Decision** | Target industry vertical(s), company size, geography, complexity for MVP pilot |
| **Context** | Drives test scenarios, data volumes, feature prioritization, professional reviewer selection |
| **Options** | 1. Professional services (consulting, agencies) 2. Trading/distribution 3. Manufacturing 4. Real estate 5. Multi-industry pilot |
| **Dependencies** | Sales/marketing input; customer commitments |
| **Acceptance Criteria** | 1-3 pilot customers signed LOI/MOU; industry defined; test scenarios documented |
| **Owner** | Product Owner |
| **Required By** | Sprint 0 |
| **Status** | 🔴 PENDING |

### PD-003: Exact Accounting Framework(s) at First Release
| Field | Value |
|-------|-------|
| **Decision** | Which framework profiles ship in MVP-0: IFRS only, IFRS + IFRS for SMES, or include local GAAP placeholder |
| **Context** | ADR-009 defines configurable framework profiles; need to scope MVP-0 implementation |
| **Options** | 1. IFRS full only 2. IFRS + IFRS for SMES 3. All three with local GAAP stub |
| **Dependencies** | Accounting lead recommendation; professional reviewer capacity |
| **Acceptance Criteria** | Framework list finalized; policy selection matrix defined; country pack structure supports all |
| **Owner** | Product Owner + Accounting Lead |
| **Required By** | Sprint 1 |
| **Status** | 🟡 PROPOSED (IFRS + IFRS-SMES) |

### PD-004: IFRS for SMEs in MVP-0 or Later
| Field | Value |
|-------|-------|
| **Decision** | Whether IFRS for SMEs framework profile is implemented in MVP-0 or deferred to MVP-1+ |
| **Context** | IFRS for SMEs has simplified disclosures, different policy options; separate presentation mappings |
| **Options** | 1. Include in MVP-0 (parallel to IFRS) 2. Defer to MVP-1 (after IFRS validated) |
| **Dependencies** | Accounting lead; professional reviewer capacity; pilot customer needs |
| **Acceptance Criteria** | Decision documented; if MVP-0, presentation mappings and policy selections implemented |
| **Owner** | Product Owner + Accounting Lead |
| **Required By** | Sprint 1 |
| **Status** | 🟡 PROPOSED (MVP-0) |

### PD-005: Functional Currency & Multi-Currency Per Pilot Entity
| Field | Value |
|-------|-------|
| **Decision** | Base/functional currency for each pilot legal entity; multi-currency behavior (FX rate sources, revaluation policy) |
| **Context** | ADR-008, ADR-009; drives FX rate table, posting service, financial statements; Lebanon has complex FX (multiple rates) |
| **Options** | 1. USD functional (common for Lebanon) 2. LBP functional 3. Dual: USD for some entities, LBP for others 4. Per-entity configuration |
| **Dependencies** | **CRITICAL**: Requires PD-007 (FX professional review) and PD-002 (pilot profile) |
| **Acceptance Criteria** | Functional currency per pilot entity documented; FX rate source hierarchy approved; revaluation policy defined |
| **Owner** | Product Owner + Accounting Lead + FX Expert |
| **Required By** | Sprint 1 |
| **Status** | 🔴 PENDING |

### PD-006: Lebanese COA Template & Local Reporting
| Field | Value |
|-------|-------|
| **Decision** | Standardized Lebanese chart of accounts template; mandatory accounts for VAT, NSSF, tax, customs; bilingual names |
| **Context** | A-007 unvalidated; no single legal mandate; Order of CPAs publishes recommended structures; needed for F-22, X-03 |
| **Options** | 1. Commission Order of CPAs for official template 2. Derive from 3+ major implementations 3. Use Ministry of Finance guidance |
| **Dependencies** | **BLOCKS** F-22, X-03; requires PD-007 (professional reviewer engagement) |
| **Acceptance Criteria** | COA template validated by Order of CPAs rep; import/export tested; bilingual names complete |
| **Owner** | Product Owner + Accounting Lead |
| **Required By** | Sprint 2 |
| **Status** | 🔴 PENDING. A draft to review exists: template `LEBANON` in `apps/api/src/modules/accounting/coa-templates.ts` (2026-12-11), offered with a Draft badge; it is not the decision |

### PD-007: Tax & Payroll Rule Owners/Reviewers
| Field | Value |
|-------|-------|
| **Decision** | Engage qualified Lebanese professionals: CPA (tax/VAT/NSSF), payroll specialist, labor lawyer, IFRS specialist + Lebanese auditor |
| **Context** | **CRITICAL BLOCKER**: All 8 review areas in Lebanon register unstarted (R-001, R-002, R-011, A-007, A-009, A-020) |
| **Required Reviews** | 1. VAT Law & Compliance (CPA) 2. Corporate Income Tax (CPA) 3. Withholding Tax (CPA) 4. NSSF/Payroll/Labor Law (Payroll Specialist/Lawyer) 5. FX & Hyperinflation IAS 21/29 (IFRS Specialist + Lebanese Auditor) 6. Invoicing & E-Invoicing (CPA) 7. Statutory Reporting Forms (CPA) 8. COA Template (Order of CPAs) |
| **Dependencies** | Budget approval; candidate identification; engagement letters |
| **Acceptance Criteria** | 8 engagement letters signed; review schedules defined; deliverables specified |
| **Owner** | Product Owner |
| **Required By** | **Sprint 0** (IMMEDIATE) |
| **Status** | 🔴 PENDING — **HIGHEST PRIORITY** |
| **2026-12-26** | At the owner's request, the rules were collected from public sources instead of waiting for the reviewers: `docs/lebanon/LEBANON_RULES_PUBLIC_SOURCES.md` (VAT, business taxes, salary tax, NSSF, labour law, each with its source, effective date and confidence). They go into the app as company data marked unreviewed. The professional reviews are still needed before go-live: that document is what they check. |

### PD-008: On-Prem Supported OS & Minimum Hardware
| Field | Value |
|-------|-------|
| **Decision** | Official supported platforms for on-prem deployment |
| **Context** | ADR-007, ADR-012; customer-facing documentation |
| **Proposed** | OS: Ubuntu 22.04 LTS / RHEL 9 / Windows Server 2022; Container: Docker 24+ / Podman 4+; Orchestration: Docker Compose v2 (min), K3s (HA); DB: PostgreSQL 16+; Redis 7+; Proxy: nginx/Traefik/Caddy; Min: 8 vCPU, 16GB RAM, 100GB SSD |
| **Dependencies** | DevOps validation; pilot customer environment survey |
| **Acceptance Criteria** | Support matrix published; installation tested on each platform |
| **Owner** | DevOps |
| **Required By** | Sprint 2 |
| **Status** | 🟡 DEFINED (proposed) |

### PD-009: SaaS Tenancy Tier & Data Residency Commitments
| Field | Value |
|-------|-------|
| **Decision** | Shared SaaS vs dedicated cloud tiers; data residency options (region); contractual commitments |
| **Context** | ADR-003, ADR-007; pricing, contracts, infrastructure planning |
| **Options** | 1. Shared only (RLS) 2. Shared + Dedicated (separate DB) 3. Add data residency regions (EU, ME, US) |
| **Dependencies** | Legal/compliance; infrastructure cost model; pilot customer requirements |
| **Acceptance Criteria** | Tier definitions published; pricing model approved; data residency addendum drafted |
| **Owner** | Product Owner |
| **Required By** | Sprint 2 |
| **Status** | 🔴 PENDING |

### PD-010: Subscription Licensing & Offline Entitlement Policy
| Field | Value |
|-------|-------|
| **Decision** | License model details: subscription tiers, feature gates, offline grace period, phone-home policy |
| **Context** | ADR-007 (30-day grace JWT proposed); on-prem air-gap support |
| **Proposed** | Tiers: Starter/Professional/Enterprise; Modules gated per tier; Offline: 30-day grace after expiry → read-only → deny; Phone-home: optional, cached 7 days |
| **Dependencies** | Commercial model; legal review of license terms |
| **Acceptance Criteria** | License terms document published; JWT structure implemented; grace period tested |
| **Owner** | Product Owner |
| **Required By** | Sprint 2 |
| **Status** | 🟡 DEFINED (proposed) |

### PD-011: User Counts, Concurrency, Performance Targets
| Field | Value |
|-------|-------|
| **Decision** | Baseline performance targets for capacity planning and load testing |
| **Context** | ADR-012, test strategy; shared SaaS density |
| **Proposed** | API p95 < 200ms; Journal posting p95 < 500ms; Report gen p95 < 3s; 100 concurrent/entity; DB connections < 80% pool; Queue latency < 30s p95 |
| **Dependencies** | Load test prototype (Sprint 1); DevOps infrastructure sizing |
| **Acceptance Criteria** | Targets documented; load test script created; CI gate for performance regression |
| **Owner** | Tech Lead |
| **Required By** | Sprint 2 |
| **Status** | 🟡 DEFINED (proposed) |
| **Progress** | A load test exists (2026-12-26, `apps/api/src/load/load.test.ts`, run with `LOAD_TEST=1`, not in CI): over HTTP, its own test tenant with 80 accounts and 300 posted journals, 20 users. First run on a developer laptop: reads (user, chart, journal list, one journal) p95 120 to 188 ms; trial balance, balance sheet and profit and loss p95 189 to 218 ms; submitting, approving and posting a journal p95 71 to 88 ms. Writing a journal p95 1.1 s with 20 people saving at once in one company (52 ms with one): journals of a company are numbered one at a time, gap-free, so concurrent saves wait for each other. The next-number lookup no longer scans the company's journals (migration 20261226370000); the next run gave 0.68 s p95 for writing (everything ran faster on that run, so part of the drop is the machine). The run fails on writing until this is settled; whether to keep gap-free JE numbers at save time is open. No CI gate yet: timings depend on the machine |

### PD-012: First External Integrations & Migration Sources
| Field | Value |
|-------|-------|
| **Decision** | Priority external systems for API/webhook integration; legacy systems for migration tooling |
| **Context** | MVP-4 scope; customer onboarding |
| **Options** | 1. Bank statement import (MT940/CSV) 2. E-invoicing portal 3. Payroll provider APIs 4. Legacy ERP migration (QuickBooks, Sage, custom) 5. CRM (Salesforce, HubSpot) |
| **Dependencies** | Pilot customer requirements; API availability |
| **Acceptance Criteria** | Integration inventory published; migration tooling scope defined; API contracts drafted |
| **Owner** | Integration Lead |
| **Required By** | Sprint 4 |
| **Status** | 🔴 PENDING |

---

## 3. Decision Dependencies Graph

```mermaid
graph TD
    PD007[PD-007: Professional Reviewers] --> PD005[PD-005: FX/Currency]
    PD007 --> PD006[PD-006: COA Template]
    PD007 --> PD003[PD-003: Frameworks]
    PD007 --> PD004[PD-004: IFRS-SMES]
    PD002[PD-002: Pilot Profile] --> PD005
    PD002 --> PD012[PD-012: Integrations]
    PD005 --> F019[F-19: FX Rates]
    PD005 --> F028[F-28: Posting Service]
    PD006 --> F022[F-22: COA Templates]
    PD006 --> X003[X-03: Lebanon Tax Pack]
    PD003 --> F020[F-20: Tax Codes]
    PD003 --> F028[F-28: Posting Rules]
    PD004 --> F022[F-22: Framework Profiles]
    PD001 --> Branding[All External Docs]
    PD009 --> Pricing[Pricing Model]
    PD010 --> License[License JWT]
```

---

## 4. Decision Log

| Date | Decision ID | Decision | Status | Decider | Notes |
|------|-------------|----------|--------|---------|-------|
| — | PD-001 | Product legal name | PENDING | — | — |
| — | PD-002 | Pilot industry/customer | PENDING | — | — |
| — | PD-003 | Accounting frameworks | PROPOSED | — | IFRS + IFRS-SMES |
| — | PD-004 | IFRS for SMEs timing | PROPOSED | — | MVP-0 |
| — | PD-005 | Functional currency | PENDING | — | — |
| — | PD-006 | Lebanese COA template | PENDING | — | — |
| — | PD-007 | Professional reviewers | PENDING | — | **CRITICAL** |
| — | PD-008 | On-prem OS/hardware | DEFINED | DevOps | Ubuntu 22.04+, Docker |
| — | PD-009 | SaaS tenancy tiers | PENDING | — | — |
| — | PD-010 | License/offline policy | DEFINED | Product Owner | 30-day grace JWT |
| — | PD-011 | Performance targets | DEFINED | Tech Lead | 100 concurrent/entity |
| — | PD-012 | External integrations | PENDING | — | — |
| 2026-12-29 | — | Attached files are seen only by people who can open the record they belong to | DECIDED | Product Owner | Built: `modules/attachments/routes.ts` |
| 2026-12-29 | — | A sales hold also stops deliveries on existing orders; returns are still taken | DECIDED | Product Owner | Built: `inventory-routes.ts`. An issue with no order names the customer (the hold applies) or says the goods are for internal use |
| 2026-12-29 | — | Holds stay with the tenant administrator, chief accountant and finance director | DECIDED | Product Owner | No change needed |
| 2026-12-29 | — | Roles limited to a company: only if the pilot has several companies. Roles limited to a branch: later | DECIDED | Product Owner | Waits on PD-002 |
| 2026-12-29 | — | Lot or batch tracking: not for the pilot, unless its goods carry expiry dates | DECIDED | Product Owner | Waits on PD-002 |

---

## 5. Escalation Protocol

| Level | Trigger | Action | Timeline |
|-------|---------|--------|----------|
| **Team** | Decision blocks sprint work, no progress 3 days | Team lead escalates to Product Owner | 1 day |
| **Product** | Decision requires stakeholder input, no progress 1 week | Product Owner schedules stakeholder meeting | 2 days |
| **Leadership** | Decision has commercial/legal impact, deadlocked | CTO/CEO decision | 1 day |

---

*This register is updated each time a decision is made. Pending decisions that block sprint work are escalated per the protocol above.*