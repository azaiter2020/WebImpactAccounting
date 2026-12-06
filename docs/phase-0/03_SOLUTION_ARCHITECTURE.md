# 03_SOLUTION_ARCHITECTURE.md — Impact Erp Solution Architecture

**Status:** Phase 0 approved baseline  
**Source:** `Docs/Impact_Erp_Phase_0_Blueprint/02_SOLUTION_ARCHITECTURE.md` + Domain Model  
**Date:** 2026-12-06

---

## 1. Architecture Overview

### 1.1 Architectural Style: Modular Monolith

```
┌─────────────────────────────────────────────────────────────────────────────┐
│                         IMPACT ERP — MODULAR MONOLITH                       │
├─────────────────────────────────────────────────────────────────────────────┤
│                                                                             │
│   ┌─────────────────────────────────────────────────────────────────────┐  │
│   │                      FRONTEND (Next.js + React + TS)                │  │
│   │  ┌─────────┐ ┌─────────┐ ┌─────────┐ ┌─────────┐ ┌─────────┐      │  │
│   │  │  Auth   │ │ Dashboard│ │ Modules │ │ Reports │ │ Settings│      │  │
│   │  │  Pages  │ │  Pages  │ │  Pages  │ │  Pages  │ │  Pages  │      │  │
│   │  └────┬────┘ └────┬────┘ └────┬────┘ └────┬────┘ └────┬────┘      │  │
│   └───────┼───────────┼───────────┼───────────┼───────────┼───────────┘  │
│           │           │           │           │           │              │
│           └───────────┴─────┬─────┴───────────┴───────────┘              │
│                             │                                            │
│                    ┌────────▼────────┐                                   │
│                    │   API GATEWAY   │  (Next.js API Routes / BFF)       │
│                    │  Auth / Rate    │                                   │
│                    │  Limit / Proxy  │                                   │
│                    └────────┬────────┘                                   │
└─────────────────────────────┼────────────────────────────────────────────┘
                              │
                              ▼
┌─────────────────────────────────────────────────────────────────────────────┐
│                      BACKEND (Node.js + TypeScript)                        │
│  ┌─────────────────────────────────────────────────────────────────────┐   │
│  │                     APPLICATION LAYER                                │   │
│  │  ┌──────────┐ ┌──────────┐ ┌──────────┐ ┌──────────┐ ┌──────────┐  │   │
│  │  │  Auth &  │ │  Tenant  │ │ Request  │ │  Domain  │ │  Event   │  │   │
│  │  │  Authz   │ │  Scope   │ │  Valid.  │ │  Event   │ │  Outbox  │  │   │
│  │  │ Middleware│ │ Middleware│ │ Pipeline │ │  Router  │ │  Publisher│  │   │
│  │  └──────────┘ └──────────┘ └──────────┘ └──────────┘ └──────────┘  │   │
│  └─────────────────────────────────────────────────────────────────────┘   │
│                                                                             │
│  ┌─────────────────────────────────────────────────────────────────────┐   │
│  │                      DOMAIN MODULES (Strict Boundaries)             │   │
│  │                                                                       │   │
│  │  ┌─────────┐ ┌─────────┐ ┌─────────┐ ┌─────────┐ ┌─────────┐      │   │
│  │  │Platform │ │   Org   │ │Identity │ │ Master  │ │Accounting│     │   │
│  │  │         │ │         │ │ &Access │ │  Data   │ │  (Core)  │      │   │
│  │  └────┬────┘ └────┬────┘ └────┬────┘ └────┬────┘ └────┬────┘      │   │
│  │  ┌─────────┐ ┌─────────┐ ┌─────────┐ ┌─────────┐ ┌─────────┐      │   │
│  │  │  AR/AP  │ │Treasury │ │Sales/   │ │Inventory│ │  Assets  │      │   │
│  │  │         │ │         │ │Procure  │ │         │ │         │      │   │
│  │  └────┬────┘ └────┬────┘ └────┬────┘ └────┬────┘ └────┬────┘      │   │
│  │  ┌─────────┐ ┌─────────┐ ┌─────────┐ ┌─────────┐ ┌─────────┐      │   │
│  │  │ Payroll │ │ Tax/Loc │ │Projects │ │Budgeting│ │Reporting │     │   │
│  │  │         │ │         │ │Costing  │ │         │ │         │      │   │
│  │  └────┬────┘ └────┬────┘ └────┬────┘ └────┬────┘ └────┬────┘      │   │
│  │  ┌─────────┐ ┌─────────┐ ┌─────────┐ ┌─────────┐ ┌─────────┐      │   │
│  │  │Workflow │ │Documents│ │ Audit & │ │Integrat.│ │Posting   │     │   │
│  │  │ & Notif │ │         │ │Observ.  │ │         │ │ Service  │      │   │
│  │  └─────────┘ └─────────┘ └─────────┘ └─────────┘ └────┬────┘      │   │
│  └────────────────────────────────────────────────────────┼───────────┘   │
│                                                           │               │
│  ┌────────────────────────────────────────────────────────┼───────────┐   │
│  │                    PERSISTENCE LAYER                   │           │   │
│  │  ┌─────────────────────────────────────────────────┐  │           │   │
│  │  │              POSTGRESQL DATABASE                │  │           │   │
│  │  │  • Shared schema (initial SaaS)                 │  │           │   │
│  │  │  • Row-Level Security (RLS) for tenant isolation│  │           │   │
│  │  │  • UUID PKs, numeric(p,s) for money             │  │           │   │
│  │  │  • timestamptz (UTC), date (business dates)     │  │           │   │
│  │  │  • Versioned migrations (Flyway/golang-migrate) │  │           │   │
│  │  │  • Transactional outbox table                   │  │           │   │
│  │  └─────────────────────────────────────────────────┘  │           │   │
│  └────────────────────────────────────────────────────────┘           │   │
│                                                                       │   │
│  ┌─────────────────────────────────────────────────────────────────┐   │
│  │                  INFRASTRUCTURE ADAPTERS                         │   │
│  │  ┌──────────┐ ┌──────────┐ ┌──────────┐ ┌──────────┐           │   │
│  │  │  File    │ │  Cache   │ │  Queue   │ │  Secrets │           │   │
│  │  │ Storage  │ │ (Redis)  │ │ (BullMQ/ │ │  Manager │           │   │
│  │  │ (S3/FS)  │ │          │ │  pg-boss)│ │          │           │   │
│  │  └──────────┘ └──────────┘ └──────────┘ └──────────┘           │   │
│  └─────────────────────────────────────────────────────────────────┘   │
│                                                                       │   │
└───────────────────────────────────────────────────────────────────────────┘
                              │
                    ┌─────────┴─────────┐
                    ▼                   ▼
            ┌───────────────┐   ┌───────────────┐
            │  CLOUD DEPLOY │   │ ON-PREM DEPLOY│
            │  • K8s/ECS    │   │  • Docker     │
            │  • Managed PG │   │  • Self-hosted│
            │  • S3/Blob    │   │  • Local FS   │
            │  • TLS/ALB    │   │  • Air-gap    │
            └───────────────┘   └───────────────┘
```

