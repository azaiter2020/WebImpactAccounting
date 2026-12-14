import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { requirePermission } from '../../middleware/auth.js';
import { requireEntityContext } from '../../middleware/tenant-context.js';
import { Money, type MoneyInput } from '@impact-erp/domain';
import { runDepreciation } from './depreciation.js';
import { parseRequest } from '../../utils/request-validation.js';
import { withIdempotencyLock } from '../../services/idempotency.js';
import { Refusal, createPostedJournal } from '../ar-ap-cash/document-posting.js';
import { reconcileAssets } from './asset-reconciliation.js';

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
  { field: 'assetAccountId', label: 'asset', type: 'ASSET' },
  { field: 'accumulatedDepreciationAccountId', label: 'accumulated depreciation', type: 'ASSET' },
  { field: 'depreciationExpenseAccountId', label: 'depreciation expense', type: 'EXPENSE' },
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
    if (!account) return `The ${check.label} account is not an account of this company`;
    if (!account.is_active) return `The ${check.label} account ${account.code} is not active`;
    if (account.account_type !== check.type) return `The ${check.label} account ${account.code} must be ${check.type === 'ASSET' ? 'an asset' : 'an expense'} account`;
  }
  if (body.assetAccountId && body.assetAccountId === body.accumulatedDepreciationAccountId) {
    return 'The asset and accumulated depreciation accounts must differ';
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

const PayrollEmployeeSchema = z.object({
  employeeNumber: z.string().min(1).max(100),
  firstName: z.string().min(1).max(100),
  lastName: z.string().min(1).max(100),
  contractStartDate: dateSchema,
  contractEndDate: dateSchema.optional(),
  grossSalary: z.number().min(0).default(0),
  socialSecurityNumber: z.string().max(100).optional(),
  bankAccountRef: z.string().max(100).optional(),
});

const PayrollRunSchema = z.object({
  runNumber: z.string().min(1).max(100),
  payrollDate: dateSchema,
  periodId: z.string().uuid().optional(),
  payrollExpenseAccountId: z.string().uuid().optional(),
  payrollLiabilityAccountId: z.string().uuid().optional(),
  payrollCashAccountId: z.string().uuid().optional(),
  lines: z.array(z.object({
    employeeId: z.string().uuid(),
    grossPay: z.number().min(0),
    employeeDeductions: z.number().min(0).default(0),
    employerContributions: z.number().min(0).default(0),
  })).min(1),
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

const BudgetSchema = z.object({
  name: z.string().min(1).max(255),
  fiscalYear: z.number().int().min(2000).max(2200),
  version: z.string().min(1).max(50).default('1'),
  lines: z.array(z.object({
    accountId: z.string().uuid(),
    costCenterId: z.string().uuid().optional(),
    departmentId: z.string().uuid().optional(),
    periodId: z.string().uuid().optional(),
    amount: z.number().min(0),
  })).default([]),
});

const ProjectCostSchema = z.object({
  projectId: z.string().uuid(),
  taskId: z.string().uuid().optional(),
  costDate: dateSchema,
  costType: z.enum(['LABOR', 'MATERIAL', 'EXPENSE', 'OTHER']),
  amount: z.number().min(0),
  documentReference: z.string().max(255).optional(),
});

async function createSimpleJournal(
  fastify: FastifyInstance,
  request: any,
  params: {
    entityId: string;
    accountingDate: string;
    description: string;
    idempotencyKey: string;
    source: string;
    debitAccountId: string;
    creditAccountId: string;
    amount: MoneyInput;
  }
) {
  const amount = Money.round(params.amount);
  if (!Money.isPositive(amount)) return null;
  const existing = await fastify.pg.query(
    'SELECT id, journal_number, status FROM journal_header WHERE legal_entity_id = $1 AND idempotency_key = $2',
    [params.entityId, params.idempotencyKey]
  );
  if (existing.rows.length > 0) return existing.rows[0];

  const entity = await fastify.pg.query(
    'SELECT base_currency FROM legal_entity WHERE id = $1 AND tenant_id = $2',
    [params.entityId, request.tenantContext.tenantId]
  );
  if (entity.rows.length === 0) throw new Error('Legal entity not found');

  const period = await fastify.pg.query(
    `SELECT p.id FROM period p JOIN fiscal_calendar f ON f.id = p.fiscal_calendar_id
     WHERE f.legal_entity_id = $1 AND p.start_date <= $2::date AND p.end_date >= $2::date
     LIMIT 1`,
    [params.entityId, params.accountingDate]
  );
  if (period.rows.length === 0) throw new Error('No fiscal period covers the accounting date');

  return fastify.pg.transaction(async (client: any) => {
    const header = await client.query(
      `INSERT INTO journal_header (
        tenant_id, legal_entity_id, journal_number, source,
        accounting_date, document_date, period_id, transaction_currency, exchange_rate,
        functional_currency, description, status, idempotency_key, created_by,
        posted_by, posted_at
      ) VALUES ($1,$2,$3,$4,$5,$5,$6,$7,1,$7,$8,'POSTED',$9,$10,$10,NOW())
      RETURNING id, journal_number, status`,
      [
        request.tenantContext.tenantId,
        params.entityId,
        `${params.source}-${Date.now()}`,
        params.source,
        params.accountingDate,
        period.rows[0].id,
        entity.rows[0].base_currency,
        params.description,
        params.idempotencyKey,
        request.tenantContext.userId,
      ]
    );
    await client.query(
      `INSERT INTO journal_line (
        journal_id, line_number, account_id, debit_txn, credit_txn,
        debit_func, credit_func, currency, exchange_rate
      ) VALUES
        ($1,1,$2,$4,0,$4,0,$3,1),
        ($1,2,$5,0,$4,0,$4,$3,1)`,
      [
        header.rows[0].id,
        params.debitAccountId,
        entity.rows[0].base_currency,
        Money.toString(amount),
        params.creditAccountId,
      ]
    );
    return header.rows[0];
  });
}

export async function assetsTaxPayrollProjectsRoutes(fastify: FastifyInstance) {
  async function registerAsset(request: FastifyRequest<{ Params: { entityId: string } }>, body: z.infer<typeof AssetSchema>) {
    const entityId = request.params.entityId;
    const { tenantId, userId } = request.tenantContext!;
    const category = (await fastify.pg.query(
      'SELECT id, code, asset_account_id, depreciation_method FROM asset_category WHERE id = $1 AND legal_entity_id = $2',
      [body.categoryId, entityId]
    )).rows[0] as { id: string; code: string; asset_account_id: string | null; depreciation_method: string } | undefined;
    if (!category) throw new Refusal(404, { error: 'Asset category not found' });
    const byUnits = category.depreciation_method === 'UNITS_OF_PRODUCTION';
    if (byUnits && body.totalUnits === undefined) throw new Refusal(400, { error: 'A units-of-production asset needs totalUnits' });
    if (!byUnits && body.totalUnits !== undefined) throw new Refusal(400, { error: 'totalUnits applies only to units-of-production assets' });
    if (body.acquisitionAccountId && body.acquisitionAccountId !== category.asset_account_id) {
      throw new Refusal(400, { error: `An acquisition is debited to the category's asset account; acquisitionAccountId is not category ${category.code}'s` });
    }

    const creditAccountId = body.creditAccountId ?? body.cashAccountId;
    const cost = Money.round(body.acquisitionCost);
    const posting = Boolean(creditAccountId) && Money.isPositive(cost);
    if (creditAccountId) {
      if (!category.asset_account_id) {
        throw new Refusal(422, { error: `Category ${category.code} has no asset account to debit`, missingCategoryAccount: 'asset' });
      }
      const account = (await companyAccounts(fastify.pg, entityId, [creditAccountId])).get(creditAccountId);
      if (!account) throw new Refusal(400, { error: 'The account to credit is not an account of this company' });
      if (!account.is_active) throw new Refusal(400, { error: `The account to credit, ${account.code}, is not active` });
      if (creditAccountId === category.asset_account_id) throw new Refusal(400, { error: 'The account to credit is the asset account itself' });
    }
    if (posting) {
      const period = (await fastify.pg.query(
        `SELECT p.state FROM period p JOIN fiscal_calendar f ON f.id = p.fiscal_calendar_id
         WHERE f.legal_entity_id = $1 AND p.start_date <= $2::date AND p.end_date >= $2::date
         ORDER BY p.start_date DESC LIMIT 1`,
        [entityId, body.acquisitionDate]
      )).rows[0] as { state: string } | undefined;
      if (!period) throw new Refusal(422, { error: `No fiscal period covers ${body.acquisitionDate}` });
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
      if (accountProblem) return reply.code(400).send({ error: accountProblem });
      const declining = body.depreciationMethod === 'DECLINING_BALANCE';
      if (!declining && body.decliningBalanceFactor !== undefined) {
        return reply.code(400).send({ error: 'decliningBalanceFactor applies only to DECLINING_BALANCE' });
      }
      const result = await fastify.pg.query(
        `INSERT INTO asset_category (
          tenant_id, legal_entity_id, code, name, depreciation_method,
          useful_life_months, residual_value_method, asset_account_id,
          accumulated_depreciation_account_id, depreciation_expense_account_id, declining_balance_factor
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
        RETURNING id, code, name, depreciation_method, useful_life_months, declining_balance_factor, is_active`,
        [
          request.tenantContext.tenantId, request.params.entityId, body.code, body.name,
          body.depreciationMethod, body.usefulLifeMonths, body.residualValueMethod,
          body.assetAccountId || null, body.accumulatedDepreciationAccountId || null,
          body.depreciationExpenseAccountId || null, declining ? body.decliningBalanceFactor ?? 2 : null,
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
                asset_account_id, accumulated_depreciation_account_id, depreciation_expense_account_id, is_active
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
                accumulated_depreciation, residual_value, current_book_value, status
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
        if (asset.rows.length === 0) return { status: 404, body: { error: 'Asset not found' } };
        if (asset.rows[0].depreciation_method !== 'UNITS_OF_PRODUCTION') {
          return { status: 400, body: { error: 'Usage is recorded only for units-of-production assets' } };
        }
        const period = await client.query(
          `SELECT p.id FROM period p JOIN fiscal_calendar c ON c.id = p.fiscal_calendar_id
           WHERE p.id = $1 AND c.legal_entity_id = $2`,
          [periodId, entityId]
        );
        if (period.rows.length === 0) return { status: 404, body: { error: 'Period not found' } };
        const run = await client.query(
          'SELECT id FROM depreciation_run WHERE legal_entity_id = $1 AND period_id = $2', [entityId, periodId]
        );
        if (run.rows.length > 0) {
          return { status: 409, body: { error: 'This period has been depreciated; record the usage in a later period' } };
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
      if (asset.rows.length === 0) return reply.code(404).send({ error: 'Asset not found' });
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
      if (outcome.kind === 'problem') return reply.code(outcome.status).send({ error: outcome.error });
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

  fastify.post(
    '/entities/:entityId/payroll-employees',
    { preHandler: [requireEntityContext, requirePermission('payroll.employee.manage')] },
    async (request: any, reply: any) => {
      const body = parseRequest(PayrollEmployeeSchema, request.body);
      const result = await fastify.pg.query(
        `INSERT INTO payroll_employee (
          tenant_id, legal_entity_id, employee_number, first_name, last_name,
          employment_status, contract_start_date, contract_end_date, gross_salary,
          social_security_number, bank_account_ref
        ) VALUES ($1,$2,$3,$4,$5,'ACTIVE',$6,$7,$8,$9,$10)
        RETURNING id, employee_number, first_name, last_name, employment_status`,
        [
          request.tenantContext.tenantId, request.params.entityId, body.employeeNumber,
          body.firstName, body.lastName, body.contractStartDate, body.contractEndDate || null,
          body.grossSalary, body.socialSecurityNumber || null, body.bankAccountRef || null,
        ]
      );
      reply.code(201).send(result.rows[0]);
    }
  );

  fastify.post(
    '/entities/:entityId/payroll-runs',
    { preHandler: [requireEntityContext, requirePermission('payroll.run.create')] },
    async (request: any, reply: any) => {
      const body = parseRequest(PayrollRunSchema, request.body);
      // The same request arriving twice at once: the second waits, then finds the first's record.
      return withIdempotencyLock(fastify.pg, 'payroll_run', request.params.entityId, body.idempotencyKey, async () => {
        const existing = await fastify.pg.query(
          'SELECT id, status, gross_total, net_total, journal_id FROM payroll_run WHERE legal_entity_id = $1 AND idempotency_key = $2',
          [request.params.entityId, body.idempotencyKey]
        );
        if (existing.rows.length > 0) return reply.code(200).send(existing.rows[0]);

        let grossTotal = Money.ZERO;
        let deductionTotal = Money.ZERO;
        let employerCostTotal = Money.ZERO;
        const run = await fastify.pg.transaction(async (client: any) => {
          const header = await client.query(
            `INSERT INTO payroll_run (
              tenant_id, legal_entity_id, period_id, run_number, payroll_date, status,
              payroll_expense_account_id, payroll_liability_account_id,
              payroll_cash_account_id, idempotency_key, created_by
            ) VALUES ($1,$2,$3,$4,$5,'DRAFT',$6,$7,$8,$9,$10)
            RETURNING id`,
            [
              request.tenantContext.tenantId, request.params.entityId,
              body.periodId || null, body.runNumber, body.payrollDate,
              body.payrollExpenseAccountId || null,
              body.payrollLiabilityAccountId || null,
              body.payrollCashAccountId || null,
              body.idempotencyKey, request.tenantContext.userId,
            ]
          );
          for (const line of body.lines) {
            const grossPay = Money.round(line.grossPay);
            const deductions = Money.round(line.employeeDeductions);
            const contributions = Money.round(line.employerContributions);
            const netPay = Money.sub(grossPay, deductions);
            if (Money.isNegative(netPay)) throw new Error('Employee net pay cannot be negative');
            await client.query(
              `INSERT INTO payroll_line (
                run_id, employee_id, gross_pay, employee_deductions,
                employer_contributions, net_pay
              ) VALUES ($1,$2,$3,$4,$5,$6)`,
              [header.rows[0].id, line.employeeId, Money.toString(grossPay), Money.toString(deductions),
                Money.toString(contributions), Money.toString(netPay)]
            );
            grossTotal = Money.add(grossTotal, grossPay);
            deductionTotal = Money.add(deductionTotal, deductions);
            employerCostTotal = Money.add(employerCostTotal, contributions);
          }
          const result = await client.query(
            `UPDATE payroll_run
             SET gross_total=$1, deduction_total=$2,
                 net_total=$1-$2, employer_cost_total=$3, status='POSTED', updated_at=NOW()
             WHERE id=$4
             RETURNING id, status, gross_total, deduction_total, net_total, employer_cost_total`,
            [Money.toString(grossTotal), Money.toString(deductionTotal), Money.toString(employerCostTotal), header.rows[0].id]
          );
          return result.rows[0];
        });
        if (body.payrollExpenseAccountId && body.payrollLiabilityAccountId) {
          const payrollAmount = Money.add(run.gross_total, run.employer_cost_total);
          const journal = await createSimpleJournal(fastify, request, {
            entityId: request.params.entityId,
            accountingDate: body.payrollDate,
            description: `Payroll run ${body.runNumber}`,
            idempotencyKey: `payroll-run-post:${run.id}`,
            source: 'PAYROLL',
            debitAccountId: body.payrollExpenseAccountId,
            creditAccountId: body.payrollLiabilityAccountId,
            amount: payrollAmount,
          });
          if (journal) {
            await fastify.pg.query(
              'UPDATE payroll_run SET journal_id = $1 WHERE id = $2',
              [journal.id, run.id]
            );
            run.journal_id = journal.id;
          }
        }
        reply.code(201).send(run);
      });
    }
  );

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
        return reply.code(404).send({ error: 'Project not found' });
      }
      if (body.taskId) {
        const task = await fastify.pg.query(
          'SELECT id FROM project_task WHERE id = $1 AND project_id = $2',
          [body.taskId, body.projectId]
        );
        if (task.rows.length === 0) {
          return reply.code(404).send({ error: 'Project task not found' });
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

  fastify.post(
    '/entities/:entityId/budgets',
    { preHandler: [requireEntityContext, requirePermission('budget.manage')] },
    async (request: any, reply: any) => {
      const body = parseRequest(BudgetSchema, request.body);
      const budget = await fastify.pg.transaction(async (client: any) => {
        const header = await client.query(
          `INSERT INTO budget (
            tenant_id, legal_entity_id, name, fiscal_year, version,
            status, is_active, created_by
          ) VALUES ($1,$2,$3,$4,$5,'DRAFT',true,$6)
          RETURNING id, name, fiscal_year, version, status`,
          [
            request.tenantContext.tenantId, request.params.entityId, body.name,
            body.fiscalYear, body.version, request.tenantContext.userId,
          ]
        );
        for (const line of body.lines) {
          await client.query(
            `INSERT INTO budget_line (
              budget_id, account_id, cost_center_id, department_id, period_id, amount
            ) VALUES ($1,$2,$3,$4,$5,$6)`,
            [
              header.rows[0].id, line.accountId, line.costCenterId || null,
              line.departmentId || null, line.periodId || null, line.amount,
            ]
          );
        }
        return header.rows[0];
      });
      reply.code(201).send(budget);
    }
  );

  fastify.get(
    '/entities/:entityId/budget-vs-actual',
    { preHandler: [requireEntityContext, requirePermission('budget.manage')] },
    async (request: any) => {
      const budgetId = typeof request.query?.budgetId === 'string'
        ? request.query.budgetId
        : null;
      if (!budgetId) {
        return { budgetId: null, lines: [] };
      }
      const result = await fastify.pg.query(
        `SELECT bl.id, bl.account_id, a.code AS account_code,
                COALESCE(bl.amount,0) AS budget_amount,
                COALESCE(SUM(jl.debit_func - jl.credit_func),0) AS actual_amount
         FROM budget_line bl
         JOIN budget b ON b.id = bl.budget_id
         JOIN account a ON a.id = bl.account_id
         LEFT JOIN journal_line jl ON jl.account_id = bl.account_id
         LEFT JOIN journal_header jh ON jh.id = jl.journal_id
           AND jh.legal_entity_id = b.legal_entity_id
           AND jh.status = 'POSTED'
         WHERE b.id = $1 AND b.legal_entity_id = $2
         GROUP BY bl.id, bl.account_id, a.code, bl.amount
         ORDER BY a.code`,
        [budgetId, request.params.entityId]
      );
      return { budgetId, lines: result.rows };
    }
  );
}
