import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { Money } from '@impact-erp/domain';
import { decimal } from '../../utils/decimal.js';
import { requirePermission } from '../../middleware/auth.js';
import { requireEntityContext } from '../../middleware/tenant-context.js';
import { lockIdempotencyKey } from '../../services/idempotency.js';
import { refusal } from '../../utils/refusal.js';
import { ELEMENT_CALCULATIONS, ELEMENT_KINDS, elementProblem, type EmployeeElement, type PayElement } from './payroll-calc.js';
import { AssignmentOut, ElementListOut, ElementOut, EmployeeDetailOut, EmployeeOut } from './payroll-schemas.js';
import { isoDate } from '../../utils/request-validation.js';
import type { Queryable } from '../../plugins/queryable.js';
import { fieldRefusal } from '../../services/field-access.js';

/**
 * The payroll set-up: pay items (earnings, deductions, employer contributions),
 * the items each employee has, and changing or ending an employee's contract
 * (migration 20261220150000). Reading needs payroll.run.read; items need
 * payroll.element.manage, employees payroll.employee.manage.
 */

const dateSchema = isoDate;
const rateSchema = decimal('nonnegative').refine((v) => !Money.gt(v, 100), { message: 'A rate is a percentage between 0 and 100' });
const BracketSchema = z.object({ upTo: decimal('positive').nullable(), rate: rateSchema });

const ElementFields = {
  name: z.string().trim().min(1).max(200),
  nameAr: z.string().trim().max(200).nullable().optional(),
  kind: z.enum(ELEMENT_KINDS),
  calculation: z.enum(ELEMENT_CALCULATIONS),
  amount: decimal('nonnegative').default('0'),
  rate: rateSchema.default('0'),
  ceiling: decimal('positive').nullable().optional(),
  brackets: z.array(BracketSchema).max(20).default([]),
  preTax: z.boolean().default(false),
  taxable: z.boolean().default(true),
  inGrossBase: z.boolean().default(true),
  roundUpTo: decimal('positive').nullable().optional(),
  appliesToAll: z.boolean().default(false),
  sortOrder: z.number().int().min(0).max(9999).default(0),
};
const ElementCreate = z.object({ code: z.string().trim().min(1).max(50), ...ElementFields });
const ElementUpdate = z.object({
  name: ElementFields.name.optional(), nameAr: ElementFields.nameAr, amount: decimal('nonnegative').optional(), rate: rateSchema.optional(),
  ceiling: ElementFields.ceiling, brackets: z.array(BracketSchema).max(20).optional(), preTax: z.boolean().optional(),
  taxable: z.boolean().optional(), inGrossBase: z.boolean().optional(), roundUpTo: ElementFields.roundUpTo,
  /** Only cleared: the company has checked an item loaded from public sources and accepts it. */
  source: z.null().optional(),
  appliesToAll: z.boolean().optional(), sortOrder: z.number().int().min(0).max(9999).optional(), isActive: z.boolean().optional(),
}).strict();

const EmployeeUpdate = z.object({
  firstName: z.string().trim().min(1).max(100).optional(),
  lastName: z.string().trim().min(1).max(100).optional(),
  nameAr: z.string().trim().max(200).nullable().optional(),
  jobTitle: z.string().trim().max(200).nullable().optional(),
  grossSalary: decimal('nonnegative').optional(),
  contractEndDate: dateSchema.nullable().optional(),
  socialSecurityNumber: z.string().max(100).nullable().optional(),
  bankAccountRef: z.string().max(100).nullable().optional(),
}).strict();
const Termination = z.object({ endDate: dateSchema, reason: z.string().trim().min(1).max(500) });
const Assignment = z.object({
  amount: decimal('nonnegative').nullable().optional(),
  rate: rateSchema.nullable().optional(),
  excluded: z.boolean().default(false),
});

type Req<P> = FastifyRequest<{ Params: P }>;

const ELEMENT_COLUMNS = `id, code, name, name_ar, kind, calculation, amount::text AS amount, rate::text AS rate, ceiling::text AS ceiling,
  brackets, pre_tax, taxable, in_gross_base, round_up_to::text AS round_up_to, source, applies_to_all, is_active, sort_order`;

type ElementRow = {
  id: string; code: string; name: string; name_ar: string | null; kind: PayElement['kind']; calculation: PayElement['calculation'];
  amount: string; rate: string; ceiling: string | null; brackets: Array<{ upTo: string | null; rate: string }> | null;
  pre_tax: boolean; taxable: boolean; in_gross_base: boolean; round_up_to: string | null; source: string | null; applies_to_all: boolean; is_active: boolean; sort_order: number;
};

