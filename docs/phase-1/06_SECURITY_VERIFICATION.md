# 06_SECURITY_VERIFICATION.md — Impact Erp Phase 1 Security & Authorization Verification

**Status:** Phase 1 living document  
**Source:** Phase 0 security model, ADR-003, ADR-004, ADR-011, test strategy  
**Date:** 2026-12-06  
**Updated:** Per sprint / security review

---

## 1. Security Verification Overview

This document tracks the verification of all security requirements from Phase 0. Each requirement must be implemented, tested, and evidenced before Phase 1 closure.

---

## 2. Authentication Verification (ADR-004)

Implementation and test columns checked against the code on 2026-12-26. "Built, tested" means the code and its automated tests exist; it is not the independent verification the closure checklist (section 10) asks for.

| Req ID | Requirement | Implementation | Test | Evidence | Status |
|--------|-------------|----------------|------|----------|--------|
| AUTH-01 | Email/password with Argon2id | `apps/api/src/modules/identity/routes.ts` | `identity.test.ts` (wrong password, lockout after 5 failures) | Tests | 🟢 Built, tested |
| AUTH-02 | Min 12 chars, breach check | 12-character minimum; a chosen password (change, reset or invitation link) is refused when built on the email address, a common word or a run, sequence or keyboard row (`utils/password-strength.ts`, no outside service) | `password-strength.test.ts`, `password-reset-link.test.ts`, `password-reset.test.ts` | Tests | 🟠 Partly: no breached-password list (needs an outside service or a bundled list; not decided) |
| AUTH-03 | OIDC/OAuth2 integration | — | — | — | 🔴 Not built (spike TS-002) |
| AUTH-04 | Local IdP fallback | Local identity is the only IdP: JWT + refresh tokens | `identity.test.ts`, `refresh-cookie.test.ts` | Tests | 🟢 Built, tested |
| AUTH-05 | JWT access token (15 min) | `JWT_ACCESS_EXPIRY` default 15m (`config/index.ts`) | `identity.test.ts` (tokens carry tenant, roles, permissions) | Tests | 🟢 Built, tested |
| AUTH-06 | Refresh token (7d, HttpOnly) | `JWT_REFRESH_EXPIRY` 7d; rotating, HttpOnly cookie (`identity/refresh-cookie.ts`) | `identity.test.ts` (rotate, no reuse), `refresh-cookie.test.ts` | Tests | 🟢 Built, tested |
| AUTH-07 | MFA: TOTP (RFC 6238) | `apps/api/src/utils/totp.ts` | `identity.test.ts` (enrol, enforce codes) | Tests | 🟢 Built, tested |
| AUTH-08 | MFA: WebAuthn/FIDO2 | `identity/webauthn.ts` | `webauthn.test.ts` | Tests | 🟢 Built, tested |
| AUTH-09 | Recovery codes (10 single-use) | Generated at MFA setup (`identity/routes.ts`) | `identity.test.ts` (single-use recovery codes) | Tests | 🟢 Built, tested |
| AUTH-10 | Session management | Sessions in the database (`user_session`, `identity/sessions.ts`), not Redis: list, end one, end all others, end all on password change | `sessions.test.ts`, `session-access.test.ts` | Tests | 🟢 Built, tested |
| AUTH-11 | Device fingerprinting | Each session records user agent and IP, shown on the signed-in devices list; a sign-in from a kind of device (browser and system) the account had not used emails the person what, when and from which address, and what to do if it was not them (`identity/sessions.ts` deviceFamily, `identity/routes.ts`) | `sessions.test.ts` | Tests | 🟢 Built, tested (alert by email; nothing is refused). The address is the connection's unless `TRUST_PROXY` is set: behind the web app's Next.js rewrite it is the web server's, since the rewrite adds no X-Forwarded-For and passes on a caller's own; a front proxy that overwrites the header, named in `TRUST_PROXY`, gives the caller's (the same address goes into the audit trail) |
| AUTH-12 | Platform operator separation | Operators hold only `platform.*` permissions; 403 on tenant data | See T-031 in the task register | Tests | 🟢 Built, tested |
| AUTH-13 | Break-glass procedure | — | — | — | 🔴 Not built (T-031, awaiting a decision) |
| AUTH-14 | Audit all auth events | `auth.login`, `auth.refresh`, `auth.logout`, `auth.mfa_change` events (`identity/routes.ts`) | Audit tests | Tests | 🟢 Built, tested |
| AUTH-15 | API rate limit | `RATE_LIMIT_USER_MAX` per `RATE_LIMIT_WINDOW_MS` (600 a minute) for each signed-in user, by verified access token; `RATE_LIMIT_MAX` (100 a minute) by address without one (`utils/rate-limit-key.ts`, 2026-12-26). Until then it was by address only, and every user of the web app came from the web server's address, so they all shared one allowance. Sign-in, password reset and email confirmation have their own tighter limits | `rate-limit-key.test.ts` (two users from one address, forged and refresh tokens) | Tests | 🟢 Built, tested |

