import type { FastifyInstance } from 'fastify';
import { Money, type MoneyInput } from '@impact-erp/domain';
import { placementsOn } from './asset-placement.js';

/** Who scheduled work is recorded as (created_by / posted_by): no user. */
export const SYSTEM_ACTOR_ID = '00000000-0000-0000-0000-000000000000';

/** Periods that still take postings. */
const POSTABLE = ['OPEN', 'SOFT_CLOSE'];

export interface DepreciableAsset {
  method: string;
  cost: MoneyInput;
  residual: MoneyInput;
  accumulated: MoneyInput;
  inServiceDate: string;
  usefulLifeMonths: number;
  /** Declining balance only: the multiple of the straight-line rate (2 = double declining). */
  decliningFactor?: MoneyInput | null | undefined;
  /** Units of production only: the units the asset is expected to produce over its life. */
  totalUnits?: MoneyInput | null | undefined;
  /** Units of production only: usage recorded through the end of the run's period. */
  unitsToDate?: MoneyInput | null | undefined;
  /** What impairments have written off (asset-impairment.ts); depreciation restarts from the last one. */
  impairment?: MoneyInput | null | undefined;
  /** At the last impairment: accumulated depreciation, months in service, and units used. */
  rebaseAccumulated?: MoneyInput | null | undefined;
  rebaseMonths?: number | null | undefined;
  rebaseUnits?: MoneyInput | null | undefined;
}

/** The first day of the month `months` after the date's month. */
function monthsLater(date: string, months: number): string {
  const index = Number(date.slice(0, 4)) * 12 + Number(date.slice(5, 7)) - 1 + months;
  return `${String(Math.floor(index / 12)).padStart(4, '0')}-${String((index % 12) + 1).padStart(2, '0')}-01`;
}

/**
 * After an impairment the asset depreciates as if it were new at that point
 * (IAS 36.63): its book value then, less its residual, over what was left of
 * its life (or of its units). The asset as the charge functions see it:
 * cost is the book value at the impairment plus what depreciation had charged
 * then; depreciation before the impairment is left out of "charged so far".
 * A reversed impairment leaves the restart point in place. Never impaired
 * (nothing rebased), the asset is returned as it is.
 */
export function rebasedAsset(asset: DepreciableAsset): DepreciableAsset | null {
  const impairment = Money.orZero(asset.impairment);
  const before = Money.orZero(asset.rebaseAccumulated);
  const months = asset.rebaseMonths ?? 0;
  const units = Money.orZero(asset.rebaseUnits);
  if (!Money.isPositive(impairment) && months === 0 && Money.isZero(before) && Money.isZero(units)) return asset;
  const life = asset.usefulLifeMonths - months;
  if (asset.method !== 'UNITS_OF_PRODUCTION' && life <= 0) return null;
  if (asset.method === 'UNITS_OF_PRODUCTION' && asset.totalUnits != null && !Money.isPositive(Money.sub(asset.totalUnits, units))) return null;
  return {
    ...asset,
    cost: Money.sub(Money.sub(asset.cost, impairment), before),
    accumulated: Money.sub(asset.accumulated, before),
    inServiceDate: monthsLater(asset.inServiceDate, months),
    usefulLifeMonths: Math.max(life, 1),
    totalUnits: asset.totalUnits == null ? asset.totalUnits : Money.sub(asset.totalUnits, units),
    unitsToDate: Money.sub(Money.orZero(asset.unitsToDate), units),
    impairment: null, rebaseAccumulated: null, rebaseMonths: null, rebaseUnits: null,
  };
}

/** Calendar months from the in-service month through the run month, both counted. */
export function monthsInService(inServiceDate: string, runDate: string): number {
  const month = (d: string) => Number(d.slice(0, 4)) * 12 + Number(d.slice(5, 7));
  return Math.max(0, month(runDate) - month(inServiceDate) + 1);
}

/**
 * Where depreciation restarts for an asset loaded as an opening balance. Straight line and by
 * units: what is left is spread over the life (the units) left, as after an impairment.
 * Declining balance keeps its own schedule from the start; a difference is caught up in the next run.
 */
export function openingRestart(asset: { method: string; inServiceDate: string; usefulLifeMonths: number }, openingDate: string, accumulated: MoneyInput) {
  return {
    rebaseAccumulated: asset.method === 'DECLINING_BALANCE' ? '0' : Money.toString(accumulated),
    rebaseMonths: asset.method === 'STRAIGHT_LINE' ? Math.min(monthsInService(asset.inServiceDate, openingDate), asset.usefulLifeMonths) : 0,
    rebaseUnits: '0',
  };
}

