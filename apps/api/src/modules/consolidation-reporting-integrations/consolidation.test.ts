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
    const made = await run(tokenA, groupA);
    // Nothing is consolidated yet: the run does not claim to be complete.
    expect(made.body).toMatchObject({ status: 'DRAFT', source_journal_count: 0 });
    const runA = made.body.id;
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

    const deactivated = await call(app, 'PATCH', `/consolidation/groups/${created.body.id}`, { token: tokenA, body: { status: 'INACTIVE' } });
    expect(deactivated.status).toBe(200);
    expect((await call(app, 'PUT', '/currencies/EUR', { token: tokenA, body: { enabled: false } })).status).toBe(200);
    // Reactivating needs its currency back in use.
    const back = await call(app, 'PATCH', `/consolidation/groups/${created.body.id}`, { token: tokenA, body: { status: 'ACTIVE' } });
    expect(back.status).toBe(400);
    expect(back.body.error).toBe('Not a currency this company uses: EUR');
  });

  it('edits a group, and fixes its parent, currency and method once it has runs', async () => {
    const patch = (groupId: string, body: object, token = tokenA) => call(app, 'PATCH', `/consolidation/groups/${groupId}`, { token, body });
    const fresh = (await group(tokenA, A.entityId)).body;

    const edited = await patch(fresh.id, { name: `${fresh.name} renamed`, parentEntityId: subsidiary, consolidationMethod: 'EQUITY' });
    expect(edited.status).toBe(200);
    expect(edited.body).toMatchObject({
      name: `${fresh.name} renamed`, parent_entity_id: subsidiary, consolidation_method: 'EQUITY', functional_currency: 'USD', status: 'ACTIVE', runs: 0,
    });
    expect((await patch(fresh.id, { functionalCurrency: 'GBP' })).body.error).toBe('Not a currency this company uses: GBP');
    expect((await patch(fresh.id, { parentEntityId: B.entityId })).status).toBe(404);
    expect((await patch(fresh.id, { name: '' })).status).toBe(400);

    // Group A has a run: its parent and method stay; the name and status may change.
    const groupAName = (await call(app, 'GET', '/consolidation/groups', { token: tokenA })).body.groups.find((g: { id: string }) => g.id === groupA).name;
    const fixed = await patch(groupA, { parentEntityId: subsidiary, consolidationMethod: 'EQUITY' });
    expect(fixed.status).toBe(409);
    expect(fixed.body.error).toBe(`${groupAName} has consolidation runs: its parent entity and method stay as those runs used`);
    expect((await patch(groupA, { name: `${fresh.name} renamed` })).status).toBe(409);
    expect((await patch(groupA, { parentEntityId: A.entityId, name: groupAName })).status).toBe(200);

    // Another tenant's group, or a non-manager, can't.
    expect((await patch(groupB, { name: 'Taken over' })).status).toBe(404);
    expect((await call(app, 'POST', '/consolidation/groups', {
      token: tokenA, body: { parentEntityId: A.entityId, name: `${fresh.name} renamed`, functionalCurrency: 'USD' },
    })).status).toBe(409);
  });

  it('takes nothing new into an inactive group, and keeps it listed', async () => {
    const g = (await group(tokenA, A.entityId)).body.id;
    expect((await member(tokenA, g, A.entityId)).status).toBe(201);
    expect((await call(app, 'PATCH', `/consolidation/groups/${g}`, { token: tokenA, body: { status: 'INACTIVE' } })).body.status).toBe('INACTIVE');
    const refused = await run(tokenA, g);
    expect(refused.status).toBe(409);
    expect(refused.body.error).toMatch(/is inactive: reactivate it first$/);
    expect((await member(tokenA, g, subsidiary)).status).toBe(409);
    expect((await intercompany(tokenA, g, A.entityId, subsidiary)).status).toBe(409);
    expect((await call(app, 'GET', '/consolidation/groups', { token: tokenA })).body.groups.find((x: { id: string }) => x.id === g).status).toBe('INACTIVE');

    expect((await call(app, 'PATCH', `/consolidation/groups/${g}`, { token: tokenA, body: { status: 'ACTIVE' } })).status).toBe(200);
    expect((await run(tokenA, g)).status).toBe(201);
  });

  describe('members', () => {
    const members = (groupId: string, token = tokenA) => call(app, 'GET', `/consolidation/groups/${groupId}/members`, { token });
    const patchMember = (groupId: string, memberId: string, body: object, token = tokenA) =>
      call(app, 'PATCH', `/consolidation/groups/${groupId}/members/${memberId}`, { token, body });
    const removeMember = (groupId: string, memberId: string, token = tokenA) =>
      call(app, 'DELETE', `/consolidation/groups/${groupId}/members/${memberId}`, { token });

    it('lists, edits and deactivates a member', async () => {
      const g = (await group(tokenA, A.entityId)).body.id;
      const added = await member(tokenA, g, subsidiary);
      expect(added.status).toBe(201);
      expect((await member(tokenA, g, subsidiary)).status).toBe(409);
      expect((await member(tokenA, g, A.entityId)).status).toBe(201);

      const listed = (await members(g)).body.members;
      expect(listed.map((m: { legal_entity_id: string; is_parent: boolean }) => [m.legal_entity_id, m.is_parent])).toEqual([[A.entityId, true], [subsidiary, false]]);
      const edited = await patchMember(g, added.body.id, { ownershipPercentage: 60, controlPercentage: 51, consolidationMethod: 'PROPORTIONATE' });
      expect(edited.status).toBe(200);
      expect(edited.body).toMatchObject({
        entity_name: 'Subsidiary', ownership_percentage: '60.000000', control_percentage: '51.000000', consolidation_method: 'PROPORTIONATE', is_active: true,
      });
      expect((await patchMember(g, added.body.id, { ownershipPercentage: 101 })).status).toBe(400);
      expect((await patchMember(g, added.body.id, { isActive: false })).body.is_active).toBe(false);
      // An inactive member takes no intercompany entries.
      expect((await intercompany(tokenA, g, A.entityId, subsidiary)).status).toBe(400);
    });

    it('removes a member only while nothing uses the membership', async () => {
      const g = (await group(tokenA, A.entityId)).body.id;
      const parent = (await member(tokenA, g, A.entityId)).body.id;
      const sub = (await member(tokenA, g, subsidiary)).body.id;
      const spare = (await member(tokenA, g, outsider)).body.id;
      expect((await removeMember(g, spare)).status).toBe(204);
      expect((await members(g)).body.members).toHaveLength(2);

      expect((await intercompany(tokenA, g, A.entityId, subsidiary)).status).toBe(201);
      const kept = await removeMember(g, sub);
      expect(kept.status).toBe(409);
      expect(kept.body.error).toBe('Subsidiary stays a member because it has intercompany entries in the group: deactivate it instead');

      expect((await run(tokenA, g)).status).toBe(201);
      expect((await removeMember(g, parent)).body.error).toMatch(/because the group has consolidation runs and it has intercompany entries/);
      expect((await removeMember(g, randomUUID())).status).toBe(404);
    });

    it("keeps other tenants' and other groups' members apart", async () => {
      const bMembers = (await members(groupB, tokenB)).body.members;
      expect(bMembers.length).toBeGreaterThan(0);
      expect((await members(groupB)).status).toBe(404);
      expect((await patchMember(groupB, bMembers[0].id, { isActive: false })).status).toBe(404);
      expect((await removeMember(groupB, bMembers[0].id)).status).toBe(404);
      // The right tenant, the wrong group.
      const aMember = (await members(groupA)).body.members[0].id;
      const other = (await group(tokenA, A.entityId)).body.id;
      expect((await patchMember(other, aMember, { isActive: false })).status).toBe(404);
      expect((await patchMember(groupA, 'not-a-uuid', { isActive: false })).status).toBe(400);
    });
  });
});
