# 08_DEPLOYMENT_OPERATIONS.md — Impact Erp Deployment & Operations

**Status:** Phase 0 design baseline  
**Source:** `02_SOLUTION_ARCHITECTURE.md §2.10`, `04_PHASE_0_DISCOVERY_AND_GATES.md §4.2 W6`, ADR-007, ADR-012  
**Date:** 2026-12-06

---

## 1. Deployment Profiles

### 1.1 Profile Comparison

| Aspect | Shared SaaS | Dedicated Cloud | On-Premises |
|--------|-------------|-----------------|-------------|
| **Application** | Shared cluster (ECS/EKS) | Isolated cluster/namespace | Docker Compose / K3s |
| **Database** | Shared PG + RLS | Dedicated PG instance | Customer-managed PG |
| **File Storage** | S3 (shared bucket, prefixed) | Dedicated S3 bucket | Local filesystem / MinIO |
| **Cache/Queue** | Shared Redis + pg-boss | Dedicated Redis | Local Redis / pg-boss |
| **Networking** | VPC + ALB + WAF | Dedicated VPC | Customer network |
| **TLS** | Managed (ACM) | Managed (ACM) | Customer certs / Let's Encrypt |
| **Backups** | Automated (RPO 15min) | Automated (RPO 15min) | Customer responsibility (tooling provided) |
| **Monitoring** | Platform-managed | Platform-managed | Customer-managed (exporters provided) |
| **Upgrades** | Rolling (platform schedule) | Coordinated window | Customer-initiated (tooling provided) |
| **License** | Subscription | Subscription | Perpetual + maintenance |
| **Internet Required** | Yes | Yes | Only for license validation + updates |

---

## 2. Cloud Deployment (SaaS)

### 2.1 Infrastructure (AWS Reference)

```
┌─────────────────────────────────────────────────────────────────────────────┐
│                           SHARED SAAS ARCHITECTURE                          │
├─────────────────────────────────────────────────────────────────────────────┤
│                                                                             │
│  ┌──────────────┐     ┌──────────────┐     ┌────────────────────────────┐  │
│  │   CloudFront │────▶│     ALB      │────▶│  ECS Fargate (App + Workers)│  │
│  │   (CDN, WAF) │     │  (TLS Term)  │     │  • Service: impact-erp-api │  │
│  └──────────────┘     └──────────────┘     │  • Service: impact-erp-web │  │
│                                             │  • Tasks: workers, cron    │  │
│                                             │  • Auto-scaling (CPU/MEM)  │  │
│                                             └──────────────┬─────────────┘  │
│                                                            │                │
│                    ┌──────────────────────────────────────┼──────────────┐ │
│                    │                                      │              │ │
│              ┌──────▼──────┐                        ┌──────▼──────┐ ┌─────▼────┐│
│              │   RDS       │                        │ ElastiCache │ │   S3     ││
│              │ PostgreSQL  │                        │   (Redis)   │ │  (Files) ││
│              │  Multi-AZ   │                        │  Cluster    │ │          ││
│              │  (Shared)   │                        │             │ │          ││
│              └─────────────┘                        └─────────────┘ └──────────┘│
│                                                                             │
│  ┌──────────────────────────────────────────────────────────────────────┐   │
│  │                      Observability Stack                              │   │
│  │  CloudWatch Logs → Loki    │  Prometheus → Grafana    │  X-Ray/Tempo  │   │
│  └──────────────────────────────────────────────────────────────────────┘   │
│                                                                             │
└─────────────────────────────────────────────────────────────────────────────┘
```

### 2.2 Kubernetes Resources (EKS Alternative)