### 1.2 Key Architectural Decisions

| Decision | Choice | Rationale |
|----------|--------|-----------|
| **Architecture** | Modular Monolith | Simpler operations, transactional consistency, defer service extraction until proven need |
| **Database** | PostgreSQL (single schema + RLS initially) | ACID, rich types, RLS for defense-in-depth, mature ecosystem |
| **API** | Versioned REST/JSON + OpenAPI | Broad compatibility, explicit contracts, tooling support |
| **Auth** | OIDC/OAuth2 integration + local IdP with MFA | Standards-based, supports enterprise SSO, local fallback |
| **Background Jobs** | Transactional outbox + durable queue (pg-boss/BullMQ) | Reliability, exactly-once semantics, no separate message broker initially |
| **File Storage** | S3-compatible (cloud) / filesystem adapter (on-prem) | Portability, same interface |
| **Frontend** | Next.js App Router + React Server Components | SEO, performance, TypeScript, i18n/RTL support |

---

## 2. Technology Baseline (Pinned Versions)

| Component | Version | Notes |
|-----------|---------|-------|
| **Node.js** | 22.x LTS (current: 22.22.0) | Active LTS until 2027-10 |
| **TypeScript** | 5.x | Strict mode enabled |
| **Next.js** | 15.x (App Router) | React 19 compatible |
| **React** | 19.x | Server Components, Actions |
| **PostgreSQL** | 16.x or 17.x (to be pinned in ADR-001) | Current major; minor pinned per release |
| **Package Manager** | npm 10.x (or pnpm if approved) | Workspace support |
| **Migration Tool** | golang-migrate or Flyway | Versioned, reversible |
| **Testing** | Vitest (unit), Playwright (e2e), Testcontainers (integration) | Fast, TypeScript-native |
| **Lint/Format** | ESLint (typescript-eslint), Prettier, Husky | Pre-commit + CI gates |
| **Observability** | OpenTelemetry (logs, metrics, traces), Prometheus, Grafana | Vendor-neutral |
| **Secrets** | HashiCorp Vault / AWS Secrets Manager / Doppler | Never in repo |
| **Container** | Docker multi-stage builds | Dev/prod parity |

