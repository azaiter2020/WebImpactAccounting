import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { RefusalSchema, refusal } from '../../utils/refusal.js';
import { requirePermission } from '../../middleware/auth.js';
import { requireEntityContext } from '../../middleware/tenant-context.js';
import { isoDate } from '../../utils/request-validation.js';

/** The columns an account is read with, for the list and the update response. */
export const ACCOUNT_COLUMNS = `a.id, a.code, a.name_en, a.name_ar, a.account_type, a.normal_balance, a.is_control_account, a.is_active,
  a.active_from, a.active_to, a.parent_id, a.blocked_for_posting, a.reconciliation_required, a.currency_restriction, a.sort_order,
  a.balance_sheet_classification, a.pl_classification, a.cash_flow_classification, a.oci_classification`;

// DATE columns arrive as 'YYYY-MM-DD' text (plugins/database.ts).
const dateOnly = (value: string | null | undefined): string | null => value ?? null;

/** An account row as ACCOUNT_COLUMNS reads it. */
export interface AccountRow {
  id: string; code: string; name_en: string; name_ar: string; account_type: string; normal_balance: string;
  is_control_account: boolean; is_active: boolean; active_from: string; active_to: string | null; parent_id: string | null;
  blocked_for_posting: boolean; reconciliation_required: boolean; currency_restriction: string | null; sort_order: number;
  balance_sheet_classification: string | null; pl_classification: string | null; cash_flow_classification: string | null;
  oci_classification: string | null;
}

/** An account as the API returns it. */
export function toAccount(row: AccountRow) {
  return {
    id: row.id,
    code: row.code,
    nameEn: row.name_en,
    nameAr: row.name_ar,
    accountType: row.account_type,
    normalBalance: row.normal_balance,
    isControlAccount: row.is_control_account,
    isActive: row.is_active,
    activeFrom: dateOnly(row.active_from) ?? '',
    activeTo: dateOnly(row.active_to),
    parentId: row.parent_id,
    blockedForPosting: row.blocked_for_posting,
    reconciliationRequired: row.reconciliation_required,
    currencyRestriction: row.currency_restriction ? String(row.currency_restriction).trim() : null,
    sortOrder: row.sort_order,
    balanceSheetClassification: row.balance_sheet_classification,
    plClassification: row.pl_classification,
    cashFlowClassification: row.cash_flow_classification,
    ociClassification: row.oci_classification,
  };
}

export const AccountSchema = z.object({
  id: z.guid(),
  code: z.string(),
  nameEn: z.string(),
  nameAr: z.string(),
  accountType: z.string(),
  normalBalance: z.string(),
  isControlAccount: z.boolean(),
  isActive: z.boolean(),
  activeFrom: z.string(),
  activeTo: z.string().nullable(),
  parentId: z.guid().nullable(),
  blockedForPosting: z.boolean(),
  reconciliationRequired: z.boolean(),
  currencyRestriction: z.string().nullable(),
  sortOrder: z.number().int(),
  balanceSheetClassification: z.string().nullable(),
  plClassification: z.string().nullable(),
  cashFlowClassification: z.string().nullable(),
  ociClassification: z.string().nullable(),
});

const dateSchema = isoDate;

const UpdateAccountSchema = z.object({
  name: z.string().trim().min(1).max(255).optional(),
  nameAr: z.string().trim().min(1).max(255).optional(),
  parentId: z.guid().nullable().optional(),
  isActive: z.boolean().optional(),
  activeTo: dateSchema.nullable().optional(),
  blockedForPosting: z.boolean().optional(),
  reconciliationRequired: z.boolean().optional(),
  sortOrder: z.number().int().optional(),
}).refine((b) => Object.values(b).some((v) => v !== undefined), { message: 'Pass at least one field to change' });

const ErrorSchema = RefusalSchema;

export const PARENT_TYPE_ERROR = 'An account sits under an account of the same type';

/**
 * What stops an account from being made inactive: active sub-accounts, active customers,
 * suppliers or cash accounts that post to it, and a posted balance. Empty when nothing does.
 */
export async function deactivationBlockers(pg: Pick<FastifyInstance['pg'], 'query'>, accountId: string): Promise<string[]> {
  const { rows: [usage] } = await pg.query(
    `SELECT
       (SELECT string_agg(code, ', ' ORDER BY code) FROM account WHERE parent_id = $1 AND is_active) AS children,
       (SELECT count(*)::int FROM customer WHERE account_id = $1 AND is_active) AS customers,
       (SELECT count(*)::int FROM supplier WHERE account_id = $1 AND is_active) AS suppliers,
       (SELECT count(*)::int FROM cash_account WHERE gl_account_id = $1 AND is_active) AS cash_accounts,
       (SELECT COALESCE(sum(jl.debit_func - jl.credit_func), 0)::text FROM journal_line jl
          JOIN journal_header jh ON jh.id = jl.journal_id
         WHERE jl.account_id = $1 AND jh.posted_at IS NOT NULL) AS balance`,
    [accountId]
  );
  const blockers: string[] = [];
  if (usage.children) blockers.push(`it has active sub-accounts (${usage.children})`);
  if (usage.customers > 0) blockers.push(`${usage.customers} active customer(s) use it as their control account`);
  if (usage.suppliers > 0) blockers.push(`${usage.suppliers} active supplier(s) use it as their control account`);
  if (usage.cash_accounts > 0) blockers.push(`${usage.cash_accounts} active cash account(s) post to it`);
  if (Number(usage.balance) !== 0) blockers.push(`it has a posted balance of ${usage.balance}`);
  return blockers;
}

