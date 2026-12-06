# 2. Impact Erp — Solution Architecture

## 2.1 Architecture decision

Start with a **modular monolith**: one deployable backend organized into strict business domains, with clear internal contracts and independent module ownership. This is simpler to operate for the initial product and can be decomposed later if measured needs justify it.

Do not start with microservices, event sourcing everywhere, or database-per-module. Use a relational transactional core and a transactional outbox for reliable asynchronous integration.

## 2.2 Technology baseline

- Frontend: Next.js + React + TypeScript.
- Backend: Node.js + TypeScript; framework choice is a Phase 0 ADR.
- Database: PostgreSQL; target a currently supported major version and pin an exact minor version for each release.
- API: versioned REST/JSON initially; OpenAPI contract.
- Background work: durable job queue with idempotent handlers; select implementation in Phase 0.
- Cache: optional Redis-compatible service only where measured need exists.
- File storage: S3-compatible object storage in cloud; configurable filesystem/object storage adapter on-premises.
- Authentication: standards-based OIDC/OAuth2 integration where practical; local identity provider only with MFA, secure password hashing and recovery controls.
- Observability: structured logs, metrics, traces and alerting.
- CI/CD: automated lint, typecheck, unit, integration, boundary, migration and build checks.

Version numbers are pinned in the repository after environment discovery; do not invent or silently upgrade versions.

## 2.3 Logical components

1. Web application: navigation, forms, dashboards, print/preview and localization.
2. API/application layer: authentication, authorization, validation, orchestration and API contracts.
3. Domain modules: accounting, AR, AP, cash, sales, purchasing, inventory, assets, payroll, tax, projects, reporting and platform administration.
4. Accounting posting service: deterministic mapping of approved business events to balanced journal entries.
5. Workflow service: approvals, delegation, state transitions and separation of duties.
6. Integration service: external APIs, imports, exports and webhooks.
7. Background processing: notifications, document rendering, imports, scheduled tasks and report generation.
8. Persistence layer: PostgreSQL schemas/tables, migrations and repository adapters.
9. File service: attachment metadata, access checks, malware scanning integration point and object storage.
10. Audit/observability: immutable business audit events and operational telemetry.

## 2.4 Domain boundaries

- Platform: tenants, plans, entitlements and platform operators.
- Organization: legal entities, branches, departments, fiscal calendars and settings.
- Identity & Access: users, memberships, roles, permissions and scopes.
- Master Data: customers, suppliers, items, employees, tax codes, currencies and dimensions.
- Accounting: COA, journals, periods, ledgers, reconciliation and statements.
- AR / AP: customer and supplier subledgers.
- Treasury: cash, banks, payment instruments and reconciliation.
- Sales / Procurement: commercial documents and lifecycle.
- Inventory: stock ledger, valuation and warehouse operations.
- Assets: fixed asset register and depreciation.
- Payroll: employee pay runs and liabilities.
- Tax & Localization: country rules, forms, tax determination and statutory output.
- Projects & Costing: dimensions, budgets and job profitability.
- Reporting: query/read models and report definitions.
- Workflow & Notifications: approvals, events and delivery.
- Documents: attachments, templates and generated output.

A module may request a posting through an explicit accounting application contract. It must not write directly into accounting journal tables.

## 2.5 Tenant and legal entity model

Distinguish:
- `tenant_id`: commercial/security customer boundary.
- `legal_entity_id`: independent accounting/legal entity.
- `branch_id`: optional operational branch belonging to a legal entity.
- `department_id`, `cost_center_id`, `profit_center_id`, `project_id`: analytical dimensions.

Every tenant-owned business row carries tenant scope. Legal-entity-owned accounting rows carry both tenant and legal entity scope. Validate that a referenced entity belongs to the same tenant.

For SaaS, shared database/shared schema with mandatory tenant scoping may be the initial cost-effective model, but it requires rigorous server-side authorization and PostgreSQL Row-Level Security (RLS) as defense in depth. The application database role must not be a superuser or have `BYPASSRLS`. Table owners and privileged maintenance paths require explicit review because RLS does not constrain every privileged database operation.

Dedicated database or schema-per-tenant may be offered for customers with contractual, regulatory or operational isolation requirements. On-premises deployments normally operate as a dedicated customer installation.

## 2.6 Data design principles