```yaml
# Key resources for EKS deployment
resources:
  namespace: impact-erp-prod
  deployment:
    api:
      replicas: 3 (min) - 20 (max)
      resources:
        requests: { cpu: "500m", memory: "1Gi" }
        limits: { cpu: "2000m", memory: "4Gi" }
      hpa:
        metrics: [cpu, memory, custom: http_requests_per_second]
    web:
      replicas: 2 (min) - 10 (max)
      resources:
        requests: { cpu: "250m", memory: "512Mi" }
        limits: { cpu: "1000m", memory: "2Gi" }
  statefulset:
    worker:
      replicas: 2 (min) - 10 (max)
      resources:
        requests: { cpu: "500m", memory: "1Gi" }
        limits: { cpu: "2000m", memory: "4Gi" }
  cronjob:
    daily-jobs: [depreciation, fx-reval, payroll-accrual, period-close-reminders]
    schedule: "0 2 * * *"  # 2 AM UTC
```

### 2.3 Database Configuration (Shared SaaS)

```sql
-- Connection pooling (PgBouncer)
pgbouncer:
  pool_mode: transaction
  max_client_conn: 10000
  default_pool_size: 100
  min_pool_size: 20
  reserve_pool_size: 10

-- RLS context setting (application responsibility)
-- Every request middleware executes:
SET LOCAL app.current_tenant_id = 'uuid';
SET LOCAL app.current_entity_id = 'uuid';
SET LOCAL app.current_user_id = 'uuid';

-- Read replicas for reporting
-- Async replication; reporting queries routed to replica
```

### 2.4 Secrets Management (Cloud)

```
AWS Secrets Manager / HashiCorp Vault
├── /impact-erp/prod/database/credentials
├── /impact-erp/prod/redis/credentials
├── /impact-erp/prod/jwt/signing-key
├── /impact-erp/prod/encryption/kek
├── /impact-erp/prod/s3/credentials
├── /impact-erp/prod/oidc/client-secret
├── /impact-erp/prod/smtp/credentials
└── /impact-erp/prod/webhook/secrets
```

---

## 3. On-Premises Deployment

### 3.1 Supported Platforms

| Component | Minimum | Recommended | Notes |
|-----------|---------|-------------|-------|
| **OS** | Ubuntu 22.04 LTS / RHEL 9 / Windows Server 2022 | Ubuntu 24.04 LTS | Docker Engine required |
| **Container Runtime** | Docker Engine 24+ / Podman 4+ | Docker 27+ | Rootless preferred |
| **Orchestration** | Docker Compose v2 | K3s / k0s (single-node) | K3s for HA |
| **PostgreSQL** | 16.x | 17.x | Customer-managed |
| **Redis** | 7.x | 7.2+ | For cache/queue |
| **Reverse Proxy** | nginx / Traefik / Caddy | Traefik | TLS termination |
| **CPU** | 8 vCPU | 16+ vCPU | Per app node |
| **RAM** | 16 GB | 32+ GB | Per app node |
| **Storage** | 100 GB SSD | 500+ GB NVMe | DB + files + logs |
| **Network** | 1 Gbps | 10 Gbps | Internal |

### 3.2 Docker Compose (Reference)

