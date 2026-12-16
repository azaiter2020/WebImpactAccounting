import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { requirePermission } from '../../middleware/auth.js';
import { requireEntityContext } from '../../middleware/tenant-context.js';
import { Money } from '@impact-erp/domain';
import { runDepreciation } from './depreciation.js';
import { parseRequest } from '../../utils/request-validation.js';
import { withIdempotencyLock } from '../../services/idempotency.js';
import { Refusal, createPostedJournal } from '../ar-ap-cash/document-posting.js';
import { reconcileAssets } from './asset-reconciliation.js';
import { payrollRoutes } from './payroll-routes.js';
import { assetDisposalRoutes, disposalAccountProblem } from './asset-disposal.js';
import { refusal } from '../../utils/refusal.js';
import { budgetRoutes } from './budgets.js';

const dateSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

const AssetCategorySchema = z.object({
  code: z.string().min(1).max(50),
  name: z.string().min(1).max(255),
  depreciationMethod: z.enum(['STRAIGHT_LINE', 'DECLINING_BALANCE', 'UNITS_OF_PRODUCTION']).default('STRAIGHT_LINE'),
  usefulLifeMonths: z.number().int().positive(),
  // Declining balance: the multiple of the straight-line rate (2 = double declining). Defaults to 2.
  decliningBalanceFactor: z.number().positive().max(10).optional(),
  residualValueMethod: z.enum(['NONE', 'FIXED', 'PERCENTAGE']).default('NONE'),
  assetAccountId: z.string().uuid().optional(),
  accumulatedDepreciationAccountId: z.string().uuid().optional(),
  depreciationExpenseAccountId: z.string().uuid().optional(),
  /** Gain or loss on disposal: a revenue or expense account. */
  disposalAccountId: z.string().uuid().optional(),
});

const AssetSchema = z.object({
  categoryId: z.string().uuid(),
  assetNumber: z.string().min(1).max(100),
  name: z.string().min(1).max(255),
  description: z.string().optional(),
  acquisitionDate: dateSchema,
  inServiceDate: dateSchema,
  acquisitionCost: z.number().min(0),
  residualValue: z.number().min(0).default(0),
  // Units of production: the units the asset is expected to produce over its life.
  totalUnits: z.number().positive().optional(),
  // The acquisition journal debits the category's asset account and credits
  // this one (the bank, a payable, a clearing account). Left out, nothing is
  // posted: the asset's cost reached the ledger another way, such as a supplier
  // invoice coded to the asset account (the asset reconciliation lists it).
  creditAccountId: z.string().uuid().optional(),
  /** Older name of creditAccountId. */
  cashAccountId: z.string().uuid().optional(),
  /** Older field: accepted only as the category's asset account, which is always the one debited. */
  acquisitionAccountId: z.string().uuid().optional(),
  idempotencyKey: z.string().min(1).max(255),
}).superRefine((a, ctx) => {
  if (a.residualValue > a.acquisitionCost) ctx.addIssue({ code: 'custom', path: ['residualValue'], message: 'The residual value cannot be more than the cost' });
  if (a.inServiceDate < a.acquisitionDate) ctx.addIssue({ code: 'custom', path: ['inServiceDate'], message: 'An asset cannot be in service before it is acquired' });
  if (a.creditAccountId && a.cashAccountId && a.creditAccountId !== a.cashAccountId) {
    ctx.addIssue({ code: 'custom', path: ['cashAccountId'], message: 'Give creditAccountId only' });
  }
});

/** Each account a category names, the account type it must be: accumulated depreciation is a contra-asset. */
const CATEGORY_ACCOUNTS = [
  { field: 'assetAccountId', label: 'asset', role: 'asset', type: 'ASSET' },
  { field: 'accumulatedDepreciationAccountId', label: 'accumulated depreciation', role: 'accumulated_depreciation', type: 'ASSET' },
  { field: 'depreciationExpenseAccountId', label: 'depreciation expense', role: 'depreciation_expense', type: 'EXPENSE' },
] as const;