> **Note:** Exact minor versions will be pinned in `package.json` and `Dockerfile` after ADR-001 approval.

---

## 3. Module Architecture & Communication

### 3.1 Module Structure (per domain)

```
src/modules/<domain>/
├── domain/                 # Pure domain logic (no framework deps)
│   ├── aggregates/         # Aggregate roots, entities, value objects
│   ├── events/             # Domain events (internal)
│   ├── repositories/       # Repository interfaces (ports)
│   ├── services/           # Domain services
│   └── specifications/     # Business rules, invariants
├── application/            # Use cases, command/query handlers
│   ├── commands/           # Write operations
│   ├── queries/            # Read operations
│   ├── dtos/               # Data transfer objects
│   └── ports/              # Output ports (external dependencies)
├── infrastructure/         # Framework-specific implementations
│   ├── persistence/        # Repository implementations (Prisma/TypeORM/Kysely)
│   ├── messaging/          # Event publishers, consumers
│   ├── external/           # Third-party adapters
│   └── config/             # Module configuration
├── api/                    # HTTP layer (if module exposes endpoints)
│   ├── routes/             # Route definitions
│   ├── schemas/            # Zod/Valibot validation schemas
│   └── presenters/         # Response formatting
└── index.ts                # Public module contract (exports)
```

### 3.2 Module Communication Rules

| Pattern | When to Use | Implementation |
|---------|-------------|----------------|
| **Direct Call (Same Process)** | Synchronous, same transaction, high cohesion | Import module contract; use domain events for side effects |
| **Domain Event + Outbox** | Cross-module, eventual consistency, reliability | Emit to outbox table → background processor → consumers |
| **API Call** | External consumers, different deployment, auth boundary | Versioned REST endpoint; OpenAPI contract |
| **Query/Read Model** | Reporting, dashboards, cross-aggregate reads | Materialized views / read replicas / CQRS read models |

### 3.3 Forbidden Patterns

- ❌ Direct database access across module boundaries
- ❌ Shared mutable state between modules
- ❌ Circular module dependencies
- ❌ Operational modules writing to `journal_entry` / `journal_line` tables directly
- ❌ Skipping the Posting Service for financial events

---

## 4. Tenant & Legal Entity Isolation

### 4.1 Multi-Tenancy Model

