/**
 * Employee leave (migration 20261224190000): days off recorded for an employee, ANNUAL, SICK,
 * UNPAID or OTHER, within one calendar year and inside their contract. Someone who neither
 * recorded nor changed a request approves or refuses it. A year's annual leave balance is the
 * entitlement the company set for the employee (days a year, none assumed) less the annual leave
 * approved in that year. Nothing is posted and payroll is not changed.
 */
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { requireAnyPermission, requirePermission } from '../../middleware/auth.js';
import { requireEntityContext } from '../../middleware/tenant-context.js';
import { decimal } from '../../utils/decimal.js';
import { parseRequest, orEmptyBody, isoDate } from '../../utils/request-validation.js';
import { refusal } from '../../utils/refusal.js';
import { Refusal } from '../ar-ap-cash/document-posting.js';

export const LEAVE_MANAGE = 'payroll.leave.manage';
export const LEAVE_APPROVE = 'payroll.leave.approve';
export const LEAVE_TYPES = ['ANNUAL', 'SICK', 'UNPAID', 'MATERNITY', 'OTHER'] as const;
/** Requests that still count: waiting for a decision, or approved. */
const LIVE = `('DRAFT', 'APPROVED')`;

type Row = Partial<Record<
  'id' | 'employee_id' | 'employee_number' | 'first_name' | 'last_name' | 'name_ar' | 'employment_status' | 'leave_type' | 'start_date' | 'end_date'
  | 'days' | 'note' | 'status' | 'created_by' | 'last_edited_by' | 'edited_by_all' | 'created_by_name' | 'created_at' | 'last_edited_by_name' | 'last_edited_at'
  | 'decided_by_name' | 'decided_at' | 'decision_note' | 'annual_leave_days' | 'contract_start_date' | 'contract_end_date'
  | 'annual_approved' | 'annual_waiting' | 'sick' | 'unpaid' | 'maternity' | 'other', unknown>>;
type Queryable = { query: (text: string, params?: unknown[]) => Promise<{ rows: Row[] }> };

const dateSchema = isoDate;
const days = decimal('positive', 2);
const LeaveFields = {
  leaveType: z.enum(LEAVE_TYPES),
  startDate: dateSchema,
  endDate: dateSchema,
  days,
  note: z.string().trim().max(500).nullable().optional(),
};
const CreateSchema = z.object({ employeeId: z.string().uuid(), ...LeaveFields, idempotencyKey: z.string().min(1).max(255) });
const ChangeSchema = z.object(LeaveFields);
const DecisionSchema = z.object({ note: z.string().trim().max(500).nullable().optional() });
const EntitlementSchema = z.object({ annualLeaveDays: decimal('nonnegative').nullable() });
const ListQuery = z.object({ year: z.coerce.number().int().min(2000).max(2100).optional(), employeeId: z.string().uuid().optional() });
const YearQuery = z.object({ year: z.coerce.number().int().min(2000).max(2100) });
const EntityParams = z.object({ entityId: z.string().uuid() });
const LeaveParams = EntityParams.extend({ leaveId: z.string().uuid() });
const EmployeeParams = EntityParams.extend({ employeeId: z.string().uuid() });

const userName = (alias: string) =>
  `COALESCE(NULLIF(trim(concat_ws(' ', ${alias}.profile->>'firstName', ${alias}.profile->>'lastName')), ''), ${alias}.email)`;

const SELECT = `
  SELECT l.id, l.employee_id, e.employee_number, e.first_name, e.last_name, e.name_ar, l.leave_type,
         l.start_date::text AS start_date, l.end_date::text AS end_date, l.days::text AS days, l.note, l.status,
         l.created_by, l.last_edited_by, ${userName('cu')} AS created_by_name, l.created_at,
         ${userName('eu')} AS last_edited_by_name, l.last_edited_at, ${userName('du')} AS decided_by_name, l.decided_at, l.decision_note
  FROM employee_leave l JOIN payroll_employee e ON e.id = l.employee_id JOIN "user" cu ON cu.id = l.created_by
  LEFT JOIN "user" eu ON eu.id = l.last_edited_by LEFT JOIN "user" du ON du.id = l.decided_by`;

