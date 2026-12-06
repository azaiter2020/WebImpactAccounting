# 10_ADR_REGISTER.md — Impact Erp Architecture Decision Records

**Status:** Phase 0 register — decisions tracked from Proposed to Accepted/Rejected  
**Source:** `02_SOLUTION_ARCHITECTURE.md §2.13`, `03_SOLUTION_ARCHITECTURE.md §11`, Blueprint ADR-001 through ADR-012  
**Date:** 2026-12-06

---

## ADR Template

Each ADR follows this structure:

```markdown
## ADR-XXX: Title

**Status:** Proposed | Accepted | Rejected | Superseded  
**Date:** YYYY-MM-DD  
**Deciders:** [Roles/names]  
**Technical Lead:** [Name]  

### Context
What is the issue? What forces are at play?

### Decision
What did we decide? (One clear statement)

### Consequences
**Positive:**
- 
**Negative:**
- 
**Risks:**
- 
**Mitigations:**
- 

### Alternatives Considered
| Alternative | Pros | Cons | Why Rejected |
|-------------|------|------|--------------|
|             |      |      |              |

### Implementation Notes
Key technical details, migration path, timeline.

### Related ADRs
- ADR-XXX
```

---

## ADR Index

| ID | Title | Status | Date | Priority |
|----|-------|--------|------|----------|
| ADR-001 | Modular Monolith vs Services | **Accepted** | 2026-12-06 | 🔴 Critical |
| ADR-002 | API Framework & Validation Strategy | **Proposed** | 2026-12-06 | 🟠 High |
| ADR-003 | Tenant Isolation Model & RLS Implementation | **Accepted** | 2026-12-06 | 🔴 Critical |
| ADR-004 | Authentication/OIDC and MFA Strategy | **Proposed** | 2026-12-06 | 🟠 High |
| ADR-005 | Background Jobs & Transactional Outbox | **Accepted** | 2026-12-06 | 🟠 High |
| ADR-006 | File/Object Storage & Document Rendering | **Proposed** | 2026-12-06 | 🟡 Medium |
| ADR-007 | Cloud/On-Prem Packaging & Update Model | **Proposed** | 2026-12-06 | 🟠 High |
| ADR-008 | Financial Decimal Precision & Currency Model | **Accepted** | 2026-12-06 | 🔴 Critical |
| ADR-009 | Accounting Standards & Country-Pack Configuration | **Accepted** | 2026-12-06 | 🔴 Critical |
| ADR-010 | Reporting & Consolidation Strategy | **Proposed** | 2026-12-06 | 🟡 Medium |
| ADR-011 | Audit Log Immutability & Retention | **Accepted** | 2026-12-06 | 🟠 High |
| ADR-012 | Backup, Restore, RPO & RTO | **Proposed** | 2026-12-06 | 🟠 High |

---

## ADR-001: Modular Monolith vs Services

**Status:** **Accepted**  
**Date:** 2026-12-06  
**Deciders:** Technical Lead, Architecture Review Board  
**Technical Lead:** [Name]

### Context
Impact Erp is a new ERP product requiring multiple business domains (accounting, AR, AP, inventory, payroll, etc.). We must choose between:
- Microservices from day one
- Modular monolith with strict boundaries
- Pure monolith

Forces: Team size (small initially), operational simplicity, transactional consistency needs (financial postings), unknown scaling requirements, desire to extract services later if needed.

### Decision
**Start with a modular monolith:** Single deployable backend organized into strict business domains with clear internal contracts and independent module ownership. Extract services only when measured needs justify it (team scaling, independent deployability, different scaling profiles).

### Consequences
**Positive:**
- Simpler operations (one deploy, one database, one network)
- ACID transactions across domains (critical for accounting)
- Lower latency (in-process calls)
- Easier debugging and tracing
- Can extract services later with clear boundaries

**Negative:**
- All modules share process resources (memory, CPU)
- Single failure domain (mitigated by health checks, graceful degradation)
- Team scaling limited until extraction
- Technology lock-in within monolith (mitigated by module boundaries)

**Risks:**
- Boundary erosion over time → **Mitigation:** Architecture tests (Madge), code review gates, module ownership
- Premature service extraction → **Mitigation:** Require measured need (latency, team, scaling) documented

### Alternatives Considered

| Alternative | Pros | Cons | Why Rejected |
|-------------|------|------|--------------|
| Microservices from start | Independent scaling, team autonomy | Operational complexity, distributed transactions, eventual consistency unsuitable for GL | Team too small; financial consistency requires ACID |
| Pure monolith (no boundaries) | Simplest code | No path to extraction; coupling inevitable | Will become unmaintainable |
| Modular monolith | **Balanced** | Requires discipline | **Selected** |