```
TENANT (Commercial/Security Boundary)
├── Subscription, Plan, Entitlements
├── Platform Operators (no financial access)
└── LEGAL ENTITIES (Accounting/Statutory Boundary) — 1 to N per tenant
    ├── Chart of Accounts
    ├── Fiscal Calendar & Periods
    ├── Base Currency
    ├── Journals, Ledgers, Financial Statements
    ├── BRANCHES (Operational Dimension) — 0 to N per legal entity
    ├── DEPARTMENTS / COST CENTERS / PROFIT CENTERS (Analytical Dimensions)
    └── All transactional data (scoped to legal_entity_id + tenant_id)
```

### 4.2 Database-Level Isolation (RLS)

```sql
-- Example RLS policy for tenant isolation
CREATE POLICY tenant_isolation ON journal_entry
  USING (tenant_id = current_setting('app.current_tenant_id')::uuid);

-- Legal entity isolation (additional)
CREATE POLICY entity_isolation ON journal_entry
  USING (legal_entity_id = current_setting('app.current_entity_id')::uuid);

-- Combined: both must match
-- Application sets both settings per request via middleware
```

> **Defense in Depth:** RLS is *supplementary* to application-level authorization. The application **must** validate scope in services before queries. RLS protects against bugs in query construction.

### 4.3 Dedicated Deployment Options

| Model | Database | Use Case |
|-------|----------|----------|
| **Shared SaaS** | Shared cluster, shared schema, RLS | Cost-effective, most customers |
| **Dedicated Cloud** | Isolated database (or schema) per tenant | Contractual, regulatory, performance |
| **On-Premises** | Customer-managed PostgreSQL | Air-gap, data sovereignty, full control |

> Same application code and migration chain across all models. Differences only in deployment configuration and connection pooling.

---

## 5. Security Model

### 5.1 Authorization Architecture

```
┌─────────────────────────────────────────────────────────────────────────────┐
│                         AUTHORIZATION DECISION FLOW                         │
├─────────────────────────────────────────────────────────────────────────────┤
│                                                                             │
│  REQUEST                                                                    │
│    │                                                                        │
│    ▼                                                                        │
│  ┌──────────────────┐     ┌──────────────────┐     ┌──────────────────┐   │
│  │  Authentication  │────▶│  Tenant Scope    │────▶│  Entity Scope    │   │
│  │  (JWT/Session)   │     │  (tenant_id)     │     │  (legal_entity_id)│   │
│  └──────────────────┘     └──────────────────┘     └────────┬─────────┘   │
│                                                               │           │
│    ┌─────────────────────────────────────────────────────────┘           │
│    ▼                                                                        │
│  ┌──────────────────┐     ┌──────────────────┐     ┌──────────────────┐   │
│  │  Role/Permission │────▶│  Action Check    │────▶│  Record-Level    │   │
│  │  Resolution      │     │  (module:action) │     │  (ownership,     │   │
│  │  (membership)    │     │                  │     │   branch, dept)  │   │
│  └──────────────────┘     └──────────────────┘     └──────────────────┘   │
│                                                               │           │
│    ┌─────────────────────────────────────────────────────────┘           │
│    ▼                                                                        │
│  DECISION: ALLOW / DENY (with reason for audit)                           │
│                                                                             │
└─────────────────────────────────────────────────────────────────────────────┘
```

### 5.2 Permission Model

```
Permission = Action + Scope
Action:   create | read | update | delete | approve | post | reverse | export | configure
Scope:    tenant | legal_entity | branch | department | module | record_owner

Examples:
- accounting.journal.post@legal_entity:L123
- ap.invoice.approve@branch:B456
- payroll.employee.read_sensitive@record_owner:self
- platform.tenant.configure@tenant:T789
```

### 5.3 Security Requirements

| Requirement | Implementation |
|-------------|----------------|
| **Least Privilege** | Deny by default; explicit grants only |
| **Tenant Isolation** | Middleware validates `tenant_id` on every request; RLS as backup |
| **Entity Isolation** | Legal entity scope validated in domain services |
| **MFA** | TOTP + WebAuthn; required for finance/admin roles |
| **Session Management** | Short-lived access tokens (15m), refresh tokens (7d), revocation list |
| **Secrets** | External secret manager; never in code, config, or logs |
| **Encryption** | TLS 1.3 in transit; AES-256 at rest (infrastructure-managed) |
| **Audit** | Immutable audit log for all financial writes, approvals, sensitive reads |
| **Separation of Duties** | Configurable: e.g., invoice creator ≠ approver ≠ payer |

