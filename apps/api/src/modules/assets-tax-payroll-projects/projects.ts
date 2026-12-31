import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { decimal } from '../../utils/decimal.js';
import { requirePermission } from '../../middleware/auth.js';
import { requireEntityContext } from '../../middleware/tenant-context.js';
import { parseRequest, isoDate } from '../../utils/request-validation.js';
import { refusal } from '../../utils/refusal.js';
import { ProjectCostListOut, ProjectCostSavedOut, ProjectCostsOut, ProjectOut, ProjectRefused, TaskListOut, TaskOut } from './project-schemas.js';
import { takeSeriesNumber } from '../ar-ap-cash/document-series.js';

/**
 * Projects: a budget in the company's currency and the costs tracked against
 * it. Costs are a management record; they do not post to the ledger (the
 * journal or invoice that carried the cost does). A closed project takes no
 * more costs until it is reopened.
 *
 * A project's work may be split into tasks, each with a code, a name and a
 * budget of its own; a cost may name the task it went to. A closed task takes
 * no more costs, and tasks are added only to an open project.
 */

const dateSchema = isoDate;
// Decimal strings kept exact, or JSON numbers as before (gap G-14).
const amount = decimal;

const ProjectSchema = z.object({
  /** Empty: the next code of the company's project series. */
  code: z.string().trim().max(50).default(''),
  name: z.string().trim().min(1).max(255),
  nameAr: z.string().trim().max(255).optional(),
  startDate: dateSchema.optional(),
  endDate: dateSchema.optional(),
  budgetAmount: amount('nonnegative').default('0'),
});

const ProjectChangeSchema = z.object({
  name: z.string().trim().min(1).max(255).optional(),
  nameAr: z.string().trim().max(255).nullable().optional(),
  startDate: dateSchema.nullable().optional(),
  endDate: dateSchema.nullable().optional(),
  budgetAmount: amount('nonnegative').optional(),
  status: z.enum(['ACTIVE', 'CLOSED']).optional(),
}).refine((b) => Object.keys(b).length > 0, 'Nothing to change');

const ProjectCostSchema = z.object({
  projectId: z.string().uuid(),
  taskId: z.string().uuid().optional(),
  costDate: dateSchema,
  costType: z.enum(['LABOR', 'MATERIAL', 'EXPENSE', 'OTHER']),
  amount: amount('positive'),
  documentReference: z.string().trim().max(255).optional(),
  /** Sent again with the same key, the cost already recorded is answered. */
  idempotencyKey: z.string().min(1).max(255).optional(),
});

const TaskSchema = z.object({
  /** Empty: the next T-01, T-02 … of the project. */
  code: z.string().trim().max(50).default(''),
  name: z.string().trim().min(1).max(255),
  budgetAmount: amount('nonnegative').default('0'),
});

const TaskChangeSchema = z.object({
  name: z.string().trim().min(1).max(255).optional(),
  budgetAmount: amount('nonnegative').optional(),
  status: z.enum(['ACTIVE', 'CLOSED']).optional(),
}).refine((b) => Object.keys(b).length > 0, 'Nothing to change');

const Params = z.object({ entityId: z.string().uuid() });
const ProjectParams = z.object({ entityId: z.string().uuid(), projectId: z.string().uuid() });
const TaskParams = z.object({ entityId: z.string().uuid(), projectId: z.string().uuid(), taskId: z.string().uuid() });

const TASK_COLUMNS = `t.id, t.code, t.name, t.budget_amount, t.status,
  COALESCE((SELECT SUM(pc.amount) FROM project_cost pc WHERE pc.task_id = t.id), 0) AS actual_cost,
  (SELECT COUNT(*) FROM project_cost pc WHERE pc.task_id = t.id)::int AS cost_count`;

const PROJECT_COLUMNS = `p.id, p.code, p.name, p.name_ar, p.start_date::text AS start_date, p.end_date::text AS end_date,
  p.budget_amount, p.budget_currency, p.status`;

function datesOutOfOrder(start: string | null | undefined, end: string | null | undefined): boolean {
  return Boolean(start && end && end < start);
}

function isCodeClash(error: unknown): boolean {
  const e = error as { code?: string; constraint?: string };
  return e?.code === '23505' && e.constraint === 'project_code_once';
}

