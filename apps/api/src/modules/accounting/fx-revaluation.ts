import type { PoolClient } from 'pg';
import type { FastifyInstance } from 'fastify';
import { refusal, type RefusalDetails } from '../../utils/refusal.js';
import { SMALLEST_RATE, inverseRateText, rateText } from '../../utils/decimal.js';
import { personNameSql } from '../../utils/person-name.js';
/**
 * Period-end FX revaluation (unrealized gains and losses), migration 20261208190000.
 *
 * The policy is the entity's, recorded with its sign-off reference: which rate type
 * (and optionally rate source, official rates only) values foreign-currency balances
 * at period end, which accounts are revalued, and where unrealized gains and losses
 * go. Nothing here chooses a rate: without a policy, or without a matching rate for
 * a currency, the run is refused and says what is missing.
 *
 * For each revalued account and foreign currency, as of the period's last day:
 *   balance (transaction currency) = posted debits - credits in that currency
 *   carrying amount (functional)   = posted functional debits - credits on those lines
 *   revalued amount                = balance x closing rate, rounded to the functional currency
 *   difference                     = revalued - carrying
 * Earlier revaluations are posted on lines in the same currency with no transaction
 * amount, so they are part of the carrying amount: each run books only what changed
 * since. A run drafts one journal (source FX_REVALUATION, DRAFT) that goes through the
 * usual approval and posting; while it is pending no other run of the entity starts,
 * so two drafts can never book the same difference.
 */
import { Money, type MoneyInput } from '@impact-erp/domain';
import type { Queryable } from '../../plugins/queryable.js';

export const FX_REVALUATION_SOURCE = 'FX_REVALUATION';
/** Journals still on their way to the ledger: another run would double-count. */
const PENDING_JOURNAL_STATES = ['DRAFT', 'SUBMITTED', 'APPROVED', 'REJECTED'];
const POSTABLE_PERIOD_STATES = ['OPEN', 'SOFT_CLOSE'];
export const REVALUABLE_ACCOUNT_TYPES = ['ASSET', 'LIABILITY'];
export const RATE_TYPES = ['SPOT', 'CLOSING', 'AVERAGE', 'AGREED', 'HISTORICAL'] as const;

export interface ForeignBalance {
  accountId: string;
  currency: string;
  balanceTxn: MoneyInput;
  carryingFunc: MoneyInput;
}

export interface ClosingRate {
  id: string;
  currency: string;
  rate: MoneyInput;
  /** Recorded the other way round (1 USD = 89,500 LBP): the balance is divided by it. */
  inverse?: boolean;
}

export interface RevaluationLine {
  accountId: string;
  currency: string;
  balanceTxn: string;
  carryingFunc: string;
  exchangeRateId: string;
  rate: string;
  revaluedFunc: string;
  difference: string;
}

/** The revaluation of each balance; balances whose currency has no rate are returned apart. */
export function revalue(
  balances: ForeignBalance[], rates: ClosingRate[], minorUnits: number
): { lines: RevaluationLine[]; missingRates: string[] } {
  const byCurrency = new Map(rates.map((r) => [r.currency, r]));
  const missing = new Set<string>();
  const lines: RevaluationLine[] = [];
  for (const b of balances) {
    const rate = byCurrency.get(b.currency);
    // The rate as it is stored on the lines. The amount comes from the rate as recorded, which loses nothing to rounding.
    const stated = rate && (rate.inverse ? inverseRateText(rate.rate) : rateText(rate.rate));
    if (!rate || !stated || Number(stated) < SMALLEST_RATE) { missing.add(b.currency); continue; }
    const revalued = Money.round(rate.inverse ? Money.div(b.balanceTxn, rate.rate) : Money.mul(b.balanceTxn, rate.rate), minorUnits);
    const difference = Money.sub(revalued, b.carryingFunc);
    lines.push({
      accountId: b.accountId, currency: b.currency,
      balanceTxn: Money.toString(b.balanceTxn, 6), carryingFunc: Money.toString(b.carryingFunc),
      exchangeRateId: rate.id, rate: stated,
      revaluedFunc: Money.toString(revalued), difference: Money.toString(difference),
    });
  }
  return { lines, missingRates: [...missing].sort() };
}

export interface JournalLineDraft {
  accountId: string;
  currency: string;
  rate: string;
  debit: string;
  credit: string;
  exchangeRateId: string | null;
  description: string;
}

