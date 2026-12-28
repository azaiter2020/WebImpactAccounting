import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { TestData, call, integrationEnabled, login, startApp, type TestTenant } from '../test/fixtures.js';
import { eachJob } from './queue.js';

describe('eachJob', () => {
  it('handles every job of a batch, in order, with its data', async () => {
    const seen: number[] = [];
    await eachJob(async (data: { n: number }) => { seen.push(data.n); })([{ data: { n: 1 } }, { data: { n: 2 } }, { data: { n: 3 } }]);
    expect(seen).toEqual([1, 2, 3]);
  });

  it('fails the batch when a job fails', async () => {
    const seen: number[] = [];
    const worker = eachJob(async (data: { n: number }) => {
      if (data.n === 2) throw new Error('job 2 failed');
      seen.push(data.n);
    });
    await expect(worker([{ data: { n: 1 } }, { data: { n: 2 } }, { data: { n: 3 } }])).rejects.toThrow('job 2 failed');
    expect(seen).toEqual([1]);
  });

  it('accepts an empty batch', async () => {
    await expect(eachJob(async () => { throw new Error('not called'); })([])).resolves.toBeUndefined();
  });
});

describe.skipIf(!integrationEnabled)('background jobs', () => {
  let app: FastifyInstance;
  let data: TestData;
  let T: TestTenant;
  let token: string;
  let userId: string;

  beforeAll(async () => {
    app = await startApp();
    data = new TestData();
    T = await data.tenant('queue-jobs');
    const admin = await data.user('queue-admin', { tenant: T, role: 'tenant_admin' });
    userId = admin.id;
    token = (await login(app, admin.email)).accessToken;
  });

  afterAll(async () => {
    await data?.cleanup();
    await app?.close();
  });

  /** Waits for the queue worker to finish a job's row. */
  async function completed(table: 'data_import' | 'data_export', id: string) {
    for (let i = 0; i < 100; i++) {
      const row = (await data.owner.query(`SELECT * FROM ${table} WHERE id = $1`, [id])).rows[0];
      if (row.status !== 'QUEUED') return row;
      await new Promise((r) => setTimeout(r, 200));
    }
    throw new Error(`${table} ${id} was never picked up`);
  }

  it('answers at once that there is no general import or export, and keeps nothing', async () => {
    const body = { type: 'JOURNALS', format: 'CSV', legalEntityId: T.entityId, idempotencyKey: randomUUID() };
    const asked = await call(app, 'POST', '/integrations/imports', { token, body });
    expect([asked.status, asked.body.code]).toEqual([501, 'import_not_available']);
    const out = await call(app, 'POST', '/integrations/exports', { token, body });
    expect([out.status, out.body.code]).toEqual([501, 'export_not_available']);
    for (const table of ['data_import', 'data_export']) {
      expect((await data.owner.query(`SELECT 1 FROM ${table} WHERE tenant_id = $1`, [T.tenantId])).rowCount).toBe(0);
    }
  });

  it('fails an import left in the queue saying no importer is built, rather than claiming it ran', async () => {
    const id = (await data.owner.query(
      `INSERT INTO data_import (tenant_id, legal_entity_id, import_type, source_format, status, summary, idempotency_key, created_by)
       VALUES ($1, $2, 'JOURNALS', 'CSV', 'QUEUED', '{}', $3, $4) RETURNING id`, [T.tenantId, T.entityId, randomUUID(), userId])).rows[0].id;
    await app.queue!.send('data_import', { importId: id, tenantId: T.tenantId });
    const row = await completed('data_import', id);
    expect(row).toMatchObject({ status: 'FAILED', summary: {}, error_details: [{ code: 'no_engine', message: 'No importer is built for JOURNALS from CSV' }] });
  });

  it('fails an export left in the queue saying no exporter is built', async () => {
    const id = (await data.owner.query(
      `INSERT INTO data_export (tenant_id, legal_entity_id, export_type, destination_format, parameters, status, idempotency_key, created_by)
       VALUES ($1, $2, 'TRIAL_BALANCE', 'JSON', '{}', 'QUEUED', $3, $4) RETURNING id`, [T.tenantId, T.entityId, randomUUID(), userId])).rows[0].id;
    await app.queue!.send('data_export', { exportId: id, tenantId: T.tenantId });
    expect(await completed('data_export', id)).toMatchObject({ status: 'FAILED', error_message: 'No exporter is built for TRIAL_BALANCE to JSON' });
  });
});