/**
 * Straight-line depreciation to charge in a run: what should have been charged
 * by the end of the run's month, (cost - residual) x months / life, rounded to
 * the currency, less what has been charged already. A month missed (an asset
 * entered late, a period closed before its run) is caught up by the next run,
 * the rounding evens out, and the last month brings the asset to its residual.
 */
export function straightLineCharge(asset: DepreciableAsset, runDate: string, minorUnits: number): Money {
  const depreciable = Money.max(0, Money.sub(asset.cost, asset.residual));
  const months = Math.min(monthsInService(asset.inServiceDate, runDate), asset.usefulLifeMonths);
  const target = months >= asset.usefulLifeMonths
    ? depreciable
    : Money.round(Money.div(Money.mul(depreciable, months), asset.usefulLifeMonths), minorUnits);
  const remaining = Money.max(0, Money.sub(depreciable, asset.accumulated));
  return Money.max(0, Money.min(remaining, Money.sub(target, asset.accumulated)));
}

/**
 * What declining balance has charged by the end of each month in service, up to
 * `months`: each month, factor / life of the carrying amount (cost less what is
 * charged so far), or, once it is more, straight-line of what is left over the
 * months left, so the asset reaches its residual at the end of its life. Each
 * month is rounded to the currency and never takes the asset below its residual.
 */
export function decliningBalanceSchedule(asset: DepreciableAsset, months: number, minorUnits: number): Money[] {
  const life = asset.usefulLifeMonths;
  const factor = Money.of(asset.decliningFactor ?? 2);
  const schedule: Money[] = [];
  let charged = Money.ZERO;
  for (let month = 1; month <= Math.min(months, life); month++) {
    const carrying = Money.sub(asset.cost, charged);
    const left = Money.max(0, Money.sub(carrying, asset.residual));
    const declining = Money.div(Money.mul(carrying, factor), life);
    const straight = Money.div(left, life - month + 1);
    const charge = Money.min(left, Money.round(Money.max(declining, straight), minorUnits));
    charged = Money.add(charged, charge);
    schedule.push(charged);
  }
  return schedule;
}

/**
 * Declining-balance depreciation to charge in a run: the schedule's total to
 * the end of the run's month, less what has been charged already. Like
 * straight-line, a missed month is caught up by the next run.
 */
export function decliningBalanceCharge(asset: DepreciableAsset, runDate: string, minorUnits: number): Money {
  const months = monthsInService(asset.inServiceDate, runDate);
  const schedule = decliningBalanceSchedule(asset, months, minorUnits);
  const target = schedule.length > 0 ? schedule[schedule.length - 1]! : Money.ZERO;
  const remaining = Money.max(0, Money.sub(Money.sub(asset.cost, asset.residual), asset.accumulated));
  return Money.max(0, Money.min(remaining, Money.sub(target, asset.accumulated)));
}

/**
 * Units-of-production depreciation to charge in a run: (cost - residual) x
 * units used to date / total units, rounded to the currency, less what has
 * been charged. Usage recorded late is caught up by the next run; usage past
 * the total takes the asset to its residual and no further.
 */
export function unitsOfProductionCharge(asset: DepreciableAsset, minorUnits: number): Money {
  const depreciable = Money.max(0, Money.sub(asset.cost, asset.residual));
  const total = Money.of(asset.totalUnits ?? 0);
  const used = Money.orZero(asset.unitsToDate);
  const target = Money.cmp(used, total) >= 0
    ? depreciable
    : Money.round(Money.div(Money.mul(depreciable, used), total), minorUnits);
  const remaining = Money.max(0, Money.sub(depreciable, asset.accumulated));
  return Money.max(0, Money.min(remaining, Money.sub(target, asset.accumulated)));
}

/** The charge for a run under the asset's method, or why the asset can't be depreciated. */
export function depreciationCharge(given: DepreciableAsset, runDate: string, minorUnits: number): { amount: Money } | { skip: string } {
  const asset = rebasedAsset(given);
  // Impaired after the end of its life: nothing is left to spread.
  if (!asset) return { amount: Money.ZERO };
  if (asset.method === 'STRAIGHT_LINE') return { amount: straightLineCharge(asset, runDate, minorUnits) };
  if (asset.method === 'DECLINING_BALANCE') return { amount: decliningBalanceCharge(asset, runDate, minorUnits) };
  if (asset.method === 'UNITS_OF_PRODUCTION') {
    if (asset.totalUnits == null || !Money.isPositive(asset.totalUnits)) return { skip: 'It has no total units to depreciate over' };
    return { amount: unitsOfProductionCharge(asset, minorUnits) };
  }
  return { skip: `${asset.method} depreciation is not supported` };
}

