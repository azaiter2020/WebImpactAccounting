import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { RefusalSchema, refusal, refusalOf } from '../../utils/refusal.js';
import { requirePermission } from '../../middleware/auth.js';
import { requireEntityContext } from '../../middleware/tenant-context.js';
import { RATE_TYPES, REVALUABLE_ACCOUNT_TYPES, loadRun, runFxRevaluation, type FxRevaluationRun } from './fx-revaluation.js';

const ErrorSchema = RefusalSchema;
type Pg = FastifyInstance['pg'];
type AccountRow = { id: string; code: string; account_type: string; is_active: boolean };
/** Who is asking (requireEntityContext has set it). */
const userOf = (request: FastifyRequest) => request.tenantContext as { tenantId: string; userId: string };
const EntityParams = z.object({ entityId: z.guid() });

const PolicySchema = z.object({
  rateType: z.enum(RATE_TYPES),
  /** Only rates from this source (exchange_rate.source), e.g. a central bank feed; null: any source. */
  rateSource: z.string().min(1).max(50).nullable(),
  officialRatesOnly: z.boolean(),
  unrealizedGainAccountId: z.guid(),
  unrealizedLossAccountId: z.guid(),
  /** The balance sheet accounts to revalue (monetary items, as the policy decides). Replaces the list. */
  accountIds: z.array(z.guid()).max(1000),
  /** Where the policy was approved: the sign-off (memo, minutes, ticket) that decided it. */
  approvalReference: z.string().trim().min(3).max(500),
});

const PolicyResponse = PolicySchema.extend({ updatedBy: z.guid(), updatedAt: z.string() });

const LineSchema = z.object({
  accountId: z.guid(), currency: z.string(), balanceTxn: z.string(), carryingFunc: z.string(),
  exchangeRateId: z.guid(), rate: z.string(), revaluedFunc: z.string(), difference: z.string(),
});
const RunSchema = z.object({
  id: z.guid(), periodId: z.guid(), revaluationDate: z.string(),
  journalId: z.guid().nullable(), journalStatus: z.string().nullable(),
  rateType: z.string(), rateSource: z.string().nullable(), officialRatesOnly: z.boolean(), approvalReference: z.string(),
  totalGain: z.string(), totalLoss: z.string(), createdBy: z.guid(), createdByName: z.string().nullable(), createdAt: z.string(),
  journalNumber: z.string().nullable(),
  lines: z.array(LineSchema),
});

async function readPolicy(pg: Pg, entityId: string) {
  const row = (await pg.query('SELECT * FROM fx_revaluation_policy WHERE legal_entity_id = $1', [entityId])).rows[0];
  if (!row) return null;
  const accounts = await pg.query(
    `SELECT a.id FROM account a JOIN chart_of_accounts c ON c.id = a.chart_of_accounts_id
     WHERE c.legal_entity_id = $1 AND a.fx_revaluation ORDER BY a.code`,
    [entityId]
  );
  return {
    rateType: row.rate_type, rateSource: row.rate_source, officialRatesOnly: row.official_rates_only,
    unrealizedGainAccountId: row.unrealized_gain_account_id, unrealizedLossAccountId: row.unrealized_loss_account_id,
    accountIds: accounts.rows.map((a: { id: string }) => a.id), approvalReference: row.approval_reference,
    updatedBy: row.updated_by, updatedAt: new Date(row.updated_at).toISOString(),
  };
}

const RealizedAccountsSchema = z.object({
  /** Where realized FX gains go when a receipt or payment settles an invoice at another rate. */
  gainAccountId: z.guid(),
  /** Where realized FX losses go (may be the same account). */
  lossAccountId: z.guid(),
});
const RealizedAccountsResponse = RealizedAccountsSchema.extend({ updatedBy: z.guid(), updatedAt: z.string() });
const PROFIT_AND_LOSS_TYPES = ['REVENUE', 'EXPENSE'];

