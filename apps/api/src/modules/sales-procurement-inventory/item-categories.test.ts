import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { TestData, call, integrationEnabled, login, startApp, type TestTenant } from '../../test/fixtures.js';

describe.skipIf(!integrationEnabled)('item categories', () => {
  let app: FastifyInstance;
  let data: TestData;
  let T: TestTenant;
  let admin: string;
  let reader: string;
  const path = (rest = '') => `/entities/${T.entityId}/item-categories${rest}`;
  const add = (body: Record<string, unknown>) => call(app, 'POST', path(), { token: admin, body });

  beforeAll(async () => {
    app = await startApp();
    data = new TestData();
    T = await data.tenant('item-categories');
    admin = (await login(app, (await data.user('ic-admin', { tenant: T, role: 'tenant_admin' })).email)).accessToken;
    reader = (await login(app, (await data.user('ic-auditor', { tenant: T, role: 'auditor' })).email)).accessToken;
  });

  afterAll(async () => {
    await data?.cleanup();
    await app?.close();
  });

  it('adds categories under one another, once per code, and lists them with their items', async () => {
    const food = await add({ code: 'FOOD', name: 'Food', nameAr: 'أغذية' });
    expect(food.status, JSON.stringify(food.body)).toBe(201);
    expect(food.body).toMatchObject({ code: 'FOOD', name: 'Food', nameAr: 'أغذية', parentId: null, isActive: true, items: 0 });
    const cakes = await add({ code: 'CAKES', name: 'Cakes', parentId: food.body.id });
    expect(cakes.body.parentId).toBe(food.body.id);
    expect((await add({ code: 'FOOD', name: 'Again' })).body.code).toBe('item_category_code_taken');
    expect((await add({ code: 'X', name: 'X', parentId: randomUUID() })).status).toBe(404);

    const item = await call(app, 'POST', `/entities/${T.entityId}/items`, { token: admin, body: { code: 'CAKE', name: 'Cake', baseUomCode: 'EA', itemType: 'SERVICE', categoryId: cakes.body.id } });
    expect(item.status, JSON.stringify(item.body)).toBe(201);
    expect(item.body.category_id).toBe(cakes.body.id);
    const listed = await call(app, 'GET', path(), { token: reader });
    expect(listed.status).toBe(200);
    expect(listed.body.categories.map((c: { code: string; items: number }) => [c.code, c.items])).toEqual([['CAKES', 1], ['FOOD', 0]]);
    const items = (await call(app, 'GET', `/entities/${T.entityId}/items`, { token: reader })).body.items;
    expect(items.find((i: { code: string }) => i.code === 'CAKE').category_id).toBe(cakes.body.id);
    expect((await call(app, 'POST', path(), { token: reader, body: { code: 'R', name: 'R' } })).status).toBe(403);
  });

  it('renames and moves, never under itself; retires only without active ones under it; a retired one takes no items', async () => {
    const top = (await add({ code: 'TOP', name: 'Top' })).body;
    const mid = (await add({ code: 'MID', name: 'Middle', parentId: top.id })).body;
    const loop = await call(app, 'PATCH', path(`/${top.id}`), { token: admin, body: { parentId: mid.id } });
    expect([loop.status, loop.body.code]).toEqual([400, 'item_category_cycle']);
    expect((await call(app, 'PATCH', path(`/${top.id}`), { token: admin, body: { parentId: top.id } })).body.code).toBe('item_category_cycle');
    const busy = await call(app, 'PATCH', path(`/${top.id}`), { token: admin, body: { isActive: false } });
    expect([busy.status, busy.body.code, busy.body.details]).toEqual([409, 'item_category_has_children', { category: 'TOP', child: 'MID' }]);
    const renamed = await call(app, 'PATCH', path(`/${mid.id}`), { token: admin, body: { name: 'Mid', nameAr: 'وسط', parentId: null } });
    expect(renamed.body).toMatchObject({ name: 'Mid', nameAr: 'وسط', parentId: null });
    expect((await call(app, 'PATCH', path(`/${top.id}`), { token: admin, body: { isActive: false } })).body.isActive).toBe(false);
    const refused = await call(app, 'POST', `/entities/${T.entityId}/items`, { token: admin, body: { code: 'LATE', name: 'Late', baseUomCode: 'EA', itemType: 'SERVICE', categoryId: top.id } });
    expect([refused.status, refused.body.code, refused.body.details]).toEqual([400, 'item_category_inactive', { category: 'TOP' }]);
    const item = (await call(app, 'POST', `/entities/${T.entityId}/items`, { token: admin, body: { code: 'MOVE', name: 'Move', baseUomCode: 'EA', itemType: 'SERVICE' } })).body;
    expect((await call(app, 'PATCH', `/entities/${T.entityId}/items/${item.id}`, { token: admin, body: { categoryId: top.id } })).body.code).toBe('item_category_inactive');
    expect((await call(app, 'PATCH', `/entities/${T.entityId}/items/${item.id}`, { token: admin, body: { categoryId: mid.id } })).body.category_id).toBe(mid.id);
    expect((await call(app, 'PATCH', `/entities/${T.entityId}/items/${item.id}`, { token: admin, body: { categoryId: null } })).body.category_id).toBeNull();
  });
});