/** Cost less accumulated depreciation and impairment. */
const bookValue = (a: { acquisition_cost: MoneyInput; accumulated_depreciation: MoneyInput; accumulated_impairment?: MoneyInput | null }) =>
  Money.sub(Money.sub(a.acquisition_cost, a.accumulated_depreciation), Money.orZero(a.accumulated_impairment));

export interface ChargeLine {
  amount: Money;
  expenseAccountId: string;
  accumulatedAccountId: string;
  /** Where the asset was on the run date (asset-placement.ts); untagged when never placed. */
  branchId?: string | null;
  departmentId?: string | null;
  costCenterId?: string | null;
}

const placementKey = (l: ChargeLine) => [l.branchId ?? '', l.departmentId ?? '', l.costCenterId ?? ''].join('|');

/**
 * The journal of a run: per account pair and placement (branch, department, cost centre), debit
 * expense and credit accumulated depreciation, both tagged with the placement.
 */
export function depreciationJournalLines(lines: ChargeLine[]) {
  const byAccounts = new Map<string, ChargeLine>();
  for (const line of lines) {
    const key = `${line.expenseAccountId}|${line.accumulatedAccountId}|${placementKey(line)}`;
    const seen = byAccounts.get(key);
    byAccounts.set(key, seen ? { ...seen, amount: Money.add(seen.amount, line.amount) } : line);
  }
  return [...byAccounts.values()]
    .filter((group) => Money.isPositive(group.amount))
    .sort((a, b) => `${a.expenseAccountId}|${a.accumulatedAccountId}|${placementKey(a)}`.localeCompare(`${b.expenseAccountId}|${b.accumulatedAccountId}|${placementKey(b)}`))
    .flatMap((group) => {
      const tags = { branchId: group.branchId ?? null, departmentId: group.departmentId ?? null, costCenterId: group.costCenterId ?? null };
      return [
        { accountId: group.expenseAccountId, debit: group.amount, credit: Money.ZERO, ...tags },
        { accountId: group.accumulatedAccountId, debit: Money.ZERO, credit: group.amount, ...tags },
      ];
    });
}

export interface DepreciationRunInput {
  tenantId: string;
  entityId: string;
  runDate: string;
  periodId?: string | undefined;
  idempotencyKey: string;
  actorId: string;
  /** Record no run when nothing is due (the scheduler); a manual run is recorded even at zero. */
  skipEmpty?: boolean;
}

export interface SkippedAsset { assetId: string; assetNumber: string; reason: string }

export interface DepreciationRun {
  id: string;
  status: string;
  periodId: string | null;
  runDate: string;
  totalDepreciation: string;
  journalId: string | null;
  lines: Array<{ assetId: string; amount: string; openingBookValue: string; closingBookValue: string }>;
  skipped: SkippedAsset[];
}

export type DepreciationOutcome =
  | { kind: 'created'; run: DepreciationRun }
  | { kind: 'existing'; run: DepreciationRun }
  | { kind: 'nothing-due'; skipped: SkippedAsset[] }
  | { kind: 'problem'; status: 400 | 404 | 409; code: string; error: string; details?: Record<string, string | number> };

async function storedRun(fastify: FastifyInstance, id: string): Promise<DepreciationRun> {
  const run = (await fastify.pg.query(
    'SELECT id, status, period_id, run_date, total_depreciation, journal_id FROM depreciation_run WHERE id = $1', [id]
  )).rows[0];
  const lines = await fastify.pg.query<{ asset_id: string; amount: string; opening_book_value: string; closing_book_value: string }>(
    `SELECT asset_id, amount, opening_book_value, closing_book_value FROM depreciation_line
     WHERE run_id = $1 ORDER BY asset_id`, [id]
  );
  return {
    id: run.id, status: run.status, periodId: run.period_id, runDate: run.run_date,
    totalDepreciation: run.total_depreciation, journalId: run.journal_id, skipped: [],
    lines: lines.rows.map((l) => ({
      assetId: l.asset_id, amount: l.amount, openingBookValue: l.opening_book_value, closingBookValue: l.closing_book_value,
    })),
  };
}