---

## 6. API Design

### 6.1 REST Conventions

| Aspect | Standard |
|--------|----------|
| **Versioning** | URL path: `/api/v1/...` |
| **Format** | JSON request/response; `application/json` |
| **Dates** | ISO 8601 UTC: `2026-12-06T14:30:00Z` |
| **Business Dates** | ISO 8601 date: `2026-12-06` |
| **Money** | `{ "amount": "1234.56", "currency": "USD" }` (string for precision) |
| **IDs** | UUID v7 (time-ordered) |
| **Pagination** | Cursor-based: `?cursor=...&limit=50` |
| **Filtering** | `?filter[field]=value` |
| **Sorting** | `?sort=field,-otherField` |
| **Errors** | RFC 7807 Problem Details |

### 6.2 Idempotency

All mutating endpoints (`POST`, `PUT`, `PATCH`, `DELETE`) require `Idempotency-Key` header (UUID v4/v7). Server stores key + response for 24h. Retries with same key return original response.

### 6.3 Key Endpoints (MVP-0)

| Module | Endpoints |
|--------|-----------|
| **Auth** | `POST /auth/login`, `POST /auth/refresh`, `POST /auth/mfa/challenge`, `POST /auth/logout` |
| **Tenants** | `GET /tenants/:id`, `POST /tenants`, `PATCH /tenants/:id` |
| **Legal Entities** | `GET /entities`, `POST /entities`, `GET /entities/:id`, `PATCH /entities/:id` |
| **Users** | `GET /users`, `POST /users`, `GET /users/:id`, `PATCH /users/:id` |
| **Roles/Permissions** | `GET /roles`, `POST /roles`, `GET /permissions` |
| **COA** | `GET /entities/:id/accounts`, `POST /entities/:id/accounts`, `GET /accounts/:id` |
| **Journals** | `POST /entities/:id/journals`, `GET /entities/:id/journals`, `POST /journals/:id/submit`, `POST /journals/:id/approve`, `POST /journals/:id/post`, `POST /journals/:id/reverse` |
| **Periods** | `GET /entities/:id/periods`, `POST /periods/:id/close`, `POST /periods/:id/reopen` |
| **Trial Balance** | `GET /entities/:id/reports/trial-balance` |
| **Financial Statements** | `GET /entities/:id/reports/balance-sheet`, `GET /entities/:id/reports/pnl` |

---

## 7. Background Processing & Outbox

### 7.1 Transactional Outbox Pattern

```sql
CREATE TABLE outbox_event (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  aggregate_type VARCHAR(100) NOT NULL,
  aggregate_id UUID NOT NULL,
  event_type VARCHAR(100) NOT NULL,
  payload JSONB NOT NULL,
  metadata JSONB DEFAULT '{}',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  published_at TIMESTAMPTZ,
  attempts INT NOT NULL DEFAULT 0,
  last_error TEXT
);

CREATE INDEX idx_outbox_unpublished ON outbox_event (created_at)
  WHERE published_at IS NULL;
```

**Flow:**
1. Domain operation creates event → writes to `outbox_event` in **same DB transaction**
2. Background poller (pg-boss/BullMQ worker) reads unpublished events
3. Publishes to message broker (or direct HTTP webhook) → marks `published_at`
4. Retry with exponential backoff; dead-letter after max attempts

### 7.2 Job Queue (pg-boss / BullMQ)

| Job Type | Priority | Retry | Idempotency |
|----------|----------|-------|-------------|
| Email/Notification | Low | 3x | Key-based |
| Document Generation | Medium | 3x | Key-based |
| Report Generation | Medium | 2x | Key-based |
| Import/Export | High | 3x | Key-based |
| Scheduled Tasks (depreciation, FX reval) | High | 1x | Deterministic |
| Posting Service (async fallback) | Critical | 5x | Event ID |