### Implementation Notes
- Enforce module boundaries via `packages/modules/<domain>/` structure
- Internal communication: direct calls (sync) + domain events via outbox (async)
- Shared kernel: `packages/domain/` (Money, Date, UUID, Result types)
- API layer: Single Next.js API routes or Fastify server
- Database: Single PostgreSQL with schema-per-module (logical) + RLS

### Related ADRs
- ADR-003 (Tenant Isolation)
- ADR-005 (Background Jobs/Outbox)
- ADR-008 (Financial Precision)

---

## ADR-002: API Framework & Validation Strategy

**Status:** **Proposed**  
**Date:** 2026-12-06  
**Deciders:** Technical Lead, Backend Team  
**Technical Lead:** [Name]

### Context
Need to select API framework and validation approach for the modular monolith. Requirements: TypeScript-first, OpenAPI generation, performance, middleware ecosystem, validation integration.

### Decision (Proposed)
**Fastify + Zod/Valibot for validation, with OpenAPI auto-generation via `@fastify/swagger`.**  
Frontend uses Next.js App Router as BFF (Backend-for-Frontend) proxying to Fastify.

### Consequences
**Positive:**
- Fastify: High performance, great TypeScript support, plugin ecosystem
- Zod/Valibot: Schema-first validation, inference to TypeScript types
- OpenAPI: Auto-generated from validators; contract testing enabled
- Clear separation: Next.js (UI/SSR) → Fastify (API)

**Negative:**
- Two server processes in development (Next.js + Fastify)
- Additional operational component

**Risks:**
- Framework lock-in → **Mitigation:** Abstract behind module contracts; Fastify plugins standard

### Alternatives Considered

| Alternative | Pros | Cons | Why Not Selected (Yet) |
|-------------|------|------|------------------------|
| Next.js API Routes only | Single server, integrated | Limited middleware, performance ceiling, no OpenAPI gen | May suffice for MVP; spike needed |
| Hono | Lightweight, fast, Cloudflare-ready | Smaller ecosystem, less mature | Consider for edge/worker |
| NestJS | Opinionated, DI, decorators | Heavy, runtime overhead, decorator magic | Overkill for modular monolith |
| Express + tRPC | Type-safe RPC | Not REST; limited external integration | External APIs need REST |

### Implementation Notes
- Spike: Build minimal CRUD + OpenAPI + validation in both Next.js API Routes and Fastify
- Benchmark: throughput, latency, cold start, bundle size
- Decision by: 2026-12-20

### Related ADRs
- ADR-001 (Architecture)
- ADR-004 (Auth)

---

## ADR-003: Tenant Isolation Model & RLS Implementation

**Status:** **Accepted**  
**Date:** 2026-12-06  
**Deciders:** Technical Lead, Security Lead, DBA  
**Technical Lead:** [Name]

### Context
Multi-tenant SaaS requires strict data isolation. Options: separate databases, separate schemas, shared schema with Row-Level Security (RLS), application-level only.

### Decision
**Shared schema with PostgreSQL RLS as defense-in-depth, plus mandatory application-level scope enforcement.**

- Every tenant-scoped table has `tenant_id` column
- Every legal-entity-scoped table has `tenant_id` + `legal_entity_id`
- RLS policies enforce `tenant_id = current_setting('app.current_tenant_id')` and `legal_entity_id = current_setting('app.current_entity_id')`
- Application middleware sets these settings per request
- Application services **must** validate scope before queries (RLS is backup)

### Consequences
**Positive:**
- Cost-effective for shared SaaS (single database)
- Defense in depth: RLS catches application bugs
- Same code works for dedicated deployments (just disable RLS or use separate DB)
- PostgreSQL-native, performant

**Negative:**
- RLS adds query planning overhead (minimal with proper indexes)
- Application must correctly set context on every request
- Maintenance operations need `BYPASSRLS` role (audited)

**Risks:**
- Application bug skips context setting → **Mitigation:** Middleware enforces; integration tests verify
- RLS policy gaps → **Mitigation:** Migration checklist requires RLS on all tenant tables; automated test suite
- Superuser bypass → **Mitigation:** App role has `NOINHERIT NOBYPASSRLS`; maintenance uses separate role

### Alternatives Considered

| Alternative | Pros | Cons | Why Rejected |
|-------------|------|------|--------------|
| Separate database per tenant | Strongest isolation | Cost, operational complexity, migration overhead | Not default; offer as dedicated tier |
| Separate schema per tenant | Good isolation | Schema management, connection pooling complexity | Offer as option for dedicated cloud |
| Application-level only | Simpler DB | Single bug = data leak | **Never sufficient alone** |