/** An active asset to depreciate, with its category's method and accounts. */
type AssetRow = {
  id: string; asset_number: string; acquisition_cost: string; residual_value: string; accumulated_depreciation: string;
  accumulated_impairment: string; rebase_accumulated: string | null; rebase_months: number | null; rebase_units: string | null;
  in_service_date: string; total_units: string | null; depreciation_method: string; useful_life_months: number; declining_balance_factor: string | null;
  units_to_date: string; depreciation_expense_account_id: string; accumulated_depreciation_account_id: string;
};

/**
 * Depreciates an entity's active assets for the period that holds the run
 * date, and posts the journal, in one transaction. Runs as fastify.pg (RLS),
 * so a route's tenant context or fastify.pg.asTenant must be in force.
 * One run per period: a second is refused, so nothing is depreciated twice.
 */
export async function runDepreciation(fastify: FastifyInstance, input: DepreciationRunInput): Promise<DepreciationOutcome> {
  const existing = await fastify.pg.query(
    'SELECT id FROM depreciation_run WHERE legal_entity_id = $1 AND idempotency_key = $2',
    [input.entityId, input.idempotencyKey]
  );
  if (existing.rows.length > 0) return { kind: 'existing', run: await storedRun(fastify, existing.rows[0].id) };

  const entity = (await fastify.pg.query(
    `SELECT e.base_currency, c.minor_units FROM legal_entity e JOIN currency c ON c.code = e.base_currency
     WHERE e.id = $1 AND e.tenant_id = $2`,
    [input.entityId, input.tenantId]
  )).rows[0];
  if (!entity) return { kind: 'problem', status: 404, code: 'entity_not_found', error: 'Legal entity not found' };

  const period = (await fastify.pg.query(
    `SELECT p.id, p.name, p.state, p.end_date FROM period p JOIN fiscal_calendar c ON c.id = p.fiscal_calendar_id
     WHERE c.legal_entity_id = $1 AND p.start_date <= $2::date AND p.end_date >= $2::date
     ORDER BY c.is_active DESC LIMIT 1`,
    [input.entityId, input.runDate]
  )).rows[0];
  if (!period) return { kind: 'problem', status: 400, code: 'period_missing_on', error: `No fiscal period covers ${input.runDate}`, details: { day: input.runDate } };
  if (input.periodId && input.periodId !== period.id) {
    return { kind: 'problem', status: 400, code: 'period_not_covering', error: `periodId is not the period that covers ${input.runDate}`, details: { day: input.runDate } };
  }
  if (!POSTABLE.includes(period.state)) {
    return { kind: 'problem', status: 409, code: 'depreciation_period_closed', error: `Period ${period.name ?? period.id} is ${period.state}, cannot post depreciation`, details: { period: period.name ?? period.id, state: period.state } };
  }
  const already = await fastify.pg.query(
    'SELECT id FROM depreciation_run WHERE legal_entity_id = $1 AND period_id = $2', [input.entityId, period.id]
  );
  if (already.rows.length > 0) {
    return { kind: 'problem', status: 409, code: 'depreciation_already_run', error: `Depreciation has already been run for this period (run ${already.rows[0].id})` };
  }

  const minorUnits = Number(entity.minor_units ?? 2);
  try {
    return await fastify.pg.transaction(async (client) => {
      const assets = await client.query<AssetRow>(
        `SELECT f.id, f.asset_number, f.acquisition_cost, f.residual_value, f.accumulated_depreciation,
                f.accumulated_impairment, f.rebase_accumulated, f.rebase_months, f.rebase_units,
                f.in_service_date, f.total_units, c.depreciation_method, c.useful_life_months, c.declining_balance_factor,
                (SELECT COALESCE(SUM(u.units), 0) FROM asset_usage u JOIN period up ON up.id = u.period_id
                 WHERE u.asset_id = f.id AND up.end_date <= $3::date) AS units_to_date,
                c.depreciation_expense_account_id, c.accumulated_depreciation_account_id
         FROM fixed_asset f JOIN asset_category c ON c.id = f.category_id
         WHERE f.legal_entity_id = $1 AND f.status = 'ACTIVE' AND f.in_service_date <= $2::date
           -- An opening balance already holds the depreciation to its date.
           AND (f.opening_date IS NULL OR f.opening_date < $2::date)
         ORDER BY f.asset_number
         FOR UPDATE OF f`,
        [input.entityId, input.runDate, period.end_date]
      );
      const skipped: SkippedAsset[] = [];
      const charges: Array<ChargeLine & { asset: AssetRow }> = [];
      for (const asset of assets.rows) {
        const skip = (reason: string) => skipped.push({ assetId: asset.id, assetNumber: asset.asset_number, reason });
        const charge = depreciationCharge({
          method: asset.depreciation_method, cost: asset.acquisition_cost, residual: asset.residual_value,
          accumulated: asset.accumulated_depreciation, inServiceDate: asset.in_service_date,
          usefulLifeMonths: asset.useful_life_months, decliningFactor: asset.declining_balance_factor,
          totalUnits: asset.total_units, unitsToDate: asset.units_to_date,
          impairment: asset.accumulated_impairment, rebaseAccumulated: asset.rebase_accumulated,
          rebaseMonths: asset.rebase_months, rebaseUnits: asset.rebase_units,
        }, input.runDate, minorUnits);
        if ('skip' in charge) {
          skip(charge.skip);
          continue;
        }
        const amount = charge.amount;
        if (!Money.isPositive(amount)) continue;
        if (!asset.depreciation_expense_account_id || !asset.accumulated_depreciation_account_id) {
          skip('Its asset category has no depreciation expense or accumulated depreciation account');
          continue;
        }
        charges.push({
          asset, amount,
          expenseAccountId: asset.depreciation_expense_account_id,
          accumulatedAccountId: asset.accumulated_depreciation_account_id,
        });
      }
      if (charges.length === 0 && input.skipEmpty) return { kind: 'nothing-due', skipped } as const;

      const total = Money.sum(charges.map((c) => c.amount));
      const run = (await client.query(
        `INSERT INTO depreciation_run (tenant_id, legal_entity_id, period_id, run_date, status,
           total_depreciation, idempotency_key, created_by)
         VALUES ($1, $2, $3, $4, 'POSTED', $5, $6, $7) RETURNING id`,
        [input.tenantId, input.entityId, period.id, input.runDate, Money.toString(total), input.idempotencyKey, input.actorId]
      )).rows[0];

      for (const charge of charges) {
        const opening = bookValue(charge.asset);
        const closing = Money.sub(opening, charge.amount);
        await client.query(
          `INSERT INTO depreciation_line (run_id, asset_id, amount, opening_book_value, closing_book_value)
           VALUES ($1, $2, $3, $4, $5)`,
          [run.id, charge.asset.id, Money.toString(charge.amount), Money.toString(opening), Money.toString(closing)]
        );
        await client.query(
          `UPDATE fixed_asset SET accumulated_depreciation = accumulated_depreciation + $1,
             current_book_value = $2, updated_at = NOW()
           WHERE id = $3`,
          [Money.toString(charge.amount), Money.toString(closing), charge.asset.id]
        );
      }

      let journalId: string | null = null;
      const placed = await placementsOn(client, charges.map((c) => c.asset.id), input.runDate);
      const journalLines = depreciationJournalLines(charges.map((c) => ({ ...c, ...placed.get(c.asset.id) })));
      if (journalLines.length > 0) {
        const journal = (await client.query(
          `INSERT INTO journal_header (tenant_id, legal_entity_id, journal_number, source, accounting_date, document_date,
             period_id, transaction_currency, exchange_rate, functional_currency, description, status,
             idempotency_key, created_by, posted_by, posted_at)
           VALUES ($1, $2, $3, 'DEPRECIATION', $4, $4, $5, $6, 1.00000000, $6, $7, 'POSTED', $8, $9, $9, NOW())
           RETURNING id`,
          [
            input.tenantId, input.entityId, `DEP-${input.runDate.slice(0, 7)}-${run.id.slice(0, 8)}`, input.runDate,
            period.id, entity.base_currency, `Depreciation for ${period.name ?? input.runDate}`,
            `depreciation-run-post:${run.id}`, input.actorId,
          ]
        )).rows[0];
        journalId = journal.id;
        let lineNumber = 0;
        for (const line of journalLines) {
          await client.query(
            `INSERT INTO journal_line (journal_id, line_number, account_id, debit_txn, credit_txn,
               debit_func, credit_func, currency, exchange_rate, branch_id, department_id, cost_center_id)
             VALUES ($1, $2, $3, $4, $5, $4, $5, $6, 1.00000000, $7, $8, $9)`,
            [journalId, ++lineNumber, line.accountId, Money.toString(line.debit), Money.toString(line.credit), entity.base_currency,
              line.branchId, line.departmentId, line.costCenterId]
          );
        }
        await client.query('UPDATE depreciation_run SET journal_id = $1 WHERE id = $2', [journalId, run.id]);
      }

      return {
        kind: 'created',
        run: {
          id: run.id, status: 'POSTED', periodId: period.id, runDate: input.runDate,
          totalDepreciation: Money.toString(total), journalId, skipped,
          lines: charges.map((c) => {
            const opening = bookValue(c.asset);
            return {
              assetId: c.asset.id, amount: Money.toString(c.amount),
              openingBookValue: Money.toString(opening), closingBookValue: Money.toString(Money.sub(opening, c.amount)),
            };
          }),
        },
      } as const;
    });
  } catch (error) {
    const pgError = error as { code?: string; constraint?: string; table?: string } | null;
    // Another run of the same period, or the same key, got there first.
    if (pgError?.code === '23505' && /depreciation_run/.test(String(pgError.constraint ?? pgError.table ?? ''))) {
      const raced = await fastify.pg.query(
        'SELECT id FROM depreciation_run WHERE legal_entity_id = $1 AND idempotency_key = $2', [input.entityId, input.idempotencyKey]
      );
      if (raced.rows.length > 0) return { kind: 'existing', run: await storedRun(fastify, raced.rows[0].id) };
      return { kind: 'problem', status: 409, code: 'depreciation_already_run', error: 'Depreciation has already been run for this period' };
    }
    throw error;
  }
}