---

## 8. File Storage & Document Rendering

### 8.1 Storage Abstraction

```typescript
interface FileStorage {
  put(key: string, data: Buffer, metadata: FileMetadata): Promise<FileRef>;
  get(key: string): Promise<Readable>;
  delete(key: string): Promise<void>;
  signUrl(key: string, expiry: number): Promise<string>;
}

// Implementations:
// - S3Storage (cloud): AWS S3, MinIO, Cloudflare R2
// - FilesystemStorage (on-prem): local disk with configured root
// - AzureBlobStorage (if needed)
```

### 8.2 Document Rendering Pipeline

```
Template (HTML/Handlebars/React) + Data (JSON)
        │
        ▼
┌───────────────────┐
│  Renderer Service │  (Puppeteer/Playwright for PDF; React for HTML)
│  • i18n/RTL aware │
│  • Font loading   │
│  • Watermarks     │
└────────┬──────────┘
         │
         ▼
   PDF / HTML Output
         │
         ▼
   FileStorage.put() → Attachment Record
```

---

## 9. Observability

### 9.1 Three Pillars

| Pillar | Implementation |
|--------|----------------|
| **Logs** | Structured JSON (pino); correlation IDs; log levels; tenant/entity context |
| **Metrics** | Prometheus client; RED (Rate, Errors, Duration) per endpoint; business metrics (journals posted, invoices created) |
| **Traces** | OpenTelemetry; W3C traceparent; spans for DB, HTTP, queue, external calls |

### 9.2 Audit Logging (Separate from Observability)

```typescript
interface AuditEvent {
  id: UUID;
  timestamp: DateTime;           // UTC
  actor: { userId, type, ip? };
  action: string;                // e.g., "journal.post", "invoice.approve"
  subject: { type, id, tenantId, entityId? };
  before?: Record<string, any>;  // For updates
  after?: Record<string, any>;   // For creates/updates
  result: 'success' | 'failure';
  correlationId?: UUID;          // Links related events
  metadata?: Record<string, any>;
}
```

- Append-only table; never updated/deleted
- Retention: 7 years minimum (configurable per jurisdiction)
- Separate read path for compliance/auditors

---

## 10. Deployment Architecture

### 10.1 Cloud (SaaS)

```
┌─────────────────────────────────────────────────────────────────────────────┐
│                              CLOUD DEPLOYMENT                               │
├─────────────────────────────────────────────────────────────────────────────┤
│                                                                             │
│  ┌──────────┐    ┌──────────┐    ┌────────────────────────────────────┐   │
│  │   CDN    │───▶│   ALB    │───▶│  ECS Fargate / EKS (App + Workers) │   │
│  │ (CloudFront)│  │ (TLS, WAF)│   │  • Auto-scaling                    │   │
│  └──────────┘    └──────────┘    │  • Health checks                   │   │
│                                  │  • Rolling deployments             │   │
│                                  └──────────────┬─────────────────────┘   │
│                                                 │                         │
│                    ┌────────────────────────────┼────────────────────┐   │
│                    │                            │                    │   │
│              ┌─────▼─────┐              ┌──────▼──────┐       ┌─────▼─────┐│
│              │   RDS     │              │   ElastiCache│       │    S3     ││
│              │ PostgreSQL│              │   (Redis)    │       │  (Files)  ││
│              │  Multi-AZ │              │              │       │             ││
│              └───────────┘              └──────────────┘       └───────────┘│
│                                                                             │
│                    ┌────────────────────────────────────────────┐          │
│                    │         Observability Stack                │          │
│                    │  CloudWatch / Prometheus / Grafana / Loki  │          │
│                    └────────────────────────────────────────────┘          │
│                                                                             │
└─────────────────────────────────────────────────────────────────────────────┘
```

### 10.2 On-Premises