### Implementation Notes
```sql
-- Migration template for every tenant table
ALTER TABLE journal_entry ENABLE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation ON journal_entry
  USING (tenant_id = current_setting('app.current_tenant_id')::uuid);

CREATE POLICY entity_isolation ON journal_entry
  USING (legal_entity_id = current_setting('app.current_entity_id')::uuid);

-- Application role
CREATE ROLE impact_erp_app NOINHERIT NOBYPASSRLS;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO impact_erp_app;
```

### Related ADRs
- ADR-001 (Architecture)
- ADR-004 (Auth - provides context)
- ADR-007 (Deployment - dedicated options)

---

## ADR-004: Authentication/OIDC and MFA Strategy

**Status:** **Proposed**  
**Date:** 2026-12-06  
**Deciders:** Technical Lead, Security Lead, Product Owner  
**Technical Lead:** [Name]

### Context
Need authentication supporting: enterprise SSO (OIDC/OAuth2), local accounts with MFA, platform operator separation, session management, token rotation.

### Decision (Proposed)
**Primary: OIDC/OAuth2 integration (Keycloak/Auth0/Azure AD) for enterprise customers. Fallback: Local identity provider with Argon2id password hashing, TOTP + WebAuthn MFA, short-lived JWT access tokens (15min) + rotating refresh tokens (7d) in HttpOnly cookies.**

### Consequences
**Positive:**
- Standards-based; enterprise-ready
- Local fallback for SMB/on-prem
- Strong MFA options (WebAuthn = phishing-resistant)
- Secure token storage (HttpOnly cookies, not localStorage)
- Platform operator separate realm/IdP

**Negative:**
- Two auth paths to maintain
- Keycloak/IdP operational overhead (if self-hosted)
- Token revocation requires distributed state (Redis)

**Risks:**
- OIDC configuration complexity → **Mitigation:** Documented templates per provider
- MFA recovery flows → **Mitigation:** Recovery codes + admin-assisted recovery (audited)

### Alternatives Considered

| Alternative | Pros | Cons | Why Not Selected |
|-------------|------|------|------------------|
| Auth0/Managed only | No ops | Vendor lock-in, cost at scale | Offer as option; self-hosted Keycloak for control |
| NextAuth.js only | Integrated with Next.js | Limited enterprise features, no IdP | Use as BFF adapter, not primary |
| Clerk/Stytch | Managed auth | Vendor lock-in, cost, data sovereignty | On-prem incompatible |

### Implementation Notes
- JWT claims: `sub` (userId), `tenant_id`, `entity_ids[]`, `roles[]`, `permissions[]`, `scope`
- Middleware validates JWT → resolves tenant/entity → sets RLS context
- Refresh token rotation: on use, issue new refresh + access; invalidate old
- Session store: Redis (cluster-ready) with TTL
- WebAuthn: `@simplewebauthn/server` + `@simplewebauthn/browser`

### Related ADRs
- ADR-002 (API Framework - auth middleware)
- ADR-003 (Tenant Isolation - context from auth)
- ADR-005 (Background Jobs - token refresh cleanup)

---

## ADR-005: Background Jobs & Transactional Outbox

**Status:** **Accepted**  
**Date:** 2026-12-06  
**Deciders:** Technical Lead, Backend Team  
**Technical Lead:** [Name]

### Context
Need reliable background processing for: email/notifications, document generation, report generation, imports/exports, scheduled tasks (depreciation, FX reval), webhook delivery. Must integrate with database transactions for reliability.

### Decision
**Transactional outbox pattern + pg-boss (PostgreSQL-based queue) for job processing. No separate message broker (Kafka/RabbitMQ) initially.**

- Domain operations write events to `outbox_event` table in **same DB transaction**
- pg-boss workers poll unpublished events → process → mark published
- Scheduled jobs (cron) also via pg-boss
- Retry with exponential backoff; dead-letter after max attempts

### Consequences
**Positive:**
- Exactly-once semantics (transactional outbox)
- No additional infrastructure (uses PostgreSQL)
- Simple operations (single DB)
- pg-boss: mature, TypeScript, supports cron, retries, priorities
- Same queue for events + scheduled jobs

**Negative:**
- Database load from polling (mitigated by long-poll/Listen/Notify)
- Single point of failure (DB) — acceptable for modular monolith
- Limited horizontal scaling of workers vs dedicated broker

**Risks:**
- Polling latency → **Mitigation:** pg-boss uses `LISTEN/NOTIFY` for instant wake-up
- Queue table bloat → **Mitigation:** Partition by date; archive published events

