# 03_ADR_STATUS.md — Impact Erp Phase 1 ADR Implementation Status

**Status:** Phase 1 living document  
**Source:** Phase 0 ADR register, Phase 1 implementation plan  
**Date:** 2026-12-06  
**Updated:** Per ADR decision / sprint boundary

---

## 1. ADR Status Summary

| ADR | Title | Phase 0 Status | Phase 1 Status | Sprint | Implementation Complete | Decision Document |
|-----|-------|----------------|----------------|--------|------------------------|-------------------|
| ADR-001 | Modular Monolith vs Services | ✅ Accepted | ✅ **IMPLEMENTED** | 0 | Module structure, shared kernel | This doc |
| ADR-002 | API Framework & Validation | 🟡 Proposed | 🔴 **SPIKE NEEDED** | 1 | — | Pending |
| ADR-003 | Tenant Isolation & RLS | ✅ Accepted | 🟡 **SPECIFIED** | 1-2 | — | This doc |
| ADR-004 | Authentication/OIDC/MFA | 🟡 Proposed | 🔴 **SPIKE NEEDED** | 1-2 | — | Pending |
| ADR-005 | Background Jobs & Outbox | ✅ Accepted | 🟡 **SPECIFIED** | 1,3 | — | This doc |
| ADR-006 | File Storage & Document Rendering | 🟡 Proposed | 🔴 **SPIKE NEEDED** | 3-4 | — | Pending |
| ADR-007 | Cloud/On-Prem Packaging | 🟡 Proposed | 🟡 **SPECIFIED** | 4 | — | This doc |
| ADR-008 | Financial Decimal Precision | ✅ Accepted | 🟡 **SPECIFIED** | 0-1 | — | This doc |
| ADR-009 | Accounting Standards & Country Packs | ✅ Accepted | 🟡 **SPECIFIED** | 1-3 | — | This doc |
| ADR-010 | Reporting & Consolidation | 🟡 Proposed | ⏳ **LATER** | MVP-3+ | — | N/A |
| ADR-011 | Audit Log Immutability | ✅ Accepted | 🟡 **SPECIFIED** | 2 | — | This doc |
| ADR-012 | Backup, Restore, RPO, RTO | 🟡 Proposed | 🟡 **SPECIFIED** | 4 | — | This doc |

### 1.1 What the code does today (checked 2026-12-26)

The table above is the Phase 1 plan and is left as it was. The decision states (Proposed or Accepted) are the team's to change; this list only says what the code on `feat/ui-refresh` already does, so the spikes and reviews can start from it.

| ADR | In the code | Where to look | Still open |
|-----|-------------|---------------|------------|
| ADR-001 | Modular monolith, one module per domain; the boundary check keeps packages off apps and the web off the database | `apps/api/src/modules/*`, `scripts/check-boundaries.mjs` | — |
| ADR-002 | Fastify with zod request schemas | `apps/api/src/app.ts`, `utils/request-validation.ts` | Spike TS-001 not run; the ADR is still Proposed |
| ADR-003 | Row-level security on tenant tables, cross-company checks in services and triggers, tested | `tenant-isolation.test.ts`, `cross-company.test.ts`, migration `20261211120000` | Entity-scoped roles (T-030) |
| ADR-004 | Local identity: Argon2id passwords, JWT access tokens with a refresh token in an HttpOnly cookie, TOTP and WebAuthn second factors | `modules/identity`, `utils/totp.ts`, `identity/webauthn.ts` | Spike TS-002 not run; no OIDC; break-glass (T-031) |
| ADR-005 | pg-boss jobs; business events written to `outbox_event` in the same transaction and delivered to webhooks; an email outbox | `plugins/queue.ts`, `consolidation-reporting-integrations/webhooks.ts`, `notifications/email-outbox.ts` | — |
| ADR-006 | Attached files in a local store or an S3-compatible store behind one interface; printable pages in the browser | `services/file-storage.ts`, `services/s3-storage.ts`, `apps/web/src/app/**/print` | No PDF service (Puppeteer needs package approval); live MinIO check not done |
| ADR-007 | Three images (API, worker, web) and compose files | `docker/Dockerfile.*`, `docker-compose.yml` | On-premise packaging not written |
| ADR-008 | Decimal `Money` (half-up, 4 places, NUMERIC(19,4)); amounts may travel as decimal strings | `packages/domain`, `apps/api/src/utils/decimal.ts` | G-14 notes in the task register |
| ADR-009 | A draft Lebanese chart-of-accounts template | `modules/accounting/coa-templates.ts` | PD-006: the template awaits the professional review |
| ADR-010 | Trial balance, the four statements with saved reproducible runs, key ratios, scheduled reports; consolidation groups and eliminations | `consolidation-reporting-integrations`, `apps/web/src/app/reports` | Consolidation runs compute nothing yet (G-28); no dashboard engine |
| ADR-011 | Database triggers write an audit event for every change to business tables, hash-chained | migration `20261207110100`, audit tests | Retention period awaits a decision |
| ADR-012 | A backup and restore rehearsal (pg_dump and restore, with checks), run in CI | `scripts/backup-restore-rehearsal.sh` | No pgBackRest or point-in-time recovery |