/**
 * The journal: each difference on its account (in its currency, no transaction
 * amount), against the unrealized gain account (total gains, credit) and the
 * unrealized loss account (total losses, debit); netted when they are the same account.
 */
export function revaluationJournal(
  lines: RevaluationLine[], gainAccountId: string, lossAccountId: string, functionalCurrency: string
): { lines: JournalLineDraft[]; totalGain: string; totalLoss: string } {
  const changed = lines.filter((l) => !Money.isZero(l.difference));
  const gains = Money.sum(changed.filter((l) => Money.isPositive(l.difference)).map((l) => l.difference));
  const losses = Money.abs(Money.sum(changed.filter((l) => Money.isNegative(l.difference)).map((l) => l.difference)));
  const out: JournalLineDraft[] = changed.map((l) => ({
    accountId: l.accountId, currency: l.currency, rate: l.rate, exchangeRateId: l.exchangeRateId,
    debit: Money.isPositive(l.difference) ? Money.toString(l.difference) : '0',
    credit: Money.isNegative(l.difference) ? Money.toString(Money.abs(l.difference)) : '0',
    description: `Revaluation of the ${l.currency} balance at ${l.rate}`,
  }));
  const pl = (accountId: string, amount: MoneyInput, side: 'debit' | 'credit', description: string): JournalLineDraft => ({
    accountId, currency: functionalCurrency, rate: '1', exchangeRateId: null, description,
    debit: side === 'debit' ? Money.toString(amount) : '0', credit: side === 'credit' ? Money.toString(amount) : '0',
  });
  if (gainAccountId === lossAccountId) {
    const net = Money.sub(gains, losses);
    if (!Money.isZero(net)) {
      out.push(pl(gainAccountId, Money.abs(net), Money.isPositive(net) ? 'credit' : 'debit', 'Unrealized FX gain/loss (net)'));
    }
  } else {
    if (Money.isPositive(gains)) out.push(pl(gainAccountId, gains, 'credit', 'Unrealized FX gain'));
    if (Money.isPositive(losses)) out.push(pl(lossAccountId, losses, 'debit', 'Unrealized FX loss'));
  }
  return { lines: out, totalGain: Money.toString(gains), totalLoss: Money.toString(losses) };
}

export interface FxRevaluationRun {
  id: string;
  periodId: string;
  revaluationDate: string;
  journalId: string | null;
  journalStatus: string | null;
  rateType: string;
  rateSource: string | null;
  officialRatesOnly: boolean;
  approvalReference: string;
  totalGain: string;
  totalLoss: string;
  createdBy: string;
  /** Who ran it, by name (their profile name, else email). */
  createdByName: string | null;
  createdAt: string;
  /** The drafted journal's number. */
  journalNumber: string | null;
  lines: RevaluationLine[];
}

export type RunOutcome =
  | { kind: 'created' | 'existing'; run: FxRevaluationRun }
  | { kind: 'nothing-due'; balances: number }
  | { kind: 'problem'; status: 400 | 404 | 409 | 422; error: string; code?: string; details?: RefusalDetails; missingRates?: string[] };

const iso = (v: unknown) => new Date(v as string).toISOString();
const day = (v: unknown) => (v instanceof Date ? v.toISOString().slice(0, 10) : String(v).slice(0, 10));

/** fx_revaluation_line, as loadRun reads it. */
type LineRow = {
  account_id: string; currency: string; balance_txn: string; carrying_func: string; exchange_rate_id: string; rate: string;
  revalued_func: string; difference: string;
};

export async function loadRun(pg: Queryable, id: string): Promise<FxRevaluationRun | null> {
  const run = (await pg.query(
    `SELECT r.*, j.status AS journal_status, j.journal_number, ${personNameSql('r.created_by')} AS created_by_name FROM fx_revaluation_run r LEFT JOIN journal_header j ON j.id = r.journal_id WHERE r.id = $1`,
    [id]
  )).rows[0];
  if (!run) return null;
  const lines = await pg.query<LineRow>(
    `SELECT account_id, currency, balance_txn, carrying_func, exchange_rate_id, rate, revalued_func, difference
     FROM fx_revaluation_line WHERE run_id = $1 ORDER BY currency, account_id`,
    [id]
  );
  return {
    id: run.id, periodId: run.period_id, revaluationDate: day(run.revaluation_date),
    journalId: run.journal_id, journalStatus: run.journal_status ?? null,
    rateType: run.rate_type, rateSource: run.rate_source, officialRatesOnly: run.official_rates_only,
    approvalReference: run.approval_reference,
    totalGain: Money.toString(run.total_gain), totalLoss: Money.toString(run.total_loss),
    createdBy: run.created_by, createdByName: run.created_by_name ?? null, createdAt: iso(run.created_at),
    journalNumber: run.journal_number ?? null,
    lines: lines.rows.map((l) => ({
      accountId: l.account_id, currency: l.currency,
      balanceTxn: Money.toString(l.balance_txn, 6), carryingFunc: Money.toString(l.carrying_func),
      exchangeRateId: l.exchange_rate_id, rate: rateText(l.rate),
      revaluedFunc: Money.toString(l.revalued_func), difference: Money.toString(l.difference),
    })),
  };
}