```
┌─────────────────────────────────────────────────────────────────────────────┐
│                           ON-PREMISES DEPLOYMENT                            │
├─────────────────────────────────────────────────────────────────────────────┤
│                                                                             │
│  Customer Network                                                           │
│  ┌─────────────────────────────────────────────────────────────────────┐   │
│  │  ┌──────────┐  ┌──────────┐  ┌─────────────────────────────────┐  │   │
│  │  │ Reverse  │──▶│  Docker  │──▶│  PostgreSQL (Customer Managed)  │  │   │
│  │  │ Proxy    │  │  Compose │  │  • Backup/Restore by Customer   │  │   │
│  │  │ (nginx/  │  │  / K3s   │  │  • TLS, Authentication          │  │   │
│  │  │  Traefik)│  │          │  │  • Sizing per Guidelines        │  │   │
│  │  └──────────┘  └──────────┘  └─────────────────────────────────┘  │   │
│  │         │            │                    │                       │   │
│  │         │      ┌─────▼─────┐       ┌─────▼─────┐                 │   │
│  │         │      │  Redis    │       │  Local    │                 │   │
│  │         │      │  (Queue/  │       │  Filesystem│                │   │
│  │         │      │   Cache)  │       │  (Files)  │                 │   │
│  │         │      └───────────┘       └───────────┘                 │   │
│  │         │                                                         │   │
│  │         ▼                                                         │   │
│  │  ┌─────────────────────────────────────────────────────────────┐  │   │
│  │  │  License/Entitlement Verification (offline-capable)        │  │   │
│  │  │  • Signed JWT with expiry; cached for grace period         │  │   │
│  │  │  • Phone-home only for updates (optional, configurable)    │  │   │
│  │  └─────────────────────────────────────────────────────────────┘  │   │
│  │                                                                     │   │
│  │  ┌─────────────────────────────────────────────────────────────┐  │   │
│  │  │  Support Bundle Generator (secrets redacted)               │  │   │
│  │  └─────────────────────────────────────────────────────────────┘  │   │
│  └─────────────────────────────────────────────────────────────────────┘   │
│                                                                             │
└─────────────────────────────────────────────────────────────────────────────┘
```

### 10.3 Configuration Strategy

```
config/
├── default.yaml           # Base configuration (committed)
├── cloud.yaml             # Cloud overrides (committed)
├── onprem.yaml            # On-prem overrides (committed)
├── local.yaml             # Developer overrides (gitignored)
└── secrets.yaml           # NEVER committed; injected at runtime
```

Environment-specific values via environment variables or secret manager. **No logic differences** between cloud/on-prem builds.

---

## 11. Architecture Decision Records (ADR Register)

| ADR | Title | Status | Decision |
|-----|-------|--------|----------|
| ADR-001 | Modular Monolith vs Services | **Accepted** | Modular monolith; extract services only when measured need |
| ADR-002 | API Framework & Validation | **Proposed** | Fastify + Zod (or Next.js API Routes + Valibot) — pending spike |
| ADR-003 | Tenant Isolation & RLS | **Accepted** | Shared schema + RLS (defense in depth); app-level scope enforcement mandatory |
| ADR-004 | Authentication / OIDC / MFA | **Proposed** | OIDC integration (Keycloak/Auth0) + local IdP fallback; TOTP + WebAuthn |
| ADR-005 | Background Jobs & Outbox | **Accepted** | Transactional outbox + pg-boss (PostgreSQL-based queue); no separate broker initially |
| ADR-006 | File Storage & Document Rendering | **Proposed** | S3-compatible interface; Puppeteer for PDF; React for HTML templates |
| ADR-007 | Cloud/On-Prem Packaging & Updates | **Proposed** | Same Docker image; config-driven; offline license JWT; signed releases |
| ADR-008 | Financial Decimal Precision & Currency | **Accepted** | PostgreSQL `numeric(19,4)` base; configurable precision; JS `decimal.js` |
| ADR-009 | Accounting Standards & Country Packs | **Accepted** | Configurable framework profiles; versioned country packs; no hard-coded rules |
| ADR-010 | Reporting & Consolidation Strategy | **Proposed** | CQRS read models for reporting; consolidation as separate reporting layer |
| ADR-011 | Audit Log Immutability & Retention | **Accepted** | Append-only table; 7-year default; cryptographic chaining (hash chain) |
| ADR-012 | Backup, Restore, RPO, RTO | **Proposed** | RPO: 15 min (cloud), 1 hr (on-prem); RTO: 1 hr (cloud), 4 hr (on-prem); tested quarterly |

