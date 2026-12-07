import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { requirePermission } from '../../middleware/auth.js';
import { requireEntityContext } from '../../middleware/tenant-context.js';
import { Decimal } from 'decimal.js';
import { Money } from '@impact-erp/domain';
import { buildReversalLines, isFullyReversed } from './reversal.js';
import {
  buildProfitAndLoss, plClassificationFits, ociClassificationFits, EXPENSE_CLASSIFICATIONS, INCOME_CLASSIFICATIONS,
  OCI_CLASSIFICATIONS, type OciClassification,
  type PlClassification, type ProfitAndLossSection,
} from './profit-and-loss.js';
import {
  buildCashFlow, cashFlowClassificationFits, CASH_FLOW_CLASSIFICATIONS,
  type CashFlowClassification, type CashFlowLine,
} from './cash-flow.js';
import { buildChangesInEquity, type EquityMovements } from './changes-in-equity.js';
import { buildClosingEntry, YEAR_END_CLOSE_SOURCE } from './year-end-close.js';
import { buildBalanceSheet, type ClassifiedSection, type StatementGroup } from './balance-sheet.js';
import { buildTrialBalance } from './trial-balance.js';

/**
 * After reversal `reversalId` of journal `originalId` posts: if posted
 * reversals now cover every line of the original in full, mark the original
 * REVERSED, naming this reversal and its reason. Otherwise the original stays
 * POSTED, partly reversed.
 */
async function completeReversal(
  client: { query: (sql: string, params?: unknown[]) => Promise<{ rows: any[] }> },
  originalId: string,
  reversalId: string,
  userId: string
): Promise<void> {
  await client.query('SELECT id FROM journal_header WHERE id = $1 FOR UPDATE', [originalId]);
  const lines = await client.query(
    'SELECT id, debit_func, credit_func FROM journal_line WHERE journal_id = $1',
    [originalId]
  );
  const posted = await client.query(
    `SELECT l.source_line_reference AS line_id, SUM(l.debit_func + l.credit_func)::text AS amount
     FROM journal_line l
     JOIN journal_header r ON r.id = l.journal_id
     WHERE r.reverses_journal_id = $1 AND r.status = 'POSTED'
     GROUP BY l.source_line_reference`,
    [originalId]
  );
  const postedReversed = new Map<string, string>(posted.rows.map((r) => [r.line_id, r.amount]));
  if (!isFullyReversed(lines.rows, postedReversed)) return;

  await client.query(
    `UPDATE journal_header o
     SET status = 'REVERSED', reversed_by = $1, reversed_at = NOW(), reversal_journal_id = $2,
         reversal_reason = (SELECT reversal_reason FROM journal_header WHERE id = $2)
     WHERE o.id = $3 AND o.status = 'POSTED'`,
    [userId, reversalId, originalId]
  );
}

const dateSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Invalid date format');

const CreateJournalSchema = z.object({
  accountingDate: dateSchema,
  documentDate: dateSchema.optional(),
  transactionCurrency: z.string().length(3),
  exchangeRate: z.number().positive(),
  description: z.string().min(1).max(500),
  descriptionAr: z.string().max(500).optional(),
  attachmentIds: z.array(z.string().uuid()).optional(),
  lines: z.array(z.object({
    accountId: z.string().uuid(),
    debitTxn: z.number().nonnegative().optional(),
    creditTxn: z.number().nonnegative().optional(),
    debitFunc: z.number().nonnegative().optional(),
    creditFunc: z.number().nonnegative().optional(),
    currency: z.string().length(3),
    exchangeRate: z.number().positive(),
    customerId: z.string().uuid().optional(),
    supplierId: z.string().uuid().optional(),
    employeeId: z.string().uuid().optional(),
    assetId: z.string().uuid().optional(),
    projectId: z.string().uuid().optional(),
    costCenterId: z.string().uuid().optional(),
    departmentId: z.string().uuid().optional(),
    profitCenterId: z.string().uuid().optional(),
    branchId: z.string().uuid().optional(),
    taxCodeId: z.string().uuid().optional(),
    taxAmountFunc: z.number().optional(),
    taxClassification: z.string().optional(),
    description: z.string().min(1).max(500),
    descriptionAr: z.string().max(500).optional(),
    sourceLineReference: z.string().optional(),
  })).min(2),
  postingRuleVersion: z.string().optional(),
  idempotencyKey: z.string().uuid(),
});

/** Editing a draft replaces its header fields and all its lines. */
const JournalDraftSchema = CreateJournalSchema.omit({ idempotencyKey: true });
type JournalDraft = z.infer<typeof JournalDraftSchema>;
/** The journal version the client loaded. A change since then means 409, not a silent overwrite. */
const expectedVersion = z.number().int().positive();
const UpdateJournalSchema = JournalDraftSchema.extend({ expectedVersion });
const VersionConflictSchema = z.object({ error: z.string(), currentVersion: z.number().int() });

function versionConflict(expected: number, current: number) {
  return {
    error: `The journal has changed since you loaded it (you have version ${expected}, it is now at ${current}). Reload it and try again.`,
    currentVersion: current,
  };
}

const JournalParamsSchema = z.object({
  id: z.string().uuid(),
});

const JournalQuerySchema = z.object({
  limit: z.coerce.number().min(1).max(100).default(50),
  cursor: z.string().uuid().optional(),
  status: z.enum(['DRAFT', 'SUBMITTED', 'APPROVED', 'POSTED', 'REJECTED', 'CANCELLED', 'REVERSED']).optional(),
  accountingDateFrom: dateSchema.optional(),
  accountingDateTo: dateSchema.optional(),
  accountId: z.string().uuid().optional(),
});

const ReverseJournalSchema = z.object({
  reversalDate: dateSchema,
  reversalReason: z.string().min(1).max(500),
  reversalType: z.enum(['FULL', 'PARTIAL', 'ADJUSTMENT']).default('FULL'),
  lines: z.array(z.object({
    lineId: z.string().uuid(),
    debitFunc: z.number().nonnegative().optional(),
    creditFunc: z.number().nonnegative().optional(),
  })).optional(),
});

const TrialBalanceQuerySchema = z.object({
  periodId: z.string().uuid().optional(),
  accountingDate: dateSchema.optional(),
  currency: z.string().length(3).optional(),
  // Query strings are text: accept "true"/"false".
  includeZeroBalances: z.enum(['true', 'false']).optional().transform((v) => v === 'true'),
});

/**
 * The trial balance window. periodId: that period; with accountingDate too,
 * the period up to that date. accountingDate alone (or today): the period
 * containing it, up to that date. Opening balances are everything before it.
 */
async function resolveReportWindow(
  fastify: any,
  entityId: string,
  periodId: string | undefined,
  accountingDate: string | undefined
): Promise<{ fromDate: string; toDate: string; yearStart: string } | { error: string }> {
  const asOf = accountingDate ?? new Date().toISOString().slice(0, 10);
  const periodResult = periodId
    ? await fastify.pg.query(
      `SELECT p.start_date::text AS start_date, p.end_date::text AS end_date, fc.start_date::text AS year_start FROM period p
       JOIN fiscal_calendar fc ON fc.id = p.fiscal_calendar_id
       WHERE p.id = $1 AND fc.legal_entity_id = $2`,
      [periodId, entityId]
    )
    : await fastify.pg.query(
      `SELECT p.start_date::text AS start_date, p.end_date::text AS end_date, fc.start_date::text AS year_start FROM period p
       JOIN fiscal_calendar fc ON fc.id = p.fiscal_calendar_id
       WHERE fc.legal_entity_id = $1 AND $2::date BETWEEN p.start_date AND p.end_date
       ORDER BY p.start_date DESC LIMIT 1`,
      [entityId, asOf]
    );
  if (periodResult.rows.length === 0) {
    return {
      error: periodId
        ? 'Period not found for this entity'
        : `No fiscal period covers ${asOf}; pass a periodId or a date inside a fiscal period`,
    };
  }
  const { start_date: fromDate, end_date: periodEnd, year_start: yearStart } = periodResult.rows[0] as { start_date: string; end_date: string; year_start: string };
  if (periodId && accountingDate && (accountingDate < fromDate || accountingDate > periodEnd)) {
    return { error: `${accountingDate} is outside the period (${fromDate} to ${periodEnd})` };
  }
  return { fromDate, toDate: accountingDate ?? periodEnd, yearStart };
}

/**
 * The window of a flow statement (P&L, cash flow): a custom fromDate-toDate
 * range, or the trial balance's period options, from the fiscal year start
 * with yearToDate.
 */
async function resolveStatementWindow(
  fastify: any,
  entityId: string,
  q: { periodId?: string; accountingDate?: string; yearToDate?: boolean; fromDate?: string; toDate?: string }
): Promise<{ fromDate: string; toDate: string } | { error: string }> {
  if (q.fromDate || q.toDate) {
    if (!q.fromDate || !q.toDate) return { error: 'Pass both fromDate and toDate' };
    if (q.periodId || q.accountingDate || q.yearToDate) {
      return { error: 'Pass either fromDate and toDate, or periodId, accountingDate and yearToDate' };
    }
    if (q.fromDate > q.toDate) return { error: 'fromDate is after toDate' };
    return { fromDate: q.fromDate, toDate: q.toDate };
  }
  const window = await resolveReportWindow(fastify, entityId, q.periodId, q.accountingDate);
  if ('error' in window) return window;
  return { fromDate: q.yearToDate ? window.yearStart : window.fromDate, toDate: window.toDate };
}

const ProfitAndLossQuerySchema = z.object({
  periodId: z.string().uuid().optional(),
  accountingDate: dateSchema.optional(),
  // From the start of the fiscal year instead of the start of the period.
  yearToDate: z.enum(['true', 'false']).optional().transform((v) => v === 'true'),
  // A custom range, instead of the options above.
  fromDate: dateSchema.optional(),
  toDate: dateSchema.optional(),
  currency: z.string().length(3).optional(),
});

const CashFlowLineSchema = z.object({ accountId: z.string().uuid(), accountCode: z.string(), accountName: z.string(), amount: z.number() });
const CashFlowSectionSchema = z.object({ accounts: z.array(CashFlowLineSchema), total: z.number() });

const EquityMovementsSchema = {
  opening: z.number(),
  profit: z.number(),
  otherComprehensiveIncome: z.number(),
  comprehensiveIncome: z.number(),
  contributions: z.number(),
  distributions: z.number(),
  transfers: z.number(),
  closing: z.number(),
};

const ProfitAndLossSectionSchema = z.object({
  accounts: z.array(z.object({ accountId: z.string().uuid(), accountCode: z.string(), accountName: z.string(), amount: z.number() })),
  total: z.number(),
});

const TrialBalanceLinesQuerySchema = z.object({
  periodId: z.string().uuid().optional(),
  accountingDate: dateSchema.optional(),
  currency: z.string().length(3).optional(),
  limit: z.coerce.number().int().min(1).max(1000).default(200),
  offset: z.coerce.number().int().min(0).default(0),
});

const DebitCreditSchema = z.object({ debit: z.number(), credit: z.number() });

const FinancialStatementQuerySchema = z.object({
  periodId: z.string().uuid().optional(),
  accountingDate: dateSchema.optional(),
  currency: z.string().length(3).optional(),
  framework: z.enum(['IFRS', 'IFRS_SMES', 'LOCAL_GAAP']).optional(),
});

const CreatePostingRuleSchema = z.object({
  eventType: z.string().min(1).max(100),
  version: z.string().min(1).max(20),
  effectiveFrom: dateSchema,
  effectiveTo: dateSchema.optional().nullable(),
  conditions: z.array(z.object({
    field: z.string(),
    operator: z.enum(['EQ', 'NE', 'GT', 'LT', 'GTE', 'LTE', 'IN', 'NOT_IN']),
    value: z.unknown(),
  })).optional(),
  accountResolution: z.array(z.object({
    condition: z.string(),
    accountCode: z.string().optional(),
    accountType: z.enum(['ASSET', 'LIABILITY', 'EQUITY', 'REVENUE', 'EXPENSE']).optional(),
    resolutionRule: z.string(),
  })),
  dimensionResolution: z.array(z.object({
    dimension: z.string(),
    resolutionRule: z.string(),
  })).optional(),
  taxResolution: z.array(z.object({
    taxCode: z.string(),
    condition: z.string(),
  })).optional(),
  fxRateSelection: z.object({
    defaultRateType: z.enum(['SPOT', 'CLOSING', 'AVERAGE', 'AGREED', 'HISTORICAL']),
    fallbackRateTypes: z.array(z.enum(['SPOT', 'CLOSING', 'AVERAGE', 'AGREED', 'HISTORICAL'])).optional(),
  }).optional(),
});

const BalanceSheetClassificationSchema = z.enum(['CURRENT', 'NON_CURRENT']).nullable();
const CLASSIFIABLE_TYPES: string[] = ['ASSET', 'LIABILITY'];
const PlClassificationSchema = z.enum([...INCOME_CLASSIFICATIONS, ...EXPENSE_CLASSIFICATIONS]).nullable();
const CashFlowClassificationSchema = z.enum(CASH_FLOW_CLASSIFICATIONS).nullable();
const OciClassificationSchema = z.enum(OCI_CLASSIFICATIONS).nullable();
const OCI_CLASSIFICATION_ERROR = 'Only equity accounts (OCI reserves) can have an OCI classification';
const CASH_FLOW_CLASSIFICATION_ERROR = 'Only asset accounts can be CASH';
const PL_CLASSIFICATION_ERROR =
  'Revenue accounts take REVENUE, OTHER_INCOME or FINANCE_INCOME; expense accounts COST_OF_SALES, DISTRIBUTION, ADMINISTRATIVE, OTHER_EXPENSES, FINANCE_COSTS or INCOME_TAX; other accounts none';

