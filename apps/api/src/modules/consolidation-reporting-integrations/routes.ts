import { z } from 'zod';
import { requirePermission } from '../../middleware/auth.js';

const dateSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

const ConsolidationGroupSchema = z.object({
  parentEntityId: z.string().uuid(),
  name: z.string().min(1).max(255),
  functionalCurrency: z.string().length(3),
  consolidationMethod: z.enum(['FULL', 'PROPORTIONATE', 'EQUITY']).default('FULL'),
});

const ConsolidationMemberSchema = z.object({
  legalEntityId: z.string().uuid(),
  ownershipPercentage: z.number().min(0).max(100).default(100),
  controlPercentage: z.number().min(0).max(100).default(100),
  consolidationMethod: z.enum(['FULL', 'PROPORTIONATE', 'EQUITY']).default('FULL'),
});

const ConsolidationRunSchema = z.object({
  consolidationDate: dateSchema,
  runNumber: z.string().min(1).max(100),
  idempotencyKey: z.string().min(1).max(255),
});

const IntercompanySchema = z.object({
  sourceEntityId: z.string().uuid(),
  counterpartyEntityId: z.string().uuid(),
  transactionDate: dateSchema,
  transactionType: z.enum(['SALE', 'LOAN', 'DIVIDEND', 'OTHER']),
  amount: z.number().positive(),
  currency: z.string().length(3),
  sourceDocumentReference: z.string().max(255).optional(),
  idempotencyKey: z.string().min(1).max(255),
});

const EliminationSchema = z.object({
  intercompanyTransactionId: z.string().uuid().optional(),
  debitAccountCode: z.string().min(1).max(50),
  creditAccountCode: z.string().min(1).max(50),
  amount: z.number().positive(),
  description: z.string().optional(),
});

const ReportDefinitionSchema = z.object({
  code: z.string().min(1).max(50),
  name: z.string().min(1).max(255),
  reportType: z.enum(['DASHBOARD', 'KPI', 'STATEMENT', 'CONSOLIDATED', 'CUSTOM']),
  legalEntityId: z.string().uuid().optional(),
  parametersSchema: z.record(z.string(), z.unknown()).default({}),
  layout: z.record(z.string(), z.unknown()).default({}),
});

const ReportScheduleSchema = z.object({
  reportDefinitionId: z.string().uuid(),
  name: z.string().min(1).max(255),
  cronExpression: z.string().min(1).max(100),
  parameters: z.record(z.string(), z.unknown()).default({}),
  deliveryFormat: z.enum(['PDF', 'CSV', 'XLSX', 'JSON']).default('PDF'),
  recipients: z.array(z.string().email()).default([]),
});

const WebhookSchema = z.object({
  endpointUrl: z.string().url(),
  eventTypes: z.array(z.string().min(1)).min(1),
  secretReference: z.string().min(1).max(255),
});

const DataJobSchema = z.object({
  type: z.string().min(1).max(50),
  format: z.enum(['CSV', 'JSON', 'XLSX', 'XML']),
  legalEntityId: z.string().uuid().optional(),
  parameters: z.record(z.string(), z.unknown()).default({}),
  idempotencyKey: z.string().min(1).max(255),
});