---

## 2. ADR-001: Modular Monolith — IMPLEMENTED

### Decision
Start with a modular monolith; extract services only when measured needs justify it.

### Implementation Evidence
| Component | Location | Status |
|-----------|----------|--------|
| Module structure | `src/modules/<domain>/` | ✅ Created |
| Shared domain kernel | `packages/domain/` | ✅ Created |
| API layer | `apps/api/` (Fastify) / `apps/web/` (Next.js BFF) | 🟡 Pending ADR-002 |
| Database | Single PostgreSQL + RLS | 🟡 Pending migrations |
| Module boundaries | Madge architecture tests | 🟡 Pending config |

### Module Inventory (19 domains)
| Module | Path | Status |
|--------|------|--------|
| Platform | `src/modules/platform/` | 🟡 Planned |
| Organization | `src/modules/organization/` | 🟡 Planned |
| Identity & Access | `src/modules/identity/` | 🟡 Planned |
| Master Data | `src/modules/masterdata/` | 🟡 Planned |
| Accounting (Core) | `src/modules/accounting/` | 🟡 Planned |
| AR | `src/modules/ar/` | ⏳ MVP-1 |
| AP | `src/modules/ap/` | ⏳ MVP-1 |
| Treasury | `src/modules/treasury/` | ⏳ MVP-1 |
| Sales/Procurement | `src/modules/sales/`, `src/modules/procurement/` | ⏳ MVP-2 |
| Inventory | `src/modules/inventory/` | ⏳ MVP-2 |
| Assets | `src/modules/assets/` | ⏳ MVP-3 |
| Payroll | `src/modules/payroll/` | ⏳ MVP-3 |
| Tax & Localization | `src/modules/tax/` | ⏳ MVP-3 |
| Projects & Costing | `src/modules/projects/` | ⏳ MVP-3 |
| Budgeting | `src/modules/budgeting/` | ⏳ MVP-3 |
| Reporting | `src/modules/reporting/` | 🟡 Planned |
| Workflow & Notifications | `src/modules/workflow/` | 🟡 Planned |
| Documents | `src/modules/documents/` | 🟡 Planned |
| Audit & Observability | `src/modules/audit/`, `src/modules/observability/` | 🟡 Planned |
| Integration | `src/modules/integration/` | 🟡 Planned |

---

## 3. ADR-002: API Framework — SPIKE REQUIRED

### Decision (Proposed)
**Fastify + Zod/Valibot** for validation, OpenAPI via `@fastify/swagger`. Next.js as BFF.

### Spike Plan (TS-001)
| Criterion | Fastify + Zod | Next.js API Routes + Valibot | Hono |
|-----------|---------------|------------------------------|------|
| TypeScript support | ✅ Excellent | ✅ Excellent | ✅ Excellent |
| OpenAPI generation | ✅ `@fastify/swagger` | ❌ Manual/limited | ✅ Built-in |
| Validation performance | ✅ Zod/Valibot fast | ✅ Valibot fast | ✅ Built-in fast |
| Middleware ecosystem | ✅ Rich | ✅ Next.js middleware | ✅ Growing |
| Cold start | ✅ Good | ✅ Good (edge) | ✅ Excellent |
| Bundle size | Medium | Large (Next.js) | ✅ Small |
| Team familiarity | Medium | High | Low |

