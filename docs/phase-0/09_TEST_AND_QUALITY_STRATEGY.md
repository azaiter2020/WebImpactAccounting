# 09_TEST_AND_QUALITY_STRATEGY.md — Impact Erp Test & Quality Strategy

**Status:** Phase 0 design baseline  
**Source:** `04_PHASE_0_DISCOVERY_AND_GATES.md §4.5, §4.6`, `01_PRODUCT_REQUIREMENTS.md §1.9`, Accounting Engine Spec  
**Date:** 2026-12-06

---

## 1. Quality Philosophy

| Principle | Practice |
|-----------|----------|
| **Shift Left** | Quality gates in CI; developers run full suite locally |
| **Property-Based Testing** | Financial invariants tested with generated inputs (fast-check) |
| **Contract Testing** | API contracts validated; module boundaries enforced |
| **Test Data Isolation** | Synthetic data only; no production data ever |
| **Deterministic Tests** | No flaky tests; fixed seeds for property tests |
| **Traceability** | Every requirement → test → evidence |

---

## 2. Test Pyramid & Gates

### 2.1 Required Automated Gates (from Blueprint §4.5)

| # | Gate | Tool | Trigger | Pass Criteria |
|---|------|------|---------|---------------|
| 1 | **Format/Lint** | ESLint + Prettier | Every commit | Zero errors; zero warnings (configurable) |
| 2 | **TypeCheck** | TypeScript `tsc --noEmit` | Every commit | Zero errors |
| 3 | **Unit Tests** | Vitest | Every commit | ≥ 80% line coverage; 100% on accounting domain |
| 4 | **Boundary Tests** | Madge / Custom | Every commit | Zero circular deps; module boundaries enforced |
| 5 | **Integration Tests** | Testcontainers + Vitest | Every PR | All integration tests pass against real PG |
| 6 | **RLS/Tenant Tests** | Custom suite | Every PR | 100% cross-tenant/entity negative tests pass |
| 7 | **Accounting Invariant Tests** | Vitest + fast-check | Every PR | All property tests pass; zero shrunk failures |
| 8 | **API Contract Tests** | Pact / OpenAPI validator | Every PR | Consumer/provider contracts match |
| 9 | **Build** | `docker build` + `next build` | Every PR | Successful build; no vulnerabilities |
| 10 | **Security/Dependency** | npm audit + Trivy + OWASP | Every PR | Zero critical/high; mediums reviewed |
| 11 | **Migration Tests** | Custom | Every PR | Up + down on test DB; data integrity |
| 12 | **Backup/Restore Rehearsal** | Custom | Release candidates | Successful restore + validation |

### 2.2 Test Distribution Target

```
                    ┌─────────────────────┐
                    │   E2E (Playwright)  │  ← 5%  (Critical user journeys)
                    ├─────────────────────┤
                    │  Integration Tests  │  ← 15% (Module interactions, DB)
                    ├─────────────────────┤
              ┌─────│  Contract Tests     │  ← 10% (API, module boundaries)
              │     ├─────────────────────┤
              │     │  Property Tests     │  ← 20% (Financial invariants)
              │     ├─────────────────────┤
              │     │    Unit Tests       │  ← 50% (Domain logic, pure functions)
              │     └─────────────────────┘
              │
         COVERAGE TARGET: 80% overall, 100% accounting domain
```

---

## 3. Test Data Strategy

### 3.1 Synthetic Data Only

| Rule | Enforcement |
|------|-------------|
| **No production data** | CI scans for real emails, VAT numbers, IBANs, national IDs |
| **No credentials** | Secret scanning (TruffleHog/GitLeaks) in CI |
| **Anonymized fixtures** | All test data generated programmatically |
| **Deterministic seeds** | Property tests use fixed seeds for reproducibility |
| **Data builders** | Factory functions per aggregate (not raw SQL) |

### 3.2 Test Data Factories

