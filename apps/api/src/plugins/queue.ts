import type { FastifyInstance } from 'fastify';
import fp from 'fastify-plugin';
import { PgBoss } from 'pg-boss';
import { getEnv } from '../config/index.js';
import { SYSTEM_ACTOR_ID, runScheduledDepreciation } from '../modules/assets-tax-payroll-projects/depreciation.js';
import { runScheduledFxRevaluation } from '../modules/accounting/fx-revaluation.js';
import { processManagementReportRun, resumeInterruptedRuns } from '../modules/consolidation-reporting-integrations/management-report-run.js';
import { emailScheduledRun, runDueSchedules } from '../modules/consolidation-reporting-integrations/report-schedules.js';
import { deliverDueWebhooks, dispatchOutbox, httpTransport } from '../modules/consolidation-reporting-integrations/webhooks.js';
import { runFollowUpReminders } from '../modules/crm/follow-ups.js';
import { runPeriodCloseReminders } from '../modules/notifications/period-close-reminders.js';
import { configuredRateProvider, runRateFeed } from '../modules/platform/rate-feed.js';
import { RATE_FEED_SCHEDULE, feedSetting } from '../modules/platform/rate-feed-routes.js';
import { createEmailTransport, deliverPendingEmails, mailTransportSetting } from '../services/email.js';
import { runDueRecurringJournals } from '../modules/accounting/recurring-journals.js';
import { runDueAutoReversals } from '../modules/accounting/auto-reversal.js';
import { runDueAmortization } from '../modules/accounting/amortization.js';
import { runDueRecurringInvoices } from '../modules/ar-ap-cash/recurring-invoices.js';
import { businessToday } from '../utils/business-day.js';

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

/** The jobs that start by the clock. */
async function scheduleJobs(boss: PgBoss): Promise<void> {
  await boss.schedule('depreciation_run', '0 2 * * *', {});
  await boss.schedule('fx_revaluation', '0 3 * * *', {});
  await boss.schedule('exchange_rate_feed', RATE_FEED_SCHEDULE, {});
  // A payroll run posts its own accrual (payroll.ts); the old nightly accrual job did nothing.
  await boss.unschedule('payroll_accrual').catch(() => undefined);
  await boss.schedule('period_close_reminder', '0 9 * * 1-5', {});
  await boss.schedule('crm_follow_ups', '0 8 * * *', {});
  await boss.schedule('email_delivery', '*/5 * * * *', {});
  await boss.schedule('report_schedule_tick', '* * * * *', {});
  await boss.schedule('recurring_journals', '30 1 * * *', {});
  await boss.schedule('journal_auto_reversals', '15 1 * * *', {});
  await boss.schedule('amortization', '20 1 * * *', {});
  await boss.schedule('recurring_invoices', '45 1 * * *', {});
  await boss.schedule('webhook_delivery', '* * * * *', {});
}

