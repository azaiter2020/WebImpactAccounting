import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { requireAnyPermission, requirePermission } from '../../middleware/auth.js';
import { reportRunProblem, statementTarget, type DefinitionSnapshot } from './management-report-run.js';
import { nextRunAt, normalRecipients, recipientProblem, scheduleProblem } from './report-schedules.js';
import { parseRequest, orEmptyBody, isoDate } from '../../utils/request-validation.js';
import { refusal, RefusalSchema } from '../../utils/refusal.js';
import { webhookRoutes } from './webhook-routes.js';
import { currenciesNotInUse } from '../masterdata/currencies-in-use.js';
import { withIdempotencyLock } from '../../services/idempotency.js';
import { requireEntityContext } from '../../middleware/tenant-context.js';
import { resolveStatementWindow } from '../accounting/report-windows.js';
import { KPI_CODES, KpiReportLayoutSchema, kpiReport, type KpiCode } from './kpis.js';
import { ConsolidationRunOut, DefinitionCreatedOut, DefinitionListOut, EliminationOut, ExportQueuedOut, GroupListOut, GroupOut, GroupRefused, ImportQueuedOut, IntercompanyOut, MemberListOut, MemberOut, ReportRefused, RunListOut, RunOut, RunQueuedOut, ScheduleListOut, ScheduleOut } from './group-report-schemas.js';
import { AMOUNT_LIMIT, SMALLEST_AMOUNT } from '../../utils/decimal.js';

const dateSchema = isoDate;

const ConsolidationGroupSchema = z.object({
  parentEntityId: z.string().uuid(),
  name: z.string().min(1).max(255),
  functionalCurrency: z.string().length(3).toUpperCase(),
  consolidationMethod: z.enum(['FULL', 'PROPORTIONATE', 'EQUITY']).default('FULL'),
});

/** A field left out stays. Parent, currency and method are fixed once the group has runs. */
const ConsolidationGroupUpdateSchema = z.object({
  name: z.string().trim().min(1).max(255).optional(),
  parentEntityId: z.string().uuid().optional(),
  functionalCurrency: z.string().length(3).toUpperCase().optional(),
  consolidationMethod: z.enum(['FULL', 'PROPORTIONATE', 'EQUITY']).optional(),
  status: z.enum(['ACTIVE', 'INACTIVE']).optional(),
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
  amount: z.number().min(SMALLEST_AMOUNT).lt(AMOUNT_LIMIT),
  currency: z.string().length(3),
  sourceDocumentReference: z.string().max(255).optional(),
  idempotencyKey: z.string().min(1).max(255),
});

const EliminationSchema = z.object({
  intercompanyTransactionId: z.string().uuid().optional(),
  debitAccountCode: z.string().min(1).max(50),
  creditAccountCode: z.string().min(1).max(50),
  amount: z.number().min(SMALLEST_AMOUNT).lt(AMOUNT_LIMIT),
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
  cronExpression: z.string().trim().min(1).max(100),
  /** The IANA time zone the cron expression is read in. */
  timezone: z.string().min(1).max(64).default('UTC'),
  parameters: z.record(z.string(), z.unknown()).default({}),
  deliveryFormat: z.enum(['PDF', 'CSV', 'XLSX', 'JSON']).default('PDF'),
  recipients: z.array(z.string().trim().email()).max(50).default([]),
  /** Email the figures as a CSV file with each run (off: the email only says the run is ready). */
  attachCsv: z.boolean().default(false),
});

/** A field left out stays. */
const ReportScheduleUpdateSchema = z.object({
  name: z.string().trim().min(1).max(255).optional(),
  cronExpression: z.string().trim().min(1).max(100).optional(),
  timezone: z.string().min(1).max(64).optional(),
  parameters: z.record(z.string(), z.unknown()).optional(),
  /** Members of the company who may read reports; [] emails no one. */
  recipients: z.array(z.string().trim().email()).max(50).optional(),
  attachCsv: z.boolean().optional(),
  isActive: z.boolean().optional(),
}).strict();

const DataJobSchema = z.object({
  type: z.string().min(1).max(50),
  format: z.enum(['CSV', 'JSON', 'XLSX', 'XML']),
  legalEntityId: z.string().uuid().optional(),
  parameters: z.record(z.string(), z.unknown()).default({}),
  idempotencyKey: z.string().min(1).max(255),
});

const GroupParams = z.object({ groupId: z.string().uuid() });
const MemberParams = z.object({ groupId: z.string().uuid(), memberId: z.string().uuid() });

/** A field left out stays. The member's entity doesn't change: remove it and add the other. */
const ConsolidationMemberUpdateSchema = z.object({
  ownershipPercentage: z.number().min(0).max(100).optional(),
  controlPercentage: z.number().min(0).max(100).optional(),
  consolidationMethod: z.enum(['FULL', 'PROPORTIONATE', 'EQUITY']).optional(),
  isActive: z.boolean().optional(),
});
const RunParams = z.object({ runId: z.string().uuid() });

/** Who is asking: the tenant context the preHandler hook has set on every route here. */
const ctx = (request: FastifyRequest) => request.tenantContext as { tenantId: string; userId: string };