---

## 3. Authorization Verification (ADR-003, Security Model)

Checked against the code on 2026-12-26, as section 2 (not an independent verification).

| Req ID | Requirement | Implementation | Test | Evidence | Status |
|--------|-------------|----------------|------|----------|--------|
| AUTHZ-01 | Deny by default | Each tenant route names the permission it needs (`requirePermission`, `middleware/auth.ts`); every route is noted at registration with whether a permission check guards it | `middleware/route-guards.test.ts`: every route but a listed few (sign-in, probes, a person's own account, reopen decisions checked in the handler) has one, and those few still refuse requests without a token; `audit.test.ts` (every permission asked for is defined) | Tests | 🟢 Built, tested |
| AUTHZ-02 | Tenant scope enforcement | Tenant id from the signed token sets the row-level security context for each request | `tenant-isolation.test.ts` (cannot read, reverse or use another tenant's records) | Tests | 🟢 Built, tested |
| AUTHZ-03 | Legal entity scope enforcement | Company in the URL checked against the tenant (`requireEntityContext`); a record of one company refused in another's (`services/company-records.ts`, trigger on `journal_line`) | `cross-company.test.ts` | Tests | 🟢 Built, tested (no per-company roles: T-030) |
| AUTHZ-04 | Branch scope enforcement | — | — | — | 🔴 Not built (entity-scoped roles T-030 awaits a decision) |
| AUTHZ-05 | Department scope enforcement | — | — | — | 🔴 Not built (T-030) |
| AUTHZ-06 | Module scope enforcement | Module switches per tenant: a switched-off module's permissions are refused (`services/modules.ts`) | `platform/modules.test.ts` | Tests | 🟢 Built, tested |
| AUTHZ-07 | Record ownership | Preparers cannot approve their own work (segregation rules below); no owner-only read scope | `segregation.test.ts` | Tests | 🟠 Partly: no owner-only scope |
| AUTHZ-08 | Role-based permissions | System and tenant roles with permissions; platform permissions only for platform operators | `role-permissions.test.ts`, `identity.test.ts` | Tests | 🟢 Built, tested |
| AUTHZ-09 | Separation of Duties | Creator or submitter cannot approve; tenant segregation rules on role combinations, refused in the database (`identity/sod-rules.ts`) | `segregation.test.ts`, `sod-rules.test.ts` | Tests | 🟢 Built, tested |
| AUTHZ-10 | RLS on all tenant tables | Row-level security policies (migration `20261206100900` and later) | `tenant-isolation.test.ts` | Tests | 🟢 Built, tested |
| AUTHZ-11 | Application role `NOBYPASSRLS` | Requests run as `impact_api` (no BYPASSRLS, not superuser; `DATABASE_APP_URL`); `impact_erp_app` is NOBYPASSRLS too | `tenant-isolation.test.ts` (direct RLS) | Tests | 🟢 Built, tested |
| AUTHZ-12 | Maintenance role `BYPASSRLS` | `impact_erp_maintenance` exists with BYPASSRLS | — | — | 🟠 Partly: no break-glass flow or audit of its use (T-031) |
| AUTHZ-13 | Idempotency on mutating ops | An idempotency key in the body of money-moving and document-creating requests (locked per key; a repeat returns the original); the `Idempotency-Key` header is allowed but not required | Many route tests (repeat returns the same record) | Tests | 🟢 Built, tested (in the body, not a header) |

---

## 4. RLS Negative Test Suite (F-36)

### 4.1 Test Matrix (Must Pass 100%)

| Test ID | Scenario | Setup | Action | Expected | Table Coverage |
|---------|----------|-------|--------|----------|----------------|
| RLS-T01 | Cross-tenant read | Tenant A user, Tenant A entity | Read Tenant B data | 403 / 0 rows | All tenant tables |
| RLS-T02 | Cross-entity read | Tenant A user, Entity 1 | Read Entity 2 (same tenant) | 403 / 0 rows | All entity tables |
| RLS-T03 | Cross-entity write | Tenant A user, Entity 1 | Write Entity 2 (same tenant) | 403 / 0 rows | All entity tables |
| RLS-T04 | Platform operator financial access | Platform operator user | Read any tenant financial data | 403 | All financial tables |
| RLS-T05 | Cross-tenant user creation | Tenant A admin | Create user in Tenant B | 403 | `user`, `membership` |
| RLS-T06 | Direct DB query (no RLS context) | Direct psql connection | `SELECT * FROM journal_entry` | 0 rows | All tenant tables |
| RLS-T07 | SQL injection in tenant_id | App context Tenant A | `WHERE tenant_id = 'x' OR 1=1` | 0 rows | All tenant tables |
| RLS-T08 | Cross-branch read | User with Branch A scope | Read Branch B data | 403 | `branch`, `warehouse`, `cashbox` |
| RLS-T09 | Cross-department payroll | User with Dept A scope | Read Dept B payroll | 403 | `employee`, `payroll_run` |
| RLS-T10 | No RLS context returns empty | No `SET LOCAL` | `SELECT * FROM account` | 0 rows | All tenant tables |

### 4.2 Test Harness (`packages/testing/src/rls-test-harness.ts`)
- Automated for ALL tenant-scoped tables (23 tables)
- Runs in CI on every PR
- Must pass 100% for merge

### 4.3 Where the code stands (checked 2026-12-26)

The planned harness file was not written; the same checks live in the API's integration tests, which run in CI on every pull request. Checked by Claude Code (automated reading, not an independent verifier).

| Test ID | What the code does | Test | Status |
|---------|--------------------|------|--------|
| RLS-T01 | Every request runs as the database role `impact_api` (no superuser, no RLS bypass) with the signed-in tenant set; policies filter on that setting | `accounting/tenant-isolation.test.ts` (tenant A cannot read, reverse or use tenant B's records); `src/integration.test.ts`; `attachments.test.ts` | 🟢 Built, tested |
| RLS-T02 | Roles are tenant-wide: a user sees every company of the tenant. Company-scoped roles are part of T-030 and await a decision | — | 🔴 Not built |
| RLS-T03 | As RLS-T02. Writes naming another company's account or record on a journal line are refused (JLC01) | `accounting/cross-company.test.ts` | 🟠 Partly |
| RLS-T04 | Platform operators hold platform permissions only, and no tenant data | `identity/role-permissions.test.ts` ("gives platform operators platform access but no tenant data") | 🟢 Built, tested |
| RLS-T05 | A new user joins the signed-in tenant: the tenant comes from the token, not the request. A tenant admin cannot grant `platform_operator` | `identity/identity.test.ts` ("cannot read users outside the tenant", "a tenant admin cannot grant platform_operator") | 🟢 Built, tested |
| RLS-T06 | With no tenant set the API role sees no tenant rows (fail closed) | `tenant-isolation.test.ts` ("sees no tenant rows without a tenant") | 🟢 Built, tested |
| RLS-T07 | Values are passed to SQL as parameters, and RLS filters on the session's tenant setting, so a widened WHERE clause still returns only the tenant's rows | `tenant-isolation.test.ts` ("cannot update another tenant's rows or move rows into another tenant") | 🟠 No dedicated injection test |
| RLS-T08 | Branch scopes are part of T-030 and await a decision | — | 🔴 Not built |
| RLS-T09 | Department scopes are part of T-030 and await a decision | — | 🔴 Not built |
| RLS-T10 | As RLS-T06 | `tenant-isolation.test.ts` | 🟢 Built, tested |
| Coverage | Every table has row-level security with at least one policy, except 8 listed with reasons (shared reference lists, the migration log, and sign-in tables the API role cannot write). The test fails when a new table is added without RLS | `tenant-isolation.test.ts` ("has row-level security, with a policy, on every table but the listed ones", "limits the API role on …") | 🟢 Built, tested (149 tables with RLS on 2026-12-26) |

---

## 5. Data Protection & Encryption Verification

Checked against the code on 2026-12-26, as section 2. ⚪ marks what is set where the system is deployed, not in this code.

| Req ID | Requirement | Implementation | Test | Evidence | Status |
|--------|-------------|----------------|------|----------|--------|
| ENCR-01 | TLS 1.3 in transit | Not in the code: set on the reverse proxy or load balancer when deployed | — | — | ⚪ Deployment setting, not yet deployed |
| ENCR-02 | mTLS service-to-service | — | — | — | ⚪ Deployment setting, not yet deployed |
| ENCR-03 | AES-256-GCM at rest (DB) | Not in the code: volume or managed-database encryption | — | — | ⚪ Deployment setting, not yet deployed |
| ENCR-04 | AES-256 at rest (Files) | Files go to a local store or an S3-compatible store (`services/s3-storage.ts`); server-side encryption is the bucket's setting | `s3-storage.test.ts` | — | ⚪ Deployment setting; live MinIO check not done |
| ENCR-05 | Secrets never in code/config | Secrets come from environment variables or `.secrets/` files (gitignored); TruffleHog scans each pull request (`.github/workflows/ci.yml`) | CI secret scan | CI log | 🟠 Partly: an old commit (`c531433`) still holds compose passwords, accepted for PR #1; no vault |
| ENCR-06 | Field-level encryption (PII/Payroll) | — | — | — | 🔴 Not built |
| ENCR-07 | Key rotation (DEK annual, KEK per Vault) | — | — | — | 🔴 Not built (no field-level keys yet) |
| ENCR-08 | TLS cert auto-rotation | — | — | — | ⚪ Deployment setting, not yet deployed |
| ENCR-09 | JWT signing key rotation (quarterly) | Tokens are signed and checked with `jose` (`middleware/auth.ts`). Changing the key without signing everyone out (2026-12-26, `utils/jwt-keys.ts`): set `JWT_SECRET_PREVIOUS` to the old key and `JWT_SECRET` to a new one, restart, and remove `JWT_SECRET_PREVIOUS` once `JWT_REFRESH_EXPIRY` (7 days) has passed. New tokens use the new key; access and refresh tokens of the old key are accepted until they expire; expiry, issuer and audience are checked as before. To cut off every old token at once (a leaked key), change `JWT_SECRET` without setting the previous key | `utils/jwt-keys.test.ts` | Tests | 🟠 Partly: the change is supported and tested; no schedule or recorded drill yet |
| ENCR-10 | Browser security headers on the web app | `apps/web/next.config.js` (2026-12-26): Content-Security-Policy (only the app's own scripts, styles, fonts, images and data; no plugins, outside forms or framing; inline scripts and styles allowed, as Next.js hydrates with inline scripts; eval and websockets only on the dev server), X-Frame-Options DENY, nosniff, Referrer-Policy, Permissions-Policy (no camera, microphone, location, payment), the old X-XSS-Protection filter off. The image optimiser no longer fetches from any https host (it was an open proxy; no screen used it). The API sets its own headers with @fastify/helmet | `e2e/support.ts` fails a browser test on anything the policy blocks; every screen is walked in `rtl-all-screens.e2e.ts`, which also checks a load from another origin is blocked and reported | Tests | 🟢 Built, tested (no nonce: inline scripts are allowed) |

---

## 6. Audit Log Verification (ADR-011)

Checked against the code on 2026-12-26, as section 2. ⚪ marks what is set where the system is deployed, not in this code.

| Req ID | Requirement | Implementation | Test | Evidence | Status |
|--------|-------------|----------------|------|----------|--------|
| AUDIT-01 | Append-only `audit_event` table | Updates and deletes refused, even by the owner (migration `20261207110100`) | `audit.test.ts` (refuses updates and deletes; app role read-only) | Tests | 🟢 Built, tested |
| AUDIT-02 | Hash chaining (SHA-256) | Each event hashed with the previous one | `audit.test.ts` (verifies the chain, intact under concurrent writes, detects a tampered event) | Tests | 🟢 Built, tested |
| AUDIT-03 | All audited actions logged | A trigger on every business table writes an event in the same transaction; sign-in, sign-out, refresh, password and second-factor changes recorded as auth events | `audit.test.ts` (trigger on every business table; logins, logout, password change) | Tests | 🟢 Built, tested |
| AUDIT-04 | Before/after state captured | `before_state`, `after_state`, secrets redacted | `audit.test.ts` (insert with state; password change without the hash) | Tests | 🟢 Built, tested |
| AUDIT-05 | Correlation ID linking | The request id is stored as `correlation_id` on every event of the request | `audit.test.ts` (actor, request id, entity and state) | Tests | 🟢 Built, tested |
| AUDIT-06 | Tenant/entity scoping | `tenant_id` and the company on each event; reads limited to the caller's tenant | `audit.test.ts` (the caller's tenant only) | Tests | 🟢 Built, tested |
| AUDIT-07 | Retention policy enforced | — | — | — | 🔴 Not built: the retention period awaits a decision |
| AUDIT-08 | Separate auditor read path | A read-only external auditor role with an end date (`identity/external-auditors.ts`); the app role can only read the audit table | `external-auditors.test.ts`, `audit.test.ts` | Tests | 🟢 Built, tested (a role, not a replica) |

---

## 7. Security Testing Verification

### 7.1 Automated Security Gates (CI)

| Scan | Tool | Frequency | Fail Threshold | Evidence | Status |
|------|------|-----------|----------------|----------|--------|
| SAST | Semgrep / CodeQL | Every PR | Any high/critical | CI log | 🔴 Not built (ESLint and TypeScript strict run on every PR, but no security analyser) |
| Dependency | npm audit + OWASP DepCheck | Every PR | Critical/High | CI log | 🟢 `npm audit --audit-level=high` fails the build on every PR and push to main/develop (no OWASP DepCheck) |
| Container | Trivy / Grype | Every build | Critical/High | CI log | 🟠 Trivy scans the file system (not the built images) for critical/high findings and uploads them to code scanning; it does not fail the build |
| Secrets | TruffleHog / GitLeaks | Every commit | Any detected | CI log | 🟢 TruffleHog scans the pushed commit range and fails on verified or unknown secrets |
| License | `scripts/check-licenses.mjs` (2026-12-26; reads package-lock.json, no outside service) | Every PR (CI "Architecture Boundaries" job, `npm run test:licenses`) | A licence not on the allowed list (permissive licences) and not a reviewed exception: GPL, AGPL, SSPL, LGPL, missing or unknown | CI log | 🟢 730 packages pass; reviewed exceptions: sharp's libvips (LGPL-3.0, shared library, unmodified) and two dev tools whose LICENSE file is MIT. Tested in `check-licenses.test.mjs`. Licences are as the packages declare them; not checked against their source |

### 7.2 Penetration Testing Scope

| Area | Frequency | Scope | Evidence | Status |
|------|-----------|-------|----------|--------|
| Application | Annual (3rd party) | OWASP Top 10 + Financial app specifics | Pen test report | 🟡 Planned |
| Infrastructure | Quarterly (automated) | CIS Benchmarks, Cloud config | Scan report | 🟡 Planned |
| API | Per major release | AuthZ, injection, rate limiting | Test report | 🟡 Planned |
| Mobile/Web | Annual | XSS, CSRF, storage, auth flows | Test report | 🟡 Planned |

### 7.3 Vulnerability Management

| Severity | Patch SLA | Process | Evidence | Status |
|----------|-----------|---------|----------|--------|
| Critical/High | 72 hours | Emergency patch | Patch log | 🟡 Planned |
| Medium | 30 days | Scheduled patch | Patch log | 🟡 Planned |
| Low | Next release | Scheduled patch | Patch log | 🟡 Planned |

---

## 8. Incident Response Verification

| Req ID | Requirement | Implementation | Test | Evidence | Status |
|--------|-------------|----------------|------|----------|--------|
| IR-01 | P0 response: 1 hour | PagerDuty + Slack + runbook | Drill: simulated breach | Drill log | 🟡 Planned |
| IR-02 | P1 response: 4 hours | Slack + runbook | Drill: simulated exploit | Drill log | 🟡 Planned |
| IR-03 | Breach notification (Law 81/2018) | Template + process | Legal review | Legal sign-off | 🟡 Planned |
| IR-04 | Forensic readiness | Log retention, correlation IDs | Drill: log analysis | Drill log | 🟠 Partly: every audit event carries the request id (AUDIT-05) and the audit chain detects tampering (AUDIT-02); log retention awaits the retention decision (AUDIT-07); no drill run |

---

## 9. Support Bundle Verification (On-Prem)

| Req ID | Requirement | Implementation | Test | Evidence | Status |
|--------|-------------|----------------|------|----------|--------|
| SB-01 | Generates sanitized bundle | `scripts/support-bundle.mjs` (`npm run support:bundle`; Node only, no shell or extra package), packed with the system's tar | Run against the development installation on 2026-12-26 | 8-file bundle | 🟢 Built, run |
| SB-02 | Redacts secrets | Every file is redacted before it is written: URL passwords, password/secret/token/key/cookie settings, bearer tokens, JSON web tokens, private keys, e-mail addresses, card numbers (network prefix and Luhn check), IBANs. Settings show names only, except a short list of harmless ones; database URLs lose user and password | `scripts/support-bundle.test.mjs` (CI: Architecture Boundaries job) | Test output | 🟢 Built, tested (no national ID pattern: none is defined for Lebanon yet) |
| SB-03 | Includes diagnostics | System, package versions and commit, the app's settings, containers and their recent logs, PostgreSQL (version, size, connections, migration log, RLS count; no business rows), the API health answers (which include Redis), chosen log files, and the network (`network.json`: interfaces without hardware addresses, proxy settings without credentials, and for each service the settings name (database, Redis, S3, SMTP, the API) its DNS answer and whether a TCP connection opens; no other host is contacted) | `support-bundle.test.mjs` (SB-03 cases); run against the development installation on 2026-12-26: database, Redis and API resolved and open | Bundle contents | 🟢 Built, tested, run |
| SB-04 | No PII/credentials | The finished bundle is scanned again with the same detectors; if anything is found it is deleted and the script fails, naming only the file and the kind | `support-bundle.test.mjs` ("names the files that still hold something sensitive"); development run checked against the development passwords and `.env` values: none present | Test output | 🟢 Built, tested (own detectors, not TruffleHog) |

---

## 10. Security Verification Checklist (Phase 1 Closure)

| Category | Requirement | Verified | Evidence Link |
|----------|-------------|----------|---------------|
| **Authentication** | All 14 auth requirements implemented & tested | ☐ | — |
| **Authorization** | All 13 authz requirements implemented & tested | ☐ | — |
| **RLS** | 100% negative tests pass on all 23 tenant tables | ☐ | — |
| **Encryption** | All 9 encryption requirements verified | ☐ | — |
| **Audit Log** | All 8 audit requirements verified | ☐ | — |
| **Security Gates** | All 5 CI scans pass (zero critical/high) | ☐ | — |
| **Pen Testing** | Annual pen test scheduled; quarterly infra scans | ☐ | — |
| **Vuln Mgmt** | SLA process documented; critical patch < 72h | ☐ | — |
| **Incident Response** | Runbooks documented; quarterly drills | ☐ | — |
| **Support Bundle** | On-prem bundle generates, sanitizes, redacts | ☐ | — |

---

## 11. Verification Evidence Log

| Verification | Date | Verifier | Result | Evidence |
|--------------|------|----------|--------|----------|
| Authentication requirements (section 2) compared with the code and its tests | 2026-12-26 | Claude Code (automated reading, not an independent verifier) | 10 built and tested, 2 partly built, 2 not built at first; the same day AUTH-02 gained a local guessable-password check and AUTH-11 a new-device email (now 11 built, 1 partly, 2 not built) | Section 2 table |
| Authorization requirements (section 3) compared with the code and its tests | 2026-12-26 | Claude Code (automated reading, not an independent verifier) | 8 built and tested, 3 partly built, 2 not built at first; the same day AUTHZ-01 gained the route-guard test (now 9 built, 2 partly, 2 not built) | Section 3 table |
| Data protection (section 5) and audit log (section 6) compared with the code and its tests | 2026-12-26 | Claude Code (automated reading, not an independent verifier) | Encryption: 5 deployment settings, 2 partly, 2 not built. Audit: 7 built and tested, 1 not built (retention) | Sections 5 and 6 |
| RLS tests (section 4) and CI security scans (section 7.1) compared with the code and the CI workflow | 2026-12-26 | Claude Code (automated reading, not an independent verifier) | RLS: 6 built and tested, 2 partly, 3 not built (scopes await T-030); a new test checks RLS on every table. Scans: 2 built, 1 partly, 2 not built | Sections 4.3 and 7.1 |
| Support bundle (section 9) built and run; incident response (section 8) checked | 2026-12-26 | Claude Code (automated reading and a development run, not an independent verifier) | SB-01, SB-02, SB-04 built and tested; SB-03 partly (no network diagnostics). IR-01..03 are processes not yet in place; IR-04 partly | Sections 8 and 9 |
| Support bundle network diagnostics (SB-03) added and run | 2026-12-26 | Claude Code (automated test and a development run, not an independent verifier) | SB-03 built: interfaces, proxies and a DNS and TCP check of each configured service | Section 9 |

---

*This document is updated each sprint as security features are implemented and verified. At Phase 1 closure, all checklist items must be verified with evidence links.*