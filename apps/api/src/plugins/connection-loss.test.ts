import Fastify, { type FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { integrationEnabled } from '../test/fixtures.js';

/**
 * A database restart or failover cuts every connection. Nobody listened for that, so Node
 * ended the whole process, API or worker, for one lost connection. Each case cuts a
 * connection of its own, then asks for another: an unheard error also fails the test run.
 */
describe.skipIf(!integrationEnabled)('lost database connections', () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    const { default: databasePlugin } = await import('./database.js');
    const { default: queuePlugin } = await import('./queue.js');
    app = Fastify({ logger: false });
    await app.register(databasePlugin);
    await app.register(queuePlugin);
    await app.ready();
  });

  afterAll(async () => {
    await app?.close();
  });

  const cut = async (pid: number) => {
    await app.pg.system.query('SELECT pg_terminate_backend($1)', [pid]);
    await new Promise((resolve) => setTimeout(resolve, 200));
  };

  it('goes on after losing an idle connection', async () => {
    const { rows } = await app.pg.query('SELECT pg_backend_pid() AS pid');
    await cut(rows[0].pid);
    const again = await app.pg.query('SELECT pg_backend_pid() AS pid');
    expect(again.rows[0].pid).not.toBe(rows[0].pid);
  });

  it('refuses only the work whose connection was lost', async () => {
    await expect(app.pg.transaction(async (client) => {
      const { rows } = await client.query('SELECT pg_backend_pid() AS pid');
      await cut(rows[0].pid);
      await client.query('SELECT 1');
    })).rejects.toThrow();
    expect((await app.pg.query('SELECT 1 AS one')).rows).toEqual([{ one: 1 }]);
  });

  it("goes on after the job queue loses one", async () => {
    const queue = app.queue.getDb();
    const { rows } = await queue.executeSql('SELECT pg_backend_pid() AS pid');
    await cut(rows[0].pid);
    expect((await queue.executeSql('SELECT 1 AS one')).rows).toEqual([{ one: 1 }]);
  });
});
