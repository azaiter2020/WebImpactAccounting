import type { FastifyRequest } from 'fastify';
import { refusal, type Refusal } from '../utils/refusal.js';

/**
 * Sensitive fields, each behind a permission of its own on top of the one that opens the record
 * (docs/phase-0/02_DOMAIN_MODEL.md, Employee: "Field-level permissions for sensitive data"). Someone
 * without the permission gets the record with these fields empty (null), on every route listed, whoever
 * wrote the query behind it: hideFields runs on each answer before it is written. Changing such a field
 * is refused (mayChange). Answers that are nothing but these figures (payslips, stock valuation) ask for
 * the permission instead. The audit trail's before and after states are treated the same way.
 *
 * Journals are not covered: whoever may read the ledger sees what was posted, except whose net pay a
 * line is (pay-privacy.ts).
 */
export const SEES_COST = 'inventory.item.cost_read';
export const SEES_CREDIT = 'ar.customer.credit_read';
export const SEES_BANK = 'ap.supplier.bank_read';
export const SEES_PAY = 'payroll.employee.pay_read';
export const SEES_PERSONAL = 'payroll.employee.personal_read';

interface FieldGroup {
  permission: string;
  /** The fields' names in answers. */
  keys: ReadonlySet<string>;
  /** The same fields' names in the database, as the audit trail stores them: [record type, columns]. */
  audited: ReadonlyArray<readonly [subjectType: RegExp, columns: readonly string[]]>;
  /** The routes whose answers carry them (after /api/v1/entities/:entityId/). */
  routes: RegExp;
}

export const FIELD_GROUPS: readonly FieldGroup[] = [
  {
    permission: SEES_COST,
    keys: new Set(['standard_cost', 'unit_cost', 'unitCost', 'average_cost', 'averageCost', 'value_change', 'valueChange', 'differenceValue', 'value', 'valueIn', 'valueOut',
      'balanceValue', 'issued_value', 'material_cost', 'conversion_cost', 'finished_value', 'wip_value', 'cost', 'previousCost', 'lastPrice']),
    audited: [[/^(item|inventory_|stock_|production_|landed_|goods_receipt)/, ['standard_cost', 'unit_cost', 'weighted_average_cost', 'stock_value', 'receipt_value', 'written_down', 'allocated', 'value_change', 'issued_value',
      'material_cost', 'conversion_cost', 'finished_value', 'amount', 'to_stock', 'to_cost_of_sales']]],
    routes: /^(items|inventory-movements|inventory-stock|stock-counts|stock-to-reorder|goods-receipts|production-orders|customers\/sales)(\/|-|$)/,
  },
  {
    permission: SEES_CREDIT, keys: new Set(['credit_limit', 'creditLimit', 'creditOverride', 'credit_override']),
    audited: [[/^(customer|ar_invoice)$/, ['credit_limit', 'credit_override']]],
    routes: /^(customers|ar-invoices)(\/|$)/,
  },
  {
    permission: SEES_BANK, keys: new Set(['bank_name', 'bank_account_name', 'bank_account_number', 'iban', 'swift_bic', 'bank']),
    audited: [[/^(supplier|ap_payment)/, ['bank_name', 'bank_account_name', 'bank_account_number', 'iban', 'swift_bic', 'bank_details', 'bank']]],
    routes: /^(suppliers|ap-payment-runs)(\/|$)/,
  },
  {
    permission: SEES_PAY, keys: new Set(['gross_salary', 'amount', 'rate']),
    audited: [
      [/^payroll_employee/, ['gross_salary', 'amount', 'rate']],
      [/^payroll_(line|run)/, ['gross_pay', 'employee_deductions', 'employer_contributions', 'net_pay', 'details', 'overrides', 'items', 'gross_total', 'deduction_total', 'net_total',
        'employer_cost_total', 'advance_recovery_total', 'advance_recovery', 'hours', 'amount']],
    ],
    // Not an employee's clearance: what it lists are advances and expense claims, and pay-privacy.ts leaves net pay out.
    routes: /^payroll-employees(?!\/:employeeId\/clearance)(\/|$)/,
  },
  {
    permission: SEES_PERSONAL, keys: new Set(['social_security_number', 'bank_account_ref', 'socialSecurityNumber', 'bankAccountRef', 'sensitive_fields_encrypted']),
    audited: [[/^payroll_employee$/, ['social_security_number', 'bank_account_ref', 'sensitive_fields_encrypted']]],
    routes: /^(payroll-employees|payroll-runs)(\/|$)/,
  },
];

const ENTITY_ROUTE = '/entities/:entityId/';
const holds = (request: FastifyRequest, permission: string) => Boolean(request.user?.permissions.includes(permission));

/** A copy with the named fields null, at any depth. What is not plain data (a Date, a Buffer) passes as it is. */
function blank(value: unknown, keys: ReadonlySet<string>): unknown {
  if (Array.isArray(value)) return value.map((v) => blank(v, keys));
  if (value === null || typeof value !== 'object' || (Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null)) return value;
  return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, keys.has(k) ? null : blank(v, keys)]));
}

/** The answer without the sensitive fields its reader may not see. */
export function hideFields(request: FastifyRequest, payload: unknown): unknown {
  const url = request.routeOptions?.url ?? '';
  const at = url.indexOf(ENTITY_ROUTE);
  if (at < 0 || !request.user || payload === null || typeof payload !== 'object') return payload;
  const route = url.slice(at + ENTITY_ROUTE.length);
  const hidden = FIELD_GROUPS.filter((g) => g.routes.test(route) && !holds(request, g.permission)).flatMap((g) => [...g.keys]);
  return hidden.length === 0 ? payload : blank(payload, new Set(hidden));
}

/** An audited record's state without the fields its reader may not see. */
export function hideAudited(request: FastifyRequest, subjectType: string, state: Record<string, unknown> | null): Record<string, unknown> | null {
  if (!state) return state;
  const hidden = FIELD_GROUPS.filter((g) => !holds(request, g.permission)).flatMap((g) => g.audited.filter(([type]) => type.test(subjectType)).flatMap(([, columns]) => columns));
  return hidden.length === 0 ? state : blank(state, new Set(hidden)) as Record<string, unknown>;
}

/** What may be changed, and the words for a refusal. */
const CHANGES = {
  credit: { permission: 'ar.customer.credit_update', words: 'customers\' credit limits' },
  bank: { permission: 'ap.supplier.bank_update', words: 'suppliers\' bank details' },
  pay: { permission: 'payroll.employee.pay_update', words: 'what employees are paid' },
  personal: { permission: 'payroll.employee.personal_update', words: 'employees\' social security numbers and bank accounts' },
} as const;
export type FieldChange = keyof typeof CHANGES;

/** The refusal for changing a field the user may not change, or null when they may. */
export function fieldRefusal(request: FastifyRequest, field: FieldChange): Refusal | null {
  if (holds(request, CHANGES[field].permission)) return null;
  return refusal('field_not_allowed', `You may not change ${CHANGES[field].words}`, { field });
}