export async function accountRoutes(fastify: FastifyInstance) {
  // Change an account's names, place in the tree and flags. Code, type, normal balance and
  // currency are fixed: postings and reports already depend on them.
  fastify.patch('/entities/:entityId/accounts/:accountId', {
    schema: {
      params: z.object({ entityId: z.guid(), accountId: z.guid() }),
      body: UpdateAccountSchema,
      response: { 200: AccountSchema, 400: ErrorSchema, 404: ErrorSchema, 409: ErrorSchema },
      tags: ['Chart of Accounts'],
      security: [{ bearerAuth: [] }],
    },
    preHandler: [requireEntityContext, requirePermission('accounting.coa.manage')],
  }, async (request: FastifyRequest, reply: FastifyReply) => {
    const { entityId, accountId } = request.params as { entityId: string; accountId: string };
    const body = request.body as z.infer<typeof UpdateAccountSchema>;
    const { tenantId, userId } = request.tenantContext!;

    const { rows: [account] } = await fastify.pg.query(
      `SELECT a.id, a.chart_of_accounts_id, a.account_type, a.is_active, a.active_from FROM account a
       JOIN chart_of_accounts c ON c.id = a.chart_of_accounts_id
       JOIN legal_entity le ON le.id = c.legal_entity_id
       WHERE a.id = $1 AND c.legal_entity_id = $2 AND le.tenant_id = $3`,
      [accountId, entityId, tenantId]
    );
    if (!account) return reply.code(404).send(refusal('ledger_account_not_found', 'Account not found'));

    if (body.parentId) {
      if (body.parentId === accountId) return reply.code(400).send(refusal('account_own_parent', 'An account cannot be its own parent'));
      // The new parent must be in the same chart and not below this account (no loops).
      const { rows: [parent] } = await fastify.pg.query(
        `WITH RECURSIVE below AS (
           SELECT id FROM account WHERE parent_id = $1
           UNION SELECT a.id FROM account a JOIN below b ON a.parent_id = b.id
         )
         SELECT p.id, p.account_type, EXISTS (SELECT 1 FROM below WHERE below.id = p.id) AS is_below
         FROM account p WHERE p.id = $2 AND p.chart_of_accounts_id = $3`,
        [accountId, body.parentId, account.chart_of_accounts_id]
      );
      if (!parent) return reply.code(400).send(refusal('parent_account_not_found', 'Parent account not found'));
      if (parent.is_below) return reply.code(400).send(refusal('parent_is_sub_account', 'The parent cannot be one of this account\'s own sub-accounts'));
      if (parent.account_type !== account.account_type) return reply.code(400).send(refusal('parent_type_differs', PARENT_TYPE_ERROR));
    }

    const activeFrom = dateOnly(account.active_from);
    if (body.activeTo && activeFrom && body.activeTo < activeFrom) {
      return reply.code(400).send(refusal('active_to_before_from', `The last active day cannot be before the account's first (${activeFrom})`, { from: activeFrom }));
    }

    if (body.isActive === false && account.is_active) {
      const blockers = await deactivationBlockers(fastify.pg, accountId);
      if (blockers.length > 0) {
        return reply.code(409).send(refusal('account_deactivation_blocked', `This account can't be made inactive: ${blockers.join('; ')}`));
      }
    }

    // Each $n+1 says whether to set the field, so a field left out keeps its value.
    const fields: [string, unknown][] = [
      ['name_en', body.name], ['name_ar', body.nameAr], ['parent_id', body.parentId], ['is_active', body.isActive],
      ['active_to', body.activeTo], ['blocked_for_posting', body.blockedForPosting],
      ['reconciliation_required', body.reconciliationRequired], ['sort_order', body.sortOrder],
    ];
    const params: unknown[] = [accountId, userId];
    const sets = fields.map(([column, value]) => {
      params.push(value ?? null, value !== undefined);
      return `${column} = CASE WHEN $${params.length} THEN $${params.length - 1} ELSE ${column} END`;
    });
    await fastify.pg.query(
      `UPDATE account SET ${sets.join(', ')}, updated_at = NOW(), updated_by = $2 WHERE id = $1`,
      params
    );
    const { rows: [updated] } = await fastify.pg.query(`SELECT ${ACCOUNT_COLUMNS} FROM account a WHERE a.id = $1`, [accountId]);
    return toAccount(updated);
  });
}