type Queryable = { query: (text: string, params?: unknown[]) => Promise<{ rows: unknown[] }> };

/** The active accounts of the company among the ids, by id. */
async function companyAccounts(pg: Queryable, entityId: string, ids: string[]) {
  const rows = (await pg.query(
    `SELECT a.id, a.code, a.account_type, a.is_active FROM account a JOIN chart_of_accounts c ON c.id = a.chart_of_accounts_id
     WHERE c.legal_entity_id = $1 AND a.id = ANY($2::uuid[])`,
    [entityId, ids]
  )).rows as Array<{ id: string; code: string; account_type: string; is_active: boolean }>;
  return new Map(rows.map((r) => [r.id, r]));
}

async function categoryAccountsProblem(pg: Queryable, entityId: string, body: Partial<Record<(typeof CATEGORY_ACCOUNTS)[number]['field'], string | undefined>>) {
  const ids = CATEGORY_ACCOUNTS.map((c) => body[c.field]).filter((id): id is string => Boolean(id));
  if (ids.length === 0) return null;
  const found = await companyAccounts(pg, entityId, ids);
  for (const check of CATEGORY_ACCOUNTS) {
    const id = body[check.field];
    if (!id) continue;
    const account = found.get(id);
    if (!account) return refusal('category_account_other', `The ${check.label} account is not an account of this company`, { role: check.role });
    if (!account.is_active) return refusal('category_account_inactive', `The ${check.label} account ${account.code} is not active`, { role: check.role, account: account.code });
    if (account.account_type !== check.type) {
      return refusal('category_account_type', `The ${check.label} account ${account.code} must be ${check.type === 'ASSET' ? 'an asset' : 'an expense'} account`,
        { role: check.role, account: account.code, needed: check.type.toLowerCase() });
    }
  }
  if (body.assetAccountId && body.assetAccountId === body.accumulatedDepreciationAccountId) {
    return refusal('category_accounts_same', 'The asset and accumulated depreciation accounts must differ');
  }
  return null;
}

const AssetUsageSchema = z.object({
  units: z.number().min(0),
  note: z.string().max(1000).optional(),
});

const DepreciationRunSchema = z.object({
  runDate: dateSchema,
  periodId: z.string().uuid().optional(),
  idempotencyKey: z.string().min(1).max(255),
});

const TaxTransactionSchema = z.object({
  taxCodeId: z.string().uuid(),
  transactionDate: dateSchema,
  documentType: z.enum(['SALE', 'PURCHASE', 'PAYMENT', 'ADJUSTMENT']),
  documentId: z.string().uuid().optional(),
  documentNumber: z.string().max(100).optional(),
  taxableAmount: z.number(),
  taxAmount: z.number().min(0),
  direction: z.enum(['OUTPUT', 'INPUT', 'WHT']),
  idempotencyKey: z.string().min(1).max(255),
});

const ProjectSchema = z.object({
  code: z.string().min(1).max(50),
  name: z.string().min(1).max(255),
  customerId: z.string().uuid().optional(),
  startDate: dateSchema.optional(),
  endDate: dateSchema.optional(),
  budgetAmount: z.number().min(0).default(0),
});

const ProjectCostSchema = z.object({
  projectId: z.string().uuid(),
  taskId: z.string().uuid().optional(),
  costDate: dateSchema,
  costType: z.enum(['LABOR', 'MATERIAL', 'EXPENSE', 'OTHER']),
  amount: z.number().min(0),
  documentReference: z.string().max(255).optional(),
});