> **Status Legend:** `Accepted` = approved baseline; `Proposed` = needs spike/review; `Superseded` = replaced; `Rejected` = not adopted.

---

## 12. Development Standards

### 12.1 Code Organization

```
impact-erp/
├── .github/workflows/       # CI/CD
├── docs/                    # Phase 0 + architecture docs
├── docker/
│   ├── Dockerfile.app       # Multi-stage build
│   ├── Dockerfile.worker    # Background worker
│   └── docker-compose.yml   # Local dev stack
├── packages/                # Shared packages (monorepo)
│   ├── tsconfig/            # Shared TypeScript config
│   ├── eslint-config/       # Shared ESLint config
│   ├── db/                  # Database client, migrations
│   ├── domain/              # Shared domain primitives (Money, Date, UUID, Result)
│   ├── api-contracts/       # OpenAPI/TypeScript shared contracts
│   └── ui/                  # Design system, components
├── apps/
│   ├── web/                 # Next.js frontend
│   └── api/                 # Backend (modular monolith)
├── tools/                   # CLI tools, generators
└── turbo.json               # Turborepo config (if monorepo)
```

### 12.2 Quality Gates (CI Pipeline)

```yaml
# Required gates (from 04_PHASE_0_DISCOVERY_AND_GATES.md §4.5)
stages:
  - lint: eslint + prettier --check
  - typecheck: tsc --noEmit
  - unit: vitest --coverage
  - boundary: madge --circular --extensions ts (enforce module boundaries)
  - integration: testcontainers + PostgreSQL (migrations + repos)
  - rls: dedicated tenant isolation test suite
  - accounting: property-based tests for journal invariants
  - contract: pact / openapi validation
  - build: docker build + next build
  - security: npm audit + dependency check + secret scan
  - migration: migrate up/down on test DB + data integrity
```

---

## 13. Open Technical Decisions

| # | Decision | Options | Recommendation | Status |
|---|----------|---------|----------------|--------|
| 1 | ORM / Query Builder | Prisma / Kysely / Drizzle / TypeORM | Kysely (type-safe, flexible, no magic) | ❓ Pending spike |
| 2 | API Framework | Fastify / Hono / Next.js API Routes | Fastify (performance, plugins) + Next.js BFF | ❓ Pending spike |
| 3 | Queue Implementation | pg-boss / BullMQ / River | pg-boss (PostgreSQL-native, simple) | ❓ Pending spike |
| 4 | Validation Library | Zod / Valibot / ArkType | Valibot (smaller, faster) | ❓ Pending spike |
| 5 | State Management (Frontend) | TanStack Query + React Server Components | RSC + TanStack Query for client state | ❓ Pending |
| 6 | PDF Generation | Puppeteer / Playwright / @react-pdf/renderer | Puppeteer (mature, RTL support) | ❓ Pending |
| 7 | i18n Library | next-intl / lingui / i18next | next-intl (Next.js native, RTL) | ❓ Pending |
| 8 | Form Library | React Hook Form + Zod / TanStack Form | React Hook Form + Valibot | ❓ Pending |
| 9 | Component Library | shadcn/ui / Radix / Headless UI / Custom | shadcn/ui (Radix-based, customizable) | ❓ Pending |
| 10 | Monorepo Tool | Turborepo / Nx / pnpm workspaces | Turborepo (fast, simple) | ❓ Pending |

---

*This architecture document is the Phase 0 baseline. ADRs in "Proposed" state require technical spikes and owner approval before Phase 1 implementation begins.*