import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { TestData, call, integrationEnabled, login, startApp, type TestTenant } from '../../test/fixtures.js';

// Consolidation routes have no :entityId, so they check what they name themselves.
describe.skipIf(!integrationEnabled)('consolidation ownership checks', () => {
  let app: FastifyInstance;
  let data: TestData;
  let A: TestTenant;
  let B: TestTenant;
  let tokenA: string;
  let tokenB: string;
  let subsidiary: string; // A's second entity
  let outsider: string; // A's entity that is not in the group
  let groupA: string;
  let groupB: string;
  let runB: string;
  let intercompanyB: string;

  const group = (token: string, parentEntityId: string) =>
    call(app, 'POST', '/consolidation/groups', { token, body: { parentEntityId, name: `G-${randomUUID().slice(0, 6)}`, functionalCurrency: 'USD' } });
  const member = (token: string, groupId: string, legalEntityId: string) =>
    call(app, 'POST', `/consolidation/groups/${groupId}/members`, { token, body: { legalEntityId } });
  const run = (token: string, groupId: string) =>
    call(app, 'POST', `/consolidation/groups/${groupId}/runs`, { token, body: { consolidationDate: '2026-12-31', runNumber: randomUUID().slice(0, 8), idempotencyKey: randomUUID() } });
  const intercompany = (token: string, groupId: string, sourceEntityId: string, counterpartyEntityId: string) =>
    call(app, 'POST', `/consolidation/groups/${groupId}/intercompany`, {
      token, body: { sourceEntityId, counterpartyEntityId, transactionDate: '2026-12-15', transactionType: 'SALE', amount: 100, currency: 'USD', idempotencyKey: randomUUID() },
    });
  const eliminate = (token: string, runId: string, intercompanyTransactionId?: string) =>
    call(app, 'POST', `/consolidation/runs/${runId}/eliminations`, {
      token, body: { debitAccountCode: '4000', creditAccountCode: '5000', amount: 100, ...(intercompanyTransactionId ? { intercompanyTransactionId } : {}) },
    });

  beforeAll(async () => {
    app = await startApp();
    data = new TestData();
    A = await data.tenant('consol-a');
    B = await data.tenant('consol-b');
    tokenA = (await login(app, (await data.user('consol-a', { tenant: A, role: 'tenant_admin' })).email)).accessToken;
    tokenB = (await login(app, (await data.user('consol-b', { tenant: B, role: 'tenant_admin' })).email)).accessToken;
    const entity = async (name: string) => (await data.owner.query(
      `INSERT INTO legal_entity (tenant_id, name, legal_name, base_currency) VALUES ($1, $2, $2, 'USD') RETURNING id`, [A.tenantId, name]
    )).rows[0].id as string;
    subsidiary = await entity('Subsidiary');
    outsider = await entity('Outsider');

    groupA = (await group(tokenA, A.entityId)).body.id;
    expect((await member(tokenA, groupA, A.entityId)).status).toBe(201);
    expect((await member(tokenA, groupA, subsidiary)).status).toBe(201);

    groupB = (await group(tokenB, B.entityId)).body.id;
    expect((await member(tokenB, groupB, B.entityId)).status).toBe(201);
    runB = (await run(tokenB, groupB)).body.id;
    const otherB = (await data.owner.query(
      `INSERT INTO legal_entity (tenant_id, name, legal_name, base_currency) VALUES ($1, 'B2', 'B2', 'USD') RETURNING id`, [B.tenantId]
    )).rows[0].id;
    expect((await member(tokenB, groupB, otherB)).status).toBe(201);
    intercompanyB = (await intercompany(tokenB, groupB, B.entityId, otherB)).body.id;
    expect(intercompanyB).toBeTruthy();
  });

  afterAll(async () => {
    await data?.cleanup();
    await app?.close();
  });

  it("refuses another tenant's group, and an unknown or malformed one", async () => {
    expect((await member(tokenA, groupB, A.entityId)).status).toBe(404);
    expect((await run(tokenA, groupB)).status).toBe(404);
    expect((await intercompany(tokenA, groupB, A.entityId, subsidiary)).status).toBe(404);
    expect((await run(tokenA, randomUUID())).status).toBe(404);
    expect((await run(tokenA, 'not-a-uuid')).status).toBe(400);
  });

  it('records intercompany transactions only between active members of the group', async () => {
    const foreign = await intercompany(tokenA, groupA, A.entityId, B.entityId);
    expect(foreign.status).toBe(400);
    expect(foreign.body.error).toContain(B.entityId);
    expect((await intercompany(tokenA, groupA, outsider, subsidiary)).status).toBe(400);
    expect((await intercompany(tokenA, groupA, subsidiary, subsidiary)).status).toBe(400);
    expect((await intercompany(tokenA, groupA, A.entityId, subsidiary)).status).toBe(201);
  });

  it("eliminates only in the tenant's runs, against the run's own group", async () => {
    const runA = (await run(tokenA, groupA)).body.id;
    expect((await eliminate(tokenA, runB)).status).toBe(404);
    expect((await eliminate(tokenA, 'not-a-uuid')).status).toBe(400);
    expect((await eliminate(tokenA, runA, intercompanyB)).status).toBe(400);
    const own = (await intercompany(tokenA, groupA, subsidiary, A.entityId)).body.id;
    expect((await eliminate(tokenA, runA, own)).status).toBe(201);
    expect((await eliminate(tokenA, runA)).status).toBe(201);
  });

  it("reports a group in one of the company's currencies, which then stays in use", async () => {
    const create = (functionalCurrency: string) => call(app, 'POST', '/consolidation/groups', {
      token: tokenA, body: { parentEntityId: A.entityId, name: `G-${randomUUID().slice(0, 6)}`, functionalCurrency },
    });
    const refused = await create('eur');
    expect(refused.status).toBe(400);
    expect(refused.body.error).toBe('Not a currency this company uses: EUR');
    expect((await create('ZZZ')).body.error).toBe('Not a currency this company uses: ZZZ');

    expect((await call(app, 'PUT', '/currencies/EUR', { token: tokenA, body: { enabled: true } })).status).toBe(200);
    const created = await create('eur');
    expect(created.status).toBe(201);
    expect(created.body.functional_currency).toBe('EUR');

    expect((await call(app, 'GET', '/currencies/EUR', { token: tokenA })).body).toMatchObject({ enabled: true, consolidationGroups: 1 });
    const kept = await call(app, 'PUT', '/currencies/EUR', { token: tokenA, body: { enabled: false } });
    expect(kept.status).toBe(409);
    expect(kept.body.error).toBe(`EUR stays in use: consolidation groups ${created.body.name} report in EUR.`);

    await data.owner.query(`UPDATE consolidation_group SET status = 'INACTIVE' WHERE id = $1`, [created.body.id]);
    expect((await call(app, 'PUT', '/currencies/EUR', { token: tokenA, body: { enabled: false } })).status).toBe(200);
  });
});
