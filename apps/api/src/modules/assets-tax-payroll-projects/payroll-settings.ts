import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { Money } from '@impact-erp/domain';
import { decimal } from '../../utils/decimal.js';
import { requirePermission } from '../../middleware/auth.js';
import { requireEntityContext } from '../../middleware/tenant-context.js';
import type { PayDetail } from './payroll-calc.js';

/**
 * A company's payroll settings (migration 20261226410000): the minimum monthly wage a
 * run compares each employee's basic pay with. Below it, the line is flagged on the
 * run, never refused: part-time work and unpaid leave are lawful reasons to pay less.
 * Reading needs payroll.run.read, changing payroll.accounts.manage. A value the company
 * types has no source; one loaded from the Lebanese pack keeps its source until typed or accepted.
 */

type Queryable = { query: (sql: string, params?: unknown[]) => Promise<{ rows: Array<Record<string, unknown>> }> };
type Req = FastifyRequest<{ Params: { entityId: string } }> & { tenantContext?: { tenantId: string; userId: string } };

export type PayrollSettings = { minimumMonthlyWage: string | null; source: string | null };
const SettingsOut = z.object({ minimumMonthlyWage: z.string().nullable(), source: z.string().nullable() });

const SettingsBody = z.object({
  /** In the company's currency; null: no check. Saving clears the source: the company now owns the value. */
  minimumMonthlyWage: decimal('nonnegative').nullable(),
}).strict();

export async function readPayrollSettings(pg: Queryable, entityId: string): Promise<PayrollSettings> {
  const row = (await pg.query(
    'SELECT minimum_monthly_wage::text AS minimum, source FROM payroll_settings WHERE legal_entity_id = $1', [entityId]
  )).rows[0] as { minimum: string | null; source: string | null } | undefined;
  return { minimumMonthlyWage: row?.minimum ?? null, source: row?.source ?? null };
}

export async function savePayrollSettings(
  pg: Queryable, entityId: string, tenantId: string, userId: string, minimum: string | null, source: string | null,
): Promise<PayrollSettings> {
  await pg.query(
    `INSERT INTO payroll_settings (legal_entity_id, tenant_id, minimum_monthly_wage, source, updated_by)
     VALUES ($1,$2,$3,$4,$5)
     ON CONFLICT (legal_entity_id) DO UPDATE SET minimum_monthly_wage = EXCLUDED.minimum_monthly_wage,
       source = EXCLUDED.source, updated_by = EXCLUDED.updated_by, updated_at = now()`,
    [entityId, tenantId, minimum === null ? null : Money.toString(Money.round(minimum)), source, userId]
  );
  return readPayrollSettings(pg, entityId);
}

/**
 * The basic pay a run line is compared with: the BASIC item of a worked-out line (as typed over, if it was),
 * else the gross pay typed in. Null when the line has nothing to compare.
 */
export function lineBasicPay(line: { calculated: boolean; items: PayDetail[]; grossPay: string }): string | null {
  if (!line.calculated) return line.grossPay;
  return line.items.find((i) => i.kind === 'BASIC')?.amount ?? null;
}

/** The minimum a line's basic pay falls below, or null when it does not (or there is no minimum). */
export function belowMinimumWage(basic: string | null, minimum: string | null): string | null {
  if (minimum === null || basic === null || !Money.isPositive(minimum)) return null;
  return Money.lt(basic, minimum) ? minimum : null;
}

export async function payrollSettingsRoutes(fastify: FastifyInstance) {
  const pg = fastify.pg as unknown as Queryable;

  fastify.get<{ Params: { entityId: string } }>('/entities/:entityId/payroll-settings', {
    schema: { response: { 200: SettingsOut } },
    preHandler: [requireEntityContext, requirePermission('payroll.run.read')],
  }, async (request: Req) => readPayrollSettings(pg, request.params.entityId));

  fastify.put<{ Params: { entityId: string } }>('/entities/:entityId/payroll-settings', {
    schema: { body: SettingsBody, response: { 200: SettingsOut } },
    preHandler: [requireEntityContext, requirePermission('payroll.accounts.manage')],
  }, async (request: Req) => {
    const body = request.body as z.output<typeof SettingsBody>;
    const { tenantId, userId } = request.tenantContext!;
    return savePayrollSettings(pg, request.params.entityId, tenantId, userId, body.minimumMonthlyWage, null);
  });
}