### Spike Deliverables
- [ ] Benchmark: throughput, latency, cold start
- [ ] Proof-of-concept: CRUD + OpenAPI + validation
- [ ] Decision document with recommendation
- [ ] ADR-002 status → **Accepted** or **Rejected**

### Target Decision Date: Sprint 1 start

---

## 4. ADR-003: Tenant Isolation & RLS — SPECIFIED

### Decision
Shared schema with PostgreSQL RLS as defense-in-depth, plus mandatory application-level scope enforcement.

### Implementation Specification

#### 4.1 RLS Policy Template (Applied to ALL tenant-scoped tables)
```sql
-- Enable RLS
ALTER TABLE <table_name> ENABLE ROW LEVEL SECURITY;

-- Tenant isolation
CREATE POLICY tenant_isolation ON <table_name>
  USING (tenant_id = current_setting('app.current_tenant_id')::uuid);

-- Legal entity isolation (where applicable)
CREATE POLICY entity_isolation ON <table_name>
  USING (legal_entity_id = current_setting('app.current_entity_id')::uuid);
```

#### 4.2 Tables Requiring RLS
| Table | Tenant Scoped | Entity Scoped | Notes |
|-------|---------------|---------------|-------|
| `journal_header` | ✅ | ✅ | Core accounting |
| `journal_line` | ✅ | ✅ | Via journal_header |
| `account` | ✅ | ✅ | COA |
| `chart_of_accounts` | ✅ | ✅ | |
| `period` | ✅ | ✅ | |
| `fiscal_calendar` | ✅ | ✅ | |
| `customer` | ✅ | ✅ | AR |
| `supplier` | ✅ | ✅ | AP |
| `item` | ✅ | ✅ | Inventory |
| `employee` | ✅ | ✅ | Payroll |
| `warehouse` | ✅ | ✅ | Inventory |
| `cashbox` | ✅ | ✅ | Treasury |
| `bank_account` | ✅ | ✅ | Treasury |
| `asset` | ✅ | ✅ | Assets |
| `project` | ✅ | ✅ | Projects |
| `budget` | ✅ | ✅ | Budgeting |
| `tax_code` | ✅ | ✅ | Tax |
| `posting_rule` | ✅ | ✅ | Accounting |
| `audit_event` | ✅ | ✅ | Audit |
| `attachment` | ✅ | ✅ | Documents |
| `user_membership` | ✅ | ❌ | Platform-level |

#### 4.3 Application Middleware (Required on EVERY request)
```typescript
// middleware/tenant-context.ts
export async function tenantContextMiddleware(req, res, next) {
  const { tenantId, entityId, userId } = extractFromJWT(req);
  
  // Validate membership + entity access
  await validateTenantAccess(userId, tenantId);
  if (entityId) await validateEntityAccess(userId, tenantId, entityId);
  
  // Set RLS context (PostgreSQL session variables)
  await db.query(`SET LOCAL app.current_tenant_id = $1`, [tenantId]);
  if (entityId) {
    await db.query(`SET LOCAL app.current_entity_id = $1`, [entityId]);
  }
  await db.query(`SET LOCAL app.current_user_id = $1`, [userId]);
  
  next();
}
```

#### 4.4 Application Role (No BYPASSRLS)
```sql
CREATE ROLE impact_erp_app NOINHERIT NOBYPASSRLS;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO impact_erp_app;

-- Maintenance role (audited, time-limited)
CREATE ROLE impact_erp_maintenance BYPASSRLS;
-- Granted only via break-glass procedure
```

#### 4.5 Negative Test Coverage (F-36)
| Test Case | Expected |
|-----------|----------|
| Cross-tenant read | 0 rows / 403 |
| Cross-entity read | 0 rows / 403 |
| No RLS context | 0 rows |
| SQL injection in tenant_id | 0 rows / 403 |
| Platform operator financial access | 403 |