/**
 * Revalues the entity's balances as of the period's last day and drafts the journal.
 * Runs in the caller's tenant scope (a route, or fastify.pg.asTenant).
 */
export async function runFxRevaluation(fastify: FastifyInstance, input: RunInput): Promise<RunOutcome> {
  // One at a time per company: two at once would both see no pending journal and draft the same one.
  return fastify.pg.transaction(async (client: PoolClient) => {
    await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [`fx-revaluation:${input.entityId}`]);
    return revalueEntity(fastify, input);
  });
}

interface RunInput { tenantId: string; entityId: string; periodId: string; actorId: string; idempotencyKey: string }

async function revalueEntity(fastify: FastifyInstance, input: RunInput): Promise<RunOutcome> {
  const pg = fastify.pg;
  const existing = await pg.query(
    'SELECT id FROM fx_revaluation_run WHERE legal_entity_id = $1 AND idempotency_key = $2', [input.entityId, input.idempotencyKey]
  );
  if (existing.rows.length > 0) return { kind: 'existing', run: (await loadRun(pg, existing.rows[0].id))! };

  const entity = (await pg.query(
    `SELECT e.base_currency, c.minor_units FROM legal_entity e JOIN currency c ON c.code = e.base_currency WHERE e.id = $1 AND e.tenant_id = $2`,
    [input.entityId, input.tenantId]
  )).rows[0];
  if (!entity) return { kind: 'problem', status: 404, ...refusal('entity_not_found', 'Legal entity not found') };

  const policy = (await pg.query('SELECT * FROM fx_revaluation_policy WHERE legal_entity_id = $1', [input.entityId])).rows[0];
  if (!policy) {
    return { kind: 'problem', status: 409, ...refusal('fx_policy_missing', 'This entity has no FX revaluation policy: record the approved policy first') };
  }

  const period = (await pg.query(
    `SELECT p.id, p.name, p.state, p.end_date FROM period p JOIN fiscal_calendar c ON c.id = p.fiscal_calendar_id
     WHERE p.id = $1 AND c.legal_entity_id = $2`,
    [input.periodId, input.entityId]
  )).rows[0];
  if (!period) return { kind: 'problem', status: 404, ...refusal('period_not_found', 'Period not found') };
  if (!POSTABLE_PERIOD_STATES.includes(period.state)) {
    return {
      kind: 'problem', status: 409,
      ...refusal('period_not_open', `Period ${period.name ?? period.id} is ${period.state}: revaluation journals cannot be posted to it`, { state: period.state }),
    };
  }
  const asOf = day(period.end_date);

  const pending = await pg.query(
    `SELECT r.id, j.journal_number FROM fx_revaluation_run r JOIN journal_header j ON j.id = r.journal_id
     WHERE r.legal_entity_id = $1 AND j.status = ANY($2::text[])`,
    [input.entityId, PENDING_JOURNAL_STATES]
  );
  if (pending.rows.length > 0) {
    return {
      kind: 'problem', status: 409,
      ...refusal('fx_revaluation_pending',
        `Revaluation journal ${pending.rows[0].journal_number} is not posted or cancelled yet: finish it before revaluing again`,
        { journal: pending.rows[0].journal_number }),
    };
  }

  const balances = await pg.query<{ account_id: string; currency: string; balance_txn: string; carrying_func: string }>(
    `SELECT jl.account_id, jl.currency,
       SUM(COALESCE(jl.debit_txn, 0) - COALESCE(jl.credit_txn, 0)) AS balance_txn,
       SUM(jl.debit_func - jl.credit_func) AS carrying_func
     FROM journal_line jl
     JOIN journal_header jh ON jh.id = jl.journal_id
     JOIN account a ON a.id = jl.account_id
     WHERE jh.legal_entity_id = $1 AND jh.posted_at IS NOT NULL AND jh.accounting_date <= $2::date
       AND a.fx_revaluation AND jl.currency <> $3
     GROUP BY jl.account_id, jl.currency
     ORDER BY jl.currency, jl.account_id`,
    [input.entityId, asOf, entity.base_currency]
  );
  const foreign: ForeignBalance[] = balances.rows.map((b) => ({
    accountId: b.account_id, currency: b.currency, balanceTxn: b.balance_txn, carryingFunc: b.carrying_func,
  }));
  const currencies = [...new Set(foreign.map((b) => b.currency))];
  const rates = currencies.length === 0 ? { rows: [] } : await pg.query<{ id: string; currency: string; rate: string; inverse: boolean }>(
    // Recorded either way round: the latest one counts.
    `SELECT DISTINCT ON (r.currency) id, r.currency, rate, r.inverse
     FROM exchange_rate, LATERAL (SELECT from_currency = $2 AS inverse, CASE WHEN from_currency = $2 THEN to_currency ELSE from_currency END AS currency) r
     WHERE ((from_currency = ANY($1::text[]) AND to_currency = $2) OR (from_currency = $2 AND to_currency = ANY($1::text[]))) AND rate_type = $3
       AND ($4::text IS NULL OR source = $4) AND (NOT $5 OR is_official)
       AND effective_at < ($6::date + 1)::timestamptz
       AND (tenant_id IS NULL OR tenant_id = $7)
     ORDER BY r.currency, effective_at DESC, (tenant_id IS NOT NULL) DESC, r.inverse`,
    [currencies, entity.base_currency, policy.rate_type, policy.rate_source, policy.official_rates_only, asOf, input.tenantId]
  );
  const { lines, missingRates } = revalue(
    foreign, rates.rows.map((r) => ({ id: r.id, currency: r.currency, rate: r.rate, inverse: r.inverse })), Number(entity.minor_units ?? 2)
  );
  if (missingRates.length > 0) {
    const which = `${policy.rate_type}${policy.rate_source ? ` (source ${policy.rate_source})` : ''}${policy.official_rates_only ? ', official' : ''}`;
    return {
      kind: 'problem', status: 422, missingRates,
      ...refusal('fx_rates_missing', `No ${which} rate to ${entity.base_currency} on or before ${asOf} for ${missingRates.join(', ')}`,
        { rateType: which, currency: entity.base_currency, day: asOf, currencies: missingRates.join(', ') }),
    };
  }
  const journal = revaluationJournal(lines, policy.unrealized_gain_account_id, policy.unrealized_loss_account_id, entity.base_currency);
  if (journal.lines.length === 0) return { kind: 'nothing-due', balances: lines.length };

  try {
    const runId = await pg.transaction(async (client) => {
      const run = (await client.query(
        `INSERT INTO fx_revaluation_run (tenant_id, legal_entity_id, period_id, revaluation_date, rate_type, rate_source,
           official_rates_only, approval_reference, total_gain, total_loss, idempotency_key, created_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12) RETURNING id`,
        [input.tenantId, input.entityId, period.id, asOf, policy.rate_type, policy.rate_source, policy.official_rates_only,
          policy.approval_reference, journal.totalGain, journal.totalLoss, input.idempotencyKey, input.actorId]
      )).rows[0];
      for (const l of lines) {
        await client.query(
          `INSERT INTO fx_revaluation_line (run_id, account_id, currency, balance_txn, carrying_func, exchange_rate_id, rate, revalued_func, difference)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
          [run.id, l.accountId, l.currency, l.balanceTxn, l.carryingFunc, l.exchangeRateId, l.rate, l.revaluedFunc, l.difference]
        );
      }
      const header = (await client.query(
        `INSERT INTO journal_header (tenant_id, legal_entity_id, journal_number, source, accounting_date, document_date, period_id,
           transaction_currency, exchange_rate, functional_currency, description, status, idempotency_key, created_by, document_reference)
         VALUES ($1, $2, $3, $4, $5, $5, $6, $7, 1.00000000, $7, $8, 'DRAFT', $9, $10, $11) RETURNING id`,
        [input.tenantId, input.entityId, `FXR-${asOf.slice(0, 7)}-${run.id.slice(0, 8)}`, FX_REVALUATION_SOURCE, asOf, period.id,
          entity.base_currency, `FX revaluation at ${asOf} (${policy.rate_type} rates; policy ${policy.approval_reference})`,
          `fx-revaluation:${run.id}`, input.actorId, JSON.stringify({ type: 'fx_revaluation_run', id: run.id })]
      )).rows[0];
      let n = 0;
      for (const l of journal.lines) {
        const txn = l.exchangeRateId ? '0' : null; // revaluation lines move functional amounts only
        await client.query(
          `INSERT INTO journal_line (journal_id, line_number, account_id, debit_txn, credit_txn, debit_func, credit_func,
             currency, exchange_rate, description, source_line_reference)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
          [header.id, ++n, l.accountId, txn ?? l.debit, txn ?? l.credit, l.debit, l.credit, l.currency, rateText(l.rate), l.description,
            l.exchangeRateId ? `exchange_rate:${l.exchangeRateId}` : null]
        );
      }
      await client.query('UPDATE fx_revaluation_run SET journal_id = $1 WHERE id = $2', [header.id, run.id]);
      return run.id as string;
    });
    return { kind: 'created', run: (await loadRun(pg, runId))! };
  } catch (error) {
    const pgError = error as { code?: string; constraint?: string; table?: string } | null;
    if (pgError?.code === '23505' && /fx_revaluation_run/.test(String(pgError.constraint ?? pgError.table ?? ''))) {
      const raced = await pg.query(
        'SELECT id FROM fx_revaluation_run WHERE legal_entity_id = $1 AND idempotency_key = $2', [input.entityId, input.idempotencyKey]
      );
      if (raced.rows.length > 0) return { kind: 'existing', run: (await loadRun(pg, raced.rows[0].id))! };
    }
    throw error;
  }
}

