# Impact Accounting System (IAS)

A complete, international-ready enterprise resource planning platform with Lebanon as the first localization target.

## Documentation

- **Progress**: [docs/PROGRESS.md](docs/PROGRESS.md): what is done, tested and left
- **Phase 0 Deliverables**: `docs/phase-0/`
  - Discovery report, PRD, domain model, architecture, accounting engine spec, security model, Lebanon localization, i18n/RTL spec, deployment ops, test strategy, ADR register, risk register, MVP backlog, closure record
- **Phase 1 Planning**: `docs/phase-1/`
  - Implementation plan, traceability matrix, task register, ADR status, pending decisions, migration register, security verification, risk register, spike templates

## Architecture

- **Frontend**: Next.js 16 (App Router) + React 19 + TypeScript
- **Backend**: Node.js 22 + TypeScript (Fastify)
- **Database**: PostgreSQL 17 with Row-Level Security
- **Cache/Queue**: Redis 7 + pg-boss
- **File Storage**: S3-compatible (cloud) / filesystem (on-prem)
- **Deployment**: Docker Compose (dev), ECS Fargate/K8s (cloud), Docker Compose/K3s (on-prem)

## Getting Started

### Prerequisites

- Node.js 22+
- npm 10+
- Docker Desktop (PostgreSQL and Redis run in it)

### Quick Start

```bash
# Clone and install
git clone <repo>
cd impact-erp
npm ci

# Settings for development. Production refuses to start with this file's example secrets.
cp .env.example .env

# Start the database (port 5433) and Redis
docker compose up -d

# Build the shared packages (the migration runner is one of them), then create the tables
npm run build:packages
set -a; . ./.env; set +a     # the migration command reads the environment, not .env
npm run db:migrate:up

# Create the API's own database role. It is limited to one tenant's rows at a time; its password
# must be the one in DATABASE_APP_URL.
docker exec -i impact-erp-db psql -U impact -d impact_erp -v api_password=impact_api_dev < scripts/create-api-db-role.sql

# Add a sample company, and a user to sign in with (asks for a password)
docker exec -i impact-erp-db psql -U impact -d impact_erp < scripts/smoke-seed.sql
npm run dev:user

# Start the web app (http://localhost:3000) and the API (http://localhost:3001)
npm run dev
```

In PowerShell, `<` does not work: use `Get-Content scripts/create-api-db-role.sql | docker exec -i ...` instead,
and `$env:DATABASE_URL = '...'` (the value in `.env`) instead of the `set -a` line.

### Development

```bash
# Run all tests (the API's need the database and Redis, as set up above)
npm run test

# Run specific test suites
npm run test:unit            # shared packages and the web app; no database needed
npm run test:integration     # the API, tenant isolation (RLS) included
npm run test:e2e             # browser tests, against a stand-in API
npm run test:boundaries      # imports between modules
npm run test:licenses        # licences of the dependencies
npm run test:web-api-calls   # the web app only calls routes the API publishes
npm run test:scripts         # the scripts in scripts/

# Lint and typecheck
npm run lint
npm run typecheck

# Build
npm run build
```

### Moving to PostgreSQL 17

A development database made with PostgreSQL 16 is exported from the old version and loaded into the new one.
The old files stay in their own Docker volume (`<project>_pgdata`) until you remove it. Stop the API first. In Git Bash:

```bash
# While the container still runs version 16
docker exec impact-erp-db pg_dumpall -U impact > impact-erp-16.sql

# Start version 17 with an empty volume, and load the export. Two messages are expected:
# "role impact already exists" and "database impact_erp already exists"
docker compose up -d db
docker exec -i impact-erp-db psql -q -U impact -d postgres < impact-erp-16.sql
```

The export holds the whole database, passwords' hashes included: keep it out of git and delete it when done.

### Docker Development

