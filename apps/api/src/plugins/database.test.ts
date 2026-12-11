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
  /** How each handler ended: 'ok' or the error's name. */
  const outcomes: string[] = [];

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
});