```yaml
# docker-compose.onprem.yml
version: '3.8'

services:
  postgres:
    image: postgres:17
    environment:
      POSTGRES_DB: impact_erp
      POSTGRES_USER: impact_erp
      POSTGRES_PASSWORD_FILE: /run/secrets/db_password
    volumes:
      - pgdata:/var/lib/postgresql/data
      - ./init-scripts:/docker-entrypoint-initdb.d
    secrets:
      - db_password
    healthcheck:
      test: ["CMD-SHELL", "pg_isready -U impact_erp"]
      interval: 10s
      timeout: 5s
      retries: 5
    deploy:
      resources:
        limits: { cpus: '4', memory: '8G' }

  redis:
    image: redis:7-alpine
    command: redis-server --appendonly yes --maxmemory 2gb --maxmemory-policy allkeys-lru
    volumes:
      - redisdata:/data
    healthcheck:
      test: ["CMD", "redis-cli", "ping"]
      interval: 10s

  app:
    image: impact-erp/app:${VERSION}
    environment:
      DATABASE_URL: postgresql://impact_erp:@postgres:5432/impact_erp
      REDIS_URL: redis://redis:6379
      NODE_ENV: production
      JWT_SECRET_FILE: /run/secrets/jwt_secret
      ENCRYPTION_KEK_FILE: /run/secrets/encryption_kek
      LICENSE_KEY_FILE: /run/secrets/license_key
    ports:
      - "3000:3000"
    depends_on:
      postgres:
        condition: service_healthy
      redis:
        condition: service_healthy
    secrets:
      - jwt_secret
      - encryption_kek
      - license_key
    deploy:
      resources:
        limits: { cpus: '2', memory: '4G' }
    healthcheck:
      test: ["CMD", "wget", "-q", "--spider", "http://localhost:3000/api/health"]
      interval: 30s
      timeout: 10s
      retries: 3

  worker:
    image: impact-erp/worker:${VERSION}
    environment:
      DATABASE_URL: postgresql://impact_erp:@postgres:5432/impact_erp
      REDIS_URL: redis://redis:6379
      NODE_ENV: production
    depends_on:
      postgres:
        condition: service_healthy
      redis:
        condition: service_healthy
    deploy:
      resources:
        limits: { cpus: '2', memory: '4G' }
    deploy:
      replicas: 2

  cron:
    image: impact-erp/worker:${VERSION}
    command: ["node", "dist/cron.js"]
    environment:
      DATABASE_URL: postgresql://impact_erp:@postgres:5432/impact_erp
      REDIS_URL: redis://redis:6379
    depends_on:
      postgres:
        condition: service_healthy
      redis:
        condition: service_healthy

  backup:
    image: impact-erp/backup:${VERSION}
    environment:
      DATABASE_URL: postgresql://impact_erp:@postgres:5432/impact_erp
      BACKUP_SCHEDULE: "0 1 * * *"  # 1 AM daily
      BACKUP_RETENTION_DAYS: 30
      S3_ENDPOINT: ${BACKUP_S3_ENDPOINT}
      S3_BUCKET: ${BACKUP_S3_BUCKET}
      S3_ACCESS_KEY_FILE: /run/secrets/backup_s3_access
      S3_SECRET_KEY_FILE: /run/secrets/backup_s3_secret
    volumes:
      - pgdata:/var/lib/postgresql/data:ro
    secrets:
      - backup_s3_access
      - backup_s3_secret

secrets:
  db_password: { file: ./secrets/db_password.txt }
  jwt_secret: { file: ./secrets/jwt_secret.txt }
  encryption_kek: { file: ./secrets/encryption_kek.txt }
  license_key: { file: ./secrets/license_key.txt }
  backup_s3_access: { file: ./secrets/backup_s3_access.txt }
  backup_s3_secret: { file: ./secrets/backup_s3_secret.txt }

volumes:
  pgdata:
  redisdata:
```

### 3.3 Offline License Validation

```
┌─────────────────────────────────────────────────────────────────────────────┐
│                        OFFLINE LICENSE ARCHITECTURE                         │
├─────────────────────────────────────────────────────────────────────────────┤
│                                                                             │
│  LICENSE JWT STRUCTURE:                                                     │
│  ┌─────────────────────────────────────────────────────────────────────┐   │
│  │ {                                                                   │   │
│  │   "iss": "impact-erp-licensing",                                    │   │
│  │   "sub": "tenant-uuid",                                             │   │
│  │   "aud": "impact-erp-onprem",                                       │   │
│  │   "exp": 1767225600,              // Unix timestamp (e.g., 2025-12-31)│   │
│  │   "iat": 1735689600,              // Issued at                       │   │
│  │   "jti": "license-uuid",                                                │   │
│  │   "scope": {                                                        │   │
│  │     "modules": ["accounting", "ar", "ap", "inventory", "payroll"],  │   │
│  │     "max_users": 50,                                                │   │
│  │     "max_entities": 5,                                              │   │
│  │     "features": ["consolidation", "advanced-reporting"]             │   │
│  │   },                                                                 │   │
│  │   "signature": "RS256(private_key)"                                 │   │
│  │ }                                                                   │   │
│  └─────────────────────────────────────────────────────────────────────┘   │
│                                                                             │
│  VALIDATION FLOW:                                                           │
│  1. App reads LICENSE_KEY_FILE at startup                                   │
│  2. Verify RS256 signature using embedded public key                       │
│  3. Check exp > now (with 30-day grace period cache)                       │
│  4. Check scope matches deployment                                          │
│  5. If exp < now + 30 days → WARN in logs, allow operation                 │
│  6. If exp < now → DENY startup (except grace period)                      │
│  7. Phone-home (optional): POST /license/validate to licensing server      │
│     - Only if internet reachable                                           │
│     - Returns updated license or revocation                                 │
│     - Caches result for 7 days                                             │
│                                                                             │
│  GRACE PERIOD: 30 days after expiry → full operation with warnings         │
│  HARD STOP: After grace period → read-only mode → then deny                │
│                                                                             │
└─────────────────────────────────────────────────────────────────────────────┘
```

