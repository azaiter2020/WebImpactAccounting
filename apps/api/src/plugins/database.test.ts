import { randomUUID } from 'node:crypto';
import Fastify, { type FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { integrationEnabled } from '../test/fixtures.js';

/**
 * A request's database connection must go back to the pool however the request
 * ends. Cancelled requests used to keep theirs: the handler went on after the
 * cancel and took a new connection, or one still being acquired was missed, and
 * after enough of them the pool was exhausted and the API hung.
 */
describe.skipIf(!integrationEnabled)('request database connections', () => {
  let app: FastifyInstance;
  let base: string;
  const LOCK_TENANT = randomUUID();
  /** How each handler ended: 'ok' or the error's name. */
  const outcomes: string[] = [];
  /** How each /churn handler ended. */
  const churn: string[] = [];

  beforeAll(async () => {
    const { default: databasePlugin, setDbTenantContext } = await import('./database.js');
    app = Fastify({ logger: false, forceCloseConnections: true });
    await app.register(databasePlugin);
    // A tenant-scoped handler that is still busy for a while after it starts.
    app.get('/slow', async () => {
      try {
        setDbTenantContext(randomUUID(), null);
        await app.pg.query('SELECT pg_sleep(0.3)');
        await app.pg.query('SELECT 1');
        outcomes.push('ok');
        return { ok: true };
      } catch (error) {
        outcomes.push((error as Error).name);
        throw error;
      }
    });
    // Starts queries side by side on the request's connection, and on a transaction's client.
    app.get('/parallel', async () => {
      setDbTenantContext(randomUUID(), null);
      const loose = await Promise.all([1, 2, 3, 4].map((n) => app.pg.query('SELECT $1::int AS n, pg_sleep(0.01)', [n])));
      const inTx = await app.pg.transaction((client) => Promise.all([5, 6, 7].map((n) => client.query('SELECT $1::int AS n', [n]))));
      return { n: [...loose, ...inTx].map((result) => result.rows[0].n) };
    });
    // Switches company on every query, so each one first applies the session settings again:
    // a cancel often lands while those settings are being applied.
    app.get('/churn', async () => {
      const tenant = randomUUID();
      try {
        for (let i = 0; i < 400; i += 1) {
          setDbTenantContext(tenant, i % 2 === 0 ? randomUUID() : null);
          await app.pg.query('SELECT 1');
        }
        churn.push('ok');
        return { ok: true };
      } catch (error) {
        churn.push((error as Error).name);
        throw error;
      }
    });
    // Holds a key's session lock while it works (services/idempotency.ts).
    const { withIdempotencyLock } = await import('../services/idempotency.js');
    app.get('/locked', async () => {
      setDbTenantContext(LOCK_TENANT, null);
      return withIdempotencyLock(app.pg, 'test', LOCK_TENANT, 'key', async () => {
        await app.pg.query('SELECT pg_sleep(0.3)');
        return { ok: true };
      });
    });
    await app.listen({ port: 0, host: '127.0.0.1' });
    const address = app.server.address();
    base = `http://127.0.0.1:${typeof address === 'object' && address ? address.port : 0}`;
  });

  afterAll(async () => {
    await app?.close();
  });

  const checkedOut = () => {
    const { app: pool } = app.pg.poolStats();
    return pool.total - pool.idle;
  };

  async function until(condition: () => boolean, what: string, ms = 10_000) {
    const end = Date.now() + ms;
    while (!condition()) {
      if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
  }

  /** Starts `count` requests to /slow and cancels them all after `afterMs`. */
  async function cancelled(count: number, afterMs: number) {
    const before = outcomes.length;
    const controller = new globalThis.AbortController();
    const requests = Array.from({ length: count }, () =>
      fetch(`${base}/slow`, { signal: controller.signal }).then(
        () => 'answered',
        () => 'cancelled'
      )
    );
    setTimeout(() => controller.abort(), afterMs);
    const results = await Promise.all(requests);
    await until(() => outcomes.length >= before + count, 'every handler to finish');
    // The last release runs just after its handler ends.
    await until(() => checkedOut() === 0, 'every connection to be returned', 3_000).catch(() => undefined);
    return { results, ended: outcomes.slice(before) };
  }

  it('answers queries started side by side on one connection, in order', async () => {
    const response = await fetch(`${base}/parallel`);
    expect(await response.json()).toEqual({ n: [1, 2, 3, 4, 5, 6, 7] });
    await until(() => checkedOut() === 0, 'the connection to be returned');
  });

  it('returns the connection of a request that is answered', async () => {
    const res = await fetch(`${base}/slow`);
    expect(res.status).toBe(200);
    await until(() => checkedOut() === 0, 'the connection to be returned', 3_000).catch(() => undefined);
    expect(checkedOut()).toBe(0);
  });

  it('returns the connection of a request cancelled mid-query, and the handler cannot take another', async () => {
    const { results, ended } = await cancelled(1, 100);
    expect(results).toEqual(['cancelled']);
    expect(ended).toEqual(['RequestFinishedError']);
    expect(checkedOut()).toBe(0);
  });

  it('returns connections that were still being acquired when their requests were cancelled', async () => {
    // More requests than the pool holds (20): some are still waiting for a connection when cancelled.
    const { results } = await cancelled(30, 60);
    expect(results.every((r) => r === 'cancelled')).toBe(true);
    expect(checkedOut()).toBe(0);
    expect(app.pg.poolStats().app.waiting).toBe(0);
  });

  it('stops a cancelled handler with RequestFinishedError even while its session settings are being applied', async () => {
    for (let round = 0; round < 5; round += 1) {
      const controller = new globalThis.AbortController();
      const requests = Array.from({ length: 10 }, () => fetch(`${base}/churn`, { signal: controller.signal }).catch(() => 'cancelled'));
      setTimeout(() => controller.abort(), 15 + round * 7);
      await Promise.all(requests);
    }
    await until(() => churn.length >= 50, 'every handler to finish');
    expect([...new Set(churn)].filter((name) => name !== 'ok' && name !== 'RequestFinishedError')).toEqual([]);
    expect(churn).toContain('RequestFinishedError');
    await until(() => checkedOut() === 0, 'every connection to be returned', 3_000).catch(() => undefined);
    expect(checkedOut()).toBe(0);
  });

  it("releases a cancelled request's key lock before its connection goes back to the pool", async () => {
    const controller = new globalThis.AbortController();
    const cancelledRequest = fetch(`${base}/locked`, { signal: controller.signal }).catch(() => 'cancelled');
    setTimeout(() => controller.abort(), 100);
    expect(await cancelledRequest).toBe('cancelled');
    await until(() => checkedOut() === 0, 'the connection to be returned');
    // No connection still holds the key's lock. (Asking for it again would not show a leak:
    // the pool hands back the same connection, and advisory locks are re-entrant per session.)
    const held = await app.pg.system.query(
      `SELECT count(*)::int AS n FROM pg_locks
       WHERE locktype = 'advisory' AND ((classid::bigint << 32) | objid::bigint) = hashtextextended($1, 0)`,
      [`idempotency:test:${LOCK_TENANT}:key`]
    );
    expect(held.rows[0].n).toBe(0);
  });
});

describe('serializeQueries', () => {
  it('hands a connection one promise query at a time, in order, and goes on after a failure', async () => {
    const { serializeQueries } = await import('./database.js');
    let running = 0;
    let most = 0;
    const order: string[] = [];
    const client = {
      async query(text: string) {
        running += 1;
        most = Math.max(most, running);
        await new Promise((resolve) => setTimeout(resolve, 5));
        running -= 1;
        order.push(text);
        if (text === 'bad') throw new Error('refused');
        return text;
      },
    };
    serializeQueries(client);
    const results = await Promise.allSettled(['a', 'bad', 'c'].map((text) => client.query(text)));
    expect(most).toBe(1);
    expect(order).toEqual(['a', 'bad', 'c']);
    expect(results.map((result) => result.status)).toEqual(['fulfilled', 'rejected', 'fulfilled']);
  });

  it('passes callback calls straight through', async () => {
    const { serializeQueries } = await import('./database.js');
    const seen: unknown[][] = [];
    const client = { query: (...args: unknown[]) => { seen.push(args); return 'direct'; } };
    serializeQueries(client);
    const callback = () => undefined;
    expect(client.query('SELECT 1', [], callback)).toBe('direct');
    expect(seen).toEqual([['SELECT 1', [], callback]]);
  });
});