---

## 5. ADR-004: Authentication/OIDC/MFA — SPIKE REQUIRED

### Decision (Proposed)
Primary: OIDC/OAuth2 (Keycloak/Auth0/Azure AD). Fallback: Local IdP with Argon2id, TOTP + WebAuthn, JWT (15m) + rotating refresh (7d, HttpOnly).

### Spike Plan (TS-002)
| Criterion | Keycloak (Self-hosted) | Auth0 (Managed) | Azure AD | Local Only |
|-----------|------------------------|-----------------|----------|------------|
| Enterprise SSO | ✅ | ✅ | ✅ | ❌ |
| On-prem air-gap | ✅ | ❌ | ❌ | ✅ |
| MFA (TOTP/WebAuthn) | ✅ | ✅ | ✅ | ✅ (build) |
| Cost | Infrastructure | Per MAU | Per user | Build effort |
| Operational overhead | Medium | Low | Low | Medium |
| Data sovereignty | ✅ Full | ❌ US | ❌ US/Region | ✅ Full |
| Customization | ✅ Full | Limited | Limited | ✅ Full |

### Spike Deliverables
- [ ] Evaluation matrix with scoring
- [ ] Proof-of-concept: login + MFA + token refresh
- [ ] Decision document
- [ ] ADR-004 status → **Accepted** or **Rejected**

### Target Decision Date: Sprint 1 start

---

## 6. ADR-005: Background Jobs & Outbox — SPECIFIED

### Decision
Transactional outbox pattern + pg-boss (PostgreSQL-based queue). No separate broker initially.

### Implementation Specification

#### 6.1 Outbox Table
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

#### 6.2 pg-boss Configuration
```typescript
const boss = new PgBoss(DATABASE_URL, {
  schema: 'public',
  table: 'outbox_event',
  pollInterval: 1000,  // 1s (uses LISTEN/NOTIFY for instant wake)
  retentionDays: 7,
  archiveCompletedJobsEvery: '1 hour',
  deleteCompletedJobsEvery: '1 day',
});

await boss.start();

// Worker registration
boss.work('journal_posted', { teamSize: 4 }, async (job) => {
  const { journalId, legalEntityId } = job.data;
  await notificationService.sendJournalPosted(journalId);
  await reportingService.invalidateCache(legalEntityId);
  await webhookService.deliver('journal.posted', { journalId });
});

// Scheduled jobs (cron)
boss.schedule('depreciation-run', '0 2 * * *', async () => {
  await depreciationService.runAllEntities();
});
```

#### 6.3 Job Priorities & Retry
| Job Type | Priority | Retry | Idempotency |
|----------|----------|-------|-------------|
| Email/Notification | Low | 3x | Key-based |
| Document Generation | Medium | 3x | Key-based |
| Report Generation | Medium | 2x | Key-based |
| Import/Export | High | 3x | Key-based |
| Scheduled (depreciation, FX reval) | High | 1x | Deterministic |
| Posting Service (async fallback) | Critical | 5x | Event ID |

---

## 7. ADR-006: File Storage & Document Rendering — SPIKE REQUIRED

### Decision (Proposed)
S3-compatible abstraction + Puppeteer for PDF (full RTL), React templates for HTML.

### Spike Plan (TS-003)
| Criterion | Puppeteer | Playwright | @react-pdf/renderer | pdfkit |
|-----------|-----------|------------|---------------------|--------|
| RTL/Arabic support | ✅ Excellent | ✅ Excellent | ❌ Limited | ❌ Manual |
| CSS Flex/Grid | ✅ Full | ✅ Full | ❌ Subset | ❌ None |
| Font embedding | ✅ Full | ✅ Full | ✅ Full | ✅ Full |
| Bundle size | ~200MB (Chromium) | ~200MB | Small | Small |
| Performance | Good | Good | ✅ Fast | ✅ Fast |
| Maintenance | Active | Active | Active | Low |

