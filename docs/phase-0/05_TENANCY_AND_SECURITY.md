# 05_TENANCY_AND_SECURITY.md — Impact Erp Tenancy and Security Model

**Status:** Phase 0 approved baseline  
**Source:** `02_SOLUTION_ARCHITECTURE.md §2.5, §2.9`, `01_PRODUCT_REQUIREMENTS.md §1.4, §1.5`, Domain Model  
**Date:** 2026-12-06

---

## 1. Tenancy Model

### 1.1 Hierarchy

```
PLATFORM (Global)
│
├── TENANT (Commercial/Security Boundary)
│   ├── Subscription, Plan, Entitlements
│   ├── Platform Operators (no financial data access)
│   │
│   └── LEGAL ENTITY (Accounting/Statutory Boundary) — 1..N per tenant
│       ├── Chart of Accounts
│       ├── Fiscal Calendar & Periods
│       ├── Base/Functional Currency
│       ├── Journals, Ledgers, Financial Statements
│       ├── BRANCH (Operational Dimension) — 0..N per legal entity
│       ├── DEPARTMENT (Analytical Dimension)
│       ├── COST CENTER (Analytical Dimension)
│       ├── PROFIT CENTER (Analytical Dimension)
│       ├── PROJECT (Cost/Revenue Accumulation)
│       └── All Transactional Data (scoped: tenant_id + legal_entity_id)
```

### 1.2 Key Distinctions

| Concept | Scope | Purpose | Example |
|---------|-------|---------|---------|
| **Tenant** | Commercial, Security | Billing, isolation, platform ops | "Acme Corp Middle East" |
| **Legal Entity** | Accounting, Legal | Statutory reporting, COA, periods | "Acme Lebanon SAL", "Acme UAE LLC" |
| **Branch** | Operational | Location, warehouse, sales office | "Beirut Branch", "Dubai Branch" |
| **Department** | Analytical | Organizational unit | "Finance", "Sales", "IT" |
| **Cost Center** | Analytical | Cost accumulation | "CC-100 Production", "CC-200 Admin" |
| **Profit Center** | Analytical | Revenue/profit accountability | "PC-001 Retail", "PC-002 Wholesale" |

> **Critical:** A branch is NOT a legal entity. Branches share the legal entity's COA, periods, and base currency. They are dimensions for operational reporting only.

### 1.3 Database Scoping

Every tenant-owned row **must** carry:
```sql
tenant_id UUID NOT NULL REFERENCES tenant(id)
```

Every legal-entity-owned accounting row **must** carry:
```sql
tenant_id UUID NOT NULL REFERENCES tenant(id),
legal_entity_id UUID NOT NULL REFERENCES legal_entity(id),
CONSTRAINT fk_legal_entity_tenant CHECK (
  legal_entity_id IN (SELECT id FROM legal_entity WHERE tenant_id = journal_entry.tenant_id)
)
```

---

## 2. Multi-Tenancy Implementation Strategy

### 2.1 Deployment Models

| Model | Database | Schema | Isolation | Use Case |
|-------|----------|--------|-----------|----------|
| **Shared SaaS** | Shared cluster | Shared schema | RLS + App-level | Default; cost-effective |
| **Dedicated Cloud** | Isolated DB per tenant | Shared or separate schema | Physical + RLS | Regulatory, performance, contractual |
| **On-Premises** | Customer-managed | Customer choice | Customer-controlled | Air-gap, data sovereignty |

### 2.2 Shared SaaS — Row-Level Security (RLS)

```sql
-- Enable RLS on all tenant-scoped tables
ALTER TABLE journal_entry ENABLE ROW LEVEL SECURITY;
ALTER TABLE journal_line ENABLE ROW LEVEL SECURITY;
ALTER TABLE account ENABLE ROW LEVEL SECURITY;
ALTER TABLE customer ENABLE ROW LEVEL SECURITY;
-- ... all tenant-scoped tables

-- Tenant isolation policy
CREATE POLICY tenant_isolation ON journal_entry
  USING (tenant_id = current_setting('app.current_tenant_id')::uuid);

-- Legal entity isolation policy (additional)
CREATE POLICY entity_isolation ON journal_entry
  USING (legal_entity_id = current_setting('app.current_entity_id')::uuid);

-- Combined: both must match for access
-- Application middleware sets both settings per request
```