```typescript
// packages/testing/src/factories/
export const createTenant = (overrides?: Partial<Tenant>): Tenant => ({
  id: uuidv7(),
  name: `Test Tenant ${faker.number.int()}`,
  plan: 'PROFESSIONAL',
  status: 'ACTIVE',
  createdAt: new Date('2026-01-01T00:00:00Z'),
  ...overrides,
});

export const createLegalEntity = (tenantId: UUID, overrides?: Partial<LegalEntity>): LegalEntity => ({
  id: uuidv7(),
  tenantId,
  name: `Test Entity ${faker.number.int()}`,
  legalName: `Test Entity ${faker.number.int()} SAL`,
  baseCurrency: 'LBP',
  fiscalYearStart: 1, // January
  coaTemplate: 'LEBANESE_STANDARD',
  status: 'ACTIVE',
  ...overrides,
});

export const createAccount = (legalEntityId: UUID, overrides?: Partial<Account>): Account => ({
  id: uuidv7(),
  legalEntityId,
  code: `1${faker.string.numeric(3)}`,
  nameEn: faker.finance.accountName(),
  nameAr: `حساب ${faker.number.int()}`,
  accountType: faker.helpers.arrayElement(['ASSET', 'LIABILITY', 'EQUITY', 'REVENUE', 'EXPENSE']),
  normalBalance: faker.helpers.arrayElement(['DEBIT', 'CREDIT']),
  isControlAccount: false,
  isActive: true,
  activeFrom: new Date('2026-01-01'),
  reconciliationRequired: false,
  cashFlowClassification: 'OPERATING',
  ...overrides,
});

export const createBalancedJournal = (
  legalEntityId: UUID,
  lineCount: number = 2
): { header: JournalHeader; lines: JournalLine[] } => {
  const lines: JournalLine[] = [];
  let totalDebit = new Decimal(0);
  let totalCredit = new Decimal(0);
  
  for (let i = 0; i < lineCount - 1; i++) {
    const isDebit = faker.datatype.boolean();
    const amount = new Decimal(faker.number.float({ min: 1, max: 10000, precision: 0.01 }));
    if (isDebit) {
      totalDebit = totalDebit.plus(amount);
      lines.push({ debitFunc: amount, creditFunc: new Decimal(0), ... });
    } else {
      totalCredit = totalCredit.plus(amount);
      lines.push({ debitFunc: new Decimal(0), creditFunc: amount, ... });
    }
  }
  
  // Balancing line
  const balance = totalDebit.minus(totalCredit);
  if (balance.gt(0)) {
    lines.push({ debitFunc: new Decimal(0), creditFunc: balance, ... });
  } else {
    lines.push({ debitFunc: balance.abs(), creditFunc: new Decimal(0), ... });
  }
  
  return { header: { legalEntityId, ... }, lines };
};
```

---

## 4. Accounting Invariant Property Tests

### 4.1 Core Invariants (from Accounting Engine Spec)

```typescript
// packages/testing/src/accounting-invariants.ts
import { fc, test } from '@fast-check/vitest';
import { describe, expect } from 'vitest';

// J1: Journal always balances in functional currency
test.prop('journal balances in functional currency', [fc.array(journalLineArb, { minLength: 2 })], (lines) => {
  const journal = createJournal(lines);
  const sumDr = lines.reduce((s, l) => s.plus(l.debitFunc), new Decimal(0));
  const sumCr = lines.reduce((s, l) => s.plus(l.creditFunc), new Decimal(0));
  expect(sumDr.minus(sumCr).abs()).toBeLessThanOrEqual(POLICY.balancingTolerance);
});

// J2: Each line has exactly one side populated
test.prop('line has single-sided amount', [journalLineArb], (line) => {
  const hasDebit = line.debitFunc.gt(0);
  const hasCredit = line.creditFunc.gt(0);
  expect(hasDebit ^ hasCredit).toBe(true); // XOR
});

// J3: Posted journal is immutable
test.prop('posted journal cannot be modified', [postedJournalArb], (journal) => {
  expect(() => { journal.lines[0].debitFunc = new Decimal(999); }).toThrow();
  expect(() => { journal.header.description = 'hacked'; }).toThrow();
});

// J4: Reversal preserves audit trail
test.prop('reversal links to original', [postedJournalArb], async (journal) => {
  const reversal = await postingService.reverse(journal.id, { reversalDate: new Date(), reason: 'test' });
  expect(reversal.reversalJournalId).toBe(journal.id);
  expect(journal.reversedAt).not.toBeNull();
  expect(journal.reversalJournalId).toBe(reversal.journalId);
});

// J5: Idempotency - duplicate post returns original
test.prop('idempotent posting returns same reference', [postingEventArb], async (event) => {
  const result1 = await postingService.post(event);
  const result2 = await postingService.post(event);
  expect(result1.postingReference.journalId).toBe(result2.postingReference.journalId);
});

// J6: FX conversion is deterministic
test.prop('fx conversion deterministic', [fc.decimal(), fxRateArb], (amount, rate) => {
  const r1 = convert(amount, rate, POLICY);
  const r2 = convert(amount, rate, POLICY);
  expect(r1).toEqual(r2);
});

// J7: Subledger reconciles to control account
test.prop('AR reconciles to control', [legalEntityArb, periodArb], async (entity, period) => {
  const glBal = await getControlBalance(entity.id, 'AR', period.endDate);
  const slBal = await getSubledgerBalance(entity.id, 'AR', period.endDate);
  expect(glBal).toEqual(slBal);
});

// J8: Period close blocks posting
test.prop('closed period rejects posting', [legalEntityArb], async (entity) => {
  await periodService.close(entity.id, period.id, { force: true });
  await expect(postingService.post({ ...event, legalEntityId: entity.id })).rejects.toThrow('PERIOD_CLOSED');
});

// J9: Cross-entity access denied
test.prop('cross-entity access denied', [twoEntitiesArb], async ({ entityA, entityB, userA }) => {
  const ctx = createUserContext(userA, entityA.id);
  await expect(service.readEntityData(ctx, entityB.id)).rejects.toThrow('FORBIDDEN');
});

// J10: Cross-tenant access denied
test.prop('cross-tenant access denied', [twoTenantsArb], async ({ tenantA, tenantB, userA }) => {
  const ctx = createUserContext(userA, tenantA.id);
  await expect(service.readTenantData(ctx, tenantB.id)).rejects.toThrow('FORBIDDEN');
});
```