### Alternatives Considered

| Alternative | Pros | Cons | Why Rejected |
|-------------|------|------|--------------|
| Kafka/RabbitMQ | Scalable, durable, replay | Extra infrastructure, ops complexity, dual-write problem | Overkill for initial scale |
| BullMQ (Redis) | Fast, rich features | Redis + PostgreSQL = dual-write risk without outbox | Redis for cache only |
| Temporal/Orkes | Workflow orchestration | Heavy, new paradigm, overkill | Consider for complex sagas later |
| pg-boss only (no outbox) | Simpler | Dual-write: DB commit + queue publish can fail separately | **Outbox mandatory for financial events** |

### Implementation Notes
```sql
-- Outbox table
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
CREATE INDEX idx_outbox_unpublished ON outbox_event (created_at) WHERE published_at IS NULL;
```

```typescript
// pg-boss worker
const boss = new PgBoss(DATABASE_URL);
await boss.start();

boss.work('journal_posted', { teamSize: 4 }, async (job) => {
  const { journalId, legalEntityId } = job.data;
  await notificationService.sendJournalPosted(journalId);
  await reportingService.invalidateCache(legalEntityId);
  await webhookService.deliver('journal.posted', { journalId });
});
```

### Related ADRs
- ADR-001 (Architecture - module events)
- ADR-003 (Tenant Isolation - events carry tenant/entity)
- ADR-011 (Audit Log - outbox for audit events)

---

## ADR-006: File/Object Storage & Document Rendering

**Status:** **Proposed**  
**Date:** 2026-12-06  
**Deciders:** Technical Lead, Frontend Team, DevOps  
**Technical Lead:** [Name]

### Context
Need file storage for attachments, generated documents (PDF), templates. Must work cloud (S3) and on-prem (filesystem/MinIO). Document rendering requires RTL/Arabic support.

### Decision (Proposed)
**S3-compatible abstraction layer with two implementations: AWS S3 (cloud) and MinIO/filesystem (on-prem). Document rendering via Puppeteer (Chromium) for PDF with full RTL support; React templates for HTML.**

### Consequences
**Positive:**
- Portable across deployments
- S3 API is industry standard
- Puppeteer: mature, full Chrome rendering engine, excellent RTL/font support
- React templates: reusable, type-safe, component-based

**Negative:**
- Puppeteer adds Chromium dependency (~200MB image)
- Headless Chrome in containers needs `--no-sandbox` or proper setup
- Font licensing for Arabic fonts

**Risks:**
- PDF generation latency → **Mitigation:** Async via job queue; cache templates
- Font rendering differences → **Mitigation:** Embed Noto Sans Arabic / IBM Plex Sans Arabic in image

### Alternatives Considered

| Alternative | Pros | Cons | Why Not Selected |
|-------------|------|------|------------------|
| `@react-pdf/renderer` | Pure JS, no Chromium | Limited RTL, no CSS flex/grid, complex layouts hard | Insufficient for Arabic financial docs |
| `pdfkit` | Programmatic, fast | Manual layout, no HTML/CSS, RTL difficult | High development effort |
| `wkhtmltopdf` | Mature | Deprecated, Qt-based, limited modern CSS | Not maintained |
| Cloud-only (S3 + Lambda) | Serverless | On-prem incompatible | Must support on-prem |

### Implementation Notes
```typescript
// Storage abstraction
interface FileStorage {
  put(key: string, data: Buffer, meta: FileMeta): Promise<FileRef>;
  get(key: string): Promise<Readable>;
  delete(key: string): Promise<void>;
  signUrl(key: string, expirySec: number): Promise<string>;
}

// Implementations: S3Storage, MinIOStorage, FilesystemStorage

// PDF rendering
const browser = await puppeteer.launch({ args: ['--no-sandbox', '--disable-setuid-sandbox'] });
const page = await browser.newPage();
await page.setContent(html, { waitUntil: 'networkidle0' });
const pdf = await page.pdf({ format: 'A4', printBackground: true, margin: {...} });
```

### Related ADRs
- ADR-001 (Architecture - infrastructure adapters)
- ADR-007 (Deployment - cloud/on-prem storage)
- ADR-009 (Localization - RTL rendering)

---

## ADR-007: Cloud/On-Prem Packaging & Update Model

**Status:** **Proposed**  
**Date:** 2026-12-06  
**Deciders:** Technical Lead, Product Owner, DevOps  
**Technical Lead:** [Name]

### Context
Single product must deploy as: Shared SaaS, Dedicated Cloud, On-Premises. Same code, same migrations. Differences only in configuration and infrastructure adapters.