### 2.3 RLS Configuration Rules

| Rule | Implementation |
|------|----------------|
| **Application sets context** | Middleware extracts `tenant_id`, `legal_entity_id` from JWT/session → `SET LOCAL app.current_tenant_id = '...'; SET LOCAL app.current_entity_id = '...'` |
| **No superuser bypass** | Application DB role: `NOINHERIT`, `NOBYPASSRLS` |
| **RLS on all tenant tables** | Migration checklist enforces `ENABLE ROW LEVEL SECURITY` + policies |
| **RLS is defense in depth** | Application services **must** validate scope before queries; RLS catches bugs |
| **Maintenance bypass** | Admin operations use explicit `SET ROLE maintenance_role WITH BYPASSRLS` — audited, time-limited |
| **Cross-tenant queries forbidden** | No `UNION` across tenants; no reporting queries without explicit tenant filter |

### 2.4 Dedicated Database/Schema Option

For customers requiring physical isolation:

```
Option A: Separate Database per Tenant
  - Connection pool per tenant
  - Same migration chain applied to each
  - Higher resource cost; strongest isolation

Option B: Separate Schema per Tenant (Shared DB)
  - `SET search_path TO tenant_<id>, public`
  - RLS still applied within schema
  - Lower cost; schema-level isolation
```

> Decision recorded in ADR-003. Default: Shared SaaS with RLS. Dedicated options configured at tenant onboarding.

---

## 3. Identity & Access Model

### 3.1 User Identity

```typescript
interface User {
  id: UUID;
  email: string;                    // Unique globally (platform-wide)
  emailVerified: boolean;
  passwordHash?: string;            // Argon2id; null if SSO-only
  mfaEnabled: boolean;
  mfaMethods: MfaMethod[];          // TOTP, WebAuthn, RecoveryCodes
  status: UserStatus;               // ACTIVE, LOCKED, SUSPENDED, PENDING_VERIFICATION
  profile: UserProfile;             // Name, language, timezone, preferences
  createdAt: DateTime;
  updatedAt: DateTime;
  lastLoginAt?: DateTime;
}
```

### 3.2 Membership & Tenant Access

```typescript
interface Membership {
  id: UUID;
  userId: UUID;
  tenantId: UUID;
  roles: RoleAssignment[];          // Roles granted in this tenant
  status: MembershipStatus;         // ACTIVE, INVITED, SUSPENDED, REVOKED
  invitedBy?: UserId;
  invitedAt?: DateTime;
  acceptedAt?: DateTime;
  expiresAt?: DateTime;             // For temporary access
}

interface RoleAssignment {
  roleId: UUID;
  scope: PermissionScope;           // Where this role applies
  grantedBy: UserId;
  grantedAt: DateTime;
  expiresAt?: DateTime;
}

type PermissionScope =
  | { type: 'TENANT'; tenantId: UUID }
  | { type: 'LEGAL_ENTITY'; legalEntityId: UUID }
  | { type: 'BRANCH'; branchId: UUID }
  | { type: 'DEPARTMENT'; departmentId: UUID }
  | { type: 'MODULE'; module: ModuleCode }
  | { type: 'RECORD_OWNER'; }       // Dynamic: user owns the record
  | { type: 'GLOBAL'; };            // Platform operators only
```

### 3.3 Role Definitions (from Product Requirements)

