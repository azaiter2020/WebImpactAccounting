/**
 * What each employee owes the company and what the company owes them, read from posted journal lines
 * tagged with the employee: advances paid out (an asset), expense claims approved and not paid back (a
 * liability), what they handed back, net pay of approved payroll runs not yet paid (runs approved since
 * net pay is credited per employee), and any manual journal line tagged with them.
 *
 * Balances: per employee, the asset side (debits less credits on ASSET accounts: what they owe), the
 * liability side (credits less debits on LIABILITY accounts: what is owed to them) and any other
 * account, as at a day. Statement: one employee's lines between two days, with the balance brought
 * forward and a running balance (debits positive: in the employee's debt).
 *
 * Net pay is left out for users without payroll access (pay-privacy.ts), and the answer says so.
 * Registered inside arApCashRoutes, so its authentication hook applies.
 */
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { Money } from '@impact-erp/domain';
import { requireAnyPermission } from '../../middleware/auth.js';
import { requireEntityContext } from '../../middleware/tenant-context.js';
import { parseRequest, isoDate } from '../../utils/request-validation.js';
import { refusal } from '../../utils/refusal.js';
import { EmployeeBalancesOut, EmployeeStatementOut, LedgerRefused } from './ledger-schemas.js';
import { netPayAccountsSql, seesPay } from '../assets-tax-payroll-projects/pay-privacy.js';
import { CLAIM_APPROVE, CLAIM_CREATE, CLAIM_PAY } from './expense-claims.js';

const READ = [CLAIM_CREATE, CLAIM_APPROVE, CLAIM_PAY, 'ap.invoice.read'];
const DateText = isoDate;
const EntityParams = z.object({ entityId: z.string().uuid() });
const EmployeeParams = EntityParams.extend({ employeeId: z.string().uuid() });
const BalancesQuery = z.object({ asOf: DateText.optional() });
const StatementQuery = z.object({ from: DateText.optional(), to: DateText.optional() });

