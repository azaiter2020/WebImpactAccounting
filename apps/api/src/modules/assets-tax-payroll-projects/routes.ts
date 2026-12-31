import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import { decimal, AMOUNT_LIMIT, SMALLEST_AMOUNT } from '../../utils/decimal.js';
import { requirePermission } from '../../middleware/auth.js';
import { requireEntityContext } from '../../middleware/tenant-context.js';
import { Money } from '@impact-erp/domain';
import { runDepreciation } from './depreciation.js';
import { parseRequest, isoDate } from '../../utils/request-validation.js';
import { withIdempotencyLock } from '../../services/idempotency.js';
import { Refusal, createPostedJournal } from '../ar-ap-cash/document-posting.js';
import { takeSeriesNumber } from '../ar-ap-cash/document-series.js';
import { reconcileAssets } from './asset-reconciliation.js';
import { assetScheduleRoutes } from './asset-schedule.js';
import { payrollRoutes } from './payroll-routes.js';
import { assetDisposalRoutes, disposalAccountProblem } from './asset-disposal.js';
import { assetImpairmentRoutes, impairmentAccountProblem } from './asset-impairment.js';
import { employeeClearanceRoutes } from './employee-clearance.js';
import { assetVerificationRoutes } from './asset-verification.js';
import { employeeLeaveRoutes } from './employee-leave.js';
import { assetPlacementRoutes, PLACEMENT_COLUMNS, PLACEMENT_JOINS, placementOf } from './asset-placement.js';
import { refusal } from '../../utils/refusal.js';
import { personNameSql } from '../../utils/person-name.js';
import { budgetRoutes } from './budgets.js';
import { projectRoutes } from './projects.js';
import { projectTimeRoutes } from './project-time.js';
import { projectProfitRoutes } from './project-profit.js';
import { AssetCreatedOut, AssetDetailOut, AssetListOut, AssetReconciliationOut, AssetRefused, DepreciationRunListOut, DepreciationRunOut, CategoryListOut, CategoryOut, UsageListOut, UsageOut } from './asset-schemas.js';
import { taxRoutes } from './tax.js';
import { BUSINESS_TODAY_SQL, businessToday } from '../../utils/business-day.js';

const dateSchema = isoDate;

const AssetCategorySchema = z.object({
  /** Empty: the next code of the company's series. */
  code: z.string().trim().max(50).default(''),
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
  /** Where impairment losses go; the depreciation expense account when not given. */
  impairmentAccountId: z.string().uuid().optional(),
});

export const AssetSchema = z.object({
  categoryId: z.string().uuid(),
  /** Empty: the next number of the company's fixed asset series. */
  assetNumber: z.string().trim().max(100).default(''),
  name: z.string().min(1).max(255),
  description: z.string().optional(),
  acquisitionDate: dateSchema,
  inServiceDate: dateSchema,
  acquisitionCost: decimal('nonnegative'),
  residualValue: decimal('nonnegative').default('0'),
  // Units of production: the units the asset is expected to produce over its life.
  totalUnits: z.number().min(SMALLEST_AMOUNT).lt(AMOUNT_LIMIT).optional(),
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
  if (Money.gt(a.residualValue, a.acquisitionCost)) ctx.addIssue({ code: 'custom', path: ['residualValue'], message: 'The residual value cannot be more than the cost' });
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
  units: z.number().min(0).lt(AMOUNT_LIMIT),
  note: z.string().max(1000).optional(),
});

