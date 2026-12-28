import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildApp } from '../app.js';
import { closeOnSignal } from './shutdown.js';

const before = { term: process.listeners('SIGTERM'), int: process.listeners('SIGINT') };
afterEach(() => {
  for (const [signal, kept] of [['SIGTERM', before.term], ['SIGINT', before.int]] as const) {
    for (const listener of process.listeners(signal)) if (!kept.includes(listener)) process.off(signal, listener);
  }
});

describe('closeOnSignal', () => {
  it('finishes the request in progress, with its database work, before the process ends', async () => {
    const app = await buildApp();
    let started!: () => void;
    const inProgress = new Promise<void>((resolve) => { started = resolve; });
    app.get('/slow-for-test', async () => {
      started();
      await app.pg.system.query('SELECT pg_sleep(0.5)', []);
      return { rows: (await app.pg.system.query('SELECT 1 AS one', [])).rows };
    });
    await app.listen({ port: 0, host: '127.0.0.1' });
    const url = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}/slow-for-test`;

    const exit = vi.fn();
    closeOnSignal(app, exit);
    const answer = fetch(url);
    await inProgress;
    process.emit('SIGTERM');
    process.emit('SIGINT'); // a second signal does not start over

    const reply = await answer;
    expect(reply.status).toBe(200);
    expect(await reply.json()).toEqual({ rows: [{ one: 1 }] });
    await vi.waitFor(() => expect(exit).toHaveBeenCalled(), 8_000);
    expect(exit.mock.calls).toEqual([[0]]);
    await expect(fetch(url)).rejects.toThrow();
  }, 30_000);
});