### Decision (Proposed)
**Single Docker image for all deployments. Configuration via layered YAML + environment variables + secret manager. On-prem: offline-capable license JWT with grace period. Updates: signed release bundles; customer-initiated for on-prem.**

### Consequences
**Positive:**
- No code divergence
- Same migration chain
- Tested once, deployed everywhere
- On-prem air-gap supported

**Negative:**
- Configuration complexity (managed via layering)
- License enforcement complexity
- On-prem upgrade burden on customer (mitigated by tooling)

**Risks:**
- Config drift → **Mitigation:** Config validation at startup; schema validation
- License bypass → **Mitigation:** Signed JWT; grace period only; phone-home optional
- Version skew → **Mitigation:** Migration compatibility checks; min version enforcement

### Alternatives Considered

| Alternative | Pros | Cons | Why Not Selected |
|-------------|------|------|------------------|
| Separate builds per deployment | Tailored | Divergence risk, testing burden | Violates "same product" principle |
| Feature flags for deployment | Dynamic | Runtime complexity, testing matrix | Config layers simpler |
| SaaS-only first | Simpler | On-prem retrofitting hard | On-prem required for MVP |

### Implementation Notes
```
config/
├── default.yaml          # Base (committed)
├── cloud.yaml            # Cloud overrides (committed)
├── onprem.yaml           # On-prem overrides (committed)
├── local.yaml            # Developer (gitignored)
└── secrets.yaml          # NEVER committed; injected
```

```yaml
# License JWT (offline validation)
{
  "iss": "impact-erp-licensing",
  "sub": "tenant-uuid",
  "exp": 1767225600,
  "scope": { "modules": [...], "max_users": 50, "max_entities": 5 }
}
# RS256 signed; public key embedded in app; 30-day grace after expiry
```

### Related ADRs
- ADR-001 (Architecture)
- ADR-003 (Tenant Isolation - dedicated options)
- ADR-006 (Storage Abstraction)
- ADR-012 (Backup/Restore - on-prem tooling)

---

## ADR-008: Financial Decimal Precision & Currency Model

**Status:** **Accepted**  
**Date:** 2026-12-06  
**Deciders:** Technical Lead, Accounting Lead  
**Technical Lead:** [Name]

### Context
Financial amounts must use exact decimal arithmetic. No binary floating-point (JavaScript `number`, SQL `real`/`double precision`). Need precision policy for functional and transaction currencies.

### Decision
**PostgreSQL `numeric(19,4)` for functional currency amounts. JavaScript `decimal.js` (or `big.js`) for application-layer arithmetic. Transaction currency precision per ISO 4217 minor units + 2 buffer digits. Rounding mode: `HALF_UP` (configurable per currency).**

### Consequences
**Positive:**
- Exact arithmetic; no floating-point errors
- `numeric(19,4)` supports up to 999 trillion with 4 decimals
- 4 decimals handles LBP (high inflation) and crypto (8 decimals via buffer)
- `decimal.js` is mature, fast, TypeScript-friendly

**Negative:**
- `numeric` slower than `integer` (negligible for OLTP)
- Application must never use `number` for money (enforced by TypeScript brand types)
- Storage overhead (acceptable)

**Risks:**
- Developer accidentally uses `number` → **Mitigation:** `Money` branded type; ESLint rule; code review
- Precision loss on conversion → **Mitigation:** Explicit rounding policy; property tests

### Alternatives Considered

| Alternative | Pros | Cons | Why Rejected |
|-------------|------|------|--------------|
| `numeric(19,6)` | More precision | Overkill; 4 decimals standard for accounting | 4 decimals sufficient (LBP hyperinflation handled by revaluation) |
| Integer (minor units) | Fast, exact | Complex for multi-currency; crypto needs 8 decimals | `numeric` handles all |
| `decimal128` (Mongo) | Native decimal | Not PostgreSQL | Wrong database |
| Custom fixed-point | Control | Reinventing wheel; `decimal.js` battle-tested | Unnecessary |

### Implementation Notes
```typescript
// Branded type (packages/domain/src/money.ts)
declare const _brand: unique symbol;
export type Money = number & { readonly [_brand]: 'Money' };

export const Money = {
  fromDecimal: (d: Decimal): Money => d.toNumber() as Money,
  toDecimal: (m: Money): Decimal => new Decimal(m),
  add: (a: Money, b: Money): Money => Money.fromDecimal(Money.toDecimal(a).plus(Money.toDecimal(b))),
  // ... sub, mul, div, cmp
};

// PostgreSQL: numeric(19,4) for functional; numeric(19,6) for transaction
// JS: decimal.js with precision 28, rounding HALF_UP
```