- Use UUID identifiers for globally unique records.
- Use `numeric(p,s)` for money and quantities where precision is required; never use `real` or `double precision` for monetary values.
- Store currency code and amount together; never assume all amounts are in the base currency.
- Store UTC instants as `timestamptz`; store business dates as `date`.
- Store created/updated actor, timestamps and source metadata.
- Use effective-dated configuration for rates, tax codes, policies and mappings.
- Use explicit status/state transitions.
- Use foreign keys and unique constraints for integrity.
- Avoid polymorphic foreign keys without a strong integrity strategy.
- Separate transactional write models from reporting/read models when query needs justify it.
- Use append-only ledger records for posted financial events; corrections are compensating entries.
- Every migration is versioned, reviewed, tested against realistic data and has a recovery plan.

## 2.7 API and transaction rules

- API versioning and documented request/response contracts.
- Server-side validation; client validation is only usability support.
- Idempotency keys for retryable create/post/payment/import operations.
- Optimistic concurrency or explicit locking for critical state transitions.
- Database transaction boundaries must include journal header and all lines.
- Posting and source-document state change must be atomic or coordinated through an outbox/saga with explicit failure recovery.
- Never return secrets or unrestricted internal errors.
- Rate limits and abuse controls for public endpoints.

## 2.8 Accounting event integration

Operational modules emit business events only after valid state transitions. The posting service:
1. validates event identity and idempotency;
2. loads effective-dated posting configuration;
3. resolves accounts and dimensions;
4. creates balanced journal header/lines;
5. records source-document references and mapping version;
6. posts within a database transaction;
7. writes an outbox event for downstream notifications/reporting;
8. returns a stable posting reference.

Posting configuration changes must not silently alter previously posted transactions. Store the applied mapping/rule version with the posting.

## 2.9 Security model

- Deny by default.
- Permissions are action-based and scoped.
- Enforce tenant/entity/branch scope in backend services and database policies.
- Separate platform operations from customer financial access.
- MFA support, session expiry, device/session revocation and secure account recovery.
- Secrets supplied through a secrets manager or protected environment configuration; never commit credentials.
- TLS for network traffic.
- Encryption at rest based on infrastructure capabilities and documented key management.
- Audit sensitive reads/exports where appropriate, as well as writes and approvals.
- Separation of duties for supplier setup, invoice approval and payment release.
- Protect payroll/HR fields with finer-grained permissions.
- Security testing includes cross-tenant and cross-entity negative tests.

## 2.10 Cloud and on-premises deployment

Same application code and migration chain across deployment modes. Environment-specific differences belong in deployment configuration and adapters, not business logic.

Cloud:
- containerized app and worker processes;
- managed or self-managed PostgreSQL;
- private networking, TLS, backups and monitoring;
- object storage;
- automated deployment and controlled rollback.

On-premises:
- documented supported OS/container runtime and sizing;
- customer-controlled database and storage;
- offline-capable installation bundle where feasible;
- license/entitlement verification that does not block core operation during a temporary internet outage;
- backup, restore, upgrade and diagnostic tools;
- secure support bundle with secrets redacted.

Phase 0 must determine whether a customer can operate fully disconnected, how licensing is validated, and how updates are distributed.

## 2.11 Internationalization and RTL

- English and Arabic at launch.
- Translation keys for every UI string, validation message, email and print template.
- Correct RTL layout, navigation, icons, tables, numeric entry and mixed-direction content.
- Preserve Latin identifiers, account codes, invoice numbers and currency codes where appropriate.
- Locale-aware date, number and currency display; stored values remain canonical.
- Per-user language preference and per-company document language.
- Arabic fonts and PDF rendering tested across supported deployment environments.
- Avoid translating legal/accounting terminology without an approved glossary.

## 2.12 Reporting architecture

- Operational reports read authorized transactional data.
- Financial reports use ledger-based, reproducible calculations.
- Consolidation uses separate consolidation mappings, ownership percentages, intercompany matching and elimination journals; it must not mutate source entity ledgers.
- Reports record parameters, reporting currency, accounting basis, period, run timestamp and relevant configuration version.
- Export permissions and sensitive-field masking apply to downloads.

## 2.13 Key architecture decision records for Phase 0

ADR-001 Modular monolith vs services.  
ADR-002 API framework and validation strategy.  
ADR-003 Tenant isolation model and RLS implementation.  
ADR-004 Authentication/OIDC and MFA strategy.  
ADR-005 Background jobs and transactional outbox.  
ADR-006 File/object storage and document rendering.  
ADR-007 Cloud/on-prem packaging and update model.  
ADR-008 Financial decimal precision and currency model.  
ADR-009 Accounting standards and country-pack configuration.  
ADR-010 Reporting and consolidation strategy.  
ADR-011 Audit log immutability and retention.  
ADR-012 Backup, restore, RPO and RTO.