`docker/docker-compose.yml` runs everything in containers built from this repository. The top of that
file lists the passwords and keys it needs and the first-start steps (tables, the API's database role).
For a real server, with email, backups and alerts, follow [docs/SERVER_SETUP.md](docs/SERVER_SETUP.md).

```bash
docker compose -f docker/docker-compose.yml up -d --build api app worker proxy backup monitor

# View logs
docker compose -f docker/docker-compose.yml logs -f api

# Check three built images: each starts against a throwaway database and must answer
bash scripts/check-images.sh impact-erp/api impact-erp/app impact-erp/worker
```

Run the API image with `docker/seccomp-chromium.json` (see `docker/Dockerfile.api`), or it cannot make PDFs,
and with a volume on `/app/storage/attachments`, or attached files are lost with the container.

The people who use it every day have their own guide: [docs/USER_GUIDE.md](docs/USER_GUIDE.md), also in Arabic:
[docs/USER_GUIDE.ar.md](docs/USER_GUIDE.ar.md). Each has a Word copy to print or send:
[docs/USER_GUIDE.docx](docs/USER_GUIDE.docx) and [docs/USER_GUIDE.ar.docx](docs/USER_GUIDE.ar.docx).

People open the front proxy (Caddy, `docker/Caddyfile`), at http://localhost unless `SITE_ADDRESS` is set.
For real use set `SITE_ADDRESS=https://<your domain>` and `NODE_ENV=production` in `docker/.env`. The domain
must point to the machine and ports 80 and 443 must be open: Caddy then gets the HTTPS certificate by itself.
The API counts sign-in attempts by the address the proxy reports, so keep ports 3000 and 3001 closed to
the outside, as the compose file does. PostgreSQL, Redis, PgBouncer and pgAdmin answer only from the machine
itself too; from another computer, use an SSH tunnel.

The web image fixes the API's address when it is **built**: `/api` calls are forwarded to
`NEXT_PUBLIC_API_URL` (default `http://localhost:3001`). Setting it on the running container has no effect.

```bash
docker build -f docker/Dockerfile.app --build-arg NEXT_PUBLIC_API_URL=http://api:3001 -t impact-erp/app .
```

## Project Structure

```
impact-erp/
├── apps/
│   ├── web/          # Next.js frontend
│   └── api/          # Backend API (modular monolith)
├── packages/
│   ├── domain/       # Shared domain primitives (Money, Date, UUID, Result)
│   ├── testing/      # Test factories, property tests
│   ├── api-contracts/ # OpenAPI/TypeScript contracts
│   ├── db/           # Migration runner
│   ├── eslint-config/ # Shared ESLint config
│   └── tsconfig/     # Shared TypeScript config
├── apps/
├── docker/
│   ├── Dockerfile.api
│   ├── Dockerfile.app
│   ├── Dockerfile.worker
│   └── docker-compose.yml
├── migrations/       # SQL migrations (golang-migrate format)
├── init-scripts/     # PostgreSQL init scripts
├── docs/
│   ├── phase-0/      # Phase 0 deliverables
│   └── phase-1/      # Phase 1 planning
├── scripts/          # Operational scripts
└── .github/workflows/ # CI/CD pipelines
```

## Key Technologies

| Layer | Technology |
|-------|------------|
| Frontend | Next.js 16, React 19, TypeScript, plain CSS (`apps/web/src/app/globals.css`) |
| Backend | Node.js 22, TypeScript, Fastify |
| Database | PostgreSQL, Row-Level Security |
| Cache/Queue | Redis 7, pg-boss |
| Testing | Vitest, Playwright, fast-check |
| CI/CD | GitHub Actions |
| Deployment | Docker, ECS Fargate/K8s (cloud), Docker Compose/K3s (on-prem) |

## Key Features

- **Multi-tenancy**: Shared schema with PostgreSQL RLS
- **Accounting**: Double-entry, immutable journals, posting service, multi-currency
- **Localization**: English + Arabic (full RTL), Lebanon tax/VAT/NSSF
- **Security**: RLS, RBAC with SoD, MFA (TOTP/WebAuthn), audit log with hash chaining
- **Deployment**: Cloud (ECS Fargate) + On-premises (Docker Compose/K3s)
- **Observability**: OpenTelemetry, Prometheus, Grafana

## License

Proprietary - Impact Accounting System

## Phase Status

- **Phase 0**: ✅ Complete (discovery & documentation)
- **Phase 1**: 🚧 In Progress (MVP-0 implementation)
- **Phase 2**: ⏳ Planned (MVP-1: AR/AP/Cash)
- **Phase 3**: ⏳ Planned (MVP-2: Sales/Procurement/Inventory)
- **Phase 4**: ⏳ Planned (MVP-3: Assets/Tax/Payroll/Projects)
- **Phase 5**: ⏳ Planned (MVP-4: Consolidation/Advanced Reporting)

## Contributing

1. Follow the [coding standards](eslint.config.js)
2. Write tests for new features
3. Update documentation
3. Follow [conventional commits](https://www.conventionalcommits.org/)
4. Open PR with description and test evidence