### Related ADRs
- ADR-001 (Architecture)
- ADR-009 (Accounting Standards - precision per framework)
- ADR-003 (Tenant Isolation - precision per entity)

---

## ADR-009: Accounting Standards & Country-Pack Configuration

**Status:** **Accepted**  
**Date:** 2026-12-06  
**Deciders:** Technical Lead, Accounting Lead, Legal/Compliance  
**Technical Lead:** [Name]

### Context
Product must support IFRS, IFRS for SMEs, local GAAP (Lebanon first) without hard-coding rules. Country packs must be versioned, configurable, professionally validated.

### Decision
**Configurable framework profiles + versioned country packs as separate modules/configuration bundles. No hard-coded Lebanese tax/payroll rules. Professional sign-off required for each country pack version.**

- Framework profile: policies, mappings, disclosures, edition/version
- Country pack: tax codes, rates, rules, forms, filing calendar, test cases
- Both effective-dated; historical calculations preserve applied version
- IFRS content: implement from approved specs; no copyrighted text embedded

### Consequences
**Positive:**
- No compliance claims without validation
- Extensible to new countries/frameworks
- Versioned rules preserve audit trail
- Professional review gate enforced

**Negative:**
- Configuration complexity
- Requires professional engagement per country
- Runtime rule resolution overhead

**Risks:**
- Incorrect configuration → **Mitigation:** Test cases bundled with country pack; CI validation
- Regulatory changes → **Mitigation:** Effective-dated rules; patch versions; automated notifications

### Alternatives Considered

| Alternative | Pros | Cons | Why Rejected |
|-------------|------|------|--------------|
| Hard-coded Lebanon rules | Simple | Violates independence; unmaintainable; compliance risk | Explicitly forbidden by Blueprint |
| Single "IFRS mode" | Simple | No policy choices; no local GAAP | Real world needs options |
| External rule engine (Drools) | Powerful | Heavy, new language, overkill | Configuration-driven sufficient |

### Implementation Notes
```typescript
// Country pack structure
localization/lebanon/
├── config/
│   ├── vat-rates.yaml
│   ├── withholding-rates.yaml
│   ├── nssf-rates.yaml
│   ├── payroll-tax-brackets.yaml
│   ├── fx-rate-sources.yaml      // PROFESSIONALLY APPROVED
│   ├── coa-template.yaml
│   ├── invoice-rules.yaml
│   └── filing-calendar.yaml
├── rules/
│   ├── vat-determination.ts
│   ├── withholding-determination.ts
│   ├── payroll-calculation.ts    // EXTERNAL VALIDATION REQUIRED
│   └── fx-revaluation.ts         // PROFESSIONAL POLICY REQUIRED
├── forms/ (TVA-1, TVA-2, CIT, WHT, NSSF)
├── reports/ (VAT, Tax, Payroll register)
└── test-cases/ (approved scenarios)
```

### Related ADRs
- ADR-008 (Precision - per framework)
- ADR-003 (Tenant Isolation - packs per entity)
- ADR-005 (Outbox - pack version in events)

---

## ADR-010: Reporting & Consolidation Strategy

**Status:** **Proposed**  
**Date:** 2026-12-06  
**Deciders:** Technical Lead, Accounting Lead, BI Lead  
**Technical Lead:** [Name]

### Context
Reporting needs: operational (real-time), financial (ledger-based, reproducible), consolidation (group-level, eliminations). Must not mutate source entity ledgers.

### Decision (Proposed)
**CQRS read models for reporting. Consolidation as separate reporting layer with: group structure, ownership %, account mapping to group COA, currency translation, intercompany matching, elimination journals (stored separately), NCI calculation. Source entity ledgers never modified.**

### Consequences
**Positive:**
- Operational reports: fast, from read models
- Financial reports: reproducible, traceable to GL
- Consolidation: isolated, auditable, non-destructive
- Supports multiple consolidation scenarios (different ownership %)

**Negative:**
- Read model maintenance (sync lag)
- Consolidation complexity (separate pipeline)
- Storage for elimination journals

**Risks:**
- Read model drift → **Mitigation:** Event-driven sync; reconciliation jobs; checksums
- Consolidation performance → **Mitigation:** Pre-aggregated cubes; incremental

### Alternatives Considered

| Alternative | Pros | Cons | Why Not Selected |
|-------------|------|------|------------------|
| Direct queries on GL | Simple, real-time | Slow for complex reports; no isolation | Not scalable |
| Materialized views in same DB | ACID, simple | Locks, storage, limited flexibility | CQRS more flexible |
| Separate data warehouse | Scale, BI tools | Extra infra, sync complexity | Overkill for MVP |
| Consolidation mutates entity | Simple | Violates entity autonomy; audit nightmare | **Forbidden** |