### 4.2 Property Test Configuration

```typescript
// vitest.config.ts
export default defineConfig({
  test: {
    // Property test settings
    fastCheck: {
      numRuns: 1000,           // Default runs per property
      maxShrinks: 100,         // Shrink attempts on failure
      seed: 0xCAFEBABE,        // Fixed seed for CI reproducibility
      verbose: true,           // Log generated values on failure
    },
    // Timeouts
    testTimeout: 30000,        // 30s per test
    hookTimeout: 10000,
  },
});
```

---

## 5. Integration Test Strategy

### 5.1 Testcontainers Setup

```typescript
// packages/testing/src/testcontainers.ts
import { PostgreSqlContainer } from '@testcontainers/postgresql';
import { StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { RedisContainer } from '@testcontainers/redis';

export class TestDatabase {
  private container: StartedPostgreSqlContainer | null = null;
  private pool: Pool | null = null;

  async start(): Promise<Pool> {
    this.container = await new PostgreSqlContainer('postgres:17')
      .withDatabase('impact_erp_test')
      .withUsername('test')
      .withPassword('test')
      .withExposedPorts(5432)
      .start();

    this.pool = new Pool({
      host: this.container.getHost(),
      port: this.container.getMappedPort(5432),
      database: 'impact_erp_test',
      user: 'test',
      password: 'test',
      max: 20,
    });

    // Run all migrations
    await this.runMigrations();
    
    // Seed reference data (currencies, base tax codes, etc.)
    await this.seedReferenceData();

    return this.pool;
  }

  async stop(): Promise<void> {
    await this.pool?.end();
    await this.container?.stop();
  }

  async truncateAll(): Promise<void> {
    // Fast truncation for test isolation
    await this.pool!.query(`
      TRUNCATE TABLE 
        journal_line, journal_header,
        account, chart_of_accounts,
        customer, supplier, item, employee,
        tenant, legal_entity, "user", membership
      RESTART IDENTITY CASCADE;
    `);
  }
}
```

### 5.2 Module Integration Tests

```typescript
// packages/modules/accounting/__tests__/posting.integration.test.ts
describe('Posting Service Integration', () => {
  let db: TestDatabase;
  let pool: Pool;
  let postingService: PostingService;
  let testTenant: Tenant;
  let testEntity: LegalEntity;
  let testUser: User;

  beforeAll(async () => {
    db = new TestDatabase();
    pool = await db.start();
    postingService = createPostingService(pool);
    
    // Setup test tenant/entity/user
    testTenant = await createTestTenant(pool);
    testEntity = await createTestEntity(pool, testTenant.id);
    testUser = await createTestUser(pool, testTenant.id, ['accounting.journal.post']);
  });

  afterAll(async () => db.stop());

  beforeEach(async () => db.truncateAll());

  test('posts supplier invoice → creates balanced journal + updates AP subledger', async () => {
    // Arrange
    const supplier = await createSupplier(pool, testEntity.id);
    const invoice = await createSupplierInvoice(pool, testEntity.id, supplier.id, {
      amount: new Decimal('150000'),
      currency: 'LBP',
      lines: [
        { accountCode: '5000', amount: new Decimal('150000'), description: 'Services' }
      ]
    });
    await invoiceService.approve(pool, invoice.id, testUser.id);

    // Act
    const result = await postingService.post({
      eventId: invoice.id,
      eventType: 'supplier_invoice_approved',
      legalEntityId: testEntity.id,
      accountingDate: new Date('2026-12-01'),
      documentRef: { type: 'supplier_invoice', id: invoice.id, number: invoice.number },
      lines: [], // Resolved from posting rules
      postedBy: testUser.id,
      approvalRef: invoice.approvalId,
    });

    // Assert
    expect(result.success).toBe(true);
    
    // Verify journal
    const journal = await getJournal(pool, result.postingReference!.journalId);
    expect(journal.status).toBe('POSTED');
    expect(journal.lines).toHaveLength(2); // DR Expense, CR AP Control
    
    const sumDr = journal.lines.reduce((s, l) => s.plus(l.debitFunc), new Decimal(0));
    const sumCr = journal.lines.reduce((s, l) => s.plus(l.creditFunc), new Decimal(0));
    expect(sumDr).toEqual(sumCr);
    expect(sumDr).toEqual(new Decimal('150000'));

    // Verify AP subledger updated
    const supplierBalance = await getSupplierBalance(pool, supplier.id);
    expect(supplierBalance).toEqual(new Decimal('150000'));

    // Verify control account
    const apControlBalance = await getControlAccountBalance(pool, testEntity.id, 'AP_CONTROL');
    expect(apControlBalance).toEqual(new Decimal('150000'));

    // Verify outbox event
    const outbox = await getOutboxEvent(pool, 'journal_posted', result.postingReference!.journalId);
    expect(outbox).not.toBeNull();
  });

  test('rejects posting to closed period', async () => {
    // Close period
    await periodService.close(pool, testEntity.id, period.id, { force: true });

    // Attempt post
    await expect(postingService.post({
      ...validEvent,
      legalEntityId: testEntity.id,
      accountingDate: period.startDate, // In closed period
    })).rejects.toThrow('PERIOD_CLOSED');
  });
});
```

