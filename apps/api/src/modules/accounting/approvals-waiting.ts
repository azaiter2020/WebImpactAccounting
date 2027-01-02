import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { requireAnyPermission } from '../../middleware/auth.js';
import { requireEntityContext } from '../../middleware/tenant-context.js';
import { switchedOffModule } from '../../services/modules.js';
import { SEES_PAY } from '../../services/field-access.js';

/**
 * Work outside journals waiting for the reader's approval: budgets, payroll runs,
 * supplier payment runs, purchase requisitions, prepayment / deferred income schedules, employee expense claims and advances, and stock and
 * asset counts filled in for every line (to post or complete), leave, and project hours (one item per project, the hours as
 * its amount), draft customer and supplier invoices and credit notes to post, opening balance files to post, and period reopen requests (in a capacity
 * still needed), that they hold the right to approve (in a module switched on)
 * and that segregation of duties lets them approve: they neither prepared nor
 * changed it, nor (for a payment run) last changed a payee's bank details. Read only:
 * each is approved on its own screen, which checks all of it again.
 */

export const APPROVAL_KINDS = {
  budget: 'budget.approve',
  payroll_run: 'payroll.run.approve',
  payment_run: 'ap.payment.release',
  purchase_requisition: 'purchase.requisition.approve',
  amortization_schedule: 'accounting.amortization.approve',
  expense_claim: 'ap.claim.approve',
  employee_advance: 'ap.claim.approve',
  stock_count: 'inventory.count.post',
  asset_verification: 'assets.verification.complete',
  employee_leave: 'payroll.leave.approve',
  project_time: 'projects.time.approve',
  ar_invoice: 'ar.invoice.approve',
  ap_invoice: 'ap.invoice.approve',
  ar_credit_note: 'ar.invoice.approve',
  ap_credit_note: 'ap.invoice.approve',
  opening_balance: 'accounting.journal.approve',
  // A period reopen request: approved in any capacity it still needs that the reader holds.
  period_reopen: [
    'organization.period.reopen_approve_controller', 'organization.period.reopen_approve_finance_director',
    'organization.period.reopen_approve_cfo', 'organization.period.reopen_approve_external_auditor',
  ],
} as const;
/** Each reopen capacity and the permission that approves in it. */
const REOPEN_CAPACITIES: Record<string, string> = {
  CONTROLLER: 'organization.period.reopen_approve_controller', FINANCE_DIRECTOR: 'organization.period.reopen_approve_finance_director',
  CFO: 'organization.period.reopen_approve_cfo', EXTERNAL_AUDITOR: 'organization.period.reopen_approve_external_auditor',
};
const permissionsOf = (kind: keyof typeof APPROVAL_KINDS): readonly string[] => {
  const p = APPROVAL_KINDS[kind];
  return typeof p === 'string' ? [p] : p;
};
export type ApprovalKind = keyof typeof APPROVAL_KINDS;

type Row = {
  kind: ApprovalKind; id: string; reference: string; detail: string | null; date: string; amount: string | null; currency: string | null;
  prepared_by_id: string; prepared_by: string; since: Date | string;
  /** A credit note: the invoice it credits (where it is posted). */
  parent_id?: string | null;
};
type Queryable = { query: (text: string, params?: unknown[]) => Promise<{ rows: Row[] }> };

/** One piece of work waiting: what it is, its reference and date, its amount when it has one, who last prepared it and since when. */
export type WaitingItem = {
  kind: ApprovalKind; id: string; reference: string; detail: string | null; date: string; amount: string | null; currency: string | null;
  preparedBy: { id: string; name: string }; since: string;
  /** A credit note: the invoice it credits, whose screen posts it; null otherwise. */
  parentId: string | null;
  /**
   * Files attached, where a supporting document is expected (an expense claim's
   * receipts, a supplier's invoice) and the reader may see files; null otherwise.
   */
  files: number | null;
};

/** The kinds an approver should see backed by a file, and the attachment owner type of each. */
const EVIDENCE_KINDS: Partial<Record<ApprovalKind, string>> = { expense_claim: 'expense_claim', ap_invoice: 'ap_invoice' };
type User = { userId: string; permissions: string[]; modulesOff?: string[] };

const NAME = (alias: string) =>
  `COALESCE(NULLIF(trim(concat_ws(' ', ${alias}.profile->>'firstName', ${alias}.profile->>'lastName')), ''), ${alias}.email)`;

