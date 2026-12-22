import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { Money, type MoneyInput } from '@impact-erp/domain';
import { decimal } from '../../utils/decimal.js';
import { requirePermission } from '../../middleware/auth.js';
import { requireEntityContext } from '../../middleware/tenant-context.js';
import { parseRequest } from '../../utils/request-validation.js';
import { Refusal, createPostedJournal } from '../ar-ap-cash/document-posting.js';
import { refusal, type Refusal as RefusalBody } from '../../utils/refusal.js';
import { monthsInService } from './depreciation.js';

/**
 * Impairment of a fixed asset (IAS 36, migration 20261222160000): when its
 * recoverable amount has fallen below its book value, the asset is written
 * down by the difference in one posted journal,
 *
 *   Dr the category's impairment loss account (its depreciation expense
 *      account when it has none), Cr its accumulated depreciation account.
 *
 * The asset then depreciates from its new book value over what is left of its
 * life (or units): the impairment records where depreciation restarts
 * (fixed_asset.rebase_*, read by depreciation.ts rebasedAsset). Disposal, the
 * movement schedule and the reconciliation count impairments with
 * depreciation. An impairment is not reversed here.
 */

const dateSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

const ImpairmentSchema = z.object({
  impairmentDate: dateSchema,
  /** How much to write off; or give recoverableAmount and the difference is written off. */
  amount: decimal('positive').optional(),
  /** What the asset can still bring in (the higher of fair value less costs of disposal and value in use). */
  recoverableAmount: decimal('nonnegative').optional(),
  reason: z.string().trim().min(1).max(2000),
  idempotencyKey: z.string().min(1).max(255),
}).refine((b) => (b.amount === undefined) !== (b.recoverableAmount === undefined), {
  message: 'Give either the amount to write off or the recoverable amount',
});

type Queryable = { query: (text: string, params?: unknown[]) => Promise<{ rows: unknown[] }> };

/** Cost less accumulated depreciation and impairment. */
export function assetBookValue(cost: MoneyInput, depreciation: MoneyInput, impairment: MoneyInput): Money {
  return Money.sub(Money.sub(Money.round(cost), Money.round(depreciation)), Money.round(impairment));
}

/** What the write-down is: the amount given, or book value less the recoverable amount. A refusal when it can't be. */
export function impairmentAmount(bookValue: MoneyInput, given: { amount?: MoneyInput | undefined; recoverableAmount?: MoneyInput | undefined }): Money | RefusalBody {
  const book = Money.round(bookValue);
  if (given.recoverableAmount !== undefined) {
    const recoverable = Money.round(given.recoverableAmount);
    if (Money.cmp(recoverable, book) >= 0) {
      return refusal('impairment_not_below_book_value', `The recoverable amount ${Money.toString(recoverable)} is not below the book value ${Money.toString(book)}: there is nothing to write off`, { amount: Money.toString(recoverable), bookValue: Money.toString(book) });
    }
    return Money.sub(book, recoverable);
  }
  const amount = Money.round(given.amount ?? 0);
  if (Money.cmp(amount, book) > 0) {
    return refusal('impairment_exceeds_book_value', `An impairment of ${Money.toString(amount)} would take the asset below nothing: its book value is ${Money.toString(book)}`, { amount: Money.toString(amount), bookValue: Money.toString(book) });
  }
  return amount;
}

/** Why an account cannot take impairment losses, or null. */
export async function impairmentAccountProblem(pg: Queryable, entityId: string, id: string): Promise<RefusalBody | null> {
  const account = (await pg.query(
    `SELECT a.id, a.code, a.account_type, a.is_active FROM account a JOIN chart_of_accounts c ON c.id = a.chart_of_accounts_id
     WHERE c.legal_entity_id = $1 AND a.id = $2`,
    [entityId, id]
  )).rows[0] as { code: string; account_type: string; is_active: boolean } | undefined;
  if (!account) return refusal('impairment_account_other', 'The impairment loss account is not an account of this company');
  if (!account.is_active) return refusal('impairment_account_inactive', `The impairment loss account ${account.code} is not active`, { account: account.code });
  if (account.account_type !== 'EXPENSE') return refusal('impairment_account_type', `The impairment loss account ${account.code} must be an expense account`, { account: account.code });
  return null;
}

type AssetRow = {
  id: string; asset_number: string; status: string; acquisition_date: string; in_service_date: string;
  acquisition_cost: string; accumulated_depreciation: string; accumulated_impairment: string;
  disposal_date: string | null; category_code: string; accumulated_depreciation_account_id: string | null;
  depreciation_expense_account_id: string | null; impairment_account_id: string | null;
};

const IMPAIRMENT_COLUMNS = `i.id, i.asset_id, i.impairment_date::text AS impairment_date, i.amount, i.book_value_before, i.book_value_after,
  i.reason, i.journal_id, j.journal_number, i.created_by, u.email AS created_by_email, i.created_at`;