### 3.4 Air-Gapped Installation Bundle

```
impact-erp-onprem-v1.0.0/
├── images/
│   ├── impact-erp-app-v1.0.0.tar.gz
│   ├── impact-erp-worker-v1.0.0.tar.gz
│   ├── impact-erp-backup-v1.0.0.tar.gz
│   ├── postgres-17.tar.gz
│   ├── redis-7-alpine.tar.gz
│   └── traefik-v3.tar.gz
├── docker-compose.yml
├── docker-compose.override.yml.example
├── init-scripts/
│   ├── 01-extensions.sql
│   ├── 02-rls-policies.sql
│   └── 03-migrations/ (all migration files)
├── secrets/
│   ├── .gitkeep
│   └── README.md (instructions for generating secrets)
├── config/
│   ├── default.yaml
│   ├── onprem.yaml
│   └── local.yaml.example
├── scripts/
│   ├── install.sh
│   ├── upgrade.sh
│   ├── backup.sh
│   ├── restore.sh
│   ├── health-check.sh
│   └── support-bundle.sh
├── licenses/
│   ├── public-key.pem (for JWT verification)
│   └── LICENSE_KEY.jwt (customer-specific)
└── README.md
```

**Installation:**
```bash
# 1. Load images
for img in images/*.tar.gz; do docker load < "$img"; done

# 2. Configure secrets
cp secrets/README.md secrets/
# Generate: db_password.txt, jwt_secret.txt, encryption_kek.txt, license_key.txt

# 3. Configure config/local.yaml
cp config/local.yaml.example config/local.yaml
# Edit: database URL, Redis URL, S3 settings, domain, TLS certs

# 4. Start
docker compose up -d

# 5. Verify
./scripts/health-check.sh
```

---

## 4. Backup & Restore Strategy

### 4.1 Backup Types & Schedule

| Backup Type | Frequency | Retention | Scope | RPO Target |
|-------------|-----------|-----------|-------|------------|
| **Continuous Archiving (WAL-G / pgBackRest)** | Continuous (WAL streaming) | 30 days | Full PG cluster | < 1 min |
| **Logical Backup (pg_dump)** | Daily 01:00 UTC | 90 days | Schema + data (per tenant/entity) | 24 hours |
| **File Storage Sync** | Every 6 hours | 30 days | S3/MinIO bucket | 6 hours |
| **Configuration Backup** | On change | 1 year | Config, secrets (encrypted), license | N/A |
| **Full System Image (On-prem)** | Weekly | 4 weeks | Entire VM/container host | 1 week |

### 4.2 Recovery Point / Time Objectives

| Deployment Tier | RPO | RTO | Test Frequency |
|-----------------|-----|-----|----------------|
| **Shared SaaS (Production)** | 15 minutes | 1 hour | Monthly |
| **Dedicated Cloud** | 15 minutes | 2 hours | Quarterly |
| **On-Premises (Customer)** | 1 hour (configurable) | 4 hours (customer) | Quarterly (customer) |

### 4.3 Backup Implementation (Cloud)

```yaml
# pgBackRest configuration (S3)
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
  backup-standby: y  # Backup from replica
  delta: y           # Page-level delta for faster incremental
```

### 4.4 Restore Procedures

#### Point-in-Time Recovery (PITR)
```bash
# Target: 2026-12-06 14:30:00 UTC
pgbackrest --stanza=main --type=time \
  --target-time="2026-12-06 14:30:00" \
  --target-action=promote \
  restore
```