export async function projectRoutes(fastify: FastifyInstance) {
  // Every project of the company with what has been spent on it.
  fastify.get('/entities/:entityId/project-costs', {
    schema: { response: { 200: ProjectCostListOut } },
    preHandler: [requireEntityContext, requirePermission('projects.project.read')],
  }, async (request: FastifyRequest) => {
    const { entityId } = parseRequest(Params, request.params, 'params');
    const result = await fastify.pg.query(
      `SELECT ${PROJECT_COLUMNS},
              COALESCE(SUM(pc.amount), 0) AS actual_cost, COUNT(pc.id)::int AS cost_count
         FROM project p LEFT JOIN project_cost pc ON pc.project_id = p.id
        WHERE p.legal_entity_id = $1
        GROUP BY p.id
        ORDER BY p.status, p.code`,
      [entityId]
    );
    return { projects: result.rows };
  });

  fastify.post('/entities/:entityId/projects', {
    schema: { body: ProjectSchema, response: { 201: ProjectOut, ...ProjectRefused } },
    preHandler: [requireEntityContext, requirePermission('projects.project.manage')],
  }, async (request: FastifyRequest, reply: FastifyReply) => {
    const { entityId } = parseRequest(Params, request.params, 'params');
    const body = (request.body as z.output<typeof ProjectSchema>);
    if (datesOutOfOrder(body.startDate, body.endDate)) {
      return reply.code(422).send(refusal('project_dates', 'A project cannot end before it starts',
        { startDate: body.startDate ?? '', endDate: body.endDate ?? '' }));
    }
    try {
      // The code and the project are saved together; the reply is sent after the transaction.
      const made = await fastify.pg.transaction(async () => {
        const code = body.code || await takeSeriesNumber(fastify.pg as never, entityId, 'PROJECT', body.startDate ?? undefined) || '';
        if (!code) return null;
        return (await fastify.pg.query(
          `INSERT INTO project (legal_entity_id, code, name, name_ar, start_date, end_date, budget_amount, budget_currency, status)
           SELECT le.id, $2, $3, $4, $5, $6, $7, le.base_currency, 'ACTIVE' FROM legal_entity le WHERE le.id = $1
           RETURNING id, code, name, name_ar, start_date::text AS start_date, end_date::text AS end_date, budget_amount, budget_currency, status`,
          [entityId, code, body.name, body.nameAr || null, body.startDate ?? null, body.endDate ?? null, body.budgetAmount]
        )).rows[0];
      });
      if (!made) return reply.code(400).send(refusal('project_code_needed', 'Give the project a code: the company has no numbering series for projects'));
      return reply.code(201).send(made);
    } catch (error) {
      if (isCodeClash(error)) {
        return reply.code(409).send(refusal('project_code_taken', `A project with code ${body.code} already exists`, { code: body.code }));
      }
      throw error;
    }
  });

  // Rename, re-date, re-budget, close or reopen a project.
  fastify.patch('/entities/:entityId/projects/:projectId', {
    schema: { body: ProjectChangeSchema, response: { 200: ProjectOut, ...ProjectRefused } },
    preHandler: [requireEntityContext, requirePermission('projects.project.manage')],
  }, async (request: FastifyRequest, reply: FastifyReply) => {
    const { entityId, projectId } = parseRequest(ProjectParams, request.params, 'params');
    const body = (request.body as z.output<typeof ProjectChangeSchema>);
    const found = await fastify.pg.query(
      `SELECT start_date::text AS start_date, end_date::text AS end_date FROM project WHERE id = $1 AND legal_entity_id = $2`,
      [projectId, entityId]
    );
    if (found.rows.length === 0) return reply.code(404).send(refusal('project_not_found', 'Project not found'));
    const current = found.rows[0] as { start_date: string | null; end_date: string | null };
    const start = body.startDate === undefined ? current.start_date : body.startDate;
    const end = body.endDate === undefined ? current.end_date : body.endDate;
    if (datesOutOfOrder(start, end)) {
      return reply.code(422).send(refusal('project_dates', 'A project cannot end before it starts', { startDate: start ?? '', endDate: end ?? '' }));
    }
    const result = await fastify.pg.query(
      `UPDATE project p SET
         name = COALESCE($3, p.name),
         name_ar = CASE WHEN $4::boolean THEN $5 ELSE p.name_ar END,
         start_date = $6::date, end_date = $7::date,
         budget_amount = COALESCE($8, p.budget_amount),
         status = COALESCE($9, p.status),
         updated_at = NOW()
       WHERE p.id = $1 AND p.legal_entity_id = $2
       RETURNING ${PROJECT_COLUMNS}`,
      [projectId, entityId, body.name ?? null, body.nameAr !== undefined, body.nameAr || null, start, end, body.budgetAmount ?? null, body.status ?? null]
    );
    return result.rows[0];
  });

  // A project's tasks with what has been spent on each.
  fastify.get('/entities/:entityId/projects/:projectId/tasks', {
    schema: { response: { 200: TaskListOut, ...ProjectRefused } },
    preHandler: [requireEntityContext, requirePermission('projects.project.read')],
  }, async (request: FastifyRequest, reply: FastifyReply) => {
    const { entityId, projectId } = parseRequest(ProjectParams, request.params, 'params');
    const project = await fastify.pg.query('SELECT 1 FROM project WHERE id = $1 AND legal_entity_id = $2', [projectId, entityId]);
    if (project.rows.length === 0) return reply.code(404).send(refusal('project_not_found', 'Project not found'));
    const result = await fastify.pg.query(`SELECT ${TASK_COLUMNS} FROM project_task t WHERE t.project_id = $1 ORDER BY t.status, t.code`, [projectId]);
    return { tasks: result.rows };
  });

  // Add a task to an open project.
  fastify.post('/entities/:entityId/projects/:projectId/tasks', {
    schema: { body: TaskSchema, response: { 201: TaskOut, ...ProjectRefused } },
    preHandler: [requireEntityContext, requirePermission('projects.project.manage')],
  }, async (request: FastifyRequest, reply: FastifyReply) => {
    const { entityId, projectId } = parseRequest(ProjectParams, request.params, 'params');
    const body = (request.body as z.output<typeof TaskSchema>);
    const project = (await fastify.pg.query('SELECT code, status FROM project WHERE id = $1 AND legal_entity_id = $2', [projectId, entityId])).rows[0];
    if (!project) return reply.code(404).send(refusal('project_not_found', 'Project not found'));
    if (project.status !== 'ACTIVE') {
      return reply.code(409).send(refusal('project_closed', `Project ${project.code} is closed; reopen it to change it`, { code: project.code }));
    }
    try {
      const created = await fastify.pg.transaction(async (client) => {
        let code = body.code;
        if (!code) {
          // Two tasks added at once wait for each other here, so each gets its own code.
          await client.query('SELECT 1 FROM project WHERE id = $1 FOR UPDATE', [projectId]);
          const last = (await client.query(
            `SELECT MAX(substring(code FROM 3)::int) AS n FROM project_task WHERE project_id = $1 AND code ~ '^T-[0-9]{1,8}$'`, [projectId]
          )).rows[0]?.n;
          code = `T-${String(Number(last ?? 0) + 1).padStart(2, '0')}`;
        }
        return client.query(
          'INSERT INTO project_task (tenant_id, project_id, code, name, budget_amount) VALUES ($1, $2, $3, $4, $5) RETURNING id',
          [request.tenantContext!.tenantId, projectId, code, body.name, body.budgetAmount]
        );
      });
      const result = await fastify.pg.query(`SELECT ${TASK_COLUMNS} FROM project_task t WHERE t.id = $1`, [created.rows[0].id]);
      return reply.code(201).send(result.rows[0]);
    } catch (error) {
      const e = error as { code?: string; constraint?: string };
      if (e?.code === '23505' && e.constraint === 'project_task_project_id_code_key') {
        return reply.code(409).send(refusal('project_task_code_taken', `Project ${project.code} already has a task ${body.code}`, { code: body.code, project: project.code }));
      }
      throw error;
    }
  });

  // Rename, re-budget, close or reopen a task.
  fastify.patch('/entities/:entityId/projects/:projectId/tasks/:taskId', {
    schema: { body: TaskChangeSchema, response: { 200: TaskOut, ...ProjectRefused } },
    preHandler: [requireEntityContext, requirePermission('projects.project.manage')],
  }, async (request: FastifyRequest, reply: FastifyReply) => {
    const { entityId, projectId, taskId } = parseRequest(TaskParams, request.params, 'params');
    const body = (request.body as z.output<typeof TaskChangeSchema>);
    const updated = await fastify.pg.query(
      `UPDATE project_task t SET name = COALESCE($4, t.name), budget_amount = COALESCE($5, t.budget_amount), status = COALESCE($6, t.status)
        FROM project p
       WHERE t.id = $1 AND t.project_id = $2 AND p.id = t.project_id AND p.legal_entity_id = $3
       RETURNING t.id`,
      [taskId, projectId, entityId, body.name ?? null, body.budgetAmount ?? null, body.status ?? null]
    );
    if (updated.rows.length === 0) return reply.code(404).send(refusal('project_task_not_found', 'Project task not found'));
    const result = await fastify.pg.query(`SELECT ${TASK_COLUMNS} FROM project_task t WHERE t.id = $1`, [taskId]);
    return result.rows[0];
  });

  // A project's costs, newest first.
  fastify.get('/entities/:entityId/projects/:projectId/costs', {
    schema: { response: { 200: ProjectCostsOut, ...ProjectRefused } },
    preHandler: [requireEntityContext, requirePermission('projects.project.read')],
  }, async (request: FastifyRequest, reply: FastifyReply) => {
    const { entityId, projectId } = parseRequest(ProjectParams, request.params, 'params');
    const project = await fastify.pg.query('SELECT 1 FROM project WHERE id = $1 AND legal_entity_id = $2', [projectId, entityId]);
    if (project.rows.length === 0) return reply.code(404).send(refusal('project_not_found', 'Project not found'));
    const result = await fastify.pg.query(
      `SELECT pc.id, pc.cost_date::text AS cost_date, pc.cost_type, pc.amount, pc.document_reference, pc.created_at,
              pt.code AS task_code, pt.name AS task_name,
              COALESCE(NULLIF(TRIM(CONCAT(u.profile->>'firstName', ' ', u.profile->>'lastName')), ''), u.email) AS created_by_name
         FROM project_cost pc LEFT JOIN "user" u ON u.id = pc.created_by LEFT JOIN project_task pt ON pt.id = pc.task_id
        WHERE pc.project_id = $1
        ORDER BY pc.cost_date DESC, pc.created_at DESC
        LIMIT 500`,
      [projectId]
    );
    return { costs: result.rows };
  });

  fastify.post('/entities/:entityId/project-costs', {
    schema: { body: ProjectCostSchema, response: { 200: ProjectCostSavedOut, 201: ProjectCostSavedOut, ...ProjectRefused } },
    preHandler: [requireEntityContext, requirePermission('projects.project.manage')],
  }, async (request: FastifyRequest, reply: FastifyReply) => {
    const { entityId } = parseRequest(Params, request.params, 'params');
    const body = (request.body as z.output<typeof ProjectCostSchema>);
    const project = await fastify.pg.query(
      'SELECT id, code, status FROM project WHERE id = $1 AND legal_entity_id = $2',
      [body.projectId, entityId]
    );
    if (project.rows.length === 0) return reply.code(404).send(refusal('project_not_found', 'Project not found'));
    const recorded = async () => (body.idempotencyKey ? (await fastify.pg.query(
      `SELECT id, project_id, cost_type, amount, cost_date::text AS cost_date FROM project_cost WHERE project_id = $1 AND idempotency_key = $2`,
      [body.projectId, body.idempotencyKey]
    )).rows[0] : undefined);
    const already = await recorded();
    if (already) return reply.code(200).send(already);
    if (project.rows[0].status !== 'ACTIVE') {
      return reply.code(409).send(refusal('project_closed', `Project ${project.rows[0].code} is closed; reopen it to record costs`, { code: project.rows[0].code }));
    }
    if (body.taskId) {
      const task = await fastify.pg.query('SELECT code, status FROM project_task WHERE id = $1 AND project_id = $2', [body.taskId, body.projectId]);
      if (task.rows.length === 0) return reply.code(404).send(refusal('project_task_not_found', 'Project task not found'));
      if (task.rows[0].status !== 'ACTIVE') {
        return reply.code(409).send(refusal('project_task_closed', `Task ${task.rows[0].code} is closed; reopen it to record costs`, { code: task.rows[0].code }));
      }
    }
    const result = await fastify.pg.query(
      `INSERT INTO project_cost (tenant_id, project_id, task_id, cost_date, cost_type, amount, document_reference, created_by, idempotency_key)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
       ON CONFLICT (project_id, idempotency_key) WHERE idempotency_key IS NOT NULL DO NOTHING
       RETURNING id, project_id, cost_type, amount, cost_date::text AS cost_date`,
      [request.tenantContext!.tenantId, body.projectId, body.taskId ?? null, body.costDate, body.costType, body.amount,
        body.documentReference || null, request.tenantContext!.userId, body.idempotencyKey ?? null]
    );
    // Nothing inserted: the same cost, sent twice at once, was recorded by the other request.
    if (!result.rows[0]) return reply.code(200).send(await recorded());
    return reply.code(201).send(result.rows[0]);
  });
}