async function readRealizedAccounts(pg: Pg, entityId: string) {
  const row = (await pg.query('SELECT * FROM fx_realized_accounts WHERE legal_entity_id = $1', [entityId])).rows[0];
  if (!row) return null;
  return { gainAccountId: row.gain_account_id, lossAccountId: row.loss_account_id, updatedBy: row.updated_by, updatedAt: new Date(row.updated_at).toISOString() };
}

export async function fxRevaluationRoutes(app: FastifyInstance) {
  const fastify = app.withTypeProvider<ZodTypeProvider>();
  // Realized FX: the accounts a settlement at another rate than the invoice's posts its difference to.
  // Arithmetic, not a policy choice (the rates are the documents'), so no approval reference.
  fastify.get('/entities/:entityId/fx-realized-accounts', {
    schema: {
      params: EntityParams,
      response: { 200: RealizedAccountsResponse, 404: ErrorSchema },
      tags: ['Accounting'], security: [{ bearerAuth: [] }],
    },
    preHandler: [requireEntityContext, requirePermission('accounting.report.view')],
  }, async (request, reply) => {
    const accounts = await readRealizedAccounts(fastify.pg, request.params.entityId);
    if (!accounts) return reply.code(404).send(refusal('fx_realized_accounts_missing', 'This entity has no realized FX accounts yet'));
    return accounts;
  });

  fastify.put('/entities/:entityId/fx-realized-accounts', {
    schema: {
      params: EntityParams,
      body: RealizedAccountsSchema,
      response: { 200: RealizedAccountsResponse, 400: ErrorSchema },
      tags: ['Accounting'], security: [{ bearerAuth: [] }],
    },
    preHandler: [requireEntityContext, requirePermission('accounting.fx.policy')],
  }, async (request, reply) => {
    const { entityId } = request.params;
    const body = request.body;
    const { tenantId, userId } = userOf(request);
    const found = await fastify.pg.query(
      `SELECT a.id, a.code, a.account_type, a.is_active FROM account a JOIN chart_of_accounts c ON c.id = a.chart_of_accounts_id
       WHERE c.legal_entity_id = $1 AND a.id = ANY($2::uuid[])`,
      [entityId, [body.gainAccountId, body.lossAccountId]]
    );
    const accounts = new Map<string, AccountRow>((found.rows as AccountRow[]).map((a) => [a.id, a]));
    for (const [field, id] of [['gain', body.gainAccountId], ['loss', body.lossAccountId]] as const) {
      const account = accounts.get(id);
      const side = `realized_${field}`;
      if (!account) return reply.code(400).send(refusal('fx_account_other_company', `The realized FX ${field} account is not an account of this entity`, { side }));
      if (!account.is_active) {
        return reply.code(400).send(refusal('fx_account_inactive', `The realized FX ${field} account ${account.code} is not active`, { side, account: account.code }));
      }
      if (!PROFIT_AND_LOSS_TYPES.includes(account.account_type)) {
        return reply.code(400).send(refusal('fx_account_not_pl', `The realized FX ${field} account ${account.code} must be a revenue or expense account`,
          { side, account: account.code }));
      }
    }
    await fastify.pg.query(
      `INSERT INTO fx_realized_accounts (legal_entity_id, tenant_id, gain_account_id, loss_account_id, updated_by)
       VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (legal_entity_id) DO UPDATE SET gain_account_id = EXCLUDED.gain_account_id,
         loss_account_id = EXCLUDED.loss_account_id, updated_by = EXCLUDED.updated_by, updated_at = now()`,
      [entityId, tenantId, body.gainAccountId, body.lossAccountId, userId]
    );
    return (await readRealizedAccounts(fastify.pg, entityId))!;
  });

  fastify.get('/entities/:entityId/fx-revaluation-policy', {
    schema: {
      params: EntityParams,
      response: { 200: PolicyResponse, 404: ErrorSchema },
      tags: ['Accounting'], security: [{ bearerAuth: [] }],
    },
    preHandler: [requireEntityContext, requirePermission('accounting.report.view')],
  }, async (request, reply) => {
    const policy = await readPolicy(fastify.pg, request.params.entityId);
    if (!policy) return reply.code(404).send(refusal('fx_policy_missing', 'This entity has no FX revaluation policy yet'));
    return policy;
  });

  // Records the approved policy (replacing the previous one) and the accounts it revalues.
  fastify.put('/entities/:entityId/fx-revaluation-policy', {
    schema: {
      params: EntityParams,
      body: PolicySchema,
      response: { 200: PolicyResponse, 400: ErrorSchema },
      tags: ['Accounting'], security: [{ bearerAuth: [] }],
    },
    preHandler: [requireEntityContext, requirePermission('accounting.fx.policy')],
  }, async (request, reply) => {
    const { entityId } = request.params;
    const body = request.body;
    const { tenantId, userId } = userOf(request);

    const ids = [...new Set([...body.accountIds, body.unrealizedGainAccountId, body.unrealizedLossAccountId])];
    const found = await fastify.pg.query(
      `SELECT a.id, a.code, a.account_type, a.is_active FROM account a JOIN chart_of_accounts c ON c.id = a.chart_of_accounts_id
       WHERE c.legal_entity_id = $1 AND a.id = ANY($2::uuid[])`,
      [entityId, ids]
    );
    const accounts = new Map<string, AccountRow>((found.rows as AccountRow[]).map((a) => [a.id, a]));
    const unknown = ids.filter((id) => !accounts.has(id));
    if (unknown.length > 0) return reply.code(400).send(refusal('accounts_other_company', `Not an account of this entity: ${unknown.join(', ')}`, { count: unknown.length }));
    const notBalanceSheet = body.accountIds.filter((id) => !REVALUABLE_ACCOUNT_TYPES.includes(accounts.get(id)!.account_type));
    if (notBalanceSheet.length > 0) {
      const codes = notBalanceSheet.map((id) => accounts.get(id)!.code).join(', ');
      return reply.code(400).send(refusal('fx_accounts_not_balance_sheet', `Only asset and liability accounts are revalued: ${codes}`, { accounts: codes }));
    }
    for (const [field, id, side] of [
      ['unrealized gain', body.unrealizedGainAccountId, 'unrealized_gain'], ['unrealized loss', body.unrealizedLossAccountId, 'unrealized_loss'],
    ] as const) {
      const account = accounts.get(id)!;
      if (!account.is_active) {
        return reply.code(400).send(refusal('fx_account_inactive', `The ${field} account ${account.code} is not active`, { side, account: account.code }));
      }
      if (body.accountIds.includes(id)) {
        return reply.code(400).send(refusal('fx_account_also_revalued', `The ${field} account ${account.code} cannot also be revalued`, { side, account: account.code }));
      }
    }

    await fastify.pg.transaction(async (client) => {
      await client.query(
        `INSERT INTO fx_revaluation_policy (legal_entity_id, tenant_id, rate_type, rate_source, official_rates_only,
           unrealized_gain_account_id, unrealized_loss_account_id, approval_reference, updated_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
         ON CONFLICT (legal_entity_id) DO UPDATE SET rate_type = EXCLUDED.rate_type, rate_source = EXCLUDED.rate_source,
           official_rates_only = EXCLUDED.official_rates_only, unrealized_gain_account_id = EXCLUDED.unrealized_gain_account_id,
           unrealized_loss_account_id = EXCLUDED.unrealized_loss_account_id, approval_reference = EXCLUDED.approval_reference,
           updated_by = EXCLUDED.updated_by, updated_at = now()`,
        [entityId, tenantId, body.rateType, body.rateSource, body.officialRatesOnly,
          body.unrealizedGainAccountId, body.unrealizedLossAccountId, body.approvalReference, userId]
      );
      await client.query(
        `UPDATE account a SET fx_revaluation = (a.id = ANY($2::uuid[])), updated_at = now()
         FROM chart_of_accounts c
         WHERE c.id = a.chart_of_accounts_id AND c.legal_entity_id = $1 AND a.fx_revaluation <> (a.id = ANY($2::uuid[]))`,
        [entityId, body.accountIds]
      );
    });
    return (await readPolicy(fastify.pg, entityId))!;
  });

  // Revalues the entity's foreign-currency balances at the period's end: drafts a journal for approval.
  fastify.post('/entities/:entityId/fx-revaluation-runs', {
    schema: {
      params: EntityParams,
      body: z.object({ periodId: z.guid(), idempotencyKey: z.string().min(1).max(200).optional() }),
      response: {
        200: z.object({ run: RunSchema.nullable(), message: z.string().optional() }),
        201: z.object({ run: RunSchema }),
        400: ErrorSchema, 404: ErrorSchema, 409: ErrorSchema,
        422: RefusalSchema.extend({ missingRates: z.array(z.string()) }),
      },
      tags: ['Accounting'], security: [{ bearerAuth: [] }],
    },
    preHandler: [requireEntityContext, requirePermission('accounting.fx.revalue')],
  }, async (request, reply) => {
    const { tenantId, userId } = userOf(request);
    const outcome = await runFxRevaluation(fastify, {
      tenantId, entityId: request.params.entityId, periodId: request.body.periodId, actorId: userId,
      idempotencyKey: request.body.idempotencyKey ?? `fx-revaluation:${request.body.periodId}:${request.id}`,
    });
    if (outcome.kind === 'problem') {
      return reply.code(outcome.status).send({ ...refusalOf(outcome), ...(outcome.missingRates ? { missingRates: outcome.missingRates } : {}) });
    }
    if (outcome.kind === 'nothing-due') {
      return reply.code(200).send({
        run: null,
        message: outcome.balances === 0
          ? 'No foreign-currency balance on the revalued accounts: nothing to revalue'
          : 'The balances are already carried at the closing rates: nothing to revalue',
      });
    }
    return reply.code(outcome.kind === 'created' ? 201 : 200).send({ run: outcome.run });
  });

  fastify.get('/entities/:entityId/fx-revaluation-runs', {
    schema: {
      params: EntityParams,
      querystring: z.object({ periodId: z.guid().optional() }),
      response: { 200: z.object({ runs: z.array(RunSchema) }) },
      tags: ['Accounting'], security: [{ bearerAuth: [] }],
    },
    preHandler: [requireEntityContext, requirePermission('accounting.report.view')],
  }, async (request) => {
    const ids = await fastify.pg.query(
      `SELECT id FROM fx_revaluation_run WHERE legal_entity_id = $1 AND ($2::uuid IS NULL OR period_id = $2::uuid)
       ORDER BY revaluation_date DESC, created_at DESC LIMIT 100`,
      [request.params.entityId, request.query.periodId ?? null]
    );
    const runs: FxRevaluationRun[] = [];
    for (const row of ids.rows) {
      const run = await loadRun(fastify.pg, row.id);
      if (run) runs.push(run);
    }
    return { runs };
  });

  fastify.get('/entities/:entityId/fx-revaluation-runs/:runId', {
    schema: {
      params: EntityParams.extend({ runId: z.guid() }),
      response: { 200: RunSchema, 404: ErrorSchema },
      tags: ['Accounting'], security: [{ bearerAuth: [] }],
    },
    preHandler: [requireEntityContext, requirePermission('accounting.report.view')],
  }, async (request, reply) => {
    const run = await loadRun(fastify.pg, request.params.runId);
    if (!run) return reply.code(404).send(refusal('fx_run_not_found', 'Revaluation run not found'));
    const owner = await fastify.pg.query('SELECT 1 FROM fx_revaluation_run WHERE id = $1 AND legal_entity_id = $2', [run.id, request.params.entityId]);
    if (owner.rows.length === 0) return reply.code(404).send(refusal('fx_run_not_found', 'Revaluation run not found'));
    return run;
  });
}
