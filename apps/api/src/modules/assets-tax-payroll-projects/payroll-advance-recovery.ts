/**
 * Recovering employees' open advances through payroll (migration 20261224150000). On a draft run the
 * preparer lists, per employee, how much of which of their paid advances comes out of their net pay
 * (PUT …/payroll-runs/:runId/advance-recoveries, replacing the list). The amounts are typed in.
 *
 * Checked when set, when the run is submitted and again, with the advances locked, when it is
 * approved: each advance is the employee's, paid and not used up, with that much still open; the
 * employee is on the run; and what is recovered from an employee is not more than their net pay.
 * Approving credits net pay payable with only what is left to pay and each advance's account
 * (tagged with the employee) with what was recovered, and records each recovery against its advance as
 * money handed back (employee_advance_return with the run), so it counts towards using it up.
 */
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { Money } from '@impact-erp/domain';
import { decimal } from '../../utils/decimal.js';
import { requireEntityContext } from '../../middleware/tenant-context.js';
import { requirePermission } from '../../middleware/auth.js';
import { refusal } from '../../utils/refusal.js';
import { RunDetailOut } from './payroll-schemas.js';
import { Refusal, type PostingLine } from '../ar-ap-cash/document-posting.js';
import { SEES_PAY } from '../../services/field-access.js';

type Queryable = { query: (text: string, params?: unknown[]) => Promise<{ rows: unknown[] }> };
type Checked = RecoveryRow & { legal_entity_id: string; advance_employee_id: string; status: string; open: string; net_pay: string | null };

const RecoveriesSchema = z.object({
  recoveries: z.array(z.object({ employeeId: z.string().uuid(), advanceId: z.string().uuid(), amount: decimal('positive') })).max(5000),
});

export type RecoveryRow = {
  employee_id: string; advance_id: string; amount: string; advance_number: string; advance_account_id: string; employee_name: string;
};

/** The run's recoveries, each with its advance; refuses the first that does not hold. */
export async function checkedRecoveries(db: Queryable, entityId: string, runId: string, lock = false): Promise<RecoveryRow[]> {
  const rows = (await db.query(
    `SELECT x.employee_id, x.advance_id, x.amount::text AS amount, d.advance_number, d.advance_account_id, d.legal_entity_id,
            d.employee_id AS advance_employee_id, d.status, (d.amount - d.settled_amount - d.returned_amount)::text AS open,
            e.first_name || ' ' || e.last_name AS employee_name, l.net_pay::text AS net_pay
     FROM payroll_advance_recovery x
     JOIN employee_advance d ON d.id = x.advance_id
     JOIN payroll_employee e ON e.id = x.employee_id
     LEFT JOIN payroll_line l ON l.run_id = x.run_id AND l.employee_id = x.employee_id
     WHERE x.run_id = $1
     ORDER BY e.employee_number, d.advance_number
     ${lock ? 'FOR UPDATE OF d' : ''}`,
    [runId]
  )).rows as Checked[];
  const byEmployee = new Map<string, { name: string; net: string; total: ReturnType<typeof Money.fromString> }>();
  for (const r of rows) {
    if (r.legal_entity_id !== entityId || r.advance_employee_id !== r.employee_id || r.status !== 'PAID') {
      throw new Refusal(400, refusal('payroll_recovery_advance_not_open', `${r.advance_number} is not an open advance paid to ${r.employee_name}`,
        { number: r.advance_number, name: r.employee_name }));
    }
    if (Money.gt(r.amount, r.open)) {
      throw new Refusal(400, refusal('payroll_recovery_exceeds_open', `${r.advance_number} has ${Money.toString(Money.fromString(r.open))} open`,
        { number: r.advance_number, open: Money.toString(Money.fromString(r.open)) }));
    }
    if (r.net_pay === null) {
      throw new Refusal(400, refusal('payroll_recovery_not_on_run', `${r.employee_name} is not on the run`, { name: r.employee_name }));
    }
    const seen = byEmployee.get(r.employee_id) ?? { name: r.employee_name, net: r.net_pay, total: Money.fromString('0') };
    seen.total = Money.add(seen.total, r.amount);
    byEmployee.set(r.employee_id, seen);
  }
  for (const e of byEmployee.values()) {
    if (Money.gt(e.total, e.net)) {
      throw new Refusal(400, refusal('payroll_recovery_exceeds_net', `${Money.toString(e.total)} recovered from ${e.name} is more than their net pay ${Money.toString(Money.fromString(e.net))}`,
        { name: e.name, recovery: Money.toString(e.total), net: Money.toString(Money.fromString(e.net)) }));
    }
  }
  return rows;
}

/** The run's journal lines for the recoveries: each advance's account credited, tagged with the employee. */
export const recoveryJournalLines = (rows: RecoveryRow[]): PostingLine[] =>
  rows.map((r) => ({ accountId: r.advance_account_id, side: 'credit' as const, txn: r.amount, func: r.amount, employeeId: r.employee_id }));