export interface ScheduledDepreciation {
  tenantId: string;
  entityId: string;
  periodId?: string | undefined;
  outcome: DepreciationOutcome['kind'] | 'failed';
  runId?: string;
  error?: string;
  skipped?: SkippedAsset[];
}

/**
 * The nightly job: for every entity with active assets, depreciates each
 * period that has ended (before `today`), still takes postings and has no run,
 * oldest first. Periods closed before their run are left alone; the next run
 * catches their depreciation up. One entity failing does not stop the others.
 */
export async function runScheduledDepreciation(
  fastify: FastifyInstance,
  options: { today: string; tenantId?: string }
): Promise<ScheduledDepreciation[]> {
  const entities = await fastify.pg.system.query(
    `SELECT DISTINCT f.tenant_id, f.legal_entity_id
     FROM fixed_asset f JOIN tenant t ON t.id = f.tenant_id
     WHERE f.status = 'ACTIVE' AND t.status = 'ACTIVE' AND ($1::uuid IS NULL OR f.tenant_id = $1::uuid)
     ORDER BY f.tenant_id, f.legal_entity_id`,
    [options.tenantId ?? null]
  );
  const results: ScheduledDepreciation[] = [];
  for (const { tenant_id: tenantId, legal_entity_id: entityId } of entities.rows) {
    try {
      await fastify.pg.asTenant({ tenantId, entityId, correlationId: `depreciation:${options.today}` }, async () => {
        const due = await fastify.pg.query(
          `SELECT p.id, p.end_date FROM period p JOIN fiscal_calendar c ON c.id = p.fiscal_calendar_id
           WHERE c.legal_entity_id = $1 AND c.is_active AND p.end_date < $2::date AND p.state = ANY($3::text[])
             AND p.end_date >= (SELECT min(in_service_date) FROM fixed_asset WHERE legal_entity_id = $1 AND status = 'ACTIVE')
             AND NOT EXISTS (SELECT 1 FROM depreciation_run r WHERE r.legal_entity_id = $1 AND r.period_id = p.id)
           ORDER BY p.start_date`,
          [entityId, options.today, POSTABLE]
        );
        for (const period of due.rows) {
          const outcome = await runDepreciation(fastify, {
            tenantId, entityId, runDate: period.end_date, periodId: period.id,
            idempotencyKey: `scheduled-depreciation:${period.id}`, actorId: SYSTEM_ACTOR_ID, skipEmpty: true,
          });
          const result: ScheduledDepreciation = { tenantId, entityId, periodId: period.id, outcome: outcome.kind };
          if (outcome.kind === 'created' || outcome.kind === 'existing') {
            result.runId = outcome.run.id;
            result.skipped = outcome.run.skipped;
          } else if (outcome.kind === 'nothing-due') {
            result.skipped = outcome.skipped;
          } else {
            result.error = outcome.error;
          }
          if (result.skipped?.length) fastify.log.warn({ ...result }, 'Depreciation skipped some assets');
          results.push(result);
        }
      });
    } catch (error) {
      fastify.log.error({ err: error, tenantId, entityId }, 'Scheduled depreciation failed');
      results.push({ tenantId, entityId, outcome: 'failed', error: error instanceof Error ? error.message : String(error) });
    }
  }
  return results;
}