| Role | Default Scope | Key Permissions |
|------|---------------|-----------------|
| **Platform Operator** | GLOBAL | Tenant lifecycle, platform config, no financial data |
| **Tenant Owner/Admin** | TENANT | Tenant config, users, entitlements, all modules |
| **Company Admin** | LEGAL_ENTITY | Entity settings, users, COA, periods |
| **Finance Director/Controller** | LEGAL_ENTITY | Accounting policies, approvals, period close, all reports |
| **Chief Accountant** | LEGAL_ENTITY | Accounting setup, journal review, reconciliations |
| **General Accountant** | LEGAL_ENTITY | Create journals, post (within limits), GL reports |
| **AP Clerk** | LEGAL_ENTITY/BRANCH | Supplier invoices, payments (within limits) |
| **AR Clerk** | LEGAL_ENTITY/BRANCH | Customer invoices, receipts (within limits) |
| **Cashier/Treasury** | LEGAL_ENTITY | Cash/bank operations, reconciliation |
| **Procurement Officer** | LEGAL_ENTITY | Purchase requests, POs, supplier management |
| **Sales Officer** | LEGAL_ENTITY | Quotations, orders, customer management |
| **Warehouse Operator** | BRANCH/WAREHOUSE | Inventory movements, counts |
| **HR/Payroll Officer** | LEGAL_ENTITY | Employee data, payroll runs (sensitive fields restricted) |
| **Auditor/Read-Only** | LEGAL_ENTITY | Scoped read-only, audit evidence export |
| **Executive** | LEGAL_ENTITY | Dashboards, approved drill-down |

> Roles are **permission bundles**, not hard-coded user types. Custom roles creatable by Tenant Admin.

### 3.4 Permission Model

```typescript
// Permission = Action + Scope
type Permission = `${ModuleCode}.${Action}@${Scope}`;

type ModuleCode =
  | 'platform' | 'organization' | 'identity' | 'masterdata'
  | 'accounting' | 'ar' | 'ap' | 'treasury'
  | 'sales' | 'procurement' | 'inventory' | 'assets'
  | 'payroll' | 'tax' | 'projects' | 'budgeting'
  | 'reporting' | 'workflow' | 'documents' | 'audit' | 'integration';

type Action =
  | 'create' | 'read' | 'update' | 'delete'
  | 'approve' | 'reject' | 'post' | 'reverse' | 'export'
  | 'configure' | 'import' | 'reconcile' | 'close_period' | 'reopen_period';

// Examples:
'accounting.journal.post@LEGAL_ENTITY:L123'
'ap.invoice.approve@BRANCH:B456'
'payroll.employee.read_sensitive@RECORD_OWNER'
'platform.tenant.configure@TENANT:T789'
'reporting.financial_statement.export@LEGAL_ENTITY:L123'
```

### 3.5 Separation of Duties (SoD)

Configurable SoD rules prevent toxic combinations:

```typescript
interface SoDRule {
  id: UUID;
  tenantId: UUID;
  name: string;
  description: string;
  conflictingPermissions: Permission[]; // User cannot hold ALL simultaneously
  severity: 'ERROR' | 'WARNING';      // ERROR = block; WARNING = flag for review
  appliesTo: 'USER' | 'ROLE' | 'BOTH';
}

// Example: Invoice Creator ≠ Approver ≠ Payer
{
  name: "AP Three-Way SoD",
  conflictingPermissions: [
    'ap.invoice.create@LEGAL_ENTITY:*',
    'ap.invoice.approve@LEGAL_ENTITY:*',
    'ap.payment.release@LEGAL_ENTITY:*'
  ],
  severity: 'ERROR'
}
```

---

## 4. Authentication & Session Management

### 4.1 Authentication Methods

| Method | Implementation | Required For |
|--------|----------------|--------------|
| **Email/Password** | Argon2id (memory-hard), min 12 chars, breach check (HaveIBeenPwned) | All local accounts |
| **OIDC/OAuth2** | Keycloak, Auth0, Azure AD, Google Workspace, Okta | Enterprise SSO |
| **MFA — TOTP** | RFC 6238, 30s window, backup codes | Finance, Admin, Payroll roles |
| **MFA — WebAuthn** | FIDO2 / Passkeys (platform + roaming authenticators) | High-security roles, optional for all |
| **Recovery Codes** | 10 single-use codes, generated at MFA setup | Account recovery |

### 4.2 Token Strategy

| Token | Lifetime | Storage | Rotation |
|-------|----------|---------|----------|
| **Access Token (JWT)** | 15 minutes | Memory (React state) | Silent refresh |
| **Refresh Token** | 7 days (sliding) | HttpOnly Secure cookie | Rotated on use |
| **Session ID** | 7 days | Server-side (Redis/DB) | Revocable |
| **MFA Challenge** | 5 minutes | Memory | Single-use |

### 4.3 Session Security

