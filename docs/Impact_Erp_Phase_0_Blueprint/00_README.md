# Impact Erp — Product & Phase 0 Blueprint

**Status:** Planning baseline  
**Product:** Impact Erp  
**Market:** Internal use and commercial multi-company product  
**Deployment:** Cloud and on-premises  
**Scope:** Complete ERP  
**Initial localization:** Lebanon  
**Languages:** English and Arabic (full RTL)  
**Accounting direction:** International-ready; configurable accounting frameworks

## Document pack

1. `01_PRODUCT_REQUIREMENTS.md` — product vision, scope, users, modules, workflows and acceptance principles.
2. `02_SOLUTION_ARCHITECTURE.md` — technical architecture, tenancy, deployment, security, integrations and engineering standards.
3. `03_ACCOUNTING_AND_FINANCIAL_DESIGN.md` — accounting engine, multi-currency, ledgers, reporting, standards and localization boundaries.
4. `04_PHASE_0_DISCOVERY_AND_GATES.md` — discovery activities, deliverables, decisions, risks, test strategy and Phase 0 exit gates.
5. `05_CLAUDE_IMPLEMENTATION_PROMPT.md` — controlled instructions for Claude/OpenCode.

## Governing principles

- Impact Erp is a standalone product. It is not an extension of Telospedia or the separate Lebanese Payroll product.
- Use PostgreSQL as the primary database.
- Keep accounting rules, accounting standards, country localization and ERP operational workflows as separate concerns.
- Do not claim statutory or IFRS compliance until requirements have been mapped, reviewed and tested by qualified professionals.
- No production code, schema migrations, seed data, credentials, environment changes or deployment changes are authorized by this planning package.
- Phase 0 is discovery and design. Implementation starts only after its exit gates are approved.

## Initial technical baseline

- Frontend: Next.js, React and TypeScript.
- Backend: Node.js and TypeScript.
- Database: PostgreSQL.
- Architecture: modular monolith, API-first, domain-oriented boundaries.
- Deployment: cloud and on-premises, using the same product build and documented deployment profiles.
- Financial precision: exact decimal arithmetic; never binary floating-point for money.
- Time: store instants in UTC; retain business dates and timezone context where needed.
- Localization: translation keys, locale-aware formatting, Arabic RTL and English LTR.