/** The kinds the user may approve now: a permission held (for a reopen request, any capacity) and its module on. */
export function approvableKinds(user: Pick<User, 'permissions' | 'modulesOff'>): ApprovalKind[] {
  return (Object.keys(APPROVAL_KINDS) as ApprovalKind[]).filter((kind) => (kind !== 'payroll_run' || user.permissions.includes(SEES_PAY)) && permissionsOf(kind).some((permission) =>
    user.permissions.includes(permission) && switchedOffModule(permission, user.modulesOff ?? []) === null));
}

const QUERIES: Record<ApprovalKind, string> = {
  budget: `
    SELECT 'budget' AS kind, b.id, b.name AS reference, b.version AS detail, fc.start_date::text AS date, NULL::text AS amount, NULL::text AS currency,
           COALESCE(b.last_edited_by, b.created_by) AS prepared_by_id, ${NAME('u')} AS prepared_by, COALESCE(b.last_edited_at, b.created_at) AS since
    FROM budget b JOIN fiscal_calendar fc ON fc.id = b.fiscal_calendar_id JOIN "user" u ON u.id = COALESCE(b.last_edited_by, b.created_by)
    WHERE b.legal_entity_id = $1 AND b.status = 'DRAFT' AND b.created_by <> $2 AND b.last_edited_by IS DISTINCT FROM $2 AND $2 <> ALL(b.edited_by_all)
      AND EXISTS (SELECT 1 FROM budget_line l WHERE l.budget_id = b.id)`,
  payroll_run: `
    SELECT 'payroll_run' AS kind, r.id, r.run_number AS reference, NULL::text AS detail, r.payroll_date::text AS date, (r.net_total - r.advance_recovery_total)::text AS amount,
           trim(le.base_currency) AS currency, r.submitted_by AS prepared_by_id, ${NAME('u')} AS prepared_by, r.submitted_at AS since
    FROM payroll_run r JOIN legal_entity le ON le.id = r.legal_entity_id JOIN "user" u ON u.id = r.submitted_by
    WHERE r.legal_entity_id = $1 AND r.status = 'SUBMITTED' AND r.created_by <> $2 AND r.submitted_by <> $2 AND $2 <> ALL(r.edited_by_all)`,
  payment_run: `
    SELECT 'payment_run' AS kind, r.id, r.run_number AS reference, NULL::text AS detail, r.payment_date::text AS date,
           (SELECT SUM(l.amount) FROM ap_payment_run_line l WHERE l.run_id = r.id)::text AS amount, trim(r.currency) AS currency,
           COALESCE(r.updated_by, r.created_by) AS prepared_by_id, ${NAME('u')} AS prepared_by, r.updated_at AS since
    FROM ap_payment_run r JOIN "user" u ON u.id = COALESCE(r.updated_by, r.created_by)
    WHERE r.legal_entity_id = $1 AND r.status = 'DRAFT' AND r.created_by <> $2 AND r.updated_by IS DISTINCT FROM $2 AND $2 <> ALL(r.edited_by_all)
      AND EXISTS (SELECT 1 FROM ap_payment_run_line l WHERE l.run_id = r.id)
      AND NOT EXISTS (SELECT 1 FROM ap_payment_run_line l JOIN supplier s ON s.id = l.supplier_id
                      WHERE l.run_id = r.id AND s.bank_details_changed_by = $2)`,
  purchase_requisition: `
    SELECT 'purchase_requisition' AS kind, r.id, r.requisition_number AS reference, r.purpose AS detail, r.request_date::text AS date,
           r.estimated_total::text AS amount, trim(r.currency) AS currency, r.created_by AS prepared_by_id, ${NAME('u')} AS prepared_by,
           COALESCE(r.submitted_at, r.updated_at) AS since
    FROM purchase_requisition r JOIN "user" u ON u.id = r.created_by
    WHERE r.legal_entity_id = $1 AND r.status = 'SUBMITTED' AND r.created_by <> $2 AND $2 <> ALL(r.edited_by)`,
  amortization_schedule: `
    SELECT 'amortization_schedule' AS kind, s.id, s.code AS reference, s.description AS detail, s.start_month::text AS date,
           s.amount::text AS amount, trim(le.base_currency) AS currency, COALESCE(s.last_edited_by, s.created_by) AS prepared_by_id,
           ${NAME('u')} AS prepared_by, s.created_at AS since
    FROM amortization_schedule s JOIN legal_entity le ON le.id = s.legal_entity_id JOIN "user" u ON u.id = COALESCE(s.last_edited_by, s.created_by)
    WHERE s.legal_entity_id = $1 AND s.status = 'DRAFT' AND s.created_by <> $2 AND s.last_edited_by IS DISTINCT FROM $2 AND $2 <> ALL(s.edited_by_all)`,
  expense_claim: `
    SELECT 'expense_claim' AS kind, c.id, c.claim_number AS reference, e.first_name || ' ' || e.last_name || ': ' || c.description AS detail,
           c.claim_date::text AS date, c.total::text AS amount, trim(le.base_currency) AS currency, c.submitted_by AS prepared_by_id,
           ${NAME('u')} AS prepared_by, c.submitted_at AS since
    FROM expense_claim c JOIN payroll_employee e ON e.id = c.employee_id JOIN legal_entity le ON le.id = c.legal_entity_id
    JOIN "user" u ON u.id = c.submitted_by
    WHERE c.legal_entity_id = $1 AND c.status = 'SUBMITTED' AND c.created_by <> $2 AND c.last_edited_by IS DISTINCT FROM $2 AND $2 <> ALL(c.edited_by_all)
      AND c.submitted_by IS DISTINCT FROM $2`,
  employee_advance: `
    SELECT 'employee_advance' AS kind, d.id, d.advance_number AS reference, e.first_name || ' ' || e.last_name || ': ' || d.description AS detail,
           d.advance_date::text AS date, d.amount::text AS amount, trim(le.base_currency) AS currency, COALESCE(d.last_edited_by, d.created_by) AS prepared_by_id,
           ${NAME('u')} AS prepared_by, d.created_at AS since
    FROM employee_advance d JOIN payroll_employee e ON e.id = d.employee_id JOIN legal_entity le ON le.id = d.legal_entity_id
    JOIN "user" u ON u.id = COALESCE(d.last_edited_by, d.created_by)
    WHERE d.legal_entity_id = $1 AND d.status = 'DRAFT' AND d.created_by <> $2 AND d.last_edited_by IS DISTINCT FROM $2 AND $2 <> ALL(d.edited_by_all)`,
  stock_count: `
    SELECT 'stock_count' AS kind, c.id, c.count_number AS reference, w.code || ' ' || w.name AS detail, c.count_date::text AS date,
           NULL::text AS amount, NULL::text AS currency, COALESCE(c.counted_by, c.created_by) AS prepared_by_id, ${NAME('u')} AS prepared_by,
           COALESCE(c.counted_at, c.created_at) AS since
    FROM stock_count c JOIN warehouse w ON w.id = c.warehouse_id JOIN "user" u ON u.id = COALESCE(c.counted_by, c.created_by)
    WHERE c.legal_entity_id = $1 AND c.status = 'DRAFT' AND c.created_by <> $2 AND c.counted_by IS DISTINCT FROM $2 AND $2 <> ALL(c.counted_by_all)
      AND EXISTS (SELECT 1 FROM stock_count_line l WHERE l.count_id = c.id)
      AND NOT EXISTS (SELECT 1 FROM stock_count_line l WHERE l.count_id = c.id AND l.counted_quantity IS NULL)`,
  asset_verification: `
    SELECT 'asset_verification' AS kind, v.id, v.verification_number AS reference, b.name AS detail, v.verification_date::text AS date,
           NULL::text AS amount, NULL::text AS currency, COALESCE(v.counted_by, v.created_by) AS prepared_by_id, ${NAME('u')} AS prepared_by,
           COALESCE(v.counted_at, v.created_at) AS since
    FROM asset_verification v LEFT JOIN branch b ON b.id = v.branch_id JOIN "user" u ON u.id = COALESCE(v.counted_by, v.created_by)
    WHERE v.legal_entity_id = $1 AND v.status = 'DRAFT' AND v.created_by <> $2 AND v.counted_by IS DISTINCT FROM $2 AND $2 <> ALL(v.edited_by_all)
      AND NOT EXISTS (SELECT 1 FROM asset_verification_line l WHERE l.verification_id = v.id AND l.result IS NULL)`,
  employee_leave: `
    SELECT 'employee_leave' AS kind, l.id, e.employee_number AS reference, e.first_name || ' ' || e.last_name AS detail, l.start_date::text AS date,
           NULL::text AS amount, NULL::text AS currency, COALESCE(l.last_edited_by, l.created_by) AS prepared_by_id, ${NAME('u')} AS prepared_by,
           COALESCE(l.last_edited_at, l.created_at) AS since
    FROM employee_leave l JOIN payroll_employee e ON e.id = l.employee_id JOIN "user" u ON u.id = COALESCE(l.last_edited_by, l.created_by)
    WHERE l.legal_entity_id = $1 AND l.status = 'DRAFT' AND l.created_by <> $2 AND l.last_edited_by IS DISTINCT FROM $2 AND $2 <> ALL(l.edited_by_all)`,
  // One item per project: the hours waiting (as the amount, no currency), from the earliest day, prepared by whoever touched the oldest entry.
  project_time: `
    SELECT 'project_time' AS kind, p.id, p.code AS reference, p.name AS detail, MIN(t.work_date)::text AS date, SUM(t.hours)::text AS amount,
           NULL::text AS currency,
           (array_agg(COALESCE(t.last_edited_by, t.created_by) ORDER BY COALESCE(t.last_edited_at, t.created_at), t.id))[1] AS prepared_by_id,
           (array_agg(${NAME('u')} ORDER BY COALESCE(t.last_edited_at, t.created_at), t.id))[1] AS prepared_by,
           MIN(COALESCE(t.last_edited_at, t.created_at)) AS since
    FROM project_time t JOIN project p ON p.id = t.project_id JOIN "user" u ON u.id = COALESCE(t.last_edited_by, t.created_by)
    WHERE t.legal_entity_id = $1 AND t.status = 'DRAFT' AND t.created_by <> $2 AND t.last_edited_by IS DISTINCT FROM $2 AND $2 <> ALL(t.edited_by_all)
    GROUP BY p.id, p.code, p.name`,
  // Draft invoices and credit notes, posted by someone who neither wrote nor (an invoice) changed them.
  ar_invoice: `
    SELECT 'ar_invoice' AS kind, i.id, i.invoice_number AS reference, p.name AS detail, i.invoice_date::text AS date, i.total_amount::text AS amount,
           trim(i.currency) AS currency, COALESCE(i.last_edited_by, i.created_by) AS prepared_by_id, ${NAME('u')} AS prepared_by,
           COALESCE(i.last_edited_at, i.created_at) AS since
    FROM ar_invoice i JOIN customer p ON p.id = i.customer_id JOIN "user" u ON u.id = COALESCE(i.last_edited_by, i.created_by)
    WHERE i.legal_entity_id = $1 AND i.status = 'DRAFT' AND i.created_by <> $2 AND i.last_edited_by IS DISTINCT FROM $2 AND $2 <> ALL(i.edited_by_all)`,
  ap_invoice: `
    SELECT 'ap_invoice' AS kind, i.id, i.invoice_number AS reference, p.name AS detail, i.invoice_date::text AS date, i.total_amount::text AS amount,
           trim(i.currency) AS currency, COALESCE(i.last_edited_by, i.created_by) AS prepared_by_id, ${NAME('u')} AS prepared_by,
           COALESCE(i.last_edited_at, i.created_at) AS since
    FROM ap_invoice i JOIN supplier p ON p.id = i.supplier_id JOIN "user" u ON u.id = COALESCE(i.last_edited_by, i.created_by)
    WHERE i.legal_entity_id = $1 AND i.status = 'DRAFT' AND i.created_by <> $2 AND i.last_edited_by IS DISTINCT FROM $2 AND $2 <> ALL(i.edited_by_all)`,
  ar_credit_note: `
    SELECT 'ar_credit_note' AS kind, c.id, c.credit_number AS reference, p.name || ' · ' || i.invoice_number AS detail, c.credit_date::text AS date,
           c.total_amount::text AS amount, trim(c.currency) AS currency, c.created_by AS prepared_by_id, ${NAME('u')} AS prepared_by, c.created_at AS since,
           c.invoice_id AS parent_id
    FROM ar_credit_note c JOIN ar_invoice i ON i.id = c.invoice_id JOIN customer p ON p.id = c.customer_id JOIN "user" u ON u.id = c.created_by
    WHERE c.legal_entity_id = $1 AND c.status = 'DRAFT' AND c.created_by <> $2`,
  ap_credit_note: `
    SELECT 'ap_credit_note' AS kind, c.id, c.credit_number AS reference, p.name || ' · ' || i.invoice_number AS detail, c.credit_date::text AS date,
           c.total_amount::text AS amount, trim(c.currency) AS currency, c.created_by AS prepared_by_id, ${NAME('u')} AS prepared_by, c.created_at AS since,
           c.invoice_id AS parent_id
    FROM ap_credit_note c JOIN ap_invoice i ON i.id = c.invoice_id JOIN supplier p ON p.id = c.supplier_id JOIN "user" u ON u.id = c.created_by
    WHERE c.legal_entity_id = $1 AND c.status = 'DRAFT' AND c.created_by <> $2`,
  opening_balance: `
    SELECT 'opening_balance' AS kind, b.id, b.file_name AS reference, NULL::text AS detail, b.opening_date::text AS date,
           b.total::text AS amount, trim(le.base_currency) AS currency, b.created_by AS prepared_by_id, ${NAME('u')} AS prepared_by, b.created_at AS since
    FROM opening_balance_batch b JOIN legal_entity le ON le.id = b.legal_entity_id JOIN "user" u ON u.id = b.created_by
    WHERE b.legal_entity_id = $1 AND b.status = 'DRAFT' AND b.created_by <> $2`,
  // Pending reopen requests asked by someone else, not yet approved by the reader, still needing a capacity the reader holds ($3).
  period_reopen: `
    SELECT 'period_reopen' AS kind, r.id, p.name AS reference, r.from_state || ' > ' || r.to_state AS detail, p.start_date::text AS date,
           NULL::text AS amount, NULL::text AS currency, r.requested_by AS prepared_by_id, ${NAME('u')} AS prepared_by, r.requested_at AS since,
           r.period_id AS parent_id
    FROM period_reopen_request r JOIN period p ON p.id = r.period_id JOIN "user" u ON u.id = r.requested_by
    WHERE r.legal_entity_id = $1 AND r.status = 'PENDING' AND r.requested_by <> $2
      AND NOT EXISTS (SELECT 1 FROM period_reopen_approval a WHERE a.request_id = r.id AND a.approver_id = $2)
      AND EXISTS (SELECT 1 FROM unnest(r.required_capacities) AS c(capacity)
                  WHERE c.capacity = ANY($3::text[])
                    AND NOT EXISTS (SELECT 1 FROM period_reopen_approval a WHERE a.request_id = r.id AND a.capacity = c.capacity))`,
};

