import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { TestData, call, integrationEnabled, login, startApp, type TestTenant } from '../../test/fixtures.js';

/** Counting the fixed assets: a sheet per branch or company, filled in, completed by someone else. */
describe.skipIf(!integrationEnabled)('asset counts', () => {
  let app: FastifyInstance;
  let data: TestData;
  let T: TestTenant;
  let admin: string;
  let accountant: string;
  let chief: string;
  const dim: Record<string, string> = {};
  const assets: Record<string, string> = {};
  const path = (rest = '') => `/entities/${T.entityId}/asset-verifications${rest}`;
  const sheet = (body: Record<string, unknown>, token = admin) =>
    call(app, 'POST', path(), { token, body: { verificationNumber: `AV-${randomUUID().slice(0, 6)}`, verificationDate: '2026-12-15', idempotencyKey: randomUUID(), ...body } });

  beforeAll(async () => {
    app = await startApp();
    data = new TestData();
    T = await data.tenant('asset-verification');
    admin = (await login(app, (await data.user('av-admin', { tenant: T, role: 'tenant_admin' })).email)).accessToken;
    accountant = (await login(app, (await data.user('av-accountant', { tenant: T, role: 'general_accountant' })).email)).accessToken;
    chief = (await login(app, (await data.user('av-chief', { tenant: T, role: 'chief_accountant' })).email)).accessToken;
    const coa = (await data.owner.query(`INSERT INTO chart_of_accounts (legal_entity_id, name) VALUES ($1, 'Counts') RETURNING id`, [T.entityId])).rows[0].id;
    const account = async (code: string, type: string, normal: string) => (await data.owner.query(
      `INSERT INTO account (chart_of_accounts_id, code, name_en, name_ar, account_type, normal_balance, active_from)
       VALUES ($1, $2, $2, $2, $3, $4, '2026-01-01') RETURNING id`, [coa, code, type, normal]
    )).rows[0].id as string;
    const [equipment, accumulated, expense] = [await account('1500', 'ASSET', 'DEBIT'), await account('1590', 'ASSET', 'CREDIT'), await account('6100', 'EXPENSE', 'DEBIT')];
    dim.beirut = (await data.owner.query(`INSERT INTO branch (legal_entity_id, name) VALUES ($1, 'Beirut') RETURNING id`, [T.entityId])).rows[0].id;
    dim.tripoli = (await data.owner.query(`INSERT INTO branch (legal_entity_id, name) VALUES ($1, 'Tripoli') RETURNING id`, [T.entityId])).rows[0].id;
    dim.rana = (await data.owner.query(
      `INSERT INTO payroll_employee (tenant_id, legal_entity_id, employee_number, first_name, last_name, contract_start_date)
       VALUES ($1, $2, 'E-1', 'Rana', 'Haddad', '2026-01-01') RETURNING id`, [T.tenantId, T.entityId]
    )).rows[0].id;
    const category = await call(app, 'POST', `/entities/${T.entityId}/asset-categories`, {
      token: admin, body: { code: 'EQ', name: 'Equipment', usefulLifeMonths: 36, assetAccountId: equipment, accumulatedDepreciationAccountId: accumulated, depreciationExpenseAccountId: expense },
    });
    for (const [key, number, acquired] of [['laptop', 'FA-1', '2026-11-01'], ['press', 'FA-2', '2026-11-01'], ['later', 'FA-3', '2026-12-20']] as const) {
      assets[key] = (await call(app, 'POST', `/entities/${T.entityId}/assets`, {
        token: admin, body: { categoryId: category.body.id, assetNumber: number, name: key, acquisitionDate: acquired, inServiceDate: acquired, acquisitionCost: 1200, idempotencyKey: randomUUID() },
      })).body.id;
    }
    const place = (asset: string, branchId: string, custodianId?: string) => call(app, 'POST', `/entities/${T.entityId}/assets/${asset}/placements`, {
      token: admin, body: { effectiveDate: '2026-12-01', branchId, ...(custodianId ? { custodianId } : {}) },
    });
    expect((await place(assets.laptop!, dim.beirut!, dim.rana)).status).toBe(201);
    expect((await place(assets.press!, dim.tripoli!)).status).toBe(201);
  });

  afterAll(async () => {
    await data?.cleanup();
    await app?.close();
  });

  it('lists the assets placed at the branch that day, with who holds them', async () => {
    const made = await sheet({ branchId: dim.beirut, verificationNumber: 'AV-BEY' });
    expect(made.status, JSON.stringify(made.body)).toBe(201);
    expect(made.body).toMatchObject({ number: 'AV-BEY', status: 'DRAFT', branch: { name: 'Beirut' }, totals: { assets: 1, open: 1 } });
    expect(made.body.lines).toEqual([expect.objectContaining({ assetNumber: 'FA-1', branch: { name: 'Beirut', nameAr: null }, custodian: { number: 'E-1', name: 'Rana Haddad' }, result: null })]);
    // The whole company: both assets held on the day; FA-3 came later.
    const all = await sheet({});
    expect(all.body.lines.map((l: { assetNumber: string }) => l.assetNumber)).toEqual(['FA-1', 'FA-2']);
    expect((await sheet({ verificationNumber: 'AV-BEY' })).body.code).toBe('asset_verification_number_taken');
    const empty = (await data.owner.query(`INSERT INTO branch (legal_entity_id, name) VALUES ($1, 'Sidon') RETURNING id`, [T.entityId])).rows[0].id;
    expect((await sheet({ branchId: empty })).body).toMatchObject({ code: 'asset_verification_nothing', details: { branch: 'Sidon' } });
    expect((await sheet({}, chief)).status).toBe(403);
  });

  it('is filled in, then completed by someone who neither made nor filled it in', async () => {
    const made = (await sheet({})).body;
    const fill = (lines: unknown[], token = accountant) => call(app, 'PUT', path(`/${made.id}/lines`), { token, body: { lines } });
    expect((await fill([{ assetId: assets.later, result: 'FOUND' }])).body.code).toBe('asset_verification_not_on_sheet');
    const half = await fill([{ assetId: assets.laptop, result: 'FOUND' }]);
    expect(half.body.totals).toEqual({ assets: 2, found: 1, missing: 0, damaged: 0, open: 1 });
    const complete = (token: string) => call(app, 'POST', path(`/${made.id}/complete`), { token, body: {} });
    expect((await complete(accountant)).status).toBe(403);
    expect((await complete(chief)).body).toMatchObject({ code: 'asset_verification_unchecked', details: { count: 1, asset: 'FA-2' } });
    const inbox = async (token: string) => ((await call(app, 'GET', `/entities/${T.entityId}/approvals/waiting`, { token })).body.items ?? [])
      .filter((i: { id: string }) => i.id === made.id);
    expect(await inbox(chief)).toEqual([]);
    await fill([{ assetId: assets.press, result: 'MISSING', note: 'Not in the workshop' }]);
    // Every asset has a result: waiting for the chief to complete; never for whoever made it.
    expect(await inbox(chief)).toMatchObject([{ kind: 'asset_verification', reference: made.number }]);
    expect(await inbox(admin)).toEqual([]);
    // The admin made the sheet: someone else completes it.
    expect((await complete(admin)).body.code).toBe('sod_own_asset_verification');
    const done = await complete(chief);
    expect(done.status, JSON.stringify(done.body)).toBe(200);
    expect(done.body).toMatchObject({ status: 'COMPLETED', countedBy: expect.any(String), completedBy: expect.any(String), totals: { found: 1, missing: 1, open: 0 } });
    expect(done.body.lines[1]).toMatchObject({ assetNumber: 'FA-2', result: 'MISSING', note: 'Not in the workshop' });
    expect((await fill([{ assetId: assets.laptop, result: 'DAMAGED' }])).body.code).toBe('asset_verification_not_draft');
    const listed = (await call(app, 'GET', path(), { token: chief })).body.verifications.find((v: { id: string }) => v.id === made.id);
    expect(listed).toMatchObject({ assets: 2, checked: 2, problems: 1, status: 'COMPLETED' });
    await expect(data.owner.query(`UPDATE asset_verification SET completed_by = created_by WHERE id = $1`, [made.id])).rejects.toThrow(/asset_verification_by_other/);
  });

  it('is not completed by anyone who filled it in, even when someone else saved it last', async () => {
    const made = (await sheet({}, accountant)).body;
    const fill = (token: string) => call(app, 'PUT', path(`/${made.id}/lines`), {
      token, body: { lines: [{ assetId: assets.laptop, result: 'FOUND' }, { assetId: assets.press, result: 'FOUND' }] },
    });
    expect((await fill(admin)).status).toBe(200);
    expect((await fill(accountant)).status).toBe(200);
    const waiting = async (token: string) => ((await call(app, 'GET', `/entities/${T.entityId}/approvals/waiting`, { token })).body.items as Array<{ id: string }>).some((i) => i.id === made.id);
    expect([await waiting(admin), await waiting(chief)]).toEqual([false, true]);
    const complete = (token: string) => call(app, 'POST', path(`/${made.id}/complete`), { token, body: {} });
    expect((await complete(admin)).body.code).toBe('sod_own_asset_verification');
    expect((await complete(chief)).body.status).toBe('COMPLETED');
  });

  it('numbers a sheet saved without a number from the company\'s asset count series', async () => {
    await call(app, 'DELETE', `/entities/${T.entityId}/document-series/ASSET_COUNT`, { token: admin });
    expect((await sheet({ verificationNumber: '' })).body.code).toBe('asset_verification_number_needed');
    expect((await call(app, 'PUT', `/entities/${T.entityId}/document-series/ASSET_COUNT`, { token: admin, body: { prefix: 'AC-', nextNumber: 1, digits: 4 } })).status).toBe(200);
    const made = await sheet({ verificationNumber: '' });
    expect(made.status, JSON.stringify(made.body)).toBe(201);
    expect(made.body.number).toBe('AC-0001');
    expect((await sheet({ verificationNumber: '' })).body.number).toBe('AC-0002');
    await call(app, 'POST', path(`/${made.body.id}/cancel`), { token: accountant, body: {} });
  });

  it('can be cancelled while a draft', async () => {
    const made = (await sheet({})).body;
    expect((await call(app, 'POST', path(`/${made.id}/cancel`), { token: accountant, body: {} })).body.status).toBe('CANCELLED');
    expect((await call(app, 'GET', path(`/${randomUUID()}`), { token: admin })).status).toBe(404);
  });
});