/** On approval: each recovery recorded against its advance as money handed back; an advance fully accounted for is used up. */
export async function settleRecoveries(db: Queryable, tenantId: string, runId: string, userId: string, rows: RecoveryRow[]) {
  for (const r of rows) {
    await db.query(
      'INSERT INTO employee_advance_return (tenant_id, advance_id, payroll_run_id, amount, created_by) VALUES ($1, $2, $3, $4, $5)',
      [tenantId, r.advance_id, runId, r.amount, userId]
    );
    await db.query(
      `UPDATE employee_advance SET returned_amount = returned_amount + $2,
         status = CASE WHEN settled_amount + returned_amount + $2 = amount THEN 'SETTLED' ELSE status END, version = version + 1 WHERE id = $1`,
      [r.advance_id, r.amount]
    );
  }
}

/**
 * What the run owes each employee once it is approved: their net pay less what is recovered for their
 * advances. Net pay payable is credited (and, when paid, debited) one line per employee, tagged with them,
 * so the employee's balance and statement show their pay owed until it is paid.
 */
export async function netPayByEmployee(db: Queryable, runId: string): Promise<Array<{ employeeId: string; amount: string }>> {
  const rows = (await db.query(
    `SELECT l.employee_id, (l.net_pay - COALESCE((SELECT SUM(x.amount) FROM payroll_advance_recovery x WHERE x.run_id = l.run_id AND x.employee_id = l.employee_id), 0))::text AS amount
     FROM payroll_line l JOIN payroll_employee e ON e.id = l.employee_id WHERE l.run_id = $1 ORDER BY e.employee_number`,
    [runId]
  )).rows as Array<{ employee_id: string; amount: string }>;
  return rows.filter((r) => Money.isPositive(r.amount)).map((r) => ({ employeeId: r.employee_id, amount: Money.toString(Money.fromString(r.amount)) }));
}

/** Each employee's recoveries on a run, for its lines and payslips. */
export async function recoveriesByEmployee(db: Queryable, runId: string) {
  const rows = (await db.query(
    `SELECT x.employee_id, x.advance_id, d.advance_number, x.amount::text AS amount
     FROM payroll_advance_recovery x JOIN employee_advance d ON d.id = x.advance_id WHERE x.run_id = $1 ORDER BY d.advance_number`,
    [runId]
  )).rows as Array<{ employee_id: string; advance_id: string; advance_number: string; amount: string }>;
  const map = new Map<string, Array<{ advanceId: string; advanceNumber: string; amount: string }>>();
  for (const r of rows) map.set(r.employee_id, [...(map.get(r.employee_id) ?? []), { advanceId: r.advance_id, advanceNumber: r.advance_number, amount: r.amount }]);
  return map;
}

export async function payrollRecoveryRoutes(fastify: FastifyInstance, lockDraft: (entityId: string, runId: string, userId: string) => Promise<unknown>,
  answer: (reply: FastifyReply, entityId: string, runId: string, work: () => Promise<unknown>) => Promise<unknown>) {
  const pg = fastify.pg as unknown as Queryable;
  fastify.put<{ Params: { entityId: string; runId: string } }>(
    '/entities/:entityId/payroll-runs/:runId/advance-recoveries',
    { schema: { body: RecoveriesSchema, response: { 200: RunDetailOut } }, preHandler: [requireEntityContext, requirePermission('payroll.run.create'), requirePermission(SEES_PAY)] },
    async (request: FastifyRequest<{ Params: { entityId: string; runId: string } }>, reply) => {
      const { entityId, runId } = request.params;
      const body = (request.body as z.output<typeof RecoveriesSchema>);
      const { tenantId, userId } = request.tenantContext!;
      return answer(reply, entityId, runId, async () => {
        await lockDraft(entityId, runId, userId);
        const ids = body.recoveries.map((r) => r.advanceId);
        if (new Set(ids).size !== ids.length) throw new Refusal(400, refusal('payroll_recovery_twice', 'An advance is listed more than once'));
        await pg.query('DELETE FROM payroll_advance_recovery WHERE run_id = $1', [runId]);
        for (const r of body.recoveries) {
          await pg.query(
            'INSERT INTO payroll_advance_recovery (tenant_id, run_id, employee_id, advance_id, amount, created_by) VALUES ($1, $2, $3, $4, $5, $6)',
            [tenantId, runId, r.employeeId, r.advanceId, Money.toString(Money.round(r.amount)), userId]
          );
        }
        await checkedRecoveries(pg, entityId, runId);
        await pg.query(
          `UPDATE payroll_run SET advance_recovery_total = (SELECT COALESCE(SUM(amount), 0) FROM payroll_advance_recovery WHERE run_id = $1), updated_at = now() WHERE id = $1`,
          [runId]
        );
      });
    }
  );
}
