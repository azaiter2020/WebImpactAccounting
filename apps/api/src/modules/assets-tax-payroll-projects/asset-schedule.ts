import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { Money, type MoneyInput } from '@impact-erp/domain';
import { requirePermission } from '../../middleware/auth.js';
import { requireEntityContext } from '../../middleware/tenant-context.js';
import { RefusalSchema, refusal } from '../../utils/refusal.js';
import { isoDate } from '../../utils/request-validation.js';

/**
 * The fixed asset movement schedule for a window of dates, from the register,
 * in the company's currency: for each category, and each asset in it,
 *
 *   cost          opening + additions - disposals = closing
 *   depreciation  opening + charge + impairment - reversal - disposals = closing
 *                 (accumulated depreciation and impairment losses together)
 *   net book value at the opening and at the closing
 *
 * The reconciliation of carrying amounts that IAS 16.73(e) asks for in the
 * notes. Opening is as of the day before the window, closing as of its last
 * day, both counted as the asset reconciliation counts the register: an asset
 * is in from its acquisition date and out from its disposal date; depreciation
 * is what posted runs charged, less what a disposal took off. An asset loaded as an
 * opening balance is in from its opening date, with the depreciation it brought, and
 * always under opening (never an addition), also in the window it was loaded in.
 */

type Queryable = { query: (text: string, params?: unknown[]) => Promise<{ rows: unknown[] }> };

export type ScheduleFigures = {
  costOpening: string; additions: string; costDisposals: string; costClosing: string;
  depreciationOpening: string; charge: string; impairment: string; reversal: string; depreciationDisposals: string; depreciationClosing: string;
  netBookValueOpening: string; netBookValueClosing: string;
};
export type ScheduleAsset = ScheduleFigures & { assetId: string; assetNumber: string; name: string; acquisitionDate: string; disposalDate: string | null };
export type ScheduleCategory = ScheduleFigures & { categoryId: string; code: string; name: string; assets: ScheduleAsset[] };
export type AssetSchedule = { fromDate: string; toDate: string; currency: string; categories: ScheduleCategory[]; totals: ScheduleFigures };

type Row = {
  asset_id: string; asset_number: string; name: string; acquisition_date: string; disposal_date: string | null;
  category_id: string; category_code: string; category_name: string;
  cost_opening: string; additions: string; cost_disposals: string; cost_closing: string;
  dep_opening: string; charge: string; impairment: string; reversal: string; dep_disposals: string; dep_closing: string;
};

const FIGURES: Array<[keyof Omit<ScheduleFigures, 'netBookValueOpening' | 'netBookValueClosing'>, keyof Row]> = [
  ['costOpening', 'cost_opening'], ['additions', 'additions'], ['costDisposals', 'cost_disposals'], ['costClosing', 'cost_closing'],
  ['depreciationOpening', 'dep_opening'], ['charge', 'charge'], ['impairment', 'impairment'], ['reversal', 'reversal'], ['depreciationDisposals', 'dep_disposals'], ['depreciationClosing', 'dep_closing'],
];

type Sums = Record<(typeof FIGURES)[number][0], Money>;
const zero = (): Sums => Object.fromEntries(FIGURES.map(([k]) => [k, Money.ZERO])) as Sums;
const add = (into: Sums, from: Sums) => { for (const [k] of FIGURES) into[k] = Money.add(into[k], from[k]); };
function figures(s: Sums): ScheduleFigures {
  const out = Object.fromEntries(FIGURES.map(([k]) => [k, Money.toString(s[k])])) as Omit<ScheduleFigures, 'netBookValueOpening' | 'netBookValueClosing'>;
  return {
    ...out,
    netBookValueOpening: Money.toString(Money.sub(s.costOpening, s.depreciationOpening)),
    netBookValueClosing: Money.toString(Money.sub(s.costClosing, s.depreciationClosing)),
  };
}