### Spike Deliverables
- [ ] Render same Arabic invoice template with each
- [ ] Compare: visual fidelity, font rendering, performance
- [ ] Decision document
- [ ] ADR-006 status → **Accepted** or **Rejected**

### Target Decision Date: Sprint 3 start

---

## 8. ADR-007: Cloud/On-Prem Packaging — SPECIFIED

### Decision (Proposed)
Single Docker image. Layered YAML config + env vars + secret manager. Offline license JWT with 30-day grace.

### Implementation Specification

#### 8.1 Config Layering
```
config/
├── default.yaml          # Base (committed)
├── cloud.yaml            # Cloud overrides (committed)
├── onprem.yaml           # On-prem overrides (committed)
├── local.yaml            # Developer (gitignored)
└── secrets.yaml          # NEVER committed; injected
```

#### 8.2 License JWT (Offline Validation)
```json
{
  "iss": "impact-erp-licensing",
  "sub": "tenant-uuid",
  "aud": "impact-erp-onprem",
  "exp": 1767225600,
  "iat": 1735689600,
  "jti": "license-uuid",
  "scope": {
    "modules": ["accounting", "ar", "ap", "inventory", "payroll"],
    "max_users": 50,
    "max_entities": 5,
    "features": ["consolidation", "advanced-reporting"]
  }
}
```
RS256 signed; public key embedded; 30-day grace after expiry.

---

## 9. ADR-008: Financial Decimal Precision — SPECIFIED

### Decision
PostgreSQL `numeric(19,4)` for functional currency. JS `decimal.js` for app-layer. Transaction currency per ISO 4217 + 2 buffer digits. Rounding: `HALF_UP` (configurable).

### Implementation Specification

#### 9.1 Branded Money Type (`packages/domain/src/money.ts`)
```typescript
declare const _brand: unique symbol;
export type Money = number & { readonly [_brand]: 'Money' };

export const Money = {
  fromDecimal: (d: Decimal): Money => d.toNumber() as Money,
  toDecimal: (m: Money): Decimal => new Decimal(m),
  fromString: (s: string): Money => new Decimal(s).toNumber() as Money,
  toString: (m: Money): string => new Decimal(m).toFixed(4),
  
  add: (a: Money, b: Money): Money => Money.fromDecimal(Money.toDecimal(a).plus(Money.toDecimal(b))),
  sub: (a: Money, b: Money): Money => Money.fromDecimal(Money.toDecimal(a).minus(Money.toDecimal(b))),
  mul: (a: Money, b: Money): Money => Money.fromDecimal(Money.toDecimal(a).times(Money.toDecimal(b))),
  div: (a: Money, b: Money): Money => Money.fromDecimal(Money.toDecimal(a).dividedBy(Money.toDecimal(b))),
  cmp: (a: Money, b: Money): number => Money.toDecimal(a).cmp(Money.toDecimal(b)),
  abs: (m: Money): Money => Money.fromDecimal(Money.toDecimal(m).abs()),
  isZero: (m: Money): boolean => Money.toDecimal(m).isZero(),
  isPositive: (m: Money): boolean => Money.toDecimal(m).isPositive(),
  isNegative: (m: Money): boolean => Money.toDecimal(m).isNegative(),
};
```

#### 9.2 Decimal.js Configuration
```typescript
import Decimal from 'decimal.js';

Decimal.set({ 
  precision: 28,           // Sufficient for all currencies
  rounding: Decimal.ROUND_HALF_UP,  // HALF_UP default
  toExpNeg: -7,
  toExpPos: 21,
  minE: -999999,
  maxE: 999999,
  crypto: false,
  defaults: true,
});
```

#### 9.3 PostgreSQL Schema
```sql
-- Functional currency amounts (base)
CREATE DOMAIN money_func AS numeric(19,4) NOT NULL DEFAULT 0;

-- Transaction currency amounts (with buffer)
CREATE DOMAIN money_txn AS numeric(19,6) NOT NULL DEFAULT 0;

-- Exchange rates
CREATE DOMAIN exchange_rate AS numeric(19,8) NOT NULL;
```

---

## 10. ADR-009: Accounting Standards & Country Packs — SPECIFIED