---

## 6. Tenant Isolation Test Suite (RLS + App-Level)

### 6.1 Negative Test Matrix

| Test Case | Setup | Action | Expected |
|-----------|-------|--------|----------|
| **T1** | Tenant A user, Tenant A entity | Read Tenant A data | ✅ Allow |
| **T2** | Tenant A user, Tenant A entity | Read Tenant B data | ❌ 403 |
| **T3** | Tenant A user, Entity 1 | Read Entity 2 (same tenant) | ❌ 403 |
| **T4** | Tenant A user, Entity 1 | Write Entity 2 (same tenant) | ❌ 403 |
| **T5** | Platform operator | Read any tenant data | ❌ 403 (no financial access) |
| **T6** | Tenant A admin | Create user in Tenant B | ❌ 403 |
| **T7** | Direct DB query (no RLS context) | SELECT * FROM journal_entry | ❌ 0 rows |
| **T8** | SQL injection attempt in tenant_id | `WHERE tenant_id = 'x' OR 1=1` | ❌ 0 rows |
| **T9** | User with Branch A scope | Read Branch B data | ❌ 403 |
| **T10** | User with Department scope | Read other department payroll | ❌ 403 |

### 6.2 Automated RLS Test Harness

```typescript
// packages/testing/src/rls-test-harness.ts
describe('Row-Level Security Enforcement', () => {
  const testCases: RLSTestCase[] = [
    { table: 'journal_header', tenantCol: 'tenant_id', entityCol: 'legal_entity_id' },
    { table: 'journal_line', tenantCol: 'tenant_id', entityCol: 'legal_entity_id' },
    { table: 'account', tenantCol: 'tenant_id', entityCol: 'legal_entity_id' },
    { table: 'customer', tenantCol: 'tenant_id', entityCol: 'legal_entity_id' },
    { table: 'supplier', tenantCol: 'tenant_id', entityCol: 'legal_entity_id' },
    { table: 'employee', tenantCol: 'tenant_id', entityCol: 'legal_entity_id' },
    // ... all tenant-scoped tables
  ];

  for (const tc of testCases) {
    describe(`RLS on ${tc.table}`, () => {
      let pool: Pool;
      let tenantA: Tenant, tenantB: Tenant;
      let entityA1: LegalEntity, entityA2: LegalEntity, entityB1: LegalEntity;
      let userA: User, userB: User;

      beforeAll(async () => {
        pool = await testDb.start();
        // Create two tenants with entities
        tenantA = await createTenant(pool);
        tenantB = await createTenant(pool);
        entityA1 = await createEntity(pool, tenantA.id);
        entityA2 = await createEntity(pool, tenantA.id);
        entityB1 = await createEntity(pool, tenantB.id);
        userA = await createUser(pool, tenantA.id);
        userB = await createUser(pool, tenantB.id);
      });

      afterAll(async () => testDb.stop());

      test('tenant isolation: userA cannot see tenantB rows', async () => {
        // Insert as superuser (bypass RLS for setup)
        await insertRows(pool, tc.table, [
          { tenant_id: tenantA.id, legal_entity_id: entityA1.id, ... },
          { tenant_id: tenantB.id, legal_entity_id: entityB1.id, ... },
        ]);

        // Query as userA (RLS context set)
        await setRLSContext(pool, tenantA.id, entityA1.id);
        const rows = await pool.query(`SELECT * FROM ${tc.table}`);
        
        expect(rows).toHaveLength(1);
        expect(rows[0].tenant_id).toBe(tenantA.id);
      });

      test('entity isolation: userA cannot see other entity rows in same tenant', async () => {
        await insertRows(pool, tc.table, [
          { tenant_id: tenantA.id, legal_entity_id: entityA1.id, ... },
          { tenant_id: tenantA.id, legal_entity_id: entityA2.id, ... },
        ]);

        await setRLSContext(pool, tenantA.id, entityA1.id);
        const rows = await pool.query(`SELECT * FROM ${tc.table}`);
        
        expect(rows).toHaveLength(1);
        expect(rows[0].legal_entity_id).toBe(entityA1.id);
      });

      test('no context returns zero rows', async () => {
        await insertRows(pool, tc.table, [
          { tenant_id: tenantA.id, legal_entity_id: entityA1.id, ... },
        ]);

        // No SET LOCAL - should return empty
        const rows = await pool.query(`SELECT * FROM ${tc.table}`);
        expect(rows).toHaveLength(0);
      });
    });
  }
});
```