export function elementBody(r: ElementRow) {
  return {
    id: r.id, code: r.code, name: r.name, nameAr: r.name_ar ?? null,
    kind: r.kind, calculation: r.calculation, amount: r.amount, rate: r.rate, ceiling: r.ceiling ?? null,
    brackets: r.brackets ?? [], preTax: r.pre_tax, taxable: r.taxable, inGrossBase: r.in_gross_base, roundUpTo: r.round_up_to ?? null, source: r.source ?? null,
    appliesToAll: r.applies_to_all, isActive: r.is_active, sortOrder: r.sort_order,
  };
}

export const EMPLOYEE_COLUMNS = `id, employee_number, first_name, last_name, name_ar, job_title, employment_status,
  contract_start_date::text AS contract_start_date, contract_end_date::text AS contract_end_date, gross_salary::text AS gross_salary,
  termination_reason, social_security_number, bank_account_ref`;

/** The items an employee is paid with on a date: active items given to them, and those that apply to all unless they are excluded. */
export async function employeeItems(pg: Queryable, entityId: string, employeeIds: string[]): Promise<Map<string, EmployeeElement[]>> {
  const elements = (await pg.query(`SELECT ${ELEMENT_COLUMNS} FROM payroll_element WHERE legal_entity_id = $1 AND is_active`, [entityId])).rows;
  const assigned = (await pg.query(
    `SELECT employee_id, element_id, amount::text AS amount, rate::text AS rate, excluded
     FROM payroll_employee_element WHERE employee_id = ANY($1::uuid[])`, [employeeIds]
  )).rows as Array<{ employee_id: string; element_id: string; amount: string | null; rate: string | null; excluded: boolean }>;
  const ownOf = new Map<string, Map<string, (typeof assigned)[number]>>();
  for (const a of assigned) ownOf.set(a.employee_id, (ownOf.get(a.employee_id) ?? new Map()).set(a.element_id, a));
  const out = new Map<string, EmployeeElement[]>();
  for (const employeeId of employeeIds) {
    const own = ownOf.get(employeeId) ?? new Map<string, (typeof assigned)[number]>();
    const items: EmployeeElement[] = [];
    for (const e of elements) {
      const a = own.get(e.id);
      if (a?.excluded || (!a && !e.applies_to_all)) continue;
      const body = elementBody(e);
      items.push({
        id: body.id, code: body.code, name: body.name, nameAr: body.nameAr, kind: body.kind, calculation: body.calculation,
        amount: body.amount, rate: body.rate, ceiling: body.ceiling, brackets: body.brackets, preTax: body.preTax, sortOrder: body.sortOrder,
        taxable: body.taxable, inGrossBase: body.inGrossBase, roundUpTo: body.roundUpTo,
        ownAmount: a?.amount ?? null, ownRate: a?.rate ?? null,
      } satisfies EmployeeElement);
    }
    out.set(employeeId, items);
  }
  return out;
}