const stamp = (v: unknown) => (v == null ? null : v instanceof Date ? v.toISOString() : String(v));

/** What is waiting for the user, oldest first. */
export async function approvalsWaiting(db: Queryable, entityId: string, user: User) {
  const kinds = approvableKinds(user);
  const items: WaitingItem[] = [];
  const readsFiles = user.permissions.includes('document.attachment.read');
  for (const kind of kinds) {
    const held = Object.keys(REOPEN_CAPACITIES).filter((c) => user.permissions.includes(REOPEN_CAPACITIES[c]!));
    const rows = (await db.query(QUERIES[kind], kind === 'period_reopen' ? [entityId, user.userId, held] : [entityId, user.userId])).rows;
    const owner = readsFiles ? EVIDENCE_KINDS[kind] : undefined;
    const counts = new Map<string, number>();
    if (owner && rows.length) {
      const found = (await db.query(
        `SELECT owner_id AS id, count(*)::int AS files FROM attachment
         WHERE legal_entity_id = $1 AND owner_type = $2 AND owner_id = ANY($3::uuid[]) GROUP BY owner_id`,
        [entityId, owner, rows.map((r) => r.id)]
      )).rows as unknown as Array<{ id: string; files: number }>;
      for (const f of found) counts.set(f.id, f.files);
    }
    for (const row of rows) {
      items.push({
        kind: row.kind, id: row.id, reference: row.reference, detail: row.detail ?? null, date: row.date, amount: row.amount ?? null,
        currency: row.currency ?? null, preparedBy: { id: row.prepared_by_id, name: row.prepared_by }, since: stamp(row.since)!,
        parentId: row.parent_id ?? null, files: owner ? counts.get(row.id) ?? 0 : null,
      });
    }
  }
  items.sort((a, b) => a.since.localeCompare(b.since));
  return { kinds, items };
}

/** What the waiting list answers. Loose: extra fields pass through. */
const WaitingOut = z.object({
  kinds: z.array(z.string()),
  items: z.array(z.object({
    kind: z.string(), id: z.string(), reference: z.string(), detail: z.string().nullable(), date: z.string().nullable(), amount: z.string().nullable(),
    currency: z.string().nullable(), preparedBy: z.object({ id: z.string(), name: z.string() }).loose(), since: z.string(),
    parentId: z.string().nullable(), files: z.number().int().nullable(),
  }).loose()),
});

export async function approvalsWaitingRoutes(fastify: FastifyInstance) {
  const pg = fastify.pg as unknown as Queryable;
  fastify.get<{ Params: { entityId: string } }>(
    '/entities/:entityId/approvals/waiting',
    { schema: { response: { 200: WaitingOut } }, preHandler: [requireEntityContext, requireAnyPermission(...Object.values(APPROVAL_KINDS).flat())] },
    async (request: FastifyRequest<{ Params: { entityId: string } }>) =>
      approvalsWaiting(pg, request.params.entityId, (request as unknown as { user: User }).user),
  );
}