---

## 7. API Contract Testing

### 7.1 OpenAPI Contract Validation

```typescript
// packages/testing/src/api-contract.test.ts
import { validateApiSpec } from 'openapi-validator';

describe('API Contract Compliance', () => {
  const spec = loadOpenAPISpec('./openapi.yaml');

  test('spec is valid OpenAPI 3.1', () => {
    const result = validateApiSpec(spec);
    expect(result.errors).toHaveLength(0);
  });

  test('all endpoints have security requirements', () => {
    for (const [path, methods] of Object.entries(spec.paths)) {
      for (const [method, op] of Object.entries(methods)) {
        if (method === 'parameters') continue;
        expect(op.security).toBeDefined();
        expect(op.security.length).toBeGreaterThan(0);
      }
    }
  });

  test('all mutating endpoints require idempotency-key', () => {
    const mutatingMethods = ['post', 'put', 'patch', 'delete'];
    for (const [path, methods] of Object.entries(spec.paths)) {
      for (const method of mutatingMethods) {
        const op = methods[method];
        if (!op) continue;
        const hasIdempotency = op.parameters?.some(p => 
          p.name === 'Idempotency-Key' && p.in === 'header'
        );
        expect(hasIdempotency).toBe(true);
      }
    }
  });

  test('money fields use string format', () => {
    // Traverse all schemas, verify monetary properties are string
    const moneyFields = findMoneyFields(spec.components.schemas);
    for (const field of moneyFields) {
      expect(field.type).toBe('string');
      expect(field.format).toBe('decimal');
    }
  });
});
```

### 7.2 Consumer-Driven Contracts (Pact)

```typescript
// Provider side: Verify against consumer contracts
// packages/api/__tests__/pact.verify.test.ts
import { Verifier } from '@pact-foundation/pact';

describe('Pact Verification', () => {
  test('validates against consumer contracts', async () => {
    const verifier = new Verifier({
      providerBaseUrl: 'http://localhost:3000',
      provider: 'ImpactErpAPI',
      providerVersion: process.env.GIT_COMMIT || 'local',
      pactUrls: [
        './pacts/web-consumer-impact-erp-api.json',
        './pacts/mobile-consumer-impact-erp-api.json',
      ],
      stateHandlers: {
        'a tenant exists': async () => { await setupTenant(); },
        'a legal entity exists': async () => { await setupEntity(); },
        'a journal can be posted': async () => { await setupPostableJournal(); },
      },
      requestFilter: (req) => {
        // Add auth header for verified requests
        req.headers['Authorization'] = `Bearer ${testToken}`;
      },
    });

    await verifier.verifyProvider();
  });
});
```

---

## 8. E2E Test Strategy (Playwright)

### 8.1 Critical User Journeys

| Journey | Modules | Priority | RTL Tested |
|---------|---------|----------|------------|
| **J1** Login → Dashboard → Create Journal → Post → View TB | Auth, Accounting | P0 | ✅ |
| **J2** Create Customer → Create Invoice → Receive Payment → Reconcile | AR, Treasury | P0 | ✅ |
| **J3** Create Supplier → Receive Invoice → Approve → Pay → Reconcile | AP, Treasury | P0 | ✅ |
| **J4** Period Close Checklist → Close → Reopen (with approval) | Accounting | P0 | ✅ |
| **J5** Create Item → Receive Stock → Issue Stock → Count → COGS | Inventory | P1 | ✅ |
| **J6** Run Payroll → Approve → Post → Verify GL | Payroll, Accounting | P1 | ✅ |
| **J7** Generate Balance Sheet → Drill to Journal → Drill to Invoice | Reporting | P1 | ✅ |
| **J8** Switch Language (EN↔AR) → Verify RTL Layout | i18n | P0 | ✅ |