### Implementation Notes
```typescript
// Consolidation engine (separate module)
interface ConsolidationRun {
  groupId: UUID;
  periodId: UUID;
  reportingCurrency: CurrencyCode;
  method: 'CURRENT_RATE' | 'TEMPORAL' | 'HYBRID';
  eliminations: EliminationJournal[];  // Stored in consolidation schema
  nciCalculation: NCICalculation;
  status: 'DRAFT' | 'APPROVED' | 'PUBLISHED';
}

// Read model sync (event-driven)
eventBus.on('journal_posted', async (event) => {
  await reportingDB.updateAccountBalance(event.legalEntityId, event.accountId, event.delta);
  await reportingDB.updateSubledgerBalance(event.legalEntityId, event.dimension, event.delta);
});
```

### Related ADRs
- ADR-001 (Architecture)
- ADR-005 (Outbox - event-driven sync)
- ADR-009 (Framework - presentation mappings)

---

## ADR-011: Audit Log Immutability & Retention

**Status:** **Accepted**  
**Date:** 2026-12-06  
**Deciders:** Technical Lead, Security Lead, Compliance  
**Technical Lead:** [Name]

### Context
Financial regulations require immutable audit trails. Lebanon: 10-year retention for tax/accounting. Need tamper-evidence, query performance, retention automation.

### Decision
**Append-only `audit_event` table with hash chaining (SHA-256). Cryptographic hash of each row includes previous row's hash. Retention: 7 years default, 10 years for Lebanon (configurable per jurisdiction). Separate read path for auditors.**

### Consequences
**Positive:**
- Tamper-evident (hash chain)
- Append-only (no UPDATE/DELETE)
- Performant queries (indexed by tenant, entity, time, actor)
- Configurable retention per jurisdiction

**Negative:**
- Storage growth (mitigated by partitioning, compression)
- Hash verification on read (optional, for high-value audits)
- No GDPR "right to erasure" for audit events (legal basis: legal obligation)

**Risks:**
- Hash chain break on partition maintenance → **Mitigation:** Recompute chain during maintenance window
- Storage cost → **Mitigation:** Tier to cold storage after 2 years; columnar compression

### Alternatives Considered

| Alternative | Pros | Cons | Why Rejected |
|-------------|------|------|--------------|
| Blockchain/ledger | Tamper-proof | Overkill, complexity, performance | Hash chain sufficient |
| WORM storage | Hardware-enforced | Vendor lock-in, cost | Application-level sufficient |
| No hash chain | Simpler | No tamper evidence | Regulatory requirement |

### Implementation Notes
```sql
CREATE TABLE audit_event (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  timestamp TIMESTAMPTZ NOT NULL DEFAULT now(),
  correlation_id UUID,
  actor_type VARCHAR(20) NOT NULL,  -- USER, SYSTEM, API_KEY, PLATFORM_OP
  actor_id UUID,
  actor_ip INET,
  action VARCHAR(100) NOT NULL,
  subject_type VARCHAR(100) NOT NULL,
  subject_id UUID,
  tenant_id UUID NOT NULL,
  legal_entity_id UUID,
  before_state JSONB,
  after_state JSONB,
  result VARCHAR(20) NOT NULL,  -- SUCCESS, FAILURE, DENIED
  metadata JSONB DEFAULT '{}',
  previous_hash BYTEA,           -- SHA-256 of previous row
  row_hash BYTEA NOT NULL        -- SHA-256 of this row (excl. row_hash)
);

-- Partition by tenant_id + time (monthly)
CREATE TABLE audit_event_2026_12 PARTITION OF audit_event
  FOR VALUES FROM ('2026-12-01') TO ('2027-01-01');
```

```typescript
// Hash computation (application-layer for audit)
function computeRowHash(row: AuditEventRow, previousHash: Buffer): Buffer {
  const data = Buffer.concat([
    Buffer.from(row.id),
    Buffer.from(row.timestamp.toISOString()),
    Buffer.from(row.actor_type),
    Buffer.from(row.actor_id?.toString() || ''),
    Buffer.from(row.action),
    Buffer.from(row.subject_type),
    Buffer.from(row.subject_id?.toString() || ''),
    Buffer.from(row.tenant_id.toString()),
    Buffer.from(row.legal_entity_id?.toString() || ''),
    JSON.stringify(row.before_state),
    JSON.stringify(row.after_state),
    Buffer.from(row.result),
    previousHash,
  ]);
  return crypto.createHash('sha256').update(data).digest();
}
```

