/**
 * Project hours (migration 20261225110000): hours an employee worked on a project, and one of its tasks,
 * on a day. Someone who neither recorded nor changed an entry approves it (several at once, all or
 * none) or refuses it with a reason. An employee's entries on a day, waiting or approved, never pass 24
 * hours. Nothing is posted and no labour rate is assumed: hours are counted, not costed.
 */
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { requireAnyPermission, requirePermission } from '../../middleware/auth.js';
import { requireEntityContext } from '../../middleware/tenant-context.js';
import { decimal } from '../../utils/decimal.js';
import { parseRequest, isoDate } from '../../utils/request-validation.js';
import { refusal } from '../../utils/refusal.js';
import { ProjectRefused, TimeApprovedOut, TimeEntriesOut, TimeEntryOut, TimePeopleOut, TimeSummaryOut } from './project-schemas.js';
import { Refusal } from '../ar-ap-cash/document-posting.js';

export const TIME_RECORD = 'projects.time.record';
export const TIME_APPROVE = 'projects.time.approve';
const MAX_ROWS = 2000;

type Row = Partial<Record<
  'id' | 'project_id' | 'project_code' | 'project_name' | 'task_id' | 'task_code' | 'task_name' | 'employee_id' | 'employee_number' | 'first_name'
  | 'last_name' | 'name_ar' | 'work_date' | 'hours' | 'note' | 'status' | 'created_by_name' | 'created_at' | 'last_edited_by' | 'edited_by_all' | 'decided_by_name'
  | 'decided_at' | 'decision_note' | 'approved' | 'waiting' | 'code' | 'start' | 'end' | 'h' | 'created_by', unknown>>;
type Queryable = { query: (text: string, params?: unknown[]) => Promise<{ rows: Row[] }> };

const DAY = isoDate;
const EntityParams = z.object({ entityId: z.string().uuid() });
const EntryParams = EntityParams.extend({ entryId: z.string().uuid() });
const RangeQuery = z.object({
  from: DAY, to: DAY,
  projectId: z.string().uuid().optional(),
  employeeId: z.string().uuid().optional(),
});
const EntrySchema = z.object({
  projectId: z.string().uuid(),
  taskId: z.string().uuid().nullable().optional().transform((v) => v ?? null),
  employeeId: z.string().uuid(),
  workDate: DAY,
  hours: decimal('positive', 2),
  note: z.string().trim().max(500).nullable().optional().transform((v) => (v ? v : null)),
});
const CreateSchema = EntrySchema.extend({ idempotencyKey: z.string().trim().min(1).max(255) });
const ApproveSchema = z.object({ ids: z.array(z.string().uuid()).min(1).max(500) });
const RejectSchema = z.object({ note: z.string().trim().min(1).max(500) });