#### Tenant/Entity Level Restore (Logical)
```bash
# Restore single tenant to new database
pg_restore -d impact_erp_restore \
  --jobs=4 \
  --schema=tenant_abc123 \
  --schema=entity_def456 \
  backup_20261206.dump
```

#### On-Premises Restore (Customer)
```bash
# Using provided script
./scripts/restore.sh \
  --backup-date 2026-12-06 \
  --target-time "14:30:00" \
  --s3-bucket my-backups \
  --s3-prefix impact-erp/
```

### 4.5 Disaster Recovery Runbook (Summary)

| Scenario | Detection | Response | Recovery |
|----------|-----------|----------|----------|
| **DB Primary Failure** | Health check fail / replica promotion | Auto-failover (RDS) / Manual (on-prem) | < 5 min (cloud) / < 30 min (on-prem) |
| **Region Outage** | Multi-AZ fail | Cross-region read replica promote | < 1 hour (pre-warmed) |
| **Data Corruption** | Checksum mismatch / audit alert | PITR to pre-corruption | RPO-based |
| **Ransomware/Deletion** | Immutable backup alert | Isolate → Restore from immutable backup | RPO + verification |
| **Complete Site Loss** | Multi-region health fail | DR region activation (DNS failover) | < 4 hours |

---

## 5. Upgrade & Release Management

### 5.1 Release Cadence

| Channel | Frequency | Audience | Support Window |
|---------|-----------|----------|----------------|
| **Edge** | Weekly | Internal, design partners | 1 week |
| **Stable (SaaS)** | Monthly | All SaaS tenants | 3 months |
| **LTS (On-prem)** | Quarterly | On-prem customers | 12 months |
| **Security Patch** | As needed | All | Immediate |

### 5.2 Versioning Scheme

```
MAJOR.MINOR.PATCH[-PRERELEASE]+BUILD

Examples:
1.0.0              # GA release
1.1.0              # Minor feature release
1.1.1              # Patch/bugfix
1.2.0-rc.1         # Release candidate
1.2.0-beta.3       # Beta
1.0.0-lts.1        # LTS maintenance
```

### 5.3 Migration Strategy

```typescript
// Migration runner (golang-migrate / custom)
interface Migration {
  version: string;           // "20261206143000"
  name: string;              // "add_fx_rate_source_table"
  up: string;                // SQL or TypeScript migration
  down: string;              // Rollback SQL (required)
  checksum: string;          // SHA256 of up+down
  requiresDowntime: boolean; // Default false
  estimatedDurationMs: number;
  affectedTables: string[];
}

// Migration execution rules:
const MIGRATION_RULES = {
  // All migrations run in single transaction (per migration)
  transactional: true,
  // Lock timeout for DDL
  lockTimeout: '30s',
  // Statement timeout
  statementTimeout: '10min',
  // Pre-deployment validation
  preChecks: [
    'disk_space > 2x migration size',
    'no long-running queries',
    'replication lag < 10s',
  ],
  // Post-deployment validation
  postChecks: [
    'row counts match expectations',
    'indexes valid',
    'RLS policies active',
    'application health checks pass',
  ],
  // Rollback trigger
  rollbackOn: ['health_check_fail', 'data_integrity_fail', 'timeout'],
};
```

### 5.4 Upgrade Procedures

#### Cloud (Zero-Downtime Rolling)
```bash
# 1. Deploy new version to staging namespace
kubectl apply -k overlays/staging

# 2. Run smoke tests against staging
./scripts/smoke-test.sh staging

# 3. Run migration (backward-compatible first)
kubectl exec -n prod deploy/migration-runner -- migrate up

# 4. Canary deploy (10% traffic)
kubectl set image deployment/api api=impact-erp/app:v1.2.0 -n prod
# Wait for health checks, monitor error rates

# 5. Full rollout
kubectl rollout status deployment/api -n prod

# 6. Post-deploy validation
./scripts/post-deploy-validation.sh prod

# 7. Cleanup old ReplicaSets
kubectl rollout undo deployment/api -n prod --to-revision=0  # if needed
```