export async function payrollSetupRoutes(fastify: FastifyInstance) {
  const pg = fastify.pg as unknown as Queryable;
  const read = [requireEntityContext, requirePermission('payroll.run.read')];
  const manageElements = [requireEntityContext, requirePermission('payroll.element.manage')];
  const manageEmployees = [requireEntityContext, requirePermission('payroll.employee.manage')];
  /** What one employee's pay items are: their own amounts and rates. */
  const changePay = [...manageElements, requirePermission('payroll.employee.pay_update')];

  const findElement = async (entityId: string, id: string) =>
    (await pg.query(`SELECT ${ELEMENT_COLUMNS} FROM payroll_element WHERE id = $1 AND legal_entity_id = $2`, [id, entityId])).rows[0];
  const findEmployee = async (entityId: string, id: string) =>
    (await pg.query(`SELECT ${EMPLOYEE_COLUMNS} FROM payroll_employee WHERE id = $1 AND legal_entity_id = $2`, [id, entityId])).rows[0];

  fastify.get<{ Params: { entityId: string } }>('/entities/:entityId/payroll-elements', { schema: { response: { 200: ElementListOut } }, preHandler: read }, async (request: Req<{ entityId: string }>) => {
    const rows = (await pg.query(`SELECT ${ELEMENT_COLUMNS} FROM payroll_element WHERE legal_entity_id = $1 ORDER BY kind, sort_order, code`, [request.params.entityId])).rows;
    return { elements: rows.map(elementBody) };
  });

  fastify.post<{ Params: { entityId: string } }>('/entities/:entityId/payroll-elements', { schema: { body: ElementCreate, response: { 201: ElementOut } }, preHandler: manageElements }, async (request: Req<{ entityId: string }>, reply) => {
    const { entityId } = request.params;
    const body = (request.body as z.output<typeof ElementCreate>);
    const problem = elementProblem(body);
    if (problem) return reply.code(400).send(refusal(problem.code, problem.problem));
    const created = await fastify.pg.transaction(async () => {
      await lockIdempotencyKey(fastify.pg, 'payroll-element', entityId, body.code.toUpperCase());
      if ((await pg.query('SELECT 1 FROM payroll_element WHERE legal_entity_id = $1 AND upper(code) = upper($2)', [entityId, body.code])).rows.length) return null;
      return (await pg.query(
        `INSERT INTO payroll_element (tenant_id, legal_entity_id, code, name, name_ar, kind, calculation, amount, rate, ceiling, brackets,
           pre_tax, applies_to_all, sort_order, created_by, taxable, round_up_to, in_gross_base)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18) RETURNING ${ELEMENT_COLUMNS}`,
        [request.tenantContext!.tenantId, entityId, body.code, body.name, body.nameAr ?? null, body.kind, body.calculation, body.amount, body.rate,
          body.ceiling ?? null, JSON.stringify(body.brackets), body.preTax, body.appliesToAll, body.sortOrder, request.tenantContext!.userId,
          body.taxable, body.roundUpTo ?? null, body.inGrossBase]
      )).rows[0];
    });
    if (!created) return reply.code(409).send(refusal('payroll_element_code_used', `Pay item ${body.code} already exists`, { code: body.code }));
    return reply.code(201).send(elementBody(created));
  });

  fastify.patch<{ Params: { entityId: string; elementId: string } }>('/entities/:entityId/payroll-elements/:elementId', { schema: { body: ElementUpdate, response: { 200: ElementOut } }, preHandler: changePay }, async (request: Req<{ entityId: string; elementId: string }>, reply) => {
    const { entityId, elementId } = request.params;
    const body = (request.body as z.output<typeof ElementUpdate>);
    const current = await findElement(entityId, elementId);
    if (!current) return reply.code(404).send(refusal('payroll_element_not_found', 'Pay item not found'));
    const was = elementBody(current);
    const next = { ...was, ...Object.fromEntries(Object.entries(body).filter(([, v]) => v !== undefined)) } as typeof was;
    // A pay item's kind and calculation never change: runs already paid name it.
    const problem = elementProblem(next);
    if (problem) return reply.code(400).send(refusal(problem.code, problem.problem));
    const row = (await pg.query(
      `UPDATE payroll_element SET name = $3, name_ar = $4, amount = $5, rate = $6, ceiling = $7, brackets = $8, pre_tax = $9,
         applies_to_all = $10, sort_order = $11, is_active = $12, taxable = $13, round_up_to = $14, source = $15, in_gross_base = $16, updated_at = now()
       WHERE id = $1 AND legal_entity_id = $2 RETURNING ${ELEMENT_COLUMNS}`,
      [elementId, entityId, next.name, next.nameAr, next.amount, next.rate, next.ceiling, JSON.stringify(next.brackets), next.preTax,
        next.appliesToAll, next.sortOrder, next.isActive, next.taxable, next.roundUpTo, next.source, next.inGrossBase]
    )).rows[0];
    return elementBody(row);
  });

  fastify.get<{ Params: { entityId: string; employeeId: string } }>('/entities/:entityId/payroll-employees/:employeeId', { schema: { response: { 200: EmployeeDetailOut } }, preHandler: read }, async (request: Req<{ entityId: string; employeeId: string }>, reply) => {
    const { entityId, employeeId } = request.params;
    const employee = await findEmployee(entityId, employeeId);
    if (!employee) return reply.code(404).send(refusal('payroll_employee_not_found', 'Employee not found'));
    const assigned = (await pg.query(
      `SELECT a.element_id, e.code, e.name, e.name_ar, e.kind, e.calculation, a.amount::text AS amount, a.rate::text AS rate, a.excluded
       FROM payroll_employee_element a JOIN payroll_element e ON e.id = a.element_id WHERE a.employee_id = $1 ORDER BY e.kind, e.sort_order, e.code`,
      [employeeId]
    )).rows;
    const items = (await employeeItems(pg, entityId, [employeeId])).get(employeeId) ?? [];
    return {
      ...employee,
      assignments: assigned.map((a) => ({
        elementId: a.element_id, code: a.code, name: a.name, nameAr: a.name_ar ?? null, kind: a.kind, calculation: a.calculation,
        amount: a.amount ?? null, rate: a.rate ?? null, excluded: a.excluded,
      })),
      /** The items a run pays this employee with now. */
      items: items.map((i) => ({ elementId: i.id, code: i.code, name: i.name, nameAr: i.nameAr, kind: i.kind })),
    };
  });

  fastify.patch<{ Params: { entityId: string; employeeId: string } }>('/entities/:entityId/payroll-employees/:employeeId', { schema: { body: EmployeeUpdate, response: { 200: EmployeeOut } }, preHandler: manageEmployees }, async (request: Req<{ entityId: string; employeeId: string }>, reply) => {
    const { entityId, employeeId } = request.params;
    const body = (request.body as z.output<typeof EmployeeUpdate>);
    const hidden = (body.grossSalary !== undefined ? fieldRefusal(request, 'pay') : null)
      ?? (body.socialSecurityNumber !== undefined || body.bankAccountRef !== undefined ? fieldRefusal(request, 'personal') : null);
    if (hidden) return reply.code(403).send(hidden);
    const pick = <T>(value: T | undefined, was: T) => (value === undefined ? was : value);
    // Read under a lock: a field not sent keeps the value another person saved a moment ago.
    const saved = await fastify.pg.transaction(async () => {
      await pg.query('SELECT 1 FROM payroll_employee WHERE id = $1 AND legal_entity_id = $2 FOR UPDATE', [employeeId, entityId]);
      const current = await findEmployee(entityId, employeeId);
      if (!current) return { status: 404, refused: refusal('payroll_employee_not_found', 'Employee not found') };
      if (current.employment_status !== 'ACTIVE') return { status: 409, refused: refusal('employee_terminated', `Employee ${current.employee_number}'s contract has ended`, { employee: current.employee_number }) };
      const end = pick(body.contractEndDate, current.contract_end_date);
      if (end && end < current.contract_start_date) return { status: 400, refused: refusal('validation_contract_dates', 'A contract cannot end before it starts') };
      return { row: (await pg.query(
        `UPDATE payroll_employee SET first_name = $3, last_name = $4, name_ar = $5, job_title = $6, gross_salary = $7, contract_end_date = $8,
           social_security_number = $9, bank_account_ref = $10, updated_at = now()
         WHERE id = $1 AND legal_entity_id = $2 RETURNING ${EMPLOYEE_COLUMNS}`,
        [employeeId, entityId, pick(body.firstName, current.first_name), pick(body.lastName, current.last_name), pick(body.nameAr, current.name_ar),
          pick(body.jobTitle, current.job_title), body.grossSalary === undefined ? current.gross_salary : Money.toString(Money.round(body.grossSalary)),
          end, pick(body.socialSecurityNumber, current.social_security_number), pick(body.bankAccountRef, current.bank_account_ref)]
      )).rows[0] };
    });
    if ('refused' in saved) return reply.code(saved.status as number).send(saved.refused);
    return saved.row;
  });

  // Ending a contract: the employee leaves runs dated after the end date.
  fastify.post<{ Params: { entityId: string; employeeId: string } }>('/entities/:entityId/payroll-employees/:employeeId/terminate', { schema: { body: Termination, response: { 200: EmployeeOut } }, preHandler: manageEmployees }, async (request: Req<{ entityId: string; employeeId: string }>, reply) => {
    const { entityId, employeeId } = request.params;
    const body = (request.body as z.output<typeof Termination>);
    const current = await findEmployee(entityId, employeeId);
    if (!current) return reply.code(404).send(refusal('payroll_employee_not_found', 'Employee not found'));
    if (current.employment_status !== 'ACTIVE') return reply.code(409).send(refusal('employee_terminated', `Employee ${current.employee_number}'s contract has ended`, { employee: current.employee_number }));
    if (body.endDate < current.contract_start_date) return reply.code(400).send(refusal('validation_contract_dates', 'A contract cannot end before it starts'));
    const paidAfter = (await pg.query(
      `SELECT r.run_number FROM payroll_line l JOIN payroll_run r ON r.id = l.run_id
       WHERE l.employee_id = $1 AND r.status = 'POSTED' AND r.payroll_date > $2::date ORDER BY r.payroll_date LIMIT 1`,
      [employeeId, body.endDate]
    )).rows[0];
    if (paidAfter) return reply.code(409).send(refusal('employee_paid_after_end', `Employee ${current.employee_number} was paid in run ${paidAfter.run_number}, after ${body.endDate}`, { employee: current.employee_number, run: paidAfter.run_number, day: body.endDate }));
    const row = (await pg.query(
      `UPDATE payroll_employee SET employment_status = 'TERMINATED', contract_end_date = $3, termination_reason = $4, updated_at = now()
       WHERE id = $1 AND legal_entity_id = $2 RETURNING ${EMPLOYEE_COLUMNS}`,
      [employeeId, entityId, body.endDate, body.reason]
    )).rows[0];
    return row;
  });

  // An item on one employee: their own amount or rate, or excluded from an item that applies to all.
  fastify.put<{ Params: { entityId: string; employeeId: string; elementId: string } }>('/entities/:entityId/payroll-employees/:employeeId/elements/:elementId', { schema: { body: Assignment, response: { 200: AssignmentOut } }, preHandler: changePay }, async (request: Req<{ entityId: string; employeeId: string; elementId: string }>, reply) => {
    const { entityId, employeeId, elementId } = request.params;
    const body = (request.body as z.output<typeof Assignment>);
    if (!(await findEmployee(entityId, employeeId))) return reply.code(404).send(refusal('payroll_employee_not_found', 'Employee not found'));
    const element = await findElement(entityId, elementId);
    if (!element) return reply.code(404).send(refusal('payroll_element_not_found', 'Pay item not found'));
    if (body.excluded && !element.applies_to_all) return reply.code(400).send(refusal('payroll_element_not_for_all', `Pay item ${element.code} is not given to everyone, so there is nothing to exclude`, { code: element.code }));
    if (body.rate !== undefined && body.rate !== null && !['PERCENT_OF_BASIC', 'PERCENT_OF_GROSS'].includes(element.calculation)) {
      return reply.code(400).send(refusal('payroll_element_no_rate', `Pay item ${element.code} is not a percentage`, { code: element.code }));
    }
    // A fixed item's own amount replaces it; a tax table's own amount is the employee's tax-free allowance (family deductions);
    // an hourly item's own amount is the hours a month the employee's basic covers (part-time).
    if (body.amount !== undefined && body.amount !== null && !['FIXED', 'BRACKETS', 'HOURLY'].includes(element.calculation)) {
      return reply.code(400).send(refusal('payroll_element_no_amount', `Pay item ${element.code} is not a fixed amount, a tax table or paid by the hour`, { code: element.code }));
    }
    if (element.calculation === 'HOURLY' && body.amount !== undefined && body.amount !== null && !Money.isPositive(body.amount)) {
      return reply.code(400).send(refusal('payroll_element_hourly_hours', 'Give the hours a month the basic salary covers', { code: element.code }));
    }
    await pg.query(
      `INSERT INTO payroll_employee_element (employee_id, element_id, tenant_id, amount, rate, excluded, updated_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7)
       ON CONFLICT (employee_id, element_id) DO UPDATE SET amount = EXCLUDED.amount, rate = EXCLUDED.rate, excluded = EXCLUDED.excluded,
         updated_by = EXCLUDED.updated_by, updated_at = now()`,
      [employeeId, elementId, request.tenantContext!.tenantId, body.amount ?? null, body.rate ?? null, body.excluded, request.tenantContext!.userId]
    );
    return reply.code(200).send({ employeeId, elementId, amount: body.amount ?? null, rate: body.rate ?? null, excluded: body.excluded });
  });

  fastify.delete<{ Params: { entityId: string; employeeId: string; elementId: string } }>('/entities/:entityId/payroll-employees/:employeeId/elements/:elementId', { preHandler: changePay }, async (request: Req<{ entityId: string; employeeId: string; elementId: string }>, reply) => {
    const { entityId, employeeId, elementId } = request.params;
    if (!(await findEmployee(entityId, employeeId))) return reply.code(404).send(refusal('payroll_employee_not_found', 'Employee not found'));
    await pg.query('DELETE FROM payroll_employee_element WHERE employee_id = $1 AND element_id = $2', [employeeId, elementId]);
    return reply.code(204).send();
  });
}

export type { PayElement };