export async function consolidationReportingIntegrationsRoutes(fastify: any) {
  fastify.addHook('preHandler', async (request: any, reply: any) => {
    await fastify.authenticateToken(request, reply);
    const user = (request as any).user;
    const tenantContext = {
      tenantId: user.tenantId,
      entityId: user.entityId,
      userId: user.userId,
    };
    request.tenantContext = tenantContext;
    (request as any).tenantContext = tenantContext;
  });

  fastify.post(
    '/consolidation/groups',
    { preHandler: [requirePermission('consolidation.group.manage')] },
    async (request: any, reply: any) => {
      const body = ConsolidationGroupSchema.parse(request.body);
      const parent = await fastify.pg.query(
        'SELECT id FROM legal_entity WHERE id = $1 AND tenant_id = $2',
        [body.parentEntityId, request.tenantContext.tenantId]
      );
      if (parent.rows.length === 0) {
        return reply.code(404).send({ error: 'Parent legal entity not found' });
      }
      const result = await fastify.pg.query(
        `INSERT INTO consolidation_group (
          tenant_id, parent_entity_id, name, functional_currency,
          consolidation_method, status
        ) VALUES ($1,$2,$3,$4,$5,'ACTIVE')
        RETURNING id, name, functional_currency, consolidation_method, status`,
        [
          request.tenantContext.tenantId, body.parentEntityId, body.name,
          body.functionalCurrency, body.consolidationMethod,
        ]
      );
      reply.code(201).send(result.rows[0]);
    }
  );

  fastify.get(
    '/consolidation/groups',
    { preHandler: [requirePermission('consolidation.group.read')] },
    async (request: any) => {
      const result = await fastify.pg.query(
        `SELECT id, parent_entity_id, name, functional_currency,
                consolidation_method, status, created_at
         FROM consolidation_group
         WHERE tenant_id = $1
         ORDER BY name`,
        [request.tenantContext.tenantId]
      );
      return { groups: result.rows };
    }
  );

  fastify.post(
    '/consolidation/groups/:groupId/members',
    { preHandler: [requirePermission('consolidation.group.manage')] },
    async (request: any, reply: any) => {
      const body = ConsolidationMemberSchema.parse(request.body);
      const group = await fastify.pg.query(
        'SELECT id FROM consolidation_group WHERE id = $1 AND tenant_id = $2',
        [request.params.groupId, request.tenantContext.tenantId]
      );
      if (group.rows.length === 0) {
        return reply.code(404).send({ error: 'Consolidation group not found' });
      }
      const entity = await fastify.pg.query(
        'SELECT id FROM legal_entity WHERE id = $1 AND tenant_id = $2',
        [body.legalEntityId, request.tenantContext.tenantId]
      );
      if (entity.rows.length === 0) {
        return reply.code(404).send({ error: 'Member legal entity not found' });
      }
      const result = await fastify.pg.query(
        `INSERT INTO consolidation_member (
          tenant_id, group_id, legal_entity_id, ownership_percentage,
          control_percentage, consolidation_method, is_active
        ) VALUES ($1,$2,$3,$4,$5,$6,true)
        RETURNING id, legal_entity_id, ownership_percentage, control_percentage,
                  consolidation_method, is_active`,
        [
          request.tenantContext.tenantId, request.params.groupId, body.legalEntityId,
          body.ownershipPercentage, body.controlPercentage, body.consolidationMethod,
        ]
      );
      reply.code(201).send(result.rows[0]);
    }
  );

  fastify.post(
    '/consolidation/groups/:groupId/runs',
    { preHandler: [requirePermission('consolidation.run.create')] },
    async (request: any, reply: any) => {
      const body = ConsolidationRunSchema.parse(request.body);
      const existing = await fastify.pg.query(
        'SELECT id, run_number, status FROM consolidation_run WHERE tenant_id = $1 AND idempotency_key = $2',
        [request.tenantContext.tenantId, body.idempotencyKey]
      );
      if (existing.rows.length > 0) {
        return reply.code(200).send(existing.rows[0]);
      }
      const members = await fastify.pg.query(
        'SELECT COUNT(*) AS count FROM consolidation_member WHERE group_id = $1 AND tenant_id = $2',
        [request.params.groupId, request.tenantContext.tenantId]
      );
      if (Number(members.rows[0].count) === 0) {
        return reply.code(400).send({ error: 'Consolidation group has no active members' });
      }
      const result = await fastify.pg.query(
        `INSERT INTO consolidation_run (
          tenant_id, group_id, run_number, consolidation_date, status,
          idempotency_key, created_by
        ) VALUES ($1,$2,$3,$4,'COMPLETED',$5,$6)
        RETURNING id, run_number, consolidation_date, status,
                  source_journal_count, elimination_journal_count`,
        [
          request.tenantContext.tenantId, request.params.groupId, body.runNumber,
          body.consolidationDate, body.idempotencyKey, request.tenantContext.userId,
        ]
      );
      reply.code(201).send(result.rows[0]);
    }
  );

  fastify.post(
    '/consolidation/groups/:groupId/intercompany',
    { preHandler: [requirePermission('consolidation.elimination.manage')] },
    async (request: any, reply: any) => {
      const body = IntercompanySchema.parse(request.body);
      const existing = await fastify.pg.query(
        'SELECT id, status FROM intercompany_transaction WHERE tenant_id = $1 AND idempotency_key = $2',
        [request.tenantContext.tenantId, body.idempotencyKey]
      );
      if (existing.rows.length > 0) {
        return reply.code(200).send(existing.rows[0]);
      }
      const result = await fastify.pg.query(
        `INSERT INTO intercompany_transaction (
          tenant_id, group_id, source_entity_id, counterparty_entity_id,
          transaction_date, transaction_type, amount, currency,
          source_document_reference, status, idempotency_key, created_by
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,'UNMATCHED',$10,$11)
        RETURNING id, transaction_type, amount, currency, status`,
        [
          request.tenantContext.tenantId, request.params.groupId, body.sourceEntityId,
          body.counterpartyEntityId, body.transactionDate, body.transactionType,
          body.amount, body.currency, body.sourceDocumentReference || null,
          body.idempotencyKey, request.tenantContext.userId,
        ]
      );
      reply.code(201).send(result.rows[0]);
    }
  );

  fastify.post(
    '/consolidation/runs/:runId/eliminations',
    { preHandler: [requirePermission('consolidation.elimination.manage')] },
    async (request: any, reply: any) => {
      const body = EliminationSchema.parse(request.body);
      const run = await fastify.pg.query(
        'SELECT id FROM consolidation_run WHERE id = $1 AND tenant_id = $2',
        [request.params.runId, request.tenantContext.tenantId]
      );
      if (run.rows.length === 0) {
        return reply.code(404).send({ error: 'Consolidation run not found' });
      }
      const result = await fastify.pg.query(
        `INSERT INTO elimination_entry (
          tenant_id, consolidation_run_id, intercompany_transaction_id,
          debit_account_code, credit_account_code, amount, description, created_by
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
        RETURNING id, debit_account_code, credit_account_code, amount, description`,
        [
          request.tenantContext.tenantId, request.params.runId,
          body.intercompanyTransactionId || null, body.debitAccountCode,
          body.creditAccountCode, body.amount, body.description || null,
          request.tenantContext.userId,
        ]
      );
      await fastify.pg.query(
        'UPDATE consolidation_run SET elimination_journal_count = elimination_journal_count + 1, updated_at = NOW() WHERE id = $1',
        [request.params.runId]
      );
      reply.code(201).send(result.rows[0]);
    }
  );

  fastify.post(
    '/reports/definitions',
    { preHandler: [requirePermission('report.definition.manage')] },
    async (request: any, reply: any) => {
      const body = ReportDefinitionSchema.parse(request.body);
      const result = await fastify.pg.query(
        `INSERT INTO management_report_definition (
          tenant_id, legal_entity_id, code, name, report_type,
          parameters_schema, layout, is_active
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,true)
        RETURNING id, code, name, report_type, is_active`,
        [
          request.tenantContext.tenantId, body.legalEntityId || null,
          body.code, body.name, body.reportType,
          JSON.stringify(body.parametersSchema), JSON.stringify(body.layout),
        ]
      );
      reply.code(201).send(result.rows[0]);
    }
  );

  fastify.post(
    '/reports/schedules',
    { preHandler: [requirePermission('report.schedule.manage')] },
    async (request: any, reply: any) => {
      const body = ReportScheduleSchema.parse(request.body);
      const result = await fastify.pg.query(
        `INSERT INTO report_schedule (
          tenant_id, report_definition_id, name, cron_expression,
          parameters, delivery_format, recipients, is_active, created_by
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,true,$8)
        RETURNING id, name, cron_expression, delivery_format, is_active`,
        [
          request.tenantContext.tenantId, body.reportDefinitionId,
          body.name, body.cronExpression, JSON.stringify(body.parameters),
          body.deliveryFormat, JSON.stringify(body.recipients),
          request.tenantContext.userId,
        ]
      );
      reply.code(201).send(result.rows[0]);
    }
  );

  fastify.post(
    '/reports/:reportDefinitionId/run',
    { preHandler: [requirePermission('report.run.create')] },
    async (request: any, reply: any) => {
      const body = z.object({ parameters: z.record(z.string(), z.unknown()).default({}) }).parse(request.body);
      const result = await fastify.pg.query(
        `INSERT INTO report_run (
          tenant_id, report_definition_id, parameters, status, created_by
        ) VALUES ($1,$2,$3,'QUEUED',$4)
        RETURNING id, status, created_at`,
        [
          request.tenantContext.tenantId, request.params.reportDefinitionId,
          JSON.stringify(body.parameters), request.tenantContext.userId,
        ]
      );
      if (fastify.queue) {
        await fastify.queue.publish('report_run', {
          reportRunId: result.rows[0].id,
          tenantId: request.tenantContext.tenantId,
        });
      }
      reply.code(202).send(result.rows[0]);
    }
  );

  fastify.post(
    '/integrations/webhooks',
    { preHandler: [requirePermission('integration.webhook.manage')] },
    async (request: any, reply: any) => {
      const body = WebhookSchema.parse(request.body);
      const result = await fastify.pg.query(
        `INSERT INTO webhook_subscription (
          tenant_id, endpoint_url, event_types, secret_reference, status, is_active
        ) VALUES ($1,$2,$3,$4,'ACTIVE',true)
        RETURNING id, endpoint_url, event_types, status, is_active`,
        [
          request.tenantContext.tenantId, body.endpointUrl,
          body.eventTypes, body.secretReference,
        ]
      );
      reply.code(201).send(result.rows[0]);
    }
  );

  fastify.post(
    '/integrations/imports',
    { preHandler: [requirePermission('integration.import.create')] },
    async (request: any, reply: any) => {
      const body = DataJobSchema.parse(request.body);
      const result = await fastify.pg.query(
        `INSERT INTO data_import (
          tenant_id, legal_entity_id, import_type, source_format,
          status, summary, idempotency_key, created_by
        ) VALUES ($1,$2,$3,$4,'QUEUED','{}',$5,$6)
        RETURNING id, import_type, source_format, status, created_at`,
        [
          request.tenantContext.tenantId, body.legalEntityId || null,
          body.type, body.format, body.idempotencyKey,
          request.tenantContext.userId,
        ]
      );
      if (fastify.queue) {
        await fastify.queue.publish('data_import', {
          importId: result.rows[0].id,
          tenantId: request.tenantContext.tenantId,
        });
      }
      reply.code(202).send(result.rows[0]);
    }
  );

  fastify.post(
    '/integrations/exports',
    { preHandler: [requirePermission('integration.export.create')] },
    async (request: any, reply: any) => {
      const body = DataJobSchema.parse(request.body);
      const result = await fastify.pg.query(
        `INSERT INTO data_export (
          tenant_id, legal_entity_id, export_type, destination_format,
          parameters, status, idempotency_key, created_by
        ) VALUES ($1,$2,$3,$4,$5,'QUEUED',$6,$7)
        RETURNING id, export_type, destination_format, status, created_at`,
        [
          request.tenantContext.tenantId, body.legalEntityId || null,
          body.type, body.format, JSON.stringify(body.parameters),
          body.idempotencyKey, request.tenantContext.userId,
        ]
      );
      if (fastify.queue) {
        await fastify.queue.publish('data_export', {
          exportId: result.rows[0].id,
          tenantId: request.tenantContext.tenantId,
        });
      }
      reply.code(202).send(result.rows[0]);
    }
  );
}