### 8.2 Playwright Configuration

```typescript
// playwright.config.ts
export default defineConfig({
  testDir: './e2e',
  fullyParallel: true,
  retries: process.env.CI ? 2 : 0,
  workers: process.env.CI ? 4 : undefined,
  timeout: 60000,
  expect: { timeout: 10000 },
  
  projects: [
    { name: 'chromium-ltr', use: { ...devices['Desktop Chrome'], locale: 'en-US' } },
    { name: 'chromium-rtl', use: { ...devices['Desktop Chrome'], locale: 'ar-LB', extraHTTPHeaders: { 'Accept-Language': 'ar' } } },
    { name: 'firefox-ltr', use: { ...devices['Desktop Firefox'], locale: 'en-US' } },
    { name: 'firefox-rtl', use: { ...devices['Desktop Firefox'], locale: 'ar-LB' } },
    { name: 'webkit-ltr', use: { ...devices['Desktop Safari'], locale: 'en-US' } },
    { name: 'webkit-rtl', use: { ...devices['Desktop Safari'], locale: 'ar-LB' } },
    { name: 'mobile-chrome-rtl', use: { ...devices['Pixel 7'], locale: 'ar-LB' } },
    { name: 'mobile-safari-rtl', use: { ...devices['iPhone 15'], locale: 'ar-LB' } },
  ],

  webServer: {
    command: 'npm run dev',
    url: 'http://localhost:3000',
    reuseExistingServer: !process.env.CI,
    timeout: 120000,
  },

  // Visual regression
  snapshotDir: './e2e/snapshots',
  snapshotPathTemplate: '{snapshotDir}/{testFilePath}/{arg}{ext}',
});
```

### 8.3 RTL Visual Regression

```typescript
// e2e/rtl-visual.test.ts
import { test, expect } from '@playwright/test';

const RTL_PAGES = [
  { path: '/accounting/journals', name: 'journals-list' },
  { path: '/accounting/journals/new', name: 'journal-form' },
  { path: '/ar/customers', name: 'customers-list' },
  { path: '/ar/invoices/new', name: 'invoice-form' },
  { path: '/reports/trial-balance', name: 'trial-balance' },
  { path: '/reports/balance-sheet', name: 'balance-sheet' },
  { path: '/settings/chart-of-accounts', name: 'coa' },
];

for (const page of RTL_PAGES) {
  test(`RTL visual regression: ${page.name}`, async ({ page }) => {
    await page.goto(page.path);
    await page.waitForLoadState('networkidle');
    
    // Force RTL
    await page.evaluate(() => document.documentElement.dir = 'rtl');
    await page.evaluate(() => document.documentElement.lang = 'ar');
    
    // Wait for fonts
    await page.waitForLoadState('networkidle');
    
    // Snapshot
    await expect(page).toHaveScreenshot(`${page.name}-rtl.png`, {
      maxDiffPixels: 100,
      threshold: 0.1,
    });
  });
}
```

---

## 9. Performance & Load Testing

### 9.1 Baseline Targets (Phase 0 Definition)

| Metric | Target | Measurement |
|--------|--------|-------------|
| **API p95 latency** | < 200ms | `GET /api/v1/entities/:id/journals?limit=50` |
| **Journal posting p95** | < 500ms | `POST /api/v1/entities/:id/journals` (10 lines) |
| **Report generation p95** | < 3s | Trial balance for 10k accounts |
| **Concurrent users** | 100 per entity | Mixed read/write |
| **Database connections** | < 80% pool | Under peak load |
| **Queue processing latency** | < 30s p95 | Background jobs |
| **Database size growth** | < 5% MoM | Per entity |

### 9.2 Load Test Scenarios (k6)