export async function assetImpairmentRoutes(fastify: FastifyInstance) {
  const pg = fastify.pg as unknown as Queryable;

  const readImpairment = async (id: string) => (await pg.query(
    `SELECT ${IMPAIRMENT_COLUMNS} FROM asset_impairment i
     LEFT JOIN journal_header j ON j.id = i.journal_id LEFT JOIN "user" u ON u.id = i.created_by
     WHERE i.id = $1`,
    [id]
  )).rows[0];

  fastify.get<{ Params: { entityId: string; assetId: string } }>(
    '/entities/:entityId/assets/:assetId/impairments',
    { preHandler: [requireEntityContext, requirePermission('assets.asset.read')] },
    async (request, reply) => {
      const { entityId, assetId } = request.params;
      const asset = (await pg.query('SELECT 1 FROM fixed_asset WHERE id = $1 AND legal_entity_id = $2', [assetId, entityId])).rows[0];
      if (!asset) return reply.code(404).send(refusal('asset_not_found', 'Asset not found'));
      const rows = (await pg.query(
        `SELECT ${IMPAIRMENT_COLUMNS} FROM asset_impairment i
         LEFT JOIN journal_header j ON j.id = i.journal_id LEFT JOIN "user" u ON u.id = i.created_by
         WHERE i.asset_id = $1 AND i.legal_entity_id = $2 ORDER BY i.impairment_date, i.created_at`,
        [assetId, entityId]
      )).rows;
      return { impairments: rows };
    }
  );

  fastify.post<{ Params: { entityId: string; assetId: string } }>(
    '/entities/:entityId/assets/:assetId/impairments',
    { preHandler: [requireEntityContext, requirePermission('assets.asset.impair')] },
    async (request: FastifyRequest<{ Params: { entityId: string; assetId: string } }>, reply) => {
      const { entityId, assetId } = request.params;
      const body = parseRequest(ImpairmentSchema, request.body);
      try {
        const outcome = await fastify.pg.transaction(async () => {
          // Locking the asset waits out a depreciation run or a disposal, which lock it too.
          const asset = (await pg.query(
            `SELECT f.id, f.asset_number, f.status, f.acquisition_date::text AS acquisition_date, f.in_service_date::text AS in_service_date,
                    f.acquisition_cost, f.accumulated_depreciation, f.accumulated_impairment, f.disposal_date::text AS disposal_date,
                    c.code AS category_code, c.accumulated_depreciation_account_id, c.depreciation_expense_account_id, c.impairment_account_id
             FROM fixed_asset f JOIN asset_category c ON c.id = f.category_id
             WHERE f.id = $1 AND f.legal_entity_id = $2 FOR UPDATE OF f`,
            [assetId, entityId]
          )).rows[0] as AssetRow | undefined;
          if (!asset) throw new Refusal(404, refusal('asset_not_found', 'Asset not found'));

          const again = (await pg.query(
            'SELECT id, asset_id FROM asset_impairment WHERE legal_entity_id = $1 AND idempotency_key = $2', [entityId, body.idempotencyKey]
          )).rows[0] as { id: string; asset_id: string } | undefined;
          if (again) {
            if (again.asset_id !== asset.id) throw new Refusal(409, refusal('idempotency_key_reused', 'This idempotency key was used for another asset'));
            return { status: 200, id: again.id };
          }

          if (asset.status === 'DISPOSED') {
            throw new Refusal(409, refusal('asset_disposed', `Asset ${asset.asset_number} was disposed of on ${asset.disposal_date}`, { asset: asset.asset_number, day: asset.disposal_date ?? '' }));
          }
          if (body.impairmentDate < asset.acquisition_date) {
            throw new Refusal(400, refusal('impairment_before_acquisition', `An asset cannot be impaired before it was acquired, ${asset.acquisition_date}`, { day: asset.acquisition_date }));
          }
          if (!asset.accumulated_depreciation_account_id) {
            throw new Refusal(422, { ...refusal('category_no_accumulated_account', `Category ${asset.category_code} has no accumulated depreciation account`, { category: asset.category_code }), missingCategoryAccount: 'accumulated' });
          }
          const lossAccountId = asset.impairment_account_id ?? asset.depreciation_expense_account_id;
          if (!lossAccountId) {
            throw new Refusal(422, { ...refusal('category_no_impairment_account', `Category ${asset.category_code} has no impairment loss or depreciation expense account`, { category: asset.category_code }), missingCategoryAccount: 'impairment' });
          }
          // Depreciation or an impairment dated after this one already counted the old book value.
          const later = (await pg.query(
            `SELECT max(d) AS day FROM (
               SELECT r.run_date AS d FROM depreciation_line l JOIN depreciation_run r ON r.id = l.run_id
               WHERE l.asset_id = $1 AND r.run_date > $2::date
               UNION ALL SELECT impairment_date FROM asset_impairment WHERE asset_id = $1 AND impairment_date > $2::date
             ) x`,
            [asset.id, body.impairmentDate]
          )).rows[0] as { day: string | Date | null };
          if (later.day) {
            const day = typeof later.day === 'string' ? later.day.slice(0, 10) : later.day.toISOString().slice(0, 10);
            throw new Refusal(409, refusal('asset_changed_after', `Asset ${asset.asset_number} was depreciated or impaired up to ${day}: date the impairment on or after that`, { asset: asset.asset_number, day }));
          }
          const period = (await pg.query(
            `SELECT p.id FROM period p JOIN fiscal_calendar f ON f.id = p.fiscal_calendar_id
             WHERE f.legal_entity_id = $1 AND p.start_date <= $2::date AND p.end_date >= $2::date
             ORDER BY f.is_active DESC LIMIT 1`,
            [entityId, body.impairmentDate]
          )).rows[0] as { id: string } | undefined;
          if (!period) throw new Refusal(422, refusal('period_missing_on', `No fiscal period covers ${body.impairmentDate}`, { day: body.impairmentDate }));

          const before = assetBookValue(asset.acquisition_cost, asset.accumulated_depreciation, asset.accumulated_impairment);
          const amount = impairmentAmount(before, body);
          if ('error' in amount) throw new Refusal(400, amount);
          if (!Money.isPositive(amount)) throw new Refusal(400, refusal('impairment_not_below_book_value', 'There is nothing to write off', { amount: '0', bookValue: Money.toString(before) }));
          const after = Money.sub(before, amount);

          // Where depreciation restarts: the months and units its last run on or before the date had counted.
          const lastRun = (await pg.query(
            `SELECT r.run_date::text AS run_date, p.end_date::text AS period_end
             FROM depreciation_run r JOIN period p ON p.id = r.period_id
             WHERE r.legal_entity_id = $1 AND r.status = 'POSTED' AND r.run_date <= $2::date AND r.run_date >= $3::date
             ORDER BY r.run_date DESC LIMIT 1`,
            [entityId, body.impairmentDate, asset.in_service_date]
          )).rows[0] as { run_date: string; period_end: string } | undefined;
          const months = lastRun ? monthsInService(asset.in_service_date, lastRun.run_date) : 0;
          const units = lastRun ? ((await pg.query(
            `SELECT COALESCE(SUM(u.units), 0)::text AS units FROM asset_usage u JOIN period p ON p.id = u.period_id
             WHERE u.asset_id = $1 AND p.end_date <= $2::date`,
            [asset.id, lastRun.period_end]
          )).rows[0] as { units: string }).units : '0';

          const impairment = (await pg.query(
            `INSERT INTO asset_impairment (tenant_id, legal_entity_id, asset_id, impairment_date, period_id, amount,
               book_value_before, book_value_after, reason, idempotency_key, created_by)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) RETURNING id`,
            [request.tenantContext!.tenantId, entityId, asset.id, body.impairmentDate, period.id, Money.toString(amount),
              Money.toString(before), Money.toString(after), body.reason, body.idempotencyKey, request.tenantContext!.userId]
          )).rows[0] as { id: string };

          const currency = String(((await pg.query('SELECT base_currency FROM legal_entity WHERE id = $1', [entityId])).rows[0] as { base_currency: string }).base_currency).trim();
          const value = Money.toString(amount);
          const journal = await createPostedJournal(fastify, request, {
            entityId,
            accountingDate: body.impairmentDate,
            transactionCurrency: currency,
            exchangeRate: '1',
            description: `Impairment of asset ${asset.asset_number}`,
            idempotencyKey: `asset-impairment-post:${impairment.id}`,
            source: 'ASSET_IMPAIRMENT',
            documentReference: { assetId: asset.id, assetNumber: asset.asset_number, impairmentId: impairment.id },
            lines: [
              { accountId: lossAccountId, side: 'debit', txn: value, func: value },
              { accountId: asset.accumulated_depreciation_account_id, side: 'credit', txn: value, func: value },
            ],
          });
          await pg.query('UPDATE asset_impairment SET journal_id = $1 WHERE id = $2', [journal.id, impairment.id]);
          await pg.query(
            `UPDATE fixed_asset SET accumulated_impairment = accumulated_impairment + $1, current_book_value = $2,
               rebase_accumulated = accumulated_depreciation, rebase_months = $3, rebase_units = $4, updated_at = now()
             WHERE id = $5`,
            [value, Money.toString(after), months, units, asset.id]
          );
          return { status: 201, id: impairment.id };
        });
        return reply.code(outcome.status).send(await readImpairment(outcome.id));
      } catch (error) {
        if (error instanceof Refusal) return reply.code(error.status).send(error.body);
        throw error;
      }
    }
  );
}
