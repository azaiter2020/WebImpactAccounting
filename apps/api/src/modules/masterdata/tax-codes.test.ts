import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { TestData, call, integrationEnabled, login, startApp, type TestTenant } from '../../test/fixtures.js';
import { lockedChanges } from './tax-codes.js';

const base = { code: 'VAT11', rate: 11, type: 'VAT', recoverability: 'FULL', calculationBasis: null, effectiveFrom: '2026-01-01', effectiveTo: null };

describe('lockedChanges', () => {
  it('names the fields a used tax code keeps, ignoring the ones not given or unchanged', () => {
    expect(lockedChanges(base, {})).toEqual([]);
    expect(lockedChanges(base, { rate: 11, code: 'VAT11', effectiveTo: '2026-12-31' })).toEqual([]);
    expect(lockedChanges(base, { rate: 12, type: 'WHT', effectiveFrom: '2026-02-01' })).toEqual(['rate', 'type', 'start date']);
    expect(lockedChanges(base, { recoverability: null, calculationBasis: 'NET' })).toEqual(['recoverability', 'calculation basis']);
  });
});

describe.skipIf(!integrationEnabled)('tax codes', () => {
  let app: FastifyInstance;
  let data: TestData;
  let A: TestTenant;
  let B: TestTenant;
  let chiefA: string;  // chief_accountant: creates and changes tax codes
  let clerkA: string;  // ap_clerk: reads them
  let chiefB: string;
  let userA: string;   // a user of A, for created_by

  const token = async (label: string, tenant: TestTenant, role: string) =>
    (await login(app, (await data.user(label, { tenant, role })).email)).accessToken;

  beforeAll(async () => {
    app = await startApp();
    data = new TestData();
    A = await data.tenant('tax-a');
    B = await data.tenant('tax-b');
    chiefA = await token('tax-chief-a', A, 'chief_accountant');
    clerkA = await token('tax-clerk-a', A, 'ap_clerk');
    chiefB = await token('tax-chief-b', B, 'chief_accountant');
    userA = (await data.user('tax-maker-a', { tenant: A, role: 'chief_accountant' })).id;
  });

  afterAll(async () => {
    await data?.cleanup();
    await app?.close();
  });

  const create = (body: Record<string, unknown>, tok = chiefA, entityId = A.entityId) =>
    call(app, 'POST', `/entities/${entityId}/tax-codes`, {
      token: tok,
      body: { code: 'VAT11', nameEn: 'VAT 11%', nameAr: 'ضريبة القيمة المضافة 11%', rate: 11, type: 'VAT', recoverability: 'FULL', effectiveFrom: '2026-01-01', ...body },
    });
  const change = (id: string, body: Record<string, unknown>, tok = chiefA, entityId = A.entityId) =>
    call(app, 'PATCH', `/entities/${entityId}/tax-codes/${id}`, { token: tok, body });
  const use = (id: string) => data.owner.query(
    `INSERT INTO tax_transaction (tenant_id, legal_entity_id, tax_code_id, transaction_date, document_type, taxable_amount, tax_amount, direction, idempotency_key, created_by)
     VALUES ($1, $2, $3, '2026-03-01', 'AR_INVOICE', 100, 11, 'OUTPUT', gen_random_uuid()::text, $4)`,
    [A.tenantId, A.entityId, id, userA],
  );

  let vat: string;
  let wht: string;

  it('creates tax codes and refuses an end before the start or an overlapping version', async () => {
    const res = await create({});
    expect(res.status).toBe(201);
    vat = res.body.id;
    const other = await create({ code: 'WHT7', nameEn: 'Withholding 7.5%', nameAr: undefined, rate: 7.5, type: 'WHT', recoverability: undefined });
    expect(other.status).toBe(201);
    wht = other.body.id;

    const backwards = await create({ code: 'X1', effectiveFrom: '2026-05-01', effectiveTo: '2026-04-30' });
    expect(backwards.status).toBe(400);
    expect(backwards.body.error).toMatch(/before the start date/);

    const overlapping = await create({ effectiveFrom: '2026-06-01' });
    expect(overlapping.status).toBe(409);
    expect(overlapping.body.error).toBe('Tax code VAT11 already has a version from 2026-01-01 with no end date: versions of a code must not overlap');
    expect(overlapping.body).toMatchObject({ code: 'tax_code_overlap', details: { code: 'VAT11' } });
  });

  it('shows a tax code to those who read them, in its own company only', async () => {
    const got = await call(app, 'GET', `/tax-codes/${vat}`, { token: clerkA });
    expect(got.status).toBe(200);
    expect(got.body).toMatchObject({ code: 'VAT11', rate: 11, type: 'VAT', recoverability: 'FULL', effectiveFrom: '2026-01-01', effectiveTo: null, isActive: true, inUse: false });
    expect((await call(app, 'GET', `/tax-codes/${vat}`, { token: chiefB })).status).toBe(404);
    expect((await change(vat, { nameEn: 'Taken' }, chiefB, B.entityId)).status).toBe(404);
    expect((await change(vat, { nameEn: 'Taken' }, chiefB)).status).toBe(404);
  });

  it('lets only those who change tax codes change them', async () => {
    expect((await change(vat, { nameEn: 'VAT' }, clerkA)).status).toBe(403);
  });

  it('changes everything on a tax code nothing uses yet', async () => {
    const res = await change(wht, { rate: 7, code: 'WHT7', reportingBox: '12', effectiveFrom: '2026-02-01', nameAr: 'ضريبة مقتطعة' });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ id: wht, code: 'WHT7', rate: 7, type: 'WHT', reportingBox: '12', effectiveFrom: '2026-02-01', nameAr: 'ضريبة مقتطعة', isActive: true });
    expect((await change(wht, {})).status).toBe(400);
    const backwards = await change(wht, { effectiveTo: '2026-01-31' });
    expect(backwards.status).toBe(400);
  });

  it('keeps what a used tax code charged, and takes a new rate as a new version', async () => {
    await use(vat);
    expect((await call(app, 'GET', `/tax-codes/${vat}`, { token: clerkA })).body.inUse).toBe(true);
    const refused = await change(vat, { rate: 12, effectiveFrom: '2026-07-01' });
    expect(refused.status).toBe(409);
    expect(refused.body.error).toMatch(/^This tax code is already used, so its rate, start date stay as they are/);
    expect((await call(app, 'GET', `/tax-codes/${vat}`, { token: clerkA })).body).toMatchObject({ rate: 11, effectiveFrom: '2026-01-01' });

    // Names, the reporting box, the end date and the active flag may still change.
    const ended = await change(vat, { nameEn: 'VAT 11% (until June)', reportingBox: '5', effectiveTo: '2026-06-30', rate: 11 });
    expect(ended.status).toBe(200);
    expect(ended.body).toMatchObject({ nameEn: 'VAT 11% (until June)', reportingBox: '5', effectiveTo: '2026-06-30', rate: 11, inUse: true });

    const overlapping = await create({ rate: 12, effectiveFrom: '2026-06-30' });
    expect(overlapping.status).toBe(409);
    const next = await create({ rate: 12, effectiveFrom: '2026-07-01' });
    expect(next.status).toBe(201);

    // Re-opening the old version's end would now overlap the new one.
    const reopen = await change(vat, { effectiveTo: null });
    expect(reopen.status).toBe(409);
    expect(reopen.body.error).toMatch(/already has a version from 2026-07-01/);

    const list = await call(app, 'GET', `/entities/${A.entityId}/tax-codes?effectiveAt=2026-08-15&type=VAT`, { token: clerkA });
    expect(list.body.taxCodes.map((t: { rate: number }) => t.rate)).toEqual([12]);
  });

  it('lists the active or the retired tax codes, as asked', async () => {
    const codes = async (isActive: string) => {
      const res = await call(app, 'GET', `/entities/${A.entityId}/tax-codes?isActive=${isActive}`, { token: clerkA });
      return [res.status, (res.body.taxCodes ?? []).length > 0];
    };
    expect(await codes('true')).toEqual([200, true]);
    expect(await codes('false')).toEqual([200, false]);
    expect((await codes('maybe'))[0]).toBe(400);
  });

  it('pages through the list in code order, each version once', async () => {
    for (const code of ['A1', 'B1', 'C1']) expect((await create({ code, rate: 1 })).status).toBe(201);
    const seen: string[] = [];
    let cursor: string | null = null;
    do {
      const page = await call(app, 'GET', `/entities/${A.entityId}/tax-codes?limit=2${cursor ? `&cursor=${cursor}` : ''}`, { token: clerkA });
      expect(page.status).toBe(200);
      seen.push(...page.body.taxCodes.map((t: { code: string; effectiveFrom: string }) => `${t.code}@${t.effectiveFrom}`));
      cursor = page.body.nextCursor;
    } while (cursor);
    expect(seen).toEqual(['A1@2026-01-01', 'B1@2026-01-01', 'C1@2026-01-01', 'VAT11@2026-01-01', 'VAT11@2026-07-01', 'WHT7@2026-02-01']);
  });

  it('records each change in the audit trail', async () => {
    const audit = await data.owner.query(
      `SELECT action, actor_id FROM audit_event WHERE tenant_id = $1 AND subject_id = $2 ORDER BY seq`,
      [A.tenantId, vat],
    );
    // Created, then changed once: the refused changes left no trace.
    expect(audit.rows.map((r) => r.action)).toEqual(['tax_code.insert', 'tax_code.update']);
    expect(audit.rows.every((r) => r.actor_id)).toBe(true);
  });
});