export async function assetsTaxPayrollProjectsRoutes(fastify: FastifyInstance) {
  async function registerAsset(request: FastifyRequest<{ Params: { entityId: string } }>, body: z.infer<typeof AssetSchema>) {
    const entityId = request.params.entityId;
    const { tenantId, userId } = request.tenantContext!;
    const category = (await fastify.pg.query(
      'SELECT id, code, asset_account_id, depreciation_method FROM asset_category WHERE id = $1 AND legal_entity_id = $2',
      [body.categoryId, entityId]
    )).rows[0] as { id: string; code: string; asset_account_id: string | null; depreciation_method: string } | undefined;
    if (!category) throw new Refusal(404, refusal('asset_category_not_found', 'Asset category not found'));
    const byUnits = category.depreciation_method === 'UNITS_OF_PRODUCTION';
    if (byUnits && body.totalUnits === undefined) throw new Refusal(400, refusal('asset_units_needed', 'A units-of-production asset needs totalUnits'));
    if (!byUnits && body.totalUnits !== undefined) throw new Refusal(400, refusal('asset_units_not_applicable', 'totalUnits applies only to units-of-production assets'));
    if (body.acquisitionAccountId && body.acquisitionAccountId !== category.asset_account_id) {
      throw new Refusal(400, refusal('acquisition_account_not_category', `An acquisition is debited to the category's asset account; acquisitionAccountId is not category ${category.code}'s`, { category: category.code }));
    }

    const creditAccountId = body.creditAccountId ?? body.cashAccountId;
    const cost = Money.round(body.acquisitionCost);
    const posting = Boolean(creditAccountId) && Money.isPositive(cost);
    if (creditAccountId) {
      if (!category.asset_account_id) {
        throw new Refusal(422, { ...refusal('category_no_asset_account', `Category ${category.code} has no asset account to debit`, { category: category.code }), missingCategoryAccount: 'asset' });
      }
      const account = (await companyAccounts(fastify.pg, entityId, [creditAccountId])).get(creditAccountId);
      if (!account) throw new Refusal(400, refusal('credit_account_other', 'The account to credit is not an account of this company'));
      if (!account.is_active) throw new Refusal(400, refusal('credit_account_inactive', `The account to credit, ${account.code}, is not active`, { account: account.code }));
      if (creditAccountId === category.asset_account_id) throw new Refusal(400, refusal('credit_account_is_asset', 'The account to credit is the asset account itself'));
    }
    if (posting) {
      const period = (await fastify.pg.query(
        `SELECT p.state FROM period p JOIN fiscal_calendar f ON f.id = p.fiscal_calendar_id
         WHERE f.legal_entity_id = $1 AND p.start_date <= $2::date AND p.end_date >= $2::date
         ORDER BY p.start_date DESC LIMIT 1`,
        [entityId, body.acquisitionDate]
      )).rows[0] as { state: string } | undefined;
      if (!period) throw new Refusal(422, refusal('period_missing_on', `No fiscal period covers ${body.acquisitionDate}`, { day: body.acquisitionDate }));
    }

    const asset = (await fastify.pg.query(
      `INSERT INTO fixed_asset (
        tenant_id, legal_entity_id, category_id, asset_number, name, description,
        acquisition_date, in_service_date, acquisition_cost, accumulated_depreciation,
        residual_value, current_book_value, status, idempotency_key, created_by, total_units
      ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,0,$10,$9,'ACTIVE',$11,$12,$13)
      RETURNING id, asset_number, name, acquisition_cost, current_book_value, total_units, status, journal_id`,
      [
        tenantId, entityId, body.categoryId, body.assetNumber, body.name, body.description || null,
        body.acquisitionDate, body.inServiceDate, Money.toString(cost), body.residualValue,
        body.idempotencyKey, userId, body.totalUnits ?? null,
      ]
    )).rows[0];

    if (posting) {
      const currency = String((await fastify.pg.query('SELECT base_currency FROM legal_entity WHERE id = $1', [entityId])).rows[0].base_currency).trim();
      const amount = Money.toString(cost);
      const journal = await createPostedJournal(fastify, request, {
        entityId,
        accountingDate: body.acquisitionDate,
        transactionCurrency: currency,
        exchangeRate: '1',
        description: `Asset acquisition ${body.assetNumber}`,
        idempotencyKey: `asset-acquisition-post:${asset.id}`,
        source: 'ASSET_ACQUISITION',
        documentReference: { assetId: asset.id, assetNumber: body.assetNumber },
        lines: [
          { accountId: category.asset_account_id!, side: 'debit', txn: amount, func: amount },
          { accountId: creditAccountId!, side: 'credit', txn: amount, func: amount },
        ],
      });
      await fastify.pg.query('UPDATE fixed_asset SET journal_id = $1 WHERE id = $2', [journal.id, asset.id]);
      asset.journal_id = journal.id;
    }
    return asset;
  }

  fastify.addHook('preHandler', async (request: any, reply: any) => {
    await fastify.authenticateToken(request, reply);
    await fastify.requireTenantContext(request, reply);
  });

  fastify.post(
    '/entities/:entityId/asset-categories',
    { preHandler: [requireEntityContext, requirePermission('assets.category.manage')] },
    async (request: any, reply: any) => {
      const body = parseRequest(AssetCategorySchema, request.body);
      const accountProblem = await categoryAccountsProblem(fastify.pg, request.params.entityId, body);
      if (accountProblem) return reply.code(400).send(accountProblem);
      const disposalProblem = body.disposalAccountId ? await disposalAccountProblem(fastify.pg, request.params.entityId, body.disposalAccountId) : null;
      if (disposalProblem) return reply.code(400).send(disposalProblem);
      const declining = body.depreciationMethod === 'DECLINING_BALANCE';
      if (!declining && body.decliningBalanceFactor !== undefined) {
        return reply.code(400).send(refusal('declining_factor_not_applicable', 'decliningBalanceFactor applies only to DECLINING_BALANCE'));
      }
      const result = await fastify.pg.query(
        `INSERT INTO asset_category (
          tenant_id, legal_entity_id, code, name, depreciation_method,
          useful_life_months, residual_value_method, asset_account_id,
          accumulated_depreciation_account_id, depreciation_expense_account_id, declining_balance_factor, disposal_account_id
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
        RETURNING id, code, name, depreciation_method, useful_life_months, declining_balance_factor, disposal_account_id, is_active`,
        [
          request.tenantContext.tenantId, request.params.entityId, body.code, body.name,
          body.depreciationMethod, body.usefulLifeMonths, body.residualValueMethod,
          body.assetAccountId || null, body.accumulatedDepreciationAccountId || null,
          body.depreciationExpenseAccountId || null, declining ? body.decliningBalanceFactor ?? 2 : null, body.disposalAccountId ?? null,
        ]
      );
      reply.code(201).send(result.rows[0]);
    }
  );

  fastify.post(
    '/entities/:entityId/assets',
    { preHandler: [requireEntityContext, requirePermission('assets.asset.create')] },
    async (request: any, reply: any) => {
      const body = parseRequest(AssetSchema, request.body);
      // The same request arriving twice at once: the second waits, then finds the first's record.
      return withIdempotencyLock(fastify.pg, 'fixed_asset', request.params.entityId, body.idempotencyKey, async () => {
        const existing = await fastify.pg.query(
          'SELECT id, asset_number, status FROM fixed_asset WHERE legal_entity_id = $1 AND idempotency_key = $2',
          [request.params.entityId, body.idempotencyKey]
        );
        if (existing.rows.length > 0) return reply.code(200).send(existing.rows[0]);

        try {
          // The asset and its acquisition journal together, or neither.
          const created = await fastify.pg.transaction(() => registerAsset(request, body));
          return reply.code(201).send(created);
        } catch (error) {
          if (error instanceof Refusal) return reply.code(error.status).send(error.body);
          throw error;
        }
      });
    }
  );

  fastify.get<{ Params: { entityId: string } }>(
    '/entities/:entityId/asset-categories',
    { preHandler: [requireEntityContext, requirePermission('assets.asset.read')] },
    async (request) => {
      const result = await fastify.pg.query(
        `SELECT id, code, name, depreciation_method, useful_life_months, declining_balance_factor,
                asset_account_id, accumulated_depreciation_account_id, depreciation_expense_account_id, disposal_account_id, is_active
         FROM asset_category WHERE legal_entity_id = $1 ORDER BY code`,
        [request.params.entityId]
      );
      return { categories: result.rows };
    }
  );

  fastify.get<{ Params: { entityId: string } }>(
    '/entities/:entityId/asset-reconciliation',
    { preHandler: [requireEntityContext, requirePermission('assets.asset.read')] },
    async (request) => {
      const query = parseRequest(z.object({ asOfDate: dateSchema.optional() }), request.query ?? {}, 'query');
      return reconcileAssets(fastify.pg, request.params.entityId, query.asOfDate ?? new Date().toISOString().slice(0, 10));
    }
  );

  fastify.get(
    '/entities/:entityId/assets',
    { preHandler: [requireEntityContext, requirePermission('assets.asset.read')] },
    async (request: any) => {
      const result = await fastify.pg.query(
        `SELECT id, asset_number, name, acquisition_date, acquisition_cost,
                accumulated_depreciation, residual_value, current_book_value, status,
                disposal_date::text AS disposal_date, disposal_proceeds, disposal_gain_loss
         FROM fixed_asset WHERE legal_entity_id = $1 ORDER BY asset_number`,
        [request.params.entityId]
      );
      return { assets: result.rows };
    }
  );

  // Usage of a units-of-production asset in a period. It can be changed until
  // the period has been depreciated; after that, record more in a later period.
  fastify.put(
    '/entities/:entityId/assets/:assetId/usage/:periodId',
    { preHandler: [requireEntityContext, requirePermission('assets.usage.record')] },
    async (request: any, reply: any) => {
      const body = parseRequest(AssetUsageSchema, request.body);
      const { entityId, assetId, periodId } = request.params;
      const outcome = await fastify.pg.transaction(async (client: any) => {
        // Locking the asset waits out a depreciation run, which locks it too.
        const asset = await client.query(
          `SELECT f.id, c.depreciation_method FROM fixed_asset f JOIN asset_category c ON c.id = f.category_id
           WHERE f.id = $1 AND f.legal_entity_id = $2 FOR UPDATE OF f`,
          [assetId, entityId]
        );
        if (asset.rows.length === 0) return { status: 404, body: refusal('asset_not_found', 'Asset not found') };
        if (asset.rows[0].depreciation_method !== 'UNITS_OF_PRODUCTION') {
          return { status: 400, body: refusal('usage_units_only', 'Usage is recorded only for units-of-production assets') };
        }
        const period = await client.query(
          `SELECT p.id FROM period p JOIN fiscal_calendar c ON c.id = p.fiscal_calendar_id
           WHERE p.id = $1 AND c.legal_entity_id = $2`,
          [periodId, entityId]
        );
        if (period.rows.length === 0) return { status: 404, body: refusal('period_not_found', 'Period not found') };
        const run = await client.query(
          'SELECT id FROM depreciation_run WHERE legal_entity_id = $1 AND period_id = $2', [entityId, periodId]
        );
        if (run.rows.length > 0) {
          return { status: 409, body: refusal('usage_period_depreciated', 'This period has been depreciated; record the usage in a later period') };
        }
        const saved = await client.query(
          `INSERT INTO asset_usage (tenant_id, legal_entity_id, asset_id, period_id, units, note, recorded_by)
           VALUES ($1, $2, $3, $4, $5, $6, $7)
           ON CONFLICT (asset_id, period_id) DO UPDATE
             SET units = EXCLUDED.units, note = EXCLUDED.note, recorded_by = EXCLUDED.recorded_by, recorded_at = NOW()
           RETURNING period_id AS "periodId", units, note, recorded_by AS "recordedBy", recorded_at AS "recordedAt"`,
          [request.tenantContext.tenantId, entityId, assetId, periodId, body.units, body.note ?? null, request.tenantContext.userId]
        );
        return { status: 200, body: saved.rows[0] };
      });
      return reply.code(outcome.status).send(outcome.body);
    }
  );

  fastify.get(
    '/entities/:entityId/assets/:assetId/usage',
    { preHandler: [requireEntityContext, requirePermission('assets.asset.read')] },
    async (request: any, reply: any) => {
      const { entityId, assetId } = request.params;
      const asset = await fastify.pg.query(
        'SELECT total_units FROM fixed_asset WHERE id = $1 AND legal_entity_id = $2', [assetId, entityId]
      );
      if (asset.rows.length === 0) return reply.code(404).send(refusal('asset_not_found', 'Asset not found'));
      const usage = await fastify.pg.query(
        `SELECT u.period_id AS "periodId", p.name AS "periodName", p.start_date AS "startDate", p.end_date AS "endDate",
                u.units, u.note, u.recorded_by AS "recordedBy", u.recorded_at AS "recordedAt"
         FROM asset_usage u JOIN period p ON p.id = u.period_id
         WHERE u.asset_id = $1 ORDER BY p.start_date`,
        [assetId]
      );
      const used = usage.rows.reduce((sum: Money, row: any) => Money.add(sum, row.units), Money.ZERO);
      return { totalUnits: asset.rows[0].total_units, unitsRecorded: Money.toString(used), usage: usage.rows };
    }
  );

  fastify.post(
    '/entities/:entityId/depreciation-runs',
    { preHandler: [requireEntityContext, requirePermission('assets.depreciation.run')] },
    async (request: any, reply: any) => {
      const body = parseRequest(DepreciationRunSchema, request.body);
      const outcome = await runDepreciation(fastify, {
        tenantId: request.tenantContext.tenantId, entityId: request.params.entityId, runDate: body.runDate,
        periodId: body.periodId, idempotencyKey: body.idempotencyKey, actorId: request.tenantContext.userId,
      });
      if (outcome.kind === 'problem') return reply.code(outcome.status).send(refusal(outcome.code, outcome.error, outcome.details));
      if (outcome.kind === 'nothing-due') return reply.code(201).send({ skipped: outcome.skipped });
      return reply.code(outcome.kind === 'created' ? 201 : 200).send(outcome.run);
    }
  );

  fastify.get(
    '/entities/:entityId/depreciation-runs',
    { preHandler: [requireEntityContext, requirePermission('assets.asset.read')] },
    async (request: any) => {
      const result = await fastify.pg.query(
        `SELECT id, period_id AS "periodId", run_date AS "runDate", status,
                total_depreciation AS "totalDepreciation", journal_id AS "journalId", created_by AS "createdBy",
                created_at AS "createdAt"
         FROM depreciation_run WHERE legal_entity_id = $1 ORDER BY run_date DESC, created_at DESC`,
        [request.params.entityId]
      );
      return { runs: result.rows };
    }
  );

  fastify.post(
    '/entities/:entityId/tax-transactions',
    { preHandler: [requireEntityContext, requirePermission('tax.transaction.create')] },
    async (request: any, reply: any) => {
      const body = parseRequest(TaxTransactionSchema, request.body);
      // The same request arriving twice at once: the second waits, then finds the first's record.
      return withIdempotencyLock(fastify.pg, 'tax_transaction', request.params.entityId, body.idempotencyKey, async () => {
        const existing = await fastify.pg.query(
          'SELECT id FROM tax_transaction WHERE legal_entity_id = $1 AND idempotency_key = $2',
          [request.params.entityId, body.idempotencyKey]
        );
        if (existing.rows.length > 0) return reply.code(200).send(existing.rows[0]);
        const result = await fastify.pg.query(
          `INSERT INTO tax_transaction (
            tenant_id, legal_entity_id, tax_code_id, transaction_date, document_type,
            document_id, document_number, taxable_amount, tax_amount, direction,
            status, idempotency_key, created_by
          ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'RECORDED',$11,$12)
          RETURNING id, document_type, taxable_amount, tax_amount, direction, status`,
          [
            request.tenantContext.tenantId, request.params.entityId, body.taxCodeId,
            body.transactionDate, body.documentType, body.documentId || null,
            body.documentNumber || null, body.taxableAmount, body.taxAmount,
            body.direction, body.idempotencyKey, request.tenantContext.userId,
          ]
        );
        reply.code(201).send(result.rows[0]);
      });
    }
  );

  fastify.get(
    '/entities/:entityId/tax-summary',
    { preHandler: [requireEntityContext, requirePermission('tax.report.read')] },
    async (request: any) => {
      const dateFrom = typeof request.query?.dateFrom === 'string' ? request.query.dateFrom : null;
      const dateTo = typeof request.query?.dateTo === 'string' ? request.query.dateTo : null;
      const result = await fastify.pg.query(
        `SELECT direction,
                COALESCE(SUM(taxable_amount),0) AS taxable_amount,
                COALESCE(SUM(tax_amount),0) AS tax_amount
         FROM tax_transaction
         WHERE legal_entity_id = $1
           AND ($2::date IS NULL OR transaction_date >= $2::date)
           AND ($3::date IS NULL OR transaction_date <= $3::date)
         GROUP BY direction`,
        [request.params.entityId, dateFrom, dateTo]
      );
      return { summary: result.rows };
    }
  );

  await payrollRoutes(fastify);
  await assetDisposalRoutes(fastify);
  await budgetRoutes(fastify);

  fastify.post(
    '/entities/:entityId/projects',
    { preHandler: [requireEntityContext, requirePermission('projects.project.manage')] },
    async (request: any, reply: any) => {
      const body = parseRequest(ProjectSchema, request.body);
      const result = await fastify.pg.query(
        `INSERT INTO project (
          legal_entity_id, code, name, start_date, end_date, budget_amount, status
        ) VALUES ($1,$2,$3,$4,$5,$6,'ACTIVE')
        RETURNING id, code, name, budget_amount, status`,
        [
          request.params.entityId, body.code, body.name,
          body.startDate || null, body.endDate || null,
          body.budgetAmount,
        ]
      );
      reply.code(201).send(result.rows[0]);
    }
  );

  fastify.get(
    '/entities/:entityId/project-costs',
    { preHandler: [requireEntityContext, requirePermission('projects.project.read')] },
    async (request: any) => {
      const result = await fastify.pg.query(
        `SELECT p.id, p.code, p.name, p.budget_amount,
                COALESCE(SUM(pc.amount),0) AS actual_cost
         FROM project p LEFT JOIN project_cost pc ON pc.project_id = p.id
         WHERE p.legal_entity_id = $1
         GROUP BY p.id, p.code, p.name, p.budget_amount
         ORDER BY p.code`,
        [request.params.entityId]
      );
      return { projects: result.rows };
    }
  );

  fastify.post(
    '/entities/:entityId/project-costs',
    { preHandler: [requireEntityContext, requirePermission('projects.project.manage')] },
    async (request: any, reply: any) => {
      const body = parseRequest(ProjectCostSchema, request.body);
      const project = await fastify.pg.query(
        'SELECT id FROM project WHERE id = $1 AND legal_entity_id = $2',
        [body.projectId, request.params.entityId]
      );
      if (project.rows.length === 0) {
        return reply.code(404).send(refusal('project_not_found', 'Project not found'));
      }
      if (body.taskId) {
        const task = await fastify.pg.query(
          'SELECT id FROM project_task WHERE id = $1 AND project_id = $2',
          [body.taskId, body.projectId]
        );
        if (task.rows.length === 0) {
          return reply.code(404).send(refusal('project_task_not_found', 'Project task not found'));
        }
      }
      const result = await fastify.pg.query(
        `INSERT INTO project_cost (
          tenant_id, project_id, task_id, cost_date, cost_type,
          amount, document_reference, created_by
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
        RETURNING id, project_id, cost_type, amount, cost_date`,
        [
          request.tenantContext.tenantId, body.projectId, body.taskId || null,
          body.costDate, body.costType, body.amount,
          body.documentReference || null, request.tenantContext.userId,
        ]
      );
      reply.code(201).send(result.rows[0]);
    }
  );
}
