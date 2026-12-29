import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { decimal } from '../../utils/decimal.js';
import { Money, type MoneyInput } from '@impact-erp/domain';
import { requirePermission } from '../../middleware/auth.js';
import { requireEntityContext } from '../../middleware/tenant-context.js';
import { Refusal, createPostedJournal, type PostingLine } from '../ar-ap-cash/document-posting.js';
import { placementTags } from './asset-placement.js';
import { refusal, type Refusal as RefusalBody } from '../../utils/refusal.js';
import { impairmentAccountProblem } from './asset-impairment.js';
import { AssetRefused, CategoryListOut, DisposedOut } from './asset-schemas.js';
import { isoDate } from '../../utils/request-validation.js';

/**
 * Disposing of a fixed asset (migration 20261214150000): one journal
 *
 *   Dr accumulated depreciation (with any impairment, which sits on the same account), Dr the proceeds account, Cr the asset's cost,
 *   the difference to the category's gain or loss on disposal account.
 *
 * The asset is then DISPOSED: no longer depreciated, and out of the register
 * from its disposal date.
 */

const dateSchema = isoDate;

const DisposalSchema = z.object({
  disposalDate: dateSchema,
  /** What the asset was sold for; zero for a write-off. */
  proceeds: decimal('nonnegative').default('0'),
  /** Where the proceeds went (the bank, a receivable). Needed when there are proceeds. */
  proceedsAccountId: z.string().uuid().optional(),
});

const CategoryChangeSchema = z.object({
  disposalAccountId: z.string().uuid().nullable().optional(),
  impairmentAccountId: z.string().uuid().nullable().optional(),
});

type Queryable = { query: (text: string, params?: unknown[]) => Promise<{ rows: unknown[] }> };

/** Cost less accumulated depreciation; the gain (positive) or loss (negative) at the proceeds. */
export function disposalResult(cost: MoneyInput, accumulated: MoneyInput, proceeds: MoneyInput) {
  const bookValue = Money.sub(Money.round(cost), Money.round(accumulated));
  return { bookValue: Money.toString(bookValue), gainLoss: Money.toString(Money.sub(Money.round(proceeds), bookValue)) };
}

/** The disposal journal's lines; zero amounts are left out. */
export function disposalJournalLines(input: {
  cost: MoneyInput; accumulated: MoneyInput; proceeds: MoneyInput;
  assetAccountId: string; accumulatedAccountId: string; proceedsAccountId: string | null; disposalAccountId: string;
}): PostingLine[] {
  const { gainLoss } = disposalResult(input.cost, input.accumulated, input.proceeds);
  const amount = (m: MoneyInput) => Money.toString(Money.round(m));
  const lines: Array<{ accountId: string | null; side: 'debit' | 'credit'; amount: string }> = [
    { accountId: input.accumulatedAccountId, side: 'debit', amount: amount(input.accumulated) },
    { accountId: input.proceedsAccountId, side: 'debit', amount: amount(input.proceeds) },
    { accountId: input.assetAccountId, side: 'credit', amount: amount(input.cost) },
    Money.isNegative(gainLoss)
      ? { accountId: input.disposalAccountId, side: 'debit', amount: Money.toString(Money.neg(gainLoss)) }
      : { accountId: input.disposalAccountId, side: 'credit', amount: gainLoss },
  ];
  return lines
    .filter((l) => Money.isPositive(l.amount))
    .map((l) => ({ accountId: l.accountId!, side: l.side, txn: l.amount, func: l.amount }));
}

async function companyAccount(pg: Queryable, entityId: string, id: string) {
  return (await pg.query(
    `SELECT a.id, a.code, a.account_type, a.is_active FROM account a JOIN chart_of_accounts c ON c.id = a.chart_of_accounts_id
     WHERE c.legal_entity_id = $1 AND a.id = $2`,
    [entityId, id]
  )).rows[0] as { id: string; code: string; account_type: string; is_active: boolean } | undefined;
}

