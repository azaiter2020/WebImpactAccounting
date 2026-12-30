import { rateText } from '../../utils/decimal.js';
import type { Queryable } from '../../plugins/queryable.js';

/**
 * Loading shared exchange rates (exchange_rate.tenant_id NULL), used by a
 * platform operator's load (exchange-rates.ts) and by the rate feed
 * (rate-feed.ts). Runs on the owner connection: the app role cannot write a
 * row without a tenant.
 */

export type SharedRateRow = {
  fromCurrency: string; toCurrency: string; rateType: string; rate: number | string; effectiveAt: string;
  /** This row's source, when it differs from the load's (a feed's calculated cross rates). */
  source?: string;
};
export type SharedRateMeta = { source: string; sourceReference: string | null; isOfficial: boolean; createdBy: string | null };
export type Problem = { index: number; error: string };

export const SHARED_RATE_COLUMNS = 'id, from_currency, to_currency, rate_type, rate, effective_at, source, source_reference, is_official, created_at';

/** A row of SHARED_RATE_COLUMNS. */
export type StoredSharedRate = {
  id: string; from_currency: string; to_currency: string; rate_type: string; rate: string; effective_at: string;
  source: string; source_reference: string | null; is_official: boolean; created_at: string;
};

/** The stored value of a rate, for comparing a reloaded row with the one on file. */
export const storedRate = (rate: number | string) => rateText(rate);
const key = (r: SharedRateRow) => `${r.fromCurrency}/${r.toCurrency}/${r.rateType}/${new Date(r.effectiveAt).toISOString()}`;

/** What stops the rows loading before the database is asked about values: pairs, repeats, inactive currencies. */
export async function sharedRateProblems(pg: Queryable, rates: SharedRateRow[]): Promise<Problem[]> {
  const problems: Problem[] = [];
  const seen = new Map<string, number>();
  rates.forEach((r, index) => {
    if (r.fromCurrency === r.toCurrency) problems.push({ index, error: 'A rate is between two different currencies' });
    const k = key(r);
    if (seen.has(k)) problems.push({ index, error: `The same rate as row ${seen.get(k)! + 1} of this load` });
    else seen.set(k, index);
  });
  const codes = [...new Set(rates.flatMap((r) => [r.fromCurrency, r.toCurrency]))];
  const active = new Set((await pg.query(
    'SELECT code FROM currency WHERE code = ANY($1::text[]) AND is_active', [codes]
  )).rows.map((c: { code: string }) => String(c.code).trim()));
  rates.forEach((r, index) => {
    const missing = [r.fromCurrency, r.toCurrency].filter((c) => !active.has(c));
    if (missing.length > 0) problems.push({ index, error: `Not an active currency: ${[...new Set(missing)].join(', ')}` });
  });
  return problems.sort((a, b) => a.index - b.index);
}

/**
 * Inserts the rows inside the caller's transaction. A rate already on file
 * with the same value is left as it is (so a load can be repeated); one with a
 * different value is a conflict: the caller rolls back, since a published rate
 * is corrected by deleting it (if unused) and loading again, not overwritten.
 */
export async function insertSharedRates(client: Queryable, rates: SharedRateRow[], meta: SharedRateMeta) {
  const created: StoredSharedRate[] = [];
  let unchanged = 0;
  const conflicts: Problem[] = [];
  for (const [index, r] of rates.entries()) {
    const inserted = await client.query(
      `INSERT INTO exchange_rate (tenant_id, from_currency, to_currency, rate_type, rate, effective_at, source, source_reference, is_official, created_by, created_at)
       VALUES (NULL, $1, $2, $3, $4, $5, $6, $7, $8, $9, NOW())
       ON CONFLICT ON CONSTRAINT exchange_rate_unique_per_owner DO NOTHING
       RETURNING ${SHARED_RATE_COLUMNS}`,
      [r.fromCurrency, r.toCurrency, r.rateType, storedRate(r.rate), r.effectiveAt, r.source ?? meta.source, meta.sourceReference, meta.isOfficial, meta.createdBy]
    );
    if (inserted.rows.length > 0) {
      created.push(inserted.rows[0]);
      continue;
    }
    const existing = (await client.query(
      `SELECT rate::text AS rate FROM exchange_rate
       WHERE tenant_id IS NULL AND from_currency = $1 AND to_currency = $2 AND rate_type = $3 AND effective_at = $4`,
      [r.fromCurrency, r.toCurrency, r.rateType, r.effectiveAt]
    )).rows[0];
    if (existing && storedRate(existing.rate) === storedRate(r.rate)) {
      unchanged += 1;
    } else {
      conflicts.push({
        index,
        error: `A shared ${r.rateType} rate ${r.fromCurrency}/${r.toCurrency} at ${new Date(r.effectiveAt).toISOString()} `
          + `is already ${Number(existing?.rate)}, not ${Number(r.rate)}`,
      });
    }
  }
  return { created, unchanged, conflicts };
}
