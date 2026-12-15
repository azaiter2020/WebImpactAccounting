import type { FastifyInstance } from 'fastify';
import fp from 'fastify-plugin';
import { PgBoss } from 'pg-boss';
import { getEnv } from '../config/index.js';
import { SYSTEM_ACTOR_ID, runScheduledDepreciation } from '../modules/assets-tax-payroll-projects/depreciation.js';
import { runScheduledFxRevaluation } from '../modules/accounting/fx-revaluation.js';
import { processManagementReportRun } from '../modules/consolidation-reporting-integrations/management-report-run.js';
import { emailScheduledRun, runDueSchedules } from '../modules/consolidation-reporting-integrations/report-schedules.js';
import { runPeriodCloseReminders } from '../modules/notifications/period-close-reminders.js';
import { configuredRateProvider, runRateFeed } from '../modules/platform/rate-feed.js';
import { RATE_FEED_SCHEDULE, feedSetting } from '../modules/platform/rate-feed-routes.js';
import { createEmailTransport, deliverPendingEmails, mailTransportSetting } from '../services/email.js';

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

async function queuePlugin(fastify: FastifyInstance) {
  const env = getEnv();
  // pg-boss 12 takes no polling or retention options here: polling is set per
  // worker and retention per queue, and both keep pg-boss's defaults.
  const boss: any = new (PgBoss as any)(env.DATABASE_URL, { schema: 'public' });

  await boss.start();
  fastify.log.info('✅ Queue (pg-boss) started');

  const queueNames = [
    'depreciation_run',
    'fx_revaluation',
    'exchange_rate_feed',
    'payroll_accrual',
    'period_close_reminder',
    'email_delivery',
    'report_run',
    'report_schedule_tick',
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

  // Nightly: depreciates every period that has ended and has no run yet.
  boss.work('depreciation_run', eachJob(async (data: { today?: string }) => {
    const today = data?.today ?? new Date().toISOString().slice(0, 10);
    const results = await runScheduledDepreciation(fastify, { today });
    fastify.log.info({ today, runs: results.filter((r) => r.outcome === 'created').length, results }, 'Scheduled depreciation done');
  }));

  // Nightly: drafts the FX revaluation of each entity's oldest ended, still open period
  // (entities with a recorded policy only); the journal then goes through approval.
  boss.work('fx_revaluation', eachJob(async (data: { today?: string }) => {
    const today = data?.today ?? new Date().toISOString().slice(0, 10);
    const results = await runScheduledFxRevaluation(fastify, { today, actorId: SYSTEM_ACTOR_ID });
    fastify.log.info({ today, drafted: results.filter((r) => r.outcome === 'created').length, results }, 'Scheduled FX revaluation done');
  }));

  // Weekdays: loads the day's shared rates from the configured provider, if any
  // (none is set up yet: the feed then does nothing). Each attempt is recorded.
  boss.work('exchange_rate_feed', eachJob(async (data: { rateDate?: string }) => {
    const provider = configuredRateProvider(feedSetting());
    if (!provider) {
      fastify.log.debug('No exchange-rate feed provider is set up: nothing to load');
      return;
    }
    const rateDate = data?.rateDate ?? new Date().toISOString().slice(0, 10);
    const run = await runRateFeed(fastify.pg.system, provider, { rateDate, requestedBy: null });
    const log = run.status === 'SUCCEEDED' ? fastify.log.info.bind(fastify.log) : fastify.log.error.bind(fastify.log);
    log({ provider: run.provider, rateDate, status: run.status, created: run.rates_created, error: run.error }, 'Exchange-rate feed done');
  }));

  boss.work('payroll_accrual', { localConcurrency: 2 }, eachJob(async (data: any) => {
    const { legalEntityId, periodId } = data;
    fastify.log.info({ legalEntityId, periodId }, 'Running payroll accrual');
    // TODO: payrollAccrualService
  }));

  // Weekdays: reminds whoever can close periods about ended periods still open.
  boss.work('period_close_reminder', eachJob(async (data: { today?: string }) => {
    const today = data?.today ?? new Date().toISOString().slice(0, 10);
    const results = await runPeriodCloseReminders(fastify, { today });
    fastify.log.info({ today, reminded: results.filter((r) => r.outcome === 'reminded').length, results }, 'Period close reminders done');
    if (results.some((r) => r.emailed)) await boss.send('email_delivery', {});
  }));

  // Sends the queued emails (email_message), and retries failed ones. Without a
  // transport (MAIL_TRANSPORT=none) emails stay queued until one is configured.
  const transport = await createEmailTransport(env, fastify.log);
  if (transport) {
    boss.work('email_delivery', eachJob(async () => {
      const result = await deliverPendingEmails(fastify, transport, { from: env.MAIL_FROM });
      if (result.sent || result.retrying || result.failed || result.cancelled) fastify.log.info(result, 'Email delivery done');
    }));
  } else {
    fastify.log.warn({ MAIL_TRANSPORT: mailTransportSetting(env) }, 'No email transport: emails stay queued');
  }

  // Runs each report and saves what it produced (or why it failed).
  boss.work('report_run', eachJob(async (data: { reportRunId: string; tenantId: string }) => {
    await processManagementReportRun(fastify, data.reportRunId, data.tenantId);
    // A scheduled run: its recipients hear that it is ready (or why not).
    await emailScheduledRun(fastify, data.reportRunId, data.tenantId);
  }));

  // Each minute: queues a run of every report schedule that is due.
  boss.work('report_schedule_tick', eachJob(async () => {
    const results = await runDueSchedules(fastify);
    if (results.length > 0) fastify.log.info({ results }, 'Report schedules done');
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
  await boss.schedule('fx_revaluation', '0 3 * * *', {});
  await boss.schedule('exchange_rate_feed', RATE_FEED_SCHEDULE, {});
  await boss.schedule('payroll_accrual', '0 4 * * *', { legalEntityId: 'all' });
  await boss.schedule('period_close_reminder', '0 9 * * 1-5', {});
  await boss.schedule('email_delivery', '*/5 * * * *', {});
  await boss.schedule('report_schedule_tick', '* * * * *', {});

  fastify.decorate('queue', boss);

  fastify.addHook('onClose', async () => {
    await boss.stop();
    fastify.log.info('Queue stopped');
  });
}

export default fp(queuePlugin, { name: 'queue', dependencies: ['database'] });