/** A range in order and no longer than a year and a day. */
export function rangeProblem(from: string, to: string): Refusal | null {
  if (to < from) return new Refusal(400, refusal('report_period_invalid', 'The end date is before the start date', { from, to }));
  if ((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000 > 366) {
    return new Refusal(400, refusal('report_period_too_long', 'Ask for a year at most', { from, to, days: 366 }));
  }
  return null;
}

const userName = (alias: string) =>
  `COALESCE(NULLIF(trim(concat_ws(' ', ${alias}.profile->>'firstName', ${alias}.profile->>'lastName')), ''), ${alias}.email)`;

const SELECT = `SELECT t.id, t.project_id, p.code AS project_code, p.name AS project_name, t.task_id, k.code AS task_code, k.name AS task_name,
    t.employee_id, e.employee_number, e.first_name, e.last_name, e.name_ar, t.work_date::text AS work_date, t.hours::text AS hours, t.note, t.status,
    ${userName('cu')} AS created_by_name, t.created_by, t.created_at, t.last_edited_by, t.edited_by_all, ${userName('du')} AS decided_by_name, t.decided_at, t.decision_note
  FROM project_time t
  JOIN project p ON p.id = t.project_id
  LEFT JOIN project_task k ON k.id = t.task_id
  JOIN payroll_employee e ON e.id = t.employee_id
  LEFT JOIN "user" cu ON cu.id = t.created_by
  LEFT JOIN "user" du ON du.id = t.decided_by`;

const person = (r: Row) => ({
  id: r.employee_id as string, number: r.employee_number as string, name: `${String(r.first_name)} ${String(r.last_name)}`, nameAr: (r.name_ar as string | null) ?? null,
});
const shape = (r: Row) => ({
  id: r.id as string,
  project: { id: r.project_id as string, code: (r.project_code as string | null) ?? '', name: r.project_name as string },
  task: r.task_id ? { id: r.task_id as string, code: r.task_code as string, name: r.task_name as string } : null,
  employee: person(r),
  workDate: r.work_date as string, hours: r.hours as string, note: (r.note as string | null) ?? null, status: r.status as string,
  createdBy: (r.created_by_name as string | null) ?? null, createdById: r.created_by as string,
  edited: r.last_edited_by !== null && r.last_edited_by !== undefined, lastEditedById: (r.last_edited_by as string | null) ?? null, editedByIds: r.edited_by_all as string[],
  decidedBy: (r.decided_by_name as string | null) ?? null, decisionNote: (r.decision_note as string | null) ?? null,
});

export async function projectTimeRoutes(fastify: FastifyInstance): Promise<void> {
  const pg = fastify.pg as unknown as Queryable;
  const read = requireAnyPermission(TIME_RECORD, TIME_APPROVE, 'projects.project.read');
  const refuse = (reply: FastifyReply, error: unknown) => {
    if (error instanceof Refusal) return reply.code(error.status).send(error.body);
    throw error;
  };
  const readEntry = async (entityId: string, id: string) => {
    const r = (await pg.query(`${SELECT} WHERE t.id = $1 AND t.legal_entity_id = $2`, [id, entityId])).rows[0];
    return r ? shape(r) : null;
  };

  /** The project and task are open, the employee is employed that day, and the day's hours stay within 24. */
  async function check(q: Queryable, entityId: string, f: z.infer<typeof EntrySchema>, except: string | null) {
    const project = (await q.query('SELECT code, status FROM project WHERE id = $1 AND legal_entity_id = $2', [f.projectId, entityId])).rows[0];
    if (!project) throw new Refusal(404, refusal('project_not_found', 'Project not found'));
    if (project.status !== 'ACTIVE') {
      throw new Refusal(409, refusal('project_closed', `Project ${String(project.code)} is closed; reopen it to change it`, { code: String(project.code) }));
    }
    if (f.taskId) {
      const task = (await q.query('SELECT code, status FROM project_task WHERE id = $1 AND project_id = $2', [f.taskId, f.projectId])).rows[0];
      if (!task) throw new Refusal(404, refusal('project_task_not_found', 'Task not found on this project'));
      if (task.status !== 'ACTIVE') {
        throw new Refusal(409, refusal('project_task_closed', `Task ${String(task.code)} is closed; reopen it to record costs`, { code: String(task.code) }));
      }
    }
    const employee = (await q.query(
      `SELECT employee_number, contract_start_date::text AS start, contract_end_date::text AS end FROM payroll_employee WHERE id = $1 AND legal_entity_id = $2`,
      [f.employeeId, entityId]
    )).rows[0];
    if (!employee) throw new Refusal(404, refusal('payroll_employee_not_found', 'Employee not found'));
    const number = String(employee.employee_number);
    if (f.workDate < String(employee.start) || (employee.end && f.workDate > String(employee.end))) {
      throw new Refusal(409, refusal('project_time_not_employed', `Employee ${number} was not employed on ${f.workDate}`, { employee: number, date: f.workDate }));
    }
    await q.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [`project-time:${f.employeeId}:${f.workDate}`]);
    const recorded = String((await q.query(
      `SELECT COALESCE(SUM(hours), 0)::text AS h FROM project_time
       WHERE employee_id = $1 AND work_date = $2 AND status IN ('DRAFT', 'APPROVED') AND ($3::uuid IS NULL OR id <> $3)`,
      [f.employeeId, f.workDate, except]
    )).rows[0]!.h);
    if (Number(recorded) + Number(f.hours) > 24) {
      throw new Refusal(409, refusal('project_time_day_full', `Employee ${number} already has ${recorded} hours on ${f.workDate}`,
        { employee: number, date: f.workDate, hours: recorded }));
    }
  }

  fastify.get('/entities/:entityId/project-time', { schema: { querystring: RangeQuery, response: { 200: TimeEntriesOut, ...ProjectRefused } }, preHandler: [requireEntityContext, read] }, async (request: FastifyRequest, reply: FastifyReply) => {
    const { entityId } = parseRequest(EntityParams, request.params, 'params');
    const q = parseRequest(RangeQuery, request.query, 'query');
    const problem = rangeProblem(q.from, q.to);
    if (problem) return refuse(reply, problem);
    const rows = (await pg.query(
      `${SELECT} WHERE t.legal_entity_id = $1 AND t.work_date BETWEEN $2::date AND $3::date
         AND ($4::uuid IS NULL OR t.project_id = $4) AND ($5::uuid IS NULL OR t.employee_id = $5)
       ORDER BY t.work_date DESC, e.employee_number, p.code LIMIT ${MAX_ROWS + 1}`,
      [entityId, q.from, q.to, q.projectId ?? null, q.employeeId ?? null]
    )).rows;
    return { entries: rows.slice(0, MAX_ROWS).map(shape), more: rows.length > MAX_ROWS };
  });

  // Who hours can be recorded for: number, name and contract dates only (no pay), for those who record or approve hours.
  fastify.get('/entities/:entityId/project-time/people', { schema: { response: { 200: TimePeopleOut } }, preHandler: [requireEntityContext, requireAnyPermission(TIME_RECORD, TIME_APPROVE)] },
    async (request: FastifyRequest) => {
      const { entityId } = parseRequest(EntityParams, request.params, 'params');
      const rows = (await pg.query(
        `SELECT id AS employee_id, employee_number, first_name, last_name, name_ar, contract_start_date::text AS start, contract_end_date::text AS end
         FROM payroll_employee WHERE legal_entity_id = $1 ORDER BY employee_number`, [entityId]
      )).rows;
      return { people: rows.map((r) => ({ ...person(r), start: r.start as string, end: (r.end as string | null) ?? null })) };
    });

  // Hours by project, task and employee: approved, and waiting for a decision.
  fastify.get('/entities/:entityId/project-time/summary', { schema: { querystring: RangeQuery, response: { 200: TimeSummaryOut, ...ProjectRefused } }, preHandler: [requireEntityContext, read] }, async (request: FastifyRequest, reply: FastifyReply) => {
    const { entityId } = parseRequest(EntityParams, request.params, 'params');
    const q = parseRequest(RangeQuery, request.query, 'query');
    const problem = rangeProblem(q.from, q.to);
    if (problem) return refuse(reply, problem);
    const rows = (await pg.query(
      `SELECT t.project_id, p.code AS project_code, p.name AS project_name, t.task_id, k.code AS task_code, k.name AS task_name,
              t.employee_id, e.employee_number, e.first_name, e.last_name, e.name_ar,
              COALESCE(SUM(t.hours) FILTER (WHERE t.status = 'APPROVED'), 0)::text AS approved,
              COALESCE(SUM(t.hours) FILTER (WHERE t.status = 'DRAFT'), 0)::text AS waiting
       FROM project_time t JOIN project p ON p.id = t.project_id LEFT JOIN project_task k ON k.id = t.task_id JOIN payroll_employee e ON e.id = t.employee_id
       WHERE t.legal_entity_id = $1 AND t.work_date BETWEEN $2::date AND $3::date AND t.status IN ('DRAFT', 'APPROVED')
         AND ($4::uuid IS NULL OR t.project_id = $4) AND ($5::uuid IS NULL OR t.employee_id = $5)
       GROUP BY t.project_id, p.code, p.name, t.task_id, k.code, k.name, t.employee_id, e.employee_number, e.first_name, e.last_name, e.name_ar
       ORDER BY p.code, k.code NULLS FIRST, e.employee_number`,
      [entityId, q.from, q.to, q.projectId ?? null, q.employeeId ?? null]
    )).rows as Row[];
    return {
      from: q.from, to: q.to,
      rows: rows.map((r) => ({
        project: { id: r.project_id as string, code: (r.project_code as string | null) ?? '', name: r.project_name as string },
        task: r.task_id ? { id: r.task_id as string, code: r.task_code as string, name: r.task_name as string } : null,
        employee: person(r), approved: r.approved as string, waiting: r.waiting as string,
      })),
    };
  });

  fastify.post('/entities/:entityId/project-time', { schema: { body: CreateSchema, response: { 200: TimeEntryOut, 201: TimeEntryOut, ...ProjectRefused } }, preHandler: [requireEntityContext, requirePermission(TIME_RECORD)] },
    async (request: FastifyRequest, reply: FastifyReply) => {
      const { entityId } = parseRequest(EntityParams, request.params, 'params');
      const body = (request.body as z.output<typeof CreateSchema>);
      const { tenantId, userId } = request.tenantContext!;
      try {
        const outcome = await fastify.pg.transaction(async (client) => {
          const q = client as unknown as Queryable;
          await q.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [`project-time-key:${entityId}:${body.idempotencyKey}`]);
          const again = (await q.query('SELECT id FROM project_time WHERE legal_entity_id = $1 AND idempotency_key = $2', [entityId, body.idempotencyKey])).rows[0];
          if (again) return { status: 200, id: again.id as string };
          await check(q, entityId, body, null);
          const made = (await q.query(
            `INSERT INTO project_time (tenant_id, legal_entity_id, project_id, task_id, employee_id, work_date, hours, note, idempotency_key, created_by)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id`,
            [tenantId, entityId, body.projectId, body.taskId, body.employeeId, body.workDate, body.hours, body.note, body.idempotencyKey, userId]
          )).rows[0] as { id: string };
          return { status: 201, id: made.id };
        });
        return reply.code(outcome.status).send(await readEntry(entityId, outcome.id));
      } catch (error) {
        return refuse(reply, error);
      }
    });

  /** The entry, locked, while it waits for a decision. */
  async function draft(q: Queryable, entityId: string, id: string) {
    const row = (await q.query('SELECT status FROM project_time WHERE id = $1 AND legal_entity_id = $2 FOR UPDATE', [id, entityId])).rows[0];
    if (!row) throw new Refusal(404, refusal('project_time_not_found', 'Hours not found'));
    if (row.status !== 'DRAFT') throw new Refusal(409, refusal('project_time_status', 'These hours have been decided already', { status: String(row.status) }));
  }

  fastify.put('/entities/:entityId/project-time/:entryId', { schema: { body: EntrySchema, response: { 200: TimeEntryOut, ...ProjectRefused } }, preHandler: [requireEntityContext, requirePermission(TIME_RECORD)] },
    async (request: FastifyRequest, reply: FastifyReply) => {
      const { entityId, entryId } = parseRequest(EntryParams, request.params, 'params');
      const body = (request.body as z.output<typeof EntrySchema>);
      const { userId } = request.tenantContext!;
      try {
        await fastify.pg.transaction(async (client) => {
          const q = client as unknown as Queryable;
          await draft(q, entityId, entryId);
          await check(q, entityId, body, entryId);
          await q.query(
            `UPDATE project_time SET project_id = $2, task_id = $3, employee_id = $4, work_date = $5, hours = $6, note = $7, last_edited_by = $8, last_edited_at = now()
             WHERE id = $1`, [entryId, body.projectId, body.taskId, body.employeeId, body.workDate, body.hours, body.note, userId]
          );
        });
        return await readEntry(entityId, entryId);
      } catch (error) {
        return refuse(reply, error);
      }
    });

  fastify.delete('/entities/:entityId/project-time/:entryId', { preHandler: [requireEntityContext, requirePermission(TIME_RECORD)] },
    async (request: FastifyRequest, reply: FastifyReply) => {
      const { entityId, entryId } = parseRequest(EntryParams, request.params, 'params');
      try {
        await fastify.pg.transaction(async (client) => {
          const q = client as unknown as Queryable;
          await draft(q, entityId, entryId);
          await q.query('DELETE FROM project_time WHERE id = $1', [entryId]);
        });
        return reply.code(204).send();
      } catch (error) {
        return refuse(reply, error);
      }
    });

  // Approving several entries at once: all of them, or none when one cannot be.
  fastify.post('/entities/:entityId/project-time/approve', { schema: { body: ApproveSchema, response: { 200: TimeApprovedOut, ...ProjectRefused } }, preHandler: [requireEntityContext, requirePermission(TIME_APPROVE)] },
    async (request: FastifyRequest, reply: FastifyReply) => {
      const { entityId } = parseRequest(EntityParams, request.params, 'params');
      const { ids } = (request.body as z.output<typeof ApproveSchema>);
      const { userId } = request.tenantContext!;
      const unique = [...new Set(ids)];
      try {
        await fastify.pg.transaction(async (client) => {
          const q = client as unknown as Queryable;
          const rows = (await q.query(
            `SELECT t.id, t.status, t.created_by, t.last_edited_by, t.edited_by_all, t.work_date::text AS work_date, e.employee_number
             FROM project_time t JOIN payroll_employee e ON e.id = t.employee_id
             WHERE t.id = ANY($1::uuid[]) AND t.legal_entity_id = $2 ORDER BY t.id FOR UPDATE OF t`, [unique, entityId]
          )).rows;
          if (rows.length !== unique.length) throw new Refusal(404, refusal('project_time_not_found', 'Hours not found'));
          const decided = rows.find((r) => r.status !== 'DRAFT');
          if (decided) throw new Refusal(409, refusal('project_time_status', 'These hours have been decided already', { status: String(decided.status) }));
          const own = rows.find((r) => r.created_by === userId || r.last_edited_by === userId || (r.edited_by_all as string[]).includes(userId));
          if (own) {
            throw new Refusal(403, refusal('sod_own_project_time', 'You recorded or changed these hours, so someone else approves them',
              { employee: String(own.employee_number), date: String(own.work_date) }));
          }
          await q.query(`UPDATE project_time SET status = 'APPROVED', decided_by = $2, decided_at = now() WHERE id = ANY($1::uuid[])`, [unique, userId]);
        });
        return { approved: unique.length };
      } catch (error) {
        return refuse(reply, error);
      }
    });

  fastify.post('/entities/:entityId/project-time/:entryId/reject', { schema: { body: RejectSchema, response: { 200: TimeEntryOut, ...ProjectRefused } }, preHandler: [requireEntityContext, requirePermission(TIME_APPROVE)] },
    async (request: FastifyRequest, reply: FastifyReply) => {
      const { entityId, entryId } = parseRequest(EntryParams, request.params, 'params');
      const { note } = (request.body as z.output<typeof RejectSchema>);
      const { userId } = request.tenantContext!;
      try {
        await fastify.pg.transaction(async (client) => {
          const q = client as unknown as Queryable;
          await draft(q, entityId, entryId);
          const row = (await q.query('SELECT created_by, last_edited_by, edited_by_all FROM project_time WHERE id = $1', [entryId])).rows[0]!;
          if (row.created_by === userId || row.last_edited_by === userId || (row.edited_by_all as string[]).includes(userId)) {
            throw new Refusal(403, refusal('sod_own_project_time', 'You recorded or changed these hours, so someone else decides them'));
          }
          await q.query(`UPDATE project_time SET status = 'REJECTED', decided_by = $2, decided_at = now(), decision_note = $3 WHERE id = $1`, [entryId, userId, note]);
        });
        return await readEntry(entityId, entryId);
      } catch (error) {
        return refuse(reply, error);
      }
    });
}
