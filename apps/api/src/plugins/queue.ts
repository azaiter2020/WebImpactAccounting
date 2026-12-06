import fp from 'fastify-plugin';
import { PgBoss } from 'pg-boss';
import { getEnv } from '../config/index.js';

declare module 'fastify' {
  interface FastifyInstance {
    queue: PgBoss;
  }
}

async function queuePlugin(fastify: any) {
  const env = getEnv();
  const boss = new PgBoss(env.DATABASE_URL, {
    schema: 'public',
    table: 'outbox_event',
    pollInterval: 1000,
    retentionDays: 7,
    archiveCompletedJobsEvery: '1 hour',
    deleteCompletedJobsEvery: '1 day',
  });

  await boss.start();
  fastify.log.info('✅ Queue (pg-boss) started');

  // Register job handlers
  boss.work('journal_posted', { teamSize: 4 }, async (job) => {
    const { journalId, legalEntityId } = job.data;
    fastify.log.info({ journalId, legalEntityId }, 'Processing journal_posted event');
    // TODO: notificationService, reportingService, webhookService
  });

  boss.work('depreciation_run', { teamSize: 2 }, async (job) => {
    const { legalEntityId } = job.data;
    fastify.log.info({ legalEntityId }, 'Running depreciation');
    // TODO: depreciationService
  });

  boss.work('fx_revaluation', { teamSize: 2 }, async (job) => {
    const { legalEntityId } = job.data;
    fastify.log.info({ legalEntityId }, 'Running FX revaluation');
    // TODO: fxRevaluationService
  });

  boss.work('payroll_accrual', { teamSize: 2 }, async (job) => {
    const { legalEntityId, periodId } = job.data;
    fastify.log.info({ legalEntityId, periodId }, 'Running payroll accrual');
    // TODO: payrollAccrualService
  });

  boss.work('period_close_reminder', { teamSize: 1 }, async (job) => {
    const { legalEntityId, periodId } = job.data;
    fastify.log.info({ legalEntityId, periodId }, 'Sending period close reminder');
    // TODO: notificationService
  });

  // Scheduled jobs
  boss.schedule('depreciation-run', '0 2 * * *', async () => {
    await boss.publish('depreciation_run', { legalEntityId: 'all' });
  });

  boss.schedule('fx-revaluation', '0 3 * * *', async () => {
    await boss.publish('fx_revaluation', { legalEntityId: 'all' });
  });

  boss.schedule('payroll-accrual', '0 4 * * *', async () => {
    await boss.publish('payroll_accrual', { legalEntityId: 'all' });
  });

  boss.schedule('period-close-reminders', '0 9 * * 1-5', async () => {
    await boss.publish('period_close_reminder', { legalEntityId: 'all', periodId: 'current' });
  });

  fastify.decorate('queue', boss);

  fastify.addHook('onClose', async () => {
    await boss.stop();
    fastify.log.info('Queue stopped');
  });
}

export default fp(queuePlugin, { name: 'queue', dependencies: ['database'] });