```javascript
// load/journal-posting.js
import http from 'k6/http';
import { check, sleep } from 'k6';
import { Rate } from 'k6/metrics';

const errorRate = new Rate('errors');

export const options = {
  stages: [
    { duration: '2m', target: 10 },   // Ramp up
    { duration: '5m', target: 50 },   // Sustained
    { duration: '2m', target: 100 },  // Peak
    { duration: '5m', target: 100 },  // Soak
    { duration: '2m', target: 0 },    // Ramp down
  ],
  thresholds: {
    http_req_duration: ['p(95)<500'],
    http_req_failed: ['rate<0.01'],
    errors: ['rate<0.01'],
  },
};

export default function () {
  const token = getAuthToken();
  const journal = generateBalancedJournal(5);
  
  const res = http.post(
    `https://api.impact-erp.com/api/v1/entities/${ENTITY_ID}/journals`,
    JSON.stringify(journal),
    {
      headers: {
        'Authorization': `Bearer ${token}`,
        'Content-Type': 'application/json',
        'Idempotency-Key': crypto.randomUUID(),
      },
    }
  );
  
  check(res, {
    'status 201': (r) => r.status === 201,
    'has posting reference': (r) => r.json().postingReference !== undefined,
  }) || errorRate.add(1);
  
  sleep(1);
}
```

---

## 10. Security Testing

### 10.1 Automated Security Gates

| Scan | Tool | Frequency | Fail Threshold |
|------|------|-----------|----------------|
| **SAST** | Semgrep / CodeQL | Every PR | Any high/critical |
| **Dependency** | npm audit + OWASP DepCheck | Every PR | Critical/High |
| **Container** | Trivy / Grype | Every build | Critical/High |
| **Secrets** | TruffleHog / GitLeaks | Every commit | Any detected |
| **License** | FOSSA / ClearlyDefined | Every PR | Non-compliant licenses |

### 10.2 Penetration Testing Scope

| Area | Frequency | Scope |
|------|-----------|-------|
| **Application** | Annual (3rd party) | OWASP Top 10 + Financial app specifics |
| **Infrastructure** | Quarterly (automated) | CIS Benchmarks, Cloud config |
| **API** | Per major release | AuthZ, injection, rate limiting |
| **Mobile/Web** | Annual | XSS, CSRF, storage, auth flows |

---

## 11. Accessibility Testing

### 11.1 WCAG 2.1 AA Compliance

| Criterion | Test Method | Tools |
|-----------|-------------|-------|
| **Keyboard Navigation** | Manual + axe-core | Playwright + axe |
| **Focus Indicators** | Visual regression | Playwright |
| **Color Contrast** | Automated | axe-core, Lighthouse |
| **ARIA Labels** | Automated + Manual | axe-core |
| **Screen Reader** | Manual (NVDA/VoiceOver) | Quarterly |
| **RTL a11y** | Manual + Automated | Playwright + axe (ar-LB locale) |

### 11.2 Automated a11y Gate

```typescript
// e2e/accessibility.test.ts
import { test, expect } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';

const PAGES_TO_TEST = [
  '/', '/dashboard', '/accounting/journals', '/accounting/journals/new',
  '/ar/customers', '/ar/invoices/new', '/ap/suppliers', '/ap/invoices/new',
  '/reports/trial-balance', '/reports/balance-sheet', '/settings/users',
];

for (const path of PAGES_TO_TEST) {
  test(`a11y: ${path} (LTR)`, async ({ page }) => {
    await page.goto(path);
    await page.waitForLoadState('networkidle');
    const results = await new AxeBuilder({ page }).analyze();
    expect(results.violations).toHaveLength(0);
  });

  test(`a11y: ${path} (RTL)`, async ({ page }) => {
    await page.goto(path);
    await page.evaluate(() => { document.documentElement.dir = 'rtl'; document.documentElement.lang = 'ar'; });
    await page.waitForLoadState('networkidle');
    const results = await new AxeBuilder({ page }).analyze();
    expect(results.violations).toHaveLength(0);
  });
}
```

---

## 12. Traceability Matrix

### 12.1 Requirement → Test Mapping

| Requirement ID | Requirement | Test Type | Test Location | Status |
|----------------|-------------|-----------|---------------|--------|
| PR-1.9-1 | No unbalanced journal posted | Property | `accounting-invariants.ts:J1` | 📋 Planned |
| PR-1.9-2 | Posted journal immutable | Property | `accounting-invariants.ts:J3` | 📋 Planned |
| PR-1.9-3 | Traceable to source/user | Integration | `posting.integration.test.ts` | 📋 Planned |
| PR-1.9-4 | Subledger reconciles | Property | `accounting-invariants.ts:J7` | 📋 Planned |
| PR-1.9-5 | Exact decimal arithmetic | Property | `accounting-invariants.ts:J6` | 📋 Planned |
| PR-1.9-6 | Tax rules effective-dated | Unit | `tax-determination.test.ts` | 📋 Planned |
| PR-1.9-7 | Tenant/entity access enforced | RLS/Negative | `rls-test-harness.ts` | 📋 Planned |
| PR-1.9-8 | EN/AR RTL works | E2E + Visual | `rtl-visual.test.ts` | 📋 Planned |
| PR-1.9-9 | No compliance claim w/o sign-off | Documentation | `LEBANON_LOCALIZATION_REGISTER.md` | 📋 Planned |

---

## 13. CI/CD Pipeline Definition

```yaml
# .github/workflows/ci.yml
name: CI

on: [push, pull_request]