async function queuePlugin(fastify: FastifyInstance) {
  const env = getEnv();
  // pg-boss 12 takes no polling or retention options here: polling is set per
  // worker and retention per queue, and both keep pg-boss's defaults.
  const boss = new PgBoss(env.DATABASE_URL);
  // A lost connection or a failed poll: pg-boss tries again by itself. Unheard, it would end the process.
  // Only the message is logged: the error can also hold the connection and its settings.
  boss.on('error', (err: Error & { code?: string }) => fastify.log.error({ code: err.code, reason: err.message }, 'Queue error'));

  await boss.start();
  fastify.log.info('✅ Queue (pg-boss) started');

  const queueNames = [
    'depreciation_run',
    'fx_revaluation',
    'exchange_rate_feed',
    'period_close_reminder',
    'email_delivery',
    'report_run',
    'report_schedule_tick',
    'crm_follow_ups',
    'recurring_journals',
    'journal_auto_reversals',
    'amortization',
    'recurring_invoices',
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
    const today = data?.today ?? businessToday();
    const results = await runScheduledDepreciation(fastify, { today });
    fastify.log.info({ today, runs: results.filter((r) => r.outcome === 'created').length, results }, 'Scheduled depreciation done');
  }));

  // Nightly: drafts the FX revaluation of each entity's oldest ended, still open period
  // (entities with a recorded policy only); the journal then goes through approval.
  boss.work('fx_revaluation', eachJob(async (data: { today?: string }) => {
    const today = data?.today ?? businessToday();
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
    const rateDate = data?.rateDate ?? businessToday();
    const run = await runRateFeed(fastify.pg.system, provider, { rateDate, requestedBy: null });
    const log = run.status === 'SUCCEEDED' ? fastify.log.info.bind(fastify.log) : fastify.log.error.bind(fastify.log);
    log({ provider: run.provider, rateDate, status: run.status, created: run.rates_created, error: run.error }, 'Exchange-rate feed done');
  }));

  // Weekdays: reminds whoever can close periods about ended periods still open.
  boss.work('period_close_reminder', eachJob(async (data: { today?: string }) => {
    const today = data?.today ?? businessToday();
    const results = await runPeriodCloseReminders(fastify, { today });
    fastify.log.info({ today, reminded: results.filter((r) => r.outcome === 'reminded').length, results }, 'Period close reminders done');
    if (results.some((r) => r.emailed)) await boss.send('email_delivery', {});
  }));

  // Each morning: reminds people of the customer follow-ups they have to do (crm/follow-ups.ts).
  boss.work('crm_follow_ups', eachJob(async (data: { today?: string }) => {
    const today = data?.today ?? businessToday();
    const results = await runFollowUpReminders(fastify, { today });
    if (results.length > 0) fastify.log.info({ today, results }, 'Follow-up reminders done');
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

  // Each morning: makes the draft journals recurring journals are due to make (recurring-journals.ts).
  boss.work('recurring_journals', eachJob(async (data: { today?: string }) => {
    const today = data?.today ?? businessToday();
    const results = await runDueRecurringJournals(fastify, { today });
    if (results.length > 0) fastify.log.info({ today, results }, 'Recurring journals done');
  }));

  // Each morning: posts the reversals of accruals whose reversal day has come (auto-reversal.ts).
  boss.work('journal_auto_reversals', eachJob(async (data: { today?: string }) => {
    const today = data?.today ?? businessToday();
    const results = await runDueAutoReversals(fastify, { today });
    if (results.length > 0) fastify.log.info({ today, results }, 'Automatic journal reversals done');
  }));

  // Each morning: posts the months of prepayment and deferred income schedules that have come (amortization.ts).
  boss.work('amortization', eachJob(async (data: { today?: string }) => {
    const today = data?.today ?? businessToday();
    const results = await runDueAmortization(fastify, { today });
    if (results.length > 0) fastify.log.info({ today, results }, 'Amortization done');
  }));

  // Each morning: makes the draft customer invoices recurring invoices are due to make (recurring-invoices.ts).
  boss.work('recurring_invoices', eachJob(async (data: { today?: string }) => {
    const today = data?.today ?? businessToday();
    const results = await runDueRecurringInvoices(fastify, { today });
    if (results.length > 0) fastify.log.info({ today, results }, 'Recurring invoices done');
  }));

  // Each minute: queues a run of every report schedule that is due.
  boss.work('report_schedule_tick', eachJob(async () => {
    const results = await runDueSchedules(fastify);
    if (results.length > 0) fastify.log.info({ results }, 'Report schedules done');
    const resumed = await resumeInterruptedRuns(fastify);
    if (resumed.failed || resumed.queued) fastify.log.warn(resumed, 'Report runs were interrupted');
  }));

  // Each minute (and when asked): outbox events become webhook deliveries, and due deliveries
  // are sent, signed, to public addresses only (webhooks.ts).
  boss.work('webhook_delivery', eachJob(async () => {
    const dispatched = await dispatchOutbox(fastify.pg.system);
    const sent = await deliverDueWebhooks(fastify.pg.system, httpTransport());
    if (dispatched.deliveries > 0 || sent.length > 0) {
      fastify.log.info({ dispatched, sent: sent.map((o) => ({ id: o.id, status: o.status, error: o.error })) }, 'Webhooks');
    }
  }));

  // No importer or exporter is built yet (the chart of accounts has its own
  // import/export, reports go out through report runs), and the API no longer
  // queues them. A job left from before fails saying so, rather than claiming
  // to have done work it did not do.
  boss.work('data_import', { localConcurrency: 2 }, eachJob(async (data: { importId: string; tenantId: string }) => {
    await fastify.pg.system.query(
      `UPDATE data_import SET status = 'FAILED', updated_at = NOW(),
         error_details = jsonb_build_array(jsonb_build_object('code', 'no_engine',
           'message', 'No importer is built for ' || import_type || ' from ' || source_format))
       WHERE id = $1 AND tenant_id = $2 AND status = 'QUEUED'`,
      [data.importId, data.tenantId]
    );
  }));

  boss.work('data_export', { localConcurrency: 2 }, eachJob(async (data: { exportId: string; tenantId: string }) => {
    await fastify.pg.system.query(
      `UPDATE data_export SET status = 'FAILED',
         error_message = 'No exporter is built for ' || export_type || ' to ' || destination_format
       WHERE id = $1 AND tenant_id = $2 AND status = 'QUEUED'`,
      [data.exportId, data.tenantId]
    );
  }));

  // Scheduled jobs. Not in tests: each test file starts the whole app on one database, so a job that
  // starts by the clock would take what another file's test is about to handle itself.
  if (env.NODE_ENV !== 'test') await scheduleJobs(boss);

  fastify.decorate('queue', boss);

  fastify.addHook('onClose', async () => {
    await boss.stop();
    fastify.log.info('Queue stopped');
  });
}

export default fp(queuePlugin, { name: 'queue', dependencies: ['database'] });