/** Why an account cannot take gains and losses on disposal, or null. */
export async function disposalAccountProblem(pg: Queryable, entityId: string, id: string): Promise<RefusalBody | null> {
  const account = await companyAccount(pg, entityId, id);
  if (!account) return refusal('disposal_account_other', 'The gain or loss on disposal account is not an account of this company');
  if (!account.is_active) return refusal('disposal_account_inactive', `The gain or loss on disposal account ${account.code} is not active`, { account: account.code });
  if (!['REVENUE', 'EXPENSE'].includes(account.account_type)) {
    return refusal('disposal_account_type', `The gain or loss on disposal account ${account.code} must be a revenue or expense account`, { account: account.code });
  }
  return null;
}

type AssetRow = {
  id: string; asset_number: string; status: string; acquisition_date: string; opening_date: string | null; acquisition_cost: string;
  accumulated_depreciation: string; accumulated_impairment: string; disposal_date: string | null; disposal_proceeds: string | null;
  disposal_proceeds_account_id: string | null; category_code: string; asset_account_id: string | null;
  accumulated_depreciation_account_id: string | null; disposal_account_id: string | null;
};

export async function assetDisposalRoutes(fastify: FastifyInstance) {
  const pg = fastify.pg as unknown as Queryable;

  const readAsset = async (entityId: string, assetId: string) => (await pg.query(
    `SELECT f.id, f.asset_number, f.name, f.status, f.acquisition_cost, f.accumulated_depreciation, f.accumulated_impairment, f.current_book_value,
            f.disposal_date::text AS disposal_date, f.disposal_proceeds, f.disposal_gain_loss, f.disposal_accumulated_depreciation,
            f.disposal_accumulated_impairment,
            f.disposal_journal_id, j.journal_number AS disposal_journal_number
     FROM fixed_asset f LEFT JOIN journal_header j ON j.id = f.disposal_journal_id
     WHERE f.id = $1 AND f.legal_entity_id = $2`,
    [assetId, entityId]
  )).rows[0];

  // The category's gain or loss on disposal account (the other three are fixed once its assets have posted).
  fastify.patch<{ Params: { entityId: string; categoryId: string } }>(
    '/entities/:entityId/asset-categories/:categoryId',
    { schema: { body: CategoryChangeSchema, response: { 200: CategoryListOut.shape.categories.element, ...AssetRefused } }, preHandler: [requireEntityContext, requirePermission('assets.category.manage')] },
    async (request, reply) => {
      const { entityId, categoryId } = request.params;
      const body = (request.body as z.output<typeof CategoryChangeSchema>);
      if (body.disposalAccountId) {
        const problem = await disposalAccountProblem(pg, entityId, body.disposalAccountId);
        if (problem) return reply.code(400).send(problem);
      }
      if (body.impairmentAccountId) {
        const problem = await impairmentAccountProblem(pg, entityId, body.impairmentAccountId);
        if (problem) return reply.code(400).send(problem);
      }
      // A field left out is kept; null clears it.
      const updated = (await pg.query(
        `UPDATE asset_category SET
           disposal_account_id = CASE WHEN $4 THEN $1::uuid ELSE disposal_account_id END,
           impairment_account_id = CASE WHEN $6 THEN $5::uuid ELSE impairment_account_id END,
           updated_at = now() WHERE id = $2 AND legal_entity_id = $3
         RETURNING id, code, name, depreciation_method, useful_life_months, declining_balance_factor, asset_account_id,
           accumulated_depreciation_account_id, depreciation_expense_account_id, disposal_account_id, impairment_account_id, is_active`,
        [body.disposalAccountId ?? null, categoryId, entityId, body.disposalAccountId !== undefined,
          body.impairmentAccountId ?? null, body.impairmentAccountId !== undefined]
      )).rows[0];
      if (!updated) return reply.code(404).send(refusal('asset_category_not_found', 'Asset category not found'));
      return updated;
    }
  );

  fastify.post<{ Params: { entityId: string; assetId: string } }>(
    '/entities/:entityId/assets/:assetId/disposal',
    { schema: { body: DisposalSchema, response: { 200: DisposedOut, 201: DisposedOut, ...AssetRefused } }, preHandler: [requireEntityContext, requirePermission('assets.asset.dispose')] },
    async (request: FastifyRequest<{ Params: { entityId: string; assetId: string } }>, reply) => {
      const { entityId, assetId } = request.params;
      const body = (request.body as z.output<typeof DisposalSchema>);
      const proceeds = Money.toString(Money.round(body.proceeds));
      try {
        const status = await fastify.pg.transaction(async () => {
          // Locking the asset waits out a depreciation run, which locks it too.
          const asset = (await pg.query(
            `SELECT f.id, f.asset_number, f.status, f.acquisition_date::text AS acquisition_date, f.opening_date::text AS opening_date, f.acquisition_cost,
                    f.accumulated_depreciation, f.accumulated_impairment, f.disposal_date::text AS disposal_date, f.disposal_proceeds,
                    f.disposal_proceeds_account_id, c.code AS category_code, c.asset_account_id,
                    c.accumulated_depreciation_account_id, c.disposal_account_id
             FROM fixed_asset f JOIN asset_category c ON c.id = f.category_id
             WHERE f.id = $1 AND f.legal_entity_id = $2 FOR UPDATE OF f`,
            [assetId, entityId]
          )).rows[0] as AssetRow | undefined;
          if (!asset) throw new Refusal(404, refusal('asset_not_found', 'Asset not found'));
          if (asset.status === 'DISPOSED') {
            const same = asset.disposal_date === body.disposalDate && Money.eq(asset.disposal_proceeds ?? '0', proceeds)
              && (asset.disposal_proceeds_account_id ?? undefined) === (Money.isPositive(proceeds) ? body.proceedsAccountId : undefined);
            if (same) return 200;
            throw new Refusal(409, refusal('asset_disposed', `Asset ${asset.asset_number} was disposed of on ${asset.disposal_date}`, { asset: asset.asset_number, day: asset.disposal_date ?? '' }));
          }
          if (body.disposalDate < asset.acquisition_date) {
            throw new Refusal(400, refusal('disposal_before_acquisition', `An asset cannot be disposed of before it was acquired, ${asset.acquisition_date}`, { day: asset.acquisition_date }));
          }
          if (asset.opening_date && body.disposalDate < asset.opening_date) {
            throw new Refusal(400, refusal('asset_before_opening', `Asset ${asset.asset_number} was loaded as an opening balance on ${asset.opening_date}: nothing earlier can be recorded on it`, { asset: asset.asset_number, day: asset.opening_date }));
          }
          if (Money.isPositive(proceeds) && !body.proceedsAccountId) throw new Refusal(400, refusal('proceeds_account_needed', 'Say which account the proceeds went to'));
          if (!asset.asset_account_id || !asset.accumulated_depreciation_account_id) {
            throw new Refusal(422, { ...refusal('category_no_asset_accounts', `Category ${asset.category_code} has no asset or accumulated depreciation account`, { category: asset.category_code }), missingCategoryAccount: 'asset' });
          }
          if (!asset.disposal_account_id) {
            throw new Refusal(422, { ...refusal('category_no_disposal_account', `Category ${asset.category_code} has no gain or loss on disposal account`, { category: asset.category_code }), missingCategoryAccount: 'disposal' });
          }
          if (Money.isPositive(proceeds)) {
            const account = await companyAccount(pg, entityId, body.proceedsAccountId!);
            if (!account) throw new Refusal(400, refusal('proceeds_account_other', 'The proceeds account is not an account of this company'));
            if (!account.is_active) throw new Refusal(400, refusal('proceeds_account_inactive', `The proceeds account ${account.code} is not active`, { account: account.code }));
            if (account.account_type !== 'ASSET' || [asset.asset_account_id, asset.accumulated_depreciation_account_id].includes(account.id)) {
              throw new Refusal(400, refusal('proceeds_account_type', `The proceeds account ${account.code} must be a bank, cash or receivable account`, { account: account.code }));
            }
          }
          // Depreciation or impairment dated after the disposal would have been charged on an asset already gone.
          const later = (await pg.query(
            `SELECT max(d)::text AS run_date FROM (
               SELECT r.run_date AS d FROM depreciation_line l JOIN depreciation_run r ON r.id = l.run_id WHERE l.asset_id = $1 AND r.run_date > $2::date
               UNION ALL SELECT impairment_date FROM asset_impairment WHERE asset_id = $1 AND impairment_date > $2::date
             ) x`,
            [asset.id, body.disposalDate]
          )).rows[0] as { run_date: string | null };
          if (later.run_date) {
            throw new Refusal(409, refusal('asset_depreciated_after', `Asset ${asset.asset_number} was depreciated up to ${later.run_date}: dispose of it on or after that date`, { asset: asset.asset_number, day: later.run_date }));
          }
          const period = (await pg.query(
            `SELECT p.id FROM period p JOIN fiscal_calendar f ON f.id = p.fiscal_calendar_id
             WHERE f.legal_entity_id = $1 AND p.start_date <= $2::date AND p.end_date >= $2::date LIMIT 1`,
            [entityId, body.disposalDate]
          )).rows[0];
          if (!period) throw new Refusal(422, refusal('period_missing_on', `No fiscal period covers ${body.disposalDate}`, { day: body.disposalDate }));

          // Impairments were credited to the accumulated depreciation account: the disposal takes them off with it.
          const writtenOff = Money.add(asset.accumulated_depreciation, asset.accumulated_impairment);
          const { gainLoss } = disposalResult(asset.acquisition_cost, writtenOff, proceeds);
          const lines = disposalJournalLines({
            cost: asset.acquisition_cost, accumulated: writtenOff, proceeds,
            assetAccountId: asset.asset_account_id, accumulatedAccountId: asset.accumulated_depreciation_account_id,
            proceedsAccountId: Money.isPositive(proceeds) ? body.proceedsAccountId! : null, disposalAccountId: asset.disposal_account_id,
          });
          let journalId: string | null = null;
          if (lines.length > 0) {
            const tags = await placementTags(pg, asset.id, body.disposalDate);
            const currency = String(((await pg.query('SELECT base_currency FROM legal_entity WHERE id = $1', [entityId])).rows[0] as { base_currency: string }).base_currency).trim();
            const journal = await createPostedJournal(fastify, request, {
              entityId,
              accountingDate: body.disposalDate,
              transactionCurrency: currency,
              exchangeRate: '1',
              description: `Disposal of asset ${asset.asset_number}`,
              idempotencyKey: `asset-disposal-post:${asset.id}`,
              source: 'ASSET_DISPOSAL',
              documentReference: { assetId: asset.id, assetNumber: asset.asset_number },
              lines: lines.map((l) => ({ ...l, ...tags })),
            });
            journalId = journal.id;
          }
          await pg.query(
            `UPDATE fixed_asset SET status = 'DISPOSED', disposal_date = $1, disposal_proceeds = $2, disposal_proceeds_account_id = $3,
               disposal_gain_loss = $4, disposal_accumulated_depreciation = accumulated_depreciation,
               disposal_accumulated_impairment = accumulated_impairment, disposal_journal_id = $5,
               current_book_value = 0, updated_at = now()
             WHERE id = $6`,
            [body.disposalDate, proceeds, Money.isPositive(proceeds) ? body.proceedsAccountId : null, gainLoss, journalId, asset.id]
          );
          return 201;
        });
        return reply.code(status).send(await readAsset(entityId, assetId));
      } catch (error) {
        if (error instanceof Refusal) return reply.code(error.status as 400).send(error.body);
        throw error;
      }
    }
  );
}
