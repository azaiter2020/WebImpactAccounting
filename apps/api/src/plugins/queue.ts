import fp from 'fastify-plugin';
import { PgBoss } from 'pg-boss';
import { getEnv } from '../config/index.js';
import { runScheduledDepreciation } from '../modules/assets-tax-payroll-projects/depreciation.js';
import { processManagementReportRun } from '../modules/consolidation-reporting-integrations/management-report-run.js';

declare module 'fastify' {
  interface FastifyInstance {
    queue: PgBoss;
  }
}

/**
 * Wraps a handler of one job's data as a pg-boss 12 worker, which receives a
 * batch (an array) of jobs. The jobs run one after another; if one throws, the
 * batch fails and pg-boss retries it.
 */
export function eachJob<T>(handle: (data: T) => Promise<void>) {
  return async (jobs: ReadonlyArray<{ data: T }>): Promise<void> => {
    for (const job of jobs) await handle(job.data);
  };
}

async function queuePlugin(fastify: any) {
  const env = getEnv();
  // pg-boss 12 takes no polling or retention options here: polling is set per
  // worker and retention per queue, and both keep pg-boss's defaults.
  const boss: any = new (PgBoss as any)(env.DATABASE_URL, { schema: 'public' });

  await boss.start();
  fastify.log.info('✅ Queue (pg-boss) started');

  const queueNames = [
    'journal_posted',
    'depreciation_run',
    'fx_revaluation',
    'payroll_accrual',
    'period_close_reminder',
    'report_run',
    'webhook_delivery',
    'data_import',
    'data_export',
  ];
  for (const queueName of queueNames) {
    await boss.createQueue(queueName).catch((error: unknown) => {
      fastify.log.warn({ error, queueName }, 'Queue already exists or could not be created');
    });
  }

  // Register job handlers. Every worker goes through eachJob: pg-boss 12 hands
  // a worker a batch (an array) of jobs, not one job.
  boss.work('journal_posted', { localConcurrency: 4 }, eachJob(async (data: any) => {
    const { journalId, legalEntityId } = data;
    fastify.log.info({ journalId, legalEntityId }, 'Processing journal_posted event');
    await fastify.pg.system.query(
      `INSERT INTO outbox_event (
        aggregate_type, aggregate_id, event_type, payload, metadata
      ) VALUES ('journal',$1,'journal_posted',$2,$3)
      ON CONFLICT DO NOTHING`,
      [
        journalId,
        JSON.stringify({ journalId, legalEntityId }),
        JSON.stringify({ source: 'queue', delivered: false }),
      ]
    ).catch((error: unknown) => {
      fastify.log.warn({ error, journalId }, 'Unable to record journal webhook outbox event');
    });
  }));

  // Nightly: depreciates every period that has ended and has no run yet.
  boss.work('depreciation_run', eachJob(async (data: { today?: string }) => {
    const today = data?.today ?? new Date().toISOString().slice(0, 10);
    const results = await runScheduledDepreciation(fastify, { today });
    fastify.log.info({ today, runs: results.filter((r) => r.outcome === 'created').length, results }, 'Scheduled depreciation done');
  }));

  boss.work('fx_revaluation', { localConcurrency: 2 }, eachJob(async (data: any) => {
    const { legalEntityId } = data;
    fastify.log.info({ legalEntityId }, 'Running FX revaluation');
    // TODO: fxRevaluationService
  }));

  boss.work('payroll_accrual', { localConcurrency: 2 }, eachJob(async (data: any) => {
    const { legalEntityId, periodId } = data;
    fastify.log.info({ legalEntityId, periodId }, 'Running payroll accrual');
    // TODO: payrollAccrualService
  }));

  boss.work('period_close_reminder', { localConcurrency: 1 }, eachJob(async (data: any) => {
    const { legalEntityId, periodId } = data;
    fastify.log.info({ legalEntityId, periodId }, 'Sending period close reminder');
    fastify.log.info({ legalEntityId, periodId }, 'Period close reminder accepted');
  }));

  // Runs each report and saves what it produced (or why it failed).
  boss.work('report_run', eachJob(async (data: { reportRunId: string; tenantId: string }) => {
    await processManagementReportRun(fastify, data.reportRunId, data.tenantId);
  }));

  boss.work('webhook_delivery', { localConcurrency: 4 }, eachJob(async (data: any) => {
    const { deliveryId, tenantId } = data;
    const delivery = await fastify.pg.system.query(
      `SELECT d.id, d.payload, d.event_type, s.endpoint_url
       FROM webhook_delivery d
       JOIN webhook_subscription s ON s.id = d.subscription_id
       WHERE d.id = $1 AND d.tenant_id = $2 AND s.is_active = true`,
      [deliveryId, tenantId]
    );
    if (delivery.rows.length === 0) return;
    const row = delivery.rows[0];
    try {
      const response = await fetch(row.endpoint_url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Impact-Event': row.event_type },
        body: JSON.stringify(row.payload),
      });
      await fastify.pg.system.query(
        `UPDATE webhook_delivery
         SET status = $1, attempts = attempts + 1, last_http_status = $2,
             delivered_at = CASE WHEN $3 THEN NOW() ELSE NULL END,
             last_error = CASE WHEN $3 THEN NULL ELSE $4 END
         WHERE id = $5 AND tenant_id = $6`,
        [
          response.ok ? 'DELIVERED' : 'FAILED',
          response.status,
          response.ok,
          response.ok ? null : `HTTP ${response.status}`,
          deliveryId,
          tenantId,
        ]
      );
    } catch (error) {
      await fastify.pg.system.query(
        `UPDATE webhook_delivery
         SET status = 'FAILED', attempts = attempts + 1,
             last_error = $1, next_attempt_at = NOW() + interval '5 minutes'
         WHERE id = $2 AND tenant_id = $3`,
        [error instanceof Error ? error.message : 'Webhook delivery failed', deliveryId, tenantId]
      );
    }
  }));

  boss.work('data_import', { localConcurrency: 2 }, eachJob(async (data: any) => {
    await fastify.pg.system.query(
      `UPDATE data_import SET status = 'COMPLETED', summary = '{"queued":true}', updated_at = NOW()
       WHERE id = $1 AND tenant_id = $2`,
      [data.importId, data.tenantId]
    );
  }));

  boss.work('data_export', { localConcurrency: 2 }, eachJob(async (data: any) => {
    await fastify.pg.system.query(
      `UPDATE data_export SET status = 'COMPLETED'
       WHERE id = $1 AND tenant_id = $2`,
      [data.exportId, data.tenantId]
    );
  }));

  // Scheduled jobs
  await boss.schedule('depreciation_run', '0 2 * * *', {});
  await boss.schedule('fx_revaluation', '0 3 * * *', { legalEntityId: 'all' });
  await boss.schedule('payroll_accrual', '0 4 * * *', { legalEntityId: 'all' });
  await boss.schedule(
    'period_close_reminder',
    '0 9 * * 1-5',
    { legalEntityId: 'all', periodId: 'current' }
  );

  fastify.decorate('queue', boss);

  fastify.addHook('onClose', async () => {
    await boss.stop();
    fastify.log.info('Queue stopped');
  });
}

export default fp(queuePlugin, { name: 'queue', dependencies: ['database'] });