#### On-Premises (Customer-Initiated)
```bash
# 1. Download release bundle
wget https://releases.impact-erp.com/v1.2.0/impact-erp-onprem-v1.2.0.tar.gz

# 2. Verify checksums & signatures
sha256sum -c checksums.sha256
cosign verify-blob --certificate cert.pem impact-erp-onprem-v1.2.0.tar.gz

# 3. Pre-upgrade checks
./scripts/pre-upgrade-check.sh v1.2.0

# 4. Backup (mandatory)
./scripts/backup.sh --pre-upgrade

# 5. Load new images
for img in images/*.tar.gz; do docker load < "$img"; done

# 6. Run migrations (downtime window)
docker compose run --rm migration-runner migrate up

# 7. Deploy new version
docker compose up -d --force-recreate

# 8. Post-upgrade validation
./scripts/post-upgrade-validation.sh

# 9. Mark upgrade complete
./scripts/mark-upgrade-complete.sh v1.2.0
```

### 5.5 Rollback Procedures

| Scenario | Rollback Method | Max Time |
|----------|----------------|----------|
| **Failed Deployment (Cloud)** | `kubectl rollout undo` | 5 minutes |
| **Migration Failure** | `migrate down` (single migration) | 10 minutes |
| **Data Corruption Post-Migration** | PITR to pre-migration | RPO + 30 min |
| **On-Prem Failed Upgrade** | `docker compose down && restore.sh --pre-upgrade` | 30 minutes |

---

## 6. Monitoring & Observability

### 6.1 Health Checks

| Endpoint | Purpose | Expected Response |
|----------|---------|-------------------|
| `GET /api/health` | Liveness | `200 OK { status: "healthy" }` |
| `GET /api/health/ready` | Readiness | `200 OK { checks: { db: true, redis: true, migrations: true } }` |
| `GET /api/health/startup` | Startup | `200 OK` when migrations complete |
| `GET /api/metrics` | Prometheus scrape | `200 OK` + Prometheus format |

### 6.2 Key Metrics (RED + Business)

```prometheus
# Request metrics (per endpoint)
http_requests_total{method, path, status, tenant}
http_request_duration_seconds{method, path, quantile}

# Business metrics
journals_posted_total{tenant, entity, period}
invoices_created_total{tenant, entity, type}
payroll_runs_completed_total{tenant, entity}
active_users{tenant}
storage_bytes{tenant}

# System metrics
pg_connections_active
pg_replication_lag_seconds
redis_memory_used_bytes
queue_depth{queue_name}
job_duration_seconds{job_type}
job_failures_total{job_type}
```

### 6.3 Alerting Rules (Critical)

| Alert | Condition | Severity | Notification |
|-------|-----------|----------|--------------|
| **API Down** | `up == 0` for 2min | P0 | PagerDuty + Slack |
| **DB Connections > 80%** | `pg_connections_active / max > 0.8` | P1 | Slack |
| **Replication Lag > 60s** | `pg_replication_lag_seconds > 60` | P1 | Slack |
| **Queue Depth > 1000** | `queue_depth > 1000` for 5min | P2 | Slack |
| **Job Failure Rate > 5%** | `rate(job_failures[5m]) / rate(job_total[5m]) > 0.05` | P2 | Slack |
| **Disk Space > 85%** | `disk_usage_percent > 85` | P1 | Slack |
| **Backup Failed** | `backup_success == 0` | P0 | PagerDuty |
| **License Expiring < 30d** | `license_expires - now() < 30d` | P2 | Email + Slack |

---

## 7. Support & Diagnostics

### 7.1 Support Bundle (On-Prem)

```bash
./scripts/support-bundle.sh
# Generates: support-bundle-<timestamp>.tar.gz containing:
# - docker compose ps, logs (last 10k lines each)
# - PostgreSQL: pg_stat_activity, pg_stat_statements, size, config
# - Redis: INFO, MEMORY STATS, CLIENT LIST
# - Application: config (secrets redacted), health, version
# - System: df -h, free -h, uptime, dmesg (last 100)
# - Network: ss -tlnp, iptables-save
# - No passwords, keys, tokens, PII
```