/** A timestamp as ISO text: what JSON makes of the Date the database gives, so the answer fits LeaveOut. */
const iso = (v: unknown) => (v instanceof Date ? v.toISOString() : (v as string | null) ?? null);

const Person = z.object({ id: z.string(), number: z.string(), name: z.string(), nameAr: z.string().nullable() });
/** What the leave routes answer, for the published API description. Loose: a field added later passes through. */
const LeaveOut = z.object({
  id: z.string(), employee: Person, leaveType: z.string(), startDate: z.string(), endDate: z.string(), days: z.string(),
  note: z.string().nullable(), status: z.string(), createdBy: z.string(), createdAt: z.string(),
  lastEditedBy: z.string().nullable(), lastEditedAt: z.string().nullable(), decidedBy: z.string().nullable(), decidedAt: z.string().nullable(),
  decisionNote: z.string().nullable(),
}).loose();
const BalancesOut = z.object({
  year: z.number().int(),
  balances: z.array(z.object({
    employee: Person, active: z.boolean(), entitlement: z.string().nullable(), annualTaken: z.string(), annualWaiting: z.string(),
    annualLeft: z.string().nullable(), sick: z.string(), unpaid: z.string(), maternity: z.string(), other: z.string(),
  }).loose()),
});
const EntitlementOut = z.object({ employeeId: z.string(), annualLeaveDays: z.string().nullable() });

const leaveOut = (r: Row) => ({
  id: r.id as string,
  employee: { id: r.employee_id as string, number: r.employee_number as string, name: `${String(r.first_name)} ${String(r.last_name)}`, nameAr: (r.name_ar as string | null) ?? null },
  leaveType: r.leave_type as string, startDate: r.start_date as string, endDate: r.end_date as string, days: r.days as string,
  note: (r.note as string | null) ?? null, status: r.status as string,
  createdBy: r.created_by_name as string, createdAt: iso(r.created_at) as string,
  lastEditedBy: (r.last_edited_by_name as string | null) ?? null, lastEditedAt: iso(r.last_edited_at),
  decidedBy: (r.decided_by_name as string | null) ?? null, decidedAt: iso(r.decided_at),
  decisionNote: (r.decision_note as string | null) ?? null,
});

/** Calendar days from one date to another, both counted. */
export function calendarDays(start: string, end: string): number {
  return Math.round((Date.parse(`${end}T00:00:00Z`) - Date.parse(`${start}T00:00:00Z`)) / 86_400_000) + 1;
}

/** What is wrong with the dates and days of a request, before the database is asked; null when nothing. */
export function leaveDatesProblem(f: { startDate: string; endDate: string; days: string }): Refusal | null {
  if (f.endDate < f.startDate) return new Refusal(400, refusal('employee_leave_dates', 'Leave cannot end before it starts'));
  if (f.startDate.slice(0, 4) !== f.endDate.slice(0, 4)) {
    return new Refusal(400, refusal('employee_leave_year', 'Record leave within one calendar year: split leave over the new year in two', { year: f.startDate.slice(0, 4) }));
  }
  const span = calendarDays(f.startDate, f.endDate);
  if (Number(f.days) > span) {
    return new Refusal(400, refusal('employee_leave_days', `${f.days} days is more than the ${span} calendar days from ${f.startDate} to ${f.endDate}`, { days: f.days, span }));
  }
  return null;
}

