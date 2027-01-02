/**
 * What is still outstanding with an employee, to settle before or as they leave: the fixed assets in
 * their custody (asset-placement.ts), their advances not yet settled or cancelled, their expense claims
 * not yet paid or ended, and their balance in the ledger (lines tagged with them, as on the employee
 * statement: what they owe on asset accounts, what is owed to them on liability accounts), their leave
 * requests still waiting for a decision, and — when they have a set entitlement — the annual leave left
 * (or taken beyond it) in the year their contract ends (this year while it has no end date). Whether
 * unused leave is paid out is for the payroll officer; nothing here computes pay.
 *
 * Ending a contract does not wait for any of it (people do leave with things to settle); the screen
 * shows the list when the contract is ended, and the list stays readable afterwards.
 */
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { requireAnyPermission } from '../../middleware/auth.js';
import { requireEntityContext } from '../../middleware/tenant-context.js';
import { parseRequest } from '../../utils/request-validation.js';
import { ClearanceOut } from './payroll-schemas.js';
import { refusal } from '../../utils/refusal.js';
import { netPayAccountsSql, seesPay } from './pay-privacy.js';

const Params = z.object({ entityId: z.string().uuid(), employeeId: z.string().uuid() });
type Queryable = { query: (text: string, params?: unknown[]) => Promise<{ rows: unknown[] }> };

export async function employeeClearanceRoutes(fastify: FastifyInstance): Promise<void> {
  const db = fastify.pg as unknown as Queryable;
  const rows = async <T>(sql: string, params: unknown[]) => (await db.query(sql, params)).rows as T[];

  fastify.get('/entities/:entityId/payroll-employees/:employeeId/clearance',
    { schema: { response: { 200: ClearanceOut } }, preHandler: [requireEntityContext, requireAnyPermission('payroll.employee.manage', 'payroll.run.read')] },
    async (request: FastifyRequest, reply: FastifyReply) => {
      const { entityId, employeeId } = parseRequest(Params, request.params, 'params');
      const employee = (await rows<{ id: string; entitlement: string | null; year: number }>(
        `SELECT id, annual_leave_days::text AS entitlement, extract(year FROM COALESCE(contract_end_date, current_date))::int AS year
         FROM payroll_employee WHERE id = $1 AND legal_entity_id = $2`, [employeeId, entityId]))[0];
      if (!employee) return reply.code(404).send(refusal('payroll_employee_not_found', 'Employee not found'));

      // Each asset's latest move (even one dated ahead): held by the employee when that names them.
      const assets = await rows<{ id: string; asset_number: string; name: string; since: string }>(
        `SELECT f.id, f.asset_number, f.name, p.effective_date::text AS since
         FROM fixed_asset f
         JOIN LATERAL (SELECT custodian_id, effective_date FROM fixed_asset_placement WHERE asset_id = f.id ORDER BY effective_date DESC LIMIT 1) p ON true
         WHERE f.legal_entity_id = $1 AND p.custodian_id = $2 AND f.status <> 'DISPOSED'
         ORDER BY f.asset_number`, [entityId, employeeId]
      );
      const advances = await rows<{ id: string; advance_number: string; status: string; amount: string; open: string }>(
        `SELECT id, advance_number, status, amount::text AS amount, (amount - settled_amount - returned_amount)::numeric(19,4)::text AS open
         FROM employee_advance WHERE legal_entity_id = $1 AND employee_id = $2 AND status IN ('DRAFT', 'APPROVED', 'PAID')
         ORDER BY advance_number`, [entityId, employeeId]
      );
      const claims = await rows<{ id: string; claim_number: string; status: string; amount: string }>(
        `SELECT c.id, c.claim_number, c.status, COALESCE((SELECT SUM(amount) FROM expense_claim_line WHERE claim_id = c.id), 0)::numeric(19,4)::text AS amount
         FROM expense_claim c WHERE c.legal_entity_id = $1 AND c.employee_id = $2 AND c.status IN ('DRAFT', 'SUBMITTED', 'REJECTED', 'APPROVED')
         ORDER BY c.claim_number`, [entityId, employeeId]
      );
      const balance = (await rows<{ owes: string; owed: string }>(
        `SELECT COALESCE(SUM(l.debit_func - l.credit_func) FILTER (WHERE a.account_type = 'ASSET'), 0)::numeric(19,4)::text AS owes,
                COALESCE(SUM(l.credit_func - l.debit_func) FILTER (WHERE a.account_type = 'LIABILITY'), 0)::numeric(19,4)::text AS owed
         FROM journal_line l JOIN journal_header j ON j.id = l.journal_id JOIN account a ON a.id = l.account_id
         WHERE j.legal_entity_id = $1 AND j.posted_at IS NOT NULL AND l.employee_id = $2
           ${seesPay(request.user) ? '' : `AND l.account_id NOT IN ${netPayAccountsSql('$1')}`}`, [entityId, employeeId]
      ))[0]!;
      const waitingLeave = await rows<{ id: string; leave_type: string; start_date: string; end_date: string; days: string }>(
        `SELECT id, leave_type, start_date::text AS start_date, end_date::text AS end_date, days::text AS days
         FROM employee_leave WHERE legal_entity_id = $1 AND employee_id = $2 AND status = 'DRAFT' ORDER BY start_date`, [entityId, employeeId]
      );
      let leave: { year: number; entitlement: string; taken: string; left: string } | null = null;
      if (employee.entitlement !== null) {
        const taken = (await rows<{ taken: string }>(
          `SELECT COALESCE(SUM(days), 0)::text AS taken FROM employee_leave
           WHERE legal_entity_id = $1 AND employee_id = $2 AND leave_type = 'ANNUAL' AND status = 'APPROVED' AND extract(year FROM start_date) = $3::int`,
          [entityId, employeeId, employee.year]
        ))[0]!.taken;
        leave = { year: employee.year, entitlement: employee.entitlement, taken, left: (Math.round((Number(employee.entitlement) - Number(taken)) * 100) / 100).toFixed(2) };
      }
      const zero = (x: string) => /^-?0(\.0+)?$/.test(x);
      return {
        assets: assets.map((a) => ({ id: a.id, number: a.asset_number, name: a.name, since: a.since })),
        advances: advances.map((a) => ({ id: a.id, number: a.advance_number, status: a.status, amount: a.amount, open: a.open })),
        claims: claims.map((c) => ({ id: c.id, number: c.claim_number, status: c.status, amount: c.amount })),
        balance,
        waitingLeave: waitingLeave.map((l) => ({ id: l.id, leaveType: l.leave_type, startDate: l.start_date, endDate: l.end_date, days: l.days })),
        leave,
        clear: assets.length === 0 && advances.length === 0 && claims.length === 0 && zero(balance.owes) && zero(balance.owed)
          && waitingLeave.length === 0 && (leave === null || zero(leave.left)),
      };
    });
}