### 7.2 Log Redaction Rules

```yaml
# Log redaction patterns (applied before shipping)
redact:
  - pattern: '(?i)(password|secret|token|key|authorization)["\s:=]+[^"\s,}]+'
    replacement: '[REDACTED]'
  - pattern: '\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Z|a-z]{2,}\b'
    replacement: '[EMAIL_REDACTED]'
  - pattern: '\b\d{4}[\s-]?\d{4}[\s-]?\d{4}[\s-]?\d{4}\b'
    replacement: '[CARD_REDACTED]'
  - pattern: '\b\d{3}-\d{2}-\d{4}\b'
    replacement: '[SSN_REDACTED]'
```

---

## 8. Capacity Planning

### 8.1 Sizing Guidelines (Per Tenant/Entity)

| Workload | Small (1-10 users) | Medium (10-100) | Large (100-500) | Enterprise (500+) |
|----------|-------------------|-----------------|-----------------|-------------------|
| **API CPU** | 0.5 vCPU | 2 vCPU | 8 vCPU | 16+ vCPU (dedicated) |
| **API RAM** | 1 GB | 4 GB | 16 GB | 32+ GB |
| **Worker CPU** | 0.5 vCPU | 1 vCPU | 4 vCPU | 8+ vCPU |
| **Worker RAM** | 1 GB | 2 GB | 8 GB | 16+ GB |
| **PG CPU** | 1 vCPU | 4 vCPU | 16 vCPU | 32+ vCPU (dedicated) |
| **PG RAM** | 4 GB | 16 GB | 64 GB | 128+ GB |
| **PG Storage** | 50 GB | 500 GB | 2 TB | 10+ TB |
| **Redis** | 256 MB | 1 GB | 4 GB | 8+ GB (cluster) |
| **File Storage** | 10 GB | 100 GB | 1 TB | 10+ TB |

### 8.2 Shared SaaS Multi-Tenant Density

| Node Type | Max Tenants | Max Entities | Basis |
|-----------|-------------|--------------|-------|
| **API (2 vCPU, 4GB)** | 50 | 200 | CPU-bound at ~40 tenants |
| **Worker (2 vCPU, 4GB)** | 100 | 400 | Queue depth managed |
| **PG (db.r6g.xlarge)** | 200 | 1000 | Connections + storage |

---

## 9. Open Decisions

| # | Decision | Options | Recommendation | Status |
|---|----------|---------|----------------|--------|
| 1 | Primary cloud provider | AWS / Azure / GCP / Multi | AWS (mature managed services) | ❓ Pending |
| 2 | Kubernetes vs ECS Fargate | EKS / ECS Fargate / Self-managed K8s | ECS Fargate (simpler ops) | ❓ Pending |
| 3 | Database: RDS vs Aurora vs Self-managed | RDS PG / Aurora PG / Self-managed | RDS PG (cost/performance) | ❓ Pending |
| 4 | Backup tool | pgBackRest / WAL-G / AWS Backup | pgBackRest (features, S3 native) | ❓ Pending |
| 5 | On-prem orchestrator | Docker Compose / K3s / k0s / Nomad | K3s (HA, Kubernetes API) | ❓ Pending |
| 6 | License enforcement | JWT offline / Phone-home / Hybrid | Hybrid (JWT + optional phone-home) | ❓ Pending |
| 7 | Grace period duration | 15 / 30 / 60 days | 30 days | ❓ Pending |
| 8 | Support bundle automation | Manual / Scheduled / On-demand API | On-demand API + scheduled | ❓ Pending |
| 9 | Upgrade notification channel | Email / In-app / Webhook / All | In-app + Email | ❓ Pending |
| 10 | DR region strategy | Active-passive / Active-active / Pilot light | Pilot light (cost-effective) | ❓ Pending |

---

*This deployment document defines the operational baseline for all three deployment models. Exact infrastructure choices (cloud provider, K8s vs Fargate, etc.) require ADR approval before Phase 1 implementation.*