# Impact ERP

A complete, international-ready enterprise resource planning platform with Lebanon as the first localization target.

## Documentation

- **Phase 0 Deliverables**: `docs/phase-0/`
  - Discovery report, PRD, domain model, architecture, accounting engine spec, security model, Lebanon localization, i18n/RTL spec, deployment ops, test strategy, ADR register, risk register, MVP backlog, closure record
- **Phase 1 Planning**: `docs/phase-1/`
  - Implementation plan, traceability matrix, task register, ADR status, pending decisions, migration register, security verification, risk register, spike templates

## Architecture

- **Frontend**: Next.js 15 (App Router) + React 19 + TypeScript
- **Backend**: Node.js 22 + TypeScript (Fastify or Next.js API Routes)
- **Database**: PostgreSQL 17 with Row-Level Security
- **Cache/Queue**: Redis 7 + pg-boss
- **File Storage**: S3-compatible (cloud) / filesystem (on-prem)
- **Deployment**: Docker Compose (dev), ECS Fargate/K8s (cloud), Docker Compose/K3s (on-prem)

## Getting Started

### Prerequisites

- Node.js 22+
- npm 10+
- Docker Desktop
- PostgreSQL 17 (via Docker)

### Quick Start

```bash
# Clone and install
git clone <repo>
cd impact-erp
npm ci

# Start development stack
docker compose up -d

# Run migrations
npm run db:migrate:up

# Seed reference data
npm run db:seed

# Start development servers
npm run dev
```

### Development

```bash
# Run all tests
npm run test

# Run specific test suites
npm run test:unit
npm run test:integration
npm run test:property
npm run test:rls

# Lint and typecheck
npm run lint
npm run typecheck

# Build
npm run build
```

### Docker Development

```bash
# Full stack with hot reload
docker compose up --build

# View logs
docker compose logs -f app
docker compose logs -f worker
```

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
│   ├── ui/           # Design system, components
│   ├── db/           # Database client, migrations, seed
│   ├── eslint-config/ # Shared ESLint config
│   └── tsconfig/     # Shared TypeScript config
├── apps/
├── docker/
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
| Frontend | Next.js 15, React 19, TypeScript, Tailwind CSS, shadcn/ui |
| Backend | Node.js 22, TypeScript, Fastify/Next.js API Routes |
| Database | PostgreSQL 17, Row-Level Security |
| Cache/Queue | Redis 7, pg-boss |
| Testing | Vitest, Playwright, Testcontainers, fast-check |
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

Proprietary - Impact ERP

## Phase Status

- **Phase 0**: ✅ Complete (discovery & documentation)
- **Phase 1**: 🚧 In Progress (MVP-0 implementation)
- **Phase 2**: ⏳ Planned (MVP-1: AR/AP/Cash)
- **Phase 3**: ⏳ Planned (MVP-2: Sales/Procurement/Inventory)
- **Phase 4**: ⏳ Planned (MVP-3: Assets/Tax/Payroll/Projects)
- **Phase 5**: ⏳ Planned (MVP-4: Consolidation/Advanced Reporting)

## Contributing

1. Follow the [coding standards](.eslintrc.js)
2. Write tests for new features
3. Update documentation
3. Follow [conventional commits](https://www.conventionalcommits.org/)
4. Open PR with description and test evidence