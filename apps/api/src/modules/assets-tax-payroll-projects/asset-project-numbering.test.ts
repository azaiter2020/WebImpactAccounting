import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { TestData, call, integrationEnabled, login, startApp, type TestTenant } from '../../test/fixtures.js';

/** Fixed assets and projects added without a number take the next one of the company's series. */
describe.skipIf(!integrationEnabled)('fixed asset numbers and project codes', () => {
  let app: FastifyInstance;
  let data: TestData;
  let T: TestTenant;
  let admin: string;
  let category: string;
  const asset = (assetNumber: string) => call(app, 'POST', `/entities/${T.entityId}/assets`, {
    token: admin, body: { categoryId: category, assetNumber, name: 'Laptop', acquisitionDate: '2026-12-01', inServiceDate: '2026-12-01', acquisitionCost: 1200, idempotencyKey: randomUUID() },
  });
  const project = (code: string) => call(app, 'POST', `/entities/${T.entityId}/projects`, { token: admin, body: { code, name: `Project ${code || 'numbered'}` } });
  const series = (type: string, prefix: string) =>
    call(app, 'PUT', `/entities/${T.entityId}/document-series/${type}`, { token: admin, body: { prefix, nextNumber: 2, digits: 3 } });

  beforeAll(async () => {
    app = await startApp();
    data = new TestData();
    T = await data.tenant('asset-project-numbering');
    admin = (await login(app, (await data.user('apn-admin', { tenant: T, role: 'tenant_admin' })).email)).accessToken;
    const coa = (await data.owner.query(`INSERT INTO chart_of_accounts (legal_entity_id, name) VALUES ($1, 'Numbering') RETURNING id`, [T.entityId])).rows[0].id;
    const account = async (code: string, type: string, normal: string) => (await data.owner.query(
      `INSERT INTO account (chart_of_accounts_id, code, name_en, name_ar, account_type, normal_balance, active_from)
       VALUES ($1, $2, $2, $2, $3, $4, '2026-01-01') RETURNING id`, [coa, code, type, normal]
    )).rows[0].id as string;
    category = (await call(app, 'POST', `/entities/${T.entityId}/asset-categories`, {
      token: admin,
      body: { code: 'EQ', name: 'Equipment', usefulLifeMonths: 36, assetAccountId: await account('1500', 'ASSET', 'DEBIT'),
        accumulatedDepreciationAccountId: await account('1590', 'ASSET', 'CREDIT'), depreciationExpenseAccountId: await account('6100', 'EXPENSE', 'DEBIT') },
    })).body.id;
  });

  afterAll(async () => {
    await data?.cleanup();
    await app?.close();
  });

  it('numbers fixed assets from the series, skipping numbers used, and refuses a number twice', async () => {
    await call(app, 'DELETE', `/entities/${T.entityId}/document-series/FIXED_ASSET`, { token: admin });
    expect((await asset('')).body.code).toBe('asset_number_needed');
    expect((await asset('FA-003')).status).toBe(201);
    expect((await series('FIXED_ASSET', 'FA-')).status).toBe(200);
    const made = await asset('');
    expect(made.status, JSON.stringify(made.body)).toBe(201);
    expect(made.body.asset_number).toBe('FA-002');
    expect((await asset('')).body.asset_number).toBe('FA-004');
    const twice = await asset('FA-002');
    expect(twice.status).toBe(409);
    expect(twice.body).toMatchObject({ code: 'asset_number_taken', details: { number: 'FA-002' } });
  });

  it('codes projects from the series, skipping codes used', async () => {
    await call(app, 'DELETE', `/entities/${T.entityId}/document-series/PROJECT`, { token: admin });
    expect((await project('')).body.code).toBe('project_code_needed');
    expect((await project('PRJ-003')).status).toBe(201);
    expect((await series('PROJECT', 'PRJ-')).status).toBe(200);
    const made = await project('');
    expect(made.status, JSON.stringify(made.body)).toBe(201);
    expect(made.body.code).toBe('PRJ-002');
    expect((await project('')).body.code).toBe('PRJ-004');
    expect((await project('PRJ-002')).body.code).toBe('project_code_taken');
  });
});