export async function employeeBalanceRoutes(fastify: FastifyInstance): Promise<void> {
  const guard = { preHandler: [requireEntityContext, requireAnyPermission(...READ)] };

  fastify.get('/entities/:entityId/employee-balances', { ...guard, schema: { querystring: BalancesQuery, response: { 200: EmployeeBalancesOut } } }, async (request: FastifyRequest) => {
    const { entityId } = parseRequest(EntityParams, request.params, 'params');
    const { asOf } = parseRequest(BalancesQuery, request.query ?? {}, 'query');
    const pay = seesPay(request.user);
    const rows = (await fastify.pg.query(
      `SELECT e.id, e.employee_number, e.first_name, e.last_name, e.name_ar, e.employment_status,
              COALESCE(SUM(l.debit_func - l.credit_func) FILTER (WHERE a.account_type = 'ASSET'), 0)::numeric(19,4)::text AS owes,
              COALESCE(SUM(l.credit_func - l.debit_func) FILTER (WHERE a.account_type = 'LIABILITY'), 0)::numeric(19,4)::text AS owed,
              COALESCE(SUM(l.debit_func - l.credit_func) FILTER (WHERE a.account_type NOT IN ('ASSET', 'LIABILITY')), 0)::numeric(19,4)::text AS other,
              COALESCE(SUM(l.debit_func - l.credit_func), 0)::numeric(19,4)::text AS net,
              max(j.accounting_date)::text AS last_day
       FROM journal_line l
       JOIN journal_header j ON j.id = l.journal_id
       JOIN account a ON a.id = l.account_id
       JOIN payroll_employee e ON e.id = l.employee_id
       WHERE j.legal_entity_id = $1 AND j.posted_at IS NOT NULL AND ($2::date IS NULL OR j.accounting_date <= $2::date)
         AND ($3::boolean OR l.account_id NOT IN ${netPayAccountsSql('$1')})
       GROUP BY e.id
       HAVING SUM(l.debit_func - l.credit_func) <> 0
           OR COALESCE(SUM(l.debit_func - l.credit_func) FILTER (WHERE a.account_type = 'ASSET'), 0) <> 0
           OR COALESCE(SUM(l.credit_func - l.debit_func) FILTER (WHERE a.account_type = 'LIABILITY'), 0) <> 0
       ORDER BY e.employee_number`,
      [entityId, asOf ?? null, pay]
    )).rows;
    const employees = rows.map((r) => ({
      id: r.id, number: r.employee_number, name: `${r.first_name} ${r.last_name}`, nameAr: r.name_ar ?? null, active: r.employment_status === 'ACTIVE',
      owes: r.owes, owed: r.owed, other: r.other, net: r.net, lastDay: r.last_day,
    }));
    const sum = (k: 'owes' | 'owed' | 'net') => Money.toString(employees.reduce((s, e) => Money.add(s, e[k]), Money.fromString('0')));
    return { asOf: asOf ?? null, employees, totals: { owes: sum('owes'), owed: sum('owed'), net: sum('net') }, payHidden: !pay };
  });

  fastify.get('/entities/:entityId/employee-balances/:employeeId', { ...guard, schema: { querystring: StatementQuery, response: { 200: EmployeeStatementOut, ...LedgerRefused } } }, async (request, reply) => {
    const { entityId, employeeId } = parseRequest(EmployeeParams, request.params, 'params');
    const { from, to } = parseRequest(StatementQuery, request.query ?? {}, 'query');
    if (from && to && from > to) return reply.code(400).send(refusal('validation_date_range', 'The start date is after the end date', { from, to }));
    const employee = (await fastify.pg.query(
      'SELECT id, employee_number, first_name, last_name, name_ar FROM payroll_employee WHERE id = $1 AND legal_entity_id = $2', [employeeId, entityId]
    )).rows[0];
    if (!employee) return reply.code(404).send(refusal('payroll_employee_not_found', 'Employee not found'));
    const pay = seesPay(request.user);
    // Reversed journals too: the reversal counts, so what it reverses must.
    const posted = `j.legal_entity_id = $1 AND j.posted_at IS NOT NULL AND l.employee_id = $2
         ${pay ? '' : `AND l.account_id NOT IN ${netPayAccountsSql('$1')}`}`;
    const forward = (await fastify.pg.query(
      `SELECT COALESCE(SUM(l.debit_func - l.credit_func), 0)::numeric(19,4)::text AS b FROM journal_line l JOIN journal_header j ON j.id = l.journal_id
       WHERE ${posted} AND $3::date IS NOT NULL AND j.accounting_date < $3::date`, [entityId, employeeId, from ?? null]
    )).rows[0].b as string;
    const lines = (await fastify.pg.query(
      `SELECT j.id AS journal_id, j.journal_number, j.accounting_date::text AS day, j.source, COALESCE(l.description, j.description) AS description,
              a.code, a.name_en, a.name_ar, a.account_type, l.debit_func::text AS debit, l.credit_func::text AS credit
       FROM journal_line l JOIN journal_header j ON j.id = l.journal_id JOIN account a ON a.id = l.account_id
       WHERE ${posted} AND ($3::date IS NULL OR j.accounting_date >= $3::date) AND ($4::date IS NULL OR j.accounting_date <= $4::date)
       ORDER BY j.accounting_date, j.posted_at, j.journal_number, l.line_number
       LIMIT 5000`,
      [entityId, employeeId, from ?? null, to ?? null]
    )).rows;
    let running = Money.fromString(forward);
    return {
      employee: { id: employee.id, number: employee.employee_number, name: `${employee.first_name} ${employee.last_name}`, nameAr: employee.name_ar ?? null },
      from: from ?? null, to: to ?? null, broughtForward: forward,
      lines: lines.map((l) => {
        running = Money.add(running, Money.sub(l.debit, l.credit));
        return {
          journalId: l.journal_id, journalNumber: l.journal_number, date: l.day, source: l.source, description: l.description,
          account: { code: l.code, nameEn: l.name_en, nameAr: l.name_ar, type: l.account_type }, debit: l.debit, credit: l.credit, balance: Money.toString(running),
        };
      }),
      closing: Money.toString(running),
      payHidden: !pay,
    };
  });
}