### Decision
Configurable framework profiles + versioned country packs. No hard-coded Lebanese rules. Professional sign-off required.

### Implementation Specification

#### 10.1 Framework Profile Structure
```typescript
// packages/modules/accounting/src/framework/
interface FrameworkProfile {
  id: string;                    // "IFRS_2024", "IFRS_SMES_2024", "LBP_GAAP_2024"
  name: string;
  edition: string;
  effectiveFrom: Date;
  effectiveTo?: Date;
  policySelections: PolicySelection[];
  presentationMappings: PresentationMapping[];
  disclosureChecklist: DisclosureRequirement[];
  transitionConfig?: TransitionConfig;
  jurisdictionalNotes: JurisdictionalNote[];
  approvedBy: ProfessionalReviewer;
  approvedAt: DateTime;
}

interface PolicySelection {
  area: string;                  // "inventory.valuation", "depreciation.method"
  standardRef: string;           // "IAS 2.25", "IAS 16.60"
  selectedOption: string;        // "FIFO", "STRAIGHT_LINE"
  effectiveFrom: Date;
  effectiveTo?: Date;
}
```

#### 10.2 Country Pack Structure (Lebanon)
```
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

#### 10.3 Versioning & Governance
- Country Pack Version: Semantic (e.g., `lebanon@1.2.0`)
- All rates/rules have `effectiveFrom` / `effectiveTo`
- Regulatory changes → new version → regression test → staged rollout
- Every calculation retains rule version, rate source, effective date

---

## 11. ADR-010: Reporting & Consolidation — DEFERRED

### Status
**Proposed** — Implementation deferred to MVP-3+.

### Decision (Proposed)
CQRS read models for reporting. Consolidation as separate layer with group structure, ownership %, account mapping, currency translation, intercompany matching, elimination journals, NCI calculation. Source entity ledgers never modified.

---

## 12. ADR-011: Audit Log Immutability — SPECIFIED

### Decision
Append-only `audit_event` table with SHA-256 hash chaining. 7 years default, 10 years Lebanon. Separate read path for auditors.

### Implementation Specification

#### 11.1 Audit Event Table
```sql
CREATE TABLE audit_event (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  timestamp TIMESTAMPTZ NOT NULL DEFAULT now(),
  correlation_id UUID,
  actor_type VARCHAR(20) NOT NULL,  -- USER, SYSTEM, API_KEY, PLATFORM_OP
  actor_id UUID,
  actor_ip INET,
  actor_user_agent TEXT,
  action VARCHAR(100) NOT NULL,
  subject_type VARCHAR(100) NOT NULL,
  subject_id UUID,
  tenant_id UUID NOT NULL,
  legal_entity_id UUID,
  before_state JSONB,
  after_state JSONB,
  result VARCHAR(20) NOT NULL,  -- SUCCESS, FAILURE, DENIED
  error_code VARCHAR(50),
  metadata JSONB DEFAULT '{}',
  previous_hash BYTEA,           -- SHA-256 of previous row
  row_hash BYTEA NOT NULL        -- SHA-256 of this row (excl. row_hash)
);

-- Partition by tenant_id + time (monthly)
CREATE TABLE audit_event_2026_12 PARTITION OF audit_event
  FOR VALUES FROM ('2026-12-01') TO ('2027-01-01');

CREATE INDEX idx_audit_tenant_time ON audit_event (tenant_id, timestamp DESC);
CREATE INDEX idx_audit_entity_time ON audit_event (legal_entity_id, timestamp DESC);
CREATE INDEX idx_audit_actor_time ON audit_event (actor_id, timestamp DESC);
CREATE INDEX idx_audit_correlation ON audit_event (correlation_id);
```

#### 11.2 Hash Chain Computation
```typescript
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

