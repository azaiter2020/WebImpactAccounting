import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import pg from 'pg';
import { SignJWT } from 'jose';

const databaseUrl = process.env['DATABASE_URL'];
const describeIntegration = databaseUrl ? describe : describe.skip;

describeIntegration('ERP API integration smoke', () => {
  const pool = new pg.Pool({
    connectionString: databaseUrl,
    max: 5,
  });

  const tenantId = '11111111-1111-4111-a111-111111111111';
  const entityId = '22222222-2222-4222-a222-222222222222';
  let token = '';

  beforeAll(async () => {
    await pool.query(
      `INSERT INTO tenant (id, name, status, plan)
       VALUES ($1, 'Integration Tenant', 'ACTIVE', 'ENTERPRISE')
       ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name, status = 'ACTIVE'`,
      [tenantId]
    );
    await pool.query(
      `INSERT INTO legal_entity (id, tenant_id, name, legal_name, base_currency, status)
       VALUES ($1, $2, 'Integration Entity', 'Integration Entity SARL', 'LBP', 'ACTIVE')
       ON CONFLICT (id) DO UPDATE SET tenant_id = EXCLUDED.tenant_id, status = 'ACTIVE'`,
      [entityId, tenantId]
    );

    const secret = new TextEncoder().encode(process.env['JWT_SECRET'] || 'development-jwt-secret-at-least-32-characters');
    token = await new SignJWT({
      tenant_id: tenantId,
      entity_id: entityId,
      roles: ['platform_operator'],
      permissions: [
        'ar.customer.create',
        'ar.customer.read',
        'ap.supplier.create',
        'ap.supplier.read',
        'inventory.item.create',
        'inventory.item.read',
        'inventory.warehouse.manage',
        'inventory.warehouse.read',
        'projects.project.manage',
        'projects.project.read',
        'consolidation.group.manage',
        'consolidation.group.read',
        'consolidation.run.create',
        'consolidation.elimination.manage',
        'report.definition.manage',
        'report.run.create',
        'integration.export.create',
      ],
      email: 'integration@impact.local',
      mfa_verified: true,
    })
      .setProtectedHeader({ alg: 'HS256' })
      .setSubject('33333333-3333-3333-3333-333333333333')
      .setIssuer(process.env['JWT_ISSUER'] || 'impact-erp')
      .setAudience(process.env['JWT_AUDIENCE'] || 'impact-erp-api')
      .setIssuedAt()
      .setExpirationTime('1h')
      .sign(secret);
  });

  afterAll(async () => {
    await pool.query(
      `DELETE FROM customer WHERE legal_entity_id = $1`,
      [entityId]
    );
    await pool.end();
  });

  it('creates and lists a customer', async () => {
    const stamp = Date.now();
    const create = await fetch(
      `http://127.0.0.1:3001/api/v1/entities/${entityId}/customers`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          code: `INT-C-${stamp}`,
          name: `Integration Customer ${stamp}`,
          email: `integration-${stamp}@impact.local`,
          currency: 'LBP',
          paymentTermDays: 30,
          creditLimit: 100000,
        }),
      }
    );
    expect(create.status).toBe(201);

    const list = await fetch(
      `http://127.0.0.1:3001/api/v1/entities/${entityId}/customers`,
      {
        headers: { Authorization: `Bearer ${token}` },
      }
    );
    expect(list.status).toBe(200);
    const body = await list.json() as { customers: Array<{ code: string }> };
    expect(body.customers.some((customer) => customer.code === `INT-C-${stamp}`)).toBe(true);
  });

  it('creates a supplier and inventory item', async () => {
    const stamp = Date.now();
    const supplier = await fetch(
      `http://127.0.0.1:3001/api/v1/entities/${entityId}/suppliers`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          code: `INT-S-${stamp}`,
          name: `Integration Supplier ${stamp}`,
          currency: 'LBP',
          paymentTermDays: 30,
        }),
      }
    );
    expect(supplier.status).toBe(201);

    const item = await fetch(
      `http://127.0.0.1:3001/api/v1/entities/${entityId}/items`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          code: `INT-I-${stamp}`,
          name: `Integration Item ${stamp}`,
          itemType: 'STOCK',
          valuationMethod: 'WEIGHTED_AVERAGE',
          baseUomCode: 'EA',
          standardCost: 100,
        }),
      }
    );
    expect(item.status).toBe(201);
  });

  it('creates project and consolidation records', async () => {
    const stamp = Date.now();
    const project = await fetch(
      `http://127.0.0.1:3001/api/v1/entities/${entityId}/projects`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          code: `INT-P-${stamp}`,
          name: `Integration Project ${stamp}`,
          startDate: '2026-12-01',
          endDate: '2026-12-31',
          budgetAmount: 500000,
        }),
      }
    );
    expect(project.status).toBe(201);

    const group = await fetch(
      'http://127.0.0.1:3001/api/v1/consolidation/groups',
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          parentEntityId: entityId,
          name: `Integration Group ${stamp}`,
          functionalCurrency: 'LBP',
          consolidationMethod: 'FULL',
        }),
      }
    );
    expect(group.status).toBe(201);
  });

  it('rejects protected routes without authentication', async () => {
    const response = await fetch(
      `http://127.0.0.1:3001/api/v1/entities/${entityId}/customers`
    );
    expect(response.status).toBe(401);
  });

  it('isolates a second tenant from smoke records', async () => {
    const secondTenantId = '66666666-6666-4666-a666-666666666666';
    const secondEntityId = '77777777-7777-4777-a777-777777777777';
    await pool.query(
      `INSERT INTO tenant (id, name, status, plan)
       VALUES ($1, 'Isolated Tenant', 'ACTIVE', 'STARTER')
       ON CONFLICT (id) DO NOTHING`,
      [secondTenantId]
    );
    await pool.query(
      `INSERT INTO legal_entity (id, tenant_id, name, legal_name, base_currency, status)
       VALUES ($1, $2, 'Isolated Entity', 'Isolated Entity SARL', 'LBP', 'ACTIVE')
       ON CONFLICT (id) DO NOTHING`,
      [secondEntityId, secondTenantId]
    );

    const rlsPool = new pg.Pool({
      connectionString: 'postgresql://impact_test:impact_test@127.0.0.1:5433/impact_erp',
      max: 1,
    });
    const client = await rlsPool.connect();
    try {
      await client.query("SELECT set_config('app.current_tenant_id', $1, false)", [secondTenantId]);
      await client.query("SELECT set_config('app.current_entity_id', $1, false)", [secondEntityId]);
      const result = await client.query(
        'SELECT id FROM customer WHERE legal_entity_id = $1',
        [entityId]
      );
      expect(result.rows).toHaveLength(0);
    } finally {
      await client.release();
      await rlsPool.end();
    }
  });
});