export async function consolidationReportingIntegrationsRoutes(fastify: FastifyInstance) {
  // Consolidation routes carry no :entityId, so requireEntityContext checks
  // nothing for them: each route checks that what it names (group, run, member
  // entities, intercompany transaction) is the tenant's. Foreign keys don't
  // apply RLS, so an unchecked id could point at another tenant's row.
  async function tenantGroup(request: FastifyRequest, reply: FastifyReply, { active = false } = {}): Promise<string | null> {
    const { groupId } = parseRequest(GroupParams, request.params, 'params');
    const group = await fastify.pg.query(
      'SELECT id, name, status FROM consolidation_group WHERE id = $1 AND tenant_id = $2', [groupId, ctx(request).tenantId]
    );
    if (group.rows.length === 0) {
      reply.code(404).send(refusal('consolidation_group_not_found', 'Consolidation group not found'));
      return null;
    }
    // An inactive group keeps its history but takes nothing new.
    if (active && group.rows[0].status !== 'ACTIVE') {
      reply.code(409).send(refusal('consolidation_group_inactive', `Consolidation group ${group.rows[0].name} is inactive: reactivate it first`, { group: group.rows[0].name }));
      return null;
    }
    return groupId;
  }

  const GROUP_SELECT = `
    SELECT g.id, g.parent_entity_id, g.name, trim(g.functional_currency) AS functional_currency,
           g.consolidation_method, g.status, g.created_at, g.updated_at,
           (SELECT count(*) FROM consolidation_run r WHERE r.group_id = g.id)::int AS runs
    FROM consolidation_group g`;

  /** The group name is unique within the tenant. */
  const duplicateName = (error: unknown) => {
    const e = error as { code?: string; constraint?: string } | null;
    return e?.code === '23505' && String(e?.constraint ?? '').includes('name');
  };

  fastify.addHook('preHandler', async (request: FastifyRequest, reply: FastifyReply) => {
    await fastify.authenticateToken(request, reply);
    await fastify.requireTenantContext(request, reply);
  });

  fastify.post(
    '/consolidation/groups',
    { schema: { body: ConsolidationGroupSchema, response: { 201: GroupOut, ...GroupRefused } }, preHandler: [requirePermission('consolidation.group.manage')] },
    async (request: FastifyRequest, reply: FastifyReply) => {
      const body = (request.body as z.output<typeof ConsolidationGroupSchema>);
      const parent = await fastify.pg.query(
        'SELECT id FROM legal_entity WHERE id = $1 AND tenant_id = $2',
        [body.parentEntityId, ctx(request).tenantId]
      );
      if (parent.rows.length === 0) {
        return reply.code(404).send(refusal('parent_entity_not_found', 'Parent legal entity not found'));
      }
      // Group figures are reported in one of the company's currencies.
      const notInUse = await currenciesNotInUse(fastify.pg, ctx(request).tenantId, [body.functionalCurrency]);
      if (notInUse.length > 0) {
        return reply.code(400).send(refusal('currency_not_used', `Not a currency this company uses: ${notInUse.join(', ')}`, { currencies: notInUse.join(', ') }));
      }
      try {
        const result = await fastify.pg.query(
          `INSERT INTO consolidation_group (
            tenant_id, parent_entity_id, name, functional_currency,
            consolidation_method, status
          ) VALUES ($1,$2,$3,$4,$5,'ACTIVE')
          RETURNING id, name, functional_currency, consolidation_method, status`,
          [
            ctx(request).tenantId, body.parentEntityId, body.name,
            body.functionalCurrency, body.consolidationMethod,
          ]
        );
        reply.code(201).send(result.rows[0]);
      } catch (error) {
        if (duplicateName(error)) return reply.code(409).send(refusal('consolidation_group_name_used', `A consolidation group is already named ${body.name}`, { name: body.name }));
        throw error;
      }
    }
  );

  fastify.get(
    '/consolidation/groups',
    { schema: { response: { 200: GroupListOut } }, preHandler: [requirePermission('consolidation.group.read')] },
    async (request: FastifyRequest) => {
      const result = await fastify.pg.query(`${GROUP_SELECT} WHERE g.tenant_id = $1 ORDER BY g.name`, [ctx(request).tenantId]);
      return { groups: result.rows };
    }
  );

  // Edits a group, or deactivates/reactivates it (status). Once the group has
  // consolidation runs, its parent, currency and method are what those runs
  // used, so they stay; the name and status can still change.
  fastify.patch(
    '/consolidation/groups/:groupId',
    { schema: { body: orEmptyBody(ConsolidationGroupUpdateSchema), response: { 200: GroupOut, ...GroupRefused } }, preHandler: [requirePermission('consolidation.group.manage')] },
    async (request: FastifyRequest, reply: FastifyReply) => {
      const body = (request.body as z.output<typeof ConsolidationGroupUpdateSchema>);
      const groupId = await tenantGroup(request, reply);
      if (!groupId) return reply;
      const tenantId = ctx(request).tenantId;
      const current = (await fastify.pg.query(`${GROUP_SELECT} WHERE g.id = $1`, [groupId])).rows[0];

      const changes: Array<[string, unknown]> = [];
      const changed = (value: unknown, now: unknown) => value !== undefined && value !== now;
      if (changed(body.name, current.name)) changes.push(['name', body.name]);
      const fixed: string[] = [];
      if (changed(body.parentEntityId, current.parent_entity_id)) {
        const parent = await fastify.pg.query('SELECT id FROM legal_entity WHERE id = $1 AND tenant_id = $2', [body.parentEntityId, tenantId]);
        if (parent.rows.length === 0) return reply.code(404).send(refusal('parent_entity_not_found', 'Parent legal entity not found'));
        fixed.push('parent entity');
        changes.push(['parent_entity_id', body.parentEntityId]);
      }
      if (changed(body.functionalCurrency, current.functional_currency)) {
        fixed.push('currency');
        changes.push(['functional_currency', body.functionalCurrency]);
      }
      if (changed(body.consolidationMethod, current.consolidation_method)) {
        fixed.push('method');
        changes.push(['consolidation_method', body.consolidationMethod]);
      }
      if (fixed.length > 0 && current.runs > 0) {
        const list = fixed.length > 1 ? `${fixed.slice(0, -1).join(', ')} and ${fixed[fixed.length - 1]}` : fixed[0];
        return reply.code(409).send(refusal('consolidation_group_runs_fixed', `${current.name} has consolidation runs: its ${list} ${fixed.length > 1 ? 'stay' : 'stays'} as those runs used`, { group: current.name }));
      }
      if (changed(body.status, current.status)) changes.push(['status', body.status]);

      // An active group reports in one of the company's currencies (a reactivated one too).
      const currency = body.functionalCurrency ?? current.functional_currency;
      const becomesActive = (body.status ?? current.status) === 'ACTIVE';
      if (becomesActive && (changed(body.functionalCurrency, current.functional_currency) || changed(body.status, current.status))) {
        const notInUse = await currenciesNotInUse(fastify.pg, tenantId, [currency]);
        if (notInUse.length > 0) return reply.code(400).send(refusal('currency_not_used', `Not a currency this company uses: ${notInUse.join(', ')}`, { currencies: notInUse.join(', ') }));
      }

      if (changes.length > 0) {
        try {
          await fastify.pg.query(
            `UPDATE consolidation_group SET ${changes.map(([column], i) => `${column} = $${i + 2}`).join(', ')}, updated_at = NOW() WHERE id = $1`,
            [groupId, ...changes.map(([, value]) => value)]
          );
        } catch (error) {
          if (duplicateName(error)) return reply.code(409).send(refusal('consolidation_group_name_used', `A consolidation group is already named ${body.name}`, { name: body.name! }));
          throw error;
        }
      }
      return (await fastify.pg.query(`${GROUP_SELECT} WHERE g.id = $1`, [groupId])).rows[0];
    }
  );

  fastify.post(
    '/consolidation/groups/:groupId/members',
    { schema: { body: ConsolidationMemberSchema, response: { 201: MemberOut, ...GroupRefused } }, preHandler: [requirePermission('consolidation.group.manage')] },
    async (request: FastifyRequest, reply: FastifyReply) => {
      const body = (request.body as z.output<typeof ConsolidationMemberSchema>);
      if (!(await tenantGroup(request, reply, { active: true }))) return reply;
      const entity = await fastify.pg.query(
        'SELECT id FROM legal_entity WHERE id = $1 AND tenant_id = $2',
        [body.legalEntityId, ctx(request).tenantId]
      );
      if (entity.rows.length === 0) {
        return reply.code(404).send(refusal('member_entity_not_found', 'Member legal entity not found'));
      }
      try {
        const result = await fastify.pg.query(
          `INSERT INTO consolidation_member (
            tenant_id, group_id, legal_entity_id, ownership_percentage,
            control_percentage, consolidation_method, is_active
          ) VALUES ($1,$2,$3,$4,$5,$6,true)
          RETURNING id, legal_entity_id, ownership_percentage, control_percentage,
                    consolidation_method, is_active`,
          [
            ctx(request).tenantId, (request.params as { groupId: string }).groupId, body.legalEntityId,
            body.ownershipPercentage, body.controlPercentage, body.consolidationMethod,
          ]
        );
        reply.code(201).send(result.rows[0]);
      } catch (error) {
        if ((error as { code?: string } | null)?.code === '23505') return reply.code(409).send(refusal('consolidation_member_exists', 'That entity is already a member of this group'));
        throw error;
      }
    }
  );

  // A member's ownership, control and method, and whether it is in the group's
  // consolidations (is_active). The group's runs record only counts, so the
  // audit log is where earlier ownership is kept.
  const MEMBER_SELECT = `
    SELECT m.id, m.legal_entity_id, e.name AS entity_name, m.ownership_percentage::text AS ownership_percentage,
           m.control_percentage::text AS control_percentage, m.consolidation_method, m.is_active, m.created_at,
           (g.parent_entity_id = m.legal_entity_id) AS is_parent
    FROM consolidation_member m
    JOIN legal_entity e ON e.id = m.legal_entity_id
    JOIN consolidation_group g ON g.id = m.group_id`;

  /** The tenant's member of the tenant's group, or a 404 reply (null). */
  async function tenantMember(request: FastifyRequest, reply: FastifyReply) {
    const { groupId, memberId } = parseRequest(MemberParams, request.params, 'params');
    if (!(await tenantGroup(request, reply))) return null;
    const member = (await fastify.pg.query(`${MEMBER_SELECT} WHERE m.id = $1 AND m.group_id = $2`, [memberId, groupId])).rows[0];
    if (!member) {
      reply.code(404).send(refusal('consolidation_member_not_found', 'Consolidation group member not found'));
      return null;
    }
    return member;
  }

  fastify.get(
    '/consolidation/groups/:groupId/members',
    { schema: { response: { 200: MemberListOut, ...GroupRefused } }, preHandler: [requirePermission('consolidation.group.read')] },
    async (request: FastifyRequest, reply: FastifyReply) => {
      const groupId = await tenantGroup(request, reply);
      if (!groupId) return reply;
      const result = await fastify.pg.query(`${MEMBER_SELECT} WHERE m.group_id = $1 ORDER BY e.name`, [groupId]);
      return { members: result.rows };
    }
  );

  fastify.patch(
    '/consolidation/groups/:groupId/members/:memberId',
    { schema: { body: orEmptyBody(ConsolidationMemberUpdateSchema), response: { 200: MemberOut, ...GroupRefused } }, preHandler: [requirePermission('consolidation.group.manage')] },
    async (request: FastifyRequest, reply: FastifyReply) => {
      const body = (request.body as z.output<typeof ConsolidationMemberUpdateSchema>);
      const member = await tenantMember(request, reply);
      if (!member) return reply;
      const changes: Array<[string, unknown]> = [];
      if (body.ownershipPercentage !== undefined) changes.push(['ownership_percentage', body.ownershipPercentage]);
      if (body.controlPercentage !== undefined) changes.push(['control_percentage', body.controlPercentage]);
      if (body.consolidationMethod !== undefined) changes.push(['consolidation_method', body.consolidationMethod]);
      if (body.isActive !== undefined) changes.push(['is_active', body.isActive]);
      if (changes.length > 0) {
        await fastify.pg.query(
          `UPDATE consolidation_member SET ${changes.map(([column], i) => `${column} = $${i + 2}`).join(', ')} WHERE id = $1`,
          [member.id, ...changes.map(([, value]) => value)]
        );
      }
      return (await fastify.pg.query(`${MEMBER_SELECT} WHERE m.id = $1`, [member.id])).rows[0];
    }
  );

  // Removing a member is for a mistake: once the group has runs, or the member
  // has intercompany entries or account mappings in it, the membership is part
  // of the record, so it is deactivated instead.
  fastify.delete(
    '/consolidation/groups/:groupId/members/:memberId',
    { preHandler: [requirePermission('consolidation.group.manage')] },
    async (request: FastifyRequest, reply: FastifyReply) => {
      const member = await tenantMember(request, reply);
      if (!member) return reply;
      const used = (await fastify.pg.query(
        `SELECT
           (SELECT count(*) FROM consolidation_run r WHERE r.group_id = $1)::int AS runs,
           (SELECT count(*) FROM intercompany_transaction t
             WHERE t.group_id = $1 AND $2 IN (t.source_entity_id, t.counterparty_entity_id))::int AS intercompany,
           (SELECT count(*) FROM consolidation_account_mapping a WHERE a.group_id = $1 AND a.member_entity_id = $2)::int AS mappings`,
        [(request.params as { groupId: string }).groupId, member.legal_entity_id]
      )).rows[0];
      const reasons = [
        used.runs > 0 ? 'the group has consolidation runs' : null,
        used.intercompany > 0 ? `it has intercompany entries in the group` : null,
        used.mappings > 0 ? 'it has account mappings in the group' : null,
      ].filter(Boolean);
      if (reasons.length > 0) {
        return reply.code(409).send(refusal('consolidation_member_used', `${member.entity_name} stays a member because ${reasons.join(' and ')}: deactivate it instead`, { entity: member.entity_name }));
      }
      await fastify.pg.query('DELETE FROM consolidation_member WHERE id = $1', [member.id]);
      reply.code(204).send();
    }
  );

  fastify.post(
    '/consolidation/groups/:groupId/runs',
    { schema: { body: ConsolidationRunSchema, response: { 200: ConsolidationRunOut, 201: ConsolidationRunOut, ...GroupRefused } }, preHandler: [requirePermission('consolidation.run.create')] },
    async (request: FastifyRequest, reply: FastifyReply) => {
      const body = (request.body as z.output<typeof ConsolidationRunSchema>);
      if (!(await tenantGroup(request, reply, { active: true }))) return reply;
      // The same request arriving twice at once: the second waits, then finds the first's record.
      return withIdempotencyLock(fastify.pg, 'consolidation_run', ctx(request).tenantId, body.idempotencyKey, async () => {
        const existing = await fastify.pg.query(
          'SELECT id, run_number, status FROM consolidation_run WHERE tenant_id = $1 AND idempotency_key = $2',
          [ctx(request).tenantId, body.idempotencyKey]
        );
        if (existing.rows.length > 0) {
          return reply.code(200).send(existing.rows[0]);
        }
        const members = await fastify.pg.query(
          'SELECT COUNT(*) AS count FROM consolidation_member WHERE group_id = $1 AND tenant_id = $2 AND is_active',
          [(request.params as { groupId: string }).groupId, ctx(request).tenantId]
        );
        if (Number(members.rows[0].count) === 0) {
          return reply.code(400).send(refusal('consolidation_no_members', 'Consolidation group has no active members'));
        }
        // A run is where eliminations are recorded. It computes no consolidated figures yet (register G-28):
        // that waits on how members are translated, mapped across charts and owned. So it stays DRAFT, not COMPLETED.
        const result = await fastify.pg.query(
          `INSERT INTO consolidation_run (
            tenant_id, group_id, run_number, consolidation_date, status,
            idempotency_key, created_by
          ) VALUES ($1,$2,$3,$4,'DRAFT',$5,$6)
          RETURNING id, run_number, consolidation_date, status,
                    source_journal_count, elimination_journal_count`,
          [
            ctx(request).tenantId, (request.params as { groupId: string }).groupId, body.runNumber,
            body.consolidationDate, body.idempotencyKey, ctx(request).userId,
          ]
        );
        reply.code(201).send(result.rows[0]);
      });
    }
  );

  fastify.post(
    '/consolidation/groups/:groupId/intercompany',
    { schema: { body: IntercompanySchema, response: { 200: IntercompanyOut, 201: IntercompanyOut, ...GroupRefused } }, preHandler: [requirePermission('consolidation.elimination.manage')] },
    async (request: FastifyRequest, reply: FastifyReply) => {
      const body = (request.body as z.output<typeof IntercompanySchema>);
      const groupId = await tenantGroup(request, reply, { active: true });
      if (!groupId) return reply;
      // The same request arriving twice at once: the second waits, then finds the first's record.
      return withIdempotencyLock(fastify.pg, 'intercompany_transaction', ctx(request).tenantId, body.idempotencyKey, async () => {
        const existing = await fastify.pg.query(
          'SELECT id, status FROM intercompany_transaction WHERE tenant_id = $1 AND idempotency_key = $2',
          [ctx(request).tenantId, body.idempotencyKey]
        );
        if (existing.rows.length > 0) {
          return reply.code(200).send(existing.rows[0]);
        }
        if (body.sourceEntityId === body.counterpartyEntityId) {
          return reply.code(400).send(refusal('intercompany_same_entity', 'The source and counterparty entities must differ'));
        }
        const members = await fastify.pg.query(
          `SELECT legal_entity_id FROM consolidation_member
           WHERE group_id = $1 AND tenant_id = $2 AND is_active AND legal_entity_id = ANY($3::uuid[])`,
          [groupId, ctx(request).tenantId, [body.sourceEntityId, body.counterpartyEntityId]]
        );
        const found = new Set(members.rows.map((row: { legal_entity_id: string }) => row.legal_entity_id));
        const missing = [body.sourceEntityId, body.counterpartyEntityId].filter((id) => !found.has(id));
        if (missing.length > 0) {
          return reply.code(400).send(refusal('intercompany_not_member', `Not an active member of this consolidation group: ${missing.join(', ')}`));
        }
        const result = await fastify.pg.query(
          `INSERT INTO intercompany_transaction (
            tenant_id, group_id, source_entity_id, counterparty_entity_id,
            transaction_date, transaction_type, amount, currency,
            source_document_reference, status, idempotency_key, created_by
          ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,'UNMATCHED',$10,$11)
          RETURNING id, transaction_type, amount, currency, status`,
          [
            ctx(request).tenantId, (request.params as { groupId: string }).groupId, body.sourceEntityId,
            body.counterpartyEntityId, body.transactionDate, body.transactionType,
            body.amount, body.currency, body.sourceDocumentReference || null,
            body.idempotencyKey, ctx(request).userId,
          ]
        );
        reply.code(201).send(result.rows[0]);
      });
    }
  );

  fastify.post(
    '/consolidation/runs/:runId/eliminations',
    { schema: { body: EliminationSchema, response: { 201: EliminationOut, ...GroupRefused } }, preHandler: [requirePermission('consolidation.elimination.manage')] },
    async (request: FastifyRequest, reply: FastifyReply) => {
      const body = (request.body as z.output<typeof EliminationSchema>);
      const { runId } = parseRequest(RunParams, request.params, 'params');
      const run = await fastify.pg.query(
        'SELECT id, group_id FROM consolidation_run WHERE id = $1 AND tenant_id = $2',
        [runId, ctx(request).tenantId]
      );
      if (run.rows.length === 0) {
        return reply.code(404).send(refusal('consolidation_run_not_found', 'Consolidation run not found'));
      }
      if (body.intercompanyTransactionId) {
        const transaction = await fastify.pg.query(
          'SELECT 1 FROM intercompany_transaction WHERE id = $1 AND tenant_id = $2 AND group_id = $3',
          [body.intercompanyTransactionId, ctx(request).tenantId, run.rows[0].group_id]
        );
        if (transaction.rows.length === 0) {
          return reply.code(400).send(refusal('intercompany_not_in_group', "Intercompany transaction not found in this run's consolidation group"));
        }
      }
      const result = await fastify.pg.query(
        `INSERT INTO elimination_entry (
          tenant_id, consolidation_run_id, intercompany_transaction_id,
          debit_account_code, credit_account_code, amount, description, created_by
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
        RETURNING id, debit_account_code, credit_account_code, amount, description`,
        [
          ctx(request).tenantId, runId,
          body.intercompanyTransactionId || null, body.debitAccountCode,
          body.creditAccountCode, body.amount, body.description || null,
          ctx(request).userId,
        ]
      );
      await fastify.pg.query(
        'UPDATE consolidation_run SET elimination_journal_count = elimination_journal_count + 1, updated_at = NOW() WHERE id = $1',
        [runId]
      );
      reply.code(201).send(result.rows[0]);
    }
  );

  fastify.post(
    '/reports/definitions',
    { schema: { body: ReportDefinitionSchema, response: { 201: DefinitionCreatedOut, 400: RefusalSchema } }, preHandler: [requirePermission('report.definition.manage')] },
    async (request: FastifyRequest, reply: FastifyReply) => {
      const body = (request.body as z.output<typeof ReportDefinitionSchema>);
      // A STATEMENT report runs a financial statement: its layout names which.
      if (body.reportType === 'STATEMENT' && !statementTarget(body.layout)) {
        reply.code(400).send({
          code: 'report_statement_layout',
          error: 'A STATEMENT report\'s layout names the statement it runs: {"statement": "balance-sheet" | "profit-and-loss" | "cash-flow" | "changes-in-equity"} or {"statementLayoutCode": "<code>"}',
        });
        return;
      }
      // A KPI report's layout may name the ratios it shows (all of them when it names none).
      if (body.reportType === 'KPI' && !KpiReportLayoutSchema.safeParse(body.layout ?? {}).success) {
        reply.code(400).send(refusal('report_kpi_layout',
          `A KPI report's layout names the ratios it shows: {"kpis": [...]} with any of ${KPI_CODES.join(', ')}, or {} for all`, { kpis: KPI_CODES.join(', ') }));
        return;
      }
      if (body.legalEntityId) {
        const entity = await fastify.pg.query('SELECT 1 FROM legal_entity WHERE id = $1 AND tenant_id = $2', [body.legalEntityId, ctx(request).tenantId]);
        if (entity.rows.length === 0) {
          reply.code(400).send(refusal('entity_not_found', 'Legal entity not found'));
          return;
        }
      }
      const result = await fastify.pg.query(
        `INSERT INTO management_report_definition (
          tenant_id, legal_entity_id, code, name, report_type,
          parameters_schema, layout, is_active
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,true)
        RETURNING id, code, name, report_type, is_active`,
        [
          ctx(request).tenantId, body.legalEntityId || null,
          body.code, body.name, body.reportType,
          JSON.stringify(body.parametersSchema), JSON.stringify(body.layout),
        ]
      );
      reply.code(201).send(result.rows[0]);
    }
  );

  // The tenant's report definitions, for whoever sets up reports or schedules them.
  fastify.get(
    '/reports/definitions',
    { schema: { response: { 200: DefinitionListOut } }, preHandler: [requireAnyPermission('report.definition.manage', 'report.schedule.manage')] },
    async (request: FastifyRequest, reply: FastifyReply) => {
      const result = await fastify.pg.query(
        `SELECT id, code, name, report_type, legal_entity_id, layout, is_active
         FROM management_report_definition WHERE tenant_id = $1 ORDER BY name, code`,
        [ctx(request).tenantId]
      );
      reply.send({
        definitions: result.rows.map((d: {
          id: string; code: string; name: string; report_type: string; legal_entity_id: string | null; layout: Record<string, unknown>; is_active: boolean;
        }) => ({
          id: d.id, code: d.code, name: d.name, reportType: d.report_type, legalEntityId: d.legal_entity_id, layout: d.layout, isActive: d.is_active,
        })),
      });
    }
  );

  // ==================== REPORT SCHEDULES ====================
  // The worker runs them (report-schedules.ts), as the person who set them up.

  /** The definition as a run would record it, or null when it is not this tenant's active definition. */
  async function activeDefinition(id: string, tenantId: string): Promise<DefinitionSnapshot | null> {
    const found = await fastify.pg.query(
      `SELECT id, code, name, report_type, legal_entity_id, parameters_schema, layout, updated_at, is_active
       FROM management_report_definition WHERE id = $1 AND tenant_id = $2`,
      [id, tenantId]
    );
    const d = found.rows[0];
    if (!d || !d.is_active) return null;
    return {
      id: d.id, code: d.code, name: d.name, reportType: d.report_type, legalEntityId: d.legal_entity_id,
      parametersSchema: d.parameters_schema, layout: d.layout, updatedAt: new Date(d.updated_at).toISOString(),
    };
  }

  /** Why the schedule can't run (its timing, or its parameters for the definition), or null. */
  async function scheduleSetupProblem(tenantId: string, snapshot: DefinitionSnapshot, cron: string, timezone: string, parameters: Record<string, unknown>) {
    return scheduleProblem(cron, timezone) ?? await reportRunProblem(snapshot, parameters, async (id) =>
      (await fastify.pg.query('SELECT 1 FROM legal_entity WHERE id = $1 AND tenant_id = $2', [id, tenantId])).rows.length > 0);
  }

  const SCHEDULE_COLUMNS = `id, report_definition_id, name, cron_expression, timezone, parameters, delivery_format, recipients, attach_csv,
    is_active, last_run_at, next_run_at, last_error, last_error_code, last_error_details, created_by, created_at, updated_at`;
  type ScheduleRow = {
    id: string; report_definition_id: string; name: string; cron_expression: string; timezone: string;
    parameters: Record<string, unknown>; delivery_format: string; recipients: string[]; attach_csv: boolean; is_active: boolean;
    last_run_at: Date | null; next_run_at: Date | null; last_error: string | null; created_by: string; created_at: Date;
    last_error_code: string | null; last_error_details: Record<string, unknown> | null;
  };
  const scheduleBody = (s: ScheduleRow) => ({
    id: s.id, reportDefinitionId: s.report_definition_id, name: s.name, cronExpression: s.cron_expression, timezone: s.timezone,
    parameters: s.parameters, deliveryFormat: s.delivery_format, recipients: s.recipients, attachCsv: s.attach_csv, isActive: s.is_active,
    lastRunAt: s.last_run_at ? new Date(s.last_run_at).toISOString() : null,
    nextRunAt: s.next_run_at ? new Date(s.next_run_at).toISOString() : null,
    // Why it stopped itself: English words, and the code and facts to word it in the reader's language.
    lastError: s.last_error, lastErrorCode: s.last_error_code, lastErrorDetails: s.last_error_details, createdBy: s.created_by, createdAt: new Date(s.created_at).toISOString(),
  });

  fastify.post(
    '/reports/schedules',
    { schema: { body: ReportScheduleSchema, response: { 201: ScheduleOut, ...ReportRefused } }, preHandler: [requirePermission('report.schedule.manage')] },
    async (request: FastifyRequest, reply: FastifyReply) => {
      const body = (request.body as z.output<typeof ReportScheduleSchema>);
      const tenantId = ctx(request).tenantId;
      const snapshot = await activeDefinition(body.reportDefinitionId, tenantId);
      if (!snapshot) {
        reply.code(404).send(refusal('report_definition_not_found', 'Report definition not found'));
        return;
      }
      const problem = await scheduleSetupProblem(tenantId, snapshot, body.cronExpression, body.timezone, body.parameters)
        ?? await recipientProblem(fastify, tenantId, body.recipients);
      if (problem) {
        reply.code(400).send(problem);
        return;
      }
      const result = await fastify.pg.query(
        `INSERT INTO report_schedule (
          tenant_id, report_definition_id, name, cron_expression, timezone,
          parameters, delivery_format, recipients, is_active, next_run_at, created_by, attach_csv
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,true,$9,$10,$11)
        RETURNING ${SCHEDULE_COLUMNS}`,
        [
          tenantId, body.reportDefinitionId,
          body.name, body.cronExpression, body.timezone, JSON.stringify(body.parameters),
          body.deliveryFormat, JSON.stringify(normalRecipients(body.recipients)),
          nextRunAt(body.cronExpression, body.timezone, new Date()),
          ctx(request).userId,
          body.attachCsv,
        ]
      );
      reply.code(201).send(scheduleBody(result.rows[0]));
    }
  );

  fastify.get(
    '/reports/schedules',
    { schema: { response: { 200: ScheduleListOut } }, preHandler: [requirePermission('report.schedule.manage')] },
    async (request: FastifyRequest, reply: FastifyReply) => {
      const result = await fastify.pg.query(
        `SELECT ${SCHEDULE_COLUMNS} FROM report_schedule WHERE tenant_id = $1 ORDER BY name, id`,
        [ctx(request).tenantId]
      );
      reply.send({ schedules: result.rows.map(scheduleBody) });
    }
  );

  // Changes a schedule, or switches it off and on. Switching on (or a new time)
  // sets its next run from now; switching on again also makes the caller the
  // person it runs as, since they are the one vouching for it now.
  fastify.patch(
    '/reports/schedules/:scheduleId',
    { schema: { body: orEmptyBody(ReportScheduleUpdateSchema), response: { 200: ScheduleOut, ...ReportRefused } }, preHandler: [requirePermission('report.schedule.manage')] },
    async (request: FastifyRequest, reply: FastifyReply) => {
      const { scheduleId } = parseRequest(z.object({ scheduleId: z.string().uuid() }), request.params, 'params');
      const change = (request.body as z.output<typeof ReportScheduleUpdateSchema>);
      const tenantId = ctx(request).tenantId;
      const current = (await fastify.pg.query(`SELECT ${SCHEDULE_COLUMNS} FROM report_schedule WHERE id = $1 AND tenant_id = $2`, [scheduleId, tenantId])).rows[0];
      if (!current) {
        reply.code(404).send(refusal('report_schedule_not_found', 'Report schedule not found'));
        return;
      }
      const cron = change.cronExpression ?? current.cron_expression;
      const timezone = change.timezone ?? current.timezone;
      const parameters = change.parameters ?? current.parameters;
      const active = change.isActive ?? current.is_active;
      if (change.recipients) {
        const problem = await recipientProblem(fastify, tenantId, change.recipients);
        if (problem) {
          reply.code(400).send(problem);
          return;
        }
      }
      const recipients = change.recipients ? normalRecipients(change.recipients) : current.recipients;
      if (active) {
        const snapshot = await activeDefinition(current.report_definition_id, tenantId);
        if (!snapshot) {
          reply.code(409).send(refusal('report_definition_inactive', 'Its report definition is no longer active'));
          return;
        }
        const problem = await scheduleSetupProblem(tenantId, snapshot, cron, timezone, parameters);
        if (problem) {
          reply.code(400).send(problem);
          return;
        }
      }
      const retimed = active && (!current.is_active || change.cronExpression !== undefined || change.timezone !== undefined);
      const reactivated = active && !current.is_active;
      const result = await fastify.pg.query(
        `UPDATE report_schedule SET name = $3, cron_expression = $4, timezone = $5, parameters = $6, is_active = $7, recipients = $12,
           attach_csv = COALESCE($13, attach_csv),
           next_run_at = CASE WHEN NOT $7 THEN next_run_at WHEN $8 THEN $9::timestamptz ELSE next_run_at END,
           last_error = CASE WHEN $10 THEN NULL ELSE last_error END,
           last_error_code = CASE WHEN $10 THEN NULL ELSE last_error_code END,
           last_error_details = CASE WHEN $10 THEN NULL ELSE last_error_details END,
           created_by = CASE WHEN $10 THEN $11::uuid ELSE created_by END,
           updated_at = NOW()
         WHERE id = $1 AND tenant_id = $2
         RETURNING ${SCHEDULE_COLUMNS}`,
        [scheduleId, tenantId, change.name ?? current.name, cron, timezone, JSON.stringify(parameters), active,
          retimed, retimed ? nextRunAt(cron, timezone, new Date()) : null, reactivated, ctx(request).userId,
          JSON.stringify(recipients), change.attachCsv ?? null]
      );
      reply.send(scheduleBody(result.rows[0]));
    }
  );

  // Queues a run of a report definition. The run records the definition as
  // it is now; a STATEMENT report's parameters are checked here, so a run
  // that cannot work is refused rather than queued. The worker runs it
  // (management-report-run.ts) and saves what it produced.
  const runBody2 = z.object({ parameters: z.record(z.string(), z.unknown()).default({}) });
  fastify.post(
    '/reports/:reportDefinitionId/run',
    { schema: { body: orEmptyBody(runBody2), response: { 202: RunQueuedOut, ...ReportRefused } }, preHandler: [requirePermission('report.run.create')] },
    async (request: FastifyRequest, reply: FastifyReply) => {
      const { reportDefinitionId } = parseRequest(z.object({ reportDefinitionId: z.string().uuid() }), request.params, 'params');
      const body = (request.body as z.output<typeof runBody2>);
      const tenantId = ctx(request).tenantId;
      const definition = await fastify.pg.query(
        `SELECT id, code, name, report_type, legal_entity_id, parameters_schema, layout, updated_at, is_active
         FROM management_report_definition WHERE id = $1 AND tenant_id = $2`,
        [reportDefinitionId, tenantId]
      );
      if (definition.rows.length === 0 || !definition.rows[0].is_active) {
        reply.code(404).send(refusal('report_definition_not_found', 'Report definition not found'));
        return;
      }
      const d = definition.rows[0];
      const snapshot: DefinitionSnapshot = {
        id: d.id, code: d.code, name: d.name, reportType: d.report_type, legalEntityId: d.legal_entity_id,
        parametersSchema: d.parameters_schema, layout: d.layout, updatedAt: new Date(d.updated_at).toISOString(),
      };
      const problem = await reportRunProblem(snapshot, body.parameters, async (id) =>
        (await fastify.pg.query('SELECT 1 FROM legal_entity WHERE id = $1 AND tenant_id = $2', [id, tenantId])).rows.length > 0);
      if (problem) {
        reply.code(400).send(problem);
        return;
      }

      const result = await fastify.pg.query(
        `INSERT INTO report_run (
          tenant_id, report_definition_id, parameters, definition_snapshot, status, created_by
        ) VALUES ($1,$2,$3,$4,'QUEUED',$5)
        RETURNING id, status, created_at`,
        [tenantId, reportDefinitionId, JSON.stringify(body.parameters), JSON.stringify(snapshot), ctx(request).userId]
      );
      // send puts the job on the report_run queue (publish would only reach
      // queues subscribed to a 'report_run' event, and none is).
      if (fastify.queue) {
        await fastify.queue.send('report_run', { reportRunId: result.rows[0].id, tenantId });
      }
      reply.code(202).send(result.rows[0]);
    }
  );

  const RUN_COLUMNS = `r.id, r.report_definition_id, r.schedule_id, r.parameters, r.definition_snapshot, r.status,
    r.error_message, r.error_code, r.error_details, r.statement_run_id, r.started_at, r.completed_at, r.created_by, r.created_at,
    sr.legal_entity_id AS statement_entity_id, sr.output_hash, r.output_hash AS run_output_hash`;
  type RunRow = {
    id: string; report_definition_id: string; schedule_id: string | null; status: string; parameters: Record<string, unknown>;
    definition_snapshot: Record<string, unknown>; error_message: string | null;
    error_code: string | null; error_details: Record<string, unknown> | null; statement_run_id: string | null; statement_entity_id: string | null;
    output_hash: string | null; run_output_hash: string | null; started_at: string | null; completed_at: string | null; created_by: string; created_at: string;
  };
  const runBody = (r: RunRow) => ({
    id: r.id,
    reportDefinitionId: r.report_definition_id,
    scheduleId: r.schedule_id,
    // QUEUED, PROCESSING, COMPLETED or FAILED (see errorMessage).
    status: r.status,
    parameters: r.parameters,
    // The definition as it was when the run was asked for.
    definition: r.definition_snapshot,
    errorMessage: r.error_message,
    // A failure's code and facts (as a refusal carries them), for wording it in the reader's language.
    errorCode: r.error_code,
    errorDetails: r.error_details,
    // What a completed STATEMENT run produced: a saved statement run of that entity
    // (GET or reproduce it at /entities/:entityId/statement-runs/:id).
    statementRun: r.statement_run_id ? { id: r.statement_run_id, legalEntityId: r.statement_entity_id, outputHash: r.output_hash } : null,
    // What a completed KPI run produced is kept on the run itself; this is its SHA-256.
    outputHash: r.run_output_hash ?? null,
    startedAt: r.started_at,
    completedAt: r.completed_at,
    createdBy: r.created_by,
    createdAt: r.created_at,
  });

  // The tenant's report runs, newest first, without their output.
  const RunListQuery = z.object({
    reportDefinitionId: z.string().uuid().optional(),
    status: z.enum(['QUEUED', 'PROCESSING', 'COMPLETED', 'FAILED']).optional(),
    limit: z.coerce.number().int().min(1).max(200).default(50),
    offset: z.coerce.number().int().min(0).default(0),
  });
  fastify.get(
    '/reports/runs',
    { schema: { querystring: RunListQuery, response: { 200: RunListOut } }, preHandler: [requirePermission('accounting.report.view')] },
    async (request: FastifyRequest, reply: FastifyReply) => {
      const q = request.query as z.output<typeof RunListQuery>;
      const result = await fastify.pg.query(
        `SELECT ${RUN_COLUMNS} FROM report_run r LEFT JOIN statement_run sr ON sr.id = r.statement_run_id
         WHERE r.tenant_id = $1 AND ($2::uuid IS NULL OR r.report_definition_id = $2) AND ($3::text IS NULL OR r.status = $3)
         ORDER BY r.created_at DESC, r.id LIMIT $4 OFFSET $5`,
        [ctx(request).tenantId, q.reportDefinitionId ?? null, q.status ?? null, q.limit, q.offset]
      );
      reply.send({ runs: result.rows.map(runBody) });
    }
  );

  // A report run, with the report it produced once completed.
  fastify.get(
    '/reports/runs/:runId',
    { schema: { response: { 200: RunOut, ...ReportRefused } }, preHandler: [requirePermission('accounting.report.view')] },
    async (request: FastifyRequest, reply: FastifyReply) => {
      const { runId } = parseRequest(z.object({ runId: z.string().uuid() }), request.params, 'params');
      const result = await fastify.pg.query(
        `SELECT ${RUN_COLUMNS}, sr.output, r.output AS run_output FROM report_run r LEFT JOIN statement_run sr ON sr.id = r.statement_run_id
         WHERE r.id = $1 AND r.tenant_id = $2`,
        [runId, ctx(request).tenantId]
      );
      if (result.rows.length === 0) {
        reply.code(404).send(refusal('report_run_not_found', 'Report run not found'));
        return;
      }
      const row = result.rows[0];
      reply.send({ ...runBody(row), report: row.output ?? row.run_output ?? null });
    }
  );

  // Key ratios of a company for a window, worked out now (kpis.ts); a KPI report definition runs the same and keeps them.
  const KpiQuery = z.object({
    periodId: z.string().uuid().optional(),
    accountingDate: dateSchema.optional(),
    yearToDate: z.enum(['true', 'false']).optional().transform((v) => v === 'true'),
    fromDate: dateSchema.optional(),
    toDate: dateSchema.optional(),
    kpis: z.string().optional(),
  });
  // What the ratios answer (kpis.ts KpiReport). Loose: extra fields pass through.
  const KpiReportOut = z.object({
    legalEntityId: z.string(), fromDate: z.string(), toDate: z.string(), currency: z.string(),
    kpis: z.array(z.object({ code: z.string(), unit: z.string(), value: z.string().nullable(), numerator: z.string().nullable(), denominator: z.string().nullable() }).loose()),
    inputs: z.record(z.string(), z.unknown()), unclassified: z.array(z.string()),
  }).loose();
  fastify.get(
    '/entities/:entityId/reports/kpis',
    { schema: { querystring: KpiQuery, response: { 200: KpiReportOut } }, preHandler: [requireEntityContext, requirePermission('accounting.report.view')] },
    async (request: FastifyRequest, reply: FastifyReply) => {
      const { entityId } = parseRequest(z.object({ entityId: z.string().uuid() }), request.params, 'params');
      // Checked against KpiQuery on the way in; read as it came out.
      const q = request.query as z.output<typeof KpiQuery>;
      const codes = q.kpis ? q.kpis.split(',').map((c) => c.trim()).filter(Boolean) : [...KPI_CODES];
      const unknown = codes.filter((c) => !(KPI_CODES as readonly string[]).includes(c));
      if (unknown.length > 0) {
        reply.code(400).send(refusal('kpi_unknown', `No such ratio: ${unknown.join(', ')}`, { kpis: unknown.join(', ') }));
        return;
      }
      const window = await resolveStatementWindow(fastify, entityId, { ...q, yearToDate: q.yearToDate || undefined });
      if ('error' in window) {
        reply.code(400).send(window);
        return;
      }
      reply.send(await kpiReport((sql, p) => fastify.pg.query(sql, p), entityId, window.fromDate, window.toDate, codes as KpiCode[]));
    }
  );

  // Settings › Webhooks: subscriptions, signing secrets, tests and deliveries.
  await webhookRoutes(fastify);

  fastify.post(
    '/integrations/imports',
    { schema: { body: DataJobSchema, response: { 202: ImportQueuedOut } }, preHandler: [requirePermission('integration.import.create')] },
    async (request: FastifyRequest, reply: FastifyReply) => {
      const body = (request.body as z.output<typeof DataJobSchema>);
      const result = await fastify.pg.query(
        `INSERT INTO data_import (
          tenant_id, legal_entity_id, import_type, source_format,
          status, summary, idempotency_key, created_by
        ) VALUES ($1,$2,$3,$4,'QUEUED','{}',$5,$6)
        RETURNING id, import_type, source_format, status, created_at`,
        [
          ctx(request).tenantId, body.legalEntityId || null,
          body.type, body.format, body.idempotencyKey,
          ctx(request).userId,
        ]
      );
      if (fastify.queue) {
        await fastify.queue.send('data_import', {
          importId: result.rows[0].id,
          tenantId: ctx(request).tenantId,
        });
      }
      reply.code(202).send(result.rows[0]);
    }
  );

  fastify.post(
    '/integrations/exports',
    { schema: { body: DataJobSchema, response: { 202: ExportQueuedOut } }, preHandler: [requirePermission('integration.export.create')] },
    async (request: FastifyRequest, reply: FastifyReply) => {
      const body = (request.body as z.output<typeof DataJobSchema>);
      const result = await fastify.pg.query(
        `INSERT INTO data_export (
          tenant_id, legal_entity_id, export_type, destination_format,
          parameters, status, idempotency_key, created_by
        ) VALUES ($1,$2,$3,$4,$5,'QUEUED',$6,$7)
        RETURNING id, export_type, destination_format, status, created_at`,
        [
          ctx(request).tenantId, body.legalEntityId || null,
          body.type, body.format, JSON.stringify(body.parameters),
          body.idempotencyKey, ctx(request).userId,
        ]
      );
      if (fastify.queue) {
        await fastify.queue.send('data_export', {
          exportId: result.rows[0].id,
          tenantId: ctx(request).tenantId,
        });
      }
      reply.code(202).send(result.rows[0]);
    }
  );
}