const StatementGroupSchema = z.object({
  accounts: z.array(z.object({ accountCode: z.string(), accountName: z.string(), amount: z.number() })),
  total: z.number(),
});
const ClassifiedSectionSchema = z.object({
  current: StatementGroupSchema,
  nonCurrent: StatementGroupSchema,
  unclassified: StatementGroupSchema,
  total: z.number(),
});

/** The fields returned after creating or classifying an account. */
function accountSummary(row: { id: string; code: string; name_en: string; name_ar: string; account_type: string; balance_sheet_classification: 'CURRENT' | 'NON_CURRENT' | null; pl_classification: PlClassification | null; cash_flow_classification: CashFlowClassification | null; oci_classification: OciClassification | null }) {
  return {
    id: row.id,
    code: row.code,
    nameEn: row.name_en,
    nameAr: row.name_ar,
    accountType: row.account_type,
    balanceSheetClassification: row.balance_sheet_classification,
    plClassification: row.pl_classification,
    cashFlowClassification: row.cash_flow_classification,
    ociClassification: row.oci_classification,
  };
}

export async function accountingRoutes(fastify: any) {
  fastify.addHook('preHandler', async (request, reply) => {
    await fastify.authenticateToken(request, reply);
    await fastify.requireTenantContext(request, reply);
  });

  // ==================== CHART OF ACCOUNTS ====================

  fastify.post('/entities/:entityId/accounts', {
    schema: {
      params: z.object({ entityId: z.string().uuid() }),
      body: z.object({
        name: z.string().min(1).max(255),
        nameAr: z.string().min(1).max(255),
        code: z.string().max(50),
        parentId: z.string().uuid().optional().nullable(),
        accountType: z.enum(['ASSET', 'LIABILITY', 'EQUITY', 'REVENUE', 'EXPENSE']),
        normalBalance: z.enum(['DEBIT', 'CREDIT']),
        isControlAccount: z.boolean().default(false),
        isActive: z.boolean().default(true),
        activeFrom: dateSchema,
        activeTo: dateSchema.optional().nullable(),
        blockedForPosting: z.boolean().default(false),
        reconciliationRequired: z.boolean().default(false),
        currencyRestriction: z.string().length(3).optional().nullable(),
        cashFlowClassification: CashFlowClassificationSchema.optional(),
        balanceSheetClassification: BalanceSheetClassificationSchema.optional(),
        plClassification: PlClassificationSchema.optional(),
        ociClassification: OciClassificationSchema.optional(),
        intercompanyDesignation: z.boolean().default(false),
        dimensionRequirements: z.array(z.object({
          dimension: z.string(),
          required: z.boolean(),
        })).optional(),
        taxReportingMappings: z.array(z.object({
          taxCode: z.string(),
          reportingBox: z.string(),
        })).optional(),
        openingBalance: z.number().optional(),
        openingBalanceCurrency: z.string().length(3).optional(),
        sortOrder: z.number().int().default(0),
      }).refine((b) => !b.balanceSheetClassification || CLASSIFIABLE_TYPES.includes(b.accountType), {
        message: 'Only asset and liability accounts can be current or non-current',
        path: ['balanceSheetClassification'],
      }).refine((b) => plClassificationFits(b.accountType, b.plClassification), {
        message: PL_CLASSIFICATION_ERROR,
        path: ['plClassification'],
      }).refine((b) => cashFlowClassificationFits(b.accountType, b.cashFlowClassification), {
        message: CASH_FLOW_CLASSIFICATION_ERROR,
        path: ['cashFlowClassification'],
      }).refine((b) => ociClassificationFits(b.accountType, b.ociClassification), {
        message: OCI_CLASSIFICATION_ERROR,
        path: ['ociClassification'],
      }),
      response: {
        201: z.object({
          id: z.string().uuid(),
          code: z.string(),
          nameEn: z.string(),
          nameAr: z.string(),
          accountType: z.string(),
          balanceSheetClassification: BalanceSheetClassificationSchema,
          plClassification: PlClassificationSchema,
          cashFlowClassification: CashFlowClassificationSchema,
          ociClassification: OciClassificationSchema,
        }),
      },
      tags: ['Chart of Accounts'],
      security: [{ bearerAuth: [] }],
    },
    preHandler: [requireEntityContext, requirePermission('accounting.coa.manage')],
  }, async (request, reply) => {
    const { entityId } = request.params;
    const { code, parentId, accountType, normalBalance, isControlAccount, isActive, activeFrom, activeTo, blockedForPosting, reconciliationRequired, currencyRestriction, cashFlowClassification, balanceSheetClassification, plClassification, ociClassification, intercompanyDesignation, dimensionRequirements, taxReportingMappings, openingBalance, openingBalanceCurrency, sortOrder } = request.body;

    // Verify entity belongs to tenant
    const entityCheck = await fastify.pg.query(
      'SELECT id FROM legal_entity WHERE id = $1 AND tenant_id = $2',
      [entityId, request.tenantContext!.tenantId]
    );
    if (entityCheck.rows.length === 0) {
      reply.code(404).send({ error: 'Legal entity not found' });
      return;
    }

    // Get or create chart of accounts
    const coaResult = await fastify.pg.query(
      'SELECT id FROM chart_of_accounts WHERE legal_entity_id = $1 AND is_active = true ORDER BY created_at DESC LIMIT 1',
      [entityId]
    );

    let coaId: string;
    if (coaResult.rows.length === 0) {
      const newCoa = await fastify.pg.query(
        'INSERT INTO chart_of_accounts (legal_entity_id, name, version, is_active, created_at, updated_at) VALUES ($1, $2, $3, true, NOW(), NOW()) RETURNING id',
        [entityId, 'Standard COA', '1.0.0']
      );
      coaId = newCoa.rows[0].id;
    } else {
      coaId = coaResult.rows[0].id;
    }

    // Validate parent if provided
    if (parentId) {
      const parentCheck = await fastify.pg.query(
        'SELECT id FROM account WHERE id = $1 AND chart_of_accounts_id = $2',
        [parentId, coaId]
      );
      if (parentCheck.rows.length === 0) {
        reply.code(400).send({ error: 'Parent account not found' });
        return;
      }
    }

    const result = await fastify.pg.query(
      `INSERT INTO account (chart_of_accounts_id, parent_id, code, name_en, name_ar, account_type, normal_balance, is_control_account, is_active, active_from, active_to, blocked_for_posting, reconciliation_required, currency_restriction, cash_flow_classification, intercompany_designation, dimension_requirements, tax_reporting_mappings, opening_balance, opening_balance_currency, sort_order, balance_sheet_classification, pl_classification, oci_classification, created_at, updated_at, created_by, updated_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $23, $24, $25, NOW(), NOW(), $22, $22)
       RETURNING id, code, name_en, name_ar, account_type, balance_sheet_classification, pl_classification, cash_flow_classification, oci_classification`,
      [coaId, parentId || null, code, request.body.name, request.body.nameAr, accountType, normalBalance, isControlAccount, isActive, activeFrom, activeTo || null, blockedForPosting, reconciliationRequired, currencyRestriction || null, cashFlowClassification || null, intercompanyDesignation, JSON.stringify(dimensionRequirements || []), JSON.stringify(taxReportingMappings || []), openingBalance || 0, openingBalanceCurrency || 'LBP', sortOrder, (request as any).user.userId, balanceSheetClassification ?? null, plClassification ?? null, ociClassification ?? null]
    );

    reply.code(201).send(accountSummary(result.rows[0]));
  });

  // Set or clear an account's reporting classifications: current / non-current
  // (assets, liabilities) and the P&L line (revenue, expenses). A field left
  // out is unchanged; null clears it.
  fastify.patch('/entities/:entityId/accounts/:accountId/classification', {
    schema: {
      params: z.object({ entityId: z.string().uuid(), accountId: z.string().uuid() }),
      body: z.object({
        balanceSheetClassification: BalanceSheetClassificationSchema.optional(),
        plClassification: PlClassificationSchema.optional(),
        cashFlowClassification: CashFlowClassificationSchema.optional(),
        ociClassification: OciClassificationSchema.optional(),
      }).refine((b) => [b.balanceSheetClassification, b.plClassification, b.cashFlowClassification, b.ociClassification].some((v) => v !== undefined), {
        message: 'Pass at least one of balanceSheetClassification, plClassification, cashFlowClassification and ociClassification',
      }),
      response: {
        200: z.object({
          id: z.string().uuid(),
          code: z.string(),
          nameEn: z.string(),
          nameAr: z.string(),
          accountType: z.string(),
          balanceSheetClassification: BalanceSheetClassificationSchema,
          plClassification: PlClassificationSchema,
          cashFlowClassification: CashFlowClassificationSchema,
          ociClassification: OciClassificationSchema,
        }),
        400: z.object({ error: z.string() }),
        404: z.object({ error: z.string() }),
      },
      tags: ['Chart of Accounts'],
      security: [{ bearerAuth: [] }],
    },
    preHandler: [requireEntityContext, requirePermission('accounting.coa.manage')],
  }, async (request, reply) => {
    const { entityId, accountId } = request.params;
    const { balanceSheetClassification, plClassification, cashFlowClassification, ociClassification } = request.body;

    const found = await fastify.pg.query(
      `SELECT a.account_type FROM account a
       JOIN chart_of_accounts c ON c.id = a.chart_of_accounts_id
       JOIN legal_entity le ON le.id = c.legal_entity_id
       WHERE a.id = $1 AND c.legal_entity_id = $2 AND le.tenant_id = $3`,
      [accountId, entityId, request.tenantContext!.tenantId]
    );
    if (found.rows.length === 0) {
      reply.code(404).send({ error: 'Account not found' });
      return;
    }
    if (balanceSheetClassification && !CLASSIFIABLE_TYPES.includes(found.rows[0].account_type)) {
      reply.code(400).send({ error: 'Only asset and liability accounts can be current or non-current' });
      return;
    }
    if (!plClassificationFits(found.rows[0].account_type, plClassification)) {
      reply.code(400).send({ error: PL_CLASSIFICATION_ERROR });
      return;
    }
    if (!cashFlowClassificationFits(found.rows[0].account_type, cashFlowClassification)) {
      reply.code(400).send({ error: CASH_FLOW_CLASSIFICATION_ERROR });
      return;
    }
    if (!ociClassificationFits(found.rows[0].account_type, ociClassification)) {
      reply.code(400).send({ error: OCI_CLASSIFICATION_ERROR });
      return;
    }

    // $3/$5/$8/$10 say whether to set each field, so a field left out keeps its value.
    const result = await fastify.pg.query(
      `UPDATE account SET
         balance_sheet_classification = CASE WHEN $3 THEN $2 ELSE balance_sheet_classification END,
         pl_classification = CASE WHEN $5 THEN $4 ELSE pl_classification END,
         cash_flow_classification = CASE WHEN $8 THEN $7 ELSE cash_flow_classification END,
         oci_classification = CASE WHEN $10 THEN $9 ELSE oci_classification END,
         updated_at = NOW(), updated_by = $6
       WHERE id = $1
       RETURNING id, code, name_en, name_ar, account_type, balance_sheet_classification, pl_classification, cash_flow_classification, oci_classification`,
      [
        accountId,
        balanceSheetClassification ?? null, balanceSheetClassification !== undefined,
        plClassification ?? null, plClassification !== undefined,
        (request as any).user.userId,
        cashFlowClassification ?? null, cashFlowClassification !== undefined,
        ociClassification ?? null, ociClassification !== undefined,
      ]
    );
    reply.send(accountSummary(result.rows[0]));
  });

  fastify.get('/entities/:entityId/accounts', {
    schema: {
      params: z.object({ entityId: z.string().uuid() }),
      querystring: z.object({
        isActive: z.boolean().optional(),
        isControlAccount: z.boolean().optional(),
        accountType: z.enum(['ASSET', 'LIABILITY', 'EQUITY', 'REVENUE', 'EXPENSE']).optional(),
        limit: z.coerce.number().min(1).max(100).default(50),
        cursor: z.string().uuid().optional(),
      }),
      response: {
        200: z.object({
          accounts: z.array(z.object({
            id: z.string().uuid(),
            code: z.string(),
            nameEn: z.string(),
            nameAr: z.string(),
            accountType: z.string(),
            normalBalance: z.string(),
            isControlAccount: z.boolean(),
            isActive: z.boolean(),
            activeFrom: z.string(),
            activeTo: z.string().nullable(),
            parentId: z.string().uuid().nullable(),
            balanceSheetClassification: BalanceSheetClassificationSchema,
            plClassification: PlClassificationSchema,
            cashFlowClassification: CashFlowClassificationSchema,
            ociClassification: OciClassificationSchema,
          })),
          nextCursor: z.string().uuid().nullable(),
        }),
      },
      tags: ['Chart of Accounts'],
      security: [{ bearerAuth: [] }],
    },
    preHandler: [requireEntityContext, requirePermission('accounting.coa.read')],
  }, async (request, reply) => {
    const { entityId } = request.params;
    const { isActive, isControlAccount, accountType, limit, cursor } = request.query;

    // Get COA ID
    const coaResult = await fastify.pg.query(
      'SELECT id FROM chart_of_accounts WHERE legal_entity_id = $1 AND is_active = true ORDER BY created_at DESC LIMIT 1',
      [entityId]
    );
    if (coaResult.rows.length === 0) {
      // The chart is created with the entity's first account.
      return { accounts: [], nextCursor: null };
    }
    const coaId = coaResult.rows[0].id;

    let query = 'SELECT id, code, name_en, name_ar, account_type, normal_balance, is_control_account, is_active, active_from, active_to, parent_id, balance_sheet_classification, pl_classification, cash_flow_classification, oci_classification FROM account WHERE chart_of_accounts_id = $1';
    const params: unknown[] = [coaId];

    if (isActive !== undefined) {
      params.push(isActive);
      query += ` AND is_active = $${params.length}`;
    }
    if (isControlAccount !== undefined) {
      params.push(isControlAccount);
      query += ` AND is_control_account = $${params.length}`;
    }
    if (accountType) {
      params.push(accountType);
      query += ` AND account_type = $${params.length}`;
    }

    if (cursor) {
      params.push(cursor);
      query += ` AND id > $${params.length}`;
    }

    query += ` ORDER BY code LIMIT $${params.length + 1}`;
    params.push(limit + 1);

    const result = await fastify.pg.query(query, params);
    const accounts = result.rows.slice(0, limit);
    const nextCursor = result.rows.length > limit ? accounts[accounts.length - 1].id : null;

    reply.send({
      accounts: accounts.map(a => ({
        id: a.id,
        code: a.code,
        nameEn: a.name_en,
        nameAr: a.name_ar,
        accountType: a.account_type,
        normalBalance: a.normal_balance,
        isControlAccount: a.is_control_account,
        isActive: a.is_active,
        activeFrom: a.active_from,
        activeTo: a.active_to,
        parentId: a.parent_id,
        balanceSheetClassification: a.balance_sheet_classification,
        plClassification: a.pl_classification,
        cashFlowClassification: a.cash_flow_classification,
        ociClassification: a.oci_classification,
      })),
      nextCursor,
    });
  });

  // ==================== JOURNAL ENTRIES ====================

  /**
   * The checks a manual journal must pass to be saved, whether created or
   * edited. Amounts are rounded to storage precision (NUMERIC(19,4)) here, and
   * those rounded values are both checked and stored, so a journal is accepted
   * only if it balances exactly as it will sit in the ledger.
   */
  async function checkJournalDraft(
    entityId: string,
    draft: JournalDraft
  ): Promise<{ error: string } | { amounts: Array<{ debitFunc: Money; creditFunc: Money }>; periodId: string }> {
    const { lines, accountingDate } = draft;
    const amounts = lines.map((line) => ({
      debitFunc: Money.round(line.debitFunc ?? 0),
      creditFunc: Money.round(line.creditFunc ?? 0),
    }));

    for (const amount of amounts) {
      if (Money.isPositive(amount.debitFunc) && Money.isPositive(amount.creditFunc)) {
        return { error: 'Line cannot have both debit and credit' };
      }
      if (Money.isZero(amount.debitFunc) && Money.isZero(amount.creditFunc)) {
        return { error: 'Line must have either debit or credit amount' };
      }
    }

    // Exact, no tolerance.
    const totalDebitFunc = Money.sum(amounts.map((a) => a.debitFunc));
    const totalCreditFunc = Money.sum(amounts.map((a) => a.creditFunc));
    if (!Money.eq(totalDebitFunc, totalCreditFunc)) {
      return { error: `Journal unbalanced: DR ${Money.toString(totalDebitFunc)} ≠ CR ${Money.toString(totalCreditFunc)}` };
    }

    for (const line of lines) {
      const accountCheck = await fastify.pg.query(
        `SELECT a.id, a.is_active, a.blocked_for_posting, a.active_from, a.active_to
         FROM account a
         JOIN chart_of_accounts coa ON a.chart_of_accounts_id = coa.id
         WHERE a.id = $1 AND coa.legal_entity_id = $2`,
        [line.accountId, entityId]
      );
      if (accountCheck.rows.length === 0) return { error: `Account ${line.accountId} not found` };
      const account = accountCheck.rows[0];
      if (!account.is_active || account.blocked_for_posting) return { error: `Account ${line.accountId} is not postable` };
      const accountingDateObj = new Date(accountingDate);
      if (accountingDateObj < new Date(account.active_from) || (account.active_to && accountingDateObj > new Date(account.active_to))) {
        return { error: `Account ${line.accountId} not active on accounting date` };
      }
    }

    const periodResult = await fastify.pg.query(
      `SELECT p.id, p.state FROM period p
       JOIN fiscal_calendar fc ON p.fiscal_calendar_id = fc.id
       WHERE fc.legal_entity_id = $1 AND $2 BETWEEN p.start_date AND p.end_date`,
      [entityId, accountingDate]
    );
    if (periodResult.rows.length === 0) return { error: 'No open period for accounting date' };
    const period = periodResult.rows[0];
    if (!['OPEN', 'SOFT_CLOSE'].includes(period.state)) return { error: `Period is ${period.state}, cannot post` };

    return { amounts, periodId: period.id };
  }

  async function insertJournalLines(
    client: { query: (sql: string, params?: unknown[]) => Promise<unknown> },
    journalId: string,
    lines: JournalDraft['lines'],
    amounts: Array<{ debitFunc: Money; creditFunc: Money }>
  ): Promise<void> {
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i]!;
      await client.query(
        `INSERT INTO journal_line (journal_id, line_number, account_id, debit_txn, credit_txn, debit_func, credit_func, currency, exchange_rate, customer_id, supplier_id, employee_id, asset_id, project_id, cost_center_id, department_id, profit_center_id, branch_id, tax_code_id, tax_amount_func, tax_classification, description, description_ar, source_line_reference)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22, $23, $24)`,
        [
          journalId,
          i + 1,
          line.accountId,
          line.debitTxn || null,
          line.creditTxn || null,
          Money.toString(amounts[i]!.debitFunc),
          Money.toString(amounts[i]!.creditFunc),
          line.currency,
          line.exchangeRate,
          line.customerId || null,
          line.supplierId || null,
          line.employeeId || null,
          line.assetId || null,
          line.projectId || null,
          line.costCenterId || null,
          line.departmentId || null,
          line.profitCenterId || null,
          line.branchId || null,
          line.taxCodeId || null,
          line.taxAmountFunc || null,
          line.taxClassification || null,
          line.description,
          line.descriptionAr || null,
          line.sourceLineReference || null,
        ]
      );
    }
  }

  fastify.post('/entities/:entityId/journals', {
    schema: {
      params: z.object({ entityId: z.string().uuid() }),
      body: CreateJournalSchema,
      response: {
        201: z.object({
          id: z.string().uuid(),
          journalNumber: z.string(),
          status: z.string(),
          accountingDate: z.string(),
          version: z.number().int(),
        }),
      },
      tags: ['Journals'],
      security: [{ bearerAuth: [] }],
    },
    preHandler: [requireEntityContext, requirePermission('accounting.journal.create')],
  }, async (request, reply) => {
    const { entityId } = request.params;
    const { accountingDate, documentDate, transactionCurrency, exchangeRate, description, descriptionAr, attachmentIds, lines, postingRuleVersion, idempotencyKey } = request.body;

    // Verify entity belongs to tenant
    const entityCheck = await fastify.pg.query(
      'SELECT id, base_currency FROM legal_entity WHERE id = $1 AND tenant_id = $2',
      [entityId, request.tenantContext!.tenantId]
    );
    if (entityCheck.rows.length === 0) {
      reply.code(404).send({ error: 'Legal entity not found' });
      return;
    }
    const functionalCurrency = entityCheck.rows[0].base_currency;

    // Check idempotency
    const existing = await fastify.pg.query(
      'SELECT id, journal_number, version FROM journal_header WHERE idempotency_key = $1 AND legal_entity_id = $2',
      [idempotencyKey, entityId]
    );
    if (existing.rows.length > 0) {
      reply.code(200).send({
        id: existing.rows[0].id,
        journalNumber: existing.rows[0].journal_number,
        status: 'DRAFT',
        accountingDate,
        version: existing.rows[0].version,
      });
      return;
    }

    const checked = await checkJournalDraft(entityId, request.body);
    if ('error' in checked) {
      reply.code(400).send({ error: checked.error });
      return;
    }
    const { amounts, periodId } = checked;

    // Create journal
    const journal = await fastify.pg.transaction(async (client) => {
      // Next JE number for the entity. The lock (held until commit) stops two
      // concurrent creates taking the same number; only JE-<digits> numbers
      // count, so REV-, AR_INVOICE- etc. journals don't break the sequence.
      await client.query(`SELECT pg_advisory_xact_lock(hashtext('journal_number:' || $1))`, [entityId]);
      const journalNumberResult = await client.query(
        `SELECT COALESCE(MAX(substring(journal_number FROM 4)::bigint), 0) + 1 AS next_number
         FROM journal_header
         WHERE legal_entity_id = $1 AND journal_number ~ '^JE-[0-9]+$'`,
        [entityId]
      );
      const journalNumber = `JE-${String(journalNumberResult.rows[0].next_number).padStart(6, '0')}`;

      const headerResult = await client.query(
        `INSERT INTO journal_header (tenant_id, legal_entity_id, journal_number, source, document_reference, accounting_date, document_date, period_id, transaction_currency, exchange_rate, functional_currency, description, description_ar, attachment_ids, status, posting_rule_version, idempotency_key, created_by, created_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, 'DRAFT', $15, $16, $17, NOW())
         RETURNING id, journal_number, status, accounting_date, version`,
        [
          (request as any).tenantContext.tenantId,
          entityId,
          journalNumber,
          'MANUAL',
          null,
          accountingDate,
          documentDate || accountingDate,
          periodId,
          transactionCurrency,
          exchangeRate,
          functionalCurrency,
          description,
          descriptionAr || null,
          attachmentIds || [],
          postingRuleVersion || '1.0.0',
          idempotencyKey,
          (request as any).user.userId,
        ]
      );

      await insertJournalLines(client, headerResult.rows[0].id, lines, amounts);

      return headerResult.rows[0];
    });

    reply.code(201).send({
      id: journal.id,
      journalNumber: journal.journal_number,
      status: journal.status,
      accountingDate: journal.accounting_date,
      version: journal.version,
    });
  });

  // Edit a DRAFT or REJECTED manual journal: the header fields and all lines
  // are replaced, and the result must pass the same checks as a new journal.
  // The number, creator and idempotency key stay. A rejected journal stays
  // REJECTED until it is resubmitted.
  fastify.put('/journals/:id', {
    schema: {
      params: JournalParamsSchema,
      body: UpdateJournalSchema,
      response: {
        200: z.object({
          id: z.string().uuid(),
          journalNumber: z.string(),
          status: z.string(),
          accountingDate: z.string(),
          version: z.number().int(),
        }),
        400: z.object({ error: z.string() }),
        404: z.object({ error: z.string() }),
        409: VersionConflictSchema,
      },
      tags: ['Journals'],
      security: [{ bearerAuth: [] }],
    },
    preHandler: [requireEntityContext, requirePermission('accounting.journal.update')],
  }, async (request, reply) => {
    const { id } = request.params;
    const tenantId = request.tenantContext!.tenantId;
    const userId = (request as any).user.userId as string;

    const found = await fastify.pg.query(
      'SELECT legal_entity_id, source FROM journal_header WHERE id = $1 AND tenant_id = $2',
      [id, tenantId]
    );
    if (found.rows.length === 0) {
      reply.code(404).send({ error: 'Journal not found' });
      return;
    }
    const { legal_entity_id: entityId, source } = found.rows[0];
    // Reversal and subledger journals are generated from other records; edit those instead.
    if (source !== 'MANUAL') {
      reply.code(400).send({ error: `Only manual journals can be edited; this is a ${source} journal` });
      return;
    }

    const checked = await checkJournalDraft(entityId, request.body);
    if ('error' in checked) {
      reply.code(400).send({ error: checked.error });
      return;
    }
    const { amounts, periodId } = checked;
    const body = request.body;

    const outcome = await fastify.pg.transaction(async (client) => {
      // Lock, then check the status (it may have been submitted meanwhile) and
      // that nobody changed the journal since the client loaded it.
      const current = await client.query('SELECT status, version FROM journal_header WHERE id = $1 FOR UPDATE', [id]);
      if (!['DRAFT', 'REJECTED'].includes(current.rows[0].status)) return { kind: 'status' as const };
      const currentVersion = current.rows[0].version as number;
      if (currentVersion !== body.expectedVersion) return { kind: 'conflict' as const, currentVersion };

      const header = await client.query(
        `UPDATE journal_header
         SET accounting_date = $1, document_date = $2, period_id = $3, transaction_currency = $4,
             exchange_rate = $5, description = $6, description_ar = $7, attachment_ids = $8,
             posting_rule_version = $9, last_edited_by = $10, last_edited_at = NOW()
         WHERE id = $11
         RETURNING id, journal_number, status, accounting_date, version`,
        [
          body.accountingDate,
          body.documentDate || body.accountingDate,
          periodId,
          body.transactionCurrency,
          body.exchangeRate,
          body.description,
          body.descriptionAr || null,
          body.attachmentIds || [],
          body.postingRuleVersion || '1.0.0',
          userId,
          id,
        ]
      );
      await client.query('DELETE FROM journal_line WHERE journal_id = $1', [id]);
      await insertJournalLines(client, id, body.lines, amounts);
      return { kind: 'updated' as const, journal: header.rows[0] };
    });

    if (outcome.kind === 'status') {
      await sendNotUpdated(reply, id, tenantId, EDIT_RULE);
      return;
    }
    if (outcome.kind === 'conflict') {
      reply.code(409).send(versionConflict(body.expectedVersion, outcome.currentVersion));
      return;
    }
    const updated = outcome.journal;
    reply.send({
      id: updated.id,
      journalNumber: updated.journal_number,
      status: updated.status,
      accountingDate: updated.accounting_date,
      version: updated.version,
    });
  });

  fastify.get('/entities/:entityId/journals', {
    schema: {
      params: z.object({ entityId: z.string().uuid() }),
      querystring: JournalQuerySchema,
      response: {
        200: z.object({
          journals: z.array(z.object({
            id: z.string().uuid(),
            journalNumber: z.string(),
            accountingDate: z.string(),
            documentDate: z.string(),
            status: z.string(),
            description: z.string(),
            transactionCurrency: z.string(),
            exchangeRate: z.number(),
            totalDebitFunc: z.number(),
            totalCreditFunc: z.number(),
            createdAt: z.string(),
          })),
          nextCursor: z.string().uuid().nullable(),
        }),
      },
      tags: ['Journals'],
      security: [{ bearerAuth: [] }],
    },
    preHandler: [requireEntityContext, requirePermission('accounting.journal.read')],
  }, async (request, reply) => {
    const { entityId } = request.params;
    const { limit, cursor, status, accountingDateFrom, accountingDateTo, accountId } = request.query;

    let query = `
      SELECT jh.id, jh.journal_number, jh.accounting_date, jh.document_date, jh.status,
             jh.description, jh.transaction_currency, jh.exchange_rate,
             COALESCE(SUM(jl.debit_func), 0) as total_debit_func,
             COALESCE(SUM(jl.credit_func), 0) as total_credit_func,
             jh.created_at
      FROM journal_header jh
      LEFT JOIN journal_line jl ON jh.id = jl.journal_id
      WHERE jh.legal_entity_id = $1
    `;
    const params: unknown[] = [entityId];

    if (status) {
      params.push(status);
      query += ` AND jh.status = $${params.length}`;
    }
    if (accountingDateFrom) {
      params.push(accountingDateFrom);
      query += ` AND jh.accounting_date >= $${params.length}`;
    }
    if (accountingDateTo) {
      params.push(accountingDateTo);
      query += ` AND jh.accounting_date <= $${params.length}`;
    }
    if (accountId) {
      params.push(accountId);
      query += ` AND jl.account_id = $${params.length}`;
    }
    if (cursor) {
      params.push(cursor);
      query += ` AND jh.id > $${params.length}`;
    }

    query += ` GROUP BY jh.id ORDER BY jh.id LIMIT $${params.length + 1}`;
    params.push(limit + 1);

    const result = await fastify.pg.query(query, params);
    const journals = result.rows.slice(0, limit);
    const nextCursor = result.rows.length > limit ? journals[journals.length - 1].id : null;

    reply.send({
      journals: journals.map(j => ({
        id: j.id,
        journalNumber: j.journal_number,
        accountingDate: j.accounting_date,
        documentDate: j.document_date,
        status: j.status,
        description: j.description,
        transactionCurrency: j.transaction_currency,
        exchangeRate: Number(j.exchange_rate),
        totalDebitFunc: Number(j.total_debit_func),
        totalCreditFunc: Number(j.total_credit_func),
        createdAt: j.created_at,
      })),
      nextCursor,
    });
  });

  fastify.get('/journals/:id', {
    schema: {
      params: JournalParamsSchema,
      response: {
        200: z.object({
          id: z.string().uuid(),
          journalNumber: z.string(),
          accountingDate: z.string(),
          documentDate: z.string(),
          periodId: z.string().uuid(),
          transactionCurrency: z.string(),
          exchangeRate: z.number(),
          functionalCurrency: z.string(),
          description: z.string(),
          descriptionAr: z.string().nullable(),
          status: z.string(),
          postingRuleVersion: z.string(),
          idempotencyKey: z.string(),
          createdBy: z.string().uuid(),
          createdAt: z.string(),
          submittedBy: z.string().uuid().nullable(),
          submittedAt: z.string().nullable(),
          approvedBy: z.string().uuid().nullable(),
          approvedAt: z.string().nullable(),
          postedBy: z.string().uuid().nullable(),
          postedAt: z.string().nullable(),
          reversedBy: z.string().uuid().nullable(),
          reversedAt: z.string().nullable(),
          reversalJournalId: z.string().uuid().nullable(),
          reversalReason: z.string().nullable(),
          reversesJournalId: z.string().uuid().nullable(),
          rejectedBy: z.string().uuid().nullable(),
          rejectedAt: z.string().nullable(),
          rejectionReason: z.string().nullable(),
          cancelledBy: z.string().uuid().nullable(),
          cancelledAt: z.string().nullable(),
          cancellationReason: z.string().nullable(),
          lastEditedBy: z.string().uuid().nullable(),
          lastEditedAt: z.string().nullable(),
          version: z.number().int(),
          lines: z.array(z.object({
            id: z.string().uuid(),
            lineNumber: z.number(),
            accountId: z.string().uuid(),
            accountCode: z.string(),
            accountNameEn: z.string(),
            debitTxn: z.number().nullable(),
            creditTxn: z.number().nullable(),
            debitFunc: z.number(),
            creditFunc: z.number(),
            currency: z.string(),
            exchangeRate: z.number(),
            customerId: z.string().uuid().nullable(),
            supplierId: z.string().uuid().nullable(),
            employeeId: z.string().uuid().nullable(),
            assetId: z.string().uuid().nullable(),
            projectId: z.string().uuid().nullable(),
            costCenterId: z.string().uuid().nullable(),
            departmentId: z.string().uuid().nullable(),
            profitCenterId: z.string().uuid().nullable(),
            branchId: z.string().uuid().nullable(),
            taxCodeId: z.string().uuid().nullable(),
            taxAmountFunc: z.number().nullable(),
            taxClassification: z.string().nullable(),
            description: z.string(),
            descriptionAr: z.string().nullable(),
          })),
        }),
        404: z.object({ error: z.string() }),
      },
      tags: ['Journals'],
      security: [{ bearerAuth: [] }],
    },
    preHandler: [requireEntityContext, requirePermission('accounting.journal.read')],
  }, async (request, reply) => {
    const { id } = request.params;

    const headerResult = await fastify.pg.query(
      `SELECT jh.*, le.base_currency as functional_currency
       FROM journal_header jh
       JOIN legal_entity le ON jh.legal_entity_id = le.id
       WHERE jh.id = $1 AND jh.tenant_id = $2`,
      [id, request.tenantContext!.tenantId]
    );

    if (headerResult.rows.length === 0) {
      reply.code(404).send({ error: 'Journal not found' });
      return;
    }

    const header = headerResult.rows[0];

    const linesResult = await fastify.pg.query(
      `SELECT jl.*, a.code as account_code, a.name_en as account_name_en
       FROM journal_line jl
       JOIN account a ON jl.account_id = a.id
       WHERE jl.journal_id = $1
       ORDER BY jl.line_number`,
      [id]
    );

    reply.send({
      id: header.id,
      journalNumber: header.journal_number,
      accountingDate: header.accounting_date,
      documentDate: header.document_date,
      periodId: header.period_id,
      transactionCurrency: header.transaction_currency,
      exchangeRate: Number(header.exchange_rate),
      functionalCurrency: header.functional_currency,
      description: header.description ?? '',
      descriptionAr: header.description_ar,
      status: header.status,
      postingRuleVersion: header.posting_rule_version ?? '',
      idempotencyKey: header.idempotency_key,
      createdBy: header.created_by,
      createdAt: header.created_at,
      submittedBy: header.submitted_by,
      submittedAt: header.submitted_at,
      approvedBy: header.approved_by,
      approvedAt: header.approved_at,
      postedBy: header.posted_by,
      postedAt: header.posted_at,
      reversedBy: header.reversed_by,
      reversedAt: header.reversed_at,
      reversalJournalId: header.reversal_journal_id,
      reversalReason: header.reversal_reason,
      reversesJournalId: header.reverses_journal_id,
      rejectedBy: header.rejected_by,
      rejectedAt: header.rejected_at,
      rejectionReason: header.rejection_reason,
      cancelledBy: header.cancelled_by,
      cancelledAt: header.cancelled_at,
      cancellationReason: header.cancellation_reason,
      lastEditedBy: header.last_edited_by,
      lastEditedAt: header.last_edited_at,
      version: header.version,
      lines: linesResult.rows.map(l => ({
        id: l.id,
        lineNumber: l.line_number,
        accountId: l.account_id,
        accountCode: l.account_code,
        accountNameEn: l.account_name_en,
        debitTxn: l.debit_txn ? Number(l.debit_txn) : null,
        creditTxn: l.credit_txn ? Number(l.credit_txn) : null,
        debitFunc: Number(l.debit_func),
        creditFunc: Number(l.credit_func),
        currency: l.currency,
        exchangeRate: Number(l.exchange_rate),
        customerId: l.customer_id,
        supplierId: l.supplier_id,
        employeeId: l.employee_id,
        assetId: l.asset_id,
        projectId: l.project_id,
        costCenterId: l.cost_center_id,
        departmentId: l.department_id,
        profitCenterId: l.profit_center_id,
        branchId: l.branch_id,
        taxCodeId: l.tax_code_id,
        taxAmountFunc: l.tax_amount_func ? Number(l.tax_amount_func) : null,
        taxClassification: l.tax_classification,
        description: l.description,
        descriptionAr: l.description_ar,
      })),
    });
  });

  fastify.post('/journals/:id/submit', {
    schema: {
      params: JournalParamsSchema,
      body: z.object({ expectedVersion }),
      response: {
        200: z.object({
          id: z.string().uuid(),
          status: z.string(),
          submittedAt: z.string(),
          version: z.number().int(),
        }),
        400: z.object({ error: z.string() }),
        404: z.object({ error: z.string() }),
        409: VersionConflictSchema,
      },
      tags: ['Journals'],
      security: [{ bearerAuth: [] }],
    },
    preHandler: [requireEntityContext, requirePermission('accounting.journal.submit')],
  }, async (request, reply) => {
    const { id } = request.params;

    const result = await fastify.pg.query(
      `UPDATE journal_header
       SET status = 'SUBMITTED', submitted_by = $1, submitted_at = NOW(),
           rejected_by = NULL, rejected_at = NULL, rejection_reason = NULL
       WHERE id = $2 AND status IN ('DRAFT', 'REJECTED') AND tenant_id = $3 AND version = $4
       RETURNING id, status, submitted_at, version`,
      [(request as any).user.userId, id, request.tenantContext!.tenantId, request.body.expectedVersion]
    );

    if (result.rows.length === 0) {
      await sendNotUpdated(reply, id, request.tenantContext!.tenantId, SUBMIT_RULE, request.body.expectedVersion);
      return;
    }

    const submitted = result.rows[0];
    reply.send({ id: submitted.id, status: submitted.status, submittedAt: submitted.submitted_at, version: submitted.version });
  });

  fastify.post('/journals/:id/approve', {
    schema: {
      params: JournalParamsSchema,
      body: z.object({ expectedVersion }),
      response: {
        200: z.object({
          id: z.string().uuid(),
          status: z.string(),
          approvedAt: z.string(),
          version: z.number().int(),
        }),
        400: z.object({ error: z.string() }),
        404: z.object({ error: z.string() }),
        409: VersionConflictSchema,
      },
      tags: ['Journals'],
      security: [{ bearerAuth: [] }],
    },
    preHandler: [requireEntityContext, requirePermission('accounting.journal.approve')],
  }, async (request, reply) => {
    const { id } = request.params;
    const userId = (request as any).user.userId;

    // Segregation of duties (also enforced by a trigger, migration 20261207130000).
    const current = await fastify.pg.query(
      `SELECT created_by, submitted_by, last_edited_by FROM journal_header WHERE id = $1 AND status = 'SUBMITTED' AND tenant_id = $2`,
      [id, request.tenantContext!.tenantId]
    );
    const journal = current.rows[0];
    if (journal && (journal.created_by === userId || journal.submitted_by === userId)) {
      reply.code(403).send({ error: 'Segregation of duties: you cannot approve a journal you created or submitted' });
      return;
    }
    if (journal && journal.last_edited_by === userId) {
      reply.code(403).send({ error: 'Segregation of duties: you cannot approve a journal you edited' });
      return;
    }

    const result = await fastify.pg.query(
      `UPDATE journal_header
       SET status = 'APPROVED', approved_by = $1, approved_at = NOW()
       WHERE id = $2 AND status = 'SUBMITTED' AND tenant_id = $3 AND version = $4
       RETURNING id, status, approved_at, version`,
      [(request as any).user.userId, id, request.tenantContext!.tenantId, request.body.expectedVersion]
    );

    if (result.rows.length === 0) {
      await sendNotUpdated(reply, id, request.tenantContext!.tenantId, APPROVE_RULE, request.body.expectedVersion);
      return;
    }

    const approved = result.rows[0];
    reply.send({ id: approved.id, status: approved.status, approvedAt: approved.approved_at, version: approved.version });
  });

  // A reviewer sends a submitted (or approved, not yet posted) journal back.
  // The preparer can resubmit it or cancel it.
  fastify.post('/journals/:id/reject', {
    schema: {
      params: JournalParamsSchema,
      body: z.object({ reason: z.string().trim().min(1).max(500), expectedVersion }),
      response: {
        200: z.object({
          id: z.string().uuid(),
          status: z.string(),
          rejectedAt: z.string(),
          version: z.number().int(),
        }),
        400: z.object({ error: z.string() }),
        404: z.object({ error: z.string() }),
        409: VersionConflictSchema,
      },
      tags: ['Journals'],
      security: [{ bearerAuth: [] }],
    },
    preHandler: [requireEntityContext, requirePermission('accounting.journal.approve')],
  }, async (request, reply) => {
    const { id } = request.params;
    const result = await fastify.pg.query(
      `UPDATE journal_header
       SET status = 'REJECTED', rejected_by = $1, rejected_at = NOW(), rejection_reason = $2,
           approved_by = NULL, approved_at = NULL
       WHERE id = $3 AND tenant_id = $4 AND status IN ('SUBMITTED', 'APPROVED') AND version = $5
       RETURNING id, status, rejected_at, version`,
      [(request as any).user.userId, request.body.reason, id, request.tenantContext!.tenantId, request.body.expectedVersion]
    );
    if (result.rows.length === 0) {
      await sendNotUpdated(reply, id, request.tenantContext!.tenantId, REJECT_RULE, request.body.expectedVersion);
      return;
    }
    const rejected = result.rows[0];
    reply.send({ id: rejected.id, status: rejected.status, rejectedAt: rejected.rejected_at, version: rejected.version });
  });

  // The preparer withdraws a journal that has not been posted. A posted
  // journal can only be undone by a reversal.
  fastify.post('/journals/:id/cancel', {
    schema: {
      params: JournalParamsSchema,
      body: z.object({ reason: z.string().trim().min(1).max(500).optional(), expectedVersion }),
      response: {
        200: z.object({
          id: z.string().uuid(),
          status: z.string(),
          cancelledAt: z.string(),
          version: z.number().int(),
        }),
        400: z.object({ error: z.string() }),
        404: z.object({ error: z.string() }),
        409: VersionConflictSchema,
      },
      tags: ['Journals'],
      security: [{ bearerAuth: [] }],
    },
    preHandler: [requireEntityContext, requirePermission('accounting.journal.delete')],
  }, async (request, reply) => {
    const { id } = request.params;
    const result = await fastify.pg.query(
      `UPDATE journal_header
       SET status = 'CANCELLED', cancelled_by = $1, cancelled_at = NOW(), cancellation_reason = $2
       WHERE id = $3 AND tenant_id = $4 AND status IN ('DRAFT', 'SUBMITTED', 'REJECTED') AND version = $5
       RETURNING id, status, cancelled_at, version`,
      [(request as any).user.userId, request.body.reason ?? null, id, request.tenantContext!.tenantId, request.body.expectedVersion]
    );
    if (result.rows.length === 0) {
      await sendNotUpdated(reply, id, request.tenantContext!.tenantId, CANCEL_RULE, request.body.expectedVersion);
      return;
    }
    const cancelled = result.rows[0];
    reply.send({ id: cancelled.id, status: cancelled.status, cancelledAt: cancelled.cancelled_at, version: cancelled.version });
  });

  /**
   * Why a status-changing UPDATE matched no row: 404 if the journal isn't in
   * this tenant, 400 naming its status if the action doesn't apply to it,
   * else 409 because it changed since the client loaded it.
   */
  async function sendNotUpdated(
    reply: any,
    id: string,
    tenantId: string,
    rule: { allowed: string[]; message: string },
    expected?: number
  ) {
    const found = await fastify.pg.query('SELECT status, version FROM journal_header WHERE id = $1 AND tenant_id = $2', [id, tenantId]);
    if (found.rows.length === 0) {
      reply.code(404).send({ error: 'Journal not found' });
      return;
    }
    const { status, version } = found.rows[0] as { status: string; version: number };
    if (!rule.allowed.includes(status)) {
      const hint = status === 'POSTED' ? '; reverse a posted journal instead' : '';
      reply.code(400).send({ error: `${rule.message}; this journal is ${status}${hint}` });
      return;
    }
    reply.code(409).send(versionConflict(expected ?? version, version));
  }

  const SUBMIT_RULE = { allowed: ['DRAFT', 'REJECTED'], message: 'Only DRAFT or REJECTED journals can be submitted' };
  const APPROVE_RULE = { allowed: ['SUBMITTED'], message: 'Only SUBMITTED journals can be approved' };
  const REJECT_RULE = { allowed: ['SUBMITTED', 'APPROVED'], message: 'Only SUBMITTED or APPROVED journals can be rejected' };
  const CANCEL_RULE = { allowed: ['DRAFT', 'SUBMITTED', 'REJECTED'], message: 'Only DRAFT, SUBMITTED or REJECTED journals can be cancelled' };
  const POST_RULE = { allowed: ['APPROVED'], message: 'Only APPROVED journals can be posted' };
  const EDIT_RULE = { allowed: ['DRAFT', 'REJECTED'], message: 'Only DRAFT or REJECTED journals can be edited' };

  fastify.post('/journals/:id/post', {
    schema: {
      params: JournalParamsSchema,
      body: z.object({ expectedVersion }),
      response: {
        200: z.object({
          id: z.string().uuid(),
          journalNumber: z.string(),
          status: z.string(),
          postedAt: z.string(),
          version: z.number().int(),
        }),
        400: z.object({ error: z.string() }),
        404: z.object({ error: z.string() }),
        409: VersionConflictSchema,
      },
      tags: ['Journals'],
      security: [{ bearerAuth: [] }],
    },
    preHandler: [requireEntityContext, requirePermission('accounting.journal.post')],
  }, async (request, reply) => {
    const { id } = request.params;

    // Check journal status and validate
    const journalResult = await fastify.pg.query(
      `SELECT jh.*, le.base_currency as functional_currency, p.state as period_state
       FROM journal_header jh
       JOIN legal_entity le ON jh.legal_entity_id = le.id
       JOIN period p ON jh.period_id = p.id
       WHERE jh.id = $1 AND jh.tenant_id = $2`,
      [id, request.tenantContext!.tenantId]
    );

    if (journalResult.rows.length === 0) {
      reply.code(404).send({ error: 'Journal not found' });
      return;
    }

    const journal = journalResult.rows[0];

    if (journal.status !== 'APPROVED') {
      reply.code(400).send({ error: 'Journal must be approved before posting' });
      return;
    }

    if (journal.version !== request.body.expectedVersion) {
      reply.code(409).send(versionConflict(request.body.expectedVersion, journal.version));
      return;
    }

    if (!['OPEN', 'SOFT_CLOSE'].includes(journal.period_state)) {
      reply.code(400).send({ error: `Period is ${journal.period_state}, cannot post` });
      return;
    }

    // Validate balance one more time
    const linesResult = await fastify.pg.query(
      'SELECT COALESCE(SUM(debit_func),0) as total_debit, COALESCE(SUM(credit_func),0) as total_credit FROM journal_line WHERE journal_id = $1',
      [id]
    );
    const totalDebit = new Decimal(linesResult.rows[0].total_debit || 0);
    const totalCredit = new Decimal(linesResult.rows[0].total_credit || 0);

    // Stored amounts are exact NUMERIC(19,4) values, so they must balance exactly.
    if (!totalDebit.equals(totalCredit)) {
      reply.code(400).send({ error: `Journal unbalanced: DR ${totalDebit.toFixed(4)} ≠ CR ${totalCredit.toFixed(4)}` });
      return;
    }

    // Post, publish the outbox event and, for a reversal, update the journal it
    // reverses: all or nothing.
    const postedResult = await fastify.pg.transaction(async (client) => {
      const updated = await client.query(
        `UPDATE journal_header
         SET status = 'POSTED', posted_by = $1, posted_at = NOW()
         WHERE id = $2 AND status = 'APPROVED' AND tenant_id = $3 AND version = $4
         RETURNING id, journal_number, status, posted_at, version`,
        [(request as any).user.userId, id, request.tenantContext!.tenantId, request.body.expectedVersion]
      );
      if (updated.rows.length === 0) return updated;

      await client.query(
        `INSERT INTO outbox_event (aggregate_type, aggregate_id, event_type, payload, metadata, created_at)
         VALUES ($1, $2, $3, $4, $5, NOW())`,
        [
          'journal_entry',
          id,
          'journal_posted',
          JSON.stringify({
            journalId: id,
            journalNumber: journal.journal_number,
            legalEntityId: journal.legal_entity_id,
            accountingDate: journal.accounting_date,
            postedBy: (request as any).user.userId,
          }),
          JSON.stringify({ postedAt: new Date().toISOString() }),
        ]
      );

      if (journal.reverses_journal_id) {
        await completeReversal(client, journal.reverses_journal_id, id, (request as any).user.userId);
      }
      return updated;
    });

    if (postedResult.rows.length === 0) {
      // Changed between the checks above and the update.
      await sendNotUpdated(reply, id, request.tenantContext!.tenantId, POST_RULE, request.body.expectedVersion);
      return;
    }

    const posted = postedResult.rows[0];
    reply.send({ id: posted.id, journalNumber: posted.journal_number, status: posted.status, postedAt: posted.posted_at, version: posted.version });
  });

  fastify.post('/journals/:id/reverse', {
    schema: {
      params: JournalParamsSchema,
      body: ReverseJournalSchema,
      response: {
        201: z.object({
          id: z.string().uuid(),
          journalNumber: z.string(),
          status: z.string(),
          reversesJournalId: z.string().uuid(),
        }),
        400: z.object({ error: z.string() }),
      },
      tags: ['Journals'],
      security: [{ bearerAuth: [] }],
    },
    preHandler: [requireEntityContext, requirePermission('accounting.journal.reverse')],
  }, async (request, reply) => {
    const { id } = request.params;
    const { reversalDate, reversalReason, reversalType, lines } = request.body;

    const originalResult = await fastify.pg.query(
      `SELECT jh.*, le.base_currency as functional_currency
       FROM journal_header jh
       JOIN legal_entity le ON jh.legal_entity_id = le.id
       WHERE jh.id = $1 AND jh.tenant_id = $2`,
      [id, request.tenantContext!.tenantId]
    );

    if (originalResult.rows.length === 0) {
      reply.code(404).send({ error: 'Journal not found' });
      return;
    }

    const original = originalResult.rows[0];

    if (original.status !== 'POSTED') {
      reply.code(400).send({ error: 'Only posted journals can be reversed' });
      return;
    }

    if (original.reversed_at) {
      reply.code(400).send({ error: 'Journal already reversed' });
      return;
    }

    if (original.source === YEAR_END_CLOSE_SOURCE) {
      // The statements treat closing journals specially; a reversal of one
      // would read as income and expenses. Close again after adjusting instead.
      reply.code(400).send({ error: "A year-end closing journal can't be reversed; post the adjustment and close the year again" });
      return;
    }

    // Validate reversal date period
    const periodResult = await fastify.pg.query(
      `SELECT p.id, p.state FROM period p
       JOIN fiscal_calendar fc ON p.fiscal_calendar_id = fc.id
       WHERE fc.legal_entity_id = $1 AND $2 BETWEEN p.start_date AND p.end_date`,
      [original.legal_entity_id, reversalDate]
    );
    if (periodResult.rows.length === 0 || !['OPEN', 'SOFT_CLOSE'].includes(periodResult.rows[0].state)) {
      reply.code(400).send({ error: 'Reversal date not in open period' });
      return;
    }

    // Create the reversal as a DRAFT journal. The original stays POSTED; it is
    // marked REVERSED when posted reversals cover all of it (see /post).
    const result = await fastify.pg.transaction(async (client) => {
      // Serialize reversals of this journal, so two can't both take the same amount.
      await client.query('SELECT id FROM journal_header WHERE id = $1 FOR UPDATE', [id]);
      const originalLines = await client.query(
        'SELECT * FROM journal_line WHERE journal_id = $1 ORDER BY line_number',
        [id]
      );
      // What other reversals already take, per original line. Rejected and
      // cancelled reversals release their amounts.
      const taken = await client.query(
        `SELECT l.source_line_reference AS line_id, SUM(l.debit_func + l.credit_func)::text AS amount
         FROM journal_line l
         JOIN journal_header r ON r.id = l.journal_id
         WHERE r.reverses_journal_id = $1 AND r.status NOT IN ('REJECTED', 'CANCELLED')
         GROUP BY l.source_line_reference`,
        [id]
      );
      const alreadyReversed = new Map<string, string>(taken.rows.map((r: any) => [r.line_id, r.amount]));

      const built = buildReversalLines(originalLines.rows, reversalType, lines, alreadyReversed);
      if ('error' in built) return built;

      const previous = await client.query(
        'SELECT count(*)::int AS n FROM journal_header WHERE reverses_journal_id = $1',
        [id]
      );
      const n = previous.rows[0].n as number;
      const reversalJournalNumber = `REV-${original.journal_number}${n === 0 ? '' : `-${n + 1}`}`;

      const headerResult = await client.query(
        `INSERT INTO journal_header (tenant_id, legal_entity_id, journal_number, source, document_reference, accounting_date, document_date, period_id, transaction_currency, exchange_rate, functional_currency, description, description_ar, attachment_ids, status, posting_rule_version, idempotency_key, created_by, created_at, reverses_journal_id, reversal_reason)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, 'DRAFT', $15, $16, $17, NOW(), $18, $19)
         RETURNING id, journal_number, status, accounting_date`,
        [
          original.tenant_id,
          original.legal_entity_id,
          reversalJournalNumber,
          'REVERSAL',
          JSON.stringify({ type: 'journal_entry', id: original.id, number: original.journal_number }),
          reversalDate,
          reversalDate,
          periodResult.rows[0].id,
          original.transaction_currency,
          original.exchange_rate,
          original.functional_currency,
          `Reversal of ${original.journal_number}: ${reversalReason}`,
          null,
          [],
          original.posting_rule_version,
          `reversal_${original.id}_${randomUUID()}`,
          (request as any).user.userId,
          original.id,
          reversalReason,
        ]
      );

      for (let index = 0; index < built.lines.length; index++) {
        const revLine = built.lines[index]!;
        await client.query(
          `INSERT INTO journal_line (journal_id, line_number, account_id, debit_txn, credit_txn, debit_func, credit_func, currency, exchange_rate, customer_id, supplier_id, employee_id, asset_id, project_id, cost_center_id, department_id, profit_center_id, branch_id, tax_code_id, tax_amount_func, tax_classification, description, description_ar, source_line_reference)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22, $23, $24)`,
          [
            headerResult.rows[0].id,
            index + 1,
            revLine.account_id,
            revLine.debit_txn,
            revLine.credit_txn,
            revLine.debit_func,
            revLine.credit_func,
            revLine.currency,
            revLine.exchange_rate,
            revLine.customer_id,
            revLine.supplier_id,
            revLine.employee_id,
            revLine.asset_id,
            revLine.project_id,
            revLine.cost_center_id,
            revLine.department_id,
            revLine.profit_center_id,
            revLine.branch_id,
            revLine.tax_code_id,
            revLine.tax_amount_func,
            revLine.tax_classification,
            revLine.description,
            revLine.description_ar,
            revLine.source_line_reference,
          ]
        );
      }

      return { reversal: headerResult.rows[0] };
    });

    if ('error' in result) {
      reply.code(400).send({ error: result.error });
      return;
    }

    reply.code(201).send({
      id: result.reversal.id,
      journalNumber: result.reversal.journal_number,
      status: result.reversal.status,
      reversesJournalId: original.id,
    });
  });

  // ==================== POSTING RULES ====================

  fastify.post('/entities/:entityId/posting-rules', {
    schema: {
      params: z.object({ entityId: z.string().uuid() }),
      body: CreatePostingRuleSchema,
      response: {
        201: z.object({
          id: z.string().uuid(),
          eventType: z.string(),
          version: z.string(),
        }),
      },
      tags: ['Posting Rules'],
      security: [{ bearerAuth: [] }],
    },
    preHandler: [requireEntityContext, requirePermission('accounting.postingrule.create')],
  }, async (request, reply) => {
    const { entityId } = request.params;
    const { eventType, version, effectiveFrom, effectiveTo, conditions, accountResolution, dimensionResolution, taxResolution, fxRateSelection } = request.body;

    const result = await fastify.pg.query(
      `INSERT INTO posting_rule (legal_entity_id, event_type, version, effective_from, effective_to, conditions, account_resolution, dimension_resolution, tax_resolution, fx_rate_selection, is_active, created_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, true, NOW(), NOW())
       RETURNING id, event_type, version`,
      [entityId, eventType, version, effectiveFrom, effectiveTo || null, JSON.stringify(conditions || []), JSON.stringify(accountResolution), JSON.stringify(dimensionResolution || []), JSON.stringify(taxResolution || []), JSON.stringify(fxRateSelection || {})]
    );

    reply.code(201).send(result.rows[0]);
  });

  fastify.get('/entities/:entityId/posting-rules', {
    schema: {
      params: z.object({ entityId: z.string().uuid() }),
      response: {
        200: z.object({
          rules: z.array(z.object({
            id: z.string().uuid(),
            eventType: z.string(),
            version: z.string(),
            effectiveFrom: z.string(),
            effectiveTo: z.string().nullable(),
            isActive: z.boolean(),
          })),
        }),
      },
      tags: ['Posting Rules'],
      security: [{ bearerAuth: [] }],
    },
    preHandler: [requireEntityContext, requirePermission('accounting.postingrule.read')],
  }, async (request, reply) => {
    const { entityId } = request.params;

    const result = await fastify.pg.query(
      'SELECT id, event_type, version, effective_from, effective_to, is_active FROM posting_rule WHERE legal_entity_id = $1 ORDER BY event_type, version',
      [entityId]
    );

    reply.send({ rules: result.rows });
  });

  // ==================== YEAR-END CLOSE ====================

  // Close a fiscal year: one posted journal, dated the year end, takes every
  // revenue and expense balance of the year to zero against retained earnings.
  // Closing again later (after a late adjustment) closes only what is left.
  fastify.post('/entities/:entityId/fiscal-years/:fiscalYearId/close', {
    schema: {
      params: z.object({ entityId: z.string().uuid(), fiscalYearId: z.string().uuid() }),
      body: z.object({ retainedEarningsAccountId: z.string().uuid() }),
      response: {
        201: z.object({
          journalId: z.string().uuid(),
          journalNumber: z.string(),
          fiscalYear: z.number().int(),
          accountingDate: z.string(),
          netProfit: z.number(),
          accountsClosed: z.number().int(),
        }),
        400: z.object({ error: z.string() }),
        404: z.object({ error: z.string() }),
        409: z.object({ error: z.string() }),
      },
      tags: ['Period Close'],
      security: [{ bearerAuth: [] }],
    },
    preHandler: [requireEntityContext, requirePermission('accounting.period.close')],
  }, async (request, reply) => {
    const { entityId, fiscalYearId } = request.params;
    const { retainedEarningsAccountId } = request.body;
    const tenantId = request.tenantContext!.tenantId;
    const userId = (request as any).user.userId;

    const yearResult = await fastify.pg.query(
      `SELECT fc.year, fc.start_date::text AS start_date, fc.end_date::text AS end_date, le.base_currency
       FROM fiscal_calendar fc JOIN legal_entity le ON le.id = fc.legal_entity_id
       WHERE fc.id = $1 AND fc.legal_entity_id = $2 AND le.tenant_id = $3`,
      [fiscalYearId, entityId, tenantId]
    );
    if (yearResult.rows.length === 0) {
      reply.code(404).send({ error: 'Fiscal year not found' });
      return;
    }
    const fy = yearResult.rows[0] as { year: number; start_date: string; end_date: string; base_currency: string };

    const reAccount = await fastify.pg.query(
      `SELECT a.account_type FROM account a JOIN chart_of_accounts coa ON coa.id = a.chart_of_accounts_id
       WHERE a.id = $1 AND coa.legal_entity_id = $2`,
      [retainedEarningsAccountId, entityId]
    );
    if (reAccount.rows.length === 0 || reAccount.rows[0].account_type !== 'EQUITY') {
      reply.code(400).send({ error: 'The retained earnings account must be an equity account of this entity' });
      return;
    }

    const yearEndPeriod = await fastify.pg.query(
      `SELECT id, state FROM period WHERE fiscal_calendar_id = $1 AND $2::date BETWEEN start_date AND end_date`,
      [fiscalYearId, fy.end_date]
    );
    if (yearEndPeriod.rows.length === 0) {
      reply.code(409).send({ error: `No period of FY${fy.year} covers its last day (${fy.end_date})` });
      return;
    }
    if (!['OPEN', 'SOFT_CLOSE'].includes(yearEndPeriod.rows[0].state)) {
      reply.code(409).send({ error: `The period containing ${fy.end_date} is ${yearEndPeriod.rows[0].state}; reopen it to close the year` });
      return;
    }

    const label = `Year-end close FY${fy.year}`;
    const outcome = await fastify.pg.transaction(async (client) => {
      // One close of a year at a time, so two can't both close the same balances.
      await client.query(`SELECT pg_advisory_xact_lock(hashtext('year_end_close:' || $1))`, [fiscalYearId]);

      // Every journal of the year must be posted, reversed or cancelled first:
      // one posted later would be left open.
      const pending = await client.query(
        `SELECT COUNT(*)::int AS n FROM journal_header
         WHERE legal_entity_id = $1 AND accounting_date BETWEEN $2::date AND $3::date
           AND status IN ('DRAFT', 'SUBMITTED', 'APPROVED', 'REJECTED')`,
        [entityId, fy.start_date, fy.end_date]
      );
      if (pending.rows[0].n > 0) {
        return { error: `${pending.rows[0].n} journal(s) dated in FY${fy.year} are not posted or cancelled yet` };
      }

      // Balances include earlier closing journals of the year.
      const balances = await client.query(
        `SELECT a.id AS account_id, a.code AS account_code,
                SUM(jl.debit_func)::text AS debit, SUM(jl.credit_func)::text AS credit
         FROM journal_line jl
         JOIN journal_header jh ON jh.id = jl.journal_id
         JOIN account a ON a.id = jl.account_id
         WHERE jh.legal_entity_id = $1 AND jh.posted_at IS NOT NULL
           AND jh.accounting_date BETWEEN $2::date AND $3::date
           AND a.account_type IN ('REVENUE', 'EXPENSE')
         GROUP BY a.id, a.code
         ORDER BY a.code`,
        [entityId, fy.start_date, fy.end_date]
      );
      const entry = buildClosingEntry(balances.rows, retainedEarningsAccountId, label);
      if (entry.lines.length === 0) {
        return { error: `Nothing to close: every revenue and expense account of FY${fy.year} is at zero` };
      }

      const earlier = await client.query(
        `SELECT COUNT(*)::int AS n FROM journal_header
         WHERE legal_entity_id = $1 AND source = $2 AND accounting_date BETWEEN $3::date AND $4::date`,
        [entityId, YEAR_END_CLOSE_SOURCE, fy.start_date, fy.end_date]
      );
      const run = earlier.rows[0].n + 1;
      const journalNumber = run === 1 ? `YEC-${fy.year}` : `YEC-${fy.year}-${run}`;

      const header = await client.query(
        `INSERT INTO journal_header (
           tenant_id, legal_entity_id, journal_number, source, accounting_date, document_date, period_id,
           transaction_currency, exchange_rate, functional_currency, description, status, idempotency_key,
           created_by, posted_by, posted_at
         ) VALUES ($1, $2, $3, $4, $5, $5, $6, $7, 1, $7, $8, 'POSTED', $9, $10, $10, NOW())
         RETURNING id`,
        [tenantId, entityId, journalNumber, YEAR_END_CLOSE_SOURCE, fy.end_date, yearEndPeriod.rows[0].id,
          fy.base_currency, label, `year-end-close:${fiscalYearId}:${run}`, userId]
      );
      const journalId = header.rows[0].id as string;
      for (const [i, line] of entry.lines.entries()) {
        await client.query(
          `INSERT INTO journal_line (journal_id, line_number, account_id, debit_txn, credit_txn, debit_func, credit_func,
             currency, exchange_rate, description)
           VALUES ($1, $2, $3, $4, $5, $4, $5, $6, 1, $7)`,
          [journalId, i + 1, line.accountId, Money.toString(line.debit), Money.toString(line.credit), fy.base_currency, line.description]
        );
      }
      await client.query(
        `INSERT INTO outbox_event (aggregate_type, aggregate_id, event_type, payload, metadata, created_at)
         VALUES ('journal_entry', $1, 'journal_posted', $2, $3, NOW())`,
        [
          journalId,
          JSON.stringify({ journalId, journalNumber, legalEntityId: entityId, accountingDate: fy.end_date, postedBy: userId }),
          JSON.stringify({ postedAt: new Date().toISOString(), yearEndClose: { fiscalYearId, fiscalYear: fy.year } }),
        ]
      );
      return { journalId, journalNumber, entry };
    });

    if ('error' in outcome) {
      reply.code(409).send({ error: outcome.error as string });
      return;
    }
    reply.code(201).send({
      journalId: outcome.journalId,
      journalNumber: outcome.journalNumber,
      fiscalYear: fy.year,
      accountingDate: fy.end_date,
      netProfit: Money.toNumber(outcome.entry.netProfit),
      accountsClosed: outcome.entry.accountsClosed,
    });
  });

  // ==================== REPORTING ====================

  fastify.get('/entities/:entityId/reports/trial-balance', {
    schema: {
      params: z.object({ entityId: z.string().uuid() }),
      querystring: TrialBalanceQuerySchema,
      response: {
        200: z.object({
          reportDate: z.string(),
          fromDate: z.string(),
          toDate: z.string(),
          currency: z.string(),
          accounts: z.array(z.object({
            accountId: z.string().uuid(),
            accountCode: z.string(),
            accountNameEn: z.string(),
            accountNameAr: z.string(),
            accountType: z.string(),
            openingDebit: z.number(),
            openingCredit: z.number(),
            periodDebit: z.number(),
            periodCredit: z.number(),
            closingDebit: z.number(),
            closingCredit: z.number(),
          })),
          totals: z.object({
            totalOpeningDebit: z.number(),
            totalOpeningCredit: z.number(),
            totalPeriodDebit: z.number(),
            totalPeriodCredit: z.number(),
            totalClosingDebit: z.number(),
            totalClosingCredit: z.number(),
          }),
        }),
        400: z.object({ error: z.string() }),
      },
      tags: ['Reporting'],
      security: [{ bearerAuth: [] }],
    },
    preHandler: [requireEntityContext, requirePermission('accounting.report.view')],
  }, async (request, reply) => {
    const { entityId } = request.params;
    const { periodId, accountingDate, currency, includeZeroBalances } = request.query;

    const entity = await fastify.pg.query('SELECT base_currency FROM legal_entity WHERE id = $1', [entityId]);
    const baseCurrency = entity.rows[0].base_currency as string;
    if (currency && currency !== baseCurrency) {
      reply.code(400).send({ error: `The trial balance is only available in the entity's functional currency (${baseCurrency})` });
      return;
    }

    const window = await resolveReportWindow(fastify, entityId, periodId, accountingDate);
    if ('error' in window) {
      reply.code(400).send({ error: window.error });
      return;
    }
    const { fromDate, toDate } = window;

    // Every journal that reached the ledger: posted_at stays set when a posted
    // journal is later REVERSED (its posted reversal offsets it).
    const result = await fastify.pg.query(
      `SELECT a.id AS account_id, a.code AS account_code, a.name_en AS account_name_en,
              a.name_ar AS account_name_ar, a.account_type,
              COALESCE(SUM(l.debit_func) FILTER (WHERE l.accounting_date < $2::date), 0)::text AS before_debit,
              COALESCE(SUM(l.credit_func) FILTER (WHERE l.accounting_date < $2::date), 0)::text AS before_credit,
              COALESCE(SUM(l.debit_func) FILTER (WHERE l.accounting_date >= $2::date), 0)::text AS period_debit,
              COALESCE(SUM(l.credit_func) FILTER (WHERE l.accounting_date >= $2::date), 0)::text AS period_credit
       FROM account a
       JOIN chart_of_accounts coa ON coa.id = a.chart_of_accounts_id
       LEFT JOIN (
         SELECT jl.account_id, jl.debit_func, jl.credit_func, jh.accounting_date
         FROM journal_line jl
         JOIN journal_header jh ON jh.id = jl.journal_id
         WHERE jh.legal_entity_id = $1 AND jh.posted_at IS NOT NULL AND jh.accounting_date <= $3::date
       ) l ON l.account_id = a.id
       WHERE coa.legal_entity_id = $1
       GROUP BY a.id, a.code, a.name_en, a.name_ar, a.account_type
       ORDER BY a.code`,
      [entityId, fromDate, toDate]
    );

    const tb = buildTrialBalance(result.rows, includeZeroBalances);
    const n = Money.toNumber;
    reply.send({
      reportDate: toDate,
      fromDate,
      toDate,
      currency: baseCurrency,
      accounts: tb.accounts.map((l) => ({
        ...l,
        openingDebit: n(l.openingDebit),
        openingCredit: n(l.openingCredit),
        periodDebit: n(l.periodDebit),
        periodCredit: n(l.periodCredit),
        closingDebit: n(l.closingDebit),
        closingCredit: n(l.closingCredit),
      })),
      totals: {
        totalOpeningDebit: n(tb.totals.totalOpeningDebit),
        totalOpeningCredit: n(tb.totals.totalOpeningCredit),
        totalPeriodDebit: n(tb.totals.totalPeriodDebit),
        totalPeriodCredit: n(tb.totals.totalPeriodCredit),
        totalClosingDebit: n(tb.totals.totalClosingDebit),
        totalClosingCredit: n(tb.totals.totalClosingCredit),
      },
    });
  });

  // Drill-down: the posted lines behind one account's trial balance row, in
  // the same window, with the same opening, movements and closing.
  fastify.get('/entities/:entityId/reports/trial-balance/accounts/:accountId/lines', {
    schema: {
      params: z.object({ entityId: z.string().uuid(), accountId: z.string().uuid() }),
      querystring: TrialBalanceLinesQuerySchema,
      response: {
        200: z.object({
          account: z.object({
            accountId: z.string().uuid(),
            accountCode: z.string(),
            accountNameEn: z.string(),
            accountNameAr: z.string(),
            accountType: z.string(),
          }),
          fromDate: z.string(),
          toDate: z.string(),
          currency: z.string(),
          opening: DebitCreditSchema,
          period: DebitCreditSchema,
          closing: DebitCreditSchema,
          lines: z.array(z.object({
            journalId: z.string().uuid(),
            journalNumber: z.string(),
            journalStatus: z.string(),
            source: z.string(),
            accountingDate: z.string(),
            journalDescription: z.string().nullable(),
            lineNumber: z.number(),
            description: z.string().nullable(),
            transactionCurrency: z.string(),
            debit: z.number(),
            credit: z.number(),
            /** Opening plus every line up to this one, as debit minus credit. */
            runningBalance: z.number(),
          })),
          pagination: z.object({ limit: z.number(), offset: z.number(), total: z.number(), hasMore: z.boolean() }),
        }),
        400: z.object({ error: z.string() }),
        404: z.object({ error: z.string() }),
      },
      tags: ['Reporting'],
      security: [{ bearerAuth: [] }],
    },
    preHandler: [requireEntityContext, requirePermission('accounting.report.view')],
  }, async (request, reply) => {
    const { entityId, accountId } = request.params;
    const { periodId, accountingDate, currency, limit, offset } = request.query;

    const entity = await fastify.pg.query('SELECT base_currency FROM legal_entity WHERE id = $1', [entityId]);
    const baseCurrency = entity.rows[0].base_currency as string;
    if (currency && currency !== baseCurrency) {
      reply.code(400).send({ error: `The trial balance is only available in the entity's functional currency (${baseCurrency})` });
      return;
    }

    const accountResult = await fastify.pg.query(
      `SELECT a.id AS account_id, a.code AS account_code, a.name_en AS account_name_en,
              a.name_ar AS account_name_ar, a.account_type
       FROM account a
       JOIN chart_of_accounts coa ON coa.id = a.chart_of_accounts_id
       JOIN legal_entity le ON le.id = coa.legal_entity_id
       WHERE a.id = $1 AND coa.legal_entity_id = $2 AND le.tenant_id = $3`,
      [accountId, entityId, request.tenantContext!.tenantId]
    );
    if (accountResult.rows.length === 0) {
      reply.code(404).send({ error: 'Account not found' });
      return;
    }
    const account = accountResult.rows[0];

    const window = await resolveReportWindow(fastify, entityId, periodId, accountingDate);
    if ('error' in window) {
      reply.code(400).send({ error: window.error });
      return;
    }
    const { fromDate, toDate } = window;

    // Same ledger filter as the trial balance: posted (posted_at stays set on
    // a REVERSED journal), on or before the window end.
    const ledger = `FROM journal_line jl
       JOIN journal_header jh ON jh.id = jl.journal_id
       WHERE jl.account_id = $1 AND jh.legal_entity_id = $2 AND jh.posted_at IS NOT NULL`;
    const summary = (await fastify.pg.query(
      `SELECT COALESCE(SUM(jl.debit_func) FILTER (WHERE jh.accounting_date < $3::date), 0)::text AS before_debit,
              COALESCE(SUM(jl.credit_func) FILTER (WHERE jh.accounting_date < $3::date), 0)::text AS before_credit,
              COALESCE(SUM(jl.debit_func) FILTER (WHERE jh.accounting_date >= $3::date), 0)::text AS period_debit,
              COALESCE(SUM(jl.credit_func) FILTER (WHERE jh.accounting_date >= $3::date), 0)::text AS period_credit,
              COUNT(*) FILTER (WHERE jh.accounting_date >= $3::date)::int AS line_count
       ${ledger} AND jh.accounting_date <= $4::date`,
      [accountId, entityId, fromDate, toDate]
    )).rows[0];
    const row = buildTrialBalance([{ ...account, ...summary }], true).accounts[0]!;
    const openingNet = Money.sub(row.openingDebit, row.openingCredit);

    // The running sum is taken over the whole window before LIMIT/OFFSET, so
    // every page carries the right balance.
    const lines = await fastify.pg.query(
      `SELECT jh.id AS journal_id, jh.journal_number, jh.status, jh.source, jh.accounting_date::text AS accounting_date,
              jh.description AS journal_description, jl.line_number, jl.description, jl.currency,
              jl.debit_func::text AS debit, jl.credit_func::text AS credit,
              SUM(jl.debit_func - jl.credit_func) OVER (
                ORDER BY jh.accounting_date, jh.posted_at, jh.journal_number, jl.line_number, jl.id
                ROWS UNBOUNDED PRECEDING
              )::text AS running
       ${ledger} AND jh.accounting_date BETWEEN $3::date AND $4::date
       ORDER BY jh.accounting_date, jh.posted_at, jh.journal_number, jl.line_number, jl.id
       LIMIT $5 OFFSET $6`,
      [accountId, entityId, fromDate, toDate, limit, offset]
    );

    const n = Money.toNumber;
    reply.send({
      account: {
        accountId: account.account_id,
        accountCode: account.account_code,
        accountNameEn: account.account_name_en,
        accountNameAr: account.account_name_ar,
        accountType: account.account_type,
      },
      fromDate,
      toDate,
      currency: baseCurrency,
      opening: { debit: n(row.openingDebit), credit: n(row.openingCredit) },
      period: { debit: n(row.periodDebit), credit: n(row.periodCredit) },
      closing: { debit: n(row.closingDebit), credit: n(row.closingCredit) },
      lines: lines.rows.map((l: any) => ({
        journalId: l.journal_id,
        journalNumber: l.journal_number,
        journalStatus: l.status,
        source: l.source,
        accountingDate: l.accounting_date,
        journalDescription: l.journal_description,
        lineNumber: l.line_number,
        description: l.description,
        transactionCurrency: l.currency,
        debit: n(Money.of(l.debit)),
        credit: n(Money.of(l.credit)),
        runningBalance: n(Money.add(openingNet, l.running)),
      })),
      pagination: { limit, offset, total: summary.line_count, hasMore: offset + lines.rows.length < summary.line_count },
    });
  });

  fastify.get('/entities/:entityId/reports/profit-and-loss', {
    schema: {
      params: z.object({ entityId: z.string().uuid() }),
      querystring: ProfitAndLossQuerySchema,
      response: {
        200: z.object({
          fromDate: z.string(),
          toDate: z.string(),
          currency: z.string(),
          revenue: ProfitAndLossSectionSchema,
          costOfSales: ProfitAndLossSectionSchema,
          grossProfit: z.number(),
          otherIncome: ProfitAndLossSectionSchema,
          distributionCosts: ProfitAndLossSectionSchema,
          administrativeExpenses: ProfitAndLossSectionSchema,
          otherExpenses: ProfitAndLossSectionSchema,
          unclassifiedExpenses: ProfitAndLossSectionSchema,
          operatingProfit: z.number(),
          financeIncome: ProfitAndLossSectionSchema,
          financeCosts: ProfitAndLossSectionSchema,
          profitBeforeTax: z.number(),
          incomeTax: ProfitAndLossSectionSchema,
          netProfit: z.number(),
          otherComprehensiveIncome: z.object({
            notReclassified: ProfitAndLossSectionSchema,
            mayBeReclassified: ProfitAndLossSectionSchema,
            total: z.number(),
          }),
          totalComprehensiveIncome: z.number(),
        }),
        400: z.object({ error: z.string() }),
      },
      tags: ['Reporting'],
      security: [{ bearerAuth: [] }],
    },
    preHandler: [requireEntityContext, requirePermission('accounting.report.view')],
  }, async (request, reply) => {
    const { entityId } = request.params;
    const { currency } = request.query;

    const entity = await fastify.pg.query('SELECT base_currency FROM legal_entity WHERE id = $1', [entityId]);
    const baseCurrency = entity.rows[0].base_currency as string;
    if (currency && currency !== baseCurrency) {
      reply.code(400).send({ error: `The profit and loss statement is only available in the entity's functional currency (${baseCurrency})` });
      return;
    }

    const window = await resolveStatementWindow(fastify, entityId, request.query);
    if ('error' in window) {
      reply.code(400).send({ error: window.error });
      return;
    }
    const { fromDate, toDate } = window;

    // Posted journals (posted_at stays set on a REVERSED one; its reversal offsets it).
    const result = await fastify.pg.query(
      `SELECT a.id AS account_id, a.code AS account_code, a.name_en AS account_name, a.account_type, a.pl_classification,
              a.oci_classification, SUM(jl.debit_func)::text AS debit, SUM(jl.credit_func)::text AS credit
       FROM journal_line jl
       JOIN journal_header jh ON jh.id = jl.journal_id
       JOIN account a ON a.id = jl.account_id
       WHERE jh.legal_entity_id = $1 AND jh.posted_at IS NOT NULL
         AND jh.accounting_date BETWEEN $2::date AND $3::date
         AND (
           a.account_type IN ('REVENUE', 'EXPENSE')
           -- OCI: an OCI reserve's movements from journals that touch something
           -- outside equity (an equity-only journal is a transfer, not OCI).
           OR (a.oci_classification IS NOT NULL AND EXISTS (
             SELECT 1 FROM journal_line ol JOIN account oa ON oa.id = ol.account_id
             WHERE ol.journal_id = jh.id AND oa.account_type <> 'EQUITY'))
         )
         -- The closing journal moves the year's profit to retained earnings; it is not income or expense.
         AND jh.source <> '${YEAR_END_CLOSE_SOURCE}'
       GROUP BY a.id, a.code, a.name_en, a.account_type, a.pl_classification, a.oci_classification
       ORDER BY a.code`,
      [entityId, fromDate, toDate]
    );

    const pl = buildProfitAndLoss(result.rows);
    const section = (sec: ProfitAndLossSection) => ({
      accounts: sec.accounts.map((l) => ({ ...l, amount: Money.toNumber(l.amount) })),
      total: Money.toNumber(sec.total),
    });
    reply.send({
      fromDate,
      toDate,
      currency: baseCurrency,
      revenue: section(pl.revenue),
      costOfSales: section(pl.costOfSales),
      grossProfit: Money.toNumber(pl.grossProfit),
      otherIncome: section(pl.otherIncome),
      distributionCosts: section(pl.distributionCosts),
      administrativeExpenses: section(pl.administrativeExpenses),
      otherExpenses: section(pl.otherExpenses),
      unclassifiedExpenses: section(pl.unclassifiedExpenses),
      operatingProfit: Money.toNumber(pl.operatingProfit),
      financeIncome: section(pl.financeIncome),
      financeCosts: section(pl.financeCosts),
      profitBeforeTax: Money.toNumber(pl.profitBeforeTax),
      incomeTax: section(pl.incomeTax),
      netProfit: Money.toNumber(pl.netProfit),
      otherComprehensiveIncome: {
        notReclassified: section(pl.otherComprehensiveIncome.notReclassified),
        mayBeReclassified: section(pl.otherComprehensiveIncome.mayBeReclassified),
        total: Money.toNumber(pl.otherComprehensiveIncome.total),
      },
      totalComprehensiveIncome: Money.toNumber(pl.totalComprehensiveIncome),
    });
  });

  // Cash flow statement, indirect method: net profit adjusted by the movements
  // of every non-cash account, grouped by each account's cash flow
  // classification. Same window options as the P&L.
  fastify.get('/entities/:entityId/reports/cash-flow', {
    schema: {
      params: z.object({ entityId: z.string().uuid() }),
      querystring: ProfitAndLossQuerySchema,
      response: {
        200: z.object({
          fromDate: z.string(),
          toDate: z.string(),
          currency: z.string(),
          method: z.literal('INDIRECT'),
          operating: z.object({
            netProfit: z.number(),
            reclassified: z.array(CashFlowLineSchema),
            changes: z.array(CashFlowLineSchema),
            total: z.number(),
          }),
          investing: CashFlowSectionSchema,
          financing: CashFlowSectionSchema,
          unclassified: CashFlowSectionSchema,
          netChange: z.number(),
          openingCash: z.number(),
          closingCash: z.number(),
          difference: z.number(),
          balanced: z.boolean(),
        }),
        400: z.object({ error: z.string() }),
      },
      tags: ['Reporting'],
      security: [{ bearerAuth: [] }],
    },
    preHandler: [requireEntityContext, requirePermission('accounting.report.view')],
  }, async (request, reply) => {
    const { entityId } = request.params;
    const { currency } = request.query;

    const entity = await fastify.pg.query('SELECT base_currency FROM legal_entity WHERE id = $1', [entityId]);
    const baseCurrency = entity.rows[0].base_currency as string;
    if (currency && currency !== baseCurrency) {
      reply.code(400).send({ error: `The cash flow statement is only available in the entity's functional currency (${baseCurrency})` });
      return;
    }

    const window = await resolveStatementWindow(fastify, entityId, request.query);
    if ('error' in window) {
      reply.code(400).send({ error: window.error });
      return;
    }
    const { fromDate, toDate } = window;

    // Posted journals (posted_at stays set on a REVERSED one; its reversal offsets it).
    const result = await fastify.pg.query(
      `SELECT a.id AS account_id, a.code AS account_code, a.name_en AS account_name, a.account_type, a.cash_flow_classification,
              COALESCE(SUM(jl.debit_func) FILTER (WHERE jh.accounting_date < $2::date), 0)::text AS before_debit,
              COALESCE(SUM(jl.credit_func) FILTER (WHERE jh.accounting_date < $2::date), 0)::text AS before_credit,
              COALESCE(SUM(jl.debit_func) FILTER (WHERE jh.accounting_date >= $2::date), 0)::text AS period_debit,
              COALESCE(SUM(jl.credit_func) FILTER (WHERE jh.accounting_date >= $2::date), 0)::text AS period_credit
       FROM journal_line jl
       JOIN journal_header jh ON jh.id = jl.journal_id
       JOIN account a ON a.id = jl.account_id
       WHERE jh.legal_entity_id = $1 AND jh.posted_at IS NOT NULL AND jh.accounting_date <= $3::date
         -- A closing journal has no cash effect: leaving it out keeps net profit
         -- the year's profit rather than zero.
         AND jh.source <> '${YEAR_END_CLOSE_SOURCE}'
       GROUP BY a.id, a.code, a.name_en, a.account_type, a.cash_flow_classification
       ORDER BY a.code`,
      [entityId, fromDate, toDate]
    );

    const cf = buildCashFlow(result.rows);
    const n = Money.toNumber;
    const lines = (l: CashFlowLine[]) => l.map((x) => ({ ...x, amount: n(x.amount) }));
    reply.send({
      fromDate,
      toDate,
      currency: baseCurrency,
      method: 'INDIRECT' as const,
      operating: {
        netProfit: n(cf.operating.netProfit),
        reclassified: lines(cf.operating.reclassified),
        changes: lines(cf.operating.changes),
        total: n(cf.operating.total),
      },
      investing: { accounts: lines(cf.investing.accounts), total: n(cf.investing.total) },
      financing: { accounts: lines(cf.financing.accounts), total: n(cf.financing.total) },
      unclassified: { accounts: lines(cf.unclassified.accounts), total: n(cf.unclassified.total) },
      netChange: n(cf.netChange),
      openingCash: n(cf.openingCash),
      closingCash: n(cf.closingCash),
      difference: n(cf.difference),
      balanced: cf.balanced,
    });
  });

  // Statement of changes in equity: each equity account, and earnings not yet
  // closed to equity, from opening to closing. Same window options as the P&L.
  fastify.get('/entities/:entityId/reports/changes-in-equity', {
    schema: {
      params: z.object({ entityId: z.string().uuid() }),
      querystring: ProfitAndLossQuerySchema,
      response: {
        200: z.object({
          fromDate: z.string(),
          toDate: z.string(),
          currency: z.string(),
          components: z.array(z.object({
            accountId: z.string().uuid().nullable(),
            accountCode: z.string().nullable(),
            name: z.string(),
            ...EquityMovementsSchema,
          })),
          total: z.object(EquityMovementsSchema),
        }),
        400: z.object({ error: z.string() }),
      },
      tags: ['Reporting'],
      security: [{ bearerAuth: [] }],
    },
    preHandler: [requireEntityContext, requirePermission('accounting.report.view')],
  }, async (request, reply) => {
    const { entityId } = request.params;
    const { currency } = request.query;

    const entity = await fastify.pg.query('SELECT base_currency FROM legal_entity WHERE id = $1', [entityId]);
    const baseCurrency = entity.rows[0].base_currency as string;
    if (currency && currency !== baseCurrency) {
      reply.code(400).send({ error: `The statement of changes in equity is only available in the entity's functional currency (${baseCurrency})` });
      return;
    }

    const window = await resolveStatementWindow(fastify, entityId, request.query);
    if ('error' in window) {
      reply.code(400).send({ error: window.error });
      return;
    }
    const { fromDate, toDate } = window;

    // Posted journals (posted_at stays set on a REVERSED one; its reversal
    // offsets it). A journal made only of equity lines, or a year-end close,
    // moves amounts between equity components: a transfer.
    const result = await fastify.pg.query(
      `WITH j AS (
         SELECT jh.id, jh.accounting_date,
                bool_and(a.account_type = 'EQUITY') OR bool_or(jh.source = '${YEAR_END_CLOSE_SOURCE}') AS transfer
         FROM journal_header jh
         JOIN journal_line jl ON jl.journal_id = jh.id
         JOIN account a ON a.id = jl.account_id
         WHERE jh.legal_entity_id = $1 AND jh.posted_at IS NOT NULL AND jh.accounting_date <= $3::date
         GROUP BY jh.id, jh.accounting_date
       )
       SELECT a.id AS account_id, a.code AS account_code, a.name_en AS account_name, a.account_type, a.oci_classification,
              COALESCE(SUM(jl.credit_func - jl.debit_func) FILTER (WHERE j.accounting_date < $2::date), 0)::text AS before_net,
              COALESCE(SUM(jl.credit_func) FILTER (WHERE j.accounting_date >= $2::date AND NOT j.transfer), 0)::text AS increases,
              COALESCE(SUM(jl.debit_func) FILTER (WHERE j.accounting_date >= $2::date AND NOT j.transfer), 0)::text AS decreases,
              COALESCE(SUM(jl.credit_func - jl.debit_func) FILTER (WHERE j.accounting_date >= $2::date AND j.transfer), 0)::text AS transfer_net
       FROM j
       JOIN journal_line jl ON jl.journal_id = j.id
       JOIN account a ON a.id = jl.account_id
       WHERE a.account_type IN ('EQUITY', 'REVENUE', 'EXPENSE')
       GROUP BY a.id, a.code, a.name_en, a.account_type, a.oci_classification
       ORDER BY a.code`,
      [entityId, fromDate, toDate]
    );

    const soce = buildChangesInEquity(result.rows);
    const n = Money.toNumber;
    const movements = (m: EquityMovements) => ({
      opening: n(m.opening),
      profit: n(m.profit),
      otherComprehensiveIncome: n(m.otherComprehensiveIncome),
      comprehensiveIncome: n(m.comprehensiveIncome),
      contributions: n(m.contributions),
      distributions: n(m.distributions),
      transfers: n(m.transfers),
      closing: n(m.closing),
    });
    reply.send({
      fromDate,
      toDate,
      currency: baseCurrency,
      components: soce.components.map((c) => ({ accountId: c.accountId, accountCode: c.accountCode, name: c.name, ...movements(c) })),
      total: movements(soce.total),
    });
  });

  fastify.get('/entities/:entityId/reports/balance-sheet', {
    schema: {
      params: z.object({ entityId: z.string().uuid() }),
      querystring: FinancialStatementQuerySchema,
      response: {
        200: z.object({
          reportDate: z.string(),
          currency: z.string(),
          assets: ClassifiedSectionSchema,
          liabilities: ClassifiedSectionSchema,
          equity: z.object({
            accounts: z.array(z.object({ accountCode: z.string(), accountName: z.string(), amount: z.number() })),
            currentEarnings: z.number(),
            total: z.number(),
          }),
          totalLiabilitiesAndEquity: z.number(),
          difference: z.number(),
          balanced: z.boolean(),
        }),
        400: z.object({ error: z.string() }),
      },
      tags: ['Reporting'],
      security: [{ bearerAuth: [] }],
    },
    preHandler: [requireEntityContext, requirePermission('accounting.report.view')],
  }, async (request, reply) => {
    const { entityId } = request.params;
    const { periodId, accountingDate, currency } = request.query;

    const entity = await fastify.pg.query('SELECT base_currency FROM legal_entity WHERE id = $1', [entityId]);
    const baseCurrency = entity.rows[0].base_currency as string;
    if (currency && currency !== baseCurrency) {
      reply.code(400).send({ error: `The balance sheet is only available in the entity's functional currency (${baseCurrency})` });
      return;
    }

    // As of: the given date, else the end of the given period, else today.
    let asOf = accountingDate ?? new Date().toISOString().slice(0, 10);
    if (!accountingDate && periodId) {
      const period = await fastify.pg.query(
        `SELECT p.end_date::text AS end_date FROM period p
         JOIN fiscal_calendar fc ON fc.id = p.fiscal_calendar_id
         WHERE p.id = $1 AND fc.legal_entity_id = $2`,
        [periodId, entityId]
      );
      if (period.rows.length === 0) {
        reply.code(400).send({ error: 'Period not found for this entity' });
        return;
      }
      asOf = period.rows[0].end_date;
    }

    // Every journal that reached the ledger: posted_at is set on POSTED journals
    // and stays set when a journal is later REVERSED (its reversal offsets it).
    const result = await fastify.pg.query(
      `SELECT a.code AS account_code, a.name_en AS account_name, a.account_type, a.balance_sheet_classification,
              SUM(jl.debit_func)::text AS debit, SUM(jl.credit_func)::text AS credit
       FROM journal_line jl
       JOIN journal_header jh ON jh.id = jl.journal_id
       JOIN account a ON a.id = jl.account_id
       WHERE jh.legal_entity_id = $1 AND jh.posted_at IS NOT NULL AND jh.accounting_date <= $2::date
       GROUP BY a.id, a.code, a.name_en, a.account_type, a.balance_sheet_classification
       ORDER BY a.code`,
      [entityId, asOf]
    );

    const sheet = buildBalanceSheet(result.rows);
    const lines = (l: Array<{ accountCode: string; accountName: string; amount: Money }>) =>
      l.map((x) => ({ ...x, amount: Money.toNumber(x.amount) }));
    const group = (g: StatementGroup) => ({ accounts: lines(g.accounts), total: Money.toNumber(g.total) });
    const section = (c: ClassifiedSection) => ({
      current: group(c.current),
      nonCurrent: group(c.nonCurrent),
      unclassified: group(c.unclassified),
      total: Money.toNumber(c.total),
    });

    reply.send({
      reportDate: asOf,
      currency: baseCurrency,
      assets: section(sheet.assets),
      liabilities: section(sheet.liabilities),
      equity: {
        accounts: lines(sheet.equity.accounts),
        currentEarnings: Money.toNumber(sheet.equity.currentEarnings),
        total: Money.toNumber(sheet.equity.total),
      },
      totalLiabilitiesAndEquity: Money.toNumber(sheet.totalLiabilitiesAndEquity),
      difference: Money.toNumber(sheet.difference),
      balanced: sheet.balanced,
    });
  });
}