export interface ScheduledRevaluation {
  tenantId: string;
  entityId: string;
  periodId?: string;
  outcome: RunOutcome['kind'] | 'failed';
  runId?: string;
  error?: string;
}

/**
 * The nightly job: for each entity with a policy, drafts the revaluation of the
 * oldest ended period that is still open and has none yet. One at a time per entity:
 * the next waits until that journal is posted or cancelled.
 */
export async function runScheduledFxRevaluation(fastify: FastifyInstance, options: { today: string; tenantId?: string; actorId: string }) {
  const due = await fastify.pg.system.query(
    `SELECT DISTINCT ON (pol.legal_entity_id) pol.tenant_id, pol.legal_entity_id, p.id AS period_id
     FROM fx_revaluation_policy pol
     JOIN tenant t ON t.id = pol.tenant_id AND t.status = 'ACTIVE'
     JOIN fiscal_calendar c ON c.legal_entity_id = pol.legal_entity_id AND c.is_active
     JOIN period p ON p.fiscal_calendar_id = c.id
     WHERE p.end_date < $1::date AND p.state = ANY($2::text[]) AND ($3::uuid IS NULL OR pol.tenant_id = $3::uuid)
       AND NOT EXISTS (SELECT 1 FROM fx_revaluation_run r WHERE r.legal_entity_id = pol.legal_entity_id AND r.period_id = p.id)
     ORDER BY pol.legal_entity_id, p.start_date`,
    [options.today, POSTABLE_PERIOD_STATES, options.tenantId ?? null]
  );
  const results: ScheduledRevaluation[] = [];
  for (const row of due.rows) {
    const base = { tenantId: row.tenant_id, entityId: row.legal_entity_id, periodId: row.period_id };
    try {
      const outcome = await fastify.pg.asTenant(
        { tenantId: row.tenant_id, entityId: row.legal_entity_id, userId: options.actorId, correlationId: `fx-revaluation:${options.today}` },
        () => runFxRevaluation(fastify, {
          tenantId: row.tenant_id, entityId: row.legal_entity_id, periodId: row.period_id, actorId: options.actorId,
          idempotencyKey: `scheduled-fx-revaluation:${row.period_id}`,
        })
      );
      results.push({
        ...base, outcome: outcome.kind,
        ...('run' in outcome ? { runId: outcome.run.id } : {}), ...(outcome.kind === 'problem' ? { error: outcome.error } : {}),
      });
    } catch (error) {
      fastify.log.error({ err: error, ...base }, 'Scheduled FX revaluation failed');
      results.push({ ...base, outcome: 'failed', error: error instanceof Error ? error.message : String(error) });
    }
  }
  return results;
}