jobs:
  lint-and-typecheck:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with: { node-version: '22', cache: 'npm' }
      - run: npm ci
      - run: npm run lint
      - run: npm run typecheck

  unit-tests:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with: { node-version: '22', cache: 'npm' }
      - run: npm ci
      - run: npm run test:unit -- --coverage
      - uses: codecov/codecov-action@v4

  property-tests:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with: { node-version: '22', cache: 'npm' }
      - run: npm ci
      - run: npm run test:property

  integration-tests:
    runs-on: ubuntu-latest
    services:
      postgres:
        image: postgres:17
        env: { POSTGRES_DB: test, POSTGRES_USER: test, POSTGRES_PASSWORD: test }
        ports: [5432:5432]
        options: --health-cmd="pg_isready" --health-interval=10s --health-timeout=5s --health-retries=5
      redis:
        image: redis:7-alpine
        ports: [6379:6379]
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with: { node-version: '22', cache: 'npm' }
      - run: npm ci
      - run: npm run test:integration

  rls-tests:
    runs-on: ubuntu-latest
    services:
      postgres:
        image: postgres:17
        env: { POSTGRES_DB: test, POSTGRES_USER: test, POSTGRES_PASSWORD: test }
        ports: [5432:5432]
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with: { node-version: '22', cache: 'npm' }
      - run: npm ci
      - run: npm run test:rls

  boundary-tests:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with: { node-version: '22', cache: 'npm' }
      - run: npm ci
      - run: npm run test:boundaries

  contract-tests:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with: { node-version: '22', cache: 'npm' }
      - run: npm ci
      - run: npm run test:contracts

  build:
    runs-on: ubuntu-latest
    needs: [lint-and-typecheck, unit-tests, property-tests, integration-tests, rls-tests, boundary-tests, contract-tests]
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with: { node-version: '22', cache: 'npm' }
      - run: npm ci
      - run: npm run build
      - run: docker build -t impact-erp/app:${{ github.sha }} -f docker/Dockerfile.app .
      - run: docker build -t impact-erp/worker:${{ github.sha }} -f docker/Dockerfile.worker .

  security-scans:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with: { node-version: '22', cache: 'npm' }
      - run: npm ci
      - run: npm audit --audit-level=high
      - uses: aquasecurity/trivy-action@master
        with: { scan-type: 'fs', severity: 'CRITICAL,HIGH' }
      - uses: trufflesecurity/trufflehog@main
        with: { path: '.', fail: true }

  e2e-tests:
    runs-on: ubuntu-latest
    needs: build
    if: github.event_name == 'pull_request' && github.base_ref == 'main'
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with: { node-version: '22', cache: 'npm' }
      - run: npm ci
      - run: npx playwright install --with-deps chromium firefox webkit
      - run: npm run test:e2e
      - uses: actions/upload-artifact@v4
        if: failure()
        with: { name: playwright-report, path: playwright-report/ }

  backup-restore-rehearsal:
    runs-on: ubuntu-latest
    needs: build
    if: github.event_name == 'release' || github.ref == 'refs/heads/main'
    steps:
      - uses: actions/checkout@v4
      - run: ./scripts/backup-restore-rehearsal.sh
```

---

## 14. Release Quality Gates

| Gate | Criteria | Blocker |
|------|----------|---------|
| **Pre-merge** | All CI gates green | ✅ Required |
| **Release Candidate** | + E2E pass + Load test baseline + Backup restore rehearsal | ✅ Required |
| **Production (SaaS)** | + Canary health + 24h soak + Rollback tested | ✅ Required |
| **LTS Release** | + Security scan clean + Migration tested up/down + Docs updated | ✅ Required |

---

## 15. Open Decisions

| # | Decision | Options | Recommendation | Status |
|---|----------|---------|----------------|--------|
| 1 | Property test runs in CI | 100 / 500 / 1000 | 500 (balance speed/coverage) | ❓ Pending |
| 2 | E2E browsers for RTL | Chrome only / Chrome+Firefox+WebKit | All three (Safari RTL bugs) | ❓ Pending |
| 3 | Contract testing tool | Pact / Schemathesis / OpenAPI validator | Pact (consumer-driven) | ❓ Pending |
| 4 | Load test in CI | Every PR / Nightly / Pre-release | Nightly + Pre-release | ❓ Pending |
| 5 | Mutation testing | Stryker / None | Stryker on accounting domain only | ❓ Pending |
| 6 | Test data generation | Factory-bot / Custom / Faker-only | Custom factories + Faker | ❓ Pending |
| 7 | CI runner | GitHub Actions / GitLab / Self-hosted | GitHub Actions (start) | ❓ Pending |
| 8 | Coverage threshold enforcement | Fail build / Warn only | Fail build at 80% | ❓ Pending |

---

*This test strategy ensures financial correctness through property-based testing, tenant isolation through comprehensive negative testing, and user confidence through visual regression and accessibility testing. All gates must pass before any release.*