const DepreciationRunSchema = z.object({
  runDate: dateSchema,
  periodId: z.string().uuid().optional(),
  idempotencyKey: z.string().min(1).max(255),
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

    const number = body.assetNumber || await takeSeriesNumber(fastify.pg as never, entityId, 'FIXED_ASSET', body.acquisitionDate) || '';
    if (!number) throw new Refusal(400, refusal('asset_number_needed', 'Give the asset a number: the company has no numbering series for fixed assets'));
    if ((await fastify.pg.query('SELECT 1 FROM fixed_asset WHERE legal_entity_id = $1 AND asset_number = $2', [entityId, number])).rows[0]) {
      throw new Refusal(409, refusal('asset_number_taken', `Asset ${number} already exists`, { number }));
    }
    const asset = (await fastify.pg.query(
      `INSERT INTO fixed_asset (
        tenant_id, legal_entity_id, category_id, asset_number, name, description,
        acquisition_date, in_service_date, acquisition_cost, accumulated_depreciation,
        residual_value, current_book_value, status, idempotency_key, created_by, total_units
      ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,0,$10,$9,'ACTIVE',$11,$12,$13)
      RETURNING id, asset_number, name, acquisition_cost, current_book_value, total_units, status, journal_id`,
      [
        tenantId, entityId, body.categoryId, number, body.name, body.description || null,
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
        description: `Asset acquisition ${number}`,
        idempotencyKey: `asset-acquisition-post:${asset.id}`,
        source: 'ASSET_ACQUISITION',
        documentReference: { assetId: asset.id, assetNumber: number },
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

  fastify.addHook('preHandler', async (request, reply) => {
    await fastify.authenticateToken(request, reply);
    await fastify.requireTenantContext(request, reply);
  });

  fastify.post<{ Params: { entityId: string } }>(
    '/entities/:entityId/asset-categories',
    { schema: { body: AssetCategorySchema, response: { 201: CategoryOut, ...AssetRefused } }, preHandler: [requireEntityContext, requirePermission('assets.category.manage')] },
    async (request, reply) => {
      const body = (request.body as z.output<typeof AssetCategorySchema>);
      const accountProblem = await categoryAccountsProblem(fastify.pg, request.params.entityId, body);
      if (accountProblem) return reply.code(400).send(accountProblem);
      const disposalProblem = body.disposalAccountId ? await disposalAccountProblem(fastify.pg, request.params.entityId, body.disposalAccountId) : null;
      if (disposalProblem) return reply.code(400).send(disposalProblem);
      const impairmentProblem = body.impairmentAccountId ? await impairmentAccountProblem(fastify.pg, request.params.entityId, body.impairmentAccountId) : null;
      if (impairmentProblem) return reply.code(400).send(impairmentProblem);
      const declining = body.depreciationMethod === 'DECLINING_BALANCE';
      if (!declining && body.decliningBalanceFactor !== undefined) {
        return reply.code(400).send(refusal('declining_factor_not_applicable', 'decliningBalanceFactor applies only to DECLINING_BALANCE'));
      }
      const result = await fastify.pg.transaction(async (client) => {
        const code = body.code || await takeSeriesNumber(client, request.params.entityId, 'ASSET_CATEGORY');
        return code ? client.query(
        `INSERT INTO asset_category (
          tenant_id, legal_entity_id, code, name, depreciation_method,
          useful_life_months, residual_value_method, asset_account_id,
          accumulated_depreciation_account_id, depreciation_expense_account_id, declining_balance_factor, disposal_account_id, impairment_account_id
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)
        RETURNING id, code, name, depreciation_method, useful_life_months, declining_balance_factor, disposal_account_id, impairment_account_id, is_active`,
        [
          request.tenantContext!.tenantId, request.params.entityId, code, body.name,
          body.depreciationMethod, body.usefulLifeMonths, body.residualValueMethod,
          body.assetAccountId || null, body.accumulatedDepreciationAccountId || null,
          body.depreciationExpenseAccountId || null, declining ? body.decliningBalanceFactor ?? 2 : null, body.disposalAccountId ?? null,
          body.impairmentAccountId ?? null,
        ]
        ) : null;
      });
      if (!result) return reply.code(400).send(refusal('asset_category_code_needed', 'Give the category a code: its numbering series is stopped'));
      reply.code(201).send(result.rows[0]);
    }
  );

  fastify.post<{ Params: { entityId: string } }>(
    '/entities/:entityId/assets',
    { schema: { body: AssetSchema, response: { 200: AssetCreatedOut, 201: AssetCreatedOut, ...AssetRefused } }, preHandler: [requireEntityContext, requirePermission('assets.asset.create')] },
    async (request, reply) => {
      const body = (request.body as z.output<typeof AssetSchema>);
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
          if (error instanceof Refusal) return reply.code(error.status as 400).send(error.body);
          throw error;
        }
      });
    }
  );

  fastify.get<{ Params: { entityId: string } }>(
    '/entities/:entityId/asset-categories',
    { schema: { response: { 200: CategoryListOut } }, preHandler: [requireEntityContext, requirePermission('assets.asset.read')] },
    async (request) => {
      const result = await fastify.pg.query(
        `SELECT id, code, name, depreciation_method, useful_life_months, declining_balance_factor,
                asset_account_id, accumulated_depreciation_account_id, depreciation_expense_account_id, disposal_account_id, impairment_account_id, is_active
         FROM asset_category WHERE legal_entity_id = $1 ORDER BY code`,
        [request.params.entityId]
      );
      return { categories: result.rows };
    }
  );

  const assetReconciliationQuery = z.object({ asOfDate: dateSchema.optional() });
  fastify.get<{ Params: { entityId: string } }>(
    '/entities/:entityId/asset-reconciliation',
    { schema: { querystring: assetReconciliationQuery, response: { 200: AssetReconciliationOut } }, preHandler: [requireEntityContext, requirePermission('assets.asset.read')] },
    async (request) => {
      const query = parseRequest(assetReconciliationQuery, request.query ?? {}, 'query');
      return reconcileAssets(fastify.pg, request.params.entityId, query.asOfDate ?? businessToday());
    }
  );

  fastify.get<{ Params: { entityId: string } }>(
    '/entities/:entityId/assets',
    { schema: { response: { 200: AssetListOut } }, preHandler: [requireEntityContext, requirePermission('assets.asset.read')] },
    async (request) => {
      const result = await fastify.pg.query(
        `SELECT f.id, f.asset_number, f.name, f.acquisition_date, f.acquisition_cost,
                f.accumulated_depreciation, f.accumulated_impairment, f.residual_value, f.current_book_value, f.status,
                f.disposal_date::text AS disposal_date, f.disposal_proceeds, f.disposal_gain_loss,
                (SELECT row_to_json(x) FROM (SELECT ${PLACEMENT_COLUMNS} FROM fixed_asset_placement p ${PLACEMENT_JOINS}
                  WHERE p.asset_id = f.id AND p.effective_date <= ${BUSINESS_TODAY_SQL} ORDER BY p.effective_date DESC LIMIT 1) x) AS placement
         FROM fixed_asset f WHERE f.legal_entity_id = $1 ORDER BY f.asset_number`,
        [request.params.entityId]
      );
      // Where each asset is today (the latest move not in the future), or null when never placed.
      return { assets: result.rows.map((a: { placement: Parameters<typeof placementOf>[0] | null }) => ({ ...a, placement: a.placement ? placementOf(a.placement) : null })) };
    }
  );

  // One asset with its category and every month's depreciation charged, for its printed asset card.
  fastify.get<{ Params: { entityId: string; assetId: string } }>(
    '/entities/:entityId/assets/:assetId',
    { schema: { response: { 200: AssetDetailOut, ...AssetRefused } }, preHandler: [requireEntityContext, requirePermission('assets.asset.read')] },
    async (request, reply) => {
      const { assetId } = parseRequest(z.object({ assetId: z.guid() }), { assetId: request.params.assetId }, 'params');
      const a = (await fastify.pg.query(
        `SELECT f.id, f.asset_number, f.name, f.description, f.status, f.acquisition_date::text AS acquisition_date, f.in_service_date::text AS in_service_date,
                f.acquisition_cost::text AS acquisition_cost, f.residual_value::text AS residual_value, f.accumulated_depreciation::text AS accumulated_depreciation,
                f.accumulated_impairment::text AS accumulated_impairment, f.current_book_value::text AS current_book_value, f.total_units::text AS total_units,
                f.disposal_date::text AS disposal_date, f.disposal_proceeds::text AS disposal_proceeds, f.disposal_gain_loss::text AS disposal_gain_loss,
                f.opening_date::text AS opening_date, f.opening_accumulated_depreciation::text AS opening_accumulated_depreciation,
                aj.journal_number AS journal_number, dj.journal_number AS disposal_journal_number, f.created_at, ${personNameSql('f.created_by')} AS created_by_name,
                c.id AS category_id, c.code AS category_code, c.name AS category_name, c.depreciation_method, c.useful_life_months,
                c.declining_balance_factor::text AS declining_balance_factor
         FROM fixed_asset f JOIN asset_category c ON c.id = f.category_id
         LEFT JOIN journal_header aj ON aj.id = f.journal_id LEFT JOIN journal_header dj ON dj.id = f.disposal_journal_id
         WHERE f.id = $1 AND f.legal_entity_id = $2`,
        [assetId, request.params.entityId]
      )).rows[0];
      if (!a) return reply.code(404).send(refusal('asset_not_found', 'Asset not found'));
      const depreciation = (await fastify.pg.query(
        `SELECT p.name AS period_name, p.end_date::text AS period_end, r.run_date::text AS run_date, l.amount::text AS amount,
                l.opening_book_value::text AS opening, l.closing_book_value::text AS closing, j.journal_number
         FROM depreciation_line l JOIN depreciation_run r ON r.id = l.run_id JOIN period p ON p.id = r.period_id
         LEFT JOIN journal_header j ON j.id = r.journal_id
         WHERE l.asset_id = $1 ORDER BY p.end_date, r.run_date`,
        [assetId]
      )).rows.map((d) => ({ period: d.period_name, periodEnd: d.period_end, runDate: d.run_date, amount: d.amount, opening: d.opening, closing: d.closing, journalNumber: d.journal_number ?? null }));
      return {
        id: a.id, number: a.asset_number, name: a.name, description: a.description ?? null, status: a.status,
        acquisitionDate: a.acquisition_date, inServiceDate: a.in_service_date ?? null,
        cost: a.acquisition_cost, residualValue: a.residual_value, accumulatedDepreciation: a.accumulated_depreciation,
        accumulatedImpairment: a.accumulated_impairment, bookValue: a.current_book_value, totalUnits: a.total_units ?? null,
        category: { id: a.category_id, code: a.category_code, name: a.category_name, method: a.depreciation_method, usefulLifeMonths: a.useful_life_months, decliningFactor: a.declining_balance_factor ?? null },
        journalNumber: a.journal_number ?? null,
        opening: a.opening_date ? { date: a.opening_date, accumulatedDepreciation: a.opening_accumulated_depreciation } : null,
        disposal: a.disposal_date ? { date: a.disposal_date, proceeds: a.disposal_proceeds, gainLoss: a.disposal_gain_loss, journalNumber: a.disposal_journal_number ?? null } : null,
        createdByName: a.created_by_name ?? null, createdAt: new Date(a.created_at).toISOString(),
        depreciation,
      };
    }
  );

  // Usage of a units-of-production asset in a period. It can be changed until
  // the period has been depreciated; after that, record more in a later period.
  fastify.put<{ Params: { entityId: string; assetId: string; periodId: string } }>(
    '/entities/:entityId/assets/:assetId/usage/:periodId',
    { schema: { body: AssetUsageSchema, response: { 200: UsageOut, ...AssetRefused } }, preHandler: [requireEntityContext, requirePermission('assets.usage.record')] },
    async (request, reply) => {
      const body = (request.body as z.output<typeof AssetUsageSchema>);
      const { entityId, assetId, periodId } = request.params;
      const outcome = await fastify.pg.transaction(async (client: PoolClient) => {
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
          [request.tenantContext!.tenantId, entityId, assetId, periodId, body.units, body.note ?? null, request.tenantContext!.userId]
        );
        return { status: 200, body: saved.rows[0] };
      });
      return reply.code(outcome.status as 200).send(outcome.body as never);
    }
  );

  fastify.get<{ Params: { entityId: string; assetId: string } }>(
    '/entities/:entityId/assets/:assetId/usage',
    { schema: { response: { 200: UsageListOut, ...AssetRefused } }, preHandler: [requireEntityContext, requirePermission('assets.asset.read')] },
    async (request, reply) => {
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
      const used = usage.rows.reduce((sum: Money, row: { units: string }) => Money.add(sum, row.units), Money.ZERO);
      return { totalUnits: asset.rows[0].total_units, unitsRecorded: Money.toString(used), usage: usage.rows };
    }
  );

  fastify.post<{ Params: { entityId: string } }>(
    '/entities/:entityId/depreciation-runs',
    { schema: { body: DepreciationRunSchema, response: { 200: DepreciationRunOut, 201: DepreciationRunOut, ...AssetRefused } }, preHandler: [requireEntityContext, requirePermission('assets.depreciation.run')] },
    async (request, reply) => {
      const body = (request.body as z.output<typeof DepreciationRunSchema>);
      const outcome = await runDepreciation(fastify, {
        tenantId: request.tenantContext!.tenantId, entityId: request.params.entityId, runDate: body.runDate,
        periodId: body.periodId, idempotencyKey: body.idempotencyKey, actorId: request.tenantContext!.userId,
      });
      if (outcome.kind === 'problem') return reply.code(outcome.status).send(refusal(outcome.code, outcome.error, outcome.details));
      if (outcome.kind === 'nothing-due') return reply.code(201).send({ skipped: outcome.skipped });
      return reply.code(outcome.kind === 'created' ? 201 : 200).send(outcome.run);
    }
  );

  fastify.get<{ Params: { entityId: string } }>(
    '/entities/:entityId/depreciation-runs',
    { schema: { response: { 200: DepreciationRunListOut } }, preHandler: [requireEntityContext, requirePermission('assets.asset.read')] },
    async (request) => {
      const result = await fastify.pg.query(
        // With the period's name, the journal's number, who ran it (none: the nightly job) and how many assets it charged.
        `SELECT r.id, r.period_id AS "periodId", p.name AS "periodName", p.period_number AS "periodNumber", p.start_date::text AS "periodStart", p.end_date::text AS "periodEnd",
                r.run_date AS "runDate", r.status,
                r.total_depreciation AS "totalDepreciation", r.journal_id AS "journalId", j.journal_number AS "journalNumber",
                r.created_by AS "createdBy", COALESCE(NULLIF(trim(concat_ws(' ', u.profile->>'firstName', u.profile->>'lastName')), ''), u.email) AS "createdByName",
                (SELECT count(*)::int FROM depreciation_line l WHERE l.run_id = r.id) AS "assetCount", r.created_at AS "createdAt"
         FROM depreciation_run r LEFT JOIN period p ON p.id = r.period_id LEFT JOIN journal_header j ON j.id = r.journal_id
         LEFT JOIN "user" u ON u.id = r.created_by
         WHERE r.legal_entity_id = $1 ORDER BY r.run_date DESC, r.created_at DESC`,
        [request.params.entityId]
      );
      return { runs: result.rows };
    }
  );

  await taxRoutes(fastify);
  await payrollRoutes(fastify);
  await assetDisposalRoutes(fastify);
  await assetImpairmentRoutes(fastify);
  await assetPlacementRoutes(fastify);
  await employeeClearanceRoutes(fastify);
  await assetVerificationRoutes(fastify);
  await employeeLeaveRoutes(fastify);
  await assetScheduleRoutes(fastify);
  await budgetRoutes(fastify);
  await projectRoutes(fastify);
  await projectTimeRoutes(fastify);
  await projectProfitRoutes(fastify);
}