- **Concurrent sessions:** Configurable limit (default 5); admin can revoke all
- **Device fingerprinting:** Track user agents, IPs; alert on anomalies
- **Idle timeout:** 30 minutes (configurable per role)
- **Absolute timeout:** 8 hours (re-authentication required)
- **Revocation:** Immediate on password change, MFA change, admin action, suspicious activity
- **Audit:** All auth events logged (login, logout, MFA, token refresh, revocation)

### 4.4 Platform Operator Access

- **Separate identity provider** (or dedicated realm)
- **No tenant data access** by default
- **Break-glass procedure** for support: time-limited, audited, requires approval
- **Support impersonation:** Only with explicit tenant admin consent; logged; read-only by default

---

## 5. Authorization Enforcement

### 5.1 Enforcement Layers

```
┌─────────────────────────────────────────────────────────────────────────────┐
│                        AUTHORIZATION ENFORCEMENT LAYERS                     │
├─────────────────────────────────────────────────────────────────────────────┤
│                                                                             │
│  LAYER 1: MIDDLEWARE (HTTP)                                                │
│  ┌─────────────────────────────────────────────────────────────────────┐   │
│  │ • Extract JWT → validate signature, expiry, claims                │   │
│  │ • Resolve tenant_id, legal_entity_id from token/session           │   │
│  │ • Set RLS context: SET LOCAL app.current_tenant_id = ...          │   │
│  │ • Verify tenant membership active                                 │   │
│  │ • Verify legal entity access (if entity-scoped endpoint)          │   │
│  │ • Attach UserContext to request                                   │   │
│  └─────────────────────────────────────────────────────────────────────┘   │
│                                    │                                        │
│                                    ▼                                        │
│  LAYER 2: SERVICE LAYER (Domain Services)                                 │
│  ┌─────────────────────────────────────────────────────────────────────┐   │
│  │ • authorize(userContext, permission, resource)                    │   │
│  │ • Checks: role permissions + scope match + SoD + record ownership │   │
│  │ • Throws AuthorizationError if denied                              │   │
│  │ • All mutating operations MUST call this                          │   │
│  └─────────────────────────────────────────────────────────────────────┘   │
│                                    │                                        │
│                                    ▼                                        │
│  LAYER 3: DATABASE (RLS)                                                  │
│  ┌─────────────────────────────────────────────────────────────────────┐   │
│  │ • Row-Level Security policies enforce tenant/entity scope          │   │
│  │ • Catches bugs where service layer missed a check                 │   │
│  │ • Maintenance role can bypass (audited, time-limited)             │   │
│  └─────────────────────────────────────────────────────────────────────┘   │
│                                                                             │
└─────────────────────────────────────────────────────────────────────────────┘
```

### 5.2 Authorization Service Interface

```typescript
interface AuthorizationService {
  // Check single permission
  authorize(
    userContext: UserContext,
    permission: Permission,
    resource?: ResourceRef
  ): Promise<AuthorizationResult>;

  // Check multiple (all must pass)
  authorizeAll(
    userContext: UserContext,
    permissions: Permission[],
    resource?: ResourceRef
  ): Promise<AuthorizationResult>;

  // Get all permissions for user in context
  getEffectivePermissions(
    userContext: UserContext,
    scope: PermissionScope
  ): Promise<Permission[]>;

  // Check SoD conflicts for role assignment
  checkSoDConflicts(
    userId: UUID,
    tenantId: UUID,
    proposedRoles: RoleAssignment[]
  ): Promise<SoDConflict[]>;

  // Validate record ownership
  validateRecordAccess(
    userContext: UserContext,
    recordType: string,
    recordId: UUID
  ): Promise<boolean>;
}

interface AuthorizationResult {
  allowed: boolean;
  reason?: string;              // For audit/debug
  matchedPermission?: Permission;
  scopeUsed?: PermissionScope;
}
```

---

## 6. Data Protection & Encryption

### 6.1 Encryption Standards