export async function buildAssetSchedule(db: Queryable, entityId: string, fromDate: string, toDate: string): Promise<Omit<AssetSchedule, 'currency'>> {
  // $2 is the first day, $3 the last. Runs are counted by their date; a
  // disposal takes off the depreciation it removed from the ledger.
  const rows = (await db.query(
    `WITH charged AS (
       SELECT l.asset_id,
              COALESCE(SUM(l.amount) FILTER (WHERE r.run_date < $2::date), 0) AS before,
              COALESCE(SUM(l.amount) FILTER (WHERE r.run_date BETWEEN $2::date AND $3::date), 0) AS within
       FROM depreciation_line l JOIN depreciation_run r ON r.id = l.run_id
       WHERE r.legal_entity_id = $1 AND r.status = 'POSTED'
       GROUP BY l.asset_id
     ),
     impaired AS (
       SELECT asset_id,
              COALESCE(SUM(amount) FILTER (WHERE kind = 'IMPAIRMENT' AND impairment_date < $2::date), 0)
                - COALESCE(SUM(amount) FILTER (WHERE kind = 'REVERSAL' AND impairment_date < $2::date), 0) AS before,
              COALESCE(SUM(amount) FILTER (WHERE kind = 'IMPAIRMENT' AND impairment_date BETWEEN $2::date AND $3::date), 0) AS within,
              COALESCE(SUM(amount) FILTER (WHERE kind = 'REVERSAL' AND impairment_date BETWEEN $2::date AND $3::date), 0) AS reversed
       FROM asset_impairment WHERE legal_entity_id = $1
       GROUP BY asset_id
     )
     SELECT f.id AS asset_id, f.asset_number, f.name, f.acquisition_date::text AS acquisition_date, f.disposal_date::text AS disposal_date,
            c.id AS category_id, c.code AS category_code, c.name AS category_name,
            CASE WHEN (f.acquisition_date < $2::date OR f.opening_date IS NOT NULL) AND (f.disposal_date IS NULL OR f.disposal_date >= $2::date) THEN f.acquisition_cost ELSE 0 END::text AS cost_opening,
            CASE WHEN f.opening_date IS NULL AND f.acquisition_date BETWEEN $2::date AND $3::date THEN f.acquisition_cost ELSE 0 END::text AS additions,
            CASE WHEN f.disposal_date BETWEEN $2::date AND $3::date THEN f.acquisition_cost ELSE 0 END::text AS cost_disposals,
            CASE WHEN f.acquisition_date <= $3::date AND (f.disposal_date IS NULL OR f.disposal_date > $3::date) THEN f.acquisition_cost ELSE 0 END::text AS cost_closing,
            (COALESCE(f.opening_accumulated_depreciation, 0) + COALESCE(ch.before, 0) + COALESCE(im.before, 0)
              - CASE WHEN f.disposal_date < $2::date THEN COALESCE(f.disposal_accumulated_depreciation, 0) + COALESCE(f.disposal_accumulated_impairment, 0) ELSE 0 END)::text AS dep_opening,
            COALESCE(ch.within, 0)::text AS charge,
            COALESCE(im.within, 0)::text AS impairment,
            COALESCE(im.reversed, 0)::text AS reversal,
            CASE WHEN f.disposal_date BETWEEN $2::date AND $3::date THEN COALESCE(f.disposal_accumulated_depreciation, 0) + COALESCE(f.disposal_accumulated_impairment, 0) ELSE 0 END::text AS dep_disposals,
            (COALESCE(f.opening_accumulated_depreciation, 0) + COALESCE(ch.before, 0) + COALESCE(ch.within, 0) + COALESCE(im.before, 0) + COALESCE(im.within, 0) - COALESCE(im.reversed, 0)
              - CASE WHEN f.disposal_date <= $3::date THEN COALESCE(f.disposal_accumulated_depreciation, 0) + COALESCE(f.disposal_accumulated_impairment, 0) ELSE 0 END)::text AS dep_closing
     FROM fixed_asset f
     JOIN asset_category c ON c.id = f.category_id
     LEFT JOIN charged ch ON ch.asset_id = f.id
     LEFT JOIN impaired im ON im.asset_id = f.id
     WHERE f.legal_entity_id = $1
       AND COALESCE(f.opening_date, f.acquisition_date) <= $3::date
       AND (f.disposal_date IS NULL OR f.disposal_date >= $2::date)
     ORDER BY c.code, f.asset_number`,
    [entityId, fromDate, toDate]
  )).rows as Row[];

  const categories = new Map<string, { head: Row; sums: Sums; assets: ScheduleAsset[] }>();
  const totals = zero();
  for (const r of rows) {
    const sums = Object.fromEntries(FIGURES.map(([k, col]) => [k, Money.of(r[col] as MoneyInput)])) as Sums;
    let category = categories.get(r.category_id);
    if (!category) {
      category = { head: r, sums: zero(), assets: [] };
      categories.set(r.category_id, category);
    }
    add(category.sums, sums);
    add(totals, sums);
    category.assets.push({
      assetId: r.asset_id, assetNumber: r.asset_number, name: r.name, acquisitionDate: r.acquisition_date, disposalDate: r.disposal_date,
      ...figures(sums),
    });
  }
  return {
    fromDate,
    toDate,
    categories: [...categories.values()].map(({ head, sums, assets }) => ({
      categoryId: head.category_id, code: head.category_code, name: head.category_name, ...figures(sums), assets,
    })),
    totals: figures(totals),
  };
}

const dateSchema = isoDate;
const FiguresShape = {
  costOpening: z.string(), additions: z.string(), costDisposals: z.string(), costClosing: z.string(),
  depreciationOpening: z.string(), charge: z.string(), impairment: z.string(), reversal: z.string(), depreciationDisposals: z.string(), depreciationClosing: z.string(),
  netBookValueOpening: z.string(), netBookValueClosing: z.string(),
};
const ScheduleSchema = z.object({
  fromDate: z.string(),
  toDate: z.string(),
  currency: z.string(),
  categories: z.array(z.object({
    categoryId: z.string().uuid(), code: z.string(), name: z.string(), ...FiguresShape,
    assets: z.array(z.object({
      assetId: z.string().uuid(), assetNumber: z.string(), name: z.string(), acquisitionDate: z.string(), disposalDate: z.string().nullable(), ...FiguresShape,
    })),
  })),
  totals: z.object(FiguresShape),
});

export async function assetScheduleRoutes(app: FastifyInstance) {
  const fastify = app.withTypeProvider<ZodTypeProvider>();
  fastify.get('/entities/:entityId/asset-schedule', {
    schema: {
      params: z.object({ entityId: z.string().uuid() }),
      querystring: z.object({ fromDate: dateSchema, toDate: dateSchema }),
      response: { 200: ScheduleSchema, 400: RefusalSchema },
      tags: ['Assets'],
      security: [{ bearerAuth: [] }],
    },
    preHandler: [requireEntityContext, requirePermission('assets.asset.read')],
  }, async (request, reply) => {
    const { entityId } = request.params;
    const { fromDate, toDate } = request.query;
    if (fromDate > toDate) return reply.code(400).send(refusal('dates_reversed', 'The end date must not be before the start date'));
    const currency = String((await fastify.pg.query('SELECT base_currency FROM legal_entity WHERE id = $1', [entityId])).rows[0].base_currency).trim();
    return reply.send({ ...(await buildAssetSchedule(fastify.pg, entityId, fromDate, toDate)), currency });
  });
}