export async function employeeLeaveRoutes(fastify: FastifyInstance): Promise<void> {
  const pg = fastify.pg as unknown as Queryable;
  const read = requireAnyPermission(LEAVE_MANAGE, LEAVE_APPROVE, 'payroll.run.read');

  const readLeave = async (entityId: string, id: string) => {
    const row = (await pg.query(`${SELECT} WHERE l.id = $1 AND l.legal_entity_id = $2`, [id, entityId])).rows[0];
    return row ? leaveOut(row) : null;
  };

  const refuse = (reply: FastifyReply, error: unknown) => {
    if (error instanceof Refusal) return reply.code(error.status).send(error.body);
    throw error;
  };

  /** The employee is this company's, under contract, and has no other live request on those days. */
  async function checkLeave(q: Queryable, entityId: string, employeeId: string, f: { startDate: string; endDate: string; days: string }, except: string | null) {
    const problem = leaveDatesProblem(f);
    if (problem) throw problem;
    const employee = (await q.query(
      `SELECT employee_number, employment_status, contract_start_date::text AS contract_start_date, contract_end_date::text AS contract_end_date
       FROM payroll_employee WHERE id = $1 AND legal_entity_id = $2`, [employeeId, entityId]
    )).rows[0];
    if (!employee) throw new Refusal(400, refusal('record_other_company', `Employee ${employeeId} is not one of this company's`, { record: 'payroll_employee', id: employeeId }));
    const number = String(employee.employee_number);
    if (employee.employment_status !== 'ACTIVE') throw new Refusal(409, refusal('employee_terminated', `Employee ${number}'s contract has ended`, { employee: number }));
    const from = String(employee.contract_start_date);
    const to = (employee.contract_end_date as string | null) ?? null;
    if (f.startDate < from || (to && f.endDate > to)) {
      throw new Refusal(409, refusal('employee_leave_outside_contract', `Employee ${number}'s contract runs from ${from}${to ? ` to ${to}` : ''}: leave must fall inside it`,
        { employee: number, from, to: to ?? '' }));
    }
    const clash = (await q.query(
      `SELECT start_date::text AS start_date, end_date::text AS end_date FROM employee_leave
       WHERE employee_id = $1 AND status IN ${LIVE} AND start_date <= $3::date AND end_date >= $2::date AND ($4::uuid IS NULL OR id <> $4)
       ORDER BY start_date LIMIT 1`, [employeeId, f.startDate, f.endDate, except]
    )).rows[0];
    if (clash) {
      throw new Refusal(409, refusal('employee_leave_overlaps', `Employee ${number} already has leave from ${String(clash.start_date)} to ${String(clash.end_date)}`,
        { employee: number, from: String(clash.start_date), to: String(clash.end_date) }));
    }
  }

  const lockLeave = async (q: Queryable, entityId: string, id: string, allowed: string[]) => {
    const row = (await q.query('SELECT id, employee_id, status, created_by, last_edited_by, edited_by_all FROM employee_leave WHERE id = $1 AND legal_entity_id = $2 FOR UPDATE', [id, entityId])).rows[0];
    if (!row) throw new Refusal(404, refusal('employee_leave_not_found', 'Leave request not found'));
    if (!allowed.includes(String(row.status))) {
      throw new Refusal(409, refusal('employee_leave_status', `This leave request is ${String(row.status).toLowerCase()}: it cannot change`, { status: String(row.status) }));
    }
    return row;
  };

  fastify.get('/entities/:entityId/employee-leave', { schema: { querystring: ListQuery, response: { 200: z.object({ leave: z.array(LeaveOut) }) } }, preHandler: [requireEntityContext, read] }, async (request: FastifyRequest) => {
    const { entityId } = parseRequest(EntityParams, request.params, 'params');
    const query = parseRequest(ListQuery, request.query, 'query');
    const rows = (await pg.query(
      `${SELECT} WHERE l.legal_entity_id = $1 AND ($2::int IS NULL OR extract(year FROM l.start_date) = $2) AND ($3::uuid IS NULL OR l.employee_id = $3)
       ORDER BY l.start_date DESC, l.created_at DESC LIMIT 500`, [entityId, query.year ?? null, query.employeeId ?? null]
    )).rows;
    return { leave: rows.map(leaveOut) };
  });

  // A year's leave by employee: the annual entitlement, what was approved and what waits, and the other kinds taken.
  fastify.get('/entities/:entityId/employee-leave/balances', { schema: { querystring: YearQuery, response: { 200: BalancesOut } }, preHandler: [requireEntityContext, read] }, async (request: FastifyRequest) => {
    const { entityId } = parseRequest(EntityParams, request.params, 'params');
    const { year } = parseRequest(YearQuery, request.query, 'query');
    const rows = (await pg.query(
      `SELECT e.id AS employee_id, e.employee_number, e.first_name, e.last_name, e.name_ar, e.employment_status, e.annual_leave_days::text AS annual_leave_days,
              COALESCE(SUM(l.days) FILTER (WHERE l.leave_type = 'ANNUAL' AND l.status = 'APPROVED'), 0)::text AS annual_approved,
              COALESCE(SUM(l.days) FILTER (WHERE l.leave_type = 'ANNUAL' AND l.status = 'DRAFT'), 0)::text AS annual_waiting,
              COALESCE(SUM(l.days) FILTER (WHERE l.leave_type = 'SICK' AND l.status = 'APPROVED'), 0)::text AS sick,
              COALESCE(SUM(l.days) FILTER (WHERE l.leave_type = 'UNPAID' AND l.status = 'APPROVED'), 0)::text AS unpaid,
              COALESCE(SUM(l.days) FILTER (WHERE l.leave_type = 'MATERNITY' AND l.status = 'APPROVED'), 0)::text AS maternity,
              COALESCE(SUM(l.days) FILTER (WHERE l.leave_type = 'OTHER' AND l.status = 'APPROVED'), 0)::text AS other
       FROM payroll_employee e
       LEFT JOIN employee_leave l ON l.employee_id = e.id AND extract(year FROM l.start_date) = $2::int
       WHERE e.legal_entity_id = $1
         AND e.contract_start_date <= make_date($2::int, 12, 31) AND (e.contract_end_date IS NULL OR e.contract_end_date >= make_date($2::int, 1, 1))
       GROUP BY e.id ORDER BY e.employee_number`, [entityId, year]
    )).rows;
    return {
      year,
      balances: rows.map((r) => {
        const entitlement = (r.annual_leave_days as string | null) ?? null;
        const taken = String(r.annual_approved);
        return {
          employee: { id: r.employee_id as string, number: r.employee_number as string, name: `${String(r.first_name)} ${String(r.last_name)}`, nameAr: (r.name_ar as string | null) ?? null },
          active: r.employment_status === 'ACTIVE',
          entitlement, annualTaken: taken, annualWaiting: String(r.annual_waiting),
          annualLeft: entitlement === null ? null : (Math.round((Number(entitlement) - Number(taken)) * 100) / 100).toFixed(2),
          sick: String(r.sick), unpaid: String(r.unpaid), maternity: String(r.maternity), other: String(r.other),
        };
      }),
    };
  });

  fastify.put('/entities/:entityId/payroll-employees/:employeeId/leave-entitlement', { schema: { body: EntitlementSchema, response: { 200: EntitlementOut } }, preHandler: [requireEntityContext, requirePermission(LEAVE_MANAGE)] },
    async (request: FastifyRequest, reply: FastifyReply) => {
      const { entityId, employeeId } = parseRequest(EmployeeParams, request.params, 'params');
      const body = (request.body as z.output<typeof EntitlementSchema>);
      if (body.annualLeaveDays !== null && Number(body.annualLeaveDays) > 366) {
        return reply.code(400).send(refusal('employee_leave_entitlement', 'An entitlement is at most 366 days a year'));
      }
      const row = (await pg.query(
        `UPDATE payroll_employee SET annual_leave_days = $3, updated_at = now() WHERE id = $1 AND legal_entity_id = $2
         RETURNING id, annual_leave_days::text AS annual_leave_days`, [employeeId, entityId, body.annualLeaveDays]
      )).rows[0];
      if (!row) return reply.code(404).send(refusal('payroll_employee_not_found', 'Employee not found'));
      return { employeeId: row.id as string, annualLeaveDays: (row.annual_leave_days as string | null) ?? null };
    });

  fastify.post('/entities/:entityId/employee-leave', { schema: { body: CreateSchema, response: { 200: LeaveOut, 201: LeaveOut } }, preHandler: [requireEntityContext, requirePermission(LEAVE_MANAGE)] },
    async (request: FastifyRequest, reply: FastifyReply) => {
      const { entityId } = parseRequest(EntityParams, request.params, 'params');
      const body = (request.body as z.output<typeof CreateSchema>);
      const { tenantId, userId } = request.tenantContext!;
      try {
        const outcome = await fastify.pg.transaction(async (client) => {
          const q = client as unknown as Queryable;
          await q.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [`employee-leave:${entityId}:${body.employeeId}`]);
          const again = (await q.query('SELECT id FROM employee_leave WHERE legal_entity_id = $1 AND idempotency_key = $2', [entityId, body.idempotencyKey])).rows[0];
          if (again) return { status: 200, id: again.id as string };
          await checkLeave(q, entityId, body.employeeId, body, null);
          const made = (await q.query(
            `INSERT INTO employee_leave (tenant_id, legal_entity_id, employee_id, leave_type, start_date, end_date, days, note, idempotency_key, created_by)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id`,
            [tenantId, entityId, body.employeeId, body.leaveType, body.startDate, body.endDate, body.days, body.note || null, body.idempotencyKey, userId]
          )).rows[0] as { id: string };
          return { status: 201, id: made.id };
        });
        return reply.code(outcome.status).send(await readLeave(entityId, outcome.id));
      } catch (error) {
        return refuse(reply, error);
      }
    });

  // Changing a request waiting for a decision: whoever changes it last cannot approve it.
  fastify.put('/entities/:entityId/employee-leave/:leaveId', { schema: { body: ChangeSchema, response: { 200: LeaveOut } }, preHandler: [requireEntityContext, requirePermission(LEAVE_MANAGE)] },
    async (request: FastifyRequest, reply: FastifyReply) => {
      const { entityId, leaveId } = parseRequest(LeaveParams, request.params, 'params');
      const body = (request.body as z.output<typeof ChangeSchema>);
      const { userId } = request.tenantContext!;
      try {
        await fastify.pg.transaction(async (client) => {
          const q = client as unknown as Queryable;
          const row = await lockLeave(q, entityId, leaveId, ['DRAFT']);
          await q.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [`employee-leave:${entityId}:${String(row.employee_id)}`]);
          await checkLeave(q, entityId, String(row.employee_id), body, leaveId);
          await q.query(
            `UPDATE employee_leave SET leave_type = $2, start_date = $3, end_date = $4, days = $5, note = $6, last_edited_by = $7, last_edited_at = now() WHERE id = $1`,
            [leaveId, body.leaveType, body.startDate, body.endDate, body.days, body.note || null, userId]
          );
        });
        return reply.send(await readLeave(entityId, leaveId));
      } catch (error) {
        return refuse(reply, error);
      }
    });

  for (const step of ['approve', 'reject'] as const) {
    fastify.post(`/entities/:entityId/employee-leave/:leaveId/${step}`, { schema: { body: orEmptyBody(DecisionSchema), response: { 200: LeaveOut } }, preHandler: [requireEntityContext, requirePermission(LEAVE_APPROVE)] },
      async (request: FastifyRequest, reply: FastifyReply) => {
        const { entityId, leaveId } = parseRequest(LeaveParams, request.params, 'params');
        const body = (request.body as z.output<typeof DecisionSchema>);
        const { userId } = request.tenantContext!;
        try {
          await fastify.pg.transaction(async (client) => {
            const q = client as unknown as Queryable;
            const row = await lockLeave(q, entityId, leaveId, ['DRAFT']);
            if (row.created_by === userId || row.last_edited_by === userId || (row.edited_by_all as string[]).includes(userId)) {
              throw new Refusal(403, refusal('sod_own_employee_leave', 'You recorded or changed this leave request, so someone else must decide it'));
            }
            await q.query(`UPDATE employee_leave SET status = $2, decided_by = $3, decided_at = now(), decision_note = $4 WHERE id = $1`,
              [leaveId, step === 'approve' ? 'APPROVED' : 'REJECTED', userId, body.note || null]);
          });
          return reply.send(await readLeave(entityId, leaveId));
        } catch (error) {
          return refuse(reply, error);
        }
      });
  }

  // Withdrawing a request, or approved leave not taken after all.
  fastify.post('/entities/:entityId/employee-leave/:leaveId/cancel', { schema: { response: { 200: LeaveOut } }, preHandler: [requireEntityContext, requirePermission(LEAVE_MANAGE)] },
    async (request: FastifyRequest, reply: FastifyReply) => {
      const { entityId, leaveId } = parseRequest(LeaveParams, request.params, 'params');
      try {
        await fastify.pg.transaction(async (client) => {
          const q = client as unknown as Queryable;
          await lockLeave(q, entityId, leaveId, ['DRAFT', 'APPROVED']);
          await q.query(`UPDATE employee_leave SET status = 'CANCELLED' WHERE id = $1`, [leaveId]);
        });
        return reply.send(await readLeave(entityId, leaveId));
      } catch (error) {
        return refuse(reply, error);
      }
    });
}