### Related ADRs
- ADR-003 (Tenant Isolation - audit scoped)
- ADR-005 (Outbox - audit events via outbox)
- ADR-012 (Backup - audit log included)

---

## ADR-012: Backup, Restore, RPO & RTO

**Status:** **Proposed**  
**Date:** 2026-12-06  
**Deciders:** Technical Lead, DevOps, Product Owner  
**Technical Lead:** [Name]

### Context
Need defined backup/restore strategy with measurable RPO/RTO for each deployment tier. Must support PITR, tenant-level restore, and disaster recovery.

### Decision (Proposed)
**Continuous WAL archiving (pgBackRest) to S3 for PITR (RPO < 1 min). Daily logical backups (pg_dump) for tenant/entity restore (RPO 24h). On-prem: customer-managed with provided tooling. DR: cross-region read replica (pilot light). Quarterly restore rehearsals for release candidates.**

### Consequences
**Positive:**
- PITR for any point in time
- Tenant/entity granular restore
- Same tooling cloud/on-prem (pgBackRest)
- Tested restore procedures

**Negative:**
- WAL storage cost (mitigated by compression, retention)
- Logical backup time at scale (parallel pg_dump)
- On-prem customer responsibility (mitigated by automation + docs)

**Risks:**
- Backup corruption → **Mitigation:** Checksums; restore verification; multiple copies
- Restore time at scale → **Mitigation:** Parallel restore; read replica promotion for DR
- On-prem neglect → **Mitigation:** Automated backup health alerts; support bundle includes backup status

### Alternatives Considered

| Alternative | Pros | Cons | Why Not Selected |
|-------------|------|------|------------------|
| AWS RDS snapshots only | Managed | No PITR granularity; no tenant-level; vendor lock-in | Insufficient |
| WAL-G | Simpler | Less features than pgBackRest | pgBackRest more mature |
| Application-level backup | Portable | Misses transactional consistency | DB-level required |

### Implementation Notes
```yaml
# pgBackRest config (cloud)
pgbackrest:
  repo1-type: s3
  repo1-s3-bucket: impact-erp-backups-prod
  repo1-retention-full: 30
  repo1-retention-diff: 7
  repo1-retention-archive: 30
  repo1-compress-type: zst
  backup-standby: y
  delta: y

# Restore rehearsal (CI for release candidates)
restore_rehearsal:
  schedule: "on release candidate"
  steps:
    - create test cluster from latest backup
    - run PITR to random timestamp
    - validate row counts, checksums, RLS policies
    - run integration test suite
    - destroy test cluster
```

| Deployment Tier | RPO | RTO | Backup Method | Test Frequency |
|-----------------|-----|-----|---------------|----------------|
| Shared SaaS (Prod) | 15 min | 1 hour | WAL + daily logical | Monthly |
| Dedicated Cloud | 15 min | 2 hours | WAL + daily logical | Quarterly |
| On-Premises | 1 hour (config) | 4 hours (customer) | Customer + tooling | Quarterly (customer) |

### Related ADRs
- ADR-007 (Deployment - on-prem backup tooling)
- ADR-011 (Audit Log - included in backup)
- ADR-005 (Outbox - events replayable from backup)

---

## Decision Log Summary

| ADR | Status | Next Action | Owner | Target Date |
|-----|--------|-------------|-------|-------------|
| ADR-001 | Accepted | Implement module boundaries | Tech Lead | 2026-12-15 |
| ADR-002 | Proposed | Spike: Fastify vs Next.js API | Backend Lead | 2026-12-20 |
| ADR-003 | Accepted | Implement RLS migration template | DBA | 2026-12-15 |
| ADR-004 | Proposed | Evaluate Keycloak vs Auth0 | Security Lead | 2026-12-20 |
| ADR-005 | Accepted | Implement outbox + pg-boss | Backend Lead | 2026-12-15 |
| ADR-006 | Proposed | Spike: Puppeteer vs @react-pdf | Frontend Lead | 2026-12-20 |
| ADR-007 | Proposed | Define config layering schema | DevOps | 2026-12-20 |
| ADR-008 | Accepted | Implement Money branded type | Tech Lead | 2026-12-15 |
| ADR-009 | Accepted | Design country pack structure | Accounting Lead | 2026-12-15 |
| ADR-010 | Proposed | Design read model sync | BI Lead | 2026-12-20 |
| ADR-011 | Accepted | Implement audit_event table | Backend Lead | 2026-12-15 |
| ADR-012 | Proposed | Select pgBackRest config | DevOps | 2026-12-20 |

---

*All ADRs in "Proposed" state require technical spike completion and explicit owner approval before moving to "Accepted" and Phase 1 implementation.*