#### 11.3 Audited Actions (Minimum)
| Category | Actions |
|----------|---------|
| Authentication | login, logout, mfa_challenge, mfa_enable, mfa_disable, password_change, token_refresh, session_revoke |
| Authorization | role_grant, role_revoke, permission_grant, permission_revoke, sod_violation |
| Accounting | journal_create, journal_submit, journal_approve, journal_post, journal_reverse, period_close, period_reopen, coa_change |
| AR/AP | invoice_create, invoice_approve, invoice_post, payment_create, payment_release, receipt_allocate |
| Payroll | payroll_run_create, payroll_run_approve, payroll_run_post, employee_sensitive_read, employee_sensitive_export |
| Master Data | customer_create, supplier_create, item_create, tax_code_change, rate_change |
| Configuration | posting_rule_change, framework_change, period_change, numbering_change |
| Security | export_data, backup_create, backup_restore, secret_access, rls_bypass |

#### 11.4 Retention Policy
| Data Type | Minimum Retention | Lebanon |
|-----------|-------------------|---------|
| Audit Events | 7 years | 10 years |
| Financial Records | 10 years | 10 years |
| Payroll Records | 10 years | 10 years |
| Tax Filings | 10 years | 10 years |

---

## 13. ADR-012: Backup, Restore, RPO, RTO — SPECIFIED

### Decision (Proposed)
Continuous WAL archiving (pgBackRest) to S3 for PITR (RPO < 1 min). Daily logical backups (pg_dump) for tenant/entity restore (RPO 24h). On-prem: customer-managed with tooling. DR: cross-region read replica (pilot light). Quarterly restore rehearsals.

### Implementation Specification

#### 13.1 pgBackRest Configuration (Cloud)
```yaml
pgbackrest:
  repo1-type: s3
  repo1-s3-bucket: impact-erp-backups-prod
  repo1-s3-region: us-east-1
  repo1-s3-endpoint: s3.us-east-1.amazonaws.com
  repo1-retention-full: 30
  repo1-retention-diff: 7
  repo1-retention-archive: 30
  repo1-compress-type: zst
  repo1-compress-level: 3
  backup-standby: y
  delta: y
```

#### 13.2 Restore Rehearsal (CI for Release Candidates)
```bash
# scripts/backup-restore-rehearsal.sh
# 1. Create test cluster from latest backup
# 2. Run PITR to random timestamp
# 3. Validate row counts, checksums, RLS policies
# 4. Run integration test suite
# 5. Destroy test cluster
```

#### 13.3 RPO/RTO Targets

| Deployment Tier | RPO | RTO | Backup Method | Test Frequency |
|-----------------|-----|-----|---------------|----------------|
| Shared SaaS (Prod) | 15 min | 1 hour | WAL + daily logical | Monthly |
| Dedicated Cloud | 15 min | 2 hours | WAL + daily logical | Quarterly |
| On-Premises | 1 hour (config) | 4 hours (customer) | Customer + tooling | Quarterly (customer) |

---

## 14. ADR Decision Log

| Date | ADR | Previous Status | New Status | Decider | Notes |
|------|-----|-----------------|------------|---------|-------|
| 2026-12-06 | ADR-001 | Proposed | ✅ Accepted | Tech Lead | Baseline |
| 2026-12-06 | ADR-003 | Proposed | ✅ Accepted | Tech Lead | Baseline |
| 2026-12-06 | ADR-005 | Proposed | ✅ Accepted | Tech Lead | Baseline |
| 2026-12-06 | ADR-008 | Proposed | ✅ Accepted | Tech Lead | Baseline |
| 2026-12-06 | ADR-009 | Proposed | ✅ Accepted | Tech Lead | Baseline |
| 2026-12-06 | ADR-011 | Proposed | ✅ Accepted | Tech Lead | Baseline |
| — | ADR-002 | Proposed | 🔴 Spike | — | Backend Lead |
| — | ADR-004 | Proposed | 🔴 Spike | — | Security Lead |
| — | ADR-006 | Proposed | 🔴 Spike | — | Frontend Lead |
| — | ADR-007 | Proposed | 🟡 Specified | — | DevOps |
| — | ADR-010 | Proposed | ⏳ Later | — | BI Lead |
| — | ADR-012 | Proposed | 🟡 Specified | — | DevOps |

---

*This document is updated each time an ADR status changes. Proposed ADRs must complete spike and receive owner approval before moving to Accepted and Phase 1 implementation.*