| Data State | Standard | Key Management |
|------------|----------|----------------|
| **In Transit** | TLS 1.3 (mandatory); mTLS for service-to-service | Infrastructure (ALB, service mesh) |
| **At Rest (DB)** | AES-256-GCM (PostgreSQL TDE / volume encryption) | Cloud KMS / Hardware Security Module |
| **At Rest (Files)** | AES-256 (S3 SSE-S3 / SSE-KMS / customer-managed) | S3/KMS |
| **Secrets** | Never in code/config; injected at runtime | HashiCorp Vault / AWS Secrets Manager / Doppler |
| **PII/Payroll** | Field-level encryption (application-layer) | Separate DEK per tenant; KEK in Vault |

### 6.2 Field-Level Encryption (Sensitive Data)

```typescript
// Fields requiring application-layer encryption
const ENCRYPTED_FIELDS = [
  'employee.national_id',
  'employee.bank_account',
  'employee.salary',
  'employee.home_address',
  'employee.phone',
  'customer.bank_account',
  'supplier.bank_account',
  'user.password_hash',           // Already hashed (Argon2id)
  'api_keys.secret',
  'webhook_secrets.secret',
];

// Encryption envelope
interface EncryptedValue {
  ciphertext: string;             // Base64
  dekId: string;                  // Data Encryption Key ID
  algorithm: 'AES-256-GCM';
  iv: string;                     // Base64 (96-bit)
  tag: string;                    // Base64 (auth tag)
}
```

### 6.3 Key Rotation

- **DEK (Data Encryption Key):** Rotated annually; re-encrypt on read/write
- **KEK (Key Encryption Key):** Rotated per Vault policy; no re-encryption needed
- **TLS Certificates:** Auto-rotated (Let's Encrypt / ACME / managed certs)
- **JWT Signing Keys:** Rotated quarterly; JWKS endpoint for validation

---

## 7. Audit & Compliance

### 7.1 Immutable Audit Log

```sql
CREATE TABLE audit_event (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  timestamp TIMESTAMPTZ NOT NULL DEFAULT now(),
  correlation_id UUID,                      -- Links related events
  actor_type ACTOR_TYPE NOT NULL,           -- USER, SYSTEM, API_KEY, PLATFORM_OP
  actor_id UUID,                            -- User ID or system identifier
  actor_ip INET,                            -- Client IP
  actor_user_agent TEXT,
  action VARCHAR(100) NOT NULL,             -- e.g., "journal.post", "invoice.approve"
  subject_type VARCHAR(100) NOT NULL,       -- e.g., "journal_entry", "customer"
  subject_id UUID,                          -- Record ID
  tenant_id UUID NOT NULL,
  legal_entity_id UUID,
  before_state JSONB,                       -- For updates (redacted)
  after_state JSONB,                        -- For creates/updates (redacted)
  result RESULT_TYPE NOT NULL,              -- SUCCESS, FAILURE, DENIED
  error_code VARCHAR(50),
  metadata JSONB DEFAULT '{}',              -- Additional context
  -- Hash chaining for tamper evidence
  previous_hash BYTEA,                      -- SHA-256 of previous row
  row_hash BYTEA NOT NULL                   -- SHA-256 of this row (excl. row_hash)
);

CREATE INDEX idx_audit_tenant_time ON audit_event (tenant_id, timestamp DESC);
CREATE INDEX idx_audit_entity_time ON audit_event (legal_entity_id, timestamp DESC);
CREATE INDEX idx_audit_actor_time ON audit_event (actor_id, timestamp DESC);
CREATE INDEX idx_audit_correlation ON audit_event (correlation_id);
```

### 7.2 Audited Actions (Minimum)

| Category | Actions |
|----------|---------|
| **Authentication** | login, logout, mfa_challenge, mfa_enable, mfa_disable, password_change, token_refresh, session_revoke |
| **Authorization** | role_grant, role_revoke, permission_grant, permission_revoke, sod_violation |
| **Accounting** | journal_create, journal_submit, journal_approve, journal_post, journal_reverse, period_close, period_reopen, coa_change |
| **AR/AP** | invoice_create, invoice_approve, invoice_post, payment_create, payment_release, receipt_allocate |
| **Payroll** | payroll_run_create, payroll_run_approve, payroll_run_post, employee_sensitive_read, employee_sensitive_export |
| **Master Data** | customer_create, supplier_create, item_create, tax_code_change, rate_change |
| **Configuration** | posting_rule_change, framework_change, period_change, numbering_change |
| **Security** | export_data, backup_create, backup_restore, secret_access, rls_bypass |

### 7.3 Retention Policy

| Data Type | Minimum Retention | Disposal |
|-----------|-------------------|----------|
| **Audit Events** | 7 years (configurable per jurisdiction) | Secure delete |
| **Financial Records** | 10 years (Lebanon: 10 years per tax law) | Archive → cold storage |
| **Payroll Records** | 10 years (Lebanon NSSF/tax) | Archive |
| **Tax Filings** | 10 years | Archive |
| **Session Logs** | 1 year | Purge |
| **Application Logs** | 90 days (hot), 1 year (cold) | Purge |

---

## 8. Security Testing Requirements

### 8.1 Automated Negative Tests (CI Gate)

| Test | Description |
|------|-------------|
| **Cross-tenant read** | User from Tenant A attempts to read Tenant B data → 403 |
| **Cross-entity read** | User with Entity A scope attempts Entity B data → 403 |
| **Cross-branch write** | User with Branch A scope writes to Branch B → 403 |
| **Privilege escalation** | Non-admin attempts admin endpoint → 403 |
| **SoD violation** | User with conflicting roles blocked from action → 403 |
| **RLS bypass attempt** | Direct DB query without app context → no rows returned |
| **IDOR** | User manipulates resource ID in URL → 403/404 |
| **Broken auth** | Expired/invalid token → 401; revoked refresh token → 401 |

### 8.2 Penetration Testing

- **Annual** third-party pen test (OWASP Top 10 + financial app specifics)
- **Quarterly** automated SAST/DAST/SCA in CI
- **Pre-release** security review for major versions

### 8.3 Vulnerability Management

- **Critical/High:** Patch within 72 hours
- **Medium:** Patch within 30 days
- **Low:** Next scheduled release
- **Dependency scanning:** `npm audit` + GitHub Dependabot + Snyk/OWASP Dependency Check

---

## 9. Incident Response

### 9.1 Security Incident Classification

| Severity | Criteria | Response Time | Notification |
|----------|----------|---------------|--------------|
| **P0 — Critical** | Active breach, data exfiltration, ransomware | 1 hour | CISO, Legal, Affected tenants (24h) |
| **P1 — High** | Vulnerability exploited, unauthorized access | 4 hours | Security team, Platform ops |
| **P2 — Medium** | Vulnerability identified, no exploitation | 24 hours | Security team |
| **P3 — Low** | Configuration drift, minor policy violation | 7 days | Security team |

### 9.2 Breach Notification (Lebanon Context)

- **Law 81/2018 (Electronic Transactions & Personal Data):** Notify affected individuals + regulator "without undue delay"
- **Banking/Financial regulations:** May require Central Bank notification
- **Contractual:** SaaS agreements may specify notification timelines

---

## 10. Open Decisions / Professional Review

| # | Decision | Requires | Status |
|---|----------|----------|--------|
| 1 | Exact RLS policy set for each table | DBA + Security Lead | ❓ Pending |
| 2 | Platform operator break-glass procedure details | Security Lead + Legal | ❓ Pending |
| 3 | Field-level encryption key hierarchy (per tenant vs global) | Security Lead | ❓ Pending |
| 4 | MFA mandatory for which roles by default | Product Owner + Security | ❓ Pending |
| 5 | Session limits (concurrent, idle, absolute) per role | Product Owner | ❓ Pending |
| 6 | Audit log retention per jurisdiction (Lebanon 10yr vs GDPR) | Legal Counsel | ❓ Pending |
| 7 | Dedicated database vs schema per tenant pricing | Product Owner + Finance | ❓ Pending |
| 8 | Support impersonation: read-only vs read-write | Security Lead + Legal | ❓ Pending |
| 9 | Password policy: rotation, history, complexity | Security Lead | ❓ Pending |
| 10 | API key management for integrations (scoped, rotatable) | Integration Lead | ❓ Pending |

---

*This security model is the Phase 0 baseline. Implementation must pass all negative tests before Phase 1 completion. Security review sign-off